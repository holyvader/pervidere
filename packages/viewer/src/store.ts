import { MOTION } from "@pervidere/design-system/motion";
import type { NoticeKind } from "@pervidere/design-system";
import type { Snapshot } from "@pervidere/schema";
import { useMemo } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { type DrawnGraph, drawnGraph, FOLDER_PREFIX, isFolder, nodesUnderFolder, nodesUnderRoute, routeChain, routeOf } from "./graph/drawn.ts";
import type { PlacedElement } from "./graph/layout.ts";
import { layoutOffThread } from "./graph/layoutOffThread.ts";
import type { LayoutEffort, LayoutMode } from "./graph/squareLayout.ts";
import { folderExpansion, folderPath, foldersAbove } from "./graph/folder.ts";
import { DEFAULT_EXCLUDED } from "./graph/packages.ts";
import { absoluteRect, arrangeWithin, autoPlaceSoleChildren, type CanvasPoint, movedTo, type PlaceOptions, placeLocally } from "./graph/placement.ts";
import { ALL_GROUPS, type EdgeGroup, type EdgeKinds, type EnabledGroups, type GraphIndex, graphIndexOf, reachable, type RelationFilter } from "./graph/relations.ts";
import { changesToShow, isComparison, withFiles, withFilesOfChanges } from "./lib/diff.ts";
import { leaveSettings } from "./lib/leaveSettings.ts";
import { readSetting, writeSetting } from "./lib/settings.ts";
import { clampPanelWidth, columnsOf, type FileView, type GroupSide, type GroupViews, isFileView, migrateViews, PANEL_WIDTH, type PanelId, type Panels, readGroupViews, readPanels } from "./lib/viewModel.ts";

export type { NoticeKind } from "@pervidere/design-system";

/** Expansions adding more than this ask for confirmation first (Settings: `confirmAbove`). */
export const LARGE_EXPANSION = 150;
/** A file is "big" (a red badge) past either limit (Settings: `bigFile`). */
export const BIG_FILE = { lines: 300, functions: 15 };
/** Most new elements (incl. derived frames) placed locally; above this, everything is laid out anew. */
const LOCAL_LIMIT = 12;
/** Direct parents / children: placed beside the diagram up to this many new elements (frames included). */
const EXPANSION_LIMIT = 80;

export interface PendingExpansion {
  ids: string[];
  label: string;
  anchor: string;
}

type Anchor = string | CanvasPoint | null;

/** One step of the diagram, for undo/redo and for storing it between visits. */
export interface DiagramState {
  visible: string[];
  placed: PlacedElement[];
  selectedId?: string;
}

const HISTORY_LIMIT = 100;
let noticeTimer: ReturnType<typeof setTimeout> | undefined;
let appearTimer: ReturnType<typeof setTimeout> | undefined;
const followNotice = (all: number, on: number) => `The assistant added ${all} elements: ${on} are on the diagram. Add the rest from the picker.`;

/**
 * The elements Claude's edits brought during the turn going on (`followTurn("start")`): the diagram
 * takes up to the confirmation limit per refresh, and what's left out is said once, at the turn's end
 * (D9: no notices while Claude works).
 */
let followTurnFresh: Set<string> | undefined;
/** How long an element a Claude edit adds takes to fade in (canvas.css `pv-appear`). */
/** An added element's fade-in (canvas.css .pv-appear): its relations fade after it. */
export const APPEAR_MS = MOTION.hover + MOTION.panel;
/** The details sidebar's default width (px). */
export const SIDEBAR_WIDTH = 440;
/** The file tree panel on the left. */
export const TREE_WIDTH = 280;

/** A scan started from the UI: structure first (the dialog), then types in the background. */
export interface ScanState {
  path: string;
  phase: "structure" | "types" | "typed" | "failed" | "cancelled";
  stage?: "discover" | "parse" | "graph" | "types";
  /** Files parsed / found so far (more can be found while imports are followed). */
  parse?: { done: number; total: number };
  /** Files typed / needing types; `loading` while TypeScript loads the project (since `since`). */
  types?: { done: number; total: number; loading: boolean; since: number };
  /** Whether a type pass was asked for. */
  withTypes: boolean;
  startedAt: number;
  /** The snapshot the scan writes (known once the structure is done). */
  file?: string;
  /** Errors (phase "failed") or the reason types are missing (phase "typed" with typed: false). */
  message?: string;
  typed?: boolean;
  /**
   * A refresh in the background (a cached copy is on screen): a quiet word in the status bar, the
   * fresh snapshot loaded only once it is complete (types included). Failures still show.
   */
  quiet?: boolean;
  /** Why it runs, when not asked for: `outdated` — what was cached was built by an older version of the app. */
  reason?: "outdated";
}

export type TreeView = "projects" | "project" | "diff" | "search" | "overview" | "tests" | "contracts" | "flows" | "git" | `plugin:${string}` | `panel:${string}` | "details" | "claude";
/** A side view that brings a workspace over the main area: the Tests workspace, the Git workspace (GT1), or a plugin's `tabs` view. */
export type SpaceView = "overview" | "tests" | "contracts" | "flows" | "git" | `plugin:${string}`;
/** The workspace over the main area (design §18; Tests: D11): a `tabs` plugin view or Tests, and what to go back to. */
export interface PluginSpace {
  /** `tests`, or `plugin:<pluginId>/<viewId>` */
  view: SpaceView;
  back: { treeView: TreeView; treeOpen: boolean };
}
export const isPluginTreeView = (v: TreeView): v is `plugin:${string}` => v.startsWith("plugin:");
/** A side view with a workspace of its own (A5: Tests is one, though it isn't a plugin's). */
export const isSpaceView = (v: TreeView): v is SpaceView => v === "overview" || v === "tests" || v === "contracts" || v === "flows" || v === "git" || isPluginTreeView(v);
/** A full view with no list of its own beside it: the side panel gives it its room. */
export const isWideSpace = (v: string | undefined) => v === "overview" || v === "git";
/** What fills the middle: the diagram, or one entry point's render tree — as a stack (an icicle) or as a tree. */
export type ViewMode = "diagram" | "calls" | "tree" | "code" | "preview";
/** The views of an entry point's render tree: they share its places (Back / Forward, the details kept with each). */
/** The render tree: it keeps places (`stackPlace`: Back / Forward, tree-following), once shared with the render stack. */
export const isStackView = (mode: ViewMode) => mode === "tree";
/**
 * Where the render stack is: an entry point (none yet: the biggest one), the path of the block zoomed
 * into, and the element whose details were shown there (kept up to date while it's the place shown).
 */
export interface StackPlace {
  root?: string;
  path: number[];
  shown?: string;
}

interface ExplorerState {
  snapshot?: Snapshot;
  snapshotName?: string;
  scan?: ScanState;
  index?: GraphIndex;
  /** Node ids the user put on the canvas (containers are derived from them). */
  visible: string[];
  /** Primary selection (the one the sidebar shows): the last of `selection`. */
  selectedId?: string;
  /** Everything selected (⌘/Ctrl+click adds), in the order taken. */
  selection: string[];
  enabled: EnabledGroups;
  /** Library filter: packages hidden everywhere (canvas, search, relations). */
  excluded: string[];
  hideAllLibraries: boolean;
  /** Next.js: routes as frames around their files (a toggle next to Folders). */
  routes: boolean;
  /** Asset files (CSS, images, JSON) on the canvas and in lists; off by default. */
  showAssets: boolean;
  /** Relations drawn as flowing dashes, each its own pattern and speed (Settings; off by default). */
  animateEdges: boolean;
  /** Adding a declaration (component, hook, function…) adds the file it's in too, so it's drawn as that file's row. */
  addWithFile: boolean;
  /** Adding more elements than this at once asks first (ConfirmExpansion). */
  confirmAbove: number;
  /** Files past these limits wear a red "big" badge: lines, or functions (components, hooks, functions) declared. */
  bigFile: { lines: number; functions: number };
  /** The settings sheet, docked beside the canvas (toolbar, ⌘,). */
  settingsOpen: boolean;
  /** A section asked for when settings opened (D1: "Plugins: Manage Plugins"); `n` tells requests apart. */
  settingsSection?: { name: string; n: number };
  /** The diagram's Outline "Changed + diff", on diff snapshots: a changed element's tooltip shows its changed lines. */
  diffCode: boolean;
  /**
   * Diff snapshots: the code diff dialog's history (components/codeNav.tsx), the elements whose diff
   * was looked at, and which one is shown. Undefined: closed. (Code itself is only in the Code view:
   * `showNodeCode` in lib/codeEditor.ts.)
   */
  codeView?: { stack: { id: string }[]; at: number };
  /** A short message at the bottom of the main area (e.g. a page couldn't be opened); clears itself. Names in `backticks` are drawn as code. */
  notice?: string;
  /** Done, information, a warning or a failure: its icon, and a failure's red card. */
  noticeKind?: NoticeKind;
  /** The notice's one action (D9: the app's plugin notices' "Open plugins"). */
  noticeAction?: { label: string; run: () => void };
  /** The details sidebar's width (px), kept between visits. */
  sidebarWidth: number;
  /**
   * An element shown in the details panel without being selected on the diagram (picked in the
   * file tree, maybe not drawn at all). Any selection change clears it.
   */
  inspectedId?: string;
  /** The file tree on the left: open (else a thin strip), and its width. */
  treeOpen: boolean;
  treeWidth: number;
  /** What the left panel shows, picked in its activity bar: the project's files, or the diff's changes. */
  treeView: TreeView;
  /** The plugin workspace, while a `tabs` plugin view replaces the main area (never named "workspace": lib/workspace.ts is the comparisons'). */
  pluginSpace: PluginSpace | null;
  /** The main view: the focused editor group's view of its file (lib/viewModel.ts; the Diagram and the Live preview are `panels`). */
  viewMode: FileView;
  /** Each editor group's remembered view of its file (lib/viewModel.ts; remembered). */
  groupViews: GroupViews;
  /** The panels docked on the right: the Diagram and the Live preview (remembered). */
  panels: Panels;
  /** The right dock's width (px, remembered). */
  panelWidth: number;
  /** Where the user works now (VS Code's active editor group): the editor, or a right panel (pointer or focus last went there). */
  area: "editor" | PanelId;
  setArea: (area: "editor" | PanelId) => void;
  /** The editor group with the focus (mirrors lib/codeEditor.ts `side`): `viewMode` is its view. */
  focusedSide: GroupSide;
  /** The focused group moved (lib/codeEditor.ts): the main view becomes that group's view. */
  focusSide: (side: GroupSide) => void;
  /** A group's view of its file (the focused group's when `side` is left out). */
  setFileView: (view: FileView, side?: GroupSide) => void;
  /** Opens or closes a right panel (toggles when `open` is left out). */
  setPanel: (id: PanelId, open?: boolean) => void;
  /** The live preview is in a window of its own (lib/previewWindow.ts), not in the right dock. */
  previewOut: boolean;
  /** Grows each time that window should come to the front (the desktop shell does it, lib/appMenu.ts). */
  previewRaise: number;
  setPanelWidth: (width: number) => void;
  /** The right panels over the whole editor area, until a file is opened or they close. */
  dockMax: boolean;
  setDockMax: (on: boolean) => void;
  /** Where the render stack is (kept per session), and the places Back / Forward lead to while it's shown. */
  stackPlace: StackPlace;
  /** Comparing: the render tree lists only the entry points whose tree holds a changed file (remembered; on by default). */
  treeChangedOnly: boolean;
  setTreeChangedOnly: (on: boolean) => void;
  /** The render tree's pinned starts, per project (`rootDir`): element ids, each a tab over the tree (remembered). */
  treePins: Record<string, string[]>;
  /** The tab shown: a pinned start's id, or none (All). */
  treeTab?: string;
  setTreeTab: (id: string | undefined) => void;
  pinTreeStart: (dir: string, id: string) => void;
  unpinTreeStart: (dir: string, id: string) => void;
  /** Live preview: the route serving the page on screen (its id), carried into the Render / Call tree as a tab. */
  previewRoute?: string;
  /** Where a tab opened from Live preview starts in the Call tree: the element shown there (once). */
  tabStart?: { tab: string; id: string };
  setPreviewRoute: (id: string | undefined) => void;
  /** Follow the open project's files: changes re-read it quietly (lib/watch.ts; remembered, on by default). */
  watchFiles: boolean;
  setWatchFiles: (on: boolean) => void;
  stackPast: StackPlace[];
  stackFuture: StackPlace[];
  /** An element (or file / folder) the render stack should go to: set from the tree; `n` tells requests apart. */
  viewFocus?: { id: string; n: number };
  /** The details panel: open, or minimized to a thin strip. */
  detailsOpen: boolean;
  /** Opened although the window is too narrow for it beside the editor and the panels (columnsOf). */
  detailsForced: boolean;
  /** The width the editor, the right panels and the right sidebar share (px, measured by App; 0: not yet). */
  room: number;
  setRoom: (room: number) => void;
  /** Draw folders as frames around file modules. */
  folders: boolean;
  /** Add elements (the diagram's picker) is open. */
  searchOpen: boolean;
  /** Where nodes picked in search go (right-click on the canvas); viewport centre otherwise. */
  searchAnchor?: CanvasPoint;
  /** Right-click on the canvas: the picker opens there (client coordinates); else above the canvas's foot. */
  searchAt?: { x: number; y: number };
  /** Open context menu: a node's actions, or what a file contains (its "+" button). */
  menu: { id: string; x: number; y: number; mode: "node" | "pane" | "edge" } | null;
  pending?: PendingExpansion;
  focusId?: string;
  fitIds?: string[];
  /** Elements a Claude edit just brought onto the diagram: they fade in (canvas.css `.pv-appear`), then this clears. */
  appearing: string[];

  /** What is drawn, and where (container-relative positions, containers first). */
  graph: DrawnGraph;
  placed: PlacedElement[];
  /** Bumped when the drawn graph needs a full layout (the Canvas runs it, graph/squareLayout.ts). */
  layoutToken: number;
  /** How long that layout may search: `thorough` when the reader asked for it (Re-layout). */
  layoutEffort: LayoutEffort;
  /** How full layouts set the diagram out: in squares, or tree-like (graph/squareLayout.ts). Stored. */
  layoutMode: LayoutMode;
  /** Undo / redo stacks of diagram steps. */
  past: DiagramState[];
  future: DiagramState[];

  setSnapshot: (snapshot: Snapshot, name: string) => void;
  /** Same snapshot, new data (types arrived): keeps the diagram, selection and history. */
  updateSnapshot: (snapshot: Snapshot, name: string) => void;
  /**
   * Same snapshot, read again while Claude edits the project (`files`: the paths it changed): the
   * diagram keeps its places, drops what no longer exists, and draws what the changed files newly
   * declare beside it (up to the confirmation limit), and the view glides to what they touched. Not an
   * undo step.
   */
  /** `follow`: the view glides to what the edit touched (Follow Claude on); otherwise it stays. */
  followSnapshot: (snapshot: Snapshot, name: string, files: string[], follow?: boolean) => void;
  /** A Claude turn starts / ends: the elements its edits brought and the diagram left out are said once, at the end (D9). */
  followTurn: (phase: "start" | "end") => void;
  setScan: (scan: ScanState | undefined) => void;
  /** No snapshot loaded (e.g. the last one was deleted). */
  unloadSnapshot: () => void;
  /**
   * `direction`: new elements go below (children) / above (parents) the anchor, fitted in beside
   * the diagram (up to EXPANSION_LIMIT of them) instead of a full re-layout.
   */
  /** `fit`: the view fits the ids (or only `fitTo`) once placed; `focus`: centres on one. */
  addNodes: (ids: string[], opts?: { select?: string; focus?: string; fit?: boolean; fitTo?: string[]; anchor?: Anchor; direction?: "up" | "down" }) => void;
  hideNode: (id: string, opts?: { keepContents?: boolean }) => void;
  /** Removes several elements in one undoable step. */
  hideNodes: (ids: string[], opts?: { keepContents?: boolean }) => void;
  selectMany: (ids: string[]) => void;
  undo: () => void;
  redo: () => void;
  clear: () => void;
  select: (id: string | undefined, adding?: boolean) => void;
  /** `only`: follow just these edge kinds (a component's renders, its invokes). */
  expand: (id: string, dir: "parents" | "children", deep: boolean, only?: EdgeKinds) => void;
  /** Routes (and route files): add every route and file that renders its URL, root first. */
  showRouteChain: (id: string) => void;
  /** Folders: show the files inside (deep = false) or everything inside — files and declarations. */
  expandFolder: (id: string, deep: boolean) => void;
  /** Folders: add the parent folder, or every folder above it up to the project root. */
  showParentFolders: (id: string, all: boolean) => void;
  confirmPending: () => void;
  cancelPending: () => void;
  toggleGroup: (g: EdgeGroup) => void;
  setLibraryFilter: (patch: { excluded?: string[]; hideAllLibraries?: boolean }) => void;
  setShowAssets: (on: boolean) => void;
  setAnimateEdges: (on: boolean) => void;
  setConfirmAbove: (n: number) => void;
  setAddWithFile: (on: boolean) => void;
  setBigFile: (patch: Partial<ExplorerState["bigFile"]>) => void;
  setSettingsOpen: (open: boolean, section?: string) => void;
  setDiffCode: (on: boolean) => void;
  /** Opens an element's code diff (a new history), or closes the dialog (undefined). */
  showCodeDiff: (id: string | undefined) => void;
  /** From the diff shown, to another changed element's: a step in the dialog's history. */
  codeGo: (id: string) => void;
  /** Back (-1) or forward (+1) in the dialog's history. */
  codeStep: (by: -1 | 1) => void;
  /** Diff snapshots: puts the changes on the canvas (declarations and their files, up to a limit). */
  /** A diff's changes on the canvas: up to `confirmAbove` (a notice says what's left), or `all` of them (asking first when many). */
  showChanges: (all?: boolean) => void;
  setRoutes: (on: boolean) => void;
  setSidebarWidth: (width: number) => void;
  setTreeOpen: (open: boolean) => void;
  /** Shows that view on the left (opening the panel); the diff view turns the diagram's diff overlay on. */
  setTreeView: (view: TreeView) => void;
  setViewMode: (mode: ViewMode) => void;
  /** Enters the plugin workspace for a `tabs` view (another one switches; `back` stays the built-in state). */
  enterPluginSpace: (view: SpaceView) => void;
  /** Leaves it: the side panel goes back to what it was (unless the caller shows another view next). */
  leavePluginSpace: (restore?: boolean) => void;
  /** Goes to a place in the render stack (an entry point, a block zoomed into): a step Back returns from. */
  stackGo: (place: StackPlace) => void;
  /** Back (-1) / Forward (1) in the render stack's places; `details: false` leaves the details for `showPlaceDetails`. */
  stackStep: (by: -1 | 1, details?: boolean) => void;
  /** Shows the details the stack's place had (selected if drawn, else inspected), or closes them. */
  showPlaceDetails: () => void;
  /** A tree click while the stack is shown: mark (and scroll to) it; `move`: also go to `stackRoot`, from the top (a step). */
  focusInView: (id: string, stackRoot?: string, move?: boolean) => void;
  setDetailsOpen: (open: boolean) => void;
  inspect: (id: string | undefined) => void;
  setTreeWidth: (width: number) => void;
  /** Says something for a few seconds (NoticeCard): what kind of thing it is, and one action at most. Without a message, closes what is said. */
  notify: { (message: undefined): void; (message: string, kind: NoticeKind, action?: { label: string; run: () => void }): void };
  setFolders: (on: boolean) => void;
  relayout: () => void;
  /** Sets the layout mode and lays the diagram out again with it. */
  setLayoutMode: (mode: LayoutMode) => void;
  applyLayout: (graph: DrawnGraph, placed: PlacedElement[]) => void;
  dropAt: (id: string, to: CanvasPoint) => void;
  arrange: (id: string) => Promise<void>;
  /** Add elements (Space, the header's +, the empty diagram's button and menu): `anchor` where added elements go, `at` where it opens. */
  setSearchOpen: (open: boolean, anchor?: CanvasPoint, at?: { x: number; y: number }) => void;
  openMenu: (menu: ExplorerState["menu"]) => void;
  /** Adds many elements (folders too); above `confirmAbove` it asks first. */
  requestAdd: (ids: string[], label: string, anchor?: Anchor) => void;
  /** The diagram this project had when it was last open (its start is empty): "Bring back last diagram", or Undo. */
  lastDiagram?: DiagramState;
  bringBackDiagram: () => void;
  consumeFocus: () => void;
}

const KEYS = { layoutMode: "pervidere.layoutMode", excluded: "pervidere.excludedLibraries", hideAll: "pervidere.hideAllLibraries", folders: "pervidere.folders", routes: "pervidere.routes", assets: "pervidere.showAssets", animateEdges: "pervidere.animateEdges", confirmAbove: "pervidere.confirmAbove", addWithFile: "pervidere.addWithFile", bigFile: "pervidere.bigFile", diffCode: "pervidere.diffCode", sidebar: "pervidere.sidebarWidth", treeOpen: "pervidere.treeOpen", viewMode: "pervidere.viewMode", beside: "pervidere.beside", groupViews: "pervidere.groupViews", panels: "pervidere.panels", panelWidth: "pervidere.panelWidth", treeWidth: "pervidere.treeWidth", detailsOpen: "pervidere.detailsOpen", enabled: "pervidere.relationGroups", treeChangedOnly: "pervidere.treeChangedOnly", watchFiles: "pervidere.watchFiles", treePins: "pervidere.treePins" };

export const relationFilterOf = (s: Pick<ExplorerState, "enabled" | "excluded" | "hideAllLibraries" | "showAssets">): RelationFilter => ({
  enabled: s.enabled,
  libraries: { excluded: new Set(s.excluded), hideAll: s.hideAllLibraries, showAssets: s.showAssets },
});

/**
 * The relation filter for a component: re-created only when one of its settings changes.
 * `allGroups`: every relation group on (lists of the whole model: the tree, the picker), so the
 * canvas's relation toggles don't re-render it.
 */
export function useRelationFilter(opts?: { allGroups?: boolean }): RelationFilter {
  const all = !!opts?.allGroups;
  const parts = useExplorer(
    useShallow((s) => ({ enabled: all ? ALL_GROUPS : s.enabled, excluded: s.excluded, hideAllLibraries: s.hideAllLibraries, showAssets: s.showAssets })),
  );
  return useMemo(() => relationFilterOf(parts), [parts]);
}

const EMPTY: DrawnGraph = { elements: [], relations: [] };

/** A scanned node, or a folder (`dir:<path>`) that holds scanned files. */
const isKnown = (s: Snapshot | undefined, id: string) => {
  if (!s) return false;
  if (!isFolder(id)) return !!s.nodes[id];
  const prefix = id.slice(FOLDER_PREFIX.length) + "/";
  return Object.values(s.nodes).some((n) => (n.kind === "module" || n.file) && n.filePath.startsWith(prefix));
};

export const useExplorer = create<ExplorerState>((set, get) => {
  /** Keeps the focused group's remembered view in step with the main view (`viewMode` is that view). */
  const syncModel = () => {
    const st = get();
    const side = st.focusedSide;
    if (st.groupViews[side] === st.viewMode) return;
    const groupViews = { ...st.groupViews, [side]: st.viewMode };
    writeSetting(KEYS.groupViews, groupViews);
    set({ groupViews });
  };
  /**
   * Applies a state change that may alter what is drawn: derives the new drawn graph
   * and places it locally beside `anchor`; falls back to a full layout when it can't.
   */
  const redraw = (patch: Partial<ExplorerState>, anchor: Anchor, full = false, place: PlaceOptions & { limit?: number } = {}) => {
    const next = { ...get(), ...patch };
    if (!next.snapshot) return set(patch);
    const f = relationFilterOf(next);
    const graph = drawnGraph(next.snapshot, next.visible, { enabled: next.enabled, filter: f.libraries, folders: next.folders, routes: next.routes }, next.index);
    if (!graph.elements.length) return set({ ...patch, graph, placed: [] });
    // Small changes are placed beside their anchor; big ones (e.g. "children down to the leaves") get a full layout.
    const placedIds = new Set(next.placed.map((p) => p.element.id));
    const added = graph.elements.filter((e) => !placedIds.has(e.id)).length;
    const local = !full && next.placed.length && added <= (place.limit ?? LOCAL_LIMIT) ? placeLocally(next.placed, graph, anchor, place) : null;
    if (local) set({ ...patch, graph, placed: autoPlaceSoleChildren(local) });
    else set({ ...patch, graph, layoutToken: next.layoutToken + 1, layoutEffort: patch.layoutEffort ?? "quick" });
  };

  /** Pushes the current diagram onto the undo stack (call before a diagram change). */
  const record = () => {
    const s = get();
    const entry: DiagramState = { visible: s.visible, placed: s.placed, selectedId: s.selectedId };
    set({ past: [...s.past.slice(-(HISTORY_LIMIT - 1)), entry], future: [] });
  };

  /** Restores a stored step: its positions where they still fit, a full layout otherwise. */
  const restore = (entry: DiagramState, extra: Partial<ExplorerState> = {}) => {
    const s = get();
    if (!s.snapshot) return;
    const visible = entry.visible.filter((id) => isKnown(s.snapshot, id));
    const f = relationFilterOf(s);
    const graph = drawnGraph(s.snapshot, visible, { enabled: s.enabled, filter: f.libraries, folders: s.folders, routes: s.routes }, s.index);
    const selectedId = entry.selectedId && isKnown(s.snapshot, entry.selectedId) ? entry.selectedId : undefined;
    const selection = selectedId ? [selectedId] : [];
    if (!graph.elements.length) return set({ ...extra, visible, selectedId, selection, graph, placed: [] });
    const local = entry.placed.length ? placeLocally(entry.placed, graph, null) : null;
    const placed = local && autoPlaceSoleChildren(local);
    if (placed) set({ ...extra, visible, selectedId, selection, graph, placed });
    else set({ ...extra, visible, selectedId, selection, graph, placed: [], layoutToken: s.layoutToken + 1, layoutEffort: "quick" });
  };

  return {
    visible: [],
    selection: [],
    appearing: [],
    menu: null,
    past: [],
    future: [],
    // the relation filter, kept (groups added since default to on)
    enabled: { ...ALL_GROUPS, ...readSetting<Partial<EnabledGroups>>(KEYS.enabled, {}) },
    excluded: readSetting(KEYS.excluded, DEFAULT_EXCLUDED),
    hideAllLibraries: readSetting(KEYS.hideAll, false),
    showAssets: readSetting(KEYS.assets, false),
    animateEdges: readSetting(KEYS.animateEdges, false),
    confirmAbove: readSetting(KEYS.confirmAbove, LARGE_EXPANSION),
    addWithFile: readSetting(KEYS.addWithFile, true),
    bigFile: { ...BIG_FILE, ...readSetting<Partial<typeof BIG_FILE>>(KEYS.bigFile, {}) },
    settingsOpen: false,
    diffCode: readSetting(KEYS.diffCode, false),
    // Folders and routes are nodes of their own (added from the tree / picker), not automatic
    // frames around files: both frame modes stay off (the toolbar toggles are gone).
    routes: false,
    sidebarWidth: readSetting(KEYS.sidebar, SIDEBAR_WIDTH),
    treeOpen: readSetting(KEYS.treeOpen, true),
    treeWidth: readSetting(KEYS.treeWidth, TREE_WIDTH),
    treeView: "project",
    pluginSpace: null,
    // a view no longer offered (the ledger, 0.1.38) reads as the diagram
    // the render stack (until 0.1.41) became the call tree; a view no longer offered reads as the diagram
    // (the Diagram and the Live preview are panels: the main view is the focused group's view of its file)
    viewMode: ((m) => (m === "calls" || m === "stack" ? "calls" : m === "tree" ? "tree" : "code"))(readSetting<string>(KEYS.viewMode, "code")),
    // the editor area's model: stored, or read once from the old main view / view beside
    ...((legacy) => ({
      groupViews: readGroupViews(readSetting<unknown>(KEYS.groupViews, null), legacy.groupViews),
      // the Diagram never opens by itself: closed at every start, whatever was open last
      panels: { ...readPanels(readSetting<unknown>(KEYS.panels, null), legacy.panels), diagram: false },
    }))(migrateViews({ viewMode: readSetting<unknown>(KEYS.viewMode, null) ?? undefined, beside: readSetting<unknown>(KEYS.beside, null) ?? undefined })),
    panelWidth: clampPanelWidth(readSetting(KEYS.panelWidth, PANEL_WIDTH)),
    focusedSide: "left",
    area: "editor",
    setArea: (area) => {
      if (get().area !== area && (area === "editor" || get().panels[area])) set({ area });
    },
    focusSide: (side) => {
      if (get().focusedSide === side) return;
      set({ focusedSide: side });
      const view = get().groupViews[side];
      if (isFileView(get().viewMode) && get().viewMode !== view) get().setViewMode(view);
    },
    setFileView: (view, side = get().focusedSide) => {
      const groupViews = { ...get().groupViews, [side]: view };
      writeSetting(KEYS.groupViews, groupViews);
      set({ groupViews });
      // the focused group's view is the main view (another group's changes in place)
      const st = get();
      if (side === st.focusedSide && st.viewMode !== view) st.setViewMode(view);
    },
    setPanel: (id, open) => {
      const st = get();
      // in its own window: showing it raises that window, and nothing hides it there
      if (id === "preview" && st.previewOut) return open === false ? undefined : previewWindowHooks.show();
      // a panel opened from anywhere leaves the plugin workspace (design §18), as a view did
      if (open !== false) st.leavePluginSpace();
      const on = open ?? !st.panels[id];
      if (on === st.panels[id]) return;
      const panels = { ...st.panels, [id]: on };
      // (out in its window it counts as open: the next start has it back in the dock)
      writeSetting(KEYS.panels, st.previewOut ? { ...panels, preview: true } : panels);
      // a panel opened is where the work goes; closed, the work goes back to the editor
      // (the last thing opened wins the room: a details panel kept open in a narrow window yields to it)
      set({ panels, area: on ? id : st.area === id ? "editor" : st.area, ...(on ? { detailsForced: false } : {}), ...(!panels.diagram && !panels.preview ? { dockMax: false } : {}) });
    },
    previewOut: false,
    previewRaise: 0,
    dockMax: false,
    setDockMax: (dockMax) => get().dockMax !== dockMax && set({ dockMax }),
    setPanelWidth: (width) => {
      // (no wider than there is room for: dragged past it, the edge stops)
      const panelWidth = clampPanelWidth(columnsIn({ ...get(), panelWidth: width }).dock);
      writeSetting(KEYS.panelWidth, panelWidth);
      set({ panelWidth });
    },
    stackPlace: { path: [] },
    treeChangedOnly: readSetting(KEYS.treeChangedOnly, true),
    setTreeChangedOnly: (treeChangedOnly) => {
      writeSetting(KEYS.treeChangedOnly, treeChangedOnly);
      set({ treeChangedOnly });
    },
    treePins: readSetting<Record<string, string[]>>(KEYS.treePins, {}),
    treeTab: undefined,
    setTreeTab: (treeTab) => set({ treeTab }),
    previewRoute: undefined,
    setPreviewRoute: (previewRoute) => get().previewRoute !== previewRoute && set({ previewRoute }),
    pinTreeStart: (dir, id) => {
      const mine = get().treePins[dir] ?? [];
      const treePins = { ...get().treePins, [dir]: mine.includes(id) ? mine : [...mine, id] };
      writeSetting(KEYS.treePins, treePins);
      set({ treePins, treeTab: id });
    },
    unpinTreeStart: (dir, id) => {
      const treePins = { ...get().treePins, [dir]: (get().treePins[dir] ?? []).filter((p) => p !== id) };
      writeSetting(KEYS.treePins, treePins);
      set({ treePins, treeTab: get().treeTab === id ? undefined : get().treeTab });
    },
    watchFiles: readSetting(KEYS.watchFiles, true),
    setWatchFiles: (watchFiles) => {
      writeSetting(KEYS.watchFiles, watchFiles);
      set({ watchFiles });
    },
    stackPast: [],
    stackFuture: [],
    detailsOpen: readSetting(KEYS.detailsOpen, true),
    detailsForced: false,
    room: 0,
    setRoom: (room) => get().room !== room && set({ room }),
    folders: false,
    searchOpen: false,
    graph: EMPTY,
    placed: [],
    layoutToken: 0,
    layoutEffort: "quick",
    layoutMode: readSetting<LayoutMode>(KEYS.layoutMode, "tree"),

    setSnapshot: (snapshot, name) => {
      const before = get();
      // the same project (or comparison) read again: its diagram and undo history stay
      const again = !!before.snapshot && diagramKey(before.snapshot) === diagramKey(snapshot);
      // another project: the render stack starts at its biggest entry point, with nothing to go back to
      if (get().snapshot?.rootDir !== snapshot.rootDir) set({ stackPlace: { path: [] }, stackPast: [], stackFuture: [] });
      // a comparison opens on its changes; back on a plain project, its files
      const comparing = isComparison(snapshot);
      if (comparing !== (!!get().snapshot && isComparison(get().snapshot!))) {
        if (get().pluginSpace) get().leavePluginSpace(false);
        set({ treeView: comparing ? "diff" : "project" });
      }
      set({
        snapshot,
        snapshotName: name,
        index: graphIndexOf(snapshot),
        visible: [],
        selectedId: undefined,
        selection: [],
        pending: undefined,
        graph: EMPTY,
        placed: [],
        past: [],
        future: [],
        lastDiagram: undefined,
      });
      if (again && (before.visible.length || before.past.length)) {
        restore({ visible: before.visible, placed: before.placed, selectedId: before.selectedId }, { past: before.past, future: before.future, lastDiagram: before.lastDiagram });
        return;
      }
      const saved = loadDiagram(diagramKey(snapshot));
      if (comparing) {
        // a comparison comes back as it was left; not opened before, with its changes on the canvas
        if (saved) restore(saved);
        else get().showChanges();
        return;
      }
      // a project's diagram starts empty; the last one is one Undo (or "Bring back last diagram") away
      if (saved) set({ lastDiagram: saved, past: [saved] });
    },

    bringBackDiagram: () => {
      const { lastDiagram, visible } = get();
      if (!lastDiagram || visible.length) return;
      record();
      restore(lastDiagram);
      const ids = get().visible;
      set({ fitIds: ids });
    },

    showChanges: (everything) => {
      const s = get();
      if (!s.snapshot?.diff) return;
      if (everything) return s.requestAdd(changesToShow(s.snapshot, Number.MAX_SAFE_INTEGER), "All the changes");
      // up to the confirmation limit at once; past it, a notice says what's left out (the Changes
      // panel's "Show on canvas" adds the rest, asking first)
      const all = changesToShow(s.snapshot, Number.MAX_SAFE_INTEGER);
      const ids = all.length > s.confirmAbove ? changesToShow(s.snapshot, s.confirmAbove) : all;
      get().addNodes(ids, { fit: true });
      if (ids.length < all.length) get().notify(`Showing ${ids.length} of ${all.length} changed elements. "Show on canvas" in the Changes panel adds the rest.`, "info");
    },

    updateSnapshot: (snapshot, name) => {
      if (get().snapshotName !== name) return; // the user moved on to another snapshot
      set({ snapshot, index: graphIndexOf(snapshot) });
    },

    followSnapshot: (snapshot, name, files, follow = true) => {
      const s = get();
      if (!s.snapshot) return;
      // the user moved on to another snapshot (another project, a branch, a comparison); the same
      // working tree read again under another name meanwhile (a quiet re-read) is followed under this one
      if (s.snapshotName !== name && (s.snapshot.rootDir !== snapshot.rootDir || isComparison(s.snapshot) || !!s.snapshot.commit || isComparison(snapshot) || !!snapshot.commit)) return;
      const before = s.snapshot;
      const changed = new Set(files);
      const index = graphIndexOf(snapshot);
      const kept = s.visible.filter((id) => isKnown(snapshot, id));
      // what the edits brought: new elements in the files Claude touched, and with Claude's changes
      // on it (a session diff), the ones it changed there too
      const shownChanges = snapshot.diff?.session ? snapshot.diff.nodes : undefined;
      const fresh = Object.values(snapshot.nodes)
        .filter((n) => n.kind !== "external" && changed.has(n.filePath) && (!before.nodes[n.id] || shownChanges?.[n.id] === "changed"))
        .map((n) => n.id);
      const present = new Set(kept);
      const toAdd = (s.addWithFile ? withFiles(snapshot, fresh) : withFilesOfChanges(snapshot, fresh)).filter((id) => !present.has(id) && isKnown(snapshot, id));
      const added = toAdd.slice(0, s.confirmAbove);
      const selection = s.selection.filter((id) => isKnown(snapshot, id));
      const selectedId = s.selectedId && isKnown(snapshot, s.selectedId) ? s.selectedId : selection.at(-1);
      // the drawn graph is derived again (changed props, relations), its elements keep their places
      const visible = [...kept, ...added];
      // what this edit brought onto the diagram fades in (with the ones still fading from the last)
      if (added.length) {
        set({ appearing: [...new Set([...get().appearing, ...added])] });
        clearTimeout(appearTimer);
        appearTimer = setTimeout(() => set({ appearing: [] }), APPEAR_MS + 200);
      }
      // the view glides to what this edit touched (only as far as needed: it stays when that's in view)
      const touched = visible.filter((id) => !isFolder(id) && changed.has(snapshot.nodes[id]?.filePath ?? ""));
      redraw({ snapshot, snapshotName: name, index, visible, selection, selectedId, ...(follow && touched.length && !s.focusId ? { fitIds: touched } : {}) }, added[0] ?? null);
      // what's left out is said once per turn, at its end (D9); outside a turn, now
      if (followTurnFresh) for (const id of toAdd) followTurnFresh.add(id);
      else if (added.length < toAdd.length) get().notify(followNotice(toAdd.length, added.length), "info");
    },

    followTurn: (phase) => {
      if (phase === "start") return void (followTurnFresh = new Set());
      const fresh = followTurnFresh;
      followTurnFresh = undefined;
      const s = get();
      if (!fresh?.size || !s.snapshot) return;
      const known = [...fresh].filter((id) => isKnown(s.snapshot, id));
      const shown = new Set(s.visible);
      const on = known.filter((id) => shown.has(id)).length;
      if (on < known.length) get().notify(followNotice(known.length, on), "info");
    },

    setScan: (scan) => set({ scan }),

    unloadSnapshot: () =>
      set({
        snapshot: undefined,
        snapshotName: undefined,
        index: undefined,
        visible: [],
        selectedId: undefined,
        selection: [],
        pending: undefined,
        graph: EMPTY,
        placed: [],
        past: [],
        future: [],
      }),

    addNodes: (ids, opts) => {
      const s = get();
      // a declaration comes with its file (Settings → "Add with their file"); in a diff, a changed one always does
      const known = (s.snapshot ? (s.addWithFile ? withFiles(s.snapshot, ids) : withFilesOfChanges(s.snapshot, ids)) : ids).filter((id) => isKnown(s.snapshot, id));
      const present = new Set(s.visible);
      const added = known.filter((id) => !present.has(id));
      const patch: Partial<ExplorerState> = {
        selectedId: opts?.select ?? s.selectedId,
        selection: opts?.select ? [opts.select] : s.selection,
        focusId: opts?.focus ?? s.focusId,
        fitIds: opts?.fit ? (opts.fitTo ?? known) : s.fitIds,
      };
      if (!added.length) return set(patch);
      record();
      redraw({ ...patch, visible: [...s.visible, ...added] }, opts?.anchor ?? opts?.focus ?? null, false, opts?.direction ? { direction: opts.direction, limit: EXPANSION_LIMIT } : {});
    },

    hideNode: (id, opts) => get().hideNodes([id], opts),

    hideNodes: (ids, opts) => {
      const s = get();
      if (!s.snapshot || !ids.length) return;
      record();
      const gone = new Set<string>();
      for (const id of ids) {
        if (isFolder(id) && opts?.keepContents) gone.add(id); // only the folder: what it held moves up a level
        else if (isFolder(id)) {
          // the folder (if added explicitly), its subfolders, and everything drawn inside
          const dir = id.slice(FOLDER_PREFIX.length);
          gone.add(id);
          for (const v of s.visible) if (isFolder(v) && v.slice(FOLDER_PREFIX.length).startsWith(dir + "/")) gone.add(v);
          for (const v of nodesUnderFolder(s.snapshot, s.visible, id)) gone.add(v);
        }
        else if (s.snapshot.nodes[id]?.kind === "route" && !opts?.keepContents) {
          // a route frame goes with its files, their declarations and its nested routes
          gone.add(id);
          for (const v of nodesUnderRoute(s.snapshot, s.visible, id)) gone.add(v);
        }
        else if (s.snapshot.nodes[id]?.kind === "module" && !opts?.keepContents) {
          // A file block goes with everything drawn in it.
          gone.add(id);
          for (const v of s.visible) if (s.snapshot.nodes[v]?.moduleId === id) gone.add(v);
        } else gone.add(id);
      }
      // Folders around what's removed stay on the diagram (as explicit folders) — removing a leaf
      // never takes its folder with it. Only removing the folder itself does.
      // (A removed folder's own subfolders are not "around" anything: they go with it — keeping them
      // would bring the folder itself back as their frame.)
      const removedDirs = opts?.keepContents ? [] : ids.filter(isFolder).map(folderPath);
      const insideRemoved = (folderId: string) => {
        const path = folderPath(folderId);
        return removedDirs.some((d) => path === d || path.startsWith(d + "/"));
      };
      const parentOf = new Map(s.graph.elements.map((e) => [e.id, e.parent]));
      const keep = new Set<string>();
      for (const id of gone) {
        for (let p = parentOf.get(id) ?? null; p; p = parentOf.get(p) ?? null) if (isFolder(p) && !gone.has(p) && !insideRemoved(p)) keep.add(p);
      }
      const remaining = s.visible.filter((v) => !gone.has(v));
      const present = new Set(remaining);
      const visible = [...remaining, ...[...keep].filter((f) => !present.has(f))];
      const selection = s.selection.filter((x) => !gone.has(x));
      redraw({ visible, selection, selectedId: selection.at(-1) }, null);
    },

    selectMany: (ids) => set({ selection: ids, selectedId: ids.at(-1) }),

    clear: () => {
      record();
      set({ visible: [], selectedId: undefined, selection: [], graph: EMPTY, placed: [] });
    },

    undo: () => {
      const s = get();
      const entry = s.past.at(-1);
      if (!entry) return;
      const current: DiagramState = { visible: s.visible, placed: s.placed, selectedId: s.selectedId };
      restore(entry, { past: s.past.slice(0, -1), future: [current, ...s.future] });
      // back from an empty diagram (a project's start): all of it in view
      if (!s.visible.length && get().visible.length) set({ fitIds: get().visible });
    },

    redo: () => {
      const s = get();
      const entry = s.future[0];
      if (!entry) return;
      const current: DiagramState = { visible: s.visible, placed: s.placed, selectedId: s.selectedId };
      restore(entry, { past: [...s.past, current], future: s.future.slice(1) });
    },

    select: (id, adding) => {
      // letting go of the selection (a click on the empty diagram, Esc) also ends an inspection: with
      // nothing selected the selection doesn't change, so the subscription below wouldn't end it
      if (id === undefined) return set({ selection: [], selectedId: undefined, inspectedId: undefined });
      const s = get();
      // Clicked again while it's the only one selected: let go of it.
      if (!adding) return s.selection.length === 1 && s.selection[0] === id ? set({ selection: [], selectedId: undefined }) : set({ selection: [id], selectedId: id });
      // ⌘/Ctrl+click: joins the selection, or leaves it.
      const selection = s.selection.includes(id) ? s.selection.filter((x) => x !== id) : [...s.selection, id];
      set({ selection, selectedId: selection.at(-1) });
    },

    expand: (id, dir, deep, only) => {
      const s = get();
      if (!s.snapshot || !s.index) return;
      const ids = reachable(s.snapshot, s.index, id, dir, deep, relationFilterOf(s), only);
      const present = new Set(s.visible);
      const fresh = ids.filter((x) => !present.has(x));
      if (fresh.length > s.confirmAbove) {
        const name = s.snapshot.nodes[id]?.name ?? id;
        set({ pending: { ids: [id, ...ids], label: `${deep ? "All" : "Direct"} ${dir} of ${name}`, anchor: id } });
        return;
      }
      // direct parents / children are fitted in beside the diagram (a grid when there are several);
      // everything up to the root / down to the leaves gets a full layout
      if (dir === "parents" && !deep && fresh.length) {
        // the view goes to what was added: one parent is selected and centred, several are fitted
        const only = fresh.length === 1 ? fresh[0] : undefined;
        return get().addNodes([id, ...ids], only ? { select: only, focus: only, anchor: id, direction: "up" } : { fit: true, fitTo: fresh, anchor: id, direction: "up" });
      }
      get().addNodes([id, ...ids], { fit: ids.length > 0, anchor: id, direction: deep ? undefined : dir === "parents" ? "up" : "down" });
    },

    showRouteChain: (id) => {
      const s = get();
      if (!s.snapshot) return;
      const route = routeOf(s.snapshot, id);
      if (!route) return;
      s.requestAdd(routeChain(s.snapshot, route), `The route chain of ${s.snapshot.nodes[route]!.name}`, id);
    },

    expandFolder: (id, deep) => {
      const s = get();
      if (!s.snapshot) return;
      const path = folderPath(id);
      s.requestAdd(folderExpansion(s.snapshot, path, deep), `${deep ? "Everything" : "The files"} inside ${path}`, id);
    },

    showParentFolders: (id, all) => {
      const s = get();
      if (!s.snapshot) return;
      const drawnNow = new Set(s.graph.elements.map((e) => e.id));
      const ids = foldersAbove(s.snapshot, id, all).filter((x) => !drawnNow.has(x));
      if (ids.length) get().addNodes(ids, { anchor: id });
    },


    confirmPending: () => {
      const p = get().pending;
      set({ pending: undefined });
      if (p) get().addNodes(p.ids, { fit: true, anchor: p.anchor });
    },
    cancelPending: () => set({ pending: undefined }),

    toggleGroup: (g) => {
      const enabled = { ...get().enabled, [g]: !get().enabled[g] };
      writeSetting(KEYS.enabled, enabled);
      redraw({ enabled }, null);
    },

    notify: (message: string | undefined, kind?: NoticeKind, action?: { label: string; run: () => void }) => {
      clearTimeout(noticeTimer);
      set({ notice: message, noticeKind: message ? kind : undefined, noticeAction: message ? action : undefined });
      if (message) noticeTimer = setTimeout(() => set({ notice: undefined }), 7000);
    },

    // (every frame of a drag: stored once it ends, `saveSidebarWidth`)
    setSidebarWidth: (width) => set({ sidebarWidth: width }),

    inspect: (id) => set({ inspectedId: id }),

    setTreeOpen: (open) => {
      // in the plugin workspace the fold is the workspace's own (the outside value comes back on leave)
      if (!get().pluginSpace) writeSetting(KEYS.treeOpen, open);
      set({ treeOpen: open });
    },

    enterPluginSpace: (view) => {
      const s = get();
      const back = s.pluginSpace?.back ?? { treeView: s.treeView, treeOpen: s.treeOpen };
      // its list lives in another place than the left panel's top (contract IDE-200): the left panel keeps its view, and that place shows the list
      if (!spaceHooks.onTop(view)) {
        set({ pluginSpace: { view, back }, ...(s.pluginSpace ? back : {}) });
        return spaceHooks.reveal();
      }
      set({ pluginSpace: { view, back }, treeView: view });
      if (!get().treeOpen) set({ treeOpen: true });
    },
    leavePluginSpace: (restore = true) => {
      const ps = get().pluginSpace;
      if (!ps) return;
      set({ pluginSpace: null, ...(restore ? { treeView: ps.back.treeView, treeOpen: ps.back.treeOpen } : { treeOpen: ps.back.treeOpen }) });
      if (!restore && isSpaceView(get().treeView)) set({ treeView: ps.back.treeView });
    },

    setViewMode: (mode) => {
      // anything that asks for a built-in view leaves the plugin workspace (design §18), even the same mode
      get().leavePluginSpace();
      // the Diagram and the Live preview are panels on the right: asked for as a view, the panel opens
      if (!isFileView(mode)) {
        get().setPanel(mode, true);
        return void get().setArea(mode);
      }
      writeSetting(KEYS.viewMode, mode);
      set({ viewMode: mode, dockMax: false });
      // the stack's place now has the details open when it was opened
      if (isStackView(mode)) set((s) => ({ stackPlace: { ...s.stackPlace, shown: s.inspectedId ?? s.selectedId } }));
      syncModel();
    },
    stackGo: (place) => {
      const { stackPlace: at, stackPast } = get();
      if (at.root === place.root && at.path.join(".") === place.path.join(".")) return;
      // the new place starts with the details open now (a click that shows another updates it next)
      set({ stackPlace: { ...place, shown: place.shown ?? at.shown }, stackPast: [...stackPast, at].slice(-100), stackFuture: [] });
    },
    stackStep: (by, details = true) => {
      const { stackPlace: at, stackPast, stackFuture } = get();
      let to: StackPlace | undefined;
      if (by < 0 && stackPast.length) set({ stackPlace: (to = stackPast.at(-1)!), stackPast: stackPast.slice(0, -1), stackFuture: [at, ...stackFuture] });
      else if (by > 0 && stackFuture.length) set({ stackPlace: (to = stackFuture[0]!), stackPast: [...stackPast, at], stackFuture: stackFuture.slice(1) });
      if (!to || !details) return;
      get().showPlaceDetails();
    },
    showPlaceDetails: () => {
      const to = get().stackPlace;
      // the details as they were there: that element's (selected if drawn, else inspected), or none
      const id = to.shown && (get().snapshot?.nodes[to.shown] || to.shown.startsWith(FOLDER_PREFIX)) ? to.shown : undefined;
      const s = get();
      if ((s.inspectedId ?? s.selectedId) === id) return;
      if (!id) {
        s.inspect(undefined);
        s.select(undefined);
      } else if (s.graph.elements.some((e) => e.id === id)) {
        s.inspect(undefined);
        s.select(id);
      } else {
        s.select(undefined);
        s.inspect(id);
      }
      // (the subscription below has followed each change; the place keeps what it had)
      set({ stackPlace: to });
    },
    // a tree click: its entry point (when another holds it), from the top
    focusInView: (id, stackRoot, move = true) => {
      set((s) => ({ viewFocus: { id, n: (s.viewFocus?.n ?? 0) + 1 } }));
      const at = get().stackPlace;
      if (move) get().stackGo({ root: stackRoot ?? at.root, path: [] });
    },

    setTreeView: (view) => {
      if (!isSpaceView(view)) get().leavePluginSpace(false);
      set({ treeView: view });
      if (!get().treeOpen) get().setTreeOpen(true);
    },

    setDetailsOpen: (open) => {
      writeSetting(KEYS.detailsOpen, open);
      // (forced only when there was no room: with room, a narrower window later folds it again)
      set({ detailsOpen: open, detailsForced: open && !columnsIn({ ...get(), detailsOpen: true, detailsForced: false }).sidebar });
    },

    setTreeWidth: (width) => {
      writeSetting(KEYS.treeWidth, width);
      set({ treeWidth: width });
    },

    setRoutes: (on) => {
      writeSetting(KEYS.routes, on);
      redraw({ routes: on }, null);
    },

    setShowAssets: (on) => {
      writeSetting(KEYS.assets, on);
      redraw({ showAssets: on }, null);
    },

    setSettingsOpen: (settingsOpen, section) => {
      const go = () => set(section && settingsOpen ? { settingsOpen, settingsSection: { name: section, n: (get().settingsSection?.n ?? 0) + 1 } } : { settingsOpen });
      if (get().settingsOpen && (!settingsOpen || section)) leaveSettings(go);
      else go();
    },

    setAnimateEdges: (animateEdges) => {
      writeSetting(KEYS.animateEdges, animateEdges);
      set({ animateEdges });
    },

    setAddWithFile: (addWithFile) => {
      writeSetting(KEYS.addWithFile, addWithFile);
      set({ addWithFile });
    },

    setConfirmAbove: (confirmAbove) => {
      writeSetting(KEYS.confirmAbove, confirmAbove);
      set({ confirmAbove });
    },

    setBigFile: (patch) => {
      const bigFile = { ...get().bigFile, ...patch };
      writeSetting(KEYS.bigFile, bigFile);
      set({ bigFile });
    },

    setDiffCode: (diffCode) => {
      writeSetting(KEYS.diffCode, diffCode);
      set({ diffCode });
    },

    showCodeDiff: (id) => set({ codeView: id ? { stack: [{ id }], at: 0 } : undefined }),
    codeGo: (id) => {
      const { codeView } = get();
      if (!codeView || codeView.stack[codeView.at]!.id === id) return;
      const stack = [...codeView.stack.slice(0, codeView.at + 1), { id }];
      set({ codeView: { stack, at: stack.length - 1 } });
    },
    codeStep: (by) => {
      const { codeView } = get();
      if (!codeView) return;
      const at = Math.min(codeView.stack.length - 1, Math.max(0, codeView.at + by));
      if (at !== codeView.at) set({ codeView: { ...codeView, at } });
    },

    setLibraryFilter: ({ excluded, hideAllLibraries }) => {
      if (excluded) writeSetting(KEYS.excluded, excluded);
      if (hideAllLibraries !== undefined) writeSetting(KEYS.hideAll, hideAllLibraries);
      redraw({ ...(excluded ? { excluded } : {}), ...(hideAllLibraries !== undefined ? { hideAllLibraries } : {}) }, null);
    },

    setFolders: (folders) => {
      writeSetting(KEYS.folders, folders);
      redraw({ folders }, null, true);
    },

    setLayoutMode: (layoutMode) => {
      writeSetting(KEYS.layoutMode, layoutMode);
      set({ layoutMode });
      if (get().visible.length) get().relayout();
    },

    relayout: () => {
      record();
      redraw({ layoutEffort: "thorough" }, null, true);
    },

    applyLayout: (graph, placed) => {
      if (get().graph === graph) set({ placed: autoPlaceSoleChildren(placed) });
    },

    dropAt: (id, to) => {
      const { placed, graph } = get();
      record();
      const moved = movedTo(placed, graph, id, to);
      if (moved) return set({ placed: autoPlaceSoleChildren(moved) });
      // Couldn't settle what it pushes: it stays alone where it was let go.
      const parent = placed.find((p) => p.element.id === id)?.element.parent ?? null;
      const origin = parent ? absoluteRect(placed, parent) : undefined;
      set({
        placed: placed.map((p) => (p.element.id === id ? { ...p, x: to.x - (origin?.x ?? 0), y: to.y - (origin?.y ?? 0) } : p)),
      });
    },

    arrange: async (id) => {
      const graph = get().graph;
      if (!graph.elements.some((e) => e.parent === id)) return;
      const inside = await layoutOffThread(graph, id, "thorough", get().layoutMode);
      if (get().graph !== graph) return;
      const res = arrangeWithin(get().placed, graph, id, inside);
      record();
      if (res) set({ placed: autoPlaceSoleChildren(res) });
      else redraw({}, null, true);
    },


    setSearchOpen: (searchOpen, searchAnchor, searchAt) => set({ searchOpen, ...(searchOpen ? { searchAnchor, searchAt } : {}) }),
    openMenu: (menu) => set({ menu }),

    requestAdd: (ids, label, anchor = null) => {
      const s = get();
      const present = new Set(s.visible);
      const drawnNow = new Set(s.graph.elements.map((e) => e.id));
      // folders aren't snapshot nodes: they count as present once drawn
      const fresh = ids.filter((id) => (isFolder(id) ? !drawnNow.has(id) : !present.has(id) && s.snapshot?.nodes[id]));
      if (!fresh.length) return;
      if (fresh.length > s.confirmAbove) {
        set({ pending: { ids: fresh, label, anchor: typeof anchor === "string" ? anchor : "" } });
        return;
      }
      get().addNodes(fresh, { anchor, fit: fresh.length > 1 });
    },
    consumeFocus: () => set({ focusId: undefined, fitIds: undefined }),
  };
});

// Selecting on the diagram (or anything else changing the selection) ends a file-tree inspection.
useExplorer.subscribe((s, prev) => {
  if (s.inspectedId && (s.selectedId !== prev.selectedId || s.snapshot !== prev.snapshot)) useExplorer.setState({ inspectedId: undefined });
});

// ---- storing the current diagram (per project) -------------------------------------------

/** Per project; a diff (base → head) keeps a diagram of its own. */
/** Which saved diagram a snapshot shows: its project, or its comparison. */
// While the render stack is shown, the place shown keeps the element whose details are open (a block,
// a badge, a link in the details…), so Back / Forward bring those details back with the place.
useExplorer.subscribe((s, prev) => {
  if (!isStackView(s.viewMode)) return;
  const id = s.inspectedId ?? s.selectedId;
  if (id === (prev.inspectedId ?? prev.selectedId) || s.stackPlace.shown === id) return;
  useExplorer.setState({ stackPlace: { ...s.stackPlace, shown: id } });
});

export const diagramKey = (s: Snapshot) => `pervidere.diagram:${s.rootDir}${isComparison(s) && s.diff ? `@${s.diff.compared.slice(0, 12)}..${s.diff.head.sha.slice(0, 12)}${s.diff.head.worktree ? "+wt" : ""}` : ""}`;

function loadDiagram(key: string): DiagramState | undefined {
  const saved = readSetting<DiagramState | null>(key, null);
  return saved && Array.isArray(saved.visible) && Array.isArray(saved.placed) ? saved : undefined;
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
let pendingSave: (() => void) | undefined;
// closing the window right after a change: store it now, not after the delay
if (typeof addEventListener === "function") addEventListener("pagehide", () => {
  clearTimeout(saveTimer);
  pendingSave?.();
});
useExplorer.subscribe((s, prev) => {
  if (!s.snapshot || (s.visible === prev.visible && s.placed === prev.placed && s.selectedId === prev.selectedId)) return;
  clearTimeout(saveTimer);
  pendingSave = () => {
    pendingSave = undefined;
    // an empty diagram isn't kept, and a project's (it starts empty) leaves the last one stored; a
    // comparison emptied starts over with its changes. A full storage just doesn't keep it
    if (s.visible.length) writeSetting(diagramKey(s.snapshot!), { visible: s.visible, placed: s.placed, selectedId: s.selectedId } satisfies DiagramState);
    else if (isComparison(s.snapshot)) writeSetting(diagramKey(s.snapshot!), undefined);
  };
  saveTimer = setTimeout(pendingSave, 300);
});

/*
 * Where the work is, asked by intent (lib/viewModel.ts): readers use these rather than `area`,
 * `panels` and `viewMode` themselves, so the model behind them can change in one place. The editor
 * is always on screen; the Diagram and the Live preview are panels beside it.
 */
type ShownState = Pick<ExplorerState, "viewMode" | "panels" | "groupViews" | "area">;
/** The editor is worked in (not a right panel): a pick or a key acts on its focused group. */
export const editorShown = (s: ShownState) => s.area === "editor";
/** Code itself is worked in: the editor's focused group shows its file in Code. */
export const codeShown = (s: ShownState) => s.area === "editor" && s.viewMode === "code";
/**
 * The diagram is the view worked in: its panel open and used last (a pick, a link, a key acts on it
 * rather than on the editor). `diagramOpen`: its panel is on screen at all.
 */
export const diagramShown = (s: ShownState) => s.panels.diagram && s.area === "diagram";
export const diagramOpen = (s: ShownState) => s.panels.diagram;
type ColumnState = Pick<ExplorerState, "room" | "sidebarWidth" | "detailsOpen" | "detailsForced" | "panelWidth" | "panels">;
/** The widths the editor area shares out now (lib/viewModel.ts `columnsOf`). */
export const columnsIn = (s: ColumnState) =>
  columnsOf({ room: s.room, sidebar: s.detailsOpen ? s.sidebarWidth : 0, dock: s.panelWidth, dockOpen: s.panels.diagram || s.panels.preview, forced: s.detailsForced });
/** Remembers the right sidebar's width, once a resize has settled. */
export const saveSidebarWidth = (width: number) => writeSetting(KEYS.sidebar, width);
/** The right sidebar is unfolded: open, and with room for it (or asked for anyway). */
export const detailsShown = (s: ColumnState) => s.detailsOpen && columnsIn(s).sidebar;
/** The live preview is on screen (its panel on the right). */
export const previewShown = (s: ShownState & { previewOut?: boolean }) => s.panels.preview || !!s.previewOut;
/** lib/viewContainers.ts fills this in: whether a full view's list is the left panel's top view, and bringing its place out when it isn't. */
export const spaceHooks = { onTop: (_view: SpaceView): boolean => true, reveal: () => {} };
/** lib/previewWindow.ts fills this in. */
export const previewWindowHooks = { show: () => {} };
/** The focused editor group's view of its file. */
export const focusedFileView = (s: ShownState): FileView => s.viewMode;
/** Puts the code itself in front: the editor worked in, its focused group in Code ("Open in Code", a file's link). */
export function showCode() {
  const st = useExplorer.getState();
  st.leavePluginSpace();
  st.setArea("editor");
  st.setFileView("code");
}
/** Puts the editor in front for a file opened (a tab, the project tree, ⌘P): the group keeps its view. */
export function showEditor() {
  const st = useExplorer.getState();
  st.leavePluginSpace();
  st.setArea("editor");
}
