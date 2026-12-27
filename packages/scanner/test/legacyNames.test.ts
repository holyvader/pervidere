import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isAppBranch, isAppBranchName, isStepBranch, renameSettings } from "@pervidere/schema/legacy";
import { repoOf } from "../src/git.ts";
import { gitSetProvider, gitBranchIssue, readBranchIssues } from "../src/gitBranch.ts";
import { osStore } from "../src/keychain.ts";
import type { BunSecretsApi } from "../src/keychainStore.ts";
import { isOwnMarker, readMarker, resolveThread, type ThreadsCtx, withRecords } from "../src/threads.ts";
import { finishThread } from "../src/threadsFinish.ts";

const repoRoot = join(import.meta.dir, "../../..");
let tmp: string;
let repo: string;
const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd, encoding: "utf8" }).trim();
const cfg = (key: string) => {
  try {
    return git(repo, "config", "--local", "--get", key);
  } catch {
    return undefined;
  }
};
beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-legacy-")));
  repo = join(tmp, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "x");
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("what was saved under the old name", () => {
  test("settings: every key renamed, values as they were; a newer value wins; twice changes nothing", () => {
    const old = { "rae.theme": '"nord"', "rae.diagram:/p": "{}", "rae.agentMode": '"plan"', "pervidere.agentMode": '"ask"' };
    const now = renameSettings(old);
    expect(now).toEqual({ "pervidere.theme": '"nord"', "pervidere.diagram:/p": "{}", "pervidere.agentMode": '"ask"' });
    expect(renameSettings(now)).toEqual(now);
  });

  test("plugin keys: read from the old keychain entry, saved under the new one; forgetting one forgets both", async () => {
    const m = new Map([["dev.rae.explorer.plugins/linear/api-key", "k1"]]);
    const api: BunSecretsApi = {
      get: async (o) => m.get(`${o.service}/${o.name}`) ?? null,
      set: async (o) => void m.set(`${o.service}/${o.name}`, o.value),
      delete: async (o) => m.delete(`${o.service}/${o.name}`),
    };
    const s = osStore(api);
    expect(await s.get("linear/api-key")).toBe("k1");
    expect(m.get("dev.pervidere.app.plugins/linear/api-key")).toBe("k1");
    expect(await s.get("jira/none")).toBeNull();
    await s.delete("linear/api-key");
    expect(await s.get("linear/api-key")).toBeNull();
    expect(m.size).toBe(0);
  });

  test("branches: old and new ones are the app's; others aren't", () => {
    for (const b of ["rae/x-abc123", "pervidere/x-abc123"]) expect(isAppBranch(b) && isAppBranchName(b)).toBe(true);
    for (const b of ["rae", "pervidere", "rae/"]) expect([isAppBranch(b), isAppBranchName(b)]).toEqual([false, true]);
    for (const b of ["main", "raex/y", "pervidere-x"]) expect(isAppBranchName(b)).toBe(false);
    expect([isStepBranch("rae/par-1-a"), isStepBranch("pervidere/par-1-a"), isStepBranch("rae/x")]).toEqual([true, true, false]);
  });

  test("a branch's ticket: the old link is read, a new one wins, unlinking removes both", async () => {
    const issue = { plugin: "jira", view: "issues", row: "A-1", kicker: "A-1", title: "Old" };
    git(repo, "config", "branch.main.raeissue", JSON.stringify(issue));
    expect((await readBranchIssues(repo)).main?.title).toBe("Old");
    git(repo, "config", "branch.main.pervidereissue", JSON.stringify({ ...issue, title: "New" }));
    expect((await readBranchIssues(repo)).main?.title).toBe("New");
    const ctx = { dataDir: tmp, threadsRoot: join(tmp, "threads") } as ThreadsCtx;
    expect((await gitBranchIssue(ctx, repo, "main")).status).toBe(200);
    expect(await readBranchIssues(repo)).toEqual({});
  });

  test("a remote's provider: the old setting is read; setting it again, or Auto, drops the old key", async () => {
    git(repo, "remote", "add", "origin", "https://git.example.test/a/b.git");
    git(repo, "config", "remote.origin.raeprovider", "gitlab");
    const ctx = { dataDir: tmp, threadsRoot: join(tmp, "threads") } as ThreadsCtx;
    expect((await repoOf(repo))?.remote?.setting).toBe("gitlab");
    await gitSetProvider(ctx, repo, "origin", "github");
    expect([cfg("remote.origin.pervidereprovider"), cfg("remote.origin.raeprovider")]).toEqual(["github", undefined]);
    git(repo, "config", "remote.origin.raeprovider", "gitlab");
    await gitSetProvider(ctx, repo, "origin", "auto");
    expect([cfg("remote.origin.pervidereprovider"), cfg("remote.origin.raeprovider")]).toEqual([undefined, undefined]);
  });

  test("an open thread of the old app: known, and finished like any other", async () => {
    const old = join(tmp, "dev.rae.explorer");
    const data = join(tmp, "dev.pervidere.app");
    const id = "abcdef123456";
    const folder = join(old, "threads", "h", id);
    const tree = join(folder, "tree");
    mkdirSync(folder, { recursive: true });
    mkdirSync(data);
    const base = git(repo, "rev-parse", "HEAD");
    git(repo, "worktree", "add", "-q", "-b", "rae/fix-abcdef", tree, base);
    writeFileSync(join(folder, ".rae-thread"), JSON.stringify({ dataDir: old, commonDir: join(repo, ".git"), repo, rootDir: repo, branch: "rae/fix-abcdef", base, id }));
    const ctx = { dataDir: data, threadsRoot: join(old, "threads") } as ThreadsCtx;
    expect(resolveThread(ctx, tree)).toEqual({ rootDir: repo, id });
    expect(isOwnMarker(ctx, readMarker(folder)!)).toBe(true);
    expect(isOwnMarker({ ...ctx, dataDir: repo }, readMarker(folder)!)).toBe(false);
    await withRecords(ctx, repo, (l) => void l.push({ id, rootDir: repo, title: "Fix", createdAt: "", isolated: true, dir: tree, tree, branch: "rae/fix-abcdef", base, tip: base }));
    writeFileSync(join(tree, "b.txt"), "b\n");
    await finishThread(ctx, repo, id, "apply");
    expect(readFileSync(join(repo, "b.txt"), "utf8")).toBe("b\n");
    expect(existsSync(folder)).toBe(false);
    expect(git(repo, "branch", "--list", "rae/*")).toBe("");
  });
});

describe("the old name stays in its place", () => {
  /** Where it may stand: the two files that read it, their tests, and the changelog's history. */
  const ALLOWED = ["packages/schema/src/legacy.ts", "packages/desktop/legacy.cjs", "packages/desktop/test/legacy.test.ts", "packages/scanner/test/legacyNames.test.ts", "packages/viewer/test/renamedSettings.test.ts", "CHANGELOG.md"];
  const grep = (...a: string[]) => {
    try {
      return execFileSync("git", ["grep", "-nI", ...a, "--", ".", ...ALLOWED.map((f) => `:!${f}`)], { cwd: repoRoot, encoding: "utf8" }).trim().split("\n").map((l) => l.slice(0, 160));
    } catch {
      return []; // no match
    }
  };
  test("no rae / RAE names", () => expect([...grep("-E", "(^|[^A-Za-z0-9])(__)?(rae|RAE|Rae)([^a-z]|$|issue|provider)")]).toEqual([]));
  // plugins.ts keeps the old name reserved, so no plugin can pass itself off as the app
  test("no React App Explorer", () => expect(grep("-iE", "react[ -]?app[ -]?explorer").filter((l) => !l.startsWith("packages/scanner/src/plugins.ts"))).toEqual([]));
});
