import { describe, expect, test } from "bun:test";
import type { GitRefBranch, GitRefs, GitRequest } from "@pervidere/schema";
import { branchAria, branchRequest, branchTip, counters, flowWords, GROUP_CAP, groupKeys, treeRows } from "../src/lib/gitBranchesTree.ts";

const br = (name: string, extra: Partial<GitRefBranch> = {}): GitRefBranch => {
  const remote = extra.remote ?? false;
  return { name, ref: remote ? `refs/remotes/${name}` : `refs/heads/${name}`, sha: "a".repeat(40), remote, subject: "s", date: "2026-12-01T10:00:00Z", ...extra };
};

const refs = (over: Partial<GitRefs> = {}): GitRefs => ({
  repo: null,
  head: { sha: "b".repeat(40), branch: "main" },
  local: [br("main", { current: true }), br("feat/login"), br("feat/search"), br("fix/one"), br("develop")],
  remote: [br("origin/main", { remote: true }), br("origin/feat/login", { remote: true }), br("upstream/main", { remote: true })],
  tags: [{ name: "v1.0.0", sha: "c".repeat(40), annotated: true }],
  ...over,
});

const labels = (rows: ReturnType<typeof treeRows>) => rows.map((r) => `${"  ".repeat(r.depth)}${r.kind === "tag" ? r.tag.name : r.kind === "more" ? `more ${r.count}` : r.label}`);

describe("treeRows", () => {
  test("HEAD, Local with prefix groups, Remote per remote, Tags", () => {
    expect(labels(treeRows(refs()))).toEqual([
      "HEAD → main",
      "Local",
      "  develop",
      "  fix/one",
      "  main",
      "  feat/",
      "    login",
      "    search",
      "Remote",
      "  origin",
      "    feat/login",
      "    main",
      "  upstream",
      "    main",
      "Tags",
      "  v1.0.0",
    ]);
  });

  test("detached HEAD names its sha", () => {
    expect(treeRows(refs({ head: { sha: "1234567890abcdef" } }))[0]).toMatchObject({ kind: "head", label: "HEAD detached at 1234567" });
  });

  test("favourites come first and mark their rows", () => {
    const rows = treeRows(refs(), { favourites: ["refs/heads/feat/search"] });
    expect(labels(rows).slice(1, 3)).toEqual(["Favorites", "  feat/search"]);
    expect(rows.filter((r) => r.kind === "branch" && r.favourite).length).toBe(2);
  });

  test("closed groups hide their rows; the filter opens every group with a match", () => {
    const closed = new Set(["local", "remote/origin"]);
    const rows = treeRows(refs(), { closed });
    expect(rows.find((r) => r.key === "local")).toMatchObject({ open: false, count: 5 });
    expect(rows.some((r) => r.kind === "branch" && r.branch.name === "develop")).toBe(false);
    const filtered = treeRows(refs(), { closed, filter: "LOGIN" });
    expect(labels(filtered)).toEqual(["HEAD → main", "Local", "  feat/login", "Remote", "  origin", "    feat/login"]);
    expect(groupKeys(filtered)).toEqual(["local", "remote", "remote/origin"]);
  });

  test("a lone prefix stays a full name", () => {
    expect(labels(treeRows(refs({ local: [br("fix/one"), br("main")], remote: [], tags: [] })))).toEqual(["HEAD → main", "Local", "  fix/one", "  main"]);
  });

  test("a group past the cap shows Show all N until asked", () => {
    const many = Array.from({ length: GROUP_CAP + 20 }, (_, i) => br(`b${String(i).padStart(4, "0")}`));
    const r = refs({ local: many, remote: [], tags: [] });
    const rows = treeRows(r);
    expect(rows.filter((x) => x.kind === "branch").length).toBe(GROUP_CAP);
    expect(rows.at(-1)).toMatchObject({ kind: "more", group: "local", count: GROUP_CAP + 20 });
    expect(treeRows(r, { showAll: new Set(["local"]) }).filter((x) => x.kind === "branch").length).toBe(GROUP_CAP + 20);
  });
});

describe("branchRequest", () => {
  const req = (n: number, extra: Partial<GitRequest>): GitRequest => ({ number: n, provider: "github", ref: `refs/pull/${n}/head`, sha: "d".repeat(40), ...extra });
  test("by head branch (open first), remote names stripped; else by tip sha", () => {
    const list = [req(1, { headBranch: "feat/login", state: "merged" }), req(2, { headBranch: "feat/login", state: "open" }), req(3, { sha: "a".repeat(40) })];
    expect(branchRequest(br("feat/login"), list)?.number).toBe(2);
    expect(branchRequest(br("origin/feat/login", { remote: true }), list)?.number).toBe(2);
    expect(branchRequest(br("other"), list)?.number).toBe(3);
    expect(branchRequest(br("other", { sha: "e".repeat(40) }), list)).toBeUndefined();
  });
});

describe("counters", () => {
  test("upstream arrows, gone, base counts, merged", () => {
    expect(counters(br("x", { upstream: "origin/x", ahead: 2, behind: 1 }), "main").map((c) => c.text)).toEqual(["↑2", "↓1"]);
    expect(counters(br("x", { upstream: "origin/x", gone: true }), "main").map((c) => c.dir)).toEqual(["gone"]);
    expect(counters(br("x", { base: { ahead: 3, behind: 4 } }), "main").map((c) => c.text)).toEqual(["+3 −4"]);
    expect(counters(br("x", { base: { ahead: 0, behind: 4 } }), "main").map((c) => c.text)).toEqual(["merged"]);
    expect(counters(br("x", { upstream: "origin/x", base: { ahead: 0, behind: 1 } }), "main").map((c) => c.text)).toEqual(["merged"]);
    expect(counters(br("main", { base: { ahead: 0, behind: 0 } }), "main")).toEqual([]);
    expect(counters(br("origin/main", { remote: true, base: { ahead: 0, behind: 0 } }), "main")).toEqual([]);
  });
});

describe("words", () => {
  test("accessible name and tooltip", () => {
    const b = br("feat/search", { current: true, upstream: "origin/feat/search", ahead: 1 });
    const r: GitRequest = { number: 12, provider: "github", ref: "refs/pull/12/head", sha: "f".repeat(40), title: "Search", author: "ann" };
    expect(branchAria(b, "main", r)).toBe("feat/search, checked out, 1 commit not pushed, pull request 12");
    const tip = branchTip(b, "main", r);
    expect(tip).toContain("Tracks origin/feat/search");
    expect(tip).toContain("Pull request #12 Search by ann (this branch differs from its head)");
  });

  test("flow words", () => {
    const fork = { sha: "1a2b3c4d5e", authorDate: "2026-12-03T12:00:00Z" };
    const merge = { sha: "9f8e7d6c5b", authorDate: "2026-12-05T12:00:00Z" };
    expect(flowWords({ forkPoint: fork, mergedBy: merge }, "main")).toBe("Branched from main at 1a2b3c4 · 3 Dec · Merged into main by 9f8e7d6 · 5 Dec");
    expect(flowWords({ forkPoint: fork, base: "develop" }, "main")).toBe("Branched from develop at 1a2b3c4 · 3 Dec · Not merged");
    expect(flowWords({ inBase: true }, "main")).toBe("In main (fast-forward)");
  });
});
