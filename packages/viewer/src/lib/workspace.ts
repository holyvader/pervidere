import type { Snapshot } from "@pervidere/schema";
import { create } from "zustand";
import { isComparison, sideLabel } from "./diff.ts";
import { setTabsPersisted, useCodeEditor } from "./codeEditor.ts";
import { cancelScan, isScanning } from "./scanJob.ts";
import { isMac } from "./keymap.ts";
import { writeSetting } from "./settings.ts";
import { useExplorer } from "../store.ts";

/*
 * Workspaces, so a comparison never moves you: your project (its working tree) is the home
 * workspace. Comparing a branch or pull request, or viewing a branch's newest commit, opens a
 * read-only workspace of its own over it: its own diagram, tabs, selection, history and views. The
 * home one isn't unloaded meanwhile: it's kept here as it was (the snapshot, the canvas, the undo
 * history, the Code view's tabs and unsaved edits), and Exit puts it back exactly, with no reload.
 * Its files stay followed: a change on disk while you were away is read once you're back.
 *
 * ⌃⇧G flips between the two without letting either go: the read-only workspace is parked (kept as
 * it was) while you're home, and comes back as you left it. Exit is the end of it: the parked one
 * goes too.
 *
 * Nothing here touches git: what's compared comes from commits exported to a folder of their own
 * (scanner/src/git.ts `exportCommit`), never the checkout.
 */

/** A snapshot shown in a read-only workspace: a comparison, or a branch's newest commit. */
export const isAway = (s: Pick<Snapshot, "diff" | "commit"> | undefined): boolean => !!s && (isComparison(s) || !!s.commit);

/** What of the window belongs to a workspace (everything else, like settings, is the app's). */
const EXPLORER_KEYS = [
  "snapshot",
  "snapshotName",
  "index",
  "visible",
  "selectedId",
  "selection",
  "codeView",
  "inspectedId",
  "treeView",
  "viewMode",
  "stackPlace",
  "stackPast",
  "stackFuture",
  "treeTab",
  "previewRoute",
  "tabStart",
  "graph",
  "placed",
  "past",
  "future",
  "impactOpen",
  "impactFor",
] as const;
// `root` too (A1): restored before the explorer's snapshot, so `loadProject` sees its own root and keeps the tabs and unsaved flags
const CODE_KEYS = ["root", "tabs", "active", "other", "side", "pinned", "caret", "past", "future", "closed", "diff", "dirty", "problems", "conflict", "closing", "preview", "recent"] as const;

type ExplorerState = ReturnType<typeof useExplorer.getState>;
type CodeState = ReturnType<typeof useCodeEditor.getState>;
export interface Stash {
  explorer: Pick<ExplorerState, (typeof EXPLORER_KEYS)[number]>;
  code: Pick<CodeState, (typeof CODE_KEYS)[number]>;
  /** Its files changed on disk while away: read again on the way back. */
  stale: boolean;
}

const pick = <T extends object, K extends keyof T>(o: T, keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, o[k]])) as Pick<T, K>;

let home: Stash | undefined;
/** The read-only workspace while you're home (⌃⇧G brings it back). */
let parked: Stash | undefined;

/**
 * The home workspace while away: its project folder and snapshot name (the band says what's kept);
 * `parked`: what the read-only workspace kept while home shows ("main ← feature").
 */
export const useWorkspace = create<{ home?: { rootDir: string; name?: string; branch?: string }; parked?: { label: string; compare: boolean } }>(() => ({}));

export const stash = (): Stash => ({ explorer: pick(useExplorer.getState(), EXPLORER_KEYS), code: pick(useCodeEditor.getState(), CODE_KEYS), stale: false });
export const restore = (w: Stash) => {
  useCodeEditor.setState({ ...w.code, results: undefined, peek: undefined, palette: undefined, rename: undefined });
  // the Projects panel is the app's, not a project's: a switch made from it keeps it on screen
  const keep = useExplorer.getState().treeView === "projects" ? { treeView: "projects" as const } : {};
  useExplorer.setState({ ...w.explorer, ...keep, menu: null, pending: undefined, focusId: undefined, fitIds: undefined, viewFocus: undefined });
};
/** What a read-only workspace shows, in a few words: `main ← feature`, `origin/main 1a2b3c4`. */
export function awayLabel(s: Snapshot | undefined): string {
  if (s?.diff) return `${sideLabel(s.diff.base.ref, s.diff.compared).split(" ")[0]} ← ${s.diff.head.request ? `${s.diff.head.request.provider === "github" ? "#" : "!"}${s.diff.head.request.number}` : sideLabel(s.diff.head.ref, s.diff.head.sha, s.diff.head.worktree)}`;
  if (s?.commit) return `${s.commit.ref} ${s.commit.sha.slice(0, 7)}`;
  return "";
}
const park = (w: Stash | undefined) => {
  parked = w;
  const s = w?.explorer.snapshot;
  useWorkspace.setState({ parked: w ? { label: awayLabel(s), compare: isComparison(s) } : undefined });
};

/** The home workspace's snapshot while away (what the file watcher follows). */
export const homeSnapshot = (): Snapshot | undefined => home?.explorer.snapshot;

/** Marks the home workspace's files as changed on disk (the watcher, while away). */
export const markHomeStale = () => {
  if (home) home.stale = true;
};

/**
 * Before a snapshot goes on screen (App.tsx `load`). Into a read-only workspace from home: home is
 * kept as it is, and the new one starts empty (its own tabs). Back to the same project's working
 * tree while away: home comes back (`true`: handled, don't load it over home). Another project:
 * home is let go.
 */
export function beforeLoad(next: Snapshot, name: string): boolean {
  const st = useExplorer.getState();
  const cur = st.snapshot;
  // another project: the one on screen keeps everything in its slot (lib/openProjects.ts, A27)
  if (cur && cur.rootDir !== next.rootDir && leaveHook) {
    leaveHook(cur.rootDir);
    return false;
  }
  if (isAway(next)) {
    // a new comparison of this project replaces the one kept for ⌃⇧G (another project's stays in its slot)
    if (parked && parked.explorer.snapshot?.rootDir === next.rootDir) park(undefined);
    if (!home && cur && !isAway(cur) && cur.rootDir === next.rootDir) enter();
    else if (home && home.explorer.snapshot?.rootDir !== next.rootDir) drop();
    return false;
  }
  if (parked && parked.explorer.snapshot?.rootDir !== next.rootDir) park(undefined);
  if (!home) return false;
  if (home.explorer.snapshot?.rootDir !== next.rootDir) {
    drop();
    return false;
  }
  exitWorkspace(next, name);
  return true;
}

/** The comparison pair of the project on screen (home and parked), carried by its slot (lib/openProjects.ts). */
export interface Pair {
  home?: Stash;
  parked?: Stash;
  info: ReturnType<typeof useWorkspace.getState>;
}
/** Takes the pair out (the module is left empty, tabs persisted again). */
export function exportPair(): Pair {
  const pair = { home, parked, info: useWorkspace.getState() };
  home = undefined;
  parked = undefined;
  setTabsPersisted(true);
  useWorkspace.setState({ home: undefined, parked: undefined });
  return pair;
}
/** Puts a slot's pair back (before its shown workspace is restored). */
export function importPair(p: Pair | undefined) {
  home = p?.home;
  parked = p?.parked;
  useWorkspace.setState({ home: p?.info.home, parked: p?.info.parked });
  setTabsPersisted(!home);
}
/** The kept home's snapshot of a pair (what the slot still holds). */
export const pairSnapshots = (p: Pair | undefined) => [p?.home?.explorer.snapshot, p?.parked?.explorer.snapshot];

let leaveHook: ((rootDir: string) => void) | undefined;
/** lib/openProjects.ts: what to do with the project on screen when another one loads. */
export const onLeaveProject = (fn: (rootDir: string) => void) => {
  leaveHook = fn;
};

function enter() {
  goAway();
  // the read-only workspace's Code view starts with no tabs (and doesn't write over home's saved ones)
  setTabsPersisted(false);
  useCodeEditor.setState({ tabs: [], active: undefined, other: undefined, side: "left", pinned: [], caret: {}, past: [], future: [], closed: [], diff: {}, dirty: {}, problems: {}, conflict: undefined, closing: undefined, results: undefined, peek: undefined, palette: undefined, rename: undefined, preview: {}, recent: [] });
}

/** Home is kept as it is; the read-only workspace's tabs aren't saved over home's. */
function goAway() {
  const st = useExplorer.getState();
  home = stash();
  useWorkspace.setState({ home: { rootDir: st.snapshot!.rootDir, name: st.snapshotName, branch: undefined } });
  setTabsPersisted(false);
}

function drop() {
  home = undefined;
  park(undefined);
  setTabsPersisted(true);
  useWorkspace.setState({ home: undefined });
}

/** Home on screen again: what it last read is what opens next time, and what changed while away is read. */
function backHome(h: Stash, fresh?: Snapshot, freshName?: string) {
  restore(h);
  if (h.explorer.snapshotName) writeSetting(LAST_SNAPSHOT_KEY, h.explorer.snapshotName);
  if (fresh && freshName && freshName !== h.explorer.snapshotName) {
    useExplorer.setState({ snapshotName: freshName });
    useExplorer.getState().followSnapshot(fresh, freshName, []);
  } else if (h.stale && h.explorer.snapshot) void import("./projects.ts").then(({ read }) => read(h.explorer.snapshot!.rootDir, {}, true));
}

/** The kept read-only workspace's snapshot while home shows. */
export const parkedSnapshot = (): Snapshot | undefined => parked?.explorer.snapshot;

/** Lets the kept read-only workspace go (the status bar chip's ×). */
export const dropParked = () => park(undefined);

/** ⌃⇧G, as the menus show it. */
export const FLIP_KEY = isMac ? "⌃⇧G" : "Ctrl+Shift+G";

/** Whether ⌃⇧G has somewhere to go: a read-only workspace on screen, or one kept while home shows. */
export const canFlip = () => !!parked || isAway(useExplorer.getState().snapshot);

/**
 * ⌃⇧G: between the project and the comparison (or branch view), neither let go. Away: the read-only
 * workspace is parked as it is and home comes back. Home: the parked one comes back as it was left.
 * Opened straight into a comparison (no home kept): the comparison is parked and the project's
 * working tree read. False when there's nothing to flip to.
 */
export function flipWorkspace(): boolean {
  const st = useExplorer.getState();
  if (home) {
    const h = home;
    if (isScanning(st.scan) && st.scan?.path === h.explorer.snapshot?.rootDir) cancelScan();
    const away = stash();
    home = undefined;
    setTabsPersisted(true);
    useWorkspace.setState({ home: undefined });
    park(away);
    backHome(h);
    return true;
  }
  if (parked) {
    const p = parked;
    park(undefined);
    goAway();
    restore(p);
    return true;
  }
  if (st.snapshot && isAway(st.snapshot)) {
    const dir = st.snapshot.rootDir;
    park(stash());
    void import("./projects.ts").then(({ openView }) => openView(dir, { kind: "worktree" }));
    return true;
  }
  return false;
}

/**
 * Leaves the read-only workspace: the project comes back exactly as it was left (no reload). A
 * comparison still being read is stopped first. `fresh`: a newer snapshot of the project to swap in
 * (its diagram, selection and history kept).
 */
export function exitWorkspace(fresh?: Snapshot, freshName?: string) {
  const h = home;
  if (!h) return;
  const st = useExplorer.getState();
  if (isScanning(st.scan) && st.scan?.path === h.explorer.snapshot?.rootDir) cancelScan();
  drop();
  backHome(h, fresh, freshName);
}

/** Whether a read-only workspace is open over the project (Exit has somewhere to go). */
export const canExit = () => !!home;

/** The snapshot opened last (App.tsx): a read-only workspace never becomes what opens next time. */
export const LAST_SNAPSHOT_KEY = "pervidere.lastSnapshot";
