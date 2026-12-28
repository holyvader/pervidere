import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { branchIssueOf, gitCreateBranch, readBranchIssues } from "../src/gitBranch.ts";
import { gitBranchRequest } from "../src/gitBranchRoutes.ts";
import type { ThreadsCtx } from "../src/threads.ts";

/* A plugin's Create branch (spec F5.1–F5.3, review A7) and the branch ↔ ticket link (design F5.7). */

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-branch-")));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const g = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
let n = 0;
function repo() {
  const dir = join(tmp, `r${n++}`);
  mkdirSync(dir);
  g(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "a.txt"), "one\n");
  g(dir, "add", ".");
  g(dir, "commit", "-qm", "first");
  return dir;
}
const ctx = (over: Partial<ThreadsCtx> = {}): ThreadsCtx => ({ threadsRoot: join(tmp, "threads"), dataDir: tmp, knownRoot: () => true, ...over });
const state = (dir: string) => [g(dir, "rev-parse", "HEAD"), g(dir, "symbolic-ref", "-q", "HEAD"), g(dir, "for-each-ref", "--format=%(refname)")].join("|");
const issue = { plugin: "linear", view: "issues", row: "ENG-101", kicker: "ENG-101", title: "Fix login redirect", url: "https://linear.app/acme/issue/ENG-101" };

describe("gitCreateBranch", () => {
  test("F5.1 creates and switches; the working tree is byte-identical (modified + untracked files)", async () => {
    const dir = repo();
    writeFileSync(join(dir, "a.txt"), "changed\n");
    writeFileSync(join(dir, "new.txt"), "untracked\n");
    const before = g(dir, "status", "--porcelain");
    const r = await gitCreateBranch(ctx(), dir, "bartek/eng-101-fix");
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ branch: "bartek/eng-101-fix", from: "main", linked: false });
    expect(g(dir, "branch", "--show-current")).toBe("bartek/eng-101-fix");
    expect(g(dir, "status", "--porcelain")).toBe(before);
  });
  test("F5.2 refused with nothing changed", async () => {
    const dir = repo();
    g(dir, "branch", "taken");
    const s0 = state(dir);
    for (const name of ["taken", "pervidere/x", "-x", "a..b", "HEAD", "refs/heads/x", "a".repeat(101), "a b", "a~b"]) {
      const r = await gitCreateBranch(ctx(), dir, name);
      expect([name, r.status]).toEqual([name, name === "taken" ? 409 : 400]);
    }
    expect((await gitCreateBranch(ctx({ knownRoot: () => false }), dir, "ok-name")).status).toBe(400);
    const outside = join(tmp, `plain${n++}`);
    mkdirSync(outside);
    expect((await gitCreateBranch(ctx(), outside, "ok-name")).body).toMatchObject({ code: "not_repo" });
    expect(await gitCreateBranch(ctx({ workingIn: () => true }), dir, "ok-name")).toMatchObject({ status: 409, body: { code: "busy", error: "An assistant is working in this project. Try again when it's done." } });
    writeFileSync(join(dir, ".git", "MERGE_HEAD"), g(dir, "rev-parse", "HEAD"));
    expect((await gitCreateBranch(ctx(), dir, "ok-name")).body).toMatchObject({ code: "busy", error: "A merge is in progress. Finish it first." });
    rmSync(join(dir, ".git", "MERGE_HEAD"));
    mkdirSync(join(dir, ".git", "rebase-merge"));
    expect((await gitCreateBranch(ctx(), dir, "ok-name")).body).toMatchObject({ error: "A rebase is in progress. Finish it first." });
    rmSync(join(dir, ".git", "rebase-merge"), { recursive: true });
    // code review N5: a revert, and a multi-commit cherry-pick/revert between picks
    writeFileSync(join(dir, ".git", "REVERT_HEAD"), g(dir, "rev-parse", "HEAD"));
    expect((await gitCreateBranch(ctx(), dir, "ok-name")).body).toMatchObject({ code: "busy", error: "A revert is in progress. Finish it first." });
    rmSync(join(dir, ".git", "REVERT_HEAD"));
    mkdirSync(join(dir, ".git", "sequencer"));
    expect((await gitCreateBranch(ctx(), dir, "ok-name")).body).toMatchObject({ code: "busy" });
    expect(state(dir)).toBe(s0);
  });
  test("a thread's own tree is refused", async () => {
    const dir = repo();
    const threadsRoot = join(tmp, `tr${n++}`);
    const folder = join(threadsRoot, "grp", "abcd1234");
    mkdirSync(join(folder, "tree"), { recursive: true });
    writeFileSync(join(folder, ".pervidere-thread"), JSON.stringify({ dataDir: tmp, commonDir: "x", repo: dir, rootDir: dir, branch: "pervidere/x-abcd12", base: "x", id: "abcd1234" }));
    expect((await gitCreateBranch(ctx({ threadsRoot }), join(folder, "tree"), "ok-name")).body).toMatchObject({ code: "thread" });
  });
  test("F5.3 a post-checkout hook doesn't run", async () => {
    const dir = repo();
    const hook = join(dir, ".git", "hooks", "post-checkout");
    writeFileSync(hook, `#!/bin/sh\ntouch "${join(dir, "HOOK_RAN")}"\n`);
    chmodSync(hook, 0o755);
    expect((await gitCreateBranch(ctx(), dir, "hooked")).status).toBe(200);
    expect(existsSync(join(dir, "HOOK_RAN"))).toBe(false);
  });
  test("F5.4 the route: GET → 405, text/plain → 415", async () => {
    expect((await gitBranchRequest("/branch", "GET", "", undefined, ctx())).status).toBe(405);
    expect((await gitBranchRequest("/branch", "POST", "text/plain", {}, ctx())).status).toBe(415);
    expect((await gitBranchRequest("/nope", "POST", "application/json", {}, ctx())).status).toBe(404);
  });
});

describe("the ticket link (F5.7)", () => {
  test("written on create, follows a rename, gone with the branch; bad entries ignored", async () => {
    const dir = repo();
    const r = await gitCreateBranch(ctx(), dir, "eng-101-fix", issue);
    expect(r.body).toMatchObject({ linked: true });
    expect(JSON.parse(g(dir, "config", "--get", "branch.eng-101-fix.pervidereissue"))).toEqual(issue);
    expect(await readBranchIssues(dir)).toEqual({ "eng-101-fix": issue });
    g(dir, "branch", "-m", "eng-101-fix", "eng-101-renamed");
    expect(Object.keys(await readBranchIssues(dir))).toEqual(["eng-101-renamed"]);
    g(dir, "switch", "-q", "main");
    g(dir, "branch", "-D", "eng-101-renamed");
    expect(await readBranchIssues(dir)).toEqual({});
    g(dir, "config", "branch.main.pervidereissue", "{not json");
    g(dir, "config", "branch.x.pervidereissue", JSON.stringify({ ...issue, url: "http://linear.app/x" }));
    expect(await readBranchIssues(dir)).toEqual({});
  });
  test("code review N4: branches named __proto__ / constructor are plain keys", async () => {
    const dir = repo();
    await gitCreateBranch(ctx(), dir, "constructor", issue);
    g(dir, "config", "branch.__proto__.pervidereissue", JSON.stringify({ ...issue, row: "ENG-2", kicker: "ENG-2" }));
    const out = await readBranchIssues(dir);
    expect(Object.getPrototypeOf(out)).toBe(null);
    expect(Object.keys(out).sort()).toEqual(["__proto__", "constructor"]);
    expect(out["__proto__"]?.row).toBe("ENG-2");
    expect(out["toString"]).toBeUndefined();
  });
  test("attached to a branch that exists, changed, detached: the branch and its files stay", async () => {
    const dir = repo();
    g(dir, "branch", "hotfix");
    const before = { head: g(dir, "rev-parse", "HEAD"), refs: g(dir, "for-each-ref"), status: g(dir, "status", "--porcelain") };
    const post = (body: object) => gitBranchRequest("/branch-issue", "POST", "application/json", { path: dir, branch: "hotfix", ...body }, ctx());
    expect(await post({ issue })).toEqual({ status: 200, body: { ok: true, linked: true } });
    expect(await readBranchIssues(dir)).toEqual({ hotfix: issue });
    const other = { ...issue, row: "ENG-107", kicker: "ENG-107", title: "Cache the session list" };
    expect((await post({ issue: other })).status).toBe(200);
    expect(await readBranchIssues(dir)).toEqual({ hotfix: other });
    // refused: nothing it could link to, or no ticket the app can keep (the link stays)
    expect(await post({ branch: "nope", issue })).toMatchObject({ status: 404, body: { error: "There's no branch named nope." } });
    expect((await post({ issue: { ...issue, url: "http://linear.app/x" } })).status).toBe(400);
    expect((await post({ issue: null })).status).toBe(400);
    expect((await post({ branch: "-x", issue })).status).toBe(400);
    expect(await readBranchIssues(dir)).toEqual({ hotfix: other });
    expect((await post({})).status).toBe(200);
    expect(await readBranchIssues(dir)).toEqual({});
    expect({ head: g(dir, "rev-parse", "HEAD"), refs: g(dir, "for-each-ref"), status: g(dir, "status", "--porcelain") }).toEqual(before);
  });
  test("unlink; validation", async () => {
    const dir = repo();
    await gitCreateBranch(ctx(), dir, "eng-1", issue);
    expect((await gitBranchRequest("/branch-issue", "POST", "application/json", { path: dir, branch: "eng-1" }, ctx())).status).toBe(200);
    expect(await readBranchIssues(dir)).toEqual({});
    expect(branchIssueOf({ ...issue, url: "javascript:x" })).toBeUndefined();
    expect(branchIssueOf({ ...issue, title: "x".repeat(301) })).toBeUndefined();
    expect(branchIssueOf({ ...issue, plugin: "../x" })).toBeUndefined();
    expect(branchIssueOf(issue)).toEqual(issue);
  });
});
