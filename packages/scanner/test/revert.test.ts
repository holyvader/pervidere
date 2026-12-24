import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectChanges, revertFiles, revertProject } from "../src/revert.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "pv-revert-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
const put = (file: string, text: string) => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text);
};

describe("Revert all changes", () => {
  test("GIT-5 the project folder back to its last commit, the rest of the repo untouched; a backup brings it back", async () => {
    const repo = join(root, "mono");
    const web = join(repo, "web");
    put(join(web, "src/App.tsx"), "app v1\n");
    put(join(web, "src/Old.tsx"), "old\n");
    put(join(web, ".gitignore"), "*.log\n");
    put(join(repo, "api/server.ts"), "api v1\n");
    sh(repo, "init", "-q");
    sh(repo, "add", "-A");
    sh(repo, "commit", "-qm", "init");

    put(join(web, "src/App.tsx"), "app v2\n"); // modified
    rmSync(join(web, "src/Old.tsx")); // deleted
    put(join(web, "src/New.tsx"), "new\n"); // new
    put(join(web, "src/Staged.tsx"), "staged\n");
    sh(repo, "add", "web/src/Staged.tsx"); // added (staged)
    put(join(web, "debug.log"), "ignored\n"); // ignored: stays
    put(join(web, ".explorer/cache/x.json"), "{}"); // the scanner's cache: stays
    put(join(repo, "api/server.ts"), "api v2\n"); // another package: stays

    expect((await projectChanges(web)).map((c) => `${c.status} ${c.path}`).sort()).toEqual(["added src/Staged.tsx", "deleted src/Old.tsx", "modified src/App.tsx", "new src/New.tsx"]);
    const r = await revertProject(web);
    expect(r.reverted).toBe(4);
    expect(r.backup).toMatch(/^[0-9a-f]{40}$/);

    expect(readFileSync(join(web, "src/App.tsx"), "utf8")).toBe("app v1\n");
    expect(readFileSync(join(web, "src/Old.tsx"), "utf8")).toBe("old\n");
    expect(existsSync(join(web, "src/New.tsx"))).toBe(false);
    expect(existsSync(join(web, "src/Staged.tsx"))).toBe(false);
    expect(existsSync(join(web, "debug.log"))).toBe(true);
    expect(existsSync(join(web, ".explorer/cache/x.json"))).toBe(true);
    expect(readFileSync(join(repo, "api/server.ts"), "utf8")).toBe("api v2\n");
    expect(await projectChanges(web)).toEqual([]);

    // the backup has everything that was reverted
    sh(repo, "checkout", r.backup!, "--", "web");
    expect(readFileSync(join(web, "src/App.tsx"), "utf8")).toBe("app v2\n");
    expect(readFileSync(join(web, "src/New.tsx"), "utf8")).toBe("new\n");
  });

  test("nothing to revert; outside git; a repository without commits", async () => {
    const clean = join(root, "clean");
    put(join(clean, "a.ts"), "a\n");
    sh(clean, "init", "-q");
    sh(clean, "add", "-A");
    sh(clean, "commit", "-qm", "init");
    expect(await revertProject(clean)).toEqual({ reverted: 0, backup: null });

    const plain = join(root, "plain");
    put(join(plain, "a.ts"), "a\n");
    expect(revertProject(plain)).rejects.toThrow("isn't in a git repository");

    const fresh = join(root, "fresh");
    put(join(fresh, "a.ts"), "a\n");
    sh(fresh, "init", "-q");
    expect(revertProject(fresh)).rejects.toThrow("no commit yet");
  });

  test("GIT-5 selected files: only those, with one backup; the rest stays changed; bad paths touch nothing", async () => {
    const repo = join(root, "pick");
    put(join(repo, "a.ts"), "a1\n");
    put(join(repo, "b.ts"), "b1\n");
    put(join(repo, "c.ts"), "c1\n");
    sh(repo, "init", "-q");
    sh(repo, "add", "-A");
    sh(repo, "commit", "-qm", "init");
    put(join(repo, "a.ts"), "a2\n");
    put(join(repo, "b.ts"), "b2\n");
    put(join(repo, "c.ts"), "c2\n");
    put(join(repo, "new.ts"), "new\n");
    await expect(revertFiles(repo, [{ file: "a.ts" }, { file: "../x" }])).rejects.toThrow("Not a project file");
    expect(readFileSync(join(repo, "a.ts"), "utf8")).toBe("a2\n");
    const r = await revertFiles(repo, [{ file: "a.ts" }, { file: "new.ts" }]);
    expect(r.reverted).toBe(2);
    expect(r.backup).toMatch(/^[0-9a-f]{40}$/);
    expect(readFileSync(join(repo, "a.ts"), "utf8")).toBe("a1\n");
    expect(existsSync(join(repo, "new.ts"))).toBe(false);
    expect(readFileSync(join(repo, "b.ts"), "utf8")).toBe("b2\n");
    expect(sh(repo, "show", `${r.backup}:new.ts`)).toBe("new\n");
    expect(await revertFiles(repo, [])).toEqual({ reverted: 0, backup: null });
  });
});
