import { beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@rae/design-system";
import type { GitCommit, GitRefs, GitRequest } from "@rae/schema";
import {
  capRowMenu,
  childOf,
  columnHeaderMenu,
  commitMenu,
  emptyLogMenu,
  filterChipMenu,
  gotoRowMenu,
  graphHiddenMenu,
  headerMenu,
  hostChipMenu,
  largeRepoMenu,
  newCommitsMenu,
  noticeMenu,
  panelTabMenu,
  refPillMenu,
  requestChipMenu,
  sashMenu,
  shaLinkMenu,
  stripMenu,
  testChipMenu,
  uncommittedMenu,
} from "../src/components/gitlog/gitLogMenus.tsx";
import { useGitLog } from "../src/lib/gitLog.ts";
import { NO_FILTERS } from "../src/lib/gitLogModel.ts";

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : e.type === "label" ? `#${String(e.label)}` : String(e.label)));
const find = (es: MenuEntry[], value: string): MenuEntry | undefined => {
  for (const e of es) {
    if ("value" in e && e.value === value) return e;
    if (e.type === "submenu") {
      const f = find(e.entries, value);
      if (f) return f;
    }
  }
  return undefined;
};
const off = (e: MenuEntry | undefined) => !!(e && "disabled" in e && e.disabled);

const S = (c: string) => c.repeat(40);
const c = (s: string, parents: string[], subject: string, extra: Partial<GitCommit> = {}): GitCommit => ({ sha: S(s), parents: parents.map(S), author: "Alice Example", email: "alice@example.com", authorDate: "2026-01-05T10:00:00Z", commitDate: "2026-01-05T10:00:00Z", subject, ...extra });
const commits = [c("d", ["c", "b"], "Merge feat"), c("c", ["a"], "On main"), c("b", ["a"], "On feat"), c("a", [], "Initial commit")];
const refs = {
  repo: { root: "/r", head: S("d"), branch: "main", defaultBranch: "main", remote: { name: "origin", url: "git@github.com:acme/demo.git", provider: "github" } },
  head: { sha: S("d"), branch: "main" },
  local: [{ name: "main", ref: "refs/heads/main", sha: S("d"), current: true }, { name: "feat", ref: "refs/heads/feat", sha: S("b") }],
  remote: [{ name: "origin/main", ref: "refs/remotes/origin/main", sha: S("d"), remote: true }],
  tags: [],
  base: "main",
} as unknown as GitRefs;

beforeEach(() => {
  useGitLog.setState({ dir: "/r", phase: "ready", commits, index: new Map(commits.map((x, i) => [x.sha, i])), refs, filters: NO_FILTERS, details: {}, selected: [], status: undefined });
});

describe("panel, header and chips", () => {
  test("the Git tab: Show · Maximize / Restore · Close", () => {
    const f = () => {};
    expect(labels(panelTabMenu({ shown: false, maximized: false, show: f, toggleMax: f, close: f }))).toEqual(["Show", "Maximize the panel", "Close the panel"]);
    const m = panelTabMenu({ shown: true, maximized: true, show: f, toggleMax: f, close: f });
    expect(labels(m)).toEqual(["Show", "Restore the panel", "Close the panel"]);
    expect(off(find(m, "show"))).toBe(true);
  });
  test("header: Refresh · Fetch │ Copy │ Ask Claude", () => {
    const m = headerMenu();
    expect(labels(m)).toEqual(["Refresh", "Fetch", "|", "Copy", "|", "Ask Claude about this repository's history"]);
    const copy = find(m, "copy");
    expect(copy?.type === "submenu" && labels(copy.entries)).toEqual(["Repository path", "Remote URL"]);
    useGitLog.setState({ status: { text: "Fetching…" } });
    expect(off(find(headerMenu(), "fetch"))).toBe(true);
  });
  test("host chip, test chip, large repo hint", () => {
    expect(labels(hostChipMenu("gh isn't installed"))).toEqual(["Check the CLIs again", "|", "Copy the reason"]);
    expect(labels(hostChipMenu(undefined))).toEqual(["Check the CLIs again"]);
    const t = testChipMenu();
    expect(labels(t).slice(0, 3)).toEqual(["Copy", "|", "Refresh"]);
    // no two entries share a value (React keys)
    const values = t.filter((e) => "value" in e).map((e) => (e as { value: string }).value);
    expect(new Set(values).size).toBe(values.length);
    expect(labels(largeRepoMenu(() => {}))).toEqual(["Copy the command", "|", "Hide"]);
  });
  test("sash, strip, column header, uncommitted row, new-commits pill", () => {
    const f = () => {};
    expect(labels(sashMenu({ reset: f, collapse: f }))).toEqual(["Reset width", "Collapse the pane"]);
    expect(labels(stripMenu({ open: f, reset: f }))).toEqual(["Open the pane", "Reset width"]);
    expect(labels(columnHeaderMenu(f))).toEqual(["Reset column widths"]);
    expect(labels(uncommittedMenu())).toEqual(["Show all changes", "Show the Changes view"]);
    expect(labels(newCommitsMenu(f))).toEqual(["Show them (scroll to top)"]);
  });
  test("notice, cap row, graph note, filter chip, Go to row, empty log", () => {
    expect(labels(noticeMenu(S("a")))).toEqual(["Show its history", "Clear filters and try again", "|", "Copy hash"]);
    expect(labels(capRowMenu())).toEqual(["Clear filters", "|", "Copy the message"]);
    expect(off(find(capRowMenu(), "clear"))).toBe(true);
    expect(labels(graphHiddenMenu())).toEqual(["Clear filters", "|", "Copy"]);
    useGitLog.setState({ filters: { refs: [], author: "Bob" } });
    expect(labels(filterChipMenu("author"))).toEqual(["Clear this filter", "Clear all", "|", "Copy value"]);
    expect(off(find(capRowMenu(), "clear"))).toBe(false);
    expect(labels(gotoRowMenu(S("a"), () => {}))).toEqual(["Go", "|", "Copy hash"]);
    expect(labels(emptyLogMenu()).slice(0, 2)).toEqual(["Clear all", "Refresh"]);
    expect(labels(shaLinkMenu(S("a")))).toEqual(["Go to", "|", "Copy hash"]);
  });
});

describe("commit row", () => {
  test("one commit: navigate · own · copy · Ask Claude, in that order", () => {
    const m = commitMenu([S("c")]);
    expect(labels(m)).toEqual([
      "Show details",
      "Show changes in All changes",
      "Compare with the working tree",
      "Go to parent",
      "Go to child",
      "|",
      "Show only this branch's history",
      "Filter by author “Alice Example”",
      "|",
      "Copy",
      "|",
      "Ask Claude about this commit",
    ]);
    const copy = find(m, "copy");
    expect(copy?.type === "submenu" && labels(copy.entries)).toEqual(["Short hash", "Full hash", "Subject", "Full message", "Author and email", "Link to the commit"]);
    expect(childOf(S("c"))).toBe(S("d"));
    expect(off(find(m, "child"))).toBe(false);
  });
  test("the root commit can't be shown in All changes (F8.4), the link needs a host (F4.10)", () => {
    const m = commitMenu([S("a")]);
    const e = find(m, "all-changes");
    expect(off(e)).toBe(true);
    expect(e && "hint" in e && e.hint).toBe("The first commit has nothing to compare with");
    expect(find(m, "parents")?.type === "submenu" && off(find(m, "parents"))).toBe(true);
    useGitLog.setState({ refs: { ...refs, repo: { ...refs.repo!, remote: { name: "origin", url: "https://example.com/x.git" } } } });
    expect(find(commitMenu([S("c")]), "copy:link")).toBeUndefined();
  });
  test("a merge's parents are each listed", () => {
    const p = find(commitMenu([S("d")]), "parents");
    expect(p?.type === "submenu" && labels(p.entries)).toEqual([`${"c".repeat(7)} On main`, `${"b".repeat(7)} On feat`]);
  });
  test("two selected: single-commit entries disabled, the range ones on (F4.9)", () => {
    const m = commitMenu([S("c"), S("b")]);
    expect(off(find(m, "parents"))).toBe(true);
    expect(off(find(m, "details"))).toBe(true);
    expect(off(find(m, "range"))).toBe(false);
    expect(labels(m)).toContain(`Show changes ${"b".repeat(7)}^..${"c".repeat(7)}`);
    expect(labels(m)).toContain("Compare the two");
    const copy = find(m, "copy");
    expect(copy?.type === "submenu" && labels(copy.entries)).toEqual(["Full hashes"]);
    // a range down to the root: disabled with the reason
    expect(off(find(commitMenu([S("c"), S("a")]), "range"))).toBe(true);
  });
  test("branches containing it come from the details (max 10)", () => {
    useGitLog.setState({ details: { [S("c")]: { files: [], branches: ["main", "origin/main"] } } });
    const only = find(commitMenu([S("c")]), "only-branch");
    expect(only?.type === "submenu" && labels(only.entries)).toEqual(["main", "origin/main"]);
  });
});

describe("ref pills and request chips", () => {
  test("a branch pill, the base branch's has no 'what changed'", () => {
    const m = refPillMenu({ kind: "local", name: "feat" });
    expect(labels(m)).toEqual(["Show this branch's history", "What changed on this branch", "Reveal in the Branches pane", "|", "Copy name"]);
    expect(off(find(refPillMenu({ kind: "head", name: "main", remote: "origin" }), "what-changed"))).toBe(true);
  });
  test("a tag pill", () => {
    expect(labels(refPillMenu({ kind: "tag", name: "v1.0" }))).toEqual(["Show history up to this tag", "Reveal in the Branches pane", "|", "Copy name"]);
  });
  test("a request chip", () => {
    const r: GitRequest = { number: 12, provider: "github", ref: "refs/pull/12/head", sha: S("b"), title: "Search", headBranch: "feat", url: "https://github.com/acme/demo/pull/12" };
    const m = requestChipMenu(r);
    expect(labels(m)).toEqual(["Show the pull request's changes", "Open #12 on GitHub", "|", "Copy", "|", "Ask Claude about this pull request"]);
    const copy = find(m, "copy");
    expect(copy?.type === "submenu" && labels(copy.entries)).toEqual(["Link", "Number", "Title", "Branch name"]);
    expect(labels(requestChipMenu({ ...r, provider: "gitlab", url: undefined }))[0]).toBe("Show the merge request's changes");
  });
});
