import type { KeyLevel } from "./keyLevels.ts";
import { draftFiles, keepDraft, readDraft } from "./editorDrafts.ts";
import { opensInCode, projectFile } from "./codeFiles.ts";
import type { GraphNode, NodeId, Snapshot } from "@pervidere/schema";
import { create } from "zustand";
import type { GraphIndex } from "../graph/relations.ts";
import { nodesOfFile } from "../graph/byFile.ts";
import { pinsToTabs } from "./fileViews.ts";
import { showEditor, useExplorer } from "../store.ts";
import { type CodeLocation, type CodeProblem, fetchCodeNav as askCodeNav, fetchRename, type RenamePlan, saveCode, type SearchOptions, searchInFiles, sendBuffer } from "./api.ts";
import { codeLinks } from "./codeLinks.ts";
import { changeOf, isComparison, sourceOf } from "./diff.ts";
import { editorPrefs, useEditorPrefs } from "./editorPrefs.ts";
import { checkServer, isUnreachable, onServerBack } from "./serverLink.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { textHash } from "./textHash.ts";

/*
 * The Code view (View menu → Code): the project's files in editor tabs, with an IDE's moves —
 * go to declaration and find usages. TypeScript's checker answers them on the working tree
 * (`/api/code/*`, scanner/src/codeNav.ts); a commit or a comparison's older side falls back to the
 * snapshot's relations (names the scanner resolved, "Used by"), marked as approximate.
 * Tabs (and the one shown) are kept per project (`pervidere.codeTabs:<rootDir>`); Back / Forward walk the
 * places jumped from and to (⌘[ / ⌘], the bar's arrows).
 */

/** A place in a file: 1-based line, 0-based columns (a name's span when known). */
export interface CodePos {
  file: string;
  line: number;
  col?: number;
  endCol?: number;
  symbolCol?: number;
  /** The name there, when the caret is on one. */
  name?: string;
  /** Back / Forward steps only (R2): the element the details showed at that step, shown again on the way back. */
  shown?: string;
}

export interface CodeResults {
  kind: "usages" | "declarations" | "types" | "implementations" | "search" | "problems";
  name: string;
  /** Where it was asked from (not listed as a usage target to jump to first). */
  from: CodePos;
  locations?: CodeLocation[];
  error?: string;
  /** From the snapshot's relations, not the checker: lines may be the element's, not the name's. */
  approximate?: boolean;
  /** Find in files: the options searched with; more matches than listed. */
  search?: SearchOptions;
  truncated?: boolean;
  /** Find in files: counts the times it was asked for with a query (⇧⌘F on a selection): the field takes it. */
  asked?: number;
}

/** Peek declaration: the declaration's code shown under a line of the file, without leaving it. */
export interface CodePeek {
  file: string;
  line: number;
  name: string;
  target: CodeLocation;
}

interface CodeEditorState {
  root?: string;
  tabs: string[];
  active?: string;
  /** The caret (the name clicked) in each open file. */
  caret: Record<string, CodePos>;
  /** The lines selected in an open file (none: only a caret). They go with a message to Claude (lib/pointed.ts). */
  picked: Record<string, [number, number]>;
  /** In an open YAML or JSON file: the keys and list items around the caret (lib/keyLevels.ts). */
  levels: Record<string, KeyLevel[]>;
  /** Bumped on each jump: the editor scrolls the caret's line into view. */
  reveal: number;
  eol?: "LF" | "CRLF";
  /** Which group a jump was for, when it was made there with the focus handed back after (`inCodeBeside`). */
  revealIn?: { side: GroupSide; n: number };
  /** The jump (`reveal`) that leaves the focus where it is: a click in the tree or a result list. */
  quietReveal?: number;
  past: CodePos[];
  future: CodePos[];
  results?: CodeResults;
  /** A request running (go to declaration / usages). */
  busy?: string;
  /** Tabs closed, the last last (⇧⌘T opens it again). */
  closed: string[];
  /** The quick pickers over the code: a file (⌘P), a line (⌃G), a symbol in the file (⇧⌘O). */
  palette?: "files" | "line" | "symbols" | "project" | "commands" | "recent";
  peek?: CodePeek;
  /** The problems of each file shown (TypeScript's errors and warnings), by file. */
  problems: Record<string, CodeProblem[]>;
  /** Rename (F2 / ⇧F6): the name, where, and what renaming it would change. */
  rename?: { pos: CodePos; name: string; to: string; plan?: RenamePlan; busy?: boolean };
  /** Bumped after files were written here: the code shown is read again. */
  written: number;
  /** Files with unsaved changes (● on their tab). */
  dirty: Record<string, true>;
  /** Disk revision must be reviewed before replacing it. */
  conflict?: string;
  /** Explicit close decision pending for the focused group. */
  closing?: string;
  /**
   * Split editor (⌘\): the other group's tabs. `tabs` / `active` are always the focused group's
   * (every move acts there); `side` is where the focused group sits. Focusing the other one swaps them.
   */
  other?: { tabs: string[]; active?: string };
  side: "left" | "right";
  /** Pinned tabs (a tab's "Pin tab"): first in their group, kept by Close others / to the right / all / saved. */
  pinned: string[];
  /**
   * The preview tab of each group (VS Code's, italic): a file opened by a single click in a list,
   * replaced by the next one. Editing it, a double-click on it, pinning or moving it keeps it.
   */
  preview: Partial<Record<GroupSide, string>>;
  /** The files shown lately, the last first (⌘E), per project. */
  recent: string[];
  /** Tabs shown as a diff against HEAD (or the base branch: the Changes view's choice), editable. */
  diff: Record<string, true>;
  /** A diff just asked for: once it's drawn, the caret goes to the first change from `line` on (`inSight`: unless one is on screen). */
  diffGo?: { file: string; line: number; inSight?: boolean };
}

export type GroupSide = "left" | "right";

/** A group's tabs and the one shown, by where it sits. */
export function groupAt(s: Pick<CodeEditorState, "tabs" | "active" | "other" | "side">, side: GroupSide): { tabs: string[]; active?: string } | undefined {
  if (side === s.side) return { tabs: s.tabs, active: s.active };
  return s.other;
}

/** Whether a file is open in a tab of either group. */
export const isOpen = (s: Pick<CodeEditorState, "tabs" | "other">, file: string) => s.tabs.includes(file) || !!s.other?.tabs.includes(file);

const MOD_KEY = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl+";
const baseName = (file: string) => file.slice(file.lastIndexOf("/") + 1);

/*
 * Unsaved text: the editor reports each file's text while it differs from the disk's (`markBuffer`);
 * it goes to the server a moment later (or at once before a question: `flushBuffers`), so problems,
 * completions and every move answer on what is on screen. ⌘S writes it (`saveBuffer`).
 */
const pending = new Map<string, string | null>();
let syncTimer: ReturnType<typeof setTimeout> | undefined;
let syncing: Promise<unknown> = Promise.resolve();

/** A file's text now differs from the disk's (`text`), or matches it again (`null`). */
export function markBuffer(file: string, text: string | null, base?: string) {
  const s = useCodeEditor.getState();
  const dirty = text !== null;
  if (s.root && (!dirty || base !== undefined)) keepDraft(s.root, file, dirty ? { text, base: base! } : null);
  if (s.closing === file || (!dirty && s.conflict === file)) useCodeEditor.setState({ closing: undefined, ...(!dirty && s.conflict === file ? { conflict: undefined } : {}) });
  if (!!s.dirty[file] !== dirty) {
    const { [file]: _, ...rest } = s.dirty;
    if (dirty) keepTab(file);
    useCodeEditor.setState({ dirty: dirty ? { ...rest, [file]: true } : rest });
  }
  if (!dirty && !s.dirty[file] && !pending.has(file)) return;
  pending.set(file, text);
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => void flushBuffers(), 150);
}

/** Sends the texts not sent yet; resolves once the server has every one. */
export function flushBuffers(): Promise<unknown> {
  clearTimeout(syncTimer);
  const root = useCodeEditor.getState().root;
  if (pending.size && root) {
    const batch = [...pending];
    pending.clear();
    syncing = syncing.then(() => Promise.all(batch.map(([f, t]) => sendBuffer(root, f, t).catch(() => {}))));
  }
  return syncing;
}

/** Writes a file by name whichever editor has it (lib/codeEditorSession.ts, which knows the texts). */
export const autoSaver: { save?: (file: string) => Promise<boolean> } = {};

/** A tab closed (or its changes dropped): the disk's text again. */
function discardBuffer(file: string) {
  if (useCodeEditor.getState().dirty[file]) markBuffer(file, null);
}

/** Told of each file saved here (⌘S): the Tests workspace reads its tests again (D13: results from before the save are stale). */
export const saveWatchers = new Set<(file: string) => void>();

/** Saves that never reached the server: made again, with the text as it is then, once it answers. */
const waitingSaves = new Map<string, { root: string; file: string }>();
let savingAgain = false;
async function saveWaiting() {
  if (savingAgain) return;
  savingAgain = true;
  try {
    for (const [key, w] of [...waitingSaves]) {
      // another project's: its text is kept, and it's saved when the server comes back with that one open
      if (w.root !== useCodeEditor.getState().root) continue;
      waitingSaves.delete(key);
      await autoSaver.save?.(w.file);
    }
  } finally {
    savingAgain = false;
  }
}
onServerBack(() => void saveWaiting());

export async function saveBuffer(file: string, text: string, base: string): Promise<boolean> {
  const st = useExplorer.getState();
  const s = useCodeEditor.getState();
  if (!st.snapshot || !s.root) return false;

  const waitKey = `${s.root}\0${file}`;
  const r = await saveCode(s.root, file, text, textHash(base)).catch((e: Error) => ({ saved: false, error: e.message, conflict: false, unreachable: isUnreachable(e) }));
  if ("unreachable" in r && r.unreachable && !savingAgain) {
    const told = waitingSaves.has(waitKey);
    waitingSaves.set(waitKey, { root: s.root, file });
    // (a request lost while the server is fine: again at once)
    void checkServer().then((up) => (up ? saveWaiting() : undefined));
    if (!told) st.notify(`${baseName(file)} is saved as soon as the app's server answers`, "warning");
    return false;
  }
  waitingSaves.delete(waitKey);
  if (useCodeEditor.getState().root !== s.root) return r.saved;
  if (r.conflict) {
    useCodeEditor.setState({ conflict: file });
    return false;
  }
  if (!r.saved) {
    st.notify(`Couldn't save \`${baseName(file)}\`: ${r.error ?? "unknown error"}`, "failed");
    return false;
  }
  if (useCodeEditor.getState().conflict === file) useCodeEditor.setState({ conflict: undefined });
  for (const w of saveWatchers) w(file);
  if (!st.watchFiles && !isComparison(st.snapshot)) {
    const { read } = await import("./projects.ts");
    void read(st.snapshot.rootDir, {}, true);
  }
  return true;
}

/** The checker's moves answer on the unsaved text: it's sent first. */
const fetchCodeNav: typeof askCodeNav = async (...args) => {
  await flushBuffers();
  return askCodeNav(...args);
};

const tabsKey = (root: string) => `pervidere.codeTabs:${root}`;
const HISTORY_MAX = 100;

export const useCodeEditor = create<CodeEditorState>(() => ({ tabs: [], levels: {}, caret: {}, picked: {}, reveal: 0, past: [], future: [], closed: [], problems: {}, written: 0, dirty: {}, side: "left", pinned: [], diff: {}, preview: {}, recent: [] }));

let tabsPersisted = true;
/** Off while a read-only workspace (a comparison) is open: its tabs aren't the project's saved ones (lib/workspace.ts). */
export function setTabsPersisted(on: boolean) {
  tabsPersisted = on;
}

function persist() {
  if (!tabsPersisted) return;
  const { root, tabs, active, other, side, pinned, preview } = useCodeEditor.getState();
  if (root) writeSetting(tabsKey(root), { tabs, active, other, side, pinned, preview });
}

/** The project's tabs, read when another project is open. */
function loadProject(root: string | undefined) {
  if (useCodeEditor.getState().root === root) return;
  pending.clear();
  const saved = root ? readSetting<{ tabs?: string[]; active?: string; other?: { tabs?: string[]; active?: string }; side?: GroupSide; pinned?: string[]; preview?: Partial<Record<GroupSide, unknown>> }>(tabsKey(root), {}) : {};
  // saved by an older version, or by hand: only files inside the project (relative), once each
  const strings = (v: unknown) => (Array.isArray(v) ? [...new Set(v.map((t) => projectFile(root, t)).filter((t): t is string => !!t))] : []);
  if (saved.active) saved.active = projectFile(root, saved.active);
  if (saved.other?.active) saved.other.active = projectFile(root, saved.other.active);
  let tabs = strings(saved.tabs);
  // the render tree's pinned starts (before per-file views) become file tabs, once
  const ex = useExplorer.getState();
  const pins = root ? ex.treePins[root] : undefined;
  if (root && pins?.length && ex.snapshot?.rootDir === root) {
    tabs = pinsToTabs(ex.snapshot, pins, tabs);
    for (const id of pins) ex.unpinTreeStart(root, id);
  }
  const otherTabs = strings(saved.other?.tabs);
  const drafts = root && ex.snapshot && checkerAnswers(ex.snapshot) ? strings(draftFiles(root)) : [];
  for (const file of drafts) if (!tabs.includes(file) && !otherTabs.includes(file)) tabs.push(file);
  const other = tabs.length && otherTabs.length ? { tabs: otherTabs, active: otherTabs.includes(saved.other?.active ?? "") ? saved.other!.active : otherTabs[0] } : undefined;
  useCodeEditor.setState({ root, tabs, active: tabs.includes(saved.active ?? "") ? saved.active : tabs[0], other, side: other && saved.side === "right" ? "right" : "left", levels: {}, caret: {}, picked: {}, past: [], future: [], results: undefined, busy: undefined, closed: [], palette: undefined, peek: undefined, problems: {}, rename: undefined, dirty: Object.fromEntries(drafts.map((file) => [file, true as const])), conflict: undefined, closing: undefined, pinned: strings(saved.pinned), diff: {}, diffGo: undefined, preview: { left: projectFile(root, saved.preview?.left), right: projectFile(root, saved.preview?.right) }, recent: root ? strings(readSetting<unknown>(recentKey(root), [])) : [] });
  if (root) for (const file of drafts) {
    keepTab(file);
    markBuffer(file, readDraft(root, file)!.text);
  }
}

const recentKey = (root: string) => `pervidere.recentFiles:${root}`;
const RECENT_MAX = 50;
// every file shown goes first in the recent ones (⌘E); a comparison's tabs aren't the project's
useCodeEditor.subscribe((s, prev) => {
  if (s.closing && (s.side !== prev.side || s.active !== prev.active)) useCodeEditor.setState({ closing: undefined });
  if (!s.active || !s.root || (s.active === prev.active && s.root === prev.root) || s.recent[0] === s.active) return;
  const recent = [s.active, ...s.recent.filter((f) => f !== s.active)].slice(0, RECENT_MAX);
  useCodeEditor.setState({ recent });
  if (tabsPersisted) writeSetting(recentKey(s.root), recent);
});

// Settings → Editor → Preview tabs turned off: the preview tab open stays, as a normal one
useEditorPrefs.subscribe((p, prev) => {
  if (p.previewTabs || !prev.previewTabs) return;
  useCodeEditor.setState({ preview: {} });
  persist();
});

/** A preview tab becomes a normal one (edited, double-clicked, pinned, moved). */
export function keepTab(file: string) {
  const { preview } = useCodeEditor.getState();
  if (preview.left !== file && preview.right !== file) return;
  useCodeEditor.setState({ preview: { left: preview.left === file ? undefined : preview.left, right: preview.right === file ? undefined : preview.right } });
  persist();
}

export const here = (): CodePos | undefined => {
  const { active, caret } = useCodeEditor.getState();
  return active ? (caret[active] ?? { file: active, line: 1 }) : undefined;
};

/*
 * The details at each Back / Forward step (R2, Bart 2026-12-21: "Back to the previous file doesn't show
 * its details"). A jump records the element the details showed before it: the one shown before the
 * current task (a click that shows another element's details and opens its file in one go records the
 * old one, whichever it does first). Back / Forward show that element again.
 */
const detailsId = () => {
  const s = useExplorer.getState();
  return s.inspectedId ?? s.selectedId;
};
let shownNow = detailsId();
let shownBefore = shownNow;
useExplorer.subscribe(() => {
  const id = detailsId();
  if (id === shownNow) return;
  shownNow = id;
  queueMicrotask(() => {
    shownBefore = shownNow;
  });
});

/** The place left by a jump, with the details it showed (`now`: as on screen, for Back / Forward themselves). */
function stepFrom(now = false): CodePos | undefined {
  const at = here();
  if (!at) return undefined;
  const { shown: _, ...pos } = at;
  const shown = now ? shownNow : shownBefore;
  return shown ? { ...pos, shown } : pos;
}

/** A step's element in the details again (selected when it's drawn, else inspected); gone elements are left. */
export function restoreShown(id: string | undefined) {
  if (!id) return;
  // what that step showed, not the file it's in (`followOpenFile`)
  stepRestored = true;
  queueMicrotask(() => queueMicrotask(() => (stepRestored = false)));
  const st = useExplorer.getState();
  if ((st.inspectedId ?? st.selectedId) === id) return;
  if (!st.snapshot?.nodes[id] && !id.startsWith("dir:")) return;
  if (st.graph.elements.some((e) => e.id === id)) {
    st.inspect(undefined);
    st.select(id);
  } else {
    st.select(undefined);
    st.inspect(id);
  }
}

let stepRestored = false;

export interface OpenOptions {
  preview?: boolean;
  keepFocus?: boolean;
}

/**
 * Opens a file in a tab (a new one after the one shown) and puts the caret there; a step Back returns
 * from. `preview`: opened by a single click in a list (the tree, a search hit): it takes the group's
 * preview tab's place, unless Settings → Editor turned those off. `keepFocus`: the keys stay where they
 * are (the tree, a result list), not in the code.
 */
export function openCode(at: CodePos, record = true, { preview = false, keepFocus = false }: OpenOptions = {}) {
  // opening a file from anywhere leaves the plugin workspace (design §18)
  useExplorer.getState().leavePluginSpace();
  const s = useCodeEditor.getState();
  // a tab is a file inside the project, relative to its root (what every /api/code call takes)
  const file = projectFile(s.root ?? useExplorer.getState().snapshot?.rootDir, at.file);
  if (!file) return void useExplorer.getState().notify(`${at.file} is outside the project: the Code view opens the project's own files`, "warning");
  const { shown: _shown, ...plain } = at;
  const pos = file === at.file ? plain : { ...plain, file };
  const from = stepFrom();
  const asPreview = preview && editorPrefs().previewTabs;
  const old = s.preview[s.side];
  // the preview tab replaced: only one with nothing to lose
  const replaced = asPreview && old && old !== pos.file && !s.tabs.includes(pos.file) && s.tabs.includes(old) && !s.dirty[old] && !s.pinned.includes(old) ? old : undefined;
  const after = s.active ? s.tabs.indexOf(s.active) + 1 : s.tabs.length;
  const tabs = s.tabs.includes(pos.file) ? s.tabs : replaced ? s.tabs.map((t) => (t === replaced ? pos.file : t)) : [...s.tabs.slice(0, after), pos.file, ...s.tabs.slice(after)];
  // a file opened for good stops being the preview; one already open for good stays so
  const previewNow = !s.tabs.includes(pos.file) ? (asPreview ? pos.file : old === pos.file ? undefined : old) : old === pos.file && !preview && record && s.active !== pos.file ? undefined : old;
  const same = from && from.file === pos.file && from.line === pos.line && from.col === pos.col;
  useCodeEditor.setState({
    tabs,
    active: pos.file,
    preview: { ...s.preview, [s.side]: previewNow },
    caret: { ...s.caret, [pos.file]: pos },
    reveal: s.reveal + 1,
    revealIn: { side: s.side, n: s.reveal + 1 },
    quietReveal: keepFocus ? s.reveal + 1 : undefined,
    ...(record && from && !same ? { past: [...s.past, from].slice(-HISTORY_MAX), future: [] } : {}),
  });
  persist();
}

/** A tab shown as a diff against what the Changes view compares with (HEAD by default), or as plain code again. */
export function setTabDiff(file: string, on: boolean) {
  const { [file]: _, ...rest } = useCodeEditor.getState().diff;
  useCodeEditor.setState({ diff: on ? { ...rest, [file]: true } : rest, diffGo: undefined });
}

/** The diff of the file shown in a group, in the view it is in: Code with a change on screen, or its tree with the changes in it (contract IDE-134). */
export function showDiffHere(file: string, side: GroupSide) {
  focusGroup(side);
  setTabDiff(file, true);
  useCodeEditor.setState({ diffGo: { file, line: useCodeEditor.getState().caret[file]?.line ?? 1, inSight: true } });
}

/** Shows a tab already open, where its caret was (not a history step). */
/** Told of each tab picked, the one already shown too (the Welcome tab gives way: lib/welcome.ts). */
export const tabShown = new Set<() => void>();

export function showTab(file: string) {
  for (const f of tabShown) f();
  const s = useCodeEditor.getState();
  if (s.active === file) return;
  const from = stepFrom();
  useCodeEditor.setState({ active: file, reveal: s.reveal + 1, ...(from ? { past: [...s.past, from].slice(-HISTORY_MAX), future: [] } : {}) });
  persist();
}

export function closeTab(file: string) {
  finishClose(file, false);
}

export function discardTab(file: string) {
  if (useCodeEditor.getState().closing === file) finishClose(file, true);
}

function finishClose(file: string, discard: boolean) {
  const s = useCodeEditor.getState();
  const at = s.tabs.indexOf(file);
  if (at < 0) return;
  const elsewhere = !!s.other?.tabs.includes(file);
  if (s.dirty[file] && !discard && !elsewhere) {
    if (editorPrefs().autoSave !== "off" && autoSaver.save) {
      void autoSaver.save(file).then((saved) => {
        const now = useCodeEditor.getState();
        if (now.root !== s.root || now.side !== s.side || !now.tabs.includes(file)) return;
        if (saved && !now.dirty[file]) closeTab(file);
        else if (!now.conflict) useCodeEditor.setState({ closing: file });
      });
    } else useCodeEditor.setState({ closing: file });
    return;
  }
  if (!elsewhere) discardBuffer(file);
  const tabs = s.tabs.filter((t) => t !== file);
  const active = s.active === file ? (tabs[at] ?? tabs[at - 1]) : s.active;
  const { [file]: _, ...rest } = s.caret;
  const caret = elsewhere ? s.caret : rest;
  const pinned = elsewhere ? s.pinned : s.pinned.filter((t) => t !== file);
  const { [file]: _d, ...undiffed } = s.diff;
  const diff = elsewhere ? s.diff : undiffed;
  useCodeEditor.setState({ tabs, active, caret, pinned, diff, closing: undefined, reveal: s.reveal + 1, closed: [...s.closed.filter((c) => c !== file), file].slice(-HISTORY_MAX) });
  if (!tabs.length && s.other) closeGroup();
  persist();
}

/** Focuses the group at `side` (the other one's tabs become `tabs`): a click or the focus in it. */
export function focusGroup(side: GroupSide) {
  const s = useCodeEditor.getState();
  if (s.side === side || !s.other) return;
  useCodeEditor.setState({ tabs: s.other.tabs, active: s.other.active, other: { tabs: s.tabs, active: s.active }, side });
  persist();
}

/**
 * Split editor (⌘\, a tab's "Split right"): the file (the one shown) in a group of its own beside;
 * already split, it opens in the other group. The focus goes there.
 */
export function splitEditor(file = useCodeEditor.getState().active) {
  const s = useCodeEditor.getState();
  if (!file) return;
  if (s.other) {
    focusGroup(s.side === "left" ? "right" : "left");
    const target = useCodeEditor.getState();
    useCodeEditor.setState({ tabs: target.tabs.includes(file) ? target.tabs : [...target.tabs, file], active: file, reveal: target.reveal + 1 });
    persist();
    return;
  }
  // the new group starts in the view of the group it split from (each remembers its own from then on)
  const ex = useExplorer.getState();
  ex.setFileView(ex.groupViews[s.side], "right");
  useCodeEditor.setState({ other: { tabs: s.tabs, active: s.active }, tabs: [file], active: file, side: "right", reveal: s.reveal + 1 });
  persist();
}

/** Moves a tab of the focused group to the other one (split first when there's one group). */
export function moveToOtherGroup(file: string) {
  const s = useCodeEditor.getState();
  if (!s.tabs.includes(file)) return;
  if (!s.other && s.tabs.length < 2) return;
  const from = s.side;
  keepTab(file);
  splitEditor(file);
  // back in the group it came from: closed there (it's open in the other one: nothing discarded)
  focusGroup(from);
  closeTab(file);
  focusGroup(from === "left" ? "right" : "left");
}

/** Closes the focused group: its tabs not open in the other one move there (a tab's changes are never dropped). */
/** A file deleted: its tabs go from both groups, unsaved changes and all (nothing is left to save to). */
export function dropFile(file: string) {
  discardBuffer(file);
  const s = useCodeEditor.getState();
  const drop = (tabs: string[], active: string | undefined) => {
    const at = tabs.indexOf(file);
    const left = tabs.filter((t) => t !== file);
    return { tabs: left, active: active === file ? (left[at] ?? left[at - 1]) : active };
  };
  if (!s.tabs.includes(file) && !s.other?.tabs.includes(file)) return;
  const here = drop(s.tabs, s.active);
  const other = s.other && drop(s.other.tabs, s.other.active);
  const { [file]: _, ...caret } = s.caret;
  useCodeEditor.setState({ ...here, other, caret, reveal: s.reveal + 1 });
  // a group left empty: the other one is all there is
  if (other && !other.tabs.length) useCodeEditor.setState({ other: undefined, side: "left" });
  else if (other && !here.tabs.length) closeGroup();
  persist();
}

export function closeGroup() {
  const s = useCodeEditor.getState();
  if (!s.other) return;
  const moved = s.tabs.filter((t) => !s.other!.tabs.includes(t) && s.dirty[t]);
  const gone = s.tabs.filter((t) => !s.other!.tabs.includes(t) && !s.dirty[t]);
  const caret = Object.fromEntries(Object.entries(s.caret).filter(([f]) => !gone.includes(f)));
  // the group left takes its view to the left, where the one group sits
  const ex = useExplorer.getState();
  ex.setFileView(ex.groupViews[s.side === "left" ? "right" : "left"], "left");
  useCodeEditor.setState({ tabs: [...s.other.tabs, ...moved], active: s.other.active ?? moved[0], other: undefined, side: "left", preview: { left: s.preview[s.side === "left" ? "right" : "left"] }, caret, reveal: s.reveal + 1 });
  persist();
}

/** Closes the tabs `keep` says no to; the one shown moves to `file` when it goes. */
function closeWhere(file: string, keep: (t: string, i: number) => boolean) {
  const s = useCodeEditor.getState();
  // tabs with unsaved changes stay open
  const tabs = s.tabs.filter((t, i) => keep(t, i) || s.dirty[t] || s.pinned.includes(t));
  const kept = s.tabs.filter((t, i) => !keep(t, i) && s.dirty[t] && !s.pinned.includes(t)).length;
  if (kept) useExplorer.getState().notify(`Kept ${kept} ${kept === 1 ? "tab" : "tabs"} with unsaved changes open`, "info");
  const gone = s.tabs.filter((t) => !tabs.includes(t));
  const caret = Object.fromEntries(Object.entries(s.caret).filter(([f]) => tabs.includes(f) || s.other?.tabs.includes(f)));
  const active = s.active && tabs.includes(s.active) ? s.active : tabs.includes(file) ? file : tabs.at(-1);
  for (const g of gone) if (!s.other?.tabs.includes(g)) discardBuffer(g);
  useCodeEditor.setState({ tabs, active, caret, reveal: s.reveal + 1, closed: [...s.closed.filter((c) => !gone.includes(c)), ...gone].slice(-HISTORY_MAX) });
  if (!tabs.length && s.other) closeGroup();
  persist();
}

/** The tab before / after the one shown, round the ends (⇧⌘[ / ⇧⌘]). */
export function stepTab(by: 1 | -1) {
  const { tabs, active } = useCodeEditor.getState();
  if (tabs.length < 2 || !active) return;
  showTab(tabs[(tabs.indexOf(active) + by + tabs.length) % tabs.length]!);
}

export const closeOtherTabs = (file: string) => closeWhere(file, (t) => t === file);
export const closeTabsToTheRight = (file: string) => closeWhere(file, (_t, i) => i <= useCodeEditor.getState().tabs.indexOf(file));
export const closeAllTabs = () => closeWhere("", () => false);
/** Every tab without unsaved changes (VS Code's Close Saved); pinned ones stay. */
export const closeSavedTabs = () => closeWhere("", (t) => !!useCodeEditor.getState().dirty[t]);

/** Pins a tab (moved after the other pinned ones, first in the group) or unpins it. */
export function togglePinTab(file: string) {
  const s = useCodeEditor.getState();
  keepTab(file);
  const pinned = s.pinned.includes(file) ? s.pinned.filter((t) => t !== file) : [...s.pinned, file];
  const order = (tabs: string[]) => [...tabs.filter((t) => pinned.includes(t)).sort((a, b) => pinned.indexOf(a) - pinned.indexOf(b)), ...tabs.filter((t) => !pinned.includes(t))];
  useCodeEditor.setState({ pinned, tabs: order(s.tabs), other: s.other && { ...s.other, tabs: order(s.other.tabs) } });
  persist();
}

/** The tab closed last, open again (where its caret was is forgotten: from the top). */
export function reopenClosedTab() {
  const s = useCodeEditor.getState();
  const file = s.closed.at(-1);
  if (!file) return;
  useCodeEditor.setState({ closed: s.closed.slice(0, -1) });
  openCode({ file, line: 1 });
}

export const openPalette = (palette: CodeEditorState["palette"]) => useCodeEditor.setState({ palette });

/** The caret moved inside the file shown (a click): no history step. */
/** The caret in a file, and the lines selected there if any. */
export function setCaret(pos: CodePos, lines?: [number, number]) {
  const s = useCodeEditor.getState();
  const was = s.picked[pos.file];
  const same = was?.[0] === lines?.[0] && was?.[1] === lines?.[1];
  const { [pos.file]: _, ...rest } = s.picked;
  useCodeEditor.setState({ caret: { ...s.caret, [pos.file]: pos }, ...(same ? {} : { picked: lines ? { ...rest, [pos.file]: lines } : rest }) });
}

/** The levels around the caret of a YAML or JSON file. */
export function setKeyLevels(file: string, levels: KeyLevel[]) {
  const all = useCodeEditor.getState().levels;
  if (JSON.stringify(all[file]) !== JSON.stringify(levels)) useCodeEditor.setState({ levels: { ...all, [file]: levels } });
}

export const canCodeBack = () => useCodeEditor.getState().past.length > 0;
export const canCodeForward = () => useCodeEditor.getState().future.length > 0;

export function codeBack() {
  const s = useCodeEditor.getState();
  const to = s.past.at(-1);
  if (!to) return;
  const from = stepFrom(true);
  useCodeEditor.setState({ past: s.past.slice(0, -1), future: from ? [from, ...s.future] : s.future });
  openCode(to, false);
  restoreShown(to.shown);
}

export function codeForward() {
  const s = useCodeEditor.getState();
  const to = s.future[0];
  if (!to) return;
  const from = stepFrom(true);
  useCodeEditor.setState({ future: s.future.slice(1), past: from ? [...s.past, from] : s.past });
  openCode(to, false);
  restoreShown(to.shown);
}

export const closeResults = () => useCodeEditor.setState({ results: undefined });
export const closePeek = () => useCodeEditor.setState({ peek: undefined });

let asked = 0;
/** Opens find in files (⇧⌘F) with `query` (the caret's name, the selection), searching at once when there is one. */
export function openSearch(query = "") {
  const prev = useCodeEditor.getState().results;
  const search = prev?.kind === "search" ? (prev.search ?? {}) : {};
  const s = useExplorer.getState().snapshot;
  useCodeEditor.setState({ results: { kind: "search", name: query, from: { file: "", line: 1 }, search, asked: ++asked } });
  if (query && s) void runSearch(query, search);
}

let searching: AbortController | undefined;
/** Find in files, the last request winning. */
export async function runSearch(query: string, search: SearchOptions) {
  const s = useExplorer.getState().snapshot;
  if (!s) return;
  searching?.abort();
  const ctl = (searching = new AbortController());
  if (!query) return useCodeEditor.setState({ results: { kind: "search", name: "", from: { file: "", line: 1 }, asked, search } });
  useCodeEditor.setState({ busy: "search", results: { ...useCodeEditor.getState().results!, kind: "search", name: query, search } });
  try {
    const r = await searchInFiles(s.rootDir, query, search, ctl.signal);
    if (ctl.signal.aborted) return;
    useCodeEditor.setState({ results: { kind: "search", name: query, from: { file: "", line: 1 }, asked, search, locations: r.locations, truncated: r.truncated, error: r.error } });
  } catch (e) {
    if (!ctl.signal.aborted) useCodeEditor.setState({ results: { kind: "search", name: query, from: { file: "", line: 1 }, asked, search, error: (e as Error).message } });
  } finally {
    if (searching === ctl) useCodeEditor.setState({ busy: undefined });
  }
}

export const setProblems = (file: string, problems: CodeProblem[]) => useCodeEditor.setState((s) => ({ problems: { ...s.problems, [file]: problems } }));

/** Peek declaration (⌥F12): its code under the caret's line; several or a library's → listed instead. */
export async function peekDeclaration(pos: CodePos, name: string) {
  const st = useExplorer.getState();
  const s = st.snapshot;
  if (!s) return;
  if (!checkerAnswers(s)) return void goToDeclaration(pos, name);
  useCodeEditor.setState({ busy: "peek" });
  try {
    const r = await fetchCodeNav("definition", s.rootDir, pos.file, pos.line, pos.col ?? 0, st.snapshotName);
    const inside = r.locations.filter((l) => !l.outside);
    if (inside.length === 1 && r.locations.length === 1) useCodeEditor.setState({ peek: { file: pos.file, line: pos.line, name: r.name ?? name, target: inside[0]! } });
    else useCodeEditor.setState({ results: { kind: "declarations", name: r.name ?? name, from: pos, locations: r.locations, error: r.error } });
  } catch (e) {
    useCodeEditor.setState({ results: { kind: "declarations", name, from: pos, error: (e as Error).message } });
  } finally {
    useCodeEditor.setState({ busy: undefined });
  }
}

/** A graph node's place: its file, at its declaration's line (a file from the top). */
export function nodePos(n: GraphNode): CodePos | undefined {
  // (a route written in code has a line of its own; one that's a folder or a file doesn't)
  if (!(opensInCode(n) || (n.kind === "route" && n.loc)) || !n.filePath) return undefined;
  return { file: n.filePath, line: n.kind === "module" ? 1 : (n.loc?.line ?? 1), col: n.kind === "module" || !n.loc ? undefined : n.loc.col - 1 };
}

/** Opens an element (a tree row, a link in the details) in the Code view; `line` for a place inside it. */
export function openNodeInCode(id: NodeId, line?: number, opts?: OpenOptions) {
  const n = useExplorer.getState().snapshot?.nodes[id];
  const pos = n && nodePos(n);
  if (pos) openCode(line ? { file: pos.file, line } : pos, true, opts);
}

/**
 * An element's code, wherever it's asked for ("Show code", a card's button, a call's line): the Code
 * view, in the group in Code beside a tree when there's one. One the diff removed has no file left:
 * its diff has its code.
 */
export function showNodeCode(id: NodeId, line?: number) {
  const st = useExplorer.getState();
  const n = st.snapshot?.nodes[id];
  if (!st.snapshot || !n) return;
  if (changeOf(st.snapshot, id) === "removed") return st.showCodeDiff(id);
  if (!nodePos(n)) return;
  st.leavePluginSpace();
  if (!codeGroupBeside()) st.setFileView("code");
  inCodeBeside(() => openNodeInCode(id, line));
}

/** From the diff dialog to another element: its diff there when it changed, else its code in the Code view. */
export function openFromDiff(id: NodeId) {
  const st = useExplorer.getState();
  if (st.snapshot && changeOf(st.snapshot, id)) return st.codeGo(id);
  st.showCodeDiff(undefined);
  showNodeCode(id);
}

/** A file at a line, in Code (a table in its schema): also from a file's Render or Call tree. */
export function showCodeLine(at: CodePos) {
  showEditor();
  useExplorer.getState().setFileView("code");
  openCode(at);
}

/**
 * A project file the scan didn't model (a file-tree row with no element: a README, `.gitignore`, a
 * YAML config): opened in the Code beside, else in the Code view (switched to: no other view shows it).
 */
export function openPlainFile(file: string, opts?: OpenOptions) {
  showEditor();
  openCode({ file, line: 1 }, true, opts);
}

/**
 * The editor split with one group in a tree (Render tree, Call tree) and the other in Code: the Code
 * group, where picks in the tree open (as Code beside another view did).
 */
export function codeGroupBeside(): GroupSide | undefined {
  const ce = useCodeEditor.getState();
  const ex = useExplorer.getState();
  if (!ce.other) return undefined;
  const { left, right } = ex.groupViews;
  return left !== "code" && right === "code" ? "right" : left === "code" && right !== "code" ? "left" : undefined;
}

/**
 * Code sits beside where the work is (the editor's other group beside a tree, or the editor beside the
 * Diagram or the Live preview worked in): what's picked there opens in the editor too.
 */
export const codeBeside = () => {
  const st = useExplorer.getState();
  return !!codeGroupBeside() || (st.area !== "editor" && st.panels[st.area]);
};

/** Runs `open` (an openCode) in the Code group beside the tree when there's one, the focus left where it was. */
export function inCodeBeside<T>(open: () => T): T {
  const g = codeGroupBeside();
  if (!g) return open();
  const back = useCodeEditor.getState().side;
  focusGroup(g);
  try {
    return open();
  } finally {
    focusGroup(back);
  }
}

/**
 * An element picked in the view beside Code (the inspector, a call tree or render tree row, a node,
 * a tree row, Show in ▸ Code): its file opens in the Code beside (a tab of its own when it isn't
 * open), at the element, so both views show the same file. `quiet`: a pick the app made (not a click)
 * leaves the caret where it is when it's in the element already.
 */
export function openInCodeBeside(id: NodeId, opts: { line?: number; quiet?: boolean } = {}) {
  if (!codeBeside()) return false;
  const n = useExplorer.getState().snapshot?.nodes[id];
  const pos = n && nodePos(n);
  if (!pos) return false;
  if (opts.quiet && !opts.line) {
    const at = here();
    const end = n.kind === "module" ? Infinity : (n.endLine ?? pos.line);
    if (at && at.file === pos.file && at.line >= pos.line && at.line <= end && !codeGroupBeside()) return true;
  }
  inCodeBeside(() => openNodeInCode(id, opts.line));
  return true;
}

const fileNodeOf = (s: Snapshot, file: string) => Object.values(s.nodes).find((n) => n.kind === "module" && n.filePath === file);

/** A file's module node (its row in the file tree). */
export const fileNodeId = (s: Snapshot, file: string) => fileNodeOf(s, file)?.id;

/** The innermost declaration of a file around a line (its range from the scan), else the file itself. */
export function elementAtLine(s: Snapshot, file: string, line: number): string | undefined {
  let best: GraphNode | undefined;
  for (const n of nodesOfFile(s.nodes, file)) {
    if (n.kind === "module" || !n.loc || !n.endLine) continue;
    if (n.loc.line <= line && line <= n.endLine && (!best || n.loc.line >= best.loc!.line)) best = n;
  }
  return best?.id ?? fileNodeId(s, file);
}

/** Whether the checker can answer for this snapshot: it reads the working tree. */
export const checkerAnswers = (s: Snapshot) => sourceOf(s).sha === "worktree";

/** Without the checker: the name as the snapshot resolved it in that file (imports, what it uses, its own declarations). */
export function linkedNode(s: Snapshot, index: GraphIndex, file: string, name: string): GraphNode | undefined {
  const fileNode = fileNodeOf(s, file);
  if (!fileNode) return undefined;
  const id = codeLinks(s, index, fileNode).get(name);
  if (id) return s.nodes[id];
  return Object.values(s.nodes).find((n) => n.moduleId === fileNode.id && n.name === name);
}

/** Go to declaration of the name at `pos` (`name`: its text): one place → there; several → listed. */
export async function goToDeclaration(pos: CodePos, name: string) {
  const st = useExplorer.getState();
  const s = st.snapshot;
  if (!s || !st.index) return;
  if (!checkerAnswers(s)) {
    const n = linkedNode(s, st.index, pos.file, name);
    const to = n && nodePos(n);
    if (to) openCode(to);
    else useCodeEditor.setState({ results: { kind: "declarations", name, from: pos, locations: [], approximate: true } });
    return;
  }
  useCodeEditor.setState({ busy: "declaration" });
  try {
    const r = await fetchCodeNav("definition", s.rootDir, pos.file, pos.line, pos.col ?? 0, st.snapshotName);
    if (useExplorer.getState().snapshot?.rootDir !== s.rootDir) return;
    const inside = r.locations.filter((l) => !l.outside);
    // at its own declaration already: usages, as IDEs do
    const self = r.locations.length === 1 && r.locations[0]!.file === pos.file && r.locations[0]!.line === pos.line && r.locations[0]!.col <= (pos.col ?? 0) && (pos.col ?? 0) <= r.locations[0]!.endCol;
    if (self) return void (await findUsages(pos, name));
    if (r.error || inside.length !== 1 || r.locations.length !== 1) {
      useCodeEditor.setState({ results: { kind: "declarations", name: r.name ?? name, from: pos, locations: r.locations, error: r.error } });
      return;
    }
    const l = inside[0]!;
    openCode({ file: l.file, line: l.line, col: l.col, endCol: l.endCol });
  } catch (e) {
    useCodeEditor.setState({ results: { kind: "declarations", name, from: pos, error: (e as Error).message } });
  } finally {
    useCodeEditor.setState({ busy: undefined });
  }
}

/** Go to type definition: where the type of the name at `pos` is declared (`user` → `interface User`). */
export async function goToTypeDefinition(pos: CodePos, name: string) {
  const st = useExplorer.getState();
  const s = st.snapshot;
  if (!s) return;
  if (!checkerAnswers(s)) {
    useCodeEditor.setState({ results: { kind: "types", name, from: pos, error: "Types need the working tree: open the project without a comparison" } });
    return;
  }
  useCodeEditor.setState({ busy: "type" });
  try {
    const r = await fetchCodeNav("typeDefinition", s.rootDir, pos.file, pos.line, pos.col ?? 0, st.snapshotName);
    if (useExplorer.getState().snapshot?.rootDir !== s.rootDir) return;
    const inside = r.locations.filter((l) => !l.outside);
    if (r.error || inside.length !== 1) {
      useCodeEditor.setState({ results: { kind: "types", name: r.name ?? name, from: pos, locations: r.locations, error: r.error } });
      return;
    }
    const l = inside[0]!;
    openCode({ file: l.file, line: l.line, col: l.col, endCol: l.endCol });
  } catch (e) {
    useCodeEditor.setState({ results: { kind: "types", name, from: pos, error: (e as Error).message } });
  } finally {
    useCodeEditor.setState({ busy: undefined });
  }
}

/** Go to implementation: what implements an interface / type / class (or a member of one); else the declaration. */
export async function goToImplementation(pos: CodePos, name: string) {
  const st = useExplorer.getState();
  const s = st.snapshot;
  if (!s) return;
  if (!checkerAnswers(s)) return void goToDeclaration(pos, name);
  useCodeEditor.setState({ busy: "implementation" });
  try {
    const r = await fetchCodeNav("implementation", s.rootDir, pos.file, pos.line, pos.col ?? 0, st.snapshotName);
    if (useExplorer.getState().snapshot?.rootDir !== s.rootDir) return;
    const inside = r.locations.filter((l) => !l.outside);
    if (r.error || inside.length !== 1 || r.locations.length !== 1) {
      useCodeEditor.setState({ results: { kind: "implementations", name: r.name ?? name, from: pos, locations: r.locations, error: r.error } });
      return;
    }
    const l = inside[0]!;
    openCode({ file: l.file, line: l.line, col: l.col, endCol: l.endCol });
  } catch (e) {
    useCodeEditor.setState({ results: { kind: "implementations", name, from: pos, error: (e as Error).message } });
  } finally {
    useCodeEditor.setState({ busy: undefined });
  }
}

/** Opens the rename box on the name at `pos` (the working tree only: it writes files). */
export function startRename(pos: CodePos, name: string) {
  const s = useExplorer.getState().snapshot;
  if (!s) return;
  if (Object.keys(useCodeEditor.getState().dirty).length) {
    useExplorer.getState().notify(`Rename changes files on disk: save your changes first (${MOD_KEY}S)`, "warning");
    return;
  }
  if (!checkerAnswers(s)) {
    useExplorer.getState().notify("Rename changes files: open the working tree (not a commit or a comparison's base) to rename", "warning");
    return;
  }
  useCodeEditor.setState({ rename: { pos, name, to: name } });
  void previewRename(name);
}

export const cancelRename = () => useCodeEditor.setState({ rename: undefined });

let renaming: AbortController | undefined;
/** What renaming to `to` would change (the box's preview), the last request winning. */
export async function previewRename(to: string) {
  const st = useExplorer.getState();
  const r = useCodeEditor.getState().rename;
  if (!r || !st.snapshot) return;
  renaming?.abort();
  const ctl = (renaming = new AbortController());
  useCodeEditor.setState({ rename: { ...r, to, busy: true } });
  try {
    // the places are the same whatever the new name: ask with the old one while it's unchanged or invalid
    const plan = await fetchRename(st.snapshot.rootDir, r.pos.file, r.pos.line, r.pos.col ?? 0, /^[A-Za-z_$][\w$]*$/.test(to) ? to : r.name, false, st.snapshotName, ctl.signal);
    const now = useCodeEditor.getState().rename;
    if (!ctl.signal.aborted && now) useCodeEditor.setState({ rename: { ...now, plan, busy: false } });
  } catch {
    // aborted, or the server's gone: the box says nothing more
  }
}

/** Renames on disk; the files shown are read again, and the project too (the file watcher, else here). */
export async function applyRename(to: string) {
  const st = useExplorer.getState();
  const r = useCodeEditor.getState().rename;
  if (!r || !st.snapshot || to === r.name) return cancelRename();
  useCodeEditor.setState({ rename: { ...r, to, busy: true } });
  const plan = await fetchRename(st.snapshot.rootDir, r.pos.file, r.pos.line, r.pos.col ?? 0, to, true, st.snapshotName).catch((e: Error) => ({ edits: [], error: e.message }) as RenamePlan);
  if (!plan.applied) {
    useCodeEditor.setState({ rename: { ...r, to, plan, busy: false } });
    return;
  }
  const s = useCodeEditor.getState();
  // the caret on the renamed name, where it was
  const caret = s.caret[r.pos.file];
  useCodeEditor.setState({
    rename: undefined,
    written: s.written + 1,
    caret: caret ? { ...s.caret, [r.pos.file]: { ...caret, name: to, endCol: caret.col !== undefined ? caret.col + to.length : undefined } } : s.caret,
  });
  st.notify(`Renamed ${r.name} to ${to}: ${plan.applied.places} ${plan.applied.places === 1 ? "place" : "places"} in ${plan.applied.files} ${plan.applied.files === 1 ? "file" : "files"}`, "done");
  // the snapshot follows: the watcher reads the project again when it's on; else read it here
  if (!st.watchFiles && !isComparison(st.snapshot)) {
    const { read } = await import("./projects.ts");
    void read(st.snapshot.rootDir, {}, true);
  }
}

/** The project's element declared around a line of a file (the innermost), for "Show in call tree". */
export function elementAt(file: string, line: number): GraphNode | undefined {
  const s = useExplorer.getState().snapshot;
  if (!s) return undefined;
  let best: GraphNode | undefined;
  for (const n of Object.values(s.nodes)) {
    if (n.kind === "module" || n.filePath !== file || !n.loc || !n.endLine) continue;
    if (n.loc.line <= line && line <= n.endLine && (!best || n.loc.line >= best.loc!.line)) best = n;
  }
  return best;
}

/**
 * Show call hierarchy (⌥⇧H / ⌃⌥H): the element declared around the line in the Call tree view, which
 * is this app's call hierarchy. False when there's none there (a type, or outside any declaration).
 */
export function showCallHierarchy(file: string, line: number): boolean {
  const el = elementAt(file, line);
  if (!el || el.kind === "type") return false;
  const st = useExplorer.getState();
  st.select(undefined);
  st.inspect(el.id);
  st.setViewMode("calls");
  return true;
}

/** Every usage of the name at `pos`, listed under the code. */
export async function findUsages(pos: CodePos, name: string) {
  const st = useExplorer.getState();
  const s = st.snapshot;
  if (!s || !st.index) return;
  if (!checkerAnswers(s)) {
    const n = linkedNode(s, st.index, pos.file, name);
    const locations: CodeLocation[] = [];
    for (const e of n ? (st.index.in.get(n.id) ?? []) : []) {
      if (e.kind === "declares") continue;
      const from = s.nodes[e.from];
      const at = from && nodePos(from);
      if (!from || !at) continue;
      const line = e.line ?? at.line;
      if (!locations.some((l) => l.file === at.file && l.line === line)) locations.push({ file: at.file, line, col: 0, endCol: 0, text: `in ${from.name}`, role: e.kind === "imports" ? "import" : "usage" });
    }
    locations.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
    useCodeEditor.setState({ results: { kind: "usages", name, from: pos, locations, approximate: true } });
    return;
  }
  useCodeEditor.setState({ busy: "usages", results: { kind: "usages", name, from: pos } });
  try {
    const r = await fetchCodeNav("usages", s.rootDir, pos.file, pos.line, pos.col ?? 0, st.snapshotName);
    if (useExplorer.getState().snapshot?.rootDir !== s.rootDir) return;
    useCodeEditor.setState({ results: { kind: "usages", name: r.name ?? name, from: pos, locations: r.locations, error: r.error } });
  } catch (e) {
    useCodeEditor.setState({ results: { kind: "usages", name, from: pos, error: (e as Error).message } });
  } finally {
    useCodeEditor.setState({ busy: undefined });
  }
}

// another project: its own tabs; a pick beside the editor opens in it
useExplorer.subscribe((s, prev) => {
  if (s.snapshot?.rootDir !== prev.snapshot?.rootDir) loadProject(s.snapshot?.rootDir);
  followIntoCodeBeside(s, prev);
});

/** A33: set while a coverage-lens pick selects its row (the pick then opens the site itself). */
let siteNext = false;
/** Runs `pick` (a selection) without the Code beside following it: the caller opens what it means to (F16's site rule). */
export function withoutFollow(pick: () => void) {
  siteNext = true;
  try {
    pick();
  } finally {
    siteNext = false;
  }
}

/**
 * With Code beside: the element shown changing (picked in any view) opens its file there.
 */
function followIntoCodeBeside(s: ReturnType<typeof useExplorer.getState>, prev: ReturnType<typeof useExplorer.getState>) {
  if (!s.snapshot || !codeBeside() || s.viewMode !== prev.viewMode) return;
  // another snapshot came on screen with its own selection (a project brought back from its tab, a
  // workspace restored, a re-read): not a pick, and its Code tabs come back as they were left
  if (s.snapshot !== prev.snapshot) return;
  const shown = s.inspectedId ?? s.selectedId;
  // a panel over the whole editor area keeps it: a pick in it isn't a file opened
  const max = useExplorer.getState().dockMax;
  // A33: a coverage-lens pick opens the render / call site itself, once: the selection's own open is skipped
  if (shown && shown !== (prev.inspectedId ?? prev.selectedId) && !siteNext && openInCodeBeside(shown, { quiet: true })) useExplorer.getState().setDockMax(max);
}
loadProject(useExplorer.getState().snapshot?.rootDir);

/** "Code to the side" (⌘\ in the palette): the file in the editor's second group, in Code; the view in front stays. */
export function openCodeToSide() {
  const { active, side } = useCodeEditor.getState();
  if (!active) return;
  splitEditor();
  useExplorer.getState().setFileView("code", useCodeEditor.getState().side);
  // the view in front stays in front (as Code beside it did)
  focusGroup(side);
}

// the focused group's view is the main view (store `focusedSide`)
useCodeEditor.subscribe((s, prev) => s.side !== prev.side && useExplorer.getState().focusSide(s.side));
useExplorer.getState().focusSide(useCodeEditor.getState().side);

// a file opened: the editor comes back beside a maximized panel
useCodeEditor.subscribe((s, prev) => (s.reveal !== prev.reveal || s.active !== prev.active) && useExplorer.getState().setDockMax(false));

/*
 * The Diagram's panel follows the editor (design: side panels): another file shown in the focused
 * group, drawn on the diagram, is centred there. Never added (the diagram keeps what was put on it),
 * never selected (the selection is the user's: the details, the tree's reveal stay), and not while
 * the work is in the diagram itself (its picks open files: no echo).
 */
export function followFileOnDiagram(file: string | undefined) {
  const ex = useExplorer.getState();
  if (!file || !ex.snapshot?.nodes || !ex.panels.diagram || ex.area === "diagram") return;
  const id = fileNodeId(ex.snapshot, file);
  if (!id || !ex.graph.elements.some((e) => e.id === id)) return;
  ex.addNodes([], { focus: id });
}
useCodeEditor.subscribe((s, prev) => {
  if (s.active !== prev.active || s.side !== prev.side) followFileOnDiagram(s.active);
});

/**
 * The tree and the details follow the file in the editor however it was opened (a tab, ⌘P, a link;
 * Settings → Editor → Follow the open file), unless they show something in it already. Inspected, never
 * selected: the diagram's selection stays the user's. A file with no element is marked in the tree by
 * its path. Read once the pick has settled: a tree click shows its element and opens the file in one go.
 */
export function followOpenFile() {
  const ex = useExplorer.getState();
  const file = useCodeEditor.getState().active;
  if (!file || !ex.snapshot?.nodes || ex.area !== "editor" || stepRestored || !editorPrefs().followFile) return;
  const shown = ex.inspectedId ?? ex.selectedId;
  if (shown && ex.snapshot.nodes[shown]?.filePath === file) return;
  const id = fileNodeId(ex.snapshot, file);
  // (a file with no element, a README: nothing to show, rather than the last file's details)
  if (id || ex.inspectedId) withoutFollow(() => ex.inspect(id));
}
useCodeEditor.subscribe((s, prev) => {
  if (s.active && s.active !== prev.active && s.root === prev.root) queueMicrotask(followOpenFile);
});
