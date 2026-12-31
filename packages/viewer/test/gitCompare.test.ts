import { describe, expect, test } from "bun:test";
import type { GitRefs, GitRequest } from "@pervidere/schema";
import { requestLabel } from "../src/lib/compareDialog.ts";
import { baseBranchOf } from "../src/lib/branches.ts";
import { branchBase, branchRequest, checkoutRequest, commitLabel, commitRequest, compareTwoRequest, currentRequest, isAncestorIn, rangeLabel, rangeRequest, rangeText, requestForm, requestOf, unrelatedNote, worktreeRequest } from "../src/lib/gitCompare.ts";

const S = (c: string) => c.repeat(40);
const refs = {
  repo: { root: "/r", head: S("1"), branch: "main", defaultBranch: "main" },
  local: [{ name: "main", sha: S("1") }, { name: "feat/search", sha: S("2") }, { name: "fix/typo", sha: S("3") }],
  remote: [{ name: "origin/main", sha: S("1"), remote: true }, { name: "origin/feat/search", sha: S("4"), remote: true }, { name: "origin/release/1.0", sha: S("5"), remote: true }, { name: "origin/develop", sha: S("6"), remote: true }],
  tags: [],
} as unknown as GitRefs;
const pr: GitRequest = { number: 12, provider: "github", ref: "refs/pull/12/head", sha: S("4"), headBranch: "feat/search", baseBranch: "main", title: "Search", state: "open" };

describe("a range of two commits not on one line (test report m6)", () => {
  // newest first, topological: m merges f2 into c; f1-f2 on feat, b-c on main, a the root
  const log = [
    { sha: S("9"), parents: [S("c"), S("8")] },
    { sha: S("8"), parents: [S("7")] },
    { sha: S("7"), parents: [S("a")] },
    { sha: S("c"), parents: [S("b")] },
    { sha: S("b"), parents: [S("a")] },
    { sha: S("a"), parents: [] },
  ];
  const index = new Map(log.map((c, i) => [c.sha, i]));
  test("isAncestorIn walks the loaded log; undefined when it leaves it", () => {
    expect(isAncestorIn(log, index, S("a"), S("9"))).toBe(true);
    expect(isAncestorIn(log, index, S("7"), S("9"))).toBe(true); // through the merge's second parent
    expect(isAncestorIn(log, index, S("b"), S("8"))).toBe(false); // main's b vs feat's 8
    expect(isAncestorIn(log, index, S("7"), S("c"))).toBe(false);
    const gappy = log.filter((c) => c.sha !== S("8")); // a filtered log
    expect(isAncestorIn(gappy, new Map(gappy.map((c, i) => [c.sha, i])), S("7"), S("9"))).toBeUndefined();
  });
  test("not on one line: the merge-base form (newest since they split), labelled so; on one line: unchanged", () => {
    expect(rangeRequest(S("8"), { sha: S("b"), parents: [S("a")] }, false)).toEqual({ base: S("b"), head: S("8"), against: "merge-base" });
    expect(rangeRequest(S("8"), { sha: S("a"), parents: [] }, false)).toEqual({ base: S("a"), head: S("8"), against: "merge-base" });
    expect(rangeRequest(S("9"), { sha: S("b"), parents: [S("a")] }, true)).toEqual({ base: `${S("b")}~1`, head: S("9"), against: "base" });
    expect(rangeText(S("8"), S("b"), false)).toBe("Show changes on 8888888 since it split from bbbbbbb");
    expect(rangeText(S("9"), S("b"), true)).toBe("Show changes bbbbbbb^..9999999");
    expect(rangeLabel(S("8"), S("b"), false)).toBe("8888888 since it split from bbbbbbb");
    expect(unrelatedNote(S("8"), S("b"))).toContain("bbbbbbb isn't an ancestor of 8888888");
  });
});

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
    // a request goes into its own branch, here or not: the comparison reads that from origin
    expect(requestForm({ ...pr, baseBranch: "gone" }, "main").base).toBe("gone");
    expect(requestForm({ ...pr, baseBranch: "develop" }, "origin/develop").base).toBe("origin/develop");
    expect(requestForm({ ...pr, baseBranch: undefined }, "main").base).toBe("main");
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
    expect(rangeLabel(S("f"), S("e"))).toBe("From eeeeeee to fffffff");
    expect(requestLabel({ base: S("e"), head: S("f"), against: "base" })).toBe("eeeeeee..fffffff");
    expect(requestLabel({ base: "main", head: "feat/x", against: "merge-base" })).toBe("feat/x");
    expect(requestLabel({ base: "main", request: "refs/pull/12/head", requestInfo: { title: "Search" } })).toBe("#12 Search");
    expect(requestLabel({ base: "main", request: "refs/merge-requests/7/head" })).toBe("!7");
    expect(requestLabel({ base: S("a"), worktree: true, against: "base" })).toBe("aaaaaaa → working tree");
    expect(requestLabel({ worktree: true })).toBe("Working tree");
  });
});
