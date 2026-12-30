import { create } from "zustand";
import { detailsShown, useExplorer, type TreeView } from "../store.ts";
import { agentHooks, aiName, useAgent } from "./agent.ts";
import { useAssistants } from "./assistants.ts";
import { hidePanel, showPanel, usePanel } from "./panel.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { viewSources, BUILTIN_VIEWS, clampRatio, type ContainerId, containerOf, containerOfPlace, isLow, isLowPlace, lowShownIn, lowViews, moveView, normalizeLayout, type Place, placeOf, resetLocations, rightShown, type Side, topViews, type ViewId, type ViewInfo, type ViewLayout, viewsIn } from "./viewLayout.ts";

/**
 * View containers (R1 / R5 / R6), the state: the layout (lib/viewLayout.ts, `pervidere.viewLayout`), the
 * view being dragged, and the actions every place calls (tabs, menus, the rail, the drop zones, the
 * keys). The left sidebar's top view stays `treeView` (store), the bottom panel's its `view:<id>`
 * tab (lib/panel.ts), the right sidebar's top view `layout.right` or Claude (`useAgent.open`); a side
 * panel's bottom place shows `layout.lowShown`.
 */

const KEY = "pervidere.viewLayout";

interface ViewContainersState {
  layout: ViewLayout;
  /** A view's tab being dragged (the drop zones show). */
  dragging?: ViewId;
}

export const useViewLayout = create<ViewContainersState>(() => ({ layout: normalizeLayout(readSetting<unknown>(KEY, undefined)) }));

const layout = () => useViewLayout.getState().layout;
function save(next: ViewLayout) {
  useViewLayout.setState({ layout: next });
  writeSetting(KEY, next);
}

/** The panel tab that shows a moved view in the bottom panel. */
export const panelTabOf = (id: ViewId) => `view:${id}` as const;
export const viewOfPanelTab = (tab: string): ViewId | undefined => (tab.startsWith("view:") ? tab.slice(5) : undefined);

/** The views' names or their list changed (an assistant turned on, off or picked): what draws them reads them again. */
export const touchViews = () => useViewLayout.setState((s) => ({ layout: { ...s.layout } }));

/** The app's own views: the assistant's has its name, and is there only while one is on. */
const ownViews = (): ViewInfo[] => (useAssistants.getState().on.length ? BUILTIN_VIEWS.map((v) => (v.id === "claude" ? { ...v, title: aiName() } : v)) : BUILTIN_VIEWS.filter((v) => v.id !== "claude"));

/** Every movable view: the app's, then the plugins' views (not their workspaces), each with its home. */
export function allViews(): ViewInfo[] {
  return [...ownViews(), ...viewSources.plugins(), ...viewSources.panels()];
}
export const viewInfo = (id: ViewId) => allViews().find((v) => v.id === id);
export const whereIs = (id: ViewId): ContainerId | undefined => {
  const v = viewInfo(id);
  return v && containerOf(layout(), v);
};
export const viewsInContainer = (c: ContainerId) => viewsIn(layout(), allViews(), c);

/** The place a view lives in now. */
export const placeOfView = (id: ViewId): Place | undefined => {
  const v = viewInfo(id);
  return v && placeOf(layout(), v);
};
export const isLowView = (id: ViewId) => !!placeOfView(id)?.endsWith("-low");

/** The right sidebar's views now (Details leaves it while a plugin workspace is shown, as before). */
export function rightViews(): ViewInfo[] {
  const space = !!useExplorer.getState().pluginSpace;
  return viewsInContainer("right").filter((v) => !(space && v.id === "details"));
}
/** A side panel's views in its top place, and in its bottom one. */
export const topViewsOf = (c: Side) => (c === "right" ? rightViews() : viewsInContainer("left")).filter((v) => !isLow(layout(), v));
export const lowViewsOf = (c: Side) => lowViews(layout(), c === "right" ? rightViews() : allViews(), c);
/** The view a side panel's bottom place shows (none: nothing lives there, and the panel is one view). */
export const lowShownOf = (c: Side) => lowShownIn(layout(), c === "right" ? rightViews() : allViews(), c);

/** The right sidebar's top view. */
function rightTop(): ViewId | undefined {
  const open = useAgent.getState().open;
  const view = rightShown(layout(), topViewsOf("right"), open);
  // a plugin workspace has its own details: only Claude, when open, stays beside it
  if (!view || (view === "claude" && !open && useExplorer.getState().pluginSpace)) return undefined;
  return view;
}

/**
 * What the right sidebar shows: two views stacked while something lives in its bottom place, else one.
 * With nothing on top, the bottom place's view has the whole height.
 */
export function rightContent(): { split: [ViewId, ViewId] } | { view: ViewId } | undefined {
  const top = rightTop();
  const low = lowShownOf("right");
  if (top && low) return { split: [top, low] };
  const view = top ?? low;
  return view ? { view } : undefined;
}

/** The left sidebar's side view on screen (the Git workspace keeps the one it came from, folded). */
const leftOpen = (ex = useExplorer.getState()) => ex.treeOpen && ex.treeView !== "git";

/** Whether `id` is on screen now (its container unfolded and showing it). */
export function isViewShown(id: ViewId): boolean {
  const c = whereIs(id);
  const ex = useExplorer.getState();
  if (c === "left") return isLowView(id) ? leftOpen(ex) && lowShownOf("left") === id : ex.treeOpen && ex.treeView === id && !ex.pluginSpace;
  if (c === "bottom") return usePanel.getState().open && usePanel.getState().tab === panelTabOf(id);
  if (c === "right") {
    const r = rightContent();
    return detailsShown(ex) && !!r && ("split" in r ? r.split.includes(id) : r.view === id);
  }
  return false;
}

/** Shows `id` in the place it lives in, unfolding its container: opening a view never moves it (contract IDE-96). */
export function revealView(id: ViewId) {
  if (id === "claude" && !useAssistants.getState().on.length) return;
  if (id === "claude") agentHooks.classic();
  const c = whereIs(id);
  const ex = useExplorer.getState();
  if (c === "bottom") return showPanel(panelTabOf(id));
  if (c !== "left" && c !== "right") return;
  if (isLowView(id)) {
    save({ ...layout(), lowShown: { ...layout().lowShown, [c]: id } });
    if (c === "left" && !ex.treeOpen) ex.setTreeOpen(true);
    if (c === "right" && !detailsShown(ex)) ex.setDetailsOpen(true);
    return;
  }
  if (c === "left") return ex.setTreeView(id as TreeView);
  if (!detailsShown(ex)) ex.setDetailsOpen(true);
  if (id === "claude") {
    if (!useAgent.getState().open) useAgent.getState().setOpen(true);
  } else {
    save({ ...layout(), right: id });
    if (useAgent.getState().open && !isLowView("claude")) useAgent.getState().setOpen(false);
  }
}

/** Folds a container (its view's Minimize, ⌥⌘B / ⌘B / ⌘J for the right / left / bottom). */
export function foldContainer(c: ContainerId) {
  if (c === "left") useExplorer.getState().setTreeOpen(false);
  else if (c === "right") useExplorer.getState().setDetailsOpen(false);
  else hidePanel();
}

/**
 * Moves a view to another place and shows it there. The place it left shows another of its views (a
 * bottom place nothing lives in any more closes, and the panel is one view again); an unmovable view
 * stays (its menu item is disabled with the reason). A container alone means its top place.
 */
export function moveViewTo(id: ViewId, to: Place) {
  const v = viewInfo(id);
  if (!v || !v.movable) return;
  const from = placeOf(layout(), v);
  if (from === to) return revealView(id);
  save(moveView(layout(), v, to));
  if (!isLowPlace(from)) leave(containerOfPlace(from), id);
  // shown in its new place: that's where the user looks next
  revealView(id);
}

/** Every view back where it started. */
export function resetAllLocations() {
  const moved = Object.keys(layout().at);
  save(resetLocations(layout()));
  for (const id of moved) {
    const v = viewInfo(id);
    if (v) leaveAll(id, v.home);
  }
  // the Explorer back home: the left sidebar shows it again
  if (moved.includes("project") && useExplorer.getState().treeOpen) useExplorer.getState().setTreeView("project");
}

export const resetViewLocation = (id: ViewId) => {
  const v = viewInfo(id);
  if (v) moveViewTo(id, v.home);
};

/** After `id` left container `c`: that place shows something else. */
function leave(c: ContainerId, id: ViewId) {
  const ex = useExplorer.getState();
  if (c === "left" && ex.treeView === id) ex.setTreeView((topViewsOf("left")[0]?.id ?? "projects") as TreeView);
  if (c === "bottom" && usePanel.getState().tab === panelTabOf(id)) {
    hidePanel();
    usePanel.setState({ tab: "problems" });
  }
}
const leaveAll = (id: ViewId, home: ContainerId) => (["left", "right", "bottom"] as ContainerId[]).filter((c) => c !== home).forEach((c) => leave(c, id));

// ── A side panel's two places ────────────────────────────────────────────────────────────────

/** Whether a side panel shows two views now (something lives in its bottom place, and something is on top). */
export const isSplit = (c: Side = "right") => {
  if (c === "left") return !!lowShownOf("left");
  const r = rightContent();
  return !!r && "split" in r;
};

/** The sash's position (written once the drag ends: `persist`). */
export function setSplitRatio(r: number, persist = true, c: Side = "right") {
  const next = { ...layout(), [c === "left" ? "leftRatio" : "ratio"]: clampRatio(r) };
  if (persist) save(next);
  else useViewLayout.setState({ layout: next });
}
export const splitRatio = (c: Side) => (c === "left" ? layout().leftRatio : layout().ratio);

// a view that lives in the left sidebar's bottom place never becomes its top view: whatever picks it as the side view shows it below
useExplorer.subscribe((s, prev) => {
  if (s.treeView === prev.treeView || !isLowView(s.treeView) || whereIs(s.treeView) !== "left") return;
  const id = s.treeView;
  const back = isLowView(prev.treeView) ? ((topViewsOf("left")[0]?.id ?? "projects") as TreeView) : prev.treeView;
  useExplorer.setState({ treeView: back });
  save({ ...layout(), lowShown: { ...layout().lowShown, left: id } });
});

export const setRailHidden = (hidden: boolean) => save({ ...layout(), railHidden: hidden });

export const startDrag = (id: ViewId) => useViewLayout.setState({ dragging: id });
export const endDrag = () => useViewLayout.getState().dragging !== undefined && useViewLayout.setState({ dragging: undefined });

/** The drag's payload type (a view's tab, rail icon or activity item). */
export const VIEW_DRAG_TYPE = "application/x-pv-view";

// ── Wiring ──────────────────────────────────────────────────────────────────────────────────────────

// ⌃⌘I toggles by what's on screen, wherever Claude lives; opening it (⌃⌘I, a thread, Ask Claude) shows it there
agentHooks.shown = () => isViewShown("claude");
agentHooks.hide = () => {
  const where = whereIs("claude");
  if (where === "left" || where === "right") {
    if (isLowView("claude")) {
      // a bottom place always shows one of its views: another one of them, else the panel folds
      const other = lowViewsOf(where).find((v) => v.id !== "claude");
      if (other && isViewShown("claude")) save({ ...layout(), lowShown: { ...layout().lowShown, [where]: other.id } });
      else if (isViewShown("claude")) foldContainer(where);
    } else if (where === "left") foldContainer(where);
  } else if (where) foldContainer(where);
  useAgent.getState().setOpen(false);
  // the right sidebar's only view on top: there is no other to show in its place
  if (where === "right" && isViewShown("claude")) foldContainer("right");
};
agentHooks.unfold = () => {
  const where = whereIs("claude");
  if ((where === "right" && !isLowView("claude")) || !where) {
    if (!detailsShown(useExplorer.getState())) useExplorer.getState().setDetailsOpen(true);
  } else revealView("claude");
};
