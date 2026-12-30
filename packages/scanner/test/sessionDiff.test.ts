import { appSent } from "@pervidere/schema/say";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBaseline, getBaseline, sessionDiff } from "../src/sessionDiff.ts";
import { scan, writeSnapshot } from "../src/scan.ts";

let root: string;
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
const put = (dir: string, file: string, text: string) => writeFileSync(join(dir, file), text);
const component = (name: string, body = `<p>${name}</p>`) => `export function ${name}() {\n  return ${body};\n}\n`;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "pv-session-")));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function project(name: string, git: boolean) {
  const dir = join(root, name);
  mkdirSync(join(dir, "src"), { recursive: true });
  put(dir, "package.json", JSON.stringify({ name, dependencies: { react: "19.0.0" } }));
  put(dir, "src/App.tsx", component("App"));
  put(dir, "src/Old.tsx", component("Old"));
  if (git) {
    sh(dir, "init", "-q");
    sh(dir, "add", "-A");
    sh(dir, "commit", "-qm", "init");
    put(dir, "src/Draft.tsx", component("Draft")); // untracked before Claude starts
    put(dir, "src/App.tsx", component("App", "<main>edited by me</main>")); // uncommitted before Claude starts
  }
  const out = join(dir, ".snapshots");
  const file = writeSnapshot(await scan(dir, { types: false, cache: false }), out);
  return { dir, out, file };
}

describe("Claude's changes as a comparison", () => {
  test("in git: the baseline is a commit no ref points to; the checkout is untouched", async () => {
    const { dir, file } = await project("repo", true);
    const before = { status: sh(dir, "status", "--porcelain"), head: sh(dir, "rev-parse", "HEAD"), refs: sh(dir, "for-each-ref"), stash: sh(dir, "stash", "list") };
    const b = await createBaseline(dir, file);
    expect(b.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(getBaseline(b.id, dir)).toBe(b);
    expect(getBaseline(b.id, join(root, "elsewhere"))).toBeUndefined();
    // the baseline has the uncommitted and untracked work, as it was
    expect(sh(dir, "show", `${b.sha}:src/App.tsx`)).toContain("edited by me");
    expect(sh(dir, "show", `${b.sha}:src/Draft.tsx`)).toContain("Draft");

    // Claude: a new component, App changed, Old deleted
    put(dir, "src/Button.tsx", component("Button"));
    put(dir, "src/App.tsx", 'import { Button } from "./Button";\n' + component("App", "<Button />"));
    rmSync(join(dir, "src/Old.tsx"));
    const d = await sessionDiff(b, await scan(dir, { types: false, cache: false }));

    expect(d.session?.at).toBe(b.at);
    expect(d.compared).toBe(b.sha!);
    expect(d.head.worktree).toBe(true);
    const kinds = Object.fromEntries(Object.entries(d.nodes).filter(([id]) => !id.startsWith("react")));
    expect(kinds["src/Button.tsx"] ?? kinds["src/Button.tsx#Button"]).toBe("added");
    expect(kinds["src/App.tsx"] ?? kinds["src/App.tsx#App"]).toBe("changed");
    expect(kinds["src/Old.tsx"] ?? kinds["src/Old.tsx#Old"]).toBe("removed");
    // Draft.tsx was untracked all along: not "added"
    expect(d.files.map((f) => `${f.status} ${f.path}`).sort()).toEqual(["added src/Button.tsx", "deleted src/Old.tsx", "modified src/App.tsx"]);

    expect({ status: sh(dir, "status", "--porcelain"), head: sh(dir, "rev-parse", "HEAD"), refs: sh(dir, "for-each-ref"), stash: sh(dir, "stash", "list") }).toEqual({
      status: before.status.replace(" M src/App.tsx\n", " M src/App.tsx\n D src/Old.tsx\n").replace("?? src/Draft.tsx\n", "?? src/Button.tsx\n?? src/Draft.tsx\n"),
      head: before.head,
      refs: before.refs,
      stash: "",
    });
  });

  test("outside git: the files come from the graphs (no code diff base)", async () => {
    const { dir, file } = await project("plain", false);
    const b = await createBaseline(dir, file);
    expect(b.sha).toBeUndefined();
    put(dir, "src/Button.tsx", component("Button"));
    rmSync(join(dir, "src/Old.tsx"));
    const d = await sessionDiff(b, await scan(dir, { types: false, cache: false }));
    expect(d.compared).toBe("");
    expect(d.files.map((f) => `${f.status} ${f.path}`).sort()).toEqual(["added src/Button.tsx", "deleted src/Old.tsx"]);
  });
});

describe("what isn't Claude's change", () => {
  test("the scanner's own cache inside the project", async () => {
    const { dir, file } = await project("cached", true);
    mkdirSync(join(dir, ".explorer", "cache"), { recursive: true });
    put(dir, ".explorer/cache/extract.json", "[1]");
    const b = await createBaseline(dir, file);
    put(dir, ".explorer/cache/extract.json", "[1,2]");
    put(dir, "src/New.tsx", component("New"));
    const d = await sessionDiff(b, await scan(dir, { types: false, cache: false }));
    expect(d.files.map((f) => f.path)).toEqual(["src/New.tsx"]);
  });
});

describe("discardChanges", () => {
  test("puts back what changed since the baseline, inside the project only", async () => {
    // the project is a folder inside a bigger repository
    const repo = join(root, "mono");
    mkdirSync(join(repo, "other"), { recursive: true });
    put(repo, "other/keep.ts", "export const a = 1;\n");
    const { dir: proj } = await (async () => {
      const dir = join(repo, "web");
      mkdirSync(join(dir, "src"), { recursive: true });
      put(dir, "package.json", "{}");
      put(dir, "src/App.tsx", component("App"));
      put(dir, "src/Old.tsx", component("Old"));
      writeFileSync(join(dir, "src/logo.bin"), Buffer.from([0, 255, 1, 254, 10, 13, 0]));
      sh(repo, "init", "-q");
      sh(repo, "add", "-A");
      sh(repo, "commit", "-qm", "init");
      return { dir };
    })();
    const out = join(proj, ".snapshots");
    const file = writeSnapshot(await scan(proj, { types: false, cache: false }), out);
    const b = await createBaseline(proj, file);

    // Claude's changes, and one outside the project
    put(proj, "src/App.tsx", component("App", "<main>changed</main>"));
    mkdirSync(join(proj, "src/widgets/deep"), { recursive: true });
    put(proj, "src/widgets/deep/New.tsx", component("New"));
    rmSync(join(proj, "src/Old.tsx"));
    writeFileSync(join(proj, "src/logo.bin"), Buffer.from([1, 2, 3]));
    put(repo, "other/keep.ts", "export const a = 2;\n");

    const { discardChanges } = await import("../src/sessionDiff.ts");
    const restored = await discardChanges(b);
    expect(restored.sort()).toEqual(["src/App.tsx", "src/Old.tsx", "src/logo.bin", "src/widgets/deep/New.tsx"]);
    const { existsSync, readFileSync } = await import("node:fs");
    expect(readFileSync(join(proj, "src/App.tsx"), "utf8")).toBe(component("App"));
    expect(readFileSync(join(proj, "src/Old.tsx"), "utf8")).toBe(component("Old"));
    expect([...readFileSync(join(proj, "src/logo.bin"))]).toEqual([0, 255, 1, 254, 10, 13, 0]);
    expect(existsSync(join(proj, "src/widgets"))).toBe(false); // the folders Claude made go too
    expect(readFileSync(join(repo, "other/keep.ts"), "utf8")).toBe("export const a = 2;\n"); // outside the project: untouched
    expect(sh(repo, "status", "--porcelain")).toBe(" M other/keep.ts\n?? web/.snapshots/\n");
  });

  test("outside git there is nothing to discard against", async () => {
    const { dir, file } = await project("plain-discard", false);
    const b = await createBaseline(dir, file);
    const { discardChanges } = await import("../src/sessionDiff.ts");
    expect(discardChanges(b)).rejects.toThrow("needs a git repository");
  });
});

describe("discardAndRefresh", () => {
  test("a per-file discard reads the open snapshot again with Claude's other changes on it", async () => {
    const { basename } = await import("node:path");
    const { discardAndRefresh, parseDiscardSnapshot } = await import("../src/sessionDiff.ts");
    const { refreshSnapshot } = await import("../src/refresh.ts");
    const { dir, out, file } = await project("partial", true);
    const b = await createBaseline(dir, file);
    put(dir, "src/Button.tsx", component("Button"));
    put(dir, "src/Old.tsx", component("Old", "<b>changed</b>"));
    const name = basename(file);
    expect(parseDiscardSnapshot(name)).toBe(name);
    expect(parseDiscardSnapshot("../x.json")).toEqual({ error: appSent("snapshot", "a snapshot file name") });
    const r = await discardAndRefresh(b, ["src/Old.tsx"], { snapshotsDir: out, snapshot: name, refresh: (f, rootDir) => refreshSnapshot(out, f, { rootDir }) });
    expect(r.restored).toEqual(["src/Old.tsx"]);
    expect(r.refresh?.file).toBe(name);
    expect(r.refresh?.diff.session?.at).toBe(b.at);
    expect(r.refresh?.diff.files.filter((f) => f.path.startsWith("src/")).map((f) => `${f.status} ${f.path}`)).toEqual(["added src/Button.tsx"]); // (the snapshots folder is in the project here)
    // without a snapshot: only the discard
    expect(await discardAndRefresh(b, ["src/Button.tsx"], { snapshotsDir: out, refresh: () => Promise.reject(new Error("not called")) })).toEqual({ restored: ["src/Button.tsx"] });
  });
});

describe("refreshWithDiff", () => {
  test("the open snapshot read again (the user's edit on it) with Claude's changes since the baseline", async () => {
    const { basename } = await import("node:path");
    const { readFileSync } = await import("node:fs");
    const { refreshWithDiff } = await import("../src/sessionDiff.ts");
    const { refreshSnapshot } = await import("../src/refresh.ts");
    const { dir, out, file } = await project("rediff", true);
    const b = await createBaseline(dir, file);
    put(dir, "src/Button.tsx", component("Button")); // Claude's
    put(dir, "src/Old.tsx", component("Old") + "export function Mine() {\n  return null;\n}\n"); // the user's, after the turn
    const r = await refreshWithDiff(b, { snapshotsDir: out, snapshot: basename(file), refresh: (f, rootDir) => refreshSnapshot(out, f, { rootDir }) });
    expect(r.file).toBe(basename(file));
    const nodes = Object.values(JSON.parse(readFileSync(join(out, r.file), "utf8")).nodes as Record<string, { name: string }>).map((n) => n.name);
    expect(nodes).toContain("Mine");
    expect(r.diff.session?.at).toBe(b.at);
    expect(r.diff.files.filter((f) => f.path.startsWith("src/")).map((f) => `${f.status} ${f.path}`).sort()).toEqual(["added src/Button.tsx", "modified src/Old.tsx"]);
  });
});

describe("discardChanges: exact and contained", () => {
  test("whitespace-only edits are reverted too; symlinks stay symlinks", async () => {
    const { symlinkSync, readlinkSync, lstatSync, readFileSync } = await import("node:fs");
    const { dir, file } = await project("exact", true);
    symlinkSync("App.tsx", join(dir, "src/Alias.tsx"));
    sh(dir, "add", "-A");
    sh(dir, "commit", "-qm", "alias");
    const b = await createBaseline(dir, file);
    const app = readFileSync(join(dir, "src/App.tsx"), "utf8");
    put(dir, "src/App.tsx", app.replace("  return", "\treturn") + "\n\n"); // whitespace only
    rmSync(join(dir, "src/Alias.tsx"));
    put(dir, "src/Alias.tsx", "a plain file now");
    const { discardChanges } = await import("../src/sessionDiff.ts");
    const restored = await discardChanges(b);
    expect(restored.sort()).toEqual(["src/Alias.tsx", "src/App.tsx"]);
    expect(readFileSync(join(dir, "src/App.tsx"), "utf8")).toBe(app);
    expect(lstatSync(join(dir, "src/Alias.tsx")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(dir, "src/Alias.tsx"))).toBe("App.tsx");
  });

  test("never writes through a symlinked folder Claude made (pointing outside the project)", async () => {
    const { symlinkSync, existsSync, readFileSync } = await import("node:fs");
    const outside = join(root, "outside");
    mkdirSync(outside, { recursive: true });
    put(outside, "victim.txt", "untouched");
    const { dir, file } = await project("contained", true);
    mkdirSync(join(dir, "src/lib"), { recursive: true });
    put(dir, "src/lib/victim.txt", "baseline content");
    sh(dir, "add", "-A");
    sh(dir, "commit", "-qm", "lib");
    const b = await createBaseline(dir, file);
    // Claude swaps the folder for a link to somewhere else, and that file differs there
    rmSync(join(dir, "src/lib"), { recursive: true });
    symlinkSync(outside, join(dir, "src/lib"));
    const { discardChanges } = await import("../src/sessionDiff.ts");
    await discardChanges(b).catch(() => undefined);
    expect(readFileSync(join(outside, "victim.txt"), "utf8")).toBe("untouched");
    // the link itself was removed and the folder put back for real, or the path refused: never written through
    expect(existsSync(join(outside, "lib"))).toBe(false);
  });
});

describe("discardChanges never deletes a folder", () => {
  test("a folder where a file was is refused and reported, not removed", async () => {
    const { existsSync } = await import("node:fs");
    const { dir, file } = await project("folder-in-way", true);
    put(dir, ".gitignore", "*.log\n");
    sh(dir, "add", ".gitignore");
    sh(dir, "commit", "-qm", "ignore logs");
    const b = await createBaseline(dir, file);
    // a folder where the file was, holding something git doesn't track (so no "added" file explains it)
    rmSync(join(dir, "src/Old.tsx"));
    mkdirSync(join(dir, "src/Old.tsx"));
    put(dir, "src/Old.tsx/precious.log", "keep me");
    const { discardChanges } = await import("../src/sessionDiff.ts");
    await expect(discardChanges(b)).rejects.toThrow("src/Old.tsx");
    expect(existsSync(join(dir, "src/Old.tsx/precious.log"))).toBe(true);
  });
});

describe("discardChanges: only some files", () => {
  test("restores only the files asked for; unknown or ../ paths restore nothing", async () => {
    const { readFileSync, existsSync } = await import("node:fs");
    const { dir, file } = await project("only", true);
    const b = await createBaseline(dir, file);
    const app = readFileSync(join(dir, "src/App.tsx"), "utf8");
    const old = readFileSync(join(dir, "src/Old.tsx"), "utf8");
    put(dir, "src/App.tsx", app + "// x\n");
    put(dir, "src/Old.tsx", old + "// y\n");
    put(dir, "src/New.tsx", component("New"));
    const { discardChanges, parseDiscardFiles } = await import("../src/sessionDiff.ts");
    expect(await discardChanges(b, ["../only/src/App.tsx", "nope.ts", "/etc/passwd"])).toEqual([]);
    expect(readFileSync(join(dir, "src/App.tsx"), "utf8")).toBe(app + "// x\n");
    expect(await discardChanges(b, ["src/App.tsx"])).toEqual(["src/App.tsx"]);
    expect(readFileSync(join(dir, "src/App.tsx"), "utf8")).toBe(app);
    expect(readFileSync(join(dir, "src/Old.tsx"), "utf8")).toBe(old + "// y\n");
    expect(existsSync(join(dir, "src/New.tsx"))).toBe(true);
    expect(await discardChanges(b, ["src/New.tsx"])).toEqual(["src/New.tsx"]);
    expect(existsSync(join(dir, "src/New.tsx"))).toBe(false);
    expect(parseDiscardFiles(undefined)).toBeUndefined();
    expect(parseDiscardFiles("x")).toHaveProperty("error");
    expect(parseDiscardFiles([1])).toHaveProperty("error");
    expect(parseDiscardFiles(["a"])).toEqual(["a"]);
  });

  test("either side of a rename matches", async () => {
    const { readFileSync, existsSync, renameSync } = await import("node:fs");
    const { dir, file } = await project("only-rename", true);
    const b = await createBaseline(dir, file);
    const old = readFileSync(join(dir, "src/Old.tsx"), "utf8");
    renameSync(join(dir, "src/Old.tsx"), join(dir, "src/Older.tsx"));
    const { discardChanges } = await import("../src/sessionDiff.ts");
    expect(await discardChanges(b, ["src/Older.tsx"])).toEqual(["src/Old.tsx"]);
    expect(readFileSync(join(dir, "src/Old.tsx"), "utf8")).toBe(old);
    expect(existsSync(join(dir, "src/Older.tsx"))).toBe(false);
  });
});
