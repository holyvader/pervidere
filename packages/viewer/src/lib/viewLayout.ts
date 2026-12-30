/**
 * View containers (R1 / R5, Bart 2026-12-21), the pure part: where each view lives and how the right
 * sidebar is split. No store, no React: lib/viewContainers.ts holds the state and the actions,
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

export interface ViewLayout {
  /** Views moved away from their home: view → container. */
  at: Record<ViewId, ContainerId>;
  /** The right sidebar shows two views stacked. */
  split: boolean;
  /** The split's views (top, bottom) as last chosen; filled from the sidebar's views when missing. */
  pair?: [ViewId, ViewId];
  /** The top view's share of the height, 0.15–0.85. */
  ratio: number;
  /** The right sidebar's view shown when not split (Claude is `useAgent.open`). */
  right?: ViewId;
  /** The folded right sidebar's icon rail is hidden (the sidebar folds away entirely). */
  railHidden: boolean;
}

export const DEFAULT_RATIO = 0.55;
export const EMPTY_LAYOUT: ViewLayout = { at: {}, split: false, ratio: DEFAULT_RATIO, railHidden: false };

const isContainer = (v: unknown): v is ContainerId => v === "left" || v === "right" || v === "bottom";
export const clampRatio = (r: number) => (Number.isFinite(r) ? Math.min(0.85, Math.max(0.15, r)) : DEFAULT_RATIO);

/** A stored layout made safe (an older or hand-edited value never breaks the window). */
export function normalizeLayout(raw: unknown): ViewLayout {
  if (!raw || typeof raw !== "object") return EMPTY_LAYOUT;
  const o = raw as Record<string, unknown>;
  const at: Record<string, ContainerId> = {};
  if (o.at && typeof o.at === "object") for (const [k, v] of Object.entries(o.at as Record<string, unknown>)) if (typeof k === "string" && k.length < 200 && isContainer(v)) at[k] = v;
  const pair = Array.isArray(o.pair) && o.pair.length === 2 && o.pair.every((x) => typeof x === "string") && o.pair[0] !== o.pair[1] ? (o.pair as [string, string]) : undefined;
  return {
    at,
    split: o.split === true,
    ...(pair ? { pair } : {}),
    ratio: clampRatio(typeof o.ratio === "number" ? o.ratio : DEFAULT_RATIO),
    ...(typeof o.right === "string" ? { right: o.right } : {}),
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

/** The layout with `view` moved to `to` (its home: the exception is dropped). An unmovable view stays. */
export function moveView(layout: ViewLayout, view: ViewInfo, to: ContainerId): ViewLayout {
  if (!view.movable) return layout;
  const { [view.id]: _, ...rest } = layout.at;
  const at = to === view.home ? rest : { ...rest, [view.id]: to };
  // a view leaving the right sidebar leaves its split, and its tab
  const leaving = to !== "right";
  return { ...layout, at, ...(leaving && layout.right === view.id ? { right: undefined } : {}) };
}

/** Every view back home, the split and the rail kept. */
export const resetLocations = (layout: ViewLayout): ViewLayout => ({ ...layout, at: {} });

/**
 * The two views the split right sidebar shows (top, bottom), or undefined when it can't split (fewer
 * than two views there). The remembered pair when both are still there, else Claude over Details
 * (Bart's example), else the first two.
 */
export function splitPair(layout: ViewLayout, rightViews: readonly ViewInfo[]): [ViewId, ViewId] | undefined {
  if (rightViews.length < 2) return undefined;
  const ids = rightViews.map((v) => v.id);
  if (layout.pair && ids.includes(layout.pair[0]) && ids.includes(layout.pair[1])) return layout.pair;
  if (ids.includes("claude") && ids.includes("details")) return ["claude", "details"];
  // one of the remembered pair still there: kept, with the first other view
  const keep = layout.pair?.find((id) => ids.includes(id));
  if (keep) return [keep, ids.find((id) => id !== keep)!];
  return [ids[0]!, ids[1]!];
}

/** The pair with `view` in the half `at` (0 top, 1 bottom); taking the other half's view swaps them. */
export function putInHalf(pair: [ViewId, ViewId], at: 0 | 1, view: ViewId): [ViewId, ViewId] {
  if (pair[at] === view) return pair;
  if (pair[1 - at] === view) return [pair[1], pair[0]];
  return at === 0 ? [view, pair[1]] : [pair[0], view];
}

/**
 * The view the right sidebar shows when not split: Claude while it's open there, else the one last
 * picked, else the first there.
 */
export function rightShown(layout: ViewLayout, rightViews: readonly ViewInfo[], claudeOpen: boolean): ViewId | undefined {
  const ids = rightViews.map((v) => v.id);
  if (claudeOpen && ids.includes("claude")) return "claude";
  if (layout.right && ids.includes(layout.right) && layout.right !== "claude") return layout.right;
  return ids.find((id) => id !== "claude") ?? ids[0];
}

/**
 * Whether the bar over a view is its container's too, so it has the container's collapse button: in the
 * bottom panel the tabs' own bar has it, in a split sidebar the top half's (contract IDE-63).
 */
export const barFolds = (container: ContainerId, half?: 0 | 1) => container !== "bottom" && half !== 1;

/** The ratio for a drag of the sash to `y` inside a box from `top` of `height` px. */
export const ratioAt = (y: number, top: number, height: number) => clampRatio(height > 0 ? (y - top) / height : DEFAULT_RATIO);
