import { create } from "zustand";
import { detailsShown, useExplorer, type TreeView } from "../store.ts";
import { agentHooks, aiName, useAgent } from "./agent.ts";
import { useAssistants } from "./assistants.ts";
import { hidePanel, showPanel, usePanel } from "./panel.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { viewSources, BUILTIN_VIEWS, clampRatio, type ContainerId, containerOf, moveView, normalizeLayout, putInHalf, resetLocations, rightShown, splitPair, type ViewId, type ViewInfo, type ViewLayout, viewsIn } from "./viewLayout.ts";

/**
 * View containers (R1 / R5 / R6), the state: the layout (lib/viewLayout.ts, `pervidere.viewLayout`), the
 * view being dragged, and the actions every place calls (tabs, menus, the rail, the drop zones, the
 * keys). The left sidebar's shown view stays `treeView` (store), the bottom panel's its `view:<id>`
 * tab (lib/panel.ts), the right sidebar's `layout.right` or Claude (`useAgent.open`).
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

/** The right sidebar's views now (Details leaves it while a plugin workspace is shown, as before). */
export function rightViews(): ViewInfo[] {
  const space = !!useExplorer.getState().pluginSpace;
  return viewsInContainer("right").filter((v) => !(space && v.id === "details"));
}

/** What the right sidebar shows: one view, or two stacked (split). */
export function rightContent(): { split: [ViewId, ViewId] } | { view: ViewId } | undefined {
  const views = rightViews();
  const l = layout();
  const pair = l.split ? splitPair(l, views) : undefined;
  if (pair) return { split: pair };
  const open = useAgent.getState().open;
  const view = rightShown(l, views, open);
  // a plugin workspace has its own details: only Claude, when open, stays beside it
  if (!view || (view === "claude" && !open && useExplorer.getState().pluginSpace)) return undefined;
  return { view };
}

/** Whether `id` is on screen now (its container unfolded and showing it). */
export function isViewShown(id: ViewId): boolean {
  const c = whereIs(id);
  const ex = useExplorer.getState();
  if (c === "left") return ex.treeOpen && ex.treeView === id && !ex.pluginSpace;
  if (c === "bottom") return usePanel.getState().open && usePanel.getState().tab === panelTabOf(id);
  if (c === "right") {
    const r = rightContent();
    return detailsShown(ex) && !!r && ("split" in r ? r.split.includes(id) : r.view === id);
  }
  return false;
}

/** Shows `id` in its container, unfolding it. */
export function revealView(id: ViewId) {
  if (id === "claude" && !useAssistants.getState().on.length) return;
  if (id === "claude") agentHooks.classic();
  const c = whereIs(id);
  const ex = useExplorer.getState();
  if (c === "left") ex.setTreeView(id as TreeView);
  else if (c === "bottom") showPanel(panelTabOf(id));
  else if (c === "right") {
    if (!detailsShown(ex)) ex.setDetailsOpen(true);
    const pair = layout().split ? splitPair(layout(), rightViews()) : undefined;
    // split: already one of the two, or it takes the bottom half
    if (pair) return pair.includes(id) ? undefined : showInHalf(1, id);
    if (id === "claude") {
      if (!useAgent.getState().open) useAgent.getState().setOpen(true);
    } else {
      save({ ...layout(), right: id });
      if (useAgent.getState().open) useAgent.getState().setOpen(false);
    }
  }
}

/** Folds a container (its view's Minimize, ⌥⌘B / ⌘B / ⌘J for the right / left / bottom). */
export function foldContainer(c: ContainerId) {
  if (c === "left") useExplorer.getState().setTreeOpen(false);
  else if (c === "right") useExplorer.getState().setDetailsOpen(false);
  else hidePanel();
}

/**
 * Moves a view to another container and shows it there. The place it left shows another of its
 * views; an unmovable view stays (its menu item is disabled with the reason).
 */
export function moveViewTo(id: ViewId, to: ContainerId) {
  const v = viewInfo(id);
  if (!v || !v.movable) return;
  const from = containerOf(layout(), v);
  if (from === to) return revealView(id);
  save(moveView(layout(), v, to));
  leave(from, id);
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
  if (c === "left" && ex.treeView === id) ex.setTreeView((viewsInContainer("left")[0]?.id ?? "projects") as TreeView);
  if (c === "bottom" && usePanel.getState().tab === panelTabOf(id)) {
    hidePanel();
    usePanel.setState({ tab: "problems" });
  }
}
const leaveAll = (id: ViewId, home: ContainerId) => (["left", "right", "bottom"] as ContainerId[]).filter((c) => c !== home).forEach((c) => leave(c, id));

// ── The right sidebar's split ──────────────────────────────────────────────────────────────────────

export const canSplit = () => rightViews().length >= 2;
export const isSplit = () => !!layout().split && canSplit();

export function setSplit(on: boolean) {
  const l = layout();
  if (on) {
    const pair = splitPair(l, rightViews());
    if (!pair) return;
    save({ ...l, split: true, pair });
    if (!detailsShown(useExplorer.getState())) useExplorer.getState().setDetailsOpen(true);
  } else {
    // the view that was on top stays as the one shown
    const top = splitPair(l, rightViews())?.[0];
    save({ ...l, split: false, ...(top && top !== "claude" ? { right: top } : {}) });
    if (top) useAgent.getState().setOpen(top === "claude");
  }
}

export function swapSplit() {
  const pair = splitPair(layout(), rightViews());
  if (pair) save({ ...layout(), pair: [pair[1], pair[0]] });
}

/** A half of the split shows `view` (the other half's view swaps in). */
export function showInHalf(at: 0 | 1, view: ViewId) {
  const pair = splitPair(layout(), rightViews());
  if (pair) save({ ...layout(), pair: putInHalf(pair, at, view) });
}

/** The sash's position (written once the drag ends: `persist`). */
export function setSplitRatio(r: number, persist = true) {
  const next = { ...layout(), ratio: clampRatio(r) };
  if (persist) save(next);
  else useViewLayout.setState({ layout: next });
}

export const setRailHidden = (hidden: boolean) => save({ ...layout(), railHidden: hidden });

export const startDrag = (id: ViewId) => useViewLayout.setState({ dragging: id });
export const endDrag = () => useViewLayout.getState().dragging !== undefined && useViewLayout.setState({ dragging: undefined });

/** The drag's payload type (a view's tab, rail icon or activity item). */
export const VIEW_DRAG_TYPE = "application/x-pv-view";

// ── Wiring ──────────────────────────────────────────────────────────────────────────────────────────

/** Claude closed while split: the split ends, the other view stays. */
function endClaudeSplit() {
  if (whereIs("claude") !== "right" || !layout().split) return;
  const pair = splitPair(layout(), rightViews());
  if (pair?.includes("claude")) save({ ...layout(), split: false, right: pair.find((id) => id !== "claude") });
}
useAgent.subscribe((s, prev) => {
  if (prev.open && !s.open) endClaudeSplit();
});

// ⌃⌘I toggles by what's on screen, wherever Claude lives; opening it (⌃⌘I, a thread, Ask Claude) shows it there
agentHooks.shown = () => isViewShown("claude");
agentHooks.hide = () => {
  const where = whereIs("claude");
  if (where !== "right" && where) foldContainer(where);
  // a half of the split shows Claude without `open`: closing it changes nothing there, so the split ends here
  else if (!useAgent.getState().open) endClaudeSplit();
  useAgent.getState().setOpen(false);
  // the right sidebar's only view: there is no other to show in its place
  if (where === "right" && isViewShown("claude")) foldContainer("right");
};
agentHooks.unfold = () => {
  const where = whereIs("claude");
  if (where === "right" || !where) {
    if (!detailsShown(useExplorer.getState())) useExplorer.getState().setDetailsOpen(true);
  } else revealView("claude");
};
