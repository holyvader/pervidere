import { currentKeymap } from "./keymap.ts";
import { debugHover } from "../components/debug/valueTreeDom.ts";
import { completionStatus } from "@codemirror/autocomplete";
import { openSearchPanel, searchPanelOpen } from "@codemirror/search";
import { type EditorState, type StateEffect, type Text, Transaction } from "@codemirror/state";
import type { Command, EditorView, KeyBinding, ViewUpdate } from "@codemirror/view";
import { type CodeHover, fetchCompletionDetail, fetchCompletions, fetchHover, fetchProblems, fetchSignature, searchInFiles } from "./api.ts";
import { hasCodeLanguage, isStyleFile } from "./codeFiles.ts";
import { type CssVariable, cssVariablesIn } from "./cssValues.ts";
import {
  autoSaver,
  checkerAnswers,
  closePeek,
  closeResults,
  codeBack,
  codeForward,
  type CodePos,
  findUsages,
  flushBuffers,
  goToDeclaration,
  goToImplementation,
  goToTypeDefinition,
  type GroupSide,
  groupAt,
  markBuffer,
  openPalette,
  peekDeclaration,
  saveBuffer,
  setCaret,
  setProblems,
  setTabDiff,
  showCallHierarchy,
  startRename,
  useCodeEditor,
} from "./codeEditor.ts";
import { type CodeHooks, fileFacet, indentConf, indentExtensions, languageConf, lineCol, linkField, moduleAt, nameAt, setLink, withTabSize, wrapConf, wrapExtensions } from "./codeMirror.ts";
import { editorPrefs, useEditorPrefs } from "./editorPrefs.ts";
import { language } from "./codeHighlight.ts";
import { onLanguagesChange } from "./pluginLanguages.ts";
import { DEFAULT_FORMATTER, formatOnSave, formatterKnown, formatWithProject } from "./formatter.ts";
import { useExplorer } from "../store.ts";
import { formatWarnings } from "./warnings.ts";

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/*
 * Each open file's editor state (its text, undo history, folds, selection), kept while its tab is
 * open: switching tabs is instant and keeps unsaved changes. `base`: the disk's text it was read
 * with — unsaved while the text differs from it; ⌘S checks the disk still has it.
 */
export interface FileState {
  root: string;
  file: string;
  /** The file's key (`keyOf`), the same in both groups. */
  key: string;
  side: GroupSide;
  state: EditorState;
}
/** The disk's text a file was read with, shared by both groups' states of it. */
export interface FileBase {
  base: string;
  baseDoc: Text;
}
export const keyOf = (root: string, sha: string, file: string) => `${root}|${sha}|${file}`;
/** A group's state of a file (split editor: the same file can be open in both, its text kept in step). */
export const stateKey = (side: GroupSide, key: string) => `${side}|${key}`;

/**
 * The open files' states (by group); their disk texts; the editor of each group and which one is
 * focused (the one ⌘S and ⌘F act on); the code's context menu.
 */
export const session: {
  files: Map<string, FileState>;
  bases: Map<string, FileBase>;
  /** Each group's editor: the state on screen (`stateKey`), its context menu. */
  views: Map<EditorView, { side: GroupSide; skey?: string; menu: (at: { x: number; y: number }, pos: CodePos) => void; /** A change bar pressed (the quick diff): true when it's handled. */ changeBar?: (line: number, at: { x: number; y: number }, menu: boolean) => boolean }>;
  current?: { view: EditorView; key: string };
} = { files: new Map(), bases: new Map(), views: new Map() };
const files = session.files;

/** Projects kept in a slot (lib/openProjects.ts): their texts are never pruned here (A1). */
export const liveRoots = { has: (_root: string) => false };

// a tab closed (or another project): its state goes; a text no group has open goes too
useCodeEditor.subscribe((s, prev) => {
  if (s.tabs === prev.tabs && s.other === prev.other && s.root === prev.root && s.side === prev.side) return;
  for (const [k, f] of files) if (f.root !== s.root ? !liveRoots.has(f.root) : !groupAt(s, f.side)?.tabs.includes(f.file)) files.delete(k);
  const keys = new Set([...files.values()].map((f) => f.key));
  for (const k of session.bases.keys()) if (!keys.has(k)) session.bases.delete(k);
});

/** Called on the focused editor's edits and moves (plugins' `editor.onDidChange`, lib/plugins.ts). */
export const editorWatchers = new Set<() => void>();

// a plugin language on or off: every editor and kept state takes its file's language again (F5)
onLanguagesChange(() => {
  const effects = (state: EditorState) => (languageConf.get(state) === undefined ? undefined : languageConf.reconfigure(language(state.facet(fileFacet))));
  for (const view of session.views.keys()) {
    const e = effects(view.state);
    if (e) view.dispatch({ effects: e });
  }
  for (const f of files.values()) {
    const e = effects(f.state);
    if (e) f.state = f.state.update({ effects: e }).state;
  }
});

/** Effects for every open editor and every kept state (a setting changed). */
function everyState(effects: (f: FileState) => StateEffect<unknown>[]) {
  for (const f of files.values()) {
    const view = [...session.views].find(([, v]) => v.skey === stateKey(f.side, f.key))?.[0];
    if (view) view.dispatch({ effects: effects(f) });
    else f.state = f.state.update({ effects: effects(f) }).state;
  }
}
// Settings → Editor: wrapping and the tab size reach the files already open; a new font is measured again
useEditorPrefs.subscribe((p, prev) => {
  if (p.wrap !== prev.wrap || p.tabSize !== prev.tabSize)
    everyState((f) => [wrapConf.reconfigure(wrapExtensions(p.wrap)), indentConf.reconfigure(indentExtensions(withTabSize((formatterKnown(f.root, f.file) ?? DEFAULT_FORMATTER).indent, p.tabSize)))]);
  if (p.fontSize !== prev.fontSize || p.fontFamily !== prev.fontFamily) for (const view of session.views.keys()) view.requestMeasure();
});

/** A change mirrored from the other group's editor of the same file (not an edit of its own). */
const FROM_TWIN = "pervidere.twin";

/** A change that is the disk's text read again (not an edit: nothing unsaved). */
export const FROM_DISK = "pervidere.disk";

/** The name at the caret, as the store's moves take it. */
function posOf(view: EditorView, at: { from: number; to: number; name: string }): CodePos {
  const file = currentFile(view);
  const { line, col } = lineCol(view.state.doc, at.from);
  return { file, line, col, endCol: col + at.name.length, name: at.name };
}
const currentFile = (view: EditorView) => view.state.facet(fileFacet);

/** A key's move on the name at the caret (nothing there: the key is still taken). */
const onName =
  (run: (pos: CodePos, name: string) => unknown, paths = false): Command =>
  (view) => {
    const head = view.state.selection.main.head;
    const at = nameAt(view.state, head) ?? (paths ? moduleAt(view.state, head) : undefined);
    if (at) void run(posOf(view, at), at.name);
    return true;
  };

/** A move on the name at the caret of the focused editor (the menu bar's Go / Edit items). */
export type CaretAction = "declaration" | "typeDefinition" | "implementation" | "usages" | "rename" | "callHierarchy";

/** Runs an editor command (CodeMirror's) on the focused editor, the keys back in it; false with no editor. */
export function runInEditor(run: Command): boolean {
  const view = session.current?.view;
  if (!view) return false;
  view.focus();
  return run(view);
}

/** Every file with unsaved changes written. */
export async function saveAll(): Promise<void> {
  await saveCurrent();
  for (const f of Object.keys(useCodeEditor.getState().dirty)) await saveFile(f);
}

/** Runs a caret move as its key would (nothing at the caret: nothing happens); false with no editor. */
export function runAtCaret(action: CaretAction): boolean {
  const view = session.current?.view;
  if (!view) return false;
  view.focus();
  if (action === "callHierarchy") {
    showCallHierarchy(currentFile(view), view.state.doc.lineAt(view.state.selection.main.head).number);
    return true;
  }
  const moves = { declaration: goToDeclaration, typeDefinition: goToTypeDefinition, implementation: goToImplementation, usages: findUsages, rename: startRename } as const;
  return onName(moves[action], action === "declaration")(view);
}

/**
 * ⌥⌘L / ⌥⇧F: the file reformatted as the project does it: its linter's safe fixes, then its
 * formatter (one undo step). `onSave`: no formatter configured isn't worth saying. The text typed
 * on meanwhile: left alone.
 */
export async function reformatCurrent(onSave = false): Promise<boolean> {
  const c = session.current;
  const f = c && files.get(c.key);
  if (!c || !f || c.view.state.readOnly) return false;
  const doc = c.view.state.doc;
  const text = doc.toString();
  const r = await formatWithProject(f.root, f.file, text);
  if (!onSave) c.view.focus();
  formatWarnings(f.root, f.file, r, onSave);
  if (r.text === undefined) return false;
  if (r.text === text || session.current?.view !== c.view || !c.view.state.doc.eq(doc)) return r.text === text;
  c.view.dispatch({ changes: minimalChange(text, r.text), annotations: [Transaction.userEvent.of("input.format")] });
  return true;
}

/** ⌘S: the file's text written (the disk changed since → said, and ⌘S again overwrites); formatted first (Settings → Editor). */
export async function saveCurrent(): Promise<void> {
  const c = session.current;
  const f = c && files.get(c.key);
  const b = f && session.bases.get(f.key);
  if (!c || !f || !b) return;
  const { dirty, conflict } = useCodeEditor.getState();
  if (!dirty[f.file] && conflict !== f.file) return;
  // (a plain-text file, `.gitignore` or YAML, is saved as typed: no formatter runs on it)
  if (formatOnSave() && hasCodeLanguage(f.file)) await reformatCurrent(true);
  if (session.current?.view !== c.view) return;
  const doc = c.view.state.doc;
  const text = doc.toString();
  if (!(await saveBuffer(f.file, text, b.base))) return;
  b.base = text;
  b.baseDoc = doc;
  // typed on while saving: still unsaved
  const now = files.get(c.key)?.state.doc ?? doc;
  markBuffer(f.file, now.eq(doc) ? null : now.toString());
}

/*
 * Auto save (Settings → Editor): a pause in typing, or the editor losing the focus, writes the file;
 * leaving its tab does in both. As ⌘S, except a file that changed on disk is never overwritten, and
 * only leaving the editor formats (reformatting under a moving caret would fight the typing).
 */
const AUTO_SAVE_MS = 1000;
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
function autoSaveSoon(file: string) {
  clearTimeout(saveTimers.get(file));
  if (editorPrefs().autoSave !== "delay") return;
  saveTimers.set(
    file,
    setTimeout(() => {
      saveTimers.delete(file);
      void saveFile(file);
    }, AUTO_SAVE_MS),
  );
}

/** Writes an open file's unsaved text whichever group has it; true when nothing is left to save. */
export async function saveFile(file: string): Promise<boolean> {
  const { dirty, conflict, root } = useCodeEditor.getState();
  if (!dirty[file]) return true;
  if (conflict === file) return false;
  const f = [...files.values()].find((x) => x.file === file && x.root === root);
  const b = f && session.bases.get(f.key);
  if (!f || !b) return false;
  const doc = f.state.doc;
  const text = doc.toString();
  if (!(await saveBuffer(file, text, b.base))) return false;
  b.base = text;
  b.baseDoc = doc;
  const now = [...files.values()].find((x) => x.key === f.key)?.state.doc ?? doc;
  markBuffer(file, now.eq(doc) ? null : now.toString());
  return now.eq(doc);
}
autoSaver.save = saveFile;
useCodeEditor.subscribe((s, prev) => {
  if (prev.active && s.active !== prev.active && s.root === prev.root && s.dirty[prev.active] && editorPrefs().autoSave !== "off") void saveFile(prev.active);
});

/** ⌘F from outside the editor: its search, in the file shown. */
export function findInCurrent() {
  if (!session.current) return;
  session.current.view.focus();
  openSearchPanel(session.current.view);
}

const KEYS: KeyBinding[] = [
  { key: "F12", run: onName(goToDeclaration, true) },
  // (VS Code's ⌘B is the side panel's: App.tsx takes it)
  { key: "Mod-b", run: (view) => currentKeymap() === "jetbrains" && onName(goToDeclaration, true)(view) },
  { key: "Shift-F12", run: onName(findUsages) },
  { key: "Alt-F7", run: onName(findUsages) },
  { key: "Mod-Shift-b", run: onName(goToTypeDefinition) },
  { key: "Alt-F12", run: onName(peekDeclaration) },
  { key: "Mod-F12", run: onName(goToImplementation) },
  { key: "Mod-Alt-b", run: onName(goToImplementation) },
  // VS Code's Show Call Hierarchy, IntelliJ's Call Hierarchy: the Call tree view at the declaration
  { key: "Alt-Shift-h", run: (view) => showCallHierarchy(currentFile(view), view.state.doc.lineAt(view.state.selection.main.head).number) },
  { key: "Ctrl-Alt-h", run: (view) => showCallHierarchy(currentFile(view), view.state.doc.lineAt(view.state.selection.main.head).number) },
  { key: "F2", run: onName(startRename) },
  { key: "Shift-F6", run: onName(startRename) },
  { key: "Mod-s", run: () => (void saveCurrent(), true) },
  // IntelliJ's Reformat Code, VS Code's Format Document
  { key: "Mod-Alt-l", run: () => (void reformatCurrent(), true) },
  { key: "Shift-Alt-f", run: () => (void reformatCurrent(), true) },
  { key: "Ctrl-g", run: () => (openPalette("line"), true) },
  // (JetBrains on macOS: ⌘L; its ⌃G adds the next occurrence, lib/ideKeys.ts)
  { mac: "Mod-l", run: () => currentKeymap() === "jetbrains" && (openPalette("line"), true) },
  // the app's Back / Forward (not indent: Tab and ⇧Tab do that)
  { key: "Mod-[", run: () => (codeBack(), true) },
  { key: "Mod-]", run: () => (codeForward(), true) },
  {
    key: "Escape",
    run: (view) => {
      if (completionStatus(view.state)) return false;
      const s = useCodeEditor.getState();
      const file = currentFile(view);
      if (s.peek) closePeek();
      else if (s.results) closeResults();
      // a diff tab (from Changes): Esc leaves the diff for the file's current code (AC3), unless ⌘F's bar is open
      else if (file && s.diff[file] && !searchPanelOpen(view.state)) setTabDiff(file, false);
      else return false;
      return true;
    },
  },
];

const hoverCache = new Map<string, CodeHover>();
/** The project's custom properties (a search of its stylesheets), asked again after a while. */
let cssVars: { root: string; at: number; list: Promise<CssVariable[]> } | undefined;
const CSS_VARS_FOR = 15_000;
const mod = (e: MouseEvent | KeyboardEvent) => (isMac ? e.metaKey : e.ctrlKey);

export const editorHooks: CodeHooks = {
  checker: () => {
    const s = useExplorer.getState().snapshot;
    return !!s && checkerAnswers(s);
  },
  hover: async (file, line, col) => {
    const st = useExplorer.getState();
    const root = st.snapshot?.rootDir;
    if (!root) return undefined;
    const dirty = !!useCodeEditor.getState().dirty[file];
    const key = `${root}|${st.snapshotName}|${file}:${line}:${col}`;
    const known = dirty ? undefined : hoverCache.get(key);
    if (known) return known;
    await flushBuffers();
    const info = await fetchHover(root, file, line, col, st.snapshotName).catch(() => undefined);
    if (info && !dirty) {
      if (hoverCache.size > 500) hoverCache.clear();
      hoverCache.set(key, info);
    }
    return info;
  },
  completions: async (file, line, col, word, more, signal) => {
    const st = useExplorer.getState();
    if (!st.snapshot) return { items: [] };
    await flushBuffers();
    const r = await fetchCompletions(st.snapshot.rootDir, file, line, col, word, more, st.snapshotName, signal);
    return { items: r.items ?? [], owner: r.owner, incomplete: r.incomplete, tag: r.tag };
  },
  signature: async (file, line, col, signal, explicit) => {
    const st = useExplorer.getState();
    if (!st.snapshot || !checkerAnswers(st.snapshot)) return undefined;
    await flushBuffers();
    return fetchSignature(st.snapshot.rootDir, file, line, col, st.snapshotName, signal, explicit);
  },
  completionDetail: async (file, line, col, name, from) => {
    const st = useExplorer.getState();
    if (!st.snapshot) return undefined;
    return fetchCompletionDetail(st.snapshot.rootDir, file, line, col, name, st.snapshotName, from).catch(() => undefined);
  },
  problems: async (file, doc) => {
    const st = useExplorer.getState();
    if (!st.snapshot) return undefined;
    await flushBuffers();
    const r = await fetchProblems(st.snapshot.rootDir, file, st.snapshotName).catch(() => undefined);
    if (!r) return undefined;
    // (the text moved on meanwhile: the next run answers)
    if ([...files.values()].some((f) => f.file === file && f.state.doc === doc)) setProblems(file, r.problems);
    // (hints are drawn, not listed as problems; the checker's colours are drawn too)
    return { items: [...r.problems, ...(r.hints ?? [])], semantic: r.semantic ?? [] };
  },
  debugHover,
  cssVariables: () => {
    const root = useExplorer.getState().snapshot?.rootDir;
    if (!root) return Promise.resolve([]);
    if (cssVars?.root === root && Date.now() - cssVars.at < CSS_VARS_FOR) return cssVars.list;
    const list = searchInFiles(root, "--[A-Za-z0-9_-]+\\s*:", { regex: true }).then((r) => {
      const out: CssVariable[] = [];
      for (const l of r.locations ?? []) if (isStyleFile(l.file)) out.push(...cssVariablesIn(l.text, l.file));
      return out;
    });
    cssVars = { root, at: Date.now(), list };
    return list;
  },
  keys: KEYS,
  changeBar: (view, line, e, menu) => session.views.get(view)?.changeBar?.(line, { x: e.clientX, y: e.clientY }, menu) ?? false,
  dom: {
    blur(_e, view) {
      if (editorPrefs().autoSave !== "focus") return false;
      const file = currentFile(view);
      // (the focus moving inside the editor, to its find bar, isn't leaving it)
      setTimeout(() => {
        if (view.dom.contains(document.activeElement) || !useCodeEditor.getState().dirty[file] || useCodeEditor.getState().conflict === file) return;
        void (session.current?.view === view ? saveCurrent() : saveFile(file));
      });
      return false;
    },
    mousedown(e, view) {
      if (!mod(e) || e.button !== 0) return false;
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
      const at = pos === null ? undefined : (nameAt(view.state, pos) ?? moduleAt(view.state, pos));
      if (!at) return false;
      e.preventDefault();
      view.dispatch({ selection: { anchor: at.from }, effects: setLink.of(null) });
      void goToDeclaration(posOf(view, at), at.name);
      return true;
    },
    mousemove(e, view) {
      const linked = view.state.field(linkField).size > 0;
      if (!mod(e)) {
        if (linked) view.dispatch({ effects: setLink.of(null) });
        return false;
      }
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
      const at = pos === null ? undefined : (nameAt(view.state, pos) ?? moduleAt(view.state, pos));
      let same = false;
      view.state.field(linkField).between(0, view.state.doc.length, (from, to) => {
        same = !!at && from === at.from && to === at.to;
      });
      if (!same && (at || linked)) view.dispatch({ effects: setLink.of(at ? { from: at.from, to: at.to } : null) });
      return false;
    },
    mouseleave(_e, view) {
      if (view.state.field(linkField).size) view.dispatch({ effects: setLink.of(null) });
      return false;
    },
    keyup(e, view) {
      if (!mod(e) && view.state.field(linkField).size) view.dispatch({ effects: setLink.of(null) });
      return false;
    },
    contextmenu(e, view) {
      const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
      if (pos === null) return false;
      e.preventDefault();
      const sel = view.state.selection.main;
      if (pos < sel.from || pos > sel.to) view.dispatch({ selection: { anchor: pos } });
      const at = nameAt(view.state, pos);
      const file = currentFile(view);
      session.views.get(view)?.menu({ x: e.clientX, y: e.clientY }, at ? posOf(view, at) : { file, line: view.state.doc.lineAt(pos).number });
      return true;
    },
  },
  changed: (u: ViewUpdate) => {
    const skey = session.views.get(u.view)?.skey;
    const f = skey ? files.get(skey) : undefined;
    if (!f) return;
    f.state = u.state;
    if (u.docChanged) for (const w of docWatchers) w(f.file, u.state);
    const twin = u.transactions.some((tr) => tr.isUserEvent(FROM_TWIN));
    if (u.docChanged && !twin) {
      // the other group's editor of the same file: the same change (on screen, or its kept state)
      const other = files.get(stateKey(f.side === "left" ? "right" : "left", f.key));
      if (other && other.state.doc.length === u.startState.doc.length) {
        const spec = { changes: u.changes, annotations: [Transaction.userEvent.of(FROM_TWIN), Transaction.addToHistory.of(false)] };
        const view = [...session.views].find(([, v]) => v.skey === stateKey(other.side, other.key))?.[0];
        if (view) view.dispatch(spec);
        else other.state = other.state.update(spec).state;
      }
      const b = session.bases.get(f.key);
      if (b && !u.transactions.some((tr) => tr.isUserEvent(FROM_DISK))) {
        markBuffer(f.file, u.state.doc.eq(b.baseDoc) ? null : u.state.doc.toString());
        autoSaveSoon(f.file);
      }
    }
    if (twin || session.current?.view !== u.view) return;
    if (u.selectionSet || u.docChanged) {
      for (const w of editorWatchers) w();
      const head = u.state.selection.main.head;
      const { line, col } = lineCol(u.state.doc, head);
      const at = nameAt(u.state, head);
      setCaret(at ? { file: f.file, line, col: lineCol(u.state.doc, at.from).col, endCol: lineCol(u.state.doc, at.to).col, name: at.name } : { file: f.file, line, col });
    }
  },
};

/** Told of every change to a file's text in an editor (the Markdown preview follows the typing). */
export const docWatchers = new Set<(file: string, state: EditorState) => void>();

/** A file's text as an editor has it now (unsaved changes too), if one has it open. */
export function editorText(file: string): string | undefined {
  for (const f of files.values()) if (f.file === file) return f.state.doc.toString();
  return undefined;
}

/** The smallest change from one text to another (the caret and folds stay where they were). */
export function minimalChange(from: string, to: string) {
  let start = 0;
  const max = Math.min(from.length, to.length);
  while (start < max && from.charCodeAt(start) === to.charCodeAt(start)) start++;
  let end = 0;
  while (end < max - start && from.charCodeAt(from.length - 1 - end) === to.charCodeAt(to.length - 1 - end)) end++;
  return { from: start, to: from.length - end, insert: to.slice(start, to.length - end) };
}

