/**
 * View containers (R1 / R5, Bart 2026-12-21), the pure part: where each view lives, and which of a side
 * panel's two places (top, bottom) it is in. No store, no React: lib/viewContainers.ts holds the state and the actions,
 * components/containers/ draws it. Tested in test/viewLayout.test.ts.
 *
 * Three containers: the left sidebar (the activity bar's side views), the right sidebar (Details,
 * Claude) and the bottom panel. A view's id is the side view's own (`project`, `search`, `diff`,
 * `plugin:<plugin>/<view>`, a custom panel's `panel:<scope>/<name>`) or `details` / `claude`, so the left sidebar keeps `treeView` as its
 * active view. Each view has a home container; the user's moves are kept as exceptions to it.
 */

export type ContainerId = "left" | "right" | "bottom";
export const CONTAINERS: readonly ContainerId[] = ["left", "right", "bottom"];
export const CONTAINER_LABEL: Record<ContainerId, string> = { left: "Left sidebar", right: "Right sidebar", bottom: "Bottom panel" };

export type ViewId = string;

export interface ViewInfo {
  id: ViewId;
  title: string;
  /** Where it lives until moved (a plugin's manifest says so with `container`). */
  home: ContainerId;
  /** False: stays where it is; `note` says why (the Move to ▸ items are disabled with it). */
  movable: boolean;
  note?: string;
}

/** The app's own movable views (plugin views are added from their manifests). */
export const BUILTIN_VIEWS: readonly ViewInfo[] = [
  { id: "project", title: "Explorer", home: "left", movable: true },
  { id: "search", title: "Search", home: "left", movable: true },
  { id: "diff", title: "Changes", home: "left", movable: true },
  { id: "details", title: "Details", home: "right", movable: true },
  { id: "claude", title: "Claude", home: "right", movable: true },
];

/**
 * Where the plugins' views and the custom panels come from (lib/pluginBridge.ts and lib/panels.ts fill it): a hook rather than an
 * import, so the low-level modules that ask where a view is never pull the plugin runtime in.
 */
export const viewSources: { plugins: () => ViewInfo[]; panels: () => ViewInfo[] } = { plugins: () => [], panels: () => [] };

/** Views that stay where they are (shown in menus with the reason). */
export const FIXED_NOTE: Record<string, string> = {
  projects: "Projects stays in the left sidebar: it's the side bar with no project open",
  tests: "Tests is a workspace: it replaces the main area",
  panel: "The bottom panel's own tabs stay in the panel",
  workspace: "A workspace view replaces the main area",
};

export type Side = "left" | "right";
/** The five places a view can live in: the top and the bottom of each side panel, and the bottom panel. */
export type Place = "left" | "left-low" | "right" | "right-low" | "bottom";
export const PLACES: readonly Place[] = ["left", "left-low", "right", "right-low", "bottom"];
export const PLACE_LABEL: Record<Place, string> = { left: "Left top", "left-low": "Left bottom", right: "Right top", "right-low": "Right bottom", bottom: "Bottom panel" };
export const placeAt = (c: ContainerId, low: boolean): Place => (c === "bottom" ? "bottom" : low ? `${c}-low` : c);
export const containerOfPlace = (p: Place): ContainerId => (p === "bottom" ? "bottom" : p.startsWith("left") ? "left" : "right");
export const isLowPlace = (p: Place) => p.endsWith("-low");

export interface ViewLayout {
  /** Views moved away from their home: view → container. */
  at: Record<ViewId, ContainerId>;
  /** Views that live in the bottom place of their side panel (contract IDE-110): the panel shows two views while one is there. */
  low: ViewId[];
  /** The view each bottom place showed last (one at a time, as on top). */
  lowShown: Partial<Record<Side, ViewId>>;
  /** The top view's share of the right sidebar's height, 0.15–0.85. */
  ratio: number;
  /** The same for the left sidebar. */
  leftRatio: number;
  /** The right sidebar's top view (Claude is `useAgent.open`). */
  right?: ViewId;
  /** The folded right sidebar's icon rail is hidden (the sidebar folds away entirely). */
  railHidden: boolean;
}

export const DEFAULT_RATIO = 0.55;
export const EMPTY_LAYOUT: ViewLayout = { at: {}, low: [], lowShown: {}, ratio: DEFAULT_RATIO, leftRatio: DEFAULT_RATIO, railHidden: false };

const isContainer = (v: unknown): v is ContainerId => v === "left" || v === "right" || v === "bottom";
export const clampRatio = (r: number) => (Number.isFinite(r) ? Math.min(0.85, Math.max(0.15, r)) : DEFAULT_RATIO);
const isId = (x: unknown): x is string => typeof x === "string" && x.length > 0 && x.length < 200;

/**
 * A stored layout made safe (an older or hand-edited value never breaks the window). A layout from before
 * the places (`split` with its `pair`): the pair's lower view lives in the right sidebar's bottom place.
 */
export function normalizeLayout(raw: unknown): ViewLayout {
  if (!raw || typeof raw !== "object") return EMPTY_LAYOUT;
  const o = raw as Record<string, unknown>;
  const at: Record<string, ContainerId> = {};
  if (o.at && typeof o.at === "object") for (const [k, v] of Object.entries(o.at as Record<string, unknown>)) if (isId(k) && isContainer(v)) at[k] = v;
  const low = Array.isArray(o.low) ? [...new Set(o.low.filter(isId))].slice(0, 100) : [];
  const shown = o.lowShown && typeof o.lowShown === "object" ? (o.lowShown as Record<string, unknown>) : {};
  const lowShown: Partial<Record<Side, ViewId>> = { ...(isId(shown.left) ? { left: shown.left } : {}), ...(isId(shown.right) ? { right: shown.right } : {}) };
  const pair = Array.isArray(o.pair) && o.pair.length === 2 && o.pair.every(isId) && o.pair[0] !== o.pair[1] ? (o.pair as [string, string]) : undefined;
  let right = isId(o.right) ? o.right : undefined;
  if (o.low === undefined && o.split === true) {
    const [top, bottom] = pair ?? ["claude", "details"];
    low.push(bottom);
    lowShown.right = bottom;
    if (top !== "claude") right = top;
  }
  return {
    at,
    low,
    lowShown,
    ratio: clampRatio(typeof o.ratio === "number" ? o.ratio : DEFAULT_RATIO),
    leftRatio: clampRatio(typeof o.leftRatio === "number" ? o.leftRatio : DEFAULT_RATIO),
    ...(right ? { right } : {}),
    railHidden: o.railHidden === true,
  };
}

/** Where a view is now. */
export function containerOf(layout: ViewLayout, view: Pick<ViewInfo, "id" | "home" | "movable">): ContainerId {
  return (view.movable && layout.at[view.id]) || view.home;
}

/** The views in a container, in the registry's order (home views first, then those moved in). */
export function viewsIn(layout: ViewLayout, views: readonly ViewInfo[], c: ContainerId): ViewInfo[] {
  const here = views.filter((v) => containerOf(layout, v) === c);
  return [...here.filter((v) => v.home === c), ...here.filter((v) => v.home !== c)];
}

/** Whether a view lives in its side panel's bottom place. */
export const isLow = (layout: ViewLayout, view: Pick<ViewInfo, "id" | "home" | "movable">): boolean => view.movable && layout.low.includes(view.id) && containerOf(layout, view) !== "bottom";
export const placeOf = (layout: ViewLayout, view: Pick<ViewInfo, "id" | "home" | "movable">): Place => placeAt(containerOf(layout, view), isLow(layout, view));

/** A side panel's views in its top place, and in its bottom place. */
export const topViews = (layout: ViewLayout, views: readonly ViewInfo[], c: Side): ViewInfo[] => viewsIn(layout, views, c).filter((v) => !isLow(layout, v));
export const lowViews = (layout: ViewLayout, views: readonly ViewInfo[], c: Side): ViewInfo[] => viewsIn(layout, views, c).filter((v) => isLow(layout, v));

/** The one view a bottom place shows: the last shown there while it still lives there, else the first. Nothing lives there: none. */
export function lowShownIn(layout: ViewLayout, views: readonly ViewInfo[], c: Side): ViewId | undefined {
  const ids = lowViews(layout, views, c).map((v) => v.id);
  const last = layout.lowShown[c];
  return last && ids.includes(last) ? last : ids[0];
}

/** The layout with `view` moved to the place `to` (its home's top: the exceptions are dropped). An unmovable view stays. */
export function moveView(layout: ViewLayout, view: ViewInfo, to: Place): ViewLayout {
  if (!view.movable) return layout;
  const c = containerOfPlace(to);
  const { [view.id]: _, ...rest } = layout.at;
  const at = c === view.home ? rest : { ...rest, [view.id]: c };
  const others = layout.low.filter((id) => id !== view.id);
  const low = isLowPlace(to) ? [...others, view.id] : others;
  const lowShown = { ...layout.lowShown };
  for (const side of ["left", "right"] as const) if (lowShown[side] === view.id) delete lowShown[side];
  if (isLowPlace(to)) lowShown[c as Side] = view.id;
  // a view leaving the right sidebar's top place leaves its tab
  return { ...layout, at, low, lowShown, ...(to !== "right" && layout.right === view.id ? { right: undefined } : {}) };
}

/** Every view back home and on top, the heights and the rail kept. */
export const resetLocations = (layout: ViewLayout): ViewLayout => ({ ...layout, at: {}, low: [], lowShown: {} });

/**
 * The view the right sidebar's top place shows (of the views that live there): Claude while it's open
 * there, else the one last picked, else the first there.
 */
export function rightShown(layout: ViewLayout, rightViews: readonly ViewInfo[], claudeOpen: boolean): ViewId | undefined {
  const ids = rightViews.map((v) => v.id);
  if (claudeOpen && ids.includes("claude")) return "claude";
  if (layout.right && ids.includes(layout.right) && layout.right !== "claude") return layout.right;
  return ids.find((id) => id !== "claude") ?? ids[0];
}

/**
 * Whether the bar over a view is its container's too, so it has the container's collapse button: in the
 * bottom panel the tabs' own bar has it, in a side panel that shows two views the top one's (contract IDE-63).
 */
export const barFolds = (container: ContainerId, half?: 0 | 1) => container !== "bottom" && half !== 1;

/** The ratio for a drag of the sash to `y` inside a box from `top` of `height` px. */
export const ratioAt = (y: number, top: number, height: number) => clampRatio(height > 0 ? (y - top) / height : DEFAULT_RATIO);

/** How a rail marks a view (contract IDE-112): the one view shown is `full`; of two, the top one `top` and the bottom one `bottom`. */
export type RailMark = "full" | "top" | "bottom";
export const markOf = (id: ViewId, top: ViewId | undefined, low: ViewId | undefined): RailMark | undefined => (low && top ? (id === top ? "top" : id === low ? "bottom" : undefined) : id === (top ?? low) ? "full" : undefined);

/**
 * A rail's two groups (contract IDE-114): the views that live in the top place, then the views that live
 * in the bottom place, each in the rail's own order. Where an icon sits says where its view opens.
 */
export function railGroups<T extends { id: ViewId }>(views: T[], low: ViewId[]): { top: T[]; low: T[] } {
  return { top: views.filter((v) => !low.includes(v.id)), low: views.filter((v) => low.includes(v.id)) };
}
