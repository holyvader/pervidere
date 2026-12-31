import { toggleClaude } from "./agent.ts";
import { toggleGitSpace } from "./gitSpace.ts";
import { showPlace } from "./libraryPlace.ts";
import { toggleOverview } from "./overviewSpace.ts";
import { pickSideView } from "./sideViews.ts";
import { useTests } from "./tests.ts";
import { foldContainer, isViewShown, placeOfView, railOf, revealView, viewInfo, viewsInContainer, whereIs } from "./viewContainers.ts";
import type { Side, ViewId, ViewInfo } from "./viewLayout.ts";
import { type TreeView, useExplorer } from "../store.ts";

/*
 * Showing and hiding a panel or a full view, the same from its rail icon (components/containers/railIcons.tsx)
 * and from the desktop app's Panels menu (lib/appMenu.ts, contract IDE-221).
 */

/** What a click on a full view's icon does: in, and out again. */
export const toggleSpace = (id: ViewId, on: boolean) => (id === "git" ? toggleGitSpace() : id === "overview" ? toggleOverview() : id === "flows" && !on ? showPlace() : pickSideView(id as TreeView, true));

/** Shows a view where it lives (Search takes the keys, and a full view over the main area is left, as from the keyboard). */
export function openView(id: ViewId) {
  if (placeOfView(id) === "left" && id !== "details" && id !== "claude") return pickSideView(id as TreeView);
  revealView(id);
}

/** A click on a view's icon: shows it where it lives; the one on screen folds its panel. */
export function pickView(id: ViewId, side: Side, onScreen: boolean) {
  if (onScreen) return foldContainer(side);
  openView(id);
}

const space = () => useExplorer.getState().pluginSpace?.view;
/** On screen now: a full view covers the bottom panel. */
export const panelShown = (v: ViewInfo) => (v.kind === "space" ? space() === v.id : isViewShown(v.id) && !(space() && whereIs(v.id) === "bottom"));

/** The side panels' views and the full views there are now, in the rails' order; with no project open, only what the right side has. */
export function panelViews(): { views: ViewInfo[]; spaces: ViewInfo[] } {
  const project = !!useExplorer.getState().snapshot;
  const hasTests = !!useTests.getState().info?.packages.length;
  const all = [...(project ? railOf("left") : []), ...railOf("right").filter((v) => project || (!v.kind && v.id !== "projects")), ...(project ? viewsInContainer("bottom") : [])];
  return { views: all.filter((v) => !v.kind), spaces: all.filter((v) => v.kind === "space" && (v.id !== "tests" || hasTests)) };
}

/** Shows a panel or a full view, or hides the one on screen. */
export function togglePanelView(id: ViewId) {
  const v = viewInfo(id);
  if (!v) return;
  const on = panelShown(v);
  if (v.kind === "space") return void toggleSpace(id, on);
  if (id === "claude") return toggleClaude();
  if (on) return foldContainer(whereIs(id)!);
  openView(id);
}
