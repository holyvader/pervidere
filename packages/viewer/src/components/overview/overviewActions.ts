import { openCode } from "../../lib/codeEditor.ts";
import { openCommitDialog } from "../../lib/commitDialog.ts";
import { openAllChanges, openChangesOf } from "../../lib/compareDialog.ts";
import { showGitLog } from "../../lib/gitSpace.ts";
import { leaveOverview } from "../../lib/overviewSpace.ts";
import { useProjectsPanel, type PanelRow } from "../../lib/projectsPanel.ts";
import { useAgent } from "../../lib/agent.ts";
import type { RunningScript } from "../../lib/runningScripts.ts";
import { useScripts } from "../../lib/scripts.ts";
import { showPanel } from "../../lib/panel.ts";
import { screenKey, selectThread } from "../../lib/threads.ts";
import { revealView } from "../../lib/viewContainers.ts";
import { showCode, useExplorer } from "../../store.ts";
import { openRow } from "../projects/projectActions.ts";

/* What the Overview does in a project that may not be the open one: it opens first, then what was asked for shows there. */

type Row = Pick<PanelRow, "dir" | "state" | "thread">;

/** Opens the row's project; false when it couldn't. The one on screen is only shown again. */
export async function goTo(row: Row): Promise<boolean> {
  if (useExplorer.getState().snapshot?.rootDir === row.dir) leaveOverview();
  else await openRow(row);
  return useExplorer.getState().snapshot?.rootDir === row.dir;
}
/** The same for what shows over any view: the Overview stays when the project is the open one. */
const inProject = async (row: Row) => {
  if (useExplorer.getState().snapshot?.rootDir !== row.dir) await openRow(row);
  return useExplorer.getState().snapshot?.rootDir === row.dir;
};

export async function openChanges(row: Row, file?: string) {
  if (!(await inProject(row))) return;
  if (file) openChangesOf(file);
  else openAllChanges();
}
export async function openFileInCode(row: Row, file: string) {
  if (!(await goTo(row))) return;
  showCode();
  openCode({ file, line: 1 });
}
export async function commitHere(row: Row) {
  if (await inProject(row)) await openCommitDialog();
}
export async function showScripts(row: Row) {
  if (!(await inProject(row))) return;
  await useScripts.getState().load(row.dir);
  showPanel("scripts");
}
export async function restartRun(row: Row, run: RunningScript) {
  if (!(await inProject(row))) return;
  await useScripts.getState().load(row.dir);
  if (useScripts.getState().dir === row.dir) await useScripts.getState().restart(run.script);
}
export async function showInGit(row: Row) {
  if (await goTo(row)) showGitLog();
}
export function showInProjects(row: Row) {
  useProjectsPanel.setState({ filter: "", chip: "all" });
  leaveOverview();
  revealView("projects");
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const el = document.querySelector<HTMLElement>(`[data-projects-panel] [data-dir="${CSS.escape(row.dir)}"]`);
    el?.scrollIntoView({ block: "nearest" });
    el?.focus();
  }));
}
/** The chat in the assistant's panel, in its project. */
export async function openChatThere(row: Row, thread: string) {
  if (!(await goTo(row))) return;
  if (screenKey()?.thread !== thread) selectThread(thread);
  const a = useAgent.getState();
  if (!a.open) a.setOpen(true);
}
