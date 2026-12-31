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
  /**
   * An icon that is more than a view of a side panel (contract IDE-200): `space` opens a full view over the
   * main area, and its list, when it has one (`list`), shows in the place its icon lives in; `action` opens
   * something of its own (the Scripts tab, Settings) and starts at the left rail's foot.
   */
  kind?: "space" | "action";
  list?: boolean;
}

/** The app's own movable views (plugin views are added from their manifests). */
export const BUILTIN_VIEWS: readonly ViewInfo[] = [
  { id: "project", title: "Explorer", home: "left", movable: true },
  { id: "search", title: "Search", home: "left", movable: true },
  { id: "diff", title: "Changes", home: "left", movable: true },
  { id: "details", title: "Details", home: "right", movable: true },
  { id: "claude", title: "Claude", home: "right", movable: true },
];

/** Projects: a view like the others while a project is open; with none, it is the window's side bar. */
export const PROJECTS_VIEW: ViewInfo = { id: "projects", title: "Projects", home: "left", movable: true };
/** The app's own full views, and the icons at the left rail's foot. */
export const SPACE_VIEWS: readonly ViewInfo[] = [
  { id: "overview", title: "Overview", home: "left", movable: true, kind: "space" },
  { id: "git", title: "Git", home: "left", movable: true, kind: "space" },
  { id: "tests", title: "Tests", home: "left", movable: true, kind: "space", list: true },
  { id: "contracts", title: "Contracts", home: "left", movable: true, kind: "space", list: true },
  { id: "flows", title: "Agents & flows", home: "left", movable: true, kind: "space", list: true },
];
export const ACTION_ICONS: readonly ViewInfo[] = [
  { id: "scripts", title: "Scripts", home: "left", movable: true, kind: "action" },
  { id: "settings", title: "Settings", home: "left", movable: true, kind: "action" },
];

/**
 * Where the plugins' views and the custom panels come from (lib/pluginBridge.ts and lib/panels.ts fill it): a hook rather than an
 * import, so the low-level modules that ask where a view is never pull the plugin runtime in.
 */
export const viewSources: { plugins: () => ViewInfo[]; panels: () => ViewInfo[] } = { plugins: () => [], panels: () => [] };

/** Views that stay where they are (shown in menus with the reason). */
export const FIXED_NOTE: Record<string, string> = {
  panel: "The bottom panel's own tabs stay in the panel",
};

export type Side = "left" | "right";
/** The five places a view can live in: the top and the bottom of each side panel, and the bottom panel. */
export type Place = "left" | "left-low" | "right" | "right-low" | "bottom";
export const PLACES: readonly Place[] = ["left", "left-low", "right", "right-low", "bottom"];
export const PLACE_LABEL: Record<Place, string> = { left: "Left top", "left-low": "Left bottom", right: "Right top", "right-low": "Right bottom", bottom: "Bottom panel" };
export const placeAt = (c: ContainerId, low: boolean): Place => (c === "bottom" ? "bottom" : low ? `${c}-low` : c);
export const containerOfPlace = (p: Place): ContainerId => (p === "bottom" ? "bottom" : p.startsWith("left") ? "left" : "right");
/** The places a view can be moved to: a full view's icon and an action's live on a rail, never in the bottom panel. */
export const placesFor = (view: Pick<ViewInfo, "kind">): readonly Place[] => (view.kind ? PLACES.filter((p) => p !== "bottom") : PLACES);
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
  /** The icons' order on each rail, once the user changed it (contract IDE-201); icons it doesn't name keep their usual neighbour. */
  order: Partial<Record<Side, ViewId[]>>;
}

export const DEFAULT_RATIO = 0.55;
export const EMPTY_LAYOUT: ViewLayout = { at: {}, low: [], lowShown: {}, ratio: DEFAULT_RATIO, leftRatio: DEFAULT_RATIO, railHidden: false, order: {} };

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
  const ord = o.order && typeof o.order === "object" ? (o.order as Record<string, unknown>) : {};
  const ids = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter(isId))].slice(0, 200) : []);
  const order: ViewLayout["order"] = { ...(ids(ord.left).length ? { left: ids(ord.left) } : {}), ...(ids(ord.right).length ? { right: ids(ord.right) } : {}) };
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
    order,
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
  if (!view.movable || !placesFor(view).includes(to)) return layout;
  const c = containerOfPlace(to);
  const { [view.id]: _, ...rest } = layout.at;
  // (an action's home is the rail's foot: on top of the left rail is already a move)
  const at = c === view.home && view.kind !== "action" ? rest : { ...rest, [view.id]: c };
  const others = layout.low.filter((id) => id !== view.id);
  const low = isLowPlace(to) ? [...others, view.id] : others;
  const lowShown = { ...layout.lowShown };
  for (const side of ["left", "right"] as const) if (lowShown[side] === view.id) delete lowShown[side];
  if (isLowPlace(to)) lowShown[c as Side] = view.id;
  // a view leaving the right sidebar's top place leaves its tab
  return { ...layout, at, low, lowShown, ...(to !== "right" && layout.right === view.id ? { right: undefined } : {}) };
}

/** Every icon back home, on top and in the usual order, the heights and the rail kept. */
export const resetLocations = (layout: ViewLayout): ViewLayout => ({ ...layout, at: {}, low: [], lowShown: {}, order: {} });

/** An action's icon that was never moved: at the left rail's foot. */
export const atFoot = (layout: ViewLayout, view: Pick<ViewInfo, "id" | "kind">): boolean => view.kind === "action" && !layout.at[view.id];
/** The layout with an action's icon back at the foot. */
export function toFoot(layout: ViewLayout, id: ViewId): ViewLayout {
  const { [id]: _, ...at } = layout.at;
  return { ...layout, at, low: layout.low.filter((x) => x !== id) };
}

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
 * A rail's groups (contract IDE-114): the icons that live in the top place, then those that live in the
 * bottom place, each in the rail's own order, and at the left rail's foot the actions that were never
 * moved. Where an icon sits says where its view opens.
 */
export function railGroups(layout: ViewLayout, rail: ViewInfo[]): { top: ViewInfo[]; low: ViewInfo[]; foot: ViewInfo[] } {
  const foot = rail.filter((v) => atFoot(layout, v));
  const rest = rail.filter((v) => !atFoot(layout, v));
  return { top: rest.filter((v) => !isLow(layout, v)), low: rest.filter((v) => isLow(layout, v)), foot };
}

/**
 * The usual order `usual` with the user's `order` over it (contract IDE-201). An icon the order doesn't name
 * (a new panel, a plugin turned on) comes after the neighbour it usually follows; a name with no icon now
 * (another project's panel) keeps its spot for when it's back.
 */
export function arrange(usual: readonly ViewId[], order: readonly ViewId[] | undefined): ViewId[] {
  if (!order) return [...usual];
  const out = [...order];
  usual.forEach((id, i) => {
    if (out.includes(id)) return;
    const before = usual.slice(0, i).reverse().find((x) => out.includes(x));
    out.splice(before === undefined ? 0 : out.indexOf(before) + 1, 0, id);
  });
  return out;
}

/** An order with `id` put right before or after `beside`. */
export function putBeside(order: readonly ViewId[], id: ViewId, beside: ViewId, after: boolean): ViewId[] {
  if (id === beside) return [...order];
  const out = order.filter((x) => x !== id);
  const i = out.indexOf(beside);
  out.splice(i < 0 ? out.length : i + (after ? 1 : 0), 0, id);
  return out;
}

/** An icon as it is drawn on a rail, for a drop. */
export interface RailSpot {
  id: ViewId;
  group: "top" | "low" | "foot";
  top: number;
  bottom: number;
}
export interface RailDrop {
  low: boolean;
  foot?: boolean;
  /** The icon it goes beside; none: the group's end. */
  beside?: ViewId;
  after?: boolean;
  /** Where the line is drawn. */
  y: number;
}
/** How far from an icon the pointer still means that icon; further away is the rail's empty part. */
const NEAR = 14;

/**
 * Where an icon dropped on a rail at `y` goes (contract IDE-201): beside the icon under the pointer, in that
 * icon's place. In the rail's empty part: the end of the bottom place while something lives there or in the
 * rail's lower half, else the end of the top place. Only an action goes back to the foot; anything else
 * dropped there goes to the bottom place.
 */
export function railDropAt(y: number, spots: readonly RailSpot[], rail: { top: number; bottom: number }, action: boolean): RailDrop {
  const far = (s: RailSpot) => (y < s.top ? s.top - y : y > s.bottom ? y - s.bottom : 0);
  const near = [...spots].sort((a, b) => far(a) - far(b))[0];
  if (near && far(near) <= NEAR && (near.group !== "foot" || action)) {
    const after = y > (near.top + near.bottom) / 2;
    return { low: near.group === "low", ...(near.group === "foot" ? { foot: true } : {}), beside: near.id, after, y: after ? near.bottom : near.top };
  }
  const last = (g: RailSpot["group"]) => spots.filter((s) => s.group === g).at(-1);
  const low = !!last("low") || y > (rail.top + rail.bottom) / 2;
  const end = last(low ? "low" : "top");
  return end ? { low, beside: end.id, after: true, y: end.bottom } : { low, y };
}
