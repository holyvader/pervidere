import { currentEngine } from "../../lib/agent.ts";
import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconCheck, IconCopy, IconDownload, IconExternal, IconFolderOpen, IconHistory, IconOpen, IconPlus, IconProjects, IconRescan, IconScripts, IconStop, IconTerminal, IconTicket, IconTrash, IconWorktree } from "@pervidere/design-system/icons";
import type { HostRequestRow } from "@pervidere/schema";
import { issueUrl } from "../../lib/pluginBridge.ts";
import { openInBrowser } from "../../lib/pluginLinks.ts";
import { runName, type RunningScript } from "../../lib/runningScripts.ts";
import { scriptLabel } from "../../lib/scripts.ts";
import { type Chip, type PanelGroup, type PanelRow, type TicketGroup, toggleGroup, useProjectsPanel } from "../../lib/projectsPanel.ts";
import { revealEntries } from "../menus/fileMenu.tsx";
import { copyText, groups, I, later } from "../menus/menuParts.ts";
import { askClaudeAbout } from "../menus/textMenu.tsx";
import { attachEntries } from "../tickets/ticketMenus.tsx";
import { openRequestEntries } from "./requestMenu.tsx";

/*
 * The Projects panel's right-click menus (CLAUDE.md: every surface has one), in the house order:
 * navigate · the place's own actions · Copy ▸ / reveal · Ask Claude · destructive last. Each takes what
 * it does as callbacks (the panel's), so the entries are testable without a DOM (test/projectsPanel.test.ts).
 */

export interface RowMenuActions {
  open: () => void;
  close: () => void;
  ticket: (browser?: boolean) => void;
  thread: () => void;
  newWorktree: () => void;
  remove: (withBranch: boolean) => void;
  /** Attach a ticket… / Change ticket…, and Detach ticket. */
  attach: () => void;
  detach: () => void;
  prune: () => void;
  forget: () => void;
  refresh: () => void;
  /** A running script's output in the Scripts tab (the row opens first), and stopping scripts where they run. */
  output?: (run: RunningScript) => void;
  stop?: (runs: RunningScript[]) => void;
  /** A shell in this folder (the row opens first when it isn't on screen). */
  terminal?: () => void;
}

const item = (value: string, label: string, onSelect: () => void, extra: Partial<Extract<MenuEntry, { type: "item" }>> = {}): MenuEntry => ({ type: "item", value, label, onSelect, ...extra });

/** What a row tells Claude (Ask Claude about this worktree). */
export function rowSummary(r: PanelRow, project?: string): string {
  const parts = [
    `${r.kind === "main" ? "Main checkout" : r.kind === "thread" ? "Assistant thread copy" : r.kind === "parallel" ? "Parallel step copy" : r.kind === "folder" ? "Folder" : "Worktree"}${project ? ` of ${project}` : ""}: ${r.title}`,
    r.issue ? `Ticket ${r.issue.kicker}: ${r.issue.title}` : "",
    r.branch ? `Branch ${r.branch}${r.ahead !== undefined ? ` (${r.ahead} ahead, ${r.behind} behind ${r.upstream ?? "upstream"})` : ""}` : r.head ? `Detached at ${r.head}` : "",
    r.changed !== undefined ? `${r.changed} changed files` : "",
    r.runs ? `Running: ${r.runs.map(runName).join(", ")}` : "",
    `Folder ${r.dir}`,
  ];
  return parts.filter(Boolean).join("\n");
}

/** Copy ▸ for a row: path, branch, ticket key and link. */
function rowCopy(r: PanelRow): MenuEntry {
  const url = r.issue ? issueUrl(r.issue) : undefined;
  const entries: MenuEntry[] = [
    item("copy:path", "Path", () => copyText(r.dir, "path")),
    ...(r.runs ?? []).filter((x) => x.url).map((x) => item(`copy:url:${x.id}`, `Address of ${scriptLabel(x.script)}`, () => copyText(x.url!, "address"))),
    ...(r.branch ? [item("copy:branch", "Branch name", () => copyText(r.branch!, "branch name"))] : []),
    ...(r.issue ? [item("copy:key", "Ticket key", () => copyText(r.issue!.kicker, "ticket key"))] : []),
    ...(url ? [item("copy:link", "Ticket link", () => copyText(url, "ticket link"))] : []),
  ];
  return { type: "submenu", value: "copy", label: "Copy", icon: <IconCopy size={I} />, entries };
}

/** A worktree / checkout / thread copy row. */
export function rowMenuEntries(r: PanelRow, a: RowMenuActions, project?: string, request?: HostRequestRow): MenuEntry[] {
  // its folder is going: nothing to open or close there
  if (r.discarding) return groups([item("discarding", "Discarding…", () => {}, { disabled: true }), item("refresh", "Read again", a.refresh, { icon: <IconRescan size={I} /> })], [rowCopy(r)]);
  const missing = r.state === "missing";
  const open = r.state === "open" || r.state === "screen";
  const runs = r.runs ?? [];
  const removable = r.kind === "worktree" && !missing;
  return groups(
    [
      ...(missing ? [] : [item("open", r.state === "screen" ? "Shown" : "Open", a.open, { icon: <IconOpen size={I} />, disabled: r.state === "screen", hint: "↵" })]),
      ...(r.issue ? [item("ticket", `Open ticket ${r.issue.kicker}`, () => a.ticket(false), { icon: <IconTicket size={I} /> })] : []),
      ...(r.issue && issueUrl(r.issue) ? [item("ticket-browser", `Open ${r.issue.kicker} in the browser`, () => a.ticket(true), { icon: <IconExternal size={I} /> })] : []),
      ...(request ? openRequestEntries(request, r.dir) : []),
      ...(r.thread && !missing && currentEngine() ? [item("thread", "Show its thread", a.thread, { icon: <IconAgent size={I} /> })] : []),
      ...(a.output ? runs.map((x) => item(`output:${x.id}`, `Show the output of ${scriptLabel(x.script)}`, () => a.output!(x), { icon: <IconScripts size={I} /> })) : []),
      ...runs.filter((x) => x.url).map((x) => item(`url:${x.id}`, `Open ${runName(x)} in the browser`, () => openInBrowser(x.url!), { icon: <IconExternal size={I} /> })),
      ...(a.terminal && !missing ? [item("terminal", "Open in Terminal", later(a.terminal), { icon: <IconTerminal size={I} /> })] : []),
    ],
    [
      ...(a.stop ? runs.map((x) => item(`stop:${x.id}`, `Stop ${scriptLabel(x.script)}`, () => a.stop!([x]), { icon: <IconStop size={I} /> })) : []),
      ...(open ? [item("close", "Close", a.close)] : []),
      ...(r.kind === "main" ? [item("new-worktree", "New worktree…", later(a.newWorktree), { icon: <IconWorktree size={I} /> })] : []),
      // a Claude thread's copy has a branch of its own; a detached checkout has none to attach to
      ...(!missing && r.branch && (r.kind === "main" || r.kind === "worktree") ? attachEntries(r.issue, a) : []),
      ...(missing ? [item("prune", "Prune missing worktrees", a.prune)] : []),
      item("refresh", "Read again", a.refresh, { icon: <IconRescan size={I} /> }),
    ],
    [rowCopy(r), ...(missing ? [] : revealEntries(r.dir, r.dir))],
    [item("ask", r.kind === "folder" ? "Ask Claude about this project" : "Ask Claude about this worktree", () => askClaudeAbout(rowSummary(r, project)), { icon: <IconAgent size={I} /> })],
    [
      ...(removable ? [item("remove", "Remove worktree…", later(() => a.remove(false)), { icon: <IconTrash size={I} /> })] : []),
      ...(removable && r.branch ? [item("remove-branch", "Remove worktree and branch…", later(() => a.remove(true)))] : []),
      ...(r.kind === "folder" || r.kind === "main" ? [item("forget", "Remove from list", a.forget)] : []),
    ],
  );
}

export interface GroupMenuActions {
  open: () => void;
  newWorktree: () => void;
  prune: () => void;
  refresh: () => void;
  forget: () => void;
}

/** A repository's header. */
export function groupMenuEntries(g: PanelGroup, collapsed: boolean, a: GroupMenuActions): MenuEntry[] {
  return groups(
    [item("open-main", "Open main checkout", a.open, { icon: <IconOpen size={I} /> }), item("fold", collapsed ? "Expand" : "Collapse", () => toggleGroup(g.key, !collapsed))],
    [item("new-worktree", "New worktree…", later(a.newWorktree), { icon: <IconWorktree size={I} /> }), item("prune", "Prune missing worktrees", a.prune), item("refresh", "Read again", a.refresh, { icon: <IconRescan size={I} /> })],
    [
      {
        type: "submenu",
        value: "copy",
        label: "Copy",
        icon: <IconCopy size={I} />,
        entries: [item("copy:name", "Name", () => copyText(g.title, "name")), item("copy:path", "Path", () => copyText(g.path, "path")), ...(g.remoteUrl ? [item("copy:remote", "Remote URL", () => copyText(g.remoteUrl!, "remote URL"))] : [])],
      },
      ...revealEntries(g.path, g.path),
    ],
    [item("ask", "Ask Claude about this project", () => askClaudeAbout(`Project ${g.title}${g.version ? ` ${g.version}` : ""}\nFolder ${g.path}${g.remote ? `\nRemote ${g.remote}` : ""}\nWorktrees: ${g.rows.map((r) => `${r.badge ?? ""} ${r.title} (${r.branch ?? r.head ?? "?"})`).join("; ")}`), { icon: <IconAgent size={I} /> })],
    [item("forget", "Remove from list", a.forget)],
  );
}

export interface TicketMenuActions {
  ticket: (browser?: boolean) => void;
}
/** A ticket's header (From tickets). */
export function ticketMenuEntries(t: TicketGroup, collapsed: boolean, a: TicketMenuActions & Pick<AreaMenuActions, "collapseAll" | "expandAll">): MenuEntry[] {
  const { kicker, title } = t.issue;
  const url = issueUrl(t.issue);
  return groups(
    [item("ticket", `Open ticket ${kicker}`, () => a.ticket(false), { icon: <IconTicket size={I} /> }), ...(url ? [item("ticket-browser", `Open ${kicker} in the browser`, () => a.ticket(true), { icon: <IconExternal size={I} /> })] : [])],
    [item("fold", collapsed ? "Expand" : "Collapse", () => toggleGroup(t.key, !collapsed)), item("collapse-all", "Collapse all", a.collapseAll), item("expand-all", "Expand all", a.expandAll)],
    [
      {
        type: "submenu",
        value: "copy",
        label: "Copy",
        icon: <IconCopy size={I} />,
        entries: [item("copy:key", "Ticket key", () => copyText(kicker, "ticket key")), item("copy:title", "Title", () => copyText(title, "title")), ...(url ? [item("copy:link", "Ticket link", () => copyText(url, "ticket link"))] : [])],
      },
    ],
    [item("ask", "Ask Claude about this ticket", () => askClaudeAbout(`Ticket ${kicker}: ${title}\nIts checkouts:\n${t.rows.map((x) => rowSummary(x.row, x.group.title)).join("\n\n")}`), { icon: <IconAgent size={I} /> })],
  );
}

/** A running script's address in a row's card. */
export function runMenuEntries(run: RunningScript, a?: Pick<RowMenuActions, "output" | "stop">): MenuEntry[] {
  return groups(
    [
      ...(run.url ? [item("url", "Open in the browser", () => openInBrowser(run.url!), { icon: <IconExternal size={I} /> })] : []),
      ...(a?.output ? [item("output", "Show the output", () => a.output!(run), { icon: <IconScripts size={I} /> })] : []),
    ],
    a?.stop ? [item("stop", "Stop", () => a.stop!([run]), { icon: <IconStop size={I} /> })] : [],
    run.url ? [item("copy:url", "Copy address", () => copyText(run.url!, "address"), { icon: <IconCopy size={I} /> })] : [],
  );
}

/** The origin badge (a ticket key). */
export function badgeMenuEntries(r: PanelRow, a: Pick<RowMenuActions, "ticket" | "attach" | "detach">): MenuEntry[] {
  if (!r.issue) return [];
  const url = issueUrl(r.issue);
  return groups(
    [item("ticket", "Open ticket", () => a.ticket(false), { icon: <IconTicket size={I} /> }), ...(url ? [item("ticket-browser", "Open in the browser", () => a.ticket(true), { icon: <IconExternal size={I} /> })] : [])],
    [item("copy:key", "Copy key", () => copyText(r.issue!.kicker, "ticket key")), ...(url ? [item("copy:link", "Copy link", () => copyText(url, "ticket link"))] : [])],
    r.branch && r.kind !== "thread" && r.kind !== "parallel" ? attachEntries(r.issue, a) : [],
  );
}

export interface AreaMenuActions {
  openFolder: () => void;
  /** Clone repository… (G2) */
  cloneRepo?: () => void;
  newWorktree?: () => void;
  refresh: () => void;
  collapseAll: () => void;
  expandAll: () => void;
  askProgress: () => void;
}

const CHIPS: { chip: Chip; label: string }[] = [
  { chip: "all", label: "All" },
  { chip: "running", label: "Running" },
  { chip: "open", label: "Open" },
  { chip: "needs", label: "Needs you" },
  { chip: "tickets", label: "From tickets" },
];

/** The panel's empty area (and its header). */
export function areaMenuEntries(a: AreaMenuActions, chip: Chip, openFolderKey?: string): MenuEntry[] {
  return groups(
    [item("open-folder", "Open folder…", later(a.openFolder), { icon: <IconPlus size={I} />, ...(openFolderKey ? { hint: openFolderKey } : {}) }), ...(a.cloneRepo ? [item("clone-repo", "Clone repository…", later(a.cloneRepo), { icon: <IconDownload size={I} /> })] : [])],
    [
      ...(a.newWorktree ? [item("new-worktree", "New worktree…", later(a.newWorktree), { icon: <IconWorktree size={I} /> })] : []),
      { type: "submenu", value: "show", label: "Show", entries: CHIPS.map((c) => item(`show:${c.chip}`, c.label, () => useProjectsPanel.setState({ chip: c.chip }), { icon: chip === c.chip ? <IconCheck size={I} /> : undefined })) },
      item("collapse-all", "Collapse all", a.collapseAll),
      item("expand-all", "Expand all", a.expandAll),
      item("refresh", "Read again", a.refresh, { icon: <IconRescan size={I} /> }),
    ],
    [item("ask", "Ask Claude what's in progress", a.askProgress, { icon: <IconAgent size={I} /> })],
  );
}

/** The empty part of the top bar's project list (FolderSwitcher.tsx). */
export function switcherMenuEntries(a: { newWorktree?: () => void; cloneRepo: () => void; browse: () => void; manage: () => void; refresh: () => void; collapseAll: () => void; expandAll: () => void }): MenuEntry[] {
  return groups(
    [
      ...(a.newWorktree ? [item("new-worktree", "New worktree…", later(a.newWorktree), { icon: <IconWorktree size={I} /> })] : []),
      item("clone-repo", "Clone repository…", later(a.cloneRepo), { icon: <IconDownload size={I} /> }),
      item("browse", "Browse for a folder…", later(a.browse), { icon: <IconFolderOpen size={I} /> }),
    ],
    [item("collapse-all", "Collapse all", a.collapseAll), item("expand-all", "Expand all", a.expandAll), item("refresh", "Read again", a.refresh, { icon: <IconRescan size={I} /> }), item("manage", "Manage projects…", later(a.manage))],
  );
}

/** The no-project page's empty-area menu: the page's own buttons. */
export function noProjectMenuEntries(a: { openFolder: () => void; cloneRepo?: () => void; reopen?: { label: string; run: () => void }; showProjects: () => void }): MenuEntry[] {
  return groups(
    [
      { type: "item", value: "open", label: "Open folder…", icon: <IconFolderOpen size={I} />, onSelect: a.openFolder },
      ...(a.cloneRepo ? [{ type: "item" as const, value: "clone", label: "Clone repository…", icon: <IconDownload size={I} />, onSelect: a.cloneRepo }] : []),
      ...(a.reopen ? [{ type: "item" as const, value: "reopen", label: `Reopen ${a.reopen.label}`, icon: <IconHistory size={I} />, onSelect: a.reopen.run }] : []),
    ],
    [{ type: "item", value: "projects", label: "Focus the Projects panel", icon: <IconProjects size={I} />, onSelect: a.showProjects }],
  );
}

