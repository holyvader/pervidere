import { draftFiles, keepDraft, readDraft, serialize } from "./editorDrafts.ts";
import type { Snapshot } from "@pervidere/schema";
import { create } from "zustand";
import { useExplorer } from "../store.ts";
import { flushBuffers, markBuffer, setTabsPersisted, useCodeEditor } from "./codeEditor.ts";
import { liveRoots } from "./codeEditorSession.ts";
import { type FileBase, type FileState, session } from "./editorSession.ts";
import { keepView } from "./keepView.ts";
import { refreshProjectLabel } from "./projectLabels.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { exportPair, importPair, isAway, LAST_SNAPSHOT_KEY, onLeaveProject, type Pair, pairSnapshots, restore, type Stash, stash } from "./workspace.ts";

/*
 * Several projects in one window (F1.1): one slot per open project, kept in memory while another is
 * on screen — its diagram, undo history, selection, Code tabs with their unsaved texts
 * (CodeMirror states), and its comparison pair (lib/workspace.ts). A switch is a memory swap: no
 * fetch, no loading screen, and the view shown stays (lib/keepView.ts). The Projects panel (components/projects/ProjectsPanel.tsx) marks `order` open; `pervidere.openProjects`
 * keeps them over a reload (only the active one loads; the others come back from the cache on their
 * first visit). Not kept: selection history, the live preview page (it remounts).
 */

export interface Slot {
  rootDir: string;
  shown: Stash;
  pair?: Pair;
  editors: { files: [string, FileState][]; bases: [string, FileBase][] };
  /** A quiet read that finished while away (A4): swapped in on the way back. */
  fresh?: { snapshot: Snapshot; name: string };
  lastShown: number;
}

/** Slots kept in memory, by weight (a slot with a comparison pair weighs 2: A8). */
export const MAX_LIVE_SLOTS = 4;
/** A slot shown longer ago than this is read again quietly on return (F1.4). */
export const RETURN_READ_MS = 2000;
const KEY = "pervidere.openProjects";

const slots = new Map<string, Slot>();

interface OpenProjectsState {
  order: string[];
  active?: string;
  /** Most recently shown first (⌃Tab). */
  mru: string[];
  /** Unsaved files of each kept project (tabs show ●). */
  unsaved: Record<string, string[]>;
}

const saved = readSetting<{ order?: string[]; active?: string }>(KEY, {});
export const useOpenProjects = create<OpenProjectsState>(() => ({
  order: Array.isArray(saved.order) ? saved.order.filter((x) => typeof x === "string") : [],
  active: saved.active,
  mru: saved.active ? [saved.active] : [],
  unsaved: Object.fromEntries((Array.isArray(saved.order) ? saved.order : []).filter((root) => typeof root === "string").map((root) => [root, draftFiles(root)])),
}));
useOpenProjects.subscribe((s, p) => {
  if (s.order !== p.order || s.active !== p.active) writeSetting(KEY, s.order.length ? { order: s.order, active: s.active } : undefined);
});

export const isLive = (root: string) => slots.has(root);
liveRoots.has = isLive;
void import("./projects.ts").then(({ registerLiveCheck }) => registerLiveCheck(isLive));
export const slotOf = (root: string) => slots.get(root);

const weight = (s: Pick<Slot, "pair">) => (s.pair?.home || s.pair?.parked ? 2 : 1);

/**
 * Which slot to let go when the total weight is over `max` (A8): the least recently shown one with
 * no unsaved file whose project has no Claude turn running. Undefined when none can go.
 */
export function pickEviction(list: { rootDir: string; lastShown: number; unsaved: number; heavy?: boolean }[], max: number, busyRoots: ReadonlySet<string>): string | undefined {
  const total = list.reduce((n, s) => n + (s.heavy ? 2 : 1), 0);
  if (total <= max) return undefined;
  return list.filter((s) => !s.unsaved && !busyRoots.has(s.rootDir)).sort((a, b) => a.lastShown - b.lastShown)[0]?.rootDir;
}

/** ⌃Tab / ⌃⇧Tab: the next project in most-recently-used order (one press flips between the last two). */
export function nextProject(order: string[], mru: string[], active: string | undefined, dir: 1 | -1): string | undefined {
  if (order.length < 2) return undefined;
  const ring = [...mru.filter((r) => order.includes(r)), ...order.filter((r) => !mru.includes(r))];
  const i = Math.max(0, ring.indexOf(active ?? ""));
  return ring[(i + dir + ring.length) % ring.length];
}

/** Roots with a Claude turn running (never evicted): set by lib/threads.ts. */
export const busyRoots = { get: (): Set<string> => new Set() };

/** Every snapshot a slot or the module's pair still holds (watchAway's `kept`, A3). */
export function keptSnapshots(pairNow: (Snapshot | undefined)[]): (Snapshot | undefined)[] {
  return [...pairNow, ...[...slots.values()].flatMap((s) => [s.shown.explorer.snapshot, ...pairSnapshots(s.pair)])];
}

/** The project whose quiet re-read on return (F1.4) is on its way: it lands as `followSnapshot` does. */
let returnRead: string | undefined;

/**
 * A quiet read that lands for the project just brought back (F1.4): applied the way a quiet read
 * kept in the slot is (`fresh`, A4), so its undo history, selection and diagram stay (F1.1.a), never
 * as a newly opened snapshot. True when it was taken (App.tsx's load path).
 */
export function followReturnRead(snap: Snapshot, name: string): boolean {
  if (returnRead !== snap.rootDir) return false;
  returnRead = undefined;
  const cur = useExplorer.getState().snapshot;
  if (!cur || cur.rootDir !== snap.rootDir || isAway(cur) || isAway(snap)) return false;
  useExplorer.getState().followSnapshot(snap, name, [], false);
  writeSetting(LAST_SNAPSHOT_KEY, name);
  return true;
}

/** The project on screen goes into its slot (beforeLoad, or a switch): nothing of it is lost. */
export function leave(rootDir: string) {
  if (returnRead === rootDir) returnRead = undefined;
  void flushBuffers();
  const files = [...session.files].filter(([, f]) => f.root === rootDir);
  const keys = new Set(files.map(([, f]) => f.key));
  const bases = [...session.bases].filter(([k]) => keys.has(k));
  const shown = stash();
  const slot: Slot = { rootDir, shown, pair: exportPair(), editors: { files, bases }, lastShown: Date.now() };
  slots.set(rootDir, slot);
  for (const [k] of files) session.files.delete(k);
  for (const [k] of bases) session.bases.delete(k);
  useOpenProjects.setState((s) => ({ unsaved: { ...s.unsaved, [rootDir]: Object.keys(shown.code.dirty ?? {}) } }));
  evict();
}

function evict() {
  const list = [...slots.values()].map((s) => ({ rootDir: s.rootDir, lastShown: s.lastShown, unsaved: Object.keys(s.shown.code.dirty ?? {}).length, heavy: weight(s) === 2 }));
  const gone = pickEviction(list, MAX_LIVE_SLOTS, busyRoots.get());
  if (gone) slots.delete(gone);
  else if (list.reduce((n, s) => n + (s.heavy ? 2 : 1), 0) > MAX_LIVE_SLOTS) useExplorer.getState().notify("Too many projects in memory: save or close one", "warning");
}

/** A kept project back on screen as it was left (code state first, then the explorer's), in the view the window shows now. */
export function enter(rootDir: string): boolean {
  const slot = slots.get(rootDir);
  if (!slot) return false;
  slots.delete(rootDir);
  for (const [k, f] of slot.editors.files) session.files.set(k, f);
  for (const [k, b] of slot.editors.bases) session.bases.set(k, b);
  keepView(rootDir, () => {
    importPair(slot.pair);
    restore(slot.shown);
  });
  if (!slot.pair?.home) setTabsPersisted(true);
  // the checker's session may have closed while away: the unsaved texts go to it again
  for (const file of Object.keys(slot.shown.code.dirty ?? {})) {
    const f = slot.editors.files.find(([, x]) => x.file === file)?.[1];
    if (f) markBuffer(file, f.state.doc.toString());
  }
  const name = slot.shown.explorer.snapshotName;
  if (name && !isAway(slot.shown.explorer.snapshot)) writeSetting(LAST_SNAPSHOT_KEY, name);
  if (slot.fresh && !isAway(slot.shown.explorer.snapshot)) {
    useExplorer.setState({ snapshotName: slot.fresh.name });
    useExplorer.getState().followSnapshot(slot.fresh.snapshot, slot.fresh.name, []);
  } else if (Date.now() - slot.lastShown > RETURN_READ_MS && slot.shown.explorer.snapshot && !isAway(slot.shown.explorer.snapshot)) {
    returnRead = rootDir;
    void import("./projects.ts").then(({ read }) => read(rootDir, {}, true));
  }
  useOpenProjects.setState((s) => {
    const { [rootDir]: _, ...unsaved } = s.unsaved;
    return { unsaved };
  });
  return true;
}

/**
 * A quiet read that finished for a project kept in the background (A4): kept in its slot, never put
 * on screen. True when it was taken.
 */
export function acceptBackground(snap: Snapshot, name: string): boolean {
  const cur = useExplorer.getState().snapshot;
  const slot = slots.get(snap.rootDir);
  if (!slot || !cur || cur.rootDir === snap.rootDir || isAway(snap)) return false;
  if (isAway(slot.shown.explorer.snapshot)) {
    if (slot.pair?.home) slot.pair.home.stale = true;
  } else slot.fresh = { snapshot: snap, name };
  return true;
}

/** Switches to an open project: its slot when kept, else opened from the cache (`openView`). */
export async function switchTo(rootDir: string) {
  const cur = useExplorer.getState().snapshot?.rootDir;
  if (rootDir === cur) return;
  if (goingFolders.has(rootDir)) return useExplorer.getState().notify("This thread is being discarded", "warning");
  if (cur && slots.has(rootDir)) {
    leave(cur);
    enter(rootDir);
    return;
  }
  const { openView } = await import("./projects.ts");
  await openView(rootDir, { kind: "worktree" });
}

/** Folders being deleted with their thread (threads.ts): no longer opened from anywhere. */
export const goingFolders: { has: (dir: string) => boolean } = { has: () => false };

/** Closes a project's tab (its scripts and threads keep running on the server). */
export async function closeProject(rootDir: string) {
  const st = useOpenProjects.getState();
  for (const file of draftFiles(rootDir)) keepDraft(rootDir, file, null);
  const order = st.order.filter((r) => r !== rootDir);
  slots.delete(rootDir);
  useOpenProjects.setState((s) => {
    const { [rootDir]: _, ...unsaved } = s.unsaved;
    return { order, mru: s.mru.filter((r) => r !== rootDir), unsaved };
  });
  if (useExplorer.getState().snapshot?.rootDir !== rootDir) return;
  const left = order.filter((r) => !goingFolders.has(r));
  const to = st.mru.find((r) => left.includes(r)) ?? left[0];
  if (to) {
    // nothing of the closed one is kept: its slot isn't made
    const keepHook = leaving;
    leaving = rootDir;
    try {
      if (slots.has(to)) {
        exportPair();
        enter(to);
      } else await switchTo(to);
    } finally {
      leaving = keepHook;
    }
  } else {
    exportPair();
    useCodeEditor.setState({ dirty: {} });
    useExplorer.getState().unloadSnapshot();
    useOpenProjects.setState({ active: undefined });
  }
}
/** A project being closed: leaving it makes no slot. */
let leaving: string | undefined;

onLeaveProject((rootDir) => {
  if (rootDir === leaving) {
    exportPair();
    return;
  }
  leave(rootDir);
});

// the project on screen is the active tab (A27: derived, so ⌘O and the start keep it right)
useExplorer.subscribe((s, p) => {
  const root = s.snapshot?.rootDir;
  if (!root || root === p.snapshot?.rootDir) return;
  // its name from package.json, read again on the way in (lib/projectLabels.ts)
  void refreshProjectLabel(root);
  useOpenProjects.setState((st) => ({ unsaved: { ...st.unsaved, [root]: [] }, active: root, order: st.order.includes(root) ? st.order : [...st.order, root], mru: [root, ...st.mru.filter((r) => r !== root)] }));
});

/** How a thread's workspace tab is named (lib/threads.ts sets it: tree folder → project and thread title). */
export const workspaceLabels: { of: (root: string) => { project: string; title: string } | undefined } = { of: () => undefined };

/** Claude's state per open project for its tab (lib/threads.ts writes it): needs you ▸ working. */
export const useClaudeTabStates = create<Record<string, "needs-input" | "working" | undefined>>(() => ({}));

/** Unsaved files of a kept project, by their text (Save all for a tab that isn't on screen). */
export function unsavedTexts(rootDir: string): { file: string; text: string; base: string }[] {
  const slot = slots.get(rootDir);
  const onScreen = useExplorer.getState().snapshot?.rootDir === rootDir;
  const dirty = onScreen ? useCodeEditor.getState().dirty : (slot?.shown.code.dirty ?? Object.fromEntries(draftFiles(rootDir).map((file) => [file, true])));
  const files = onScreen ? [...session.files.values()] : (slot?.editors.files.map(([, f]) => f) ?? []);
  const bases = onScreen ? session.bases : new Map(slot?.editors.bases ?? []);
  return Object.keys(dirty).flatMap((file) => {
    const f = files.find((x) => x.root === rootDir && x.file === file && !x.state.readOnly);
    const draft = f ? { text: f.state.doc.toString(), base: bases.get(f.key)?.base ?? "" } : readDraft(rootDir, file);
    return draft ? [{ file, text: serialize(draft.text, draft.base), base: draft.base }] : [];
  });
}


export function hasUnsavedDocuments() {
  const { unsaved } = useOpenProjects.getState();
  const { root, dirty } = useCodeEditor.getState();
  return Object.keys(dirty).length > 0 || Object.entries(unsaved).some(([dir, files]) => dir !== root && files.length > 0);
}
