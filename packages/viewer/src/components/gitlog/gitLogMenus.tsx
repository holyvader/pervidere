import type { MenuEntry } from "@rae/design-system";
import {
  IconAgent,
  IconBranch,
  IconCommit,
  IconCopy,
  IconDiff,
  IconDownload,
  IconFilter,
  IconHistory,
  IconLink,
  IconMaximize,
  IconMinimize,
  IconPullRequest,
  IconRescan,
  IconTag,
  IconUser,
} from "@rae/design-system/icons";
import type { GitRequest } from "@rae/schema";
import { keyHint } from "../../lib/keymap.ts";
import { clearFilter, clearFilters, fetchRepo, goToCommit, recheckTools, refresh, setFilters, showHistoryOf, useGitLog } from "../../lib/gitLog.ts";
import { commitOf, compareTwo, compareWithWorktree, selectionEnds, showBranchChanges, showCommitChanges, showRangeChanges, showRequestChanges } from "../../lib/gitLogActions.ts";
import { commitLink, filterChips, pillRef, type RefPill, shortSha } from "../../lib/gitLogModel.ts";
import { ROOT_REASON } from "../../lib/gitCompare.ts";
import { openAllChanges } from "../../lib/compareDialog.ts";
import { openRequestPage } from "../../lib/openPage.ts";
import { showSideView } from "../../lib/sideViews.ts";
import { useExplorer } from "../../store.ts";
import { copyText, groups, I, later } from "../menus/elementMenu.tsx";
import { pathCopySubmenu, revealEntries } from "../menus/fileMenu.tsx";
import { askClaudeAbout } from "../menus/textMenu.tsx";

/*
 * The Git panel's right-click menus (design §7, CLAUDE.md: every surface has one). Builders read
 * the panel's store (lib/gitLog.ts) and return entries in the shared group order: navigate · the
 * place's own actions · copy / reveal · Ask Claude · destructive / writes last. Tested in
 * test/gitLogMenus.test.ts.
 */

const item = (value: string, label: string, onSelect: () => void, more: Partial<Extract<MenuEntry, { type: "item" }>> = {}): MenuEntry => ({ type: "item", value, label, onSelect, ...more });
const copyMenu = (entries: MenuEntry[], label = "Copy", value = "copy"): MenuEntry => ({ type: "submenu", value, label, icon: <IconCopy size={I} />, entries });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Where the panel's hooks hand focus (the Commit pane, the Branches pane): set by GitPanel. */
export const panelHooks: { focusDetails?: () => void; revealBranch?: (ref: string) => void; newBranch?: (sha: string, label: string) => void; switchTo?: (branch: string) => void } = {};

// ── the panel's tab and header ──────────────────────────────────────────────────────────────────

/** The "Git" tab: Show · Maximize / Restore · Close the panel. */
export function panelTabMenu(t: { shown: boolean; maximized: boolean; show: () => void; toggleMax: () => void; close: () => void }): MenuEntry[] {
  return [
    item("show", "Show", t.show, { disabled: t.shown }),
    t.maximized ? item("restore", "Restore the panel", t.toggleMax, { icon: <IconMinimize size={I} />, hint: "Esc" }) : item("maximize", "Maximize the panel", t.toggleMax, { icon: <IconMaximize size={I} /> }),
    item("close", "Close the panel", t.close, { hint: keyHint("panel") }),
  ];
}

/** The header strip and the panel's empty places: Refresh · Fetch │ Copy ▸ · Reveal │ Ask Claude. */
export function headerMenu(): MenuEntry[] {
  const s = useGitLog.getState();
  const repo = s.refs?.repo;
  const fetching = s.status?.text === "Fetching…";
  return groups(
    [item("refresh", "Refresh", () => void refresh("button"), { icon: <IconRescan size={I} /> }), item("fetch", "Fetch", () => void fetchRepo(), { icon: <IconDownload size={I} />, disabled: !repo?.remote || fetching, ...(repo && !repo.remote ? { hint: "no remote" } : {}) })],
    repo
      ? [
          copyMenu([
            item("copy:repo", "Repository path", () => copyText(repo.root, "the repository path")),
            ...(repo.remote ? [item("copy:remote", "Remote URL", () => copyText(repo.remote!.url, "the remote URL"))] : []),
          ]),
          ...revealEntries(repo.root, repo.root),
        ]
      : [],
    repo ? [item("ask", "Ask Claude about this repository's history", () => askClaudeAbout(`the git history of ${repo.remote ? repo.remote.url : repo.root} (branch ${repo.branch ?? "detached"})`), { icon: <IconAgent size={I} /> })] : [],
  );
}

/** The host chip: Check the CLIs again │ Copy the reason. */
export function hostChipMenu(reason: string | undefined): MenuEntry[] {
  return groups([item("recheck", "Check the CLIs again", recheckTools, { icon: <IconRescan size={I} /> })], reason ? [item("copy-reason", "Copy the reason", () => copyText(reason, "the reason"), { icon: <IconCopy size={I} /> })] : []);
}

export const TEST_DATA_TEXT = "Test data: RAE_FAKE_HOST is on. The GitHub and GitLab CLIs are replaced by a fake that answers from a fixture file.";
/** The "Test data" chip: Copy ▸ What this means │ the header's menu. */
export function testChipMenu(): MenuEntry[] {
  return groups([copyMenu([item("copy:meaning", "What this means", () => copyText(TEST_DATA_TEXT, "what Test data means"))], "Copy", "copy-test")], headerMenu());
}

export const LARGE_REPO_COMMAND = "git commit-graph write --reachable";
export function largeRepoMenu(hide: () => void): MenuEntry[] {
  return groups([item("copy-command", "Copy the command", () => copyText(LARGE_REPO_COMMAND, "the command"), { icon: <IconCopy size={I} /> })], [item("hide", "Hide", hide)]);
}

// ── panes and the log's furniture ───────────────────────────────────────────────────────────────

export function sashMenu(t: { reset: () => void; collapse: () => void }): MenuEntry[] {
  return [item("reset", "Reset width", t.reset), item("collapse", "Collapse the pane", t.collapse)];
}
export function stripMenu(t: { open: () => void; reset: () => void }): MenuEntry[] {
  return [item("open", "Open the pane", t.open), item("reset", "Reset width", t.reset)];
}
export function columnHeaderMenu(reset: () => void): MenuEntry[] {
  return [item("reset-cols", "Reset column widths", reset)];
}

/** "Uncommitted changes (N files)": Show all changes · Show the Changes view. */
export function uncommittedMenu(): MenuEntry[] {
  return [item("all-changes", "Show all changes", later(openAllChanges), { icon: <IconDiff size={I} />, hint: "⏎" }), item("changes-view", "Show the Changes view", () => showSideView("diff"))];
}

/** "1a2b3c4 isn't in the list shown": Show its history · Clear filters and try again │ Copy hash. */
export function noticeMenu(sha: string): MenuEntry[] {
  return groups(
    [item("history", "Show its history", () => showHistoryOf(sha), { icon: <IconHistory size={I} /> }), item("clear-retry", "Clear filters and try again", () => void clearAndGo(sha))],
    [item("copy-hash", "Copy hash", () => copyText(sha, "the hash"), { icon: <IconCopy size={I} /> })],
  );
}
export async function clearAndGo(sha: string) {
  clearFilters();
  for (let t = 0; t < 50 && useGitLog.getState().pageLoading; t++) await new Promise((ok) => setTimeout(ok, 50));
  await goToCommit(sha);
}

export const CAP_TEXT = "Showing the newest 50,000 commits: narrow with a filter.";
export function capRowMenu(): MenuEntry[] {
  return groups([item("clear", "Clear filters", clearFilters, { disabled: !anyFilter() })], [item("copy-msg", "Copy the message", () => copyText(CAP_TEXT, "the message"), { icon: <IconCopy size={I} /> })]);
}
export function newCommitsMenu(show: () => void): MenuEntry[] {
  return [item("show-new", "Show them (scroll to top)", show)];
}
export const GRAPH_HIDDEN_TEXT = "Graph hidden while filtering";
export function graphHiddenMenu(): MenuEntry[] {
  return groups([item("clear", "Clear filters", clearFilters, { icon: <IconFilter size={I} /> })], [item("copy", "Copy", () => copyText(GRAPH_HIDDEN_TEXT, "the note"), { icon: <IconCopy size={I} /> })]);
}
/** A filter chip: Clear this filter · Clear all │ Copy value. */
export function filterChipMenu(key: string): MenuEntry[] {
  const chip = filterChips(useGitLog.getState().filters).find((c) => c.key === key);
  return groups([item("clear-one", "Clear this filter", () => clearFilter(key)), item("clear-all", "Clear all", clearFilters)], chip ? [item("copy-value", "Copy value", () => copyText(chip.value, "the value"), { icon: <IconCopy size={I} /> })] : []);
}
/** A Go to result row: Go │ Copy hash. */
export function gotoRowMenu(sha: string, go: () => void): MenuEntry[] {
  return groups([item("go", "Go", go, { hint: "⏎" })], [item("copy-hash", "Copy hash", () => copyText(sha, "the hash"), { icon: <IconCopy size={I} /> })]);
}
/** The empty log / no match: Clear all · Refresh │ the header's menu. */
export function emptyLogMenu(): MenuEntry[] {
  return groups([item("clear-all", "Clear all", clearFilters, { disabled: !anyFilter() }), item("refresh", "Refresh", () => void refresh("button"), { icon: <IconRescan size={I} /> })], headerMenu().filter((e) => e.type !== "item" || (e.value !== "refresh" && e.value !== "fetch")));
}
const anyFilter = () => {
  const f = useGitLog.getState().filters;
  return filterChips(f).length > 0;
};

// ── a commit row (one or several selected) ──────────────────────────────────────────────────────

/** The commit loaded right above `sha` whose parents include it (the "first child" in the list). */
export function childOf(sha: string): string | undefined {
  const s = useGitLog.getState();
  const i = s.index.get(sha);
  if (i === undefined) return undefined;
  for (let k = i - 1; k >= 0; k--) if (s.commits[k]!.parents.includes(sha)) return s.commits[k]!.sha;
  return undefined;
}

/** Short branch name → full ref (local first). */
export function fullRef(name: string): string {
  const refs = useGitLog.getState().refs;
  if (refs?.local.some((b) => b.name === name)) return `refs/heads/${name}`;
  if (refs?.remote.some((b) => b.name === name)) return `refs/remotes/${name}`;
  return name;
}

/** The text Ask Claude gets for a commit. */
export function commitQuote(sha: string): string {
  const c = commitOf(sha);
  return c ? `commit ${sha} “${c.subject}” by ${c.author} on ${c.authorDate.slice(0, 10)}` : `commit ${sha}`;
}

/**
 * A commit row's menu (design §7). `shas`: the selection (the right-clicked row is in it). Entries
 * that need one commit are disabled with several; a range's entries appear with 2+.
 */
export function commitMenu(shas: readonly string[]): MenuEntry[] {
  const s = useGitLog.getState();
  const many = shas.length > 1;
  const sha = shas[0]!;
  const c = commitOf(sha);
  const repo = s.refs?.repo;
  const root = !!c && c.parents.length === 0;
  const needOne = many ? { disabled: true, hint: "one commit" } : {};
  const nav: MenuEntry[] = [
    item("details", "Show details", () => panelHooks.focusDetails?.(), { hint: "⏎", ...needOne }),
    item("all-changes", "Show changes in All changes", later(() => showCommitChanges(sha)), { icon: <IconDiff size={I} />, ...(root && !many ? { disabled: true, hint: ROOT_REASON } : needOne) }),
    item("worktree", "Compare with the working tree", later(() => compareWithWorktree(sha)), needOne),
  ];
  if (many) {
    const { newest, oldest } = selectionEnds(shas);
    const rootOldest = !!oldest && oldest.parents.length === 0;
    nav.push(
      item("range", newest && oldest ? `Show changes ${shortSha(oldest.sha)}^..${shortSha(newest)}` : "Show changes of the range", later(() => showRangeChanges(shas)), rootOldest ? { disabled: true, hint: ROOT_REASON } : {}),
      item("compare-two", "Compare the two", later(() => compareTwo(shas))),
    );
  }
  const parents = c?.parents ?? [];
  nav.push({
    type: "submenu",
    value: "parents",
    label: "Go to parent",
    disabled: many || !parents.length,
    entries: parents.map((p, i) => item(`parent:${p}`, `${shortSha(p)} ${commitOf(p)?.subject ?? ""}`.trim(), () => void goToCommit(p), i === 0 ? { hint: "→" } : {})),
  });
  const child = many ? undefined : childOf(sha);
  nav.push(item("child", "Go to child", () => child && void goToCommit(child), { hint: "←", disabled: !child }));

  const d = s.details[sha];
  const branches = d && "branches" in d ? d.branches : undefined;
  const own: MenuEntry[] = [
    {
      type: "submenu",
      value: "only-branch",
      label: "Show only this branch's history",
      icon: <IconBranch size={I} />,
      disabled: many,
      entries: branches?.length
        ? branches.slice(0, 10).map((b) => item(`only:${b}`, b, () => setFilters({ refs: [fullRef(b)] })))
        : [{ type: "label", label: branches ? "In no branch" : "Loading…" }],
    },
    ...(c ? [item("author", `Filter by author “${c.author}”`, () => setFilters({ author: c.author }), { icon: <IconUser size={I} />, disabled: many })] : []),
  ];

  const full = selectionEnds(shas).order;
  const link = c && repo?.remote?.provider ? commitLink(repo.remote.url, repo.remote.provider, sha) : undefined;
  const msg = d && "commit" in d && d.commit ? [d.commit.subject, d.commit.body].filter(Boolean).join("\n\n") : c?.subject;
  const copy = copyMenu(
    many
      ? [item("copy:full", "Full hashes", () => copyText((full.length ? full : shas).join("\n"), `${shas.length} hashes`), { hint: keyHint("copy") })]
      : [
          item("copy:short", "Short hash", () => copyText(shortSha(sha), "the short hash")),
          item("copy:full", "Full hash", () => copyText(sha, "the hash"), { hint: keyHint("copy") }),
          ...(c ? [item("copy:subject", "Subject", () => copyText(c.subject, "the subject")), item("copy:message", "Full message", () => copyText(msg ?? c.subject, "the message")), item("copy:author", "Author and email", () => copyText(`${c.author} <${c.email}>`, "the author"))] : []),
          ...(link ? [item("copy:link", "Link to the commit", () => copyText(link, "the link"), { icon: <IconLink size={I} /> })] : []),
        ],
  );
  const ask = item("ask", many ? "Ask Claude about these commits" : "Ask Claude about this commit", () => askClaudeAbout(shas.map(commitQuote).join("\n")), { icon: <IconAgent size={I} /> });
  const writes: MenuEntry[] = panelHooks.newBranch ? [{ type: "label", label: "Git actions" }, item("new-branch", "New branch from here…", later(() => panelHooks.newBranch!(sha, `${shortSha(sha)} ${c?.subject ?? ""}`.trim())), { icon: <IconBranch size={I} />, ...needOne })] : [];
  return groups(nav, own, [copy], [ask], writes);
}

// ── ref pills and request chips ─────────────────────────────────────────────────────────────────

const branchOf = (name: string, remote: boolean) => {
  const refs = useGitLog.getState().refs;
  return (remote ? refs?.remote : refs?.local)?.find((b) => b.name === name);
};

/** A ref pill on a row (branch or tag). */
export function refPillMenu(p: RefPill): MenuEntry[] {
  const ref = pillRef(p);
  if (p.kind === "tag")
    return groups(
      [item("history", "Show history up to this tag", () => setFilters({ refs: [ref] }), { icon: <IconTag size={I} /> }), item("reveal", "Reveal in the Branches pane", () => panelHooks.revealBranch?.(ref))],
      [item("copy-name", "Copy name", () => copyText(p.name, "the name"), { icon: <IconCopy size={I} /> })],
    );
  const remote = p.kind === "remote";
  const b = p.kind === "head" && p.detached ? undefined : branchOf(p.name, remote);
  const base = useGitLog.getState().refs?.base;
  return groups(
    [
      item("history", "Show this branch's history", () => setFilters({ refs: [ref] }), { icon: <IconHistory size={I} /> }),
      ...(b ? [item("what-changed", "What changed on this branch", later(() => showBranchChanges(b)), { icon: <IconDiff size={I} />, ...(base === b.name ? { disabled: true, hint: "the base branch" } : {}) })] : []),
      item("reveal", "Reveal in the Branches pane", () => panelHooks.revealBranch?.(ref)),
    ],
    [item("copy-name", "Copy name", () => copyText(p.kind !== "remote" && p.remote ? p.name : p.name, "the name"), { icon: <IconCopy size={I} /> })],
  );
}

export const requestNumber = (r: Pick<GitRequest, "provider" | "number">) => `${r.provider === "gitlab" ? "!" : "#"}${r.number}`;
const hostName = (r: Pick<GitRequest, "provider">) => (r.provider === "gitlab" ? "GitLab" : "GitHub");

/** A pull / merge request chip (log, tree, details). */
export function requestChipMenu(r: GitRequest): MenuEntry[] {
  const n = requestNumber(r);
  return groups(
    [
      item("pr-changes", r.provider === "gitlab" ? "Show the merge request's changes" : "Show the pull request's changes", later(() => showRequestChanges(r)), { icon: <IconPullRequest size={I} /> }),
      ...(r.url ? [item("open-host", `Open ${n} on ${hostName(r)}`, () => void openRequestPage(r.url!).catch((e: Error) => useExplorer.getState().notify(e.message)))] : []),
    ],
    [
      copyMenu([
        ...(r.url ? [item("copy:link", "Link", () => copyText(r.url!, "the link"))] : []),
        item("copy:number", "Number", () => copyText(n, "the number")),
        ...(r.title ? [item("copy:title", "Title", () => copyText(r.title!, "the title"))] : []),
        ...(r.headBranch ? [item("copy:branch", "Branch name", () => copyText(r.headBranch!, "the branch name"))] : []),
      ]),
    ],
    [item("ask", r.provider === "gitlab" ? "Ask Claude about this merge request" : "Ask Claude about this pull request", () => askClaudeAbout(`${hostName(r)} ${r.provider === "gitlab" ? "merge request" : "pull request"} ${n}${r.title ? ` “${r.title}”` : ""}${r.url ? ` (${r.url})` : ""}`), { icon: <IconAgent size={I} /> })],
  );
}

/** A parent link / a flow line's link: Go to │ Copy hash. */
export function shaLinkMenu(sha: string): MenuEntry[] {
  return groups([item("go", "Go to", () => void goToCommit(sha), { icon: <IconCommit size={I} /> })], [item("copy-hash", "Copy hash", () => copyText(sha, "the hash"), { icon: <IconCopy size={I} /> })]);
}

export { pathCopySubmenu, plural };
