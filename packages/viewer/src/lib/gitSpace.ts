import { create } from "zustand";
import { useExplorer } from "../store.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { restoreMainFocus } from "./sideViews.ts";

/*
 * The Git workspace (GT1, Bart 2026-12-21: "Git is its own view, not the bottom panel"): a
 * `SpaceView` like Tests, drawn over the main column (App.tsx) and kept mounted once shown. The
 * activity item and ⌘9 enter it; the item again, Esc in it, or any built-in view leave it (the
 * store's `leavePluginSpace`). Its tabs: Log (Branches · Log · Commit) and Merge requests (GT3).
 * No imports of lib/gitLog.ts here (it imports this module): the richer entry is lib/gitWorkspace.ts.
 */

export type GitTab = "log" | "requests";
const TAB_KEY = "pervidere.gitWorkspace.tab";

export const useGitTab = create<{ tab: GitTab }>(() => ({ tab: readSetting<GitTab>(TAB_KEY, "log") === "requests" ? "requests" : "log" }));
export function setGitTab(tab: GitTab) {
  if (useGitTab.getState().tab === tab) return;
  useGitTab.setState({ tab });
  writeSetting(TAB_KEY, tab === "log" ? undefined : tab);
}

/** The Git workspace is on screen. */
export const gitShown = (s: { pluginSpace: { view: string } | null } = useExplorer.getState()) => s.pluginSpace?.view === "git";

/** Enters the Git workspace (nothing if it's already shown). */
export function showGitSpace() {
  const s = useExplorer.getState();
  if (!s.snapshot) return;
  if (s.pluginSpace?.view !== "git") s.enterPluginSpace("git");
}

/** Leaves it, back to the view and side panel as they were; focus back in the main view. */
export function leaveGitSpace() {
  if (!gitShown()) return;
  useExplorer.getState().leavePluginSpace();
  if (typeof requestAnimationFrame !== "undefined") restoreMainFocus();
}

/** The activity item: in, and out again. */
export const toggleGitSpace = () => (gitShown() ? leaveGitSpace() : showGitSpace());

/** The Git workspace on its Log tab (Show in Git log, File history, Go to Commit…). */
export function showGitLog() {
  showGitSpace();
  setGitTab("log");
}
