import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconArrowUp, IconCheck, IconCode, IconCollapseAll, IconCommit, IconCopy, IconDiff, IconDownload, IconFit, IconFolderOpen, IconGitGraph, IconLayout, IconOpen, IconPlus, IconProjects, IconPullRequest, IconRescan, IconScripts, IconStop, IconTerminal, IconTicket, IconTrash, IconUndo, IconWorktree } from "@pervidere/design-system/icons";
import type { GitStatus, GitStatusFile, HostRequestRow } from "@pervidere/schema";
import type { ReactNode } from "react";
import { currentEngine, useAgent } from "../../lib/agent.ts";
import { mrMark, mrNoun } from "../../lib/mergeRequests.ts";
import { arrangeAgain, foldTicket, type OverviewCard, type OverviewUnit, pickUnit, type Show, SHOW_NAME, useOverview, useOverviewProjects } from "../../lib/overview.ts";
import { issueUrl } from "../../lib/pluginBridge.ts";
import { type RunningScript, runName, stopRuns } from "../../lib/runningScripts.ts";
import { scriptLabel } from "../../lib/scripts.ts";
import type { PanelRow } from "../../lib/projectsPanel.ts";
import { absolutePath, pathCopySubmenu, revealEntries } from "../menus/fileMenu.tsx";
import { copyText, groups, I, later } from "../menus/menuParts.ts";
import { askClaudeAbout } from "../menus/textMenu.tsx";
import { rowActions, ticketActions } from "../projects/panelRows.ts";
import { useProjectDialogs } from "../projects/projectActions.ts";
import { openRequestEntries, requestNumberMenu } from "../projects/requestMenu.tsx";
import { badgeMenuEntries, rowSummary, runMenuEntries } from "../projects/projectsMenus.tsx";
import { attachEntries } from "../tickets/ticketMenus.tsx";
import { commitHere, openChanges, openFileInCode, restartRun, showInGit, showInProjects, showScripts } from "./overviewActions.ts";
import { chatAiName, chatKeyOf } from "./overviewChats.ts";
import { useOverviewDialogs } from "./OverviewDialogs.tsx";

/*
 * The Overview's right-click menus (agreed on the design, Bart 2026-12-31), in the house order: navigate ·
 * the place's own actions · copy and show · ask an assistant · destructive last. What a ticket's menu does to
 * several projects at once asks first and names them (OverviewDialogs.tsx).
 */

const item = (value: string, label: string, onSelect: () => void, extra: Partial<Extract<MenuEntry, { type: "item" }>> = {}): MenuEntry => ({ type: "item", value, label, onSelect, ...extra });
const sub = (value: string, label: string, icon: ReactNode, entries: MenuEntry[]): MenuEntry[] => (entries.length ? [{ type: "submenu", value, label, icon, entries }] : []);
const stopChat = (row: PanelRow) => {
  const k = chatKeyOf(row);
  void useAgent.getState().stop(k);
};
const removable = (r: PanelRow) => r.kind === "worktree" && r.state !== "missing" && !r.discarding;
const isRunning = (r: PanelRow) => r.activity === "working" || r.activity === "needs-input";

/** A running script's address, on a card and in the side panel. */
export const runMenu = (card: OverviewCard, run: RunningScript): MenuEntry[] => {
  const a = rowActions(card.group, card.row);
  const restart = item("restart", "Restart", () => void restartRun(card.row, run), { icon: <IconRescan size={I} /> });
  const entries = runMenuEntries(run, a);
  const stop = entries.findIndex((e) => e.type === "item" && e.value === "stop");
  return stop < 0 ? entries : [...entries.slice(0, stop), restart, ...entries.slice(stop)];
};

/** A project's card, and the side panel about it. */
export function projectMenu(card: OverviewCard, request?: HostRequestRow, inPanel = false): MenuEntry[] {
  const { row, group } = card;
  const a = rowActions(group, row);
  const url = row.issue ? issueUrl(row.issue) : undefined;
  const runs = row.runs ?? [];
  if (row.discarding) return groups([item("discarding", "Discarding…", () => {}, { disabled: true })], [item("copy:path", "Copy path", () => copyText(row.dir, "path"), { icon: <IconCopy size={I} /> })]);
  const ai = chatAiName(chatKeyOf(row));
  const branched = !!row.branch && (row.kind === "main" || row.kind === "worktree");
  return groups(
    row.activity === "needs-input" && ai ? [item("answer", `Answer ${row.asks ?? ai}…`, () => pickUnit(card.key, "chat"), { icon: <IconAgent size={I} /> })] : [],
    [
      item("open", row.state === "screen" ? "Go to project" : "Open project", a.open, { icon: <IconOpen size={I} />, hint: inPanel ? undefined : "↵" }),
      item("changes", "Show changes", () => pickUnit(card.key, "changes"), { icon: <IconDiff size={I} />, disabled: row.kind === "folder" }),
      ...(ai ? [item("chat", "Show chat", () => pickUnit(card.key, "chat"), { icon: <IconAgent size={I} /> })] : []),
    ],
    [
      ...(row.issue ? sub("ticket", `Ticket ${row.issue.kicker}`, <IconTicket size={I} />, badgeMenuEntries(row, a)) : branched ? attachEntries(undefined, a) : []),
      ...(request ? sub("request", `${mrNoun(request.provider) === "merge request" ? "Merge" : "Pull"} request ${mrMark(request)}`, <IconPullRequest size={I} />, requestEntries(request, row.dir)) : []),
      ...runs.flatMap((r) => sub(`run:${r.id}`, `${scriptLabel(r.script)}${r.url ? ` on ${r.url.replace(/^https?:\/\//, "").replace(/\/$/, "")}` : ""}`, <IconScripts size={I} />, runMenu(card, r))),
      item("scripts", "Run a script…", () => void showScripts(row), { icon: <IconScripts size={I} /> }),
    ],
    [
      ...(isRunning(row) && ai ? [item("stop", `Stop ${ai}`, () => stopChat(row), { icon: <IconStop size={I} /> })] : []),
      ...(row.kind === "folder" ? [] : [item("commit", "Commit…", later(() => void commitHere(row)), { icon: <IconCommit size={I} /> })]),
      ...(row.kind === "main" ? [item("new-worktree", "New worktree…", later(a.newWorktree), { icon: <IconWorktree size={I} /> })] : []),
      ...(a.terminal ? [item("terminal", "Open in Terminal", later(a.terminal), { icon: <IconTerminal size={I} /> })] : []),
    ],
    [
      ...sub("copy", "Copy", <IconCopy size={I} />, [
        item("copy:path", "Path", () => copyText(row.dir, "path")),
        ...(row.branch ? [item("copy:branch", "Branch name", () => copyText(row.branch!, "branch name"))] : []),
        ...(row.issue ? [item("copy:key", "Ticket key", () => copyText(row.issue!.kicker, "ticket key"))] : []),
        ...(url ? [item("copy:link", "Ticket link", () => copyText(url, "ticket link"))] : []),
        ...runs.filter((r) => r.url).map((r) => item(`copy:url:${r.id}`, `Address of ${scriptLabel(r.script)}`, () => copyText(r.url!, "address"))),
      ]),
      ...sub("show-in", "Show in", <IconProjects size={I} />, [item("in:projects", "Projects", () => showInProjects(row), { icon: <IconProjects size={I} /> }), ...(row.kind === "folder" ? [] : [item("in:git", "Git", () => void showInGit(row), { icon: <IconGitGraph size={I} /> })]), ...revealEntries(row.dir, row.dir)]),
    ],
    [item("ask", row.kind === "folder" || row.kind === "main" ? "Ask Claude about this project" : "Ask Claude about this worktree", () => askClaudeAbout(rowSummary(row, group?.title)), { icon: <IconAgent size={I} /> })],
    [
      ...(removable(row) ? [item("remove", "Remove worktree…", later(() => a.remove(false)), { icon: <IconTrash size={I} /> })] : []),
      ...(removable(row) && row.branch ? [item("remove-branch", "Remove worktree and branch…", later(() => a.remove(true)))] : []),
      ...(row.kind === "folder" || row.kind === "main" ? [item("forget", "Remove from list", a.forget)] : []),
    ],
  );
}

/** A request's entries in a card's submenu: its own menu's, one level flatter. */
function requestEntries(r: HostRequestRow, dir: string): MenuEntry[] {
  const own = requestNumberMenu(r, dir);
  const review = own.filter((e) => e.type === "item" && e.value === "ask-review");
  return groups(openRequestEntries(r, dir), r.url ? [item("copy:request", "Copy link", () => copyText(r.url!, "the link"), { icon: <IconCopy size={I} /> })] : [], review);
}

/** A ticket's frame, and the side panel about it. */
export function ticketMenu(unit: OverviewUnit, folded: boolean): MenuEntry[] {
  const t = unit.ticket!;
  const { kicker, title } = t.issue;
  const rows = unit.cards.map((c) => c.row).filter((r) => !r.discarding);
  const url = issueUrl(t.issue);
  const { ticket } = ticketActions(t);
  const dialog = useOverviewDialogs.setState;
  const n = (list: readonly unknown[]) => `${list.length} ${list.length === 1 ? "project" : "projects"}`;
  const at = rows.filter(isRunning);
  const names = [...new Set(at.map((r) => chatAiName(chatKeyOf(r))).filter(Boolean))];
  const runs = rows.flatMap((r) => r.runs ?? []);
  const mine = new Set(t.rows.map((x) => x.group.key));
  const others = useOverviewProjects.getState().list.filter((g) => !mine.has(g.key));
  const trees = unit.cards.filter((c) => removable(c.row));
  return groups(
    [
      item("changes", "Show changes of every project", () => pickUnit(unit.key, "changes"), { icon: <IconDiff size={I} /> }),
      ...(currentEngine() ? [item("chats", "Show chats", () => pickUnit(unit.key, "chat"), { icon: <IconAgent size={I} /> })] : []),
      item("ticket", `Open ticket ${kicker}`, () => ticket(false), { icon: <IconTicket size={I} /> }),
      ...(url ? [item("ticket-browser", "Open in the browser", () => ticket(true), { icon: <IconOpen size={I} /> })] : []),
    ],
    [
      ...sub("add", "Add a project", <IconPlus size={I} />, others.map((g) => item(`add:${g.path}`, `${g.hint ? `${g.title} (${g.hint})` : g.title}…`, later(() => useProjectDialogs.setState({ create: { dir: g.path, name: "", issue: t.issue } }))))),
      item("commit", `Commit in ${n(rows)}…`, later(() => dialog({ commit: unit })), { icon: <IconCommit size={I} /> }),
      ...(at.length && names.length ? [item("stop", `Stop ${names.join(" and ")} in ${n(at)}`, () => at.forEach(stopChat), { icon: <IconStop size={I} /> })] : []),
      ...(runs.length ? [item("stop-scripts", `Stop ${runs.length === 1 ? runName(runs[0]!) : `${runs.length} running scripts`}`, () => void stopRuns(runs), { icon: <IconStop size={I} /> })] : []),
    ],
    [
      item("fold", folded ? "Expand" : "Collapse", () => foldTicket(unit.key, !folded)),
      ...sub("copy", "Copy", <IconCopy size={I} />, [item("copy:key", "Ticket key", () => copyText(kicker, "ticket key")), item("copy:title", "Title", () => copyText(title, "title")), ...(url ? [item("copy:link", "Ticket link", () => copyText(url, "ticket link"))] : [])]),
    ],
    [item("ask", "Ask Claude about this ticket", () => askClaudeAbout(`Ticket ${kicker}: ${title}\nIts checkouts:\n${unit.cards.map((c) => rowSummary(c.row, c.name)).join("\n\n")}`), { icon: <IconAgent size={I} /> })],
    trees.length ? [item("remove", trees.length === 1 ? "Remove its worktree…" : `Remove its ${trees.length} worktrees…`, later(() => dialog({ remove: { ...unit, cards: trees } })), { icon: <IconTrash size={I} /> })] : [],
  );
}

export interface MapActions {
  newWorktree?: () => void;
  openFolder: () => void;
  cloneRepo: () => void;
  fit: () => void;
  refresh: () => void;
}
/** The empty map, and the bar over it. */
export function mapMenu(units: readonly OverviewUnit[], a: MapActions): MenuEntry[] {
  const { show, folded } = useOverview.getState();
  const tickets = units.filter((u) => u.ticket);
  const all = (on: boolean) => tickets.forEach((u) => foldTicket(u.key, on));
  return groups(
    [
      ...(a.newWorktree ? [item("new-worktree", "New worktree…", later(a.newWorktree), { icon: <IconWorktree size={I} /> })] : []),
      item("open-folder", "Open folder…", later(a.openFolder), { icon: <IconFolderOpen size={I} /> }),
      item("clone-repo", "Clone repository…", later(a.cloneRepo), { icon: <IconDownload size={I} /> }),
    ],
    [
      { type: "submenu", value: "show", label: "Show", entries: (Object.keys(SHOW_NAME) as Show[]).map((s) => item(`show:${s}`, SHOW_NAME[s], () => useOverview.setState({ show: s }), { icon: show === s ? <IconCheck size={I} /> : undefined })) },
      item("fit", "Fit everything", a.fit, { icon: <IconFit size={I} /> }),
      item("arrange", "Arrange again", arrangeAgain, { icon: <IconLayout size={I} />, disabled: !Object.keys(useOverview.getState().moved).length }),
      ...(tickets.length ? [item("fold-all", tickets.every((u) => folded[u.key]) ? "Expand all tickets" : "Collapse all tickets", () => all(!tickets.every((u) => folded[u.key])), { icon: <IconCollapseAll size={I} /> })] : []),
      item("refresh", "Read again", a.refresh, { icon: <IconRescan size={I} /> }),
    ],
    [item("ask", "Ask Claude what's in progress", () => askClaudeAbout(`What's in progress across my projects:\n${units.flatMap((u) => u.cards.filter((c) => c.row.kind !== "main" || c.row.issue || c.row.activity || c.row.runs).map((c) => rowSummary(c.row, c.name))).join("\n\n")}`), { icon: <IconAgent size={I} /> })],
  );
}

/** A changed file in the side panel, and its lines. */
export function fileMenu(row: PanelRow, f: GitStatusFile, against: GitStatus["against"], show: () => void): MenuEntry[] {
  const gone = f.status === "deleted";
  return groups(
    [item("lines", "Show its changes", show, { icon: <IconDiff size={I} /> }), ...(gone ? [] : [item("code", "Open in Code", () => void openFileInCode(row, f.path), { icon: <IconCode size={I} /> })]), item("all-changes", "Show in All changes", later(() => void openChanges(row, f.path)), { icon: <IconDiff size={I} /> })],
    [pathCopySubmenu(f.path, { root: row.dir }), ...(gone ? [] : revealEntries(absolutePath(f.path, row.dir), row.dir))],
    [item("ask", "Ask Claude about this change", () => askClaudeAbout(`The change in ${absolutePath(f.path, row.dir)}${row.branch ? ` on the branch ${row.branch}` : ""}`), { icon: <IconAgent size={I} /> })],
    // (against the branch it came from a file may be committed already: there is nothing to put back)
    against === "head" ? [item("revert", f.status === "untracked" || f.status === "added" ? "Delete file…" : "Revert…", later(() => useOverviewDialogs.setState({ revert: { row, file: f } })), { icon: <IconUndo size={I} /> })] : [],
  );
}

/** A chat's tab. */
export const chatTabMenu = (o: { show: () => void; working: boolean; stop: () => void; openThere: () => void; title: string }): MenuEntry[] =>
  groups(
    [item("show", "Show", o.show, { icon: <IconAgent size={I} /> }), item("open", "Open in the project", o.openThere, { icon: <IconOpen size={I} /> })],
    o.working ? [item("stop", "Stop", o.stop, { icon: <IconStop size={I} /> })] : [],
    [item("copy", "Copy the title", () => copyText(o.title, "the title"), { icon: <IconCopy size={I} /> })],
  );

/** A ticket's list of chats: one of its projects. */
export const ticketChatMenu = (card: OverviewCard): MenuEntry[] =>
  groups(
    [item("show", "Show chat", () => pickUnit(card.key, "chat"), { icon: <IconAgent size={I} /> }), item("open", "Open project", () => rowActions(card.group, card.row).open(), { icon: <IconOpen size={I} /> })],
    [item("write", "Write to this one only", () => useOverview.setState((s) => ({ only: { ...s.only, [`ticket:${card.row.issue?.plugin}:${card.row.issue?.kicker}`]: [card.key] } })), { icon: <IconArrowUp size={I} /> })],
    isRunning(card.row) ? [item("stop", "Stop", () => stopChat(card.row), { icon: <IconStop size={I} /> })] : [],
    [item("copy", "Copy path", () => copyText(card.row.dir, "path"), { icon: <IconCopy size={I} /> })],
  );
