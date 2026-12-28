import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WorktreeList } from "@pervidere/schema";
import { gitBranchRequest } from "../src/gitBranchRoutes.ts";
import type { ThreadsCtx } from "../src/threads.ts";
import { gitCreateWorktree, gitRemoveWorktree, listWorktrees, parseStatusV2, parseWorktreeList, worktreeFolder } from "../src/worktrees.ts";

/* The Projects panel's server side: worktrees listed by repository, Start work's new worktree, Remove. */

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-wt-")));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const g = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
let n = 0;
function repo(pkg?: object) {
  const dir = join(tmp, `r${n++}`);
  mkdirSync(dir);
  g(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "one\n");
  if (pkg) writeFileSync(join(dir, "package.json"), JSON.stringify(pkg));
  g(dir, "add", ".");
  g(dir, "commit", "-qm", "first");
  return dir;
}
const ctx = (over: Partial<ThreadsCtx> = {}): ThreadsCtx => ({ threadsRoot: join(tmp, "threads"), worktreesRoot: join(tmp, "wts"), dataDir: tmp, knownRoot: () => true, ...over });
const issue = { plugin: "jira", view: "issues", row: "PV-142", kicker: "PV-142", title: "Projects panel in the sidebar", url: "https://acme.atlassian.net/browse/PV-142" };

describe("parsers", () => {
  test("worktree list --porcelain", () => {
    const out = "worktree /a\nHEAD 1111111111\nbranch refs/heads/main\n\nworktree /b\nHEAD 2222222222\ndetached\nlocked reason\n\nworktree /c\nHEAD 3333\nbranch refs/heads/x/y\nprunable gitdir file points to non-existent location\n";
    expect(parseWorktreeList(out)).toEqual([
      { path: "/a", head: "1111111111", branch: "main" },
      { path: "/b", head: "2222222222", detached: true, locked: true },
      { path: "/c", head: "3333", branch: "x/y", prunable: true },
    ]);
  });
  test("status v2: upstream, ahead/behind, changed", () => {
    expect(parseStatusV2("# branch.oid abc\n# branch.head main\n# branch.upstream origin/main\n# branch.ab +2 -1\n1 .M N... 100644 100644 100644 a a a.txt\n? new.txt\n")).toEqual({ upstream: "origin/main", ahead: 2, behind: 1, changed: 2 });
    expect(parseStatusV2("# branch.head main\n")).toEqual({ changed: 0 });
  });
  test("worktree folder: per repository, by branch, never an existing folder", () => {
    const root = join(tmp, "f");
    const a = worktreeFolder(root, "/x/shop-web", "PV-142/Projects panel");
    expect(a.startsWith(join(root, "shop-web-"))).toBe(true);
    expect(a.endsWith("pv-142-projects-panel")).toBe(true);
    mkdirSync(a, { recursive: true });
    expect(worktreeFolder(root, "/x/shop-web", "PV-142/Projects panel")).toBe(`${a}-2`);
  });
});

describe("Start work → list → remove", () => {
  test("a ticket's worktree is made beside the checkout, listed with its ticket, then removed", async () => {
    const dir = repo({ name: "shop-web", version: "2.3.1" });
    const before = g(dir, "rev-parse", "--abbrev-ref", "HEAD");
    const r = await gitCreateWorktree(ctx(), dir, "pv-142-projects-panel", undefined, issue);
    expect(r.status).toBe(200);
    const made = r.body as { tree: string; dir: string; branch: string; base: string; linked: boolean };
    expect(made).toMatchObject({ branch: "pv-142-projects-panel", base: "HEAD", linked: true });
    expect(made.tree.startsWith(join(tmp, "wts"))).toBe(true);
    expect(existsSync(join(made.tree, "a.txt"))).toBe(true);
    // the open checkout didn't move
    expect(g(dir, "rev-parse", "--abbrev-ref", "HEAD")).toBe(before);

    writeFileSync(join(made.tree, "b.txt"), "new\n");
    const l = await listWorktrees(ctx(), [dir, join(tmp, "nope")]);
    expect(l.status).toBe(200);
    const list = l.body as WorktreeList;
    expect(list.folders[0]).toMatchObject({ path: dir, pkg: { name: "shop-web", version: "2.3.1" } });
    expect(list.folders[1]).toMatchObject({ missing: true });
    expect(list.repos).toHaveLength(1);
    const [main, wt] = list.repos[0]!.worktrees;
    expect(main).toMatchObject({ kind: "main", branch: "main", tree: dir, changed: 0 });
    expect(wt).toMatchObject({ kind: "worktree", app: true, branch: "pv-142-projects-panel", changed: 1, issue: { kicker: "PV-142" } });

    // uncommitted changes: refused unless forced; the branch kept when it isn't merged… here it is merged (same commit)
    const refused = await gitRemoveWorktree(ctx(), dir, made.tree, true, false);
    expect(refused.status).toBe(409);
    const ok = await gitRemoveWorktree(ctx(), dir, made.tree, true, true);
    expect(ok.status).toBe(200);
    expect(existsSync(made.tree)).toBe(false);
    expect(g(dir, "branch", "--list", "pv-142-projects-panel")).toBe("");
  });

  test("refusals: main checkout, an existing branch, a pervidere/ branch, a bad base", async () => {
    const dir = repo();
    expect((await gitRemoveWorktree(ctx(), dir, dir, false, false)).status).toBe(400);
    g(dir, "branch", "taken");
    expect((await gitCreateWorktree(ctx(), dir, "taken", undefined, undefined)).status).toBe(409);
    expect((await gitCreateWorktree(ctx(), dir, "pervidere/x", undefined, undefined)).status).toBe(400);
    expect((await gitCreateWorktree(ctx(), dir, "ok", "--upload-pack=x", undefined)).status).toBe(400);
    expect((await gitCreateWorktree(ctx(), dir, "ok", "no-such-ref", undefined)).status).toBe(400);
  });

  test("a user's own worktree and a folder without git are listed; the router answers", async () => {
    const dir = repo();
    const own = join(tmp, `own${n}`);
    g(dir, "worktree", "add", "-q", "-b", "hotfix/1.2.1", own);
    const plain = join(tmp, `plain${n}`);
    mkdirSync(plain);
    const r = await gitBranchRequest("/worktrees", "POST", "application/json", { paths: [dir, plain, own] }, ctx());
    expect(r.status).toBe(200);
    const list = r.body as WorktreeList;
    expect(list.folders.find((f) => f.path === plain)?.repo).toBeUndefined();
    // the checkout and its own worktree are one repository
    expect(list.repos).toHaveLength(1);
    expect(list.repos[0]!.worktrees.map((w) => [w.kind, w.branch, !!w.app])).toEqual([
      ["main", "main", false],
      ["worktree", "hotfix/1.2.1", false],
    ]);
    expect((await gitBranchRequest("/worktrees", "POST", "application/json", { paths: "x" }, ctx())).status).toBe(400);
  });
});

test("IDE-65 a worktree asked for in a chat is marked with it, and only that one", async () => {
  const dir = repo();
  expect((await gitCreateWorktree(ctx(), dir, "fix/header", undefined, undefined, "Main chat")).status).toBe(200);
  expect((await gitCreateWorktree(ctx(), dir, "plain", undefined, undefined)).status).toBe(200);
  expect((await gitCreateWorktree(ctx(), dir, "bad", undefined, undefined, "two\nlines")).status).toBe(400);
  const { worktrees } = ((await listWorktrees(ctx(), [dir])).body as WorktreeList).repos[0]!;
  expect(worktrees.map((w) => [w.branch, w.chat])).toEqual([["main", undefined], ["fix/header", "Main chat"], ["plain", undefined]]);
});
