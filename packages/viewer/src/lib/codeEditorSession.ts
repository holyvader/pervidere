import { historyField, redo } from "@codemirror/commands";
import { readDraft, serialize } from "./editorDrafts.ts";
import { currentKeymap } from "./keymap.ts";
import { codeUi } from "./codeUi.ts";
import { completionStatus } from "@codemirror/autocomplete";
import { openSearchPanel, searchPanelOpen } from "@codemirror/search";
import { Compartment, type EditorState, type StateEffect, type Text, Transaction } from "@codemirror/state";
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
  scroll?: StateEffect<unknown>;
}
/** The disk's text a file was read with, shared by both groups' states of it. */
export interface FileBase {
  base: string;
  baseDoc: Text;
  saving?: Promise<boolean>;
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
export const sharedHistory = new Compartment();
const forKey = (key: string) => {
  const focused = session.current && files.get(session.current.key);
  return focused?.key === key ? focused : files.get(stateKey("left", key)) ?? files.get(stateKey("right", key));
};
const shownIn = (f: FileState) => [...session.views].find(([, v]) => v.skey === stateKey(f.side, f.key))?.[0];
export const documentKey = (root: string, file: string) => keyOf(root, "worktree", file);
export const fileState = (root: string, file: string) => forKey(documentKey(root, file));


/** Projects kept in a slot (lib/openProjects.ts): their texts are never pruned here (A1). */
export const liveRoots = { has: (_root: string) => false };

// a tab closed (or another project): its state goes; a text no group has open goes too
useCodeEditor.subscribe((s, prev) => {
  if (s.tabs === prev.tabs && s.other === prev.other && s.root === prev.root && s.side === prev.side) return;
  // Move the entire state before pruning the old side. When the left group closes
  // the surviving right view becomes the left one, including its own selection.
  for (const [k, f] of [...files]) {
    if (f.root !== s.root) {
      if (!liveRoots.has(f.root)) files.delete(k);
      continue;
    }
    const side = f.side === "left" ? "right" : "left";
    const target = stateKey(side, f.key);
    if (groupAt(s, f.side)?.tabs.includes(f.file)) continue;
    if (groupAt(s, side)?.tabs.includes(f.file) && (!files.has(target) || (prev.other && !s.other && prev.side === "left"))) {
      const view = shownIn(f);
      if (view) f.scroll = view.scrollSnapshot();
      files.set(target, { ...f, side });
    }
    files.delete(k);
  }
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
  const { root, dirty } = useCodeEditor.getState();
  const current = session.current && files.get(session.current.key);
  await saveCurrent();
  for (const file of Object.keys(dirty)) {
    if (useCodeEditor.getState().root !== root) return;
    if (file !== current?.file) await saveFile(file);
  }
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

/** Change the document, even if neither group currently displays it. */
function replaceText(f: FileState, text: string) {
  const change = minimalChange(f.state.doc.toString(), text.replace(/\r\n/g, "\n"));
  if (change.from === change.to && !change.insert) return;
  const spec = { changes: change, userEvent: "input.format" };
  const view = shownIn(f);
  if (view) view.dispatch(spec);
  else {
    const tr = f.state.update(spec);
    f.state = tr.state;
    mirror(f, tr.changes);
    track(f);
  }
}

function track(f: FileState) {
  const b = session.bases.get(f.key);
  if (!b || f.root !== useCodeEditor.getState().root || f.state.readOnly) return;
  markBuffer(f.file, f.state.doc.eq(b.baseDoc) ? null : f.state.doc.toString(), b.base);
}

/** Apply a formatter result only to the same open document and revision. */
async function format(f: FileState, b: FileBase, onSave: boolean) {
  const doc = f.state.doc;
  const base = b.base;
  const result = await formatWithProject(f.root, f.file, serialize(doc.toString(), base));
  const now = forKey(f.key);
  if (!now || session.bases.get(f.key) !== b || b.base !== base || f.root !== useCodeEditor.getState().root) return;
  formatWarnings(f.root, f.file, result, onSave);
  if (result.text === undefined) return;
  if (f.state.doc === doc && now.state.doc.eq(doc)) replaceText(now, result.text);
  else if (!onSave) return;
  return result.text;
}

export async function reformatCurrent(onSave = false): Promise<boolean> {
  const c = session.current;
  const f = c && files.get(c.key);
  const b = f && session.bases.get(f.key);
  if (!f || !b || f.state.readOnly) return false;
  const result = await format(f, b, onSave);
  if (!onSave && session.current?.key === c.key && session.current.view === c.view) c.view.focus();
  return result !== undefined;
}

export async function saveCurrent(): Promise<void> {
  const f = session.current && files.get(session.current.key);
  if (f && !f.state.readOnly && f.root === useCodeEditor.getState().root) await saveFile(f.file, true);
}

const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();
function autoSaveSoon(f: FileState) {
  clearTimeout(saveTimers.get(f.key));
  if (editorPrefs().autoSave !== "delay") return;
  const b = session.bases.get(f.key);
  saveTimers.set(f.key, setTimeout(() => {
    saveTimers.delete(f.key);
    if (session.bases.get(f.key) === b && editorPrefs().autoSave === "delay") void saveFile(f.file);
  }, 1000));
}

/** The in-flight write owns its input, never a reusable EditorView. Newer edits stay dirty. */
async function write(f: FileState, b: FileBase, formatFirst: boolean, reviewed?: string): Promise<boolean> {
  const { root, key, file } = f;
  const base = b.base;
  const input = f.state.doc;
  let text = serialize(input.toString(), base);
  if (formatFirst && formatOnSave() && hasCodeLanguage(file)) {
    const formatted = await format(f, b, true);
    if (formatted !== undefined) text = formatted;
  }
  if (session.bases.get(key) !== b || b.base !== base || useCodeEditor.getState().root !== root) return false;
  if (!useCodeEditor.getState().dirty[file] && reviewed === undefined) return true;
  if (!(await saveBuffer(file, text, reviewed ?? base))) return false;
  b.base = text;
  b.baseDoc = f.state.toText(text);
  const now = forKey(key);
  if (!now || session.bases.get(key) !== b || useCodeEditor.getState().root !== root) return false;
  if (useCodeEditor.getState().active === file) useCodeEditor.setState({ eol: text.includes("\r\n") ? "CRLF" : "LF" });
  track(now);
  return now.state.doc.eq(b.baseDoc);
}

export async function saveFile(file: string, formatFirst = false): Promise<boolean> {
  const { dirty, conflict, root } = useCodeEditor.getState();
  if (!root || conflict === file) return false;
  if (!dirty[file]) return true;
  const f = fileState(root, file);
  const b = f && session.bases.get(f.key);
  if (!f || !b) {
    // An inactive restored tab may not have mounted a CodeMirror state yet.
    const draft = readDraft(root, file);
    if (!draft || !(await saveBuffer(file, serialize(draft.text, draft.base), draft.base))) return false;
    if (useCodeEditor.getState().root !== root || fileState(root, file)) return false;
    markBuffer(file, null);
    return true;
  }
  if (f.state.readOnly) return false;
  if (b.saving) {
    const revision = f.state.doc;
    const saved = await b.saving;
    if (saved || session.bases.get(f.key) !== b || useCodeEditor.getState().conflict === file) return saved;
    if (forKey(f.key)?.state.doc !== revision || session.bases.get(f.key)?.saving) return false;
  }
  try {
    return await (b.saving = write(f, b, formatFirst));
  } finally {
    b.saving = undefined;
  }
}

export function reviewText(root: string, file: string) {
  const f = fileState(root, file);
  const b = f && session.bases.get(f.key);
  return f && b ? { base: b.base, text: f.state.doc.toString() } : readDraft(root, file);
}

/** Overwrite is conditional on the revision actually shown, even on a second conflict. */
export async function resolveConflict(root: string, file: string, local: string, disk: string, action: "reload" | "merge" | "overwrite", merged: string) {
  const f = fileState(root, file);
  const b = f && session.bases.get(f.key);
  if (!f || !b || b.saving || f.state.doc.toString() !== local || root !== useCodeEditor.getState().root || useCodeEditor.getState().conflict !== file) return false;
  if (action === "overwrite") {
    try {
      return await (b.saving = write(f, b, false, disk));
    } finally { b.saving = undefined; }
  }
  b.base = disk;
  b.baseDoc = f.state.toText(disk);
  replaceText(f, action === "merge" ? merged : disk);
  track(f);
  useCodeEditor.setState({ conflict: undefined, closing: undefined });
  return true;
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
  { key: "Mod-Shift-z", run: redo, preventDefault: true },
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
  debugHover: (file, state, pos) => codeUi.debugHover(file, state, pos),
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
      const root = useCodeEditor.getState().root;
      // (the focus moving inside the editor, to its find bar, isn't leaving it)
      setTimeout(() => {
        if (view.dom.contains(document.activeElement) || !useCodeEditor.getState().dirty[file] || useCodeEditor.getState().conflict === file) return;
        if (root === useCodeEditor.getState().root) void saveFile(file, true);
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
      mirror(f, u.changes);
      if (!u.transactions.some((tr) => tr.isUserEvent(FROM_DISK))) {
        track(f);
        autoSaveSoon(f);
      }
    }
    if (twin || session.current?.view !== u.view) return;
    if (u.selectionSet || u.docChanged) {
      for (const w of editorWatchers) w();
      reportCaret(f);
    }
  },
};

export function reportCaret(f: FileState) {
  const { head, from, to, empty } = f.state.selection.main;
  const { doc } = f.state;
  const first = doc.lineAt(from).number;
  const last = doc.lineAt(to);
  // (whole lines selected end at the start of the next one, which isn't part of them)
  const lines: [number, number] | undefined = empty ? undefined : [first, last.from === to && last.number > first ? last.number - 1 : last.number];
  const { line, col } = lineCol(f.state.doc, head);
  const at = nameAt(f.state, head);
  setCaret(at ? { file: f.file, line, col, symbolCol: lineCol(f.state.doc, at.from).col, endCol: lineCol(f.state.doc, at.to).col, name: at.name } : { file: f.file, line, col }, lines);
}

// The history field is immutable. Copy it after mapping the other view's own selection.
function mirror(f: FileState, changes: ViewUpdate["changes"]) {
  const other = files.get(stateKey(f.side === "left" ? "right" : "left", f.key));
  if (!other || other.state.doc.length !== changes.length) return;
  const history = f.state.field(historyField);
  const spec = { changes, userEvent: FROM_TWIN, annotations: Transaction.addToHistory.of(false) };
  const sync = { effects: sharedHistory.reconfigure(historyField.init(() => history)) };
  const view = shownIn(other);
  if (view) {
    view.dispatch(spec);
    view.dispatch(sync);
  } else other.state = other.state.update(spec).state.update(sync).state;
}

/** Told of every change to a file's text in an editor (the Markdown preview follows the typing). */
export const docWatchers = new Set<(file: string, state: EditorState) => void>();

/** A file's text as an editor has it now (unsaved changes too), if one has it open. */
export function editorText(file: string): string | undefined {
  const root = useCodeEditor.getState().root;
  if (root) return fileState(root, file)?.state.doc.toString() ?? readDraft(root, file)?.text;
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

