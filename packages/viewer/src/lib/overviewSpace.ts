import { useExplorer } from "../store.ts";
import { restoreMainFocus } from "./sideViews.ts";

/*
 * The Overview (Bart 2026-12-31): a full view like Git (lib/gitSpace.ts), drawn over the main column,
 * with no list of its own beside it. Its rail icon enters and leaves it, Esc in it leaves it.
 */

/** The Overview is on screen. */
export const overviewShown = (s: { pluginSpace: { view: string } | null } = useExplorer.getState()) => s.pluginSpace?.view === "overview";

export function showOverview() {
  const s = useExplorer.getState();
  if (s.snapshot && !overviewShown(s)) s.enterPluginSpace("overview");
}

/** Leaves it, back to the view and side panel as they were; focus back in the main view. */
export function leaveOverview() {
  if (!overviewShown()) return;
  useExplorer.getState().leavePluginSpace();
  if (typeof requestAnimationFrame !== "undefined") restoreMainFocus();
}

export const toggleOverview = () => (overviewShown() ? leaveOverview() : showOverview());
