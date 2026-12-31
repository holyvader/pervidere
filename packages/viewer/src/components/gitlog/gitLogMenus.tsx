import { LOG_COLUMNS, type LogColumn } from "./gitLogView.ts";
import { isAppBranch } from "@pervidere/schema/legacy";
import type { MenuEntry } from "@pervidere/design-system";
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
  IconPullRequest,
  IconRescan,
  IconTag,
  IconUser,
} from "@pervidere/design-system/icons";
import type { GitCommitFile, GitRefBranch, GitRequest, GitTools } from "@pervidere/schema";
import { IconCheck, IconStar } from "@pervidere/design-system/icons";
import { openPlainFile } from "../../lib/codeEditor.ts";
import { branchBase, requestOf } from "../../lib/gitCompare.ts";
import { isAway } from "../../lib/workspace.ts";
import { openView } from "../../lib/projects.ts";
import { elementMenu } from "../menus/elementMenu.tsx";
import { copyText, groups, I, later } from "../menus/menuParts.ts";
import { selectedTextAt, selectionGroup } from "../menus/textMenu.tsx";
import { keyHint } from "../../lib/keymap.ts";
import { clearFilter, clearFilters, fetchRepo, goToCommit, panelProvider, recheckTools, refresh, setFilters, setProvider, showHistory, showHistoryOf, useGitLog } from "../../lib/gitLog.ts";
import { providerOptions, providerValue } from "./gitLogView.ts";
import { commitOf, compareTwo, compareWithCurrent, compareWithWorktree, rangeAction, selectionEnds, showBranchChanges, showCommitChanges, showRangeChanges, showRequestChanges } from "../../lib/gitLogActions.ts";
import { commitLink, filterChips, pillRef, type RefPill, shortSha } from "../../lib/gitLogModel.ts";
import { ROOT_REASON } from "../../lib/gitCompare.ts";
import { openAllChanges } from "../../lib/compareDialog.ts";
import { openGitWorkspace } from "../../lib/gitWorkspace.ts";
import { openRequestPage } from "../../lib/openPage.ts";
import { showSideView } from "../../lib/sideViews.ts";
import { useExplorer } from "../../store.ts";
import { pathCopySubmenu, revealEntries } from "../menus/fileMenu.tsx";
import { askClaudeAbout } from "../menus/textMenu.tsx";
import { openMenu } from "../../lib/menuHost.ts";
import type { MouseEvent as ReactMouseEvent } from "react";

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

/** A tab of the Git workspace (Log · Merge requests): Show │ Leave Git (Esc, the activity item). */
export function workspaceTabMenu(t: { label: string; shown: boolean; show: () => void; leave: () => void }): MenuEntry[] {
  return groups([item("show", `Show ${t.label}`, t.show, { disabled: t.shown })], [item("leave", "Leave Git", t.leave, { hint: "Esc" })]);
}

/** The header strip and the panel's empty places: Refresh · Fetch │ Copy ▸ · Reveal │ Ask Claude. */
/** The panel's own menu (header strip, empty areas). `copyFirst`: the place's own Copy entries, first in the one Copy ▸. */
export function headerMenu(copyFirst: MenuEntry[] = []): MenuEntry[] {
  const s = useGitLog.getState();
  const repo = s.refs?.repo;
  const fetching = s.status?.text === "Fetching…";
  const copies = [
    ...copyFirst,
    ...(repo ? [item("copy:repo", "Repository path", () => copyText(repo.root, "the repository path")), ...(repo.remote ? [item("copy:remote", "Remote URL", () => copyText(repo.remote!.url, "the remote URL"))] : [])] : []),
  ];
  return groups(
    [item("refresh", "Refresh", () => void refresh("button"), { icon: <IconRescan size={I} /> }), item("fetch", "Fetch", () => void fetchRepo(), { icon: <IconDownload size={I} />, disabled: !repo?.remote || fetching, ...(repo && !repo.remote ? { hint: "no remote" } : {}) })],
    [...(copies.length ? [copyMenu(copies)] : []), ...(repo ? revealEntries(repo.root, repo.root) : [])],
    repo ? [item("ask", "Ask Claude about this repository's history", () => askClaudeAbout(`the git history of ${repo.remote ? repo.remote.url : repo.root} (branch ${repo.branch ?? "detached"})`), { icon: <IconAgent size={I} /> })] : [],
  );
}

/** The Provider choices (Auto (what it finds) · GitLab · GitHub · None), the current one ticked. */
export function providerEntries(tools: GitTools | undefined): MenuEntry[] {
  const current = providerValue(tools);
  return providerOptions(tools).map((o) => item(`provider:${o.value}`, o.label, () => void setProvider(o.value), { hint: o.value === current ? "✓" : undefined }));
}

/**
 * The host chip and its area (the unknown-host message, the Provider dropdown): Provider ▸ · Check
 * the CLIs again │ Copy ▸ (the reason, the host). `tools`: the panel's /tools answer (none: no Provider ▸).
 */
export function hostChipMenu(reason: string | undefined, tools?: GitTools): MenuEntry[] {
  const copies = [...(reason ? [item("copy-reason", "Copy the reason", () => copyText(reason, "the reason"), { icon: <IconCopy size={I} /> })] : []), ...(tools?.host ? [item("copy-host", "Copy the host", () => copyText(tools.host!, "the host"), { icon: <IconCopy size={I} /> })] : [])];
  return groups(
    [...(tools?.remote ? [{ type: "submenu" as const, value: "provider", label: "Provider", icon: <IconLink size={I} />, entries: providerEntries(tools) }] : []), item("recheck", "Check the CLIs again", recheckTools, { icon: <IconRescan size={I} /> })],
    copies,
  );
}

export const TEST_DATA_TEXT = "Test data: PERVIDERE_FAKE_HOST is on. The GitHub and GitLab CLIs are replaced by a fake that answers from a fixture file.";
/** The "Test data" chip: the header's menu, its one Copy ▸ starting with What Test data means (test report m10). */
export function testChipMenu(): MenuEntry[] {
  return headerMenu([item("copy:meaning", "What Test data means", () => copyText(TEST_DATA_TEXT, "what Test data means"))]);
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
export function columnHeaderMenu(reset: () => void, hidden: readonly LogColumn[] = [], toggle: (c: LogColumn) => void = () => {}): MenuEntry[] {
  return [...LOG_COLUMNS.map(({ key, label }) => item(`col:${key}`, label, () => toggle(key), { icon: hidden.includes(key) ? undefined : <IconCheck size={I} /> })), { type: "separator" }, item("reset-cols", "Reset column widths", reset)];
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
/** "Couldn't read the history": Retry · Clear filters │ Copy the error (a filter may be what fails, code review B3). */
export function errorStateMenu(error: string): MenuEntry[] {
  return groups(
    [item("retry", "Retry", () => void refresh("button"), { icon: <IconRescan size={I} /> }), item("clear", "Clear filters", clearFilters, { icon: <IconFilter size={I} />, disabled: !anyFilter() })],
    [item("copy-error", "Copy the error", () => copyText(error, "the error"), { icon: <IconCopy size={I} /> })],
  );
}
/**
 * A Path filter's completion (a project file or folder, CLAUDE.md's menu rule, code review N3):
 * Open · Show history │ Filter by this path │ Copy ▸ / Reveal │ Ask Claude.
 */
export function pathOptionMenu(path: string, folder: boolean, filter: () => void): MenuEntry[] {
  return groups(
    [...(folder ? [] : [item("open", "Open", later(() => openPlainFile(path)))]), item("history", folder ? "Show history of this folder" : "Show history", () => showHistory(path, { folder }), { icon: <IconHistory size={I} /> })],
    [item("filter", "Filter by this path", filter, { icon: <IconFilter size={I} />, hint: "⏎" })],
    [pathCopySubmenu(path), ...revealEntries(path)],
    [item("ask", folder ? "Ask Claude about this folder's history" : "Ask Claude about this file's history", () => askClaudeAbout(`the git history of ${path}`), { icon: <IconAgent size={I} /> })],
  );
}

/** The Date filter's custom range: Apply · Cancel │ Clear the date filter. */
export function customDatesMenu(t: { apply: () => void; cancel: () => void; canApply: boolean }): MenuEntry[] {
  const on = !!useGitLog.getState().filters.datePreset;
  return groups([item("apply", "Apply", t.apply, { disabled: !t.canApply }), item("cancel", "Cancel", t.cancel, { hint: "Esc" })], [item("clear-date", "Clear the date filter", () => (clearFilter("datePreset"), t.cancel()), { disabled: !on })]);
}

export const anyFilter = () => {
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
    const range = rangeAction(shas);
    nav.push(
      item("range", range.label, later(() => showRangeChanges(shas)), range.disabled ? { disabled: true, hint: ROOT_REASON } : {}),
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
  const provider = panelProvider(s.refs, s.tools);
  const link = c && repo?.remote && provider ? commitLink(repo.remote.url, provider, sha) : undefined;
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
  const writes: MenuEntry[] = panelHooks.newBranch && !isAwayNow() ? [{ type: "label", label: "Git actions" }, item("new-branch", "New branch from here…", later(() => panelHooks.newBranch!(sha, `${shortSha(sha)} ${c?.subject ?? ""}`.trim())), { icon: <IconBranch size={I} />, ...needOne })] : [];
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
    [item("copy-name", "Copy name", () => copyText(p.name, "the name"), { icon: <IconCopy size={I} /> })],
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
      // its preview in the Merge requests tab (GT3), open ones only (the tab lists those)
      ...(r.state !== "merged" && r.state !== "closed" ? [item("mr-preview", `Show ${n} in ${r.provider === "gitlab" ? "Merge" : "Pull"} requests`, later(() => void openGitWorkspace({ request: r.number })))] : []),
      ...(r.url ? [item("open-host", `Open ${n} on ${hostName(r)}`, () => void openRequestPage(r.url!).catch((e: Error) => useExplorer.getState().notify(e.message, "failed")))] : []),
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

/** The commit pane's host line ("Asking GitHub…", "Couldn't ask GitHub: …"): Retry │ Copy. */
export function hostLineMenu(text: string, retry?: () => void): MenuEntry[] {
  return groups(retry ? [item("retry", "Retry", retry, { icon: <IconRescan size={I} /> })] : [], [item("copy-text", "Copy the text", () => copyText(text, "the text"), { icon: <IconCopy size={I} /> })]);
}

/** A parent link / a flow line's link: Go to │ Copy hash. */
export function shaLinkMenu(sha: string): MenuEntry[] {
  return groups([item("go", "Go to", () => void goToCommit(sha), { icon: <IconCommit size={I} /> })], [item("copy-hash", "Copy hash", () => copyText(sha, "the hash"), { icon: <IconCopy size={I} /> })]);
}

// ── the Commit pane ─────────────────────────────────────────────────────────────────────────────

/** The commit pane's header: on a text selection Copy · Find in files · Ask Claude; else Copy ▸ · Ask Claude. */
export function commitHeaderMenu(sha: string, target: EventTarget | null): MenuEntry[] {
  const sel = selectionGroup(selectedTextAt(target));
  if (sel.length) return sel;
  const s = useGitLog.getState();
  const d = s.details[sha];
  const c = d && "commit" in d ? d.commit : undefined;
  return groups(
    [
      copyMenu([
        item("copy:hash", "Hash", () => copyText(sha, "the hash")),
        ...(c
          ? [
              item("copy:subject", "Subject", () => copyText(c.subject, "the subject")),
              item("copy:message", "Message", () => copyText([c.subject, c.body].filter(Boolean).join("\n\n"), "the message")),
              item("copy:author", "Author", () => copyText(`${c.author} <${c.email}>`, "the author")),
            ]
          : []),
      ]),
    ],
    [item("ask", "Ask Claude about this commit", () => askClaudeAbout(commitQuote(sha)), { icon: <IconAgent size={I} /> })],
  );
}

/** The multi-selection summary: Show changes a..b · Compare the two │ Copy ▸ Full hashes. */
export function multiSummaryMenu(shas: readonly string[]): MenuEntry[] {
  const { order } = selectionEnds(shas);
  const range = rangeAction(shas, " in All changes");
  return groups(
    [
      item("range", range.label, later(() => showRangeChanges(shas)), range.disabled ? { disabled: true, hint: ROOT_REASON } : {}),
      item("compare-two", "Compare the two", later(() => compareTwo(shas))),
    ],
    [copyMenu([item("copy:full", "Full hashes", () => copyText(order.join("\n"), `${order.length} hashes`))])],
  );
}

export interface FileRowActions {
  sha: string;
  showDiff: () => void;
  /** The file is an element of the open snapshot (its id), else a plain path. */
  elementId?: string;
}

/** A commit's file row: the shared element menu for elements, else the path menu (design §7, A12). */
export function commitFileMenu(f: GitCommitFile, a: FileRowActions): MenuEntry[] {
  const own: MenuEntry[] = [
    item("show-diff", "Show diff", a.showDiff, { icon: <IconDiff size={I} />, hint: "⏎" }),
    item("history", "Show history of this file", () => showHistory(f.path), { icon: <IconHistory size={I} /> }),
    item("in-all-changes", "Show in All changes", later(() => showCommitChanges(a.sha, f.path)), { disabled: !commitOf(a.sha)?.parents.length, ...(commitOf(a.sha)?.parents.length ? {} : { hint: ROOT_REASON }) }),
  ];
  if (a.elementId && !f.outside) return elementMenu(a.elementId, { own });
  const root = useGitLog.getState().dir;
  return groups(
    [own[0]!, ...(f.status !== "deleted" && !f.outside ? [item("open-current", "Open the current file in Code", () => openPlainFile(f.path))] : []), own[1]!, own[2]!],
    [
      withPathAtCommit(pathCopySubmenu(f.path, { root }), a.sha, f.path),
      ...(f.outside ? [] : revealEntries(f.path, root)),
    ],
    [item("ask", "Ask Claude about this change", () => askClaudeAbout(`${f.path} (${f.status}${f.from ? ` from ${f.from}` : ""}) in ${commitQuote(a.sha)}`), { icon: <IconAgent size={I} /> })],
  );
}

function withPathAtCommit(m: MenuEntry, sha: string, path: string): MenuEntry {
  if (m.type !== "submenu") return m;
  return { ...m, entries: [...m.entries, item("copy:at", "Path at commit", () => copyText(`${shortSha(sha)}:${path}`, "the path at the commit"))] };
}

/** The files list's header / empty space: Tree · Flat │ Expand all · Collapse all (the tree only). */
export function filesListMenu(t: { flat: boolean; setFlat: (flat: boolean) => void; expandAll: () => void; collapseAll: () => void }): MenuEntry[] {
  return groups(
    [item("as-tree", "Show as tree", () => t.setFlat(false), { disabled: !t.flat }), item("as-flat", "Show as flat list", () => t.setFlat(true), { disabled: t.flat })],
    t.flat ? [] : [item("expand", "Expand all", t.expandAll), item("collapse", "Collapse all", t.collapseAll)],
  );
}

export interface CommitChangesActions {
  /** The file whose diff shows, if any. */
  path?: string;
  /** A root commit has no parent to compare with in All changes. */
  root: boolean;
  close: () => void;
  /** Show in All changes (the dialog closes first). */
  inAllChanges: () => void;
}

/**
 * The Commit changes dialog's own menu (its header, title, empty space, the diff's frame):
 * Show in All changes · Go to the commit in the log │ Close │ Copy ▸ │ Ask Claude (round 2).
 */
export function commitChangesMenu(sha: string, a: CommitChangesActions): MenuEntry[] {
  const c = commitOf(sha);
  return groups(
    [
      item("in-all-changes", "Show in All changes", a.inAllChanges, { icon: <IconDiff size={I} />, ...(a.root ? { disabled: true, hint: ROOT_REASON } : {}) }),
      item("go", "Go to the commit in the log", () => (a.close(), void goToCommit(sha)), { icon: <IconCommit size={I} /> }),
    ],
    [item("close", "Close", a.close, { hint: "Esc" })],
    [
      copyMenu([
        item("copy:hash", "Hash", () => copyText(sha, "the hash")),
        ...(c ? [item("copy:subject", "Subject", () => copyText(c.subject, "the subject"))] : []),
        ...(a.path ? [item("copy:path", "Path of the file shown", () => copyText(a.path!, "the path")), item("copy:at", "Path at commit", () => copyText(`${shortSha(sha)}:${a.path}`, "the path at the commit"))] : []),
      ]),
    ],
    [item("ask", "Ask Claude about this commit", () => askClaudeAbout(commitQuote(sha)), { icon: <IconAgent size={I} /> })],
  );
}

/** A folder row of the files tree: Expand all · Collapse all · Show history of this folder │ Copy path. */
export function commitFolderMenu(path: string, t: { expandAll: () => void; collapseAll: () => void }): MenuEntry[] {
  return groups(
    [item("expand", "Expand all", t.expandAll), item("collapse", "Collapse all", t.collapseAll), item("history", "Show history of this folder", () => showHistory(path, { folder: true }), { icon: <IconHistory size={I} /> })],
    [item("copy-path", "Copy path", () => copyText(path, "the path"), { icon: <IconCopy size={I} /> })],
  );
}

/** "Outside this project": Expand · Collapse │ Copy paths. */
export function outsideGroupMenu(paths: readonly string[], t: { open: boolean; toggle: () => void }): MenuEntry[] {
  return groups([item("expand", "Expand", t.toggle, { disabled: t.open }), item("collapse", "Collapse", t.toggle, { disabled: !t.open })], [item("copy-paths", "Copy paths", () => copyText(paths.join("\n"), `${paths.length} paths`), { icon: <IconCopy size={I} /> })]);
}

/** A diff row in the Commit pane: Copy line · Copy path:line │ Open the current file in Code · Show every line. */
export function diffRowMenu(row: HTMLElement, path: string, target: EventTarget | null): MenuEntry[] {
  const b = Number(row.dataset.b) || undefined;
  const a = Number(row.dataset.a) || undefined;
  const line = b ?? a;
  const text = row.querySelector(".pv-cdiff__code")?.textContent ?? "";
  const fold = row.closest("section[data-path]")?.querySelector<HTMLButtonElement>(".pv-cdiff__fold button");
  return groups(
    selectionGroup(selectedTextAt(target)),
    [item("copy-line", "Copy line", () => copyText(text, "the line"), { icon: <IconCopy size={I} /> }), ...(line ? [item("copy-pl", b ? "Copy path:line" : "Copy path:line (before)", () => copyText(`${path}:${line}`, "path and line"))] : [])],
    [item("open-current", "Open the current file in Code", () => openPlainFile(path)), ...(fold ? [item("whole", "Show every line", () => fold.click())] : [])],
  );
}

// ── branches (the Branches pane's rows, "In N branches" chips) ─────────────────────────────────

/** A branch by its short name (local first, else remote). */
export function branchByName(name: string): GitRefBranch | undefined {
  const refs = useGitLog.getState().refs;
  return refs?.local.find((b) => b.name === name) ?? refs?.remote.find((b) => b.name === name);
}

export interface BranchMenuParts {
  /** The pane's favourites toggle. */
  favourite?: { on: boolean; toggle: () => void };
  /** Go to where it branched / its merge (the flow, A20). */
  flow?: { fork?: string; merge?: string };
}

/** A remote branch's local twin: `origin/feat/x` → `feat/x`. */
const twinOf = (remote: string) => remote.slice(remote.indexOf("/") + 1);

/** A branch row's menu (design §7); also the "In N branches" chips'. */
export function branchMenu(b: GitRefBranch, parts: BranchMenuParts = {}): MenuEntry[] {
  const s = useGitLog.getState();
  const refs = s.refs;
  const ref = b.remote ? `refs/remotes/${b.name}` : `refs/heads/${b.name}`;
  const base = refs ? branchBase(refs, requestOf(b, s.requests?.requests)) : undefined;
  const isBase = !!base && (base === b.name || base === `origin/${b.name}`);
  const current = refs?.repo?.branch;
  const req = requestOf(b, s.requests?.requests);
  const dirty = !!refs?.repo?.dirty;
  const what: MenuEntry[] = isBase
    ? []
    : b.current && dirty
      ? [
          item("what-changed", `What changed on this branch (vs ${base}): its commits`, later(() => showBranchChanges(b, false)), { icon: <IconDiff size={I} /> }),
          item("what-changed-wt", "…including uncommitted changes", later(() => showBranchChanges(b, true))),
        ]
      : [item("what-changed", `What changed on this branch (vs ${base})`, later(() => showBranchChanges(b)), { icon: <IconDiff size={I} />, hint: "⏎" })];
  const nav: MenuEntry[] = [
    item("history", "Show history", () => setFilters({ refs: [ref] }), { icon: <IconHistory size={I} />, hint: "Space" }),
    ...what,
    ...(req ? [item("pr-changes", `Show ${requestNumber(req)}'s changes`, later(() => showRequestChanges(req)), { icon: <IconPullRequest size={I} /> })] : []),
    ...(current && !b.current ? [item("compare-current", `Compare with current (${current})`, later(() => compareWithCurrent(b.name)))] : []),
    item("compare-worktree", "Compare with the working tree", later(() => compareWithWorktree(b.name))),
    ...(parts.flow?.fork ? [item("go-fork", "Go to where it branched", () => void goToCommit(parts.flow!.fork!))] : []),
    ...(parts.flow?.merge ? [item("go-merge", "Go to its merge", () => void goToCommit(parts.flow!.merge!))] : []),
    item("newest", "Show the newest commit", () => void goToCommit(b.sha), { icon: <IconCommit size={I} /> }),
    item("snapshot", "Open this branch's snapshot", later(() => openBranchSnapshot(b.name))),
  ];
  const own: MenuEntry[] = parts.favourite ? [item("favourite", parts.favourite.on ? "Remove from favourites" : "Add to favourites", parts.favourite.toggle, { icon: <IconStar size={I} /> })] : [];
  const copy = copyMenu([
    item("copy:name", "Name", () => copyText(b.name, "the name")),
    item("copy:tip", "Tip hash", () => copyText(b.sha, "the hash")),
    ...(b.upstream ? [item("copy:upstream", "Upstream name", () => copyText(b.upstream!, "the upstream name"))] : []),
  ]);
  const ask = item("ask", "Ask Claude about this branch", () => askClaudeAbout(`the git branch ${b.name} (tip ${b.sha.slice(0, 12)}${b.upstream ? `, upstream ${b.upstream}` : ""}${base && !isBase ? `, base ${base}` : ""})`), { icon: <IconAgent size={I} /> });
  const writes: MenuEntry[] =
    panelHooks.newBranch && !isAwayNow()
      ? [
          { type: "label", label: "Git actions" },
          // a Claude thread's / parallel step's pervidere/ branch: the app moves and deletes it (code review S6)
          ...(!b.remote && !isAppBranch(b.name) && panelHooks.switchTo ? [item("switch", "Switch to this branch…", later(() => panelHooks.switchTo!(b.name)), { disabled: !!b.current, ...(b.current ? { hint: "checked out" } : {}) })] : []),
          // a remote branch: its local twin, made (tracking it) when missing
          ...(b.remote && !b.name.endsWith("/HEAD") && !isAppBranch(twinOf(b.name)) && panelHooks.switchTo
            ? [item("checkout", "Check out…", later(() => panelHooks.switchTo!(b.name)), { disabled: current === twinOf(b.name), ...(current === twinOf(b.name) ? { hint: "checked out" } : {}) })]
            : []),
          item("new-branch", "New branch from here…", later(() => panelHooks.newBranch!(b.sha, `${b.name} (${shortSha(b.sha)})`)), { icon: <IconBranch size={I} /> }),
        ]
      : [];
  return groups(nav, own, [copy], req ? requestChipMenu(req).filter((e) => e.type === "item" && e.value === "open-host") : [], [ask], writes);
}

/** A tag row: Show history up to this tag · Compare with current │ Copy ▸ (Name · Commit hash) │ Git actions. */
export function tagMenu(t: { name: string; sha: string }): MenuEntry[] {
  const current = useGitLog.getState().refs?.repo?.branch;
  return groups(
    [item("history", "Show history up to this tag", () => setFilters({ refs: [`refs/tags/${t.name}`] }), { icon: <IconTag size={I} /> }), item("compare-current", current ? `Compare with current (${current})` : "Compare with current", later(() => compareWithCurrent(t.name)))],
    [copyMenu([item("copy:name", "Name", () => copyText(t.name, "the name")), item("copy:hash", "Commit hash", () => copyText(t.sha, "the hash"))])],
    panelHooks.newBranch && !isAwayNow() ? [{ type: "label", label: "Git actions" }, item("new-branch", "New branch from here…", later(() => panelHooks.newBranch!(t.sha, `${t.name} (${shortSha(t.sha)})`)), { icon: <IconBranch size={I} /> })] : [],
  );
}

/** The HEAD row: Show history of HEAD │ Copy ▸ (Branch name · Hash). */
export function headRowMenu(): MenuEntry[] {
  const refs = useGitLog.getState().refs;
  const head = refs?.head;
  return groups(
    [item("history", "Show history of HEAD", () => setFilters({ refs: ["HEAD"] }), { icon: <IconHistory size={I} /> }), item("all", "Show all history", () => setFilters({ refs: [] }))],
    head ? [copyMenu([...(head.branch ? [item("copy:branch", "Branch name", () => copyText(head.branch!, "the branch name"))] : []), item("copy:hash", "Hash", () => copyText(head.sha, "the hash"))])] : [],
  );
}

/** A group header: Expand all · Collapse all · Show all history. */
export function groupMenu(t: { expandAll: () => void; collapseAll: () => void }): MenuEntry[] {
  return [item("expand", "Expand all", t.expandAll), item("collapse", "Collapse all", t.collapseAll), item("all", "Show all history", () => setFilters({ refs: [] }))];
}
/** A "Show all N" row: Show all │ Collapse the group. */
export function showAllRowMenu(t: { showAll: () => void; collapse: () => void }): MenuEntry[] {
  return groups([item("show-all", "Show all", t.showAll)], [item("collapse", "Collapse the group", t.collapse)]);
}
/** The Branches pane's empty area / no match: Refresh · Fetch · Clear the filter. */
export function branchesEmptyMenu(clear?: () => void): MenuEntry[] {
  const repo = useGitLog.getState().refs?.repo;
  return [item("refresh", "Refresh", () => void refresh("button"), { icon: <IconRescan size={I} /> }), item("fetch", "Fetch", () => void fetchRepo(), { icon: <IconDownload size={I} />, disabled: !repo?.remote }), item("clear-filter", "Clear the filter", () => clear?.(), { disabled: !clear })];
}

// ── the F11 dialogs' content (renders inside the dialog: menuHost's `container`) ────────────────

/** The Switch dialog: Switch · Cancel │ Copy ▸ (Branch name · From → to · the refused files). With a text selection, its menu first. */
export function switchDialogMenu(t: { branch: string; from: string; verb?: string; blocked: boolean; files?: readonly string[]; confirm: () => void; cancel: () => void }, target: EventTarget | null = null): MenuEntry[] {
  return groups(
    selectionGroup(selectedTextAt(target)),
    [item("confirm", t.verb ?? "Switch", t.confirm, { icon: <IconBranch size={I} />, hint: "⏎", disabled: t.blocked }), item("cancel", "Cancel", t.cancel, { hint: "Esc" })],
    [
      copyMenu([
        item("copy:branch", "Branch name", () => copyText(t.branch, "the branch name")),
        item("copy:from-to", "From → to", () => copyText(`${t.from} → ${t.branch}`, "from → to")),
        ...(t.files?.length ? [item("copy:files", "The files listed", () => copyText(t.files!.join("\n"), plural(t.files!.length, "path")))] : []),
      ]),
    ],
  );
}

/** The New branch dialog: Create branch / Create and switch · Cancel │ Copy ▸ (Hash · Name). */
export function newBranchDialogMenu(t: { sha: string; name: string; doSwitch: boolean; disabled: boolean; files?: readonly string[]; confirm: () => void; cancel: () => void }, target: EventTarget | null = null): MenuEntry[] {
  return groups(
    selectionGroup(selectedTextAt(target)),
    [item("confirm", t.doSwitch ? "Create and switch" : "Create branch", t.confirm, { icon: <IconBranch size={I} />, hint: "⏎", disabled: t.disabled }), item("cancel", "Cancel", t.cancel, { hint: "Esc" })],
    [
      copyMenu([
        item("copy:hash", "Hash", () => copyText(t.sha, "the hash")),
        ...(t.name ? [item("copy:name", "Name", () => copyText(t.name, "the name"))] : []),
        ...(t.files?.length ? [item("copy:files", "The files listed", () => copyText(t.files!.join("\n"), plural(t.files!.length, "path")))] : []),
      ]),
    ],
  );
}

/** A right-click in an F11 dialog: text fields keep the browser's menu; anything else gets `entries` (inside the dialog). */
export function onDialogMenu(e: ReactMouseEvent, entries: (target: EventTarget | null) => MenuEntry[]) {
  if ((e.target as HTMLElement).closest?.("input, textarea")) return void e.stopPropagation();
  openMenu(e, entries(e.target));
}

const isAwayNow = () => {
  const snap = useExplorer.getState().snapshot;
  return !!snap && isAway(snap);
};

/** The top bar's "view a branch" (a read-only workspace of that branch's newest commit). */
function openBranchSnapshot(name: string) {
  const dir = useGitLog.getState().dir;
  if (dir) void openView(dir, { kind: "branch", branch: name });
}

export { plural };
