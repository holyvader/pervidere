import { describe, expect, test } from "bun:test";
import type { GitRefs, GitRequest } from "@rae/schema";
import { requestLabel } from "../src/lib/compareDialog.ts";
import { baseBranchOf } from "../src/lib/branches.ts";
import { branchBase, branchRequest, checkoutRequest, commitLabel, commitRequest, compareTwoRequest, currentRequest, rangeLabel, rangeRequest, requestOf, worktreeRequest } from "../src/lib/gitCompare.ts";

const S = (c: string) => c.repeat(40);
const refs = {
  repo: { root: "/r", head: S("1"), branch: "main", defaultBranch: "main" },
  local: [{ name: "main", sha: S("1") }, { name: "feat/search", sha: S("2") }, { name: "fix/typo", sha: S("3") }],
  remote: [{ name: "origin/main", sha: S("1"), remote: true }, { name: "origin/feat/search", sha: S("4"), remote: true }, { name: "origin/release/1.0", sha: S("5"), remote: true }, { name: "origin/develop", sha: S("6"), remote: true }],
  tags: [],
} as unknown as GitRefs;
const pr: GitRequest = { number: 12, provider: "github", ref: "refs/pull/12/head", sha: S("4"), headBranch: "feat/search", baseBranch: "main", title: "Search", state: "open" };

describe("requests for a commit, a range, the working tree (F8)", () => {
  test("a commit against its first parent; none for a root", () => {
    expect(commitRequest({ sha: S("a"), parents: [S("b"), S("c")] })).toEqual({ base: `${S("a")}~1`, head: S("a"), against: "base" });
    expect(commitRequest({ sha: S("a"), parents: [] })).toBeUndefined();
  });
  test("a range is inclusive of its oldest; Compare the two is not", () => {
    expect(rangeRequest(S("f"), { sha: S("e"), parents: [S("d")] })).toEqual({ base: `${S("e")}~1`, head: S("f"), against: "base" });
    expect(rangeRequest(S("f"), { sha: S("a"), parents: [] })).toBeUndefined();
    expect(compareTwoRequest(S("f"), S("e"))).toEqual({ base: S("e"), head: S("f"), against: "base" });
  });
  test("working tree and current", () => {
    expect(worktreeRequest(S("a"))).toEqual({ base: S("a"), worktree: true, against: "base" });
    expect(currentRequest("feat")).toEqual({ base: "feat", head: "HEAD", against: "base" });
    expect(currentRequest("feat", true)).toEqual({ base: "HEAD", head: "feat", against: "base" });
  });
});

describe("what changed on this branch (A9)", () => {
  test("the base: the request's target when here, else the default branch", () => {
    expect(branchBase(refs, pr)).toBe("main");
    expect(branchBase(refs, { ...pr, baseBranch: "develop" })).toBe("origin/develop");
    expect(branchBase(refs, { ...pr, baseBranch: "gone" })).toBe("main");
    expect(baseBranchOf(["x", "master"], null)).toBe("master");
    expect(baseBranchOf(["origin/trunk"], { defaultBranch: "trunk" })).toBe("origin/trunk");
  });
  test("a local tip ahead of the request's head: the branch form (unpushed commits show)", () => {
    expect(branchRequest(refs.local[1]!, refs, [pr])).toEqual({ base: "main", head: "feat/search", against: "merge-base" });
  });
  test("tips equal: the request form, so review threads load", () => {
    expect(branchRequest(refs.remote[1]!, refs, [pr])).toEqual({ base: "main", request: "refs/pull/12/head", against: "merge-base", requestInfo: { title: "Search", author: undefined, url: undefined } });
  });
  test("no request, a remote-only branch, the base branch itself", () => {
    expect(branchRequest(refs.local[2]!, refs, [pr])).toEqual({ base: "main", head: "fix/typo", against: "merge-base" });
    expect(branchRequest(refs.remote[2]!, refs, [])).toEqual({ base: "main", head: "origin/release/1.0", against: "merge-base" });
    expect(branchRequest(refs.local[0]!, refs, [])).toBeUndefined();
  });
  test("the request of a branch by its name, open ones first", () => {
    expect(requestOf({ name: "origin/feat/search", remote: true }, [pr])).toBe(pr);
    expect(requestOf({ name: "fix/typo" }, [pr])).toBeUndefined();
    const merged = { ...pr, number: 7, state: "merged" as const };
    expect(requestOf({ name: "feat/search" }, [merged, pr])).toBe(pr);
  });
  test("the checkout with uncommitted changes: its commits, or with the changes", () => {
    expect(checkoutRequest("main", false)).toEqual({ base: "main", head: "HEAD", against: "merge-base" });
    expect(checkoutRequest("main", true)).toEqual({ base: "main", worktree: true, against: "merge-base" });
  });
});

describe("the dialog's title (F8.14)", () => {
  test("commit, range, branch, PR, MR, working tree", () => {
    expect(requestLabel({ base: `${S("a")}~1`, head: S("a"), against: "base" })).toBe("aaaaaaa");
    expect(commitLabel(S("a"), "Add login form")).toBe("aaaaaaa Add login form");
    expect(requestLabel({ base: `${S("e")}~1`, head: S("f"), against: "base" })).toBe("eeeeeee..fffffff");
    expect(rangeLabel(S("f"), S("e"), 5)).toBe("eeeeeee..fffffff (5 commits)");
    expect(requestLabel({ base: S("e"), head: S("f"), against: "base" })).toBe("eeeeeee..fffffff");
    expect(requestLabel({ base: "main", head: "feat/x", against: "merge-base" })).toBe("feat/x");
    expect(requestLabel({ base: "main", request: "refs/pull/12/head", requestInfo: { title: "Search" } })).toBe("#12 Search");
    expect(requestLabel({ base: "main", request: "refs/merge-requests/7/head" })).toBe("!7");
    expect(requestLabel({ base: S("a"), worktree: true, against: "base" })).toBe("aaaaaaa → working tree");
    expect(requestLabel({ worktree: true })).toBe("Working tree");
  });
});
