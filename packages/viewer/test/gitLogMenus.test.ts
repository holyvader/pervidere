import { beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { GitCommit, GitRefs, GitRequest, GitTools } from "@pervidere/schema";
import {
  capRowMenu,
  childOf,
  customDatesMenu,
  errorStateMenu,
  pathOptionMenu,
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
  workspaceTabMenu,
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
  test("a Git workspace tab: Show │ Leave Git", () => {
    const f = () => {};
    expect(labels(workspaceTabMenu({ label: "Merge requests", shown: false, show: f, leave: f }))).toEqual(["Show Merge requests", "|", "Leave Git"]);
    const m = workspaceTabMenu({ label: "Log", shown: true, show: f, leave: f });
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
    // with /tools (self-hosted, Bart 2026-12-16): Provider ▸ first, the host to copy
    const tools = { remote: "origin", host: "repo.example.test", gh: { installed: true, authed: false }, glab: { installed: true, authed: true }, auto: "glab", provider: "gitlab", providerFrom: "login", detected: { provider: "gitlab", from: "login" } } as GitTools;
    const hm = hostChipMenu("why", tools);
    expect(labels(hm)).toEqual(["Provider", "Check the CLIs again", "|", "Copy the reason", "Copy the host"]);
    const prov = find(hm, "provider");
    expect(prov?.type === "submenu" && labels(prov.entries)).toEqual(["Auto (GitLab via glab)", "GitLab", "GitHub", "None"]);
    expect(prov?.type === "submenu" && prov.entries.map((e) => (e.type === "item" ? e.hint ?? "" : ""))).toEqual(["✓", "", "", ""]);
    const none = find(hostChipMenu(undefined, { ...tools, setting: "none" }), "provider");
    expect(none?.type === "submenu" && none.entries.map((e) => (e.type === "item" ? e.hint ?? "" : ""))).toEqual(["", "", "", "✓"]);
    expect(labels(hostChipMenu(undefined, { ...tools, remote: undefined }))).toEqual(["Check the CLIs again", "|", "Copy the host"]);
    // one Copy ▸, in the header's order, with what Test data means first (test report m10)
    const t = testChipMenu();
    expect(labels(t)).toEqual(["Refresh", "Fetch", "|", "Copy", "|", "Ask Claude about this repository's history"]);
    expect(labels(t).filter((l) => l === "Copy")).toHaveLength(1);
    const tc = find(t, "copy");
    expect(tc?.type === "submenu" && labels(tc.entries)).toEqual(["What Test data means", "Repository path", "Remote URL"]);
    // no two entries share a value (React keys)
    const values = t.filter((e) => "value" in e).map((e) => (e as { value: string }).value);
    expect(new Set(values).size).toBe(values.length);
    expect(labels(largeRepoMenu(() => {}))).toEqual(["Copy the command", "|", "Hide"]);
  });
  test("sash, strip, column header, uncommitted row, new-commits pill", () => {
    const f = () => {};
    expect(labels(sashMenu({ reset: f, collapse: f }))).toEqual(["Reset width", "Collapse the pane"]);
    expect(labels(stripMenu({ open: f, reset: f }))).toEqual(["Open the pane", "Reset width"]);
    expect(labels(columnHeaderMenu(f))).toEqual(["Author", "Date", "Hash", "|", "Reset column widths"]);
    const toggled: string[] = [];
    const cols = columnHeaderMenu(f, ["hash"], (c) => toggled.push(c));
    expect(cols.map((e) => e.type === "item" && !!e.icon)).toEqual([true, true, false, false, false]); // the tick: shown
    const hash = cols[2]!;
    if (hash.type === "item") hash.onSelect?.();
    expect(toggled).toEqual(["hash"]);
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
    const m = commitMenu([S("d"), S("b")]);
    expect(off(find(m, "parents"))).toBe(true);
    expect(off(find(m, "details"))).toBe(true);
    expect(off(find(m, "range"))).toBe(false);
    expect(labels(m)).toContain(`Show changes ${"b".repeat(7)}^..${"d".repeat(7)}`);
    expect(labels(m)).toContain("Compare the two");
    const copy = find(m, "copy");
    expect(copy?.type === "submenu" && labels(copy.entries)).toEqual(["Full hashes"]);
    // a range down to the root: disabled with the reason
    expect(off(find(commitMenu([S("c"), S("a")]), "range"))).toBe(true);
  });
  test("two commits not on one line: the range says it's the newer's changes since they split (test report m6)", () => {
    // c (main) and b (feat) are siblings: b isn't an ancestor of c
    const m = commitMenu([S("c"), S("b")]);
    expect(labels(m)).toContain(`Show changes on ${"c".repeat(7)} since it split from ${"b".repeat(7)}`);
    expect(labels(m).some((l) => l.includes("^.."))).toBe(false);
    expect(off(find(m, "range"))).toBe(false);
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
    expect(labels(m)).toEqual(["Show the pull request's changes", "Show #12 in Pull requests", "Open #12 on GitHub", "|", "Copy", "|", "Ask Claude about this pull request"]);
    const copy = find(m, "copy");
    expect(copy?.type === "submenu" && labels(copy.entries)).toEqual(["Link", "Number", "Title", "Branch name"]);
    expect(labels(requestChipMenu({ ...r, provider: "gitlab", url: undefined }))[0]).toBe("Show the merge request's changes");
  });
});

describe("the Commit pane's menus (F7.12)", () => {
  test("header without a selection: Copy ▸ · Ask Claude", async () => {
    const { commitHeaderMenu, multiSummaryMenu, commitFileMenu, commitFolderMenu, outsideGroupMenu } = await import("../src/components/gitlog/gitLogMenus.tsx");
    const m = commitHeaderMenu(S("c"), null);
    expect(labels(m)).toEqual(["Copy", "|", "Ask Claude about this commit"]);
    expect(labels(multiSummaryMenu([S("d"), S("b")]))).toEqual([`Show changes ${"b".repeat(7)}^..${"d".repeat(7)} in All changes`, "Compare the two", "|", "Copy"]);
    expect(labels(multiSummaryMenu([S("c"), S("b")]))[0]).toBe(`Show changes on ${"c".repeat(7)} since it split from ${"b".repeat(7)} in All changes`);
    const file = commitFileMenu({ path: "README.md", status: "modified", additions: 1, deletions: 0 }, { sha: S("c"), showDiff: () => {} });
    expect(labels(file)).toEqual(["Show diff", "Open the current file in Code", "Show history of this file", "Show in All changes", "|", "Copy", "|", "Ask Claude about this change"]);
    const copy = find(file, "copy");
    expect(copy?.type === "submenu" && labels(copy.entries)).toContain("Path at commit");
    const root = commitFileMenu({ path: "a.ts", status: "added", additions: 1, deletions: 0 }, { sha: S("a"), showDiff: () => {} });
    expect(off(find(root, "in-all-changes"))).toBe(true);
    const gone = commitFileMenu({ path: "x.txt", status: "deleted", additions: 0, deletions: 1 }, { sha: S("c"), showDiff: () => {} });
    expect(find(gone, "open-current")).toBeUndefined();
    expect(labels(commitFolderMenu("src", { expandAll: () => {}, collapseAll: () => {} }))).toEqual(["Expand all", "Collapse all", "Show history of this folder", "|", "Copy path"]);
    expect(labels(outsideGroupMenu(["../a"], { open: true, toggle: () => {} }))).toEqual(["Expand", "Collapse", "|", "Copy paths"]);
  });
});

describe("the Commit changes dialog's menus (round 2)", () => {
  test("its own menu: Show in All changes · Go to │ Close │ Copy ▸ │ Ask Claude; a root commit can't show in All changes", async () => {
    const { commitChangesMenu } = await import("../src/components/gitlog/gitLogMenus.tsx");
    let closed = 0;
    let all = 0;
    const m = commitChangesMenu(S("c"), { path: "src/a.ts", root: false, close: () => closed++, inAllChanges: () => all++ });
    expect(labels(m)).toEqual(["Show in All changes", "Go to the commit in the log", "|", "Close", "|", "Copy", "|", "Ask Claude about this commit"]);
    expect(find(m, "close")?.type === "item" && (find(m, "close") as { hint?: string }).hint).toBe("Esc");
    const copy = find(m, "copy");
    expect(copy?.type === "submenu" && labels(copy.entries)).toEqual(["Hash", "Subject", "Path of the file shown", "Path at commit"]);
    const close = find(m, "close");
    if (close?.type === "item") close.onSelect?.();
    const inAll = find(m, "in-all-changes");
    if (inAll?.type === "item") inAll.onSelect?.();
    expect([closed, all]).toEqual([1, 1]);
    const root = commitChangesMenu(S("a"), { root: true, close: () => {}, inAllChanges: () => {} });
    expect(off(find(root, "in-all-changes"))).toBe(true);
    const rootCopy = find(root, "copy");
    expect(rootCopy?.type === "submenu" && labels(rootCopy.entries)).toEqual(["Hash", "Subject"]);
  });
  test("the files list's header and empty space: Tree · Flat │ Expand all · Collapse all (tree only)", async () => {
    const { filesListMenu } = await import("../src/components/gitlog/gitLogMenus.tsx");
    let flat: boolean | undefined;
    const tree = filesListMenu({ flat: false, setFlat: (f) => (flat = f), expandAll: () => {}, collapseAll: () => {} });
    expect(labels(tree)).toEqual(["Show as tree", "Show as flat list", "|", "Expand all", "Collapse all"]);
    expect(off(find(tree, "as-tree"))).toBe(true);
    const asFlat = find(tree, "as-flat");
    if (asFlat?.type === "item") asFlat.onSelect?.();
    expect(flat).toBe(true);
    expect(labels(filesListMenu({ flat: true, setFlat: () => {}, expandAll: () => {}, collapseAll: () => {} }))).toEqual(["Show as tree", "Show as flat list"]);
  });
});

describe("branch rows (F6.10)", () => {
  test("a feature branch: navigate · favourites · copy · Ask Claude", async () => {
    const { branchMenu, tagMenu, headRowMenu, groupMenu, showAllRowMenu, branchesEmptyMenu } = await import("../src/components/gitlog/gitLogMenus.tsx");
    const feat = refs.local[1]!;
    const m = branchMenu(feat, { favourite: { on: false, toggle: () => {} }, flow: { fork: S("a") } });
    expect(labels(m)).toEqual([
      "Show history",
      "What changed on this branch (vs main)",
      "Compare with current (main)",
      "Compare with the working tree",
      "Go to where it branched",
      "Show the newest commit",
      "Open this branch's snapshot",
      "|",
      "Add to favourites",
      "|",
      "Copy",
      "|",
      "Ask Claude about this branch",
    ]);
    // the base branch has no "what changed"; the current one no "compare with current"
    const main = labels(branchMenu(refs.local[0]!));
    expect(main.some((l) => l.startsWith("What changed"))).toBe(false);
    expect(main.some((l) => l.startsWith("Compare with current"))).toBe(false);
    expect(labels(tagMenu({ name: "v1.0", sha: S("d") }))).toEqual(["Show history up to this tag", "Compare with current (main)", "|", "Copy"]);
    expect(labels(headRowMenu())).toEqual(["Show history of HEAD", "Show all history", "|", "Copy"]);
    expect(labels(groupMenu({ expandAll: () => {}, collapseAll: () => {} }))).toEqual(["Expand all", "Collapse all", "Show all history"]);
    expect(labels(showAllRowMenu({ showAll: () => {}, collapse: () => {} }))).toEqual(["Show all", "|", "Collapse the group"]);
    expect(labels(branchesEmptyMenu())).toEqual(["Refresh", "Fetch", "Clear the filter"]);
  });
  test("a linked request adds Show #12's changes and Open on the host (A9)", async () => {
    const { branchMenu } = await import("../src/components/gitlog/gitLogMenus.tsx");
    useGitLog.setState({ requests: { source: "gh", requests: [{ number: 12, provider: "github", ref: "refs/pull/12/head", sha: S("9"), headBranch: "feat", url: "https://github.com/acme/demo/pull/12", state: "open" }] } });
    const l = labels(branchMenu(refs.local[1]!));
    expect(l).toContain("Show #12's changes");
    expect(l).toContain("Open #12 on GitHub");
    useGitLog.setState({ requests: undefined });
  });
});

describe("the host line (F9)", () => {
  test("an error: Retry · Copy the text; asking: Copy only; a request: changes · host · Copy · Ask Claude", async () => {
    const { hostLineMenu, requestChipMenu } = await import("../src/components/gitlog/gitLogMenus.tsx");
    expect(labels(hostLineMenu("Couldn't ask GitHub: offline", () => {}))).toEqual(["Retry", "|", "Copy the text"]);
    expect(labels(hostLineMenu("Asking GitHub…"))).toEqual(["Copy the text"]);
    const r = { number: 7, provider: "github" as const, ref: "refs/pull/7/head", sha: S("7"), title: "Add login", url: "https://github.com/acme/demo/pull/7", state: "merged" as const };
    expect(labels(requestChipMenu(r))).toEqual(["Show the pull request's changes", "Open #7 on GitHub", "|", "Copy", "|", "Ask Claude about this pull request"]);
  });
});

describe("loadCommitRequests (F9.4)", () => {
  test("asks only when Auto picks gh / glab", async () => {
    const { hostAsks } = await import("../src/lib/gitLog.ts");
    expect(hostAsks(undefined)).toBeUndefined();
    expect(hostAsks({ auto: "git" } as never)).toBeUndefined();
    expect(hostAsks({ auto: "gh" } as never)).toBe("gh");
    expect(hostAsks({ auto: "glab" } as never)).toBe("glab");
  });
});

describe("the error state, Path completions and custom dates (code review B3, N3)", () => {
  test("Couldn't read the history: Retry · Clear filters │ Copy the error; Clear filters only with a filter on", () => {
    useGitLog.setState({ filters: { ...NO_FILTERS, refs: ["refs/heads/gone"] } });
    const m = errorStateMenu("fatal: bad revision");
    expect(labels(m)).toEqual(["Retry", "Clear filters", "|", "Copy the error"]);
    expect(find(m, "clear")).toMatchObject({ disabled: false });
    useGitLog.setState({ filters: NO_FILTERS });
    expect(find(errorStateMenu("x"), "clear")).toMatchObject({ disabled: true });
  });
  test("a path completion: Open · Show history │ Filter by this path │ Copy ▸ … │ Ask Claude; a folder has no Open", () => {
    let filtered = 0;
    const m = pathOptionMenu("src/App.tsx", false, () => filtered++);
    expect(labels(m).slice(0, 5)).toEqual(["Open", "Show history", "|", "Filter by this path", "|"]);
    expect(labels(m)).toContain("Copy");
    expect(labels(m).at(-1)).toBe("Ask Claude about this file's history");
    (find(m, "filter") as { onSelect: () => void }).onSelect();
    expect(filtered).toBe(1);
    expect(labels(pathOptionMenu("src", true, () => {})).slice(0, 1)).toEqual(["Show history of this folder"]);
  });
  test("custom dates: Apply · Cancel │ Clear the date filter", () => {
    useGitLog.setState({ filters: { ...NO_FILTERS, datePreset: "7d" } });
    const m = customDatesMenu({ apply: () => {}, cancel: () => {}, canApply: false });
    expect(labels(m)).toEqual(["Apply", "Cancel", "|", "Clear the date filter"]);
    expect(find(m, "apply")).toMatchObject({ disabled: true });
    expect(find(m, "clear-date")).toMatchObject({ disabled: false });
  });
});

describe("the diff row and the Compare list (impl review N3)", () => {
  // a diff row as the Commit pane draws it: data-a / data-b line numbers, the code cell, its section's fold button
  const row = (a?: number, b?: number, fold = true) => {
    let clicked = 0;
    const button = { click: () => clicked++ };
    const el = {
      dataset: { ...(a ? { a: String(a) } : {}), ...(b ? { b: String(b) } : {}) },
      querySelector: (sel: string) => (sel === ".pv-cdiff__code" ? { textContent: "const x = 1;" } : null),
      closest: (sel: string) => (sel === "section[data-path]" ? { querySelector: () => (fold ? button : null) } : null),
    };
    return { el: el as unknown as HTMLElement, clicks: () => clicked };
  };

  test("diffRowMenu: Copy line · Copy path:line │ Open the current file in Code · Show every line", async () => {
    const { diffRowMenu } = await import("../src/components/gitlog/gitLogMenus.tsx");
    const added = row(undefined, 12);
    const m = diffRowMenu(added.el, "src/a.ts", null);
    expect(labels(m)).toEqual(["Copy line", "Copy path:line", "|", "Open the current file in Code", "Show every line"]);
    const whole = find(m, "whole");
    if (whole?.type === "item") whole.onSelect?.();
    expect(added.clicks()).toBe(1);
    // a removed line has only the old number; a hunk with nothing folded has no Show every line
    expect(labels(diffRowMenu(row(7, undefined, false).el, "src/a.ts", null))).toEqual(["Copy line", "Copy path:line (before)", "|", "Open the current file in Code"]);
    // no line number at all (a header row): no path:line
    expect(labels(diffRowMenu(row(undefined, undefined, false).el, "src/a.ts", null))).toEqual(["Copy line", "|", "Open the current file in Code"]);
  });

  test("a Compare list branch: Compare · Show history in the Git log │ Copy branch name; history filters the log to the ref", async () => {
    const { compareBranchMenu } = await import("../src/components/git/compareMenus.tsx");
    let picked = 0;
    const m = compareBranchMenu({ name: "feat", gitRef: "refs/heads/feat", onPick: () => picked++ });
    expect(labels(m)).toEqual(["Compare", "Show history in the Git log", "|", "Copy branch name"]);
    const compare = find(m, "compare");
    if (compare?.type === "item") compare.onSelect?.();
    expect(picked).toBe(1);
    const history = find(m, "git-history");
    if (history?.type === "item") history.onSelect?.();
    expect(useGitLog.getState().filters.refs).toEqual(["refs/heads/feat"]);
  });
});
