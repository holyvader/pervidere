import type { BranchIssue } from "@pervidere/schema/plugins";
import { forgetCheckout } from "../../lib/welcome.ts";
import { create } from "zustand";
import { closeProject, switchTo, useOpenProjects } from "../../lib/openProjects.ts";
import { issueUrl, openTicket, sideViewItem } from "../../lib/pluginBridge.ts";
import { openInBrowser } from "../../lib/pluginLinks.ts";
import { type PanelGroup, type PanelRow, pruneWorktrees, refreshProjects, removeWorktree } from "../../lib/projectsPanel.ts";
import type { RunningScript } from "../../lib/runningScripts.ts";
import { useScripts } from "../../lib/scripts.ts";
import { isDiscardingDir, loadThreads, openWorkspace, useThreads } from "../../lib/threads.ts";
import { rereadBranchRequests } from "../../lib/branchRequests.ts";
import { useAgent } from "../../lib/agent.ts";
import { fetchSnapshotList } from "../../lib/api.ts";
import { removeProjects } from "../../lib/projects.ts";
import { useCodeEditor } from "../../lib/codeEditor.ts";
import { useExplorer } from "../../store.ts";

/*
 * What the Projects panel's rows do (click, Enter, the menus): open / close a folder, a thread's copy,
 * a ticket, and the dialogs (New worktree…, Remove worktree…) the panel draws.
 */

/** The dialogs the panel shows: New worktree (from a project, maybe for a ticket) and Remove worktree. */
export interface NewWorktreeAsk {
  /** The project folder it's made from (the main checkout's). */
  dir: string;
  name: string;
  issue?: BranchIssue;
  /** Plugin name shown as "From Jira". */
  from?: string;
  /** Answer for a plugin that asked (Start work): created or not. */
  done?: (r: { created: boolean; dir?: string; branch?: string }) => void;
}
export interface RemoveAsk {
  row: PanelRow;
  withBranch: boolean;
  /** The project folder the request goes through. */
  via: string;
}
/** `close`: an open project with unsaved files asked to close (Cancel · Discard · Save all and close). */
export const useProjectDialogs = create<{ create?: NewWorktreeAsk; remove?: RemoveAsk; close?: string }>(() => ({}));

const openRoots = () => new Set(useOpenProjects.getState().order);
/** Read again, asked for: the hosts' request numbers too (refreshNow runs every 15 s without them). */
export const readAgain = () => {
  refreshNow();
  rereadBranchRequests();
};
export const refreshNow = () => void refreshProjects(useOpenProjects.getState().order);

/** Opens a row: its kept slot at once, else read (a thread's copy as that thread's workspace). */
export async function openRow(row: Pick<PanelRow, "dir" | "state" | "thread">) {
  if (isDiscardingDir(row.dir)) return useExplorer.getState().notify("This thread is being discarded", "warning");
  if (row.state === "missing") return useExplorer.getState().notify("This folder is gone: prune it from the list", "warning");
  if (row.thread) {
    const { rootDir, id } = row.thread;
    if (!useThreads.getState().byProject[rootDir]?.list.some((t) => t.id === id)) await loadThreads(rootDir);
    if (useThreads.getState().byProject[rootDir]?.list.some((t) => t.id === id && t.dir)) {
      if (useExplorer.getState().snapshot?.rootDir === row.dir) return;
      if (openRoots().has(row.dir)) return switchTo(row.dir);
      return openWorkspace(rootDir, id);
    }
  }
  await switchTo(row.dir);
}

/** Closes an open row (its scripts and threads keep running). */
export const closeRow = (row: Pick<PanelRow, "dir">) => askCloseProject(row.dir);

/** The active project's unsaved files are the editor's; a kept slot's were kept with it. */
export function unsavedOf(root: string): string[] {
  return root === useExplorer.getState().snapshot?.rootDir ? Object.keys(useCodeEditor.getState().dirty) : (useOpenProjects.getState().unsaved[root] ?? []);
}

/** Closes a project at once, or asks first when it has unsaved files (D23). */
export function askCloseProject(root: string) {
  if (unsavedOf(root).length) useProjectDialogs.setState({ close: root });
  else void closeProject(root);
}

/** A running script's output, in the Scripts tab of its project (opened first). */
export async function showRun(row: Pick<PanelRow, "dir" | "state" | "thread">, run: RunningScript) {
  await openRow(row);
  if (useExplorer.getState().snapshot?.rootDir !== row.dir) return;
  await useScripts.getState().load(row.dir);
  if (useScripts.getState().dir === row.dir) useScripts.getState().show(run.script);
}

/** The Claude panel on that thread: its workspace first. */
export async function showThread(row: Pick<PanelRow, "dir" | "state" | "thread">) {
  await openRow(row);
  if (isDiscardingDir(row.dir)) return;
  const a = useAgent.getState();
  if (!a.open) a.setOpen(true);
}

/** The ticket's tab in its plugin's workspace (the row's project opened first), else the browser. */
export async function openRowTicket(row: Pick<PanelRow, "dir" | "state" | "thread" | "issue">, browser = false) {
  const issue = row.issue;
  if (!issue) return;
  const url = issueUrl(issue);
  const key = `${issue.plugin}/${issue.view}`;
  const on = !!sideViewItem(key)?.decl.tabs;
  if (browser || !on) {
    if (url) openInBrowser(url);
    else useExplorer.getState().notify(`Turn on the ${issue.plugin} plugin in Settings to open ${issue.kicker}`, "warning");
    return;
  }
  if (useExplorer.getState().snapshot?.rootDir !== row.dir) await openRow(row);
  openTicket(key, { row: issue.row, kicker: issue.kicker, title: issue.title, ...(url ? { url } : {}) });
}

/** The folder a repository's writes go through (its main checkout's project folder). */
export const viaOf = (g: Pick<PanelGroup, "path">) => g.path;

/** Removes the asked worktree; uncommitted changes need a second, forced go. */
export async function doRemove(ask: RemoveAsk, force: boolean): Promise<{ error?: string; dirty?: boolean }> {
  if (openRoots().has(ask.row.dir)) await closeProject(ask.row.dir);
  const r = await removeWorktree(ask.via, ask.row.tree, { branch: ask.withBranch, force });
  if (r.code === "dirty") return { dirty: true, error: r.error };
  if (r.error) return { error: r.error };
  forgetCheckout(ask.row.dir);
  // its snapshots go too: a removed folder isn't listed as missing
  await removeProjects([ask.row.dir]).catch(() => undefined);
  await fetchSnapshotList().catch(() => undefined);
  useExplorer.getState().notify(r.note ? `Removed the worktree. ${r.note}` : ask.withBranch ? `Removed the worktree and ${ask.row.branch}` : "Removed the worktree", "done");
  refreshNow();
  return {};
}

export async function doPrune(via: string) {
  const r = await pruneWorktrees(via);
  if (r.status !== 200) useExplorer.getState().notify(typeof r.body.error === "string" ? r.body.error : "Couldn't prune", "failed");
  refreshNow();
}

/** A branch name from a ticket: `pv-142-projects-panel-in-the-sidebar`, at most 60 characters. */
export function branchFromTicket(key: string, title: string): string {
  const slug = `${key} ${title}`
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.slice(0, 60).replace(/-+$/, "") || "worktree";
}
