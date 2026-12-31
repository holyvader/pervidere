import type { MenuEntry } from "@pervidere/design-system";
import type { HostCiState, HostRequestRow } from "@pervidere/schema";
import { nameOf } from "../../lib/assistants.ts";
import { requestWord } from "../../lib/branchRequests.ts";
import { mrMark, mrNoun } from "../../lib/mergeRequests.ts";
import { openInBrowser } from "../../lib/pluginLinks.ts";
import { newTerminal } from "../../lib/terminal.ts";
import { useMemo } from "react";
import { useCodeEditor } from "../../lib/codeEditor.ts";
import { useClaudeTabStates, useOpenProjects } from "../../lib/openProjects.ts";
import { useProjectLabels } from "../../lib/projectLabels.ts";
import { removeProjects } from "../../lib/projects.ts";
import { activityOfThread, type Activity, type PanelContext, type PanelGroup, type PanelRow, type TicketGroup } from "../../lib/projectsPanel.ts";
import { runName, stopRuns, useRunningScripts } from "../../lib/runningScripts.ts";
import { askAttach, type BranchAt, detachTicket } from "../../lib/ticketPick.ts";
import { isDiscarding, threadsWithState, useThreads, whoAsks } from "../../lib/threads.ts";
import { useExplorer } from "../../store.ts";
import { closeRow, doPrune, openRow, openRowTicket, readAgain, refreshNow, showRun, showThread, useProjectDialogs, viaOf } from "./projectActions.ts";
import { badgeMenuEntries, type GroupMenuActions, type RowMenuActions, runMenuEntries, type TicketMenuActions } from "./projectsMenus.tsx";
import { requestNumberMenu } from "./requestMenu.tsx";

/* The Projects panel's rows outside React's components: their actions, the app state they read, their tooltip. */

export const newWorktree = (dir: string) => useProjectDialogs.setState({ create: { dir, name: "" } });
export async function forget(dirs: string[]) {
  await removeProjects(dirs);
  const { fetchSnapshotList } = await import("../../lib/api.ts");
  await fetchSnapshotList().catch(() => undefined);
  refreshNow();
}
/** A row's branch, for its ticket: written through its own folder while that's open, else its repository's main checkout. */
const branchAt = (g: PanelGroup | undefined, r: PanelRow): BranchAt => ({ via: g && r.state === "closed" ? viaOf(g) : r.dir, branch: r.branch!, tree: r.tree, issue: r.issue });
/** What a row's click, keys and menu do (its group, when it has one, is the project it goes through). */
export const rowActions = (g: PanelGroup | undefined, r: PanelRow): RowMenuActions => ({
  open: () => void openRow(r),
  close: () => closeRow(r),
  ticket: (browser?: boolean) => void openRowTicket(r, browser),
  thread: () => void showThread(r),
  newWorktree: () => newWorktree(g ? g.path : r.dir),
  remove: (withBranch: boolean) => useProjectDialogs.setState({ remove: { row: r, withBranch, via: g ? viaOf(g) : r.dir } }),
  attach: () => askAttach(branchAt(g, r)),
  detach: () => r.issue && void detachTicket({ ...branchAt(g, r), issue: r.issue }),
  prune: () => void doPrune(g ? viaOf(g) : r.dir),
  forget: () => void forget([r.dir]),
  refresh: readAgain,
  output: (run) => void showRun(r, run),
  stop: (runs) => void stopRuns(runs),
  terminal: () =>
    void openRow(r).then(() => {
      if (useExplorer.getState().snapshot?.rootDir === r.dir) void newTerminal();
    }),
});

/** What a repository header's menu does. */
export const groupActions = (g: PanelGroup): GroupMenuActions => ({
  open: () => void openRow({ dir: g.path, state: "closed" }),
  newWorktree: () => newWorktree(g.path),
  prune: () => void doPrune(viaOf(g)),
  refresh: readAgain,
  forget: () => void forget(g.rows.filter((r) => r.kind === "main").map((r) => r.dir)),
});
/** What a ticket header's menu does. The ticket opens beside the project on screen when it is one of its own, so the project changes only when it has to. */
export const ticketActions = (t: TicketGroup): TicketMenuActions => {
  const { row, group } = t.rows.find((x) => x.row.state === "screen") ?? t.rows.find((x) => x.row.state === "open") ?? t.rows.find((x) => x.row.state !== "missing" && !x.row.discarding) ?? t.rows[0]!;
  return { ticket: rowActions(group, row).ticket };
};

/** The app's state the rows need, as one context (recomputed when any of it changes). */
export function usePanelContext(): PanelContext {
  const onScreen = useExplorer((s) => s.snapshot?.rootDir);
  const order = useOpenProjects((s) => s.order);
  const unsavedBg = useOpenProjects((s) => s.unsaved);
  const dirty = useCodeEditor((s) => s.dirty);
  const tabStates = useClaudeTabStates((s) => s);
  const threads = useThreads((s) => s.byProject);
  const discarding = useThreads((s) => s.discarding);
  const pkgs = useProjectLabels((s) => s.pkgs);
  const scripts = useRunningScripts(order);
  return useMemo(() => {
    const open = new Set(order);
    const threadState = (rootDir: string, id: string): Activity => {
      const t = threadsWithState(rootDir).find((x) => x.rec.id === id);
      return t ? activityOfThread(t.state, t.seen) : undefined;
    };
    return {
      onScreen,
      open,
      unsaved: (dir) => (dir === onScreen ? Object.keys(dirty).length : (unsavedBg[dir]?.length ?? 0)),
      activity: ({ dir, kind, thread }) => {
        if (thread) return threadState(thread.rootDir, thread.id);
        if (kind === "main" || kind === "folder") {
          const main = threads[dir] ? threadState(dir, "main") : undefined;
          if (main === "needs-input" || main === "working") return main;
        }
        return tabStates[dir];
      },
      asks: ({ dir, thread }) => {
        const e = whoAsks(thread?.rootDir ?? dir, thread?.id);
        return e && nameOf(e);
      },
      runs: (dir) => scripts[dir],
      label: (dir) => pkgs[dir],
      discarding: (t) => isDiscarding(t.rootDir, t.id),
    };
    // threads: its states are read through threadsWithState
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onScreen, order, unsavedBg, dirty, tabStates, threads, discarding, pkgs, scripts]);
}

const HOME = /^(\/Users\/[^/]+|\/home\/[^/]+)/;
export const tilde = (p: string) => p.replace(HOME, "~");

/** One line of a tooltip: its dim label, then the value; `lead` and `tail` are the dim parts around what matters. */
export interface TipFact {
  label: string;
  lead?: string;
  value: string;
  tail?: string;
  /** A path or a branch: monospace. */
  code?: boolean;
  tone?: "changed" | "running";
  /** What a click on it does: the value is a link. */
  open?: () => void;
  /** The link's right-click menu. */
  menu?: () => MenuEntry[];
  /** Copied by the button after it. */
  copy?: string;
}
export interface Tip {
  title: string;
  /** The ticket key before the title, in its tracker's colour (`origin`). */
  ticket?: string;
  openTicket?: () => void;
  ticketMenu?: () => MenuEntry[];
  origin?: PanelRow["origin"];
  version?: string;
  facts: TipFact[];
}

/** A path with everything before its last part dimmed. */
function pathFact(label: string, path: string): TipFact {
  const at = path.replace(/[\\/]+$/, "").search(/[^\\/]+$/);
  return { label, ...(at > 0 ? { lead: path.slice(0, at) } : {}), value: at > 0 ? path.slice(at) : path, code: true, copy: path };
}

const PROVIDER: Record<string, string> = { github: "GitHub", gitlab: "GitLab" };
/** A repository header's tooltip: its name, where it comes from and where it is. */
export const groupTip = (g: PanelGroup): Tip => ({
  title: g.title,
  version: g.version,
  facts: [...(g.remote ? [pathFact(g.provider ? PROVIDER[g.provider]! : "Repository", g.remote)] : []), pathFact("Folder", tilde(g.path))],
});

/** A ticket header's tooltip: its whole title, and the projects it is in. */
export const ticketTip = (t: TicketGroup, openTicket?: () => void): Tip => ({
  title: t.issue.title,
  ticket: t.issue.kicker,
  origin: t.origin,
  ...(openTicket ? { openTicket } : {}),
  facts: [{ label: t.projects === 1 ? "Project" : "Projects", value: [...new Set(t.rows.map((x) => x.group))].map((g) => (g.hint ? `${g.title} (${g.hint})` : g.title)).join(", ") }],
});

const CHECKS: Partial<Record<HostCiState, string>> = { passed: "checks passed", failed: "checks failed", running: "checks running", pending: "checks waiting", canceled: "checks canceled" };
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const KIND: Record<PanelRow["kind"], string> = { main: "Main checkout", thread: "Assistant thread", parallel: "Parallel step's copy", worktree: "Worktree", folder: "Folder without git" };
/** The row's tooltip: everything that identifies it, one fact a line. */
export function rowTip(r: PanelRow, project?: string, request?: HostRequestRow, actions?: RowMenuActions): Tip {
  const facts: TipFact[] = [{ label: "Type", value: KIND[r.kind], ...(r.kind === "worktree" && r.app ? { tail: " made by the app" } : r.thread ? { tail: ` “${r.thread.title}”` } : {}) }];
  for (const run of r.runs ?? []) facts.push({ label: "Running", value: runName(run), tone: "running", ...(run.url ? { open: () => openInBrowser(run.url!), menu: () => runMenuEntries(run, actions) } : {}) });
  if (r.chat) facts.push({ label: "From the chat", value: r.chat });
  if (project) facts.push({ label: "Project", value: project });
  if (r.branch) facts.push({ label: "Branch", value: r.branch, code: true, copy: r.branch, ...(r.upstream ? { tail: ` → ${r.upstream}` } : {}) });
  else if (r.head) facts.push({ label: "Detached at", value: r.head, code: true });
  if (request) facts.push({ label: cap(mrNoun(request.provider)), value: `${mrMark(request)}${request.title ? ` ${request.title}` : ""}`, tail: ` ${[requestWord(request) || "open", request.ci && CHECKS[request.ci]].filter(Boolean).join(", ")}`, ...(request.url ? { open: () => openInBrowser(request.url!), menu: () => requestNumberMenu(request, r.dir) } : {}) });
  if (r.changed) facts.push({ label: "Changes", value: `${r.changed} ${r.changed === 1 ? "file" : "files"}`, tone: "changed" });
  else if (r.changed === 0) facts.push({ label: "Changes", value: "None" });
  if (r.ahead || r.behind) facts.push({ label: "Commits", value: [r.ahead && `${r.ahead} ahead`, r.behind && `${r.behind} behind`].filter(Boolean).join(", ") });
  if (r.locked) facts.push({ label: "Locked", value: "Yes" });
  facts.push({ ...pathFact("Folder", tilde(r.dir)), copy: r.dir });
  return { title: r.title, ...(r.issue ? { ticket: r.issue.kicker, origin: r.origin, ...(actions ? { openTicket: () => actions.ticket(false), ticketMenu: () => badgeMenuEntries(r, actions) } : {}) } : {}), version: r.version, facts };
}

/** A missing folder's tooltip. */
export const missingTip = (dir: string): Tip => ({ title: dir.split("/").pop()!, facts: [{ label: "Type", value: "Missing folder" }, pathFact("Folder", tilde(dir))] });
