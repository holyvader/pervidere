import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconClose, IconDetailsClose } from "@pervidere/design-system/icons";
import { keyHint } from "../../lib/keymap.ts";
import { CONTAINER_LABEL, CONTAINERS, type ContainerId, DEFAULT_RATIO, type ViewId, type ViewInfo } from "../../lib/viewLayout.ts";
import { agentHooks } from "../../lib/agent.ts";
import { canSplit, foldContainer, isSplit, moveViewTo, resetAllLocations, revealView, setRailHidden, setSplit, setSplitRatio, showInHalf, swapSplit, useViewLayout, viewInfo, viewsInContainer, whereIs } from "../../lib/viewContainers.ts";

/*
 * The view containers' right-click menus (R1 / R5 / R6): a view's tab (any container), the folded
 * right sidebar's rail icons, the split's sash. Pure but for the actions (`a`), for the unit tests
 * (test/viewContainers.test.ts). Group order: navigate · own · Move to ▸ · fold / close last.
 */

export interface ViewMenuActions {
  show: (id: ViewId) => void;
  move: (id: ViewId, to: ContainerId) => void;
  resetAll: () => void;
  split: (on: boolean) => void;
  swap: () => void;
  half: (at: 0 | 1, id: ViewId) => void;
  fold: (c: ContainerId) => void;
  closeClaude: () => void;
  hideRail: (hidden: boolean) => void;
  resetRatio: () => void;
}

export const VIEW_ACTIONS: ViewMenuActions = {
  show: revealView,
  move: moveViewTo,
  resetAll: resetAllLocations,
  split: setSplit,
  swap: swapSplit,
  half: showInHalf,
  fold: foldContainer,
  closeClaude: () => agentHooks.hide(),
  hideRail: setRailHidden,
  resetRatio: () => setSplitRatio(DEFAULT_RATIO),
};

const FOLD_LABEL: Record<ContainerId, string> = { left: "Hide the side panel", right: "Minimize the sidebar", bottom: "Close the panel" };
const FOLD_HINT: Record<ContainerId, () => string> = { left: () => keyHint("sidebarToggle"), right: () => keyHint("detailsToggle"), bottom: () => keyHint("panel") };
const sep: MenuEntry = { type: "separator" };

/**
 * Move to ▸ Left sidebar · Right sidebar · Bottom panel, then Reset location. A view that can't move:
 * one disabled item saying why.
 */
export function moveToEntries(view: ViewInfo, at: ContainerId, a: Pick<ViewMenuActions, "move"> = VIEW_ACTIONS): MenuEntry {
  if (!view.movable) return { type: "item", value: "move", label: "Move to", disabled: true, note: view.note ?? "This view stays where it is", onSelect: () => {} };
  return {
    type: "submenu",
    value: "move",
    label: "Move to",
    entries: [
      ...CONTAINERS.map((c): MenuEntry => ({ type: "item", value: `move-${c}`, label: c === at ? `${CONTAINER_LABEL[c]} ✓` : CONTAINER_LABEL[c], disabled: c === at, onSelect: () => a.move(view.id, c) })),
      sep,
      { type: "item", value: "move-reset", label: "Reset location", note: view.home === at ? undefined : `Back to the ${CONTAINER_LABEL[view.home].toLowerCase()}`, disabled: view.home === at, onSelect: () => a.move(view.id, view.home) },
    ],
  };
}

export interface TabMenuState {
  container: ContainerId;
  /** The views in that container, in tab order. */
  views: ViewInfo[];
  /** The view right-clicked. */
  view: ViewInfo;
  /** What the container shows now (both halves when split). */
  shown: ViewId[];
  split: boolean;
  canSplit: boolean;
  /** Some view is away from home (Reset all view locations). */
  moved: boolean;
  /** In the split sidebar: the half right-clicked. */
  half?: 0 | 1;
}

/** A view's tab (or a split half's title): the container's views · split · Move to ▸ · fold / close. */
export function viewTabMenu(s: TabMenuState, a: ViewMenuActions = VIEW_ACTIONS): MenuEntry[] {
  const nav: MenuEntry[] = s.views.map((v) => ({
    type: "item",
    value: `show-${v.id}`,
    label: s.shown.includes(v.id) ? `${v.title} ✓` : v.title,
    ...(v.id === "claude" ? { icon: <IconAgent size={14} />, hint: keyHint("claude") } : {}),
    // in a split half: that half shows it (the other half's view swaps in)
    onSelect: () => (s.half !== undefined ? a.half(s.half, v.id) : a.show(v.id)),
  }));
  const own: MenuEntry[] = [];
  if (s.container === "right" && s.split) {
    own.push({ type: "item", value: "unsplit", label: "Unsplit", onSelect: () => a.split(false) });
    own.push({ type: "item", value: "swap", label: "Swap top and bottom", onSelect: a.swap });
  } else if (s.container === "right") own.push({ type: "item", value: "split", label: "Split (two views stacked)", disabled: !s.canSplit, note: s.canSplit ? undefined : "Needs two views in the sidebar", onSelect: () => a.split(true) });
  const move: MenuEntry[] = [moveToEntries(s.view, s.container, a), { type: "item", value: "reset-all", label: "Reset all view locations", disabled: !s.moved, onSelect: a.resetAll }];
  const last: MenuEntry[] = [{ type: "item", value: "fold", label: FOLD_LABEL[s.container], icon: <IconDetailsClose size={14} />, hint: FOLD_HINT[s.container](), onSelect: () => a.fold(s.container) }];
  if (s.view.id === "claude" && s.shown.includes("claude")) last.push({ type: "item", value: "close", label: `Close ${s.view.title}`, icon: <IconClose size={14} />, hint: "Esc", onSelect: a.closeClaude });
  return [...nav, sep, ...(own.length ? [...own, sep] : []), ...move, sep, ...last];
}

/** A folded right sidebar's rail icon: show each view · Move to ▸ · hide the rail. */
export function railMenu(view: ViewInfo, views: ViewInfo[], a: ViewMenuActions = VIEW_ACTIONS): MenuEntry[] {
  return [
    ...views.map((v): MenuEntry => ({ type: "item", value: `show-${v.id}`, label: `Show ${v.title}`, ...(v.id === "claude" ? { hint: keyHint("claude") } : {}), onSelect: () => a.show(v.id) })),
    sep,
    moveToEntries(view, "right", a),
    sep,
    { type: "item", value: "hide-rail", label: "Hide the icon rail", note: `${keyHint("detailsToggle")} shows the sidebar again`, onSelect: () => a.hideRail(true) },
  ];
}

/** The split's sash: swap · unsplit · back to the default heights. */
export function sashMenu(a: ViewMenuActions = VIEW_ACTIONS): MenuEntry[] {
  return [
    { type: "item", value: "swap", label: "Swap top and bottom", onSelect: a.swap },
    { type: "item", value: "reset", label: "Reset the heights", hint: "double-click", onSelect: a.resetRatio },
    sep,
    { type: "item", value: "unsplit", label: "Unsplit", onSelect: () => a.split(false) },
  ];
}

/** The state of a tab's menu, read now (the live call sites). */
export function tabMenuState(container: ContainerId, viewId: ViewId, shown: ViewId[], half?: 0 | 1): TabMenuState | undefined {
  const view = viewInfo(viewId);
  if (!view) return undefined;
  return { container, views: viewsInContainer(container), view, shown, split: container === "right" && isSplit(), canSplit: canSplit(), moved: Object.keys(useViewLayout.getState().layout.at).length > 0, half };
}

/** "Show the icon rail" when it was hidden (the tab menu's extra). */
export const railShownEntry = (a: ViewMenuActions = VIEW_ACTIONS): MenuEntry => ({ type: "item", value: "show-rail", label: "Show the icon rail when folded", onSelect: () => a.hideRail(false) });

export { whereIs };
