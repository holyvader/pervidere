import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconDetailsClose } from "@pervidere/design-system/icons";
import { keyHint } from "../../lib/keymap.ts";
import { type ContainerId, DEFAULT_RATIO, type Place, PLACE_LABEL, PLACES, type Side, type ViewId, type ViewInfo } from "../../lib/viewLayout.ts";
import { foldContainer, lowShownOf, moveViewTo, placeOfView, resetAllLocations, revealView, setRailHidden, setSplitRatio, useViewLayout, viewInfo, viewsInContainer, whereIs } from "../../lib/viewContainers.ts";

/*
 * The view containers' right-click menus (R1 / R5 / R6): a view's tab (any container), the folded
 * right sidebar's rail icons, the sash between a side panel's two views. Pure but for the actions (`a`),
 * for the unit tests (test/viewContainers.test.ts). Group order: navigate · Move to ▸ · fold / close last.
 */

export interface ViewMenuActions {
  show: (id: ViewId) => void;
  move: (id: ViewId, to: Place) => void;
  resetAll: () => void;
  fold: (c: ContainerId) => void;
  hideRail: (hidden: boolean) => void;
  resetRatio: (side: Side) => void;
}

export const VIEW_ACTIONS: ViewMenuActions = {
  show: revealView,
  move: moveViewTo,
  resetAll: resetAllLocations,
  fold: foldContainer,
  hideRail: setRailHidden,
  resetRatio: (side) => setSplitRatio(DEFAULT_RATIO, true, side),
};

export const FOLD_LABEL: Record<ContainerId, string> = { left: "Hide the side panel", right: "Minimize the sidebar", bottom: "Minimize the panel" };
export const FOLD_HINT: Record<ContainerId, () => string> = { left: () => keyHint("sidebarToggle"), right: () => keyHint("detailsToggle"), bottom: () => keyHint("panel") };
const sep: MenuEntry = { type: "separator" };
/** Collapsing is the container's, whatever view is in it (contract IDE-63). */
export const foldEntry = (c: ContainerId, fold: (c: ContainerId) => void = foldContainer): MenuEntry => ({ type: "item", value: "fold", label: FOLD_LABEL[c], icon: <IconDetailsClose size={14} />, hint: FOLD_HINT[c](), onSelect: () => fold(c) });

/**
 * Move to ▸ Left top · Left bottom · Right top · Right bottom · Bottom panel, then Reset location (contract
 * IDE-110: a side panel shows two views while one lives in its bottom place). A view that can't move: one
 * disabled item saying why.
 */
export function moveToEntries(view: ViewInfo, at: Place, a: Pick<ViewMenuActions, "move"> = VIEW_ACTIONS): MenuEntry {
  if (!view.movable) return { type: "item", value: "move", label: "Move to", disabled: true, note: view.note ?? "This view stays where it is", onSelect: () => {} };
  return {
    type: "submenu",
    value: "move",
    label: "Move to",
    entries: [
      ...PLACES.map((p): MenuEntry => ({ type: "item", value: `move-${p}`, label: p === at ? `${PLACE_LABEL[p]} ✓` : PLACE_LABEL[p], disabled: p === at, onSelect: () => a.move(view.id, p) })),
      sep,
      { type: "item", value: "move-reset", label: "Reset location", note: view.home === at ? undefined : `Back to ${PLACE_LABEL[view.home].toLowerCase()}`, disabled: view.home === at, onSelect: () => a.move(view.id, view.home) },
    ],
  };
}

export interface TabMenuState {
  container: ContainerId;
  /** The views in that container, top place first, in tab order. */
  views: ViewInfo[];
  /** The view right-clicked, and the place it lives in. */
  view: ViewInfo;
  place: Place;
  /** What the container shows now (both views when it shows two). */
  shown: ViewId[];
  /** Some view is away from home (Reset all view locations). */
  moved: boolean;
  /** The right sidebar's icon rail was hidden: its views' menu brings it back. */
  railHidden?: boolean;
}

/** A view's tab or title: the container's views · Move to ▸ · fold. */
export function viewTabMenu(s: TabMenuState, a: ViewMenuActions = VIEW_ACTIONS): MenuEntry[] {
  const nav: MenuEntry[] = s.views.map((v) => ({
    type: "item",
    value: `show-${v.id}`,
    label: s.shown.includes(v.id) ? `${v.title} ✓` : v.title,
    ...(v.id === "claude" ? { icon: <IconAgent size={14} />, hint: keyHint("claude") } : {}),
    onSelect: () => a.show(v.id),
  }));
  const move: MenuEntry[] = [moveToEntries(s.view, s.place, a), { type: "item", value: "reset-all", label: "Reset all view locations", disabled: !s.moved, onSelect: a.resetAll }];
  return [...nav, sep, ...move, sep, ...(s.container === "right" && s.railHidden ? [railShownEntry(a)] : []), foldEntry(s.container, a.fold)];
}

/** A rail icon of the right sidebar: show each view · Move to ▸ · hide the rail. */
export function railMenu(view: ViewInfo, views: ViewInfo[], a: ViewMenuActions = VIEW_ACTIONS): MenuEntry[] {
  return [
    ...views.map((v): MenuEntry => ({ type: "item", value: `show-${v.id}`, label: `Show ${v.title}`, ...(v.id === "claude" ? { hint: keyHint("claude") } : {}), onSelect: () => a.show(v.id) })),
    sep,
    moveToEntries(view, placeOfView(view.id) ?? "right", a),
    sep,
    { type: "item", value: "hide-rail", label: "Hide the icon rail", note: "A view's title menu shows it again", onSelect: () => a.hideRail(true) },
  ];
}

/** The sash between a side panel's two views: back to the default heights · the bottom view back on top (the panel is one view again). */
export function sashMenu(side: Side, a: ViewMenuActions = VIEW_ACTIONS): MenuEntry[] {
  const low = lowShownOf(side);
  const v = low ? viewInfo(low) : undefined;
  return [
    { type: "item", value: "reset", label: "Reset the heights", hint: "double-click", onSelect: () => a.resetRatio(side) },
    ...(v ? [sep, { type: "item" as const, value: "move-up", label: `Move ${v.title} to ${PLACE_LABEL[side].toLowerCase()}`, onSelect: () => a.move(v.id, side) }] : []),
  ];
}

/** The state of a tab's menu, read now (the live call sites). */
export function tabMenuState(container: ContainerId, viewId: ViewId, shown: ViewId[]): TabMenuState | undefined {
  const view = viewInfo(viewId);
  if (!view) return undefined;
  const l = useViewLayout.getState().layout;
  const views = viewsInContainer(container);
  return { container, views: [...views.filter((v) => !l.low.includes(v.id)), ...views.filter((v) => l.low.includes(v.id))], view, place: placeOfView(viewId) ?? container, shown, railHidden: l.railHidden, moved: Object.keys(l.at).length > 0 || l.low.length > 0 };
}

/** "Show the icon rail" when it was hidden (the view title menu's extra). */
export function railShownEntry(a: ViewMenuActions = VIEW_ACTIONS): MenuEntry {
  return { type: "item", value: "show-rail", label: "Show the icon rail", onSelect: () => a.hideRail(false) };
}

export { whereIs };
