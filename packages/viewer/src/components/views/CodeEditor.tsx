import { forceLinting } from "@codemirror/lint";
import { EditorSelection, EditorState, Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { ActionIconButton, ContextMenu, type MenuEntry, Spinner } from "@pervidere/design-system";
import { IconAgent, IconCallHierarchy, IconClose, IconCopy, IconCut, IconFormat, IconPaste, IconPlugin, IconRelations, IconSearch, IconType } from "@pervidere/design-system/icons";
import { historyField, selectAll } from "@codemirror/commands";
import type { Snapshot } from "@pervidere/schema";
import { type MouseEvent as ReactMouseEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { fetchSource } from "../../lib/api.ts";
import {
  checkerAnswers,
  closePeek,
  type CodePeek,
  type CodePos,
  elementAt,
  fileNodeId,
  type GroupSide,
  findUsages,
  goToDeclaration,
  goToImplementation,
  goToTypeDefinition,
  openCode,
  openPalette,
  openSearch,
  peekDeclaration,
  showCallHierarchy,
  startRename,
  useCodeEditor,
} from "../../lib/codeEditor.ts";
import { session } from "../../lib/editorSession.ts";
import { currentFileGroup } from "../menus/diffTabMenu.tsx";
import { readDraft } from "../../lib/editorDrafts.ts";
import { docWatchers, editorHooks, FROM_DISK, keyOf, minimalChange, reformatCurrent, reportCaret, sharedHistory, stateKey } from "../../lib/codeEditorSession.ts";
import { useAgent } from "../../lib/agent.ts";
import { useCodeFollow } from "../../lib/codeFollow.ts";
import { keyHint } from "../../lib/keymap.ts";
import { fileCan } from "../../lib/fileViews.ts";
import { COPY_REFERENCE, importStatement, showInSubmenu } from "../menus/elementMenu.tsx";
import { historyEntries } from "../menus/historyMenu.tsx";
import { annotateEntry } from "../blame/blameMenus.tsx";
import { blameApplies, showCommitForLine } from "../../lib/blame.ts";
import { editorLanguage } from "../../lib/editorThemes.ts";
import { useLanguagesVersion } from "../../lib/pluginLanguages.ts";
import { pluginMenuEntries } from "../../lib/plugins.ts";
import { editorPrefs, useEditorPrefs } from "../../lib/editorPrefs.ts";
import { changedLinesIn, changeFrom, changeInSight, codeExtensions, type DiffMark, diffAgainst, emptyPage, indentConf, indentExtensions, liveChanges, liveOriginal, mergeConf, offsetOf, setDiffMarks, setLitLines, setLiveOriginal, setPeek, withTabSize } from "../../lib/codeMirror.ts";
import { hunkAtLine, quickHunks, revertChange, stepHunk } from "../../lib/quickDiff.ts";
import { copyText, groups } from "../menus/menuParts.ts";
import { QuickDiffPeek } from "./QuickDiff.tsx";
import { type QuickDiffActions, quickDiffEntries } from "./quickDiffMenu.tsx";
import { useDiskVersion } from "../../lib/diskFiles.ts";
import { useFileChange, useGitStatus } from "../../lib/gitStatus.ts";
import { publishChanges } from "../../lib/diffChanges.ts";
import { focusUnlessMenu } from "../../lib/focusReturn.ts";
import { DEFAULT_FORMATTER, formatterKnown, loadFormatter } from "../../lib/formatter.ts";
import { isComparison, sourceOf } from "../../lib/diff.ts";
import { type DiffLine, diffLines } from "../../lib/lineDiff.ts";
import { useBaseCompare } from "../../lib/baseCompare.ts";
import { hunkAnchor, revertEdit } from "../../lib/baseDelta.ts";
import { BasePeek } from "../compare/BaseCompare.tsx";
import { useBaseHunks } from "../compare/baseMenu.tsx";
import { lexSource } from "../../lib/syntax.ts";
import { useExplorer } from "../../store.ts";
import { hasKeyLevels } from "../../lib/codeFiles.ts";
import { keyLevels, keyPathOf } from "../../lib/keyLevels.ts";
import { ChangeStrip, keepItems, LIT_MS, useStripBox } from "./ChangeStrip.tsx";
import { changeStepEntries } from "./changeStripMenu.tsx";
import { isWholeChange, type LineChange, lineLabel, type StripItem } from "../../lib/changeStrip.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { StickyScroll } from "./StickyScroll.tsx";
import { ReadOnlyBadge, type ReadOnlyWhy } from "./ReadOnlyBadge.tsx";


type Source = { key: string; text?: string; truncated?: boolean; missing?: boolean; binary?: boolean; size?: number; error?: string; cached?: boolean };

/** The files read lately (root|sha|file → what the server sent), the last used last; a few dozen kept, none over 1 MB. */
const readCache = new Map<string, Omit<Source, "key">>();
const READ_CACHE_MAX = 40;
const READ_CACHE_FILE_MAX = 1_000_000;
function remember(file: string, r: Omit<Source, "key">) {
  readCache.delete(file);
  if (r.truncated || (r.text?.length ?? 0) > READ_CACHE_FILE_MAX) return;
  readCache.set(file, r);
  if (readCache.size > READ_CACHE_MAX) readCache.delete(readCache.keys().next().value!);
}

/**
 * A file's text for the version on screen; read again when it changes on disk (lib/diskFiles.ts) and
 * when the project is (another snapshot). A file
 * read before (a tab shown again, the next snapshot) comes from the cache at once and is read again
 * in the background: when the disk's text changed, the new one follows (the editor takes it).
 */
function useSource(snapshot: Snapshot, file: string | undefined, rev: string | undefined): Source | undefined {
  const sha = sourceOf(snapshot).sha;
  // files written here (a rename) are read again at once, before the project's next snapshot
  const written = useCodeEditor((s) => s.written);
  const key = `${snapshot.rootDir}|${sha}|${file}|${rev}|${written}`;
  const cacheKey = `${snapshot.rootDir}|${sha}|${file}`;
  // (not in the key: the text on screen stays until the new one is read)
  const disk = useDiskVersion(snapshot.rootDir, file, sha);
  const [state, setState] = useState<Source>();
  const cached = file ? readCache.get(cacheKey) : undefined;
  // (one object per key and cache entry: the editor's effects run on a change of it)
  // (`cached`: not read from the disk this time, so never taken as the disk's change by the editor)
  const fromCache = useMemo(() => (cached ? { key, ...cached, cached: true } : undefined), [key, cached]);
  const shown = state?.key === key ? state : fromCache;
  const shownRef = useRef(shown);
  useLayoutEffect(() => {
    shownRef.current = shown;
  });
  useEffect(() => {
    if (!file) return;
    let live = true;
    const skey = keyOf(snapshot.rootDir, sha, file);
    const read = async (): Promise<Awaited<ReturnType<typeof fetchSource>>> => {
      const { base, saving } = session.bases.get(skey) ?? {};
      const r = await fetchSource(snapshot.rootDir, sha, file);
      // saved here meanwhile: what was read may be from before the save, and would undo it on screen
      const now = session.bases.get(skey);
      if (live && now && (now.saving || saving || (base !== undefined && now.base !== base))) {
        await now.saving?.catch(() => false);
        if (live) return read();
      }
      return r;
    };
    read()
      .then((r) => {
        const cur = shownRef.current;
        const same = !!cur && cur.key === key && !cur.error && cur.text === r.text && !!cur.truncated === !!r.truncated && !!cur.missing === !!r.missing && !!cur.binary === !!r.binary;
        remember(cacheKey, same ? (readCache.get(cacheKey) ?? r) : r);
        if (!live) return;
        // the text shown (from the cache) is the disk's, and the editor's too: kept as it is, nothing
        // redone; else the read one, which the editor takes as the disk's (saved here since, changed elsewhere)
        const base = session.bases.get(skey)?.base;
        setState(same && (base === undefined || base === r.text) ? cur : { key, ...r });
      })
      .catch((e: Error) => {
        readCache.delete(cacheKey);
        if (live) setState({ key, error: e.message });
      });
    return () => {
      live = false;
    };
  }, [key, cacheKey, snapshot.rootDir, sha, file, disk]);
  return shown;
}

const TOO_LONG: ReadOnlyWhy = {
  why: "The file is over 2 MB: only its first 2 MB are shown, and saving them would cut off the rest.",
  fix: "To edit it, use another editor.",
};

/**
 * The file shown, editable (the working tree; a commit or a comparison's base read only): one
 * CodeMirror view, each tab's state swapped in. Problems while typing, completions, hover, the IDE's
 * keys and ⌘-click on its names (lib/codeEditor.ts), ⌘S saves.
 */
export function Editor({ snapshot, file, rev, side, focused }: { snapshot: Snapshot; file: string; rev: string | undefined; side: GroupSide; focused: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView>(undefined);
  /** Where the file on screen was scrolled to last. */
  const scrolled = useRef<ReturnType<EditorView["scrollSnapshot"]>>(undefined);
  const loaded = useSource(snapshot, file, rev);
  const sha = sourceOf(snapshot).sha;
  const key = keyOf(snapshot.rootDir, sha, file);
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; pos: CodePos }>();
  // the change bars' quick diff (lib/quickDiff.ts): the change open under its lines, the bar's menu
  const [quick, setQuick] = useState<{ skey: string; at: number }>();
  const [barMenu, setBarMenu] = useState<{ at: { x: number; y: number }; index: number }>();
  const barPress = useRef<(line: number, at: { x: number; y: number }, menu: boolean) => boolean>(() => false);
  const layoutChanged = useRef<() => void>(() => undefined);
  const reveal = useCodeEditor((s) => s.reveal);
  const handled = useRef<number | undefined>(undefined);
  const peek = useCodeEditor((s) => (s.peek?.file === file ? s.peek : undefined));
  const diffOn = useCodeEditor((s) => !!s.diff[file]) && !isComparison(snapshot);
  const original = useOriginal(snapshot, file, loaded?.text, diffOn);
  const marks = useDiffMarks(snapshot, file, loaded?.text);
  const sticky = useEditorPrefs((p) => p.stickyScroll);
  const followScroll = useCodeFollow((s) => s.scrollTo === file);
  // a plugin language on or off: `data-pv-lang` follows (F5), and whether the file edits
  useLanguagesVersion();
  // (a file with no language here, `.gitignore` or `.env`, edits as plain text; a binary one shows no text)
  const editable = checkerAnswers(snapshot);

  // one view per editor group
  useEffect(() => {
    const view = new EditorView({ parent: host.current! });
    viewRef.current = view;
    session.views.set(view, { side, menu: (at, pos) => setMenu({ at, pos }), changeBar: (line, at, menu) => barPress.current(line, at, menu), layout: () => layoutChanged.current() });
    const onScroll = () => void (view.scrollDOM.clientHeight && (scrolled.current = view.scrollSnapshot()));
    view.scrollDOM.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      view.scrollDOM.removeEventListener("scroll", onScroll);
      if (session.current?.view === view) session.current = undefined;
      session.views.delete(view);
      view.destroy();
    };
  }, [side]);
  const skey = stateKey(side, key);

  // the file's state on screen: kept from before (instant), else made when its text arrives (or
  // from the other group's, when it has the file open: the same text, kept in step)
  useEffect(() => {
    const view = viewRef.current!;
    const entry = session.views.get(view)!;
    if (entry.skey && entry.skey !== skey) {
      const previous = session.files.get(entry.skey);
      // (while the next file is read the editor is hidden and says 0: where it was last seen, then)
      if (previous && previous.state === view.state) previous.scroll = view.scrollDOM.clientHeight ? view.scrollSnapshot() : (scrolled.current ?? previous.scroll);
      scrolled.current = undefined;
    }
    let f = session.files.get(skey);
    const text = loaded?.text;
    const twin = session.files.get(stateKey(side === "left" ? "right" : "left", key));
    const draft = !f && !twin && editable ? readDraft(snapshot.rootDir, file) : undefined;
    if (!f && (draft || (!loaded?.binary && (text !== undefined || twin)))) {
      // (stylesheets: read only for now)
      const readOnly = !editable || !!loaded?.truncated;
      // indentation: the project formatter's when known, else asked and set when it answers
      const fmt = formatterKnown(snapshot.rootDir, file);
      const history = twin?.state.field(historyField);
      const state = EditorState.create({
        doc: twin?.state.doc ?? draft?.text ?? text,
        selection: twin?.state.selection,
        extensions: [codeExtensions(file, readOnly, editorHooks, (fmt ?? DEFAULT_FORMATTER).indent), sharedHistory.of(history ? historyField.init(() => history) : [])],
      });
      f = { root: snapshot.rootDir, file, key, side, state };
      session.files.set(skey, f);
      if (!fmt)
        void loadFormatter(snapshot.rootDir, file).then((info) => {
          const now = session.files.get(skey);
          if (!now || info.indent.tabs === DEFAULT_FORMATTER.indent.tabs && info.indent.width === DEFAULT_FORMATTER.indent.width) return;
          const effects = indentConf.reconfigure(indentExtensions(withTabSize(info.indent, editorPrefs().tabSize)));
          const shown = [...session.views].find(([, e]) => e.skey === skey)?.[0];
          if (shown) shown.dispatch({ effects });
          else now.state = now.state.update({ effects }).state;
        });
      if (!session.bases.has(key)) session.bases.set(key, { base: draft?.base ?? text ?? state.doc.toString(), baseDoc: draft ? state.toText(draft.base) : state.doc });
    }
    if (!f) {
      // reading it (or it can't be read): an empty page meanwhile
      entry.skey = undefined;
      if (view.state.doc.length || view.state.facet(EditorState.readOnly) === false) view.setState(emptyPage());
      return;
    }
    entry.skey = skey;
    if (view.state !== f.state) {
      view.setState(f.state);
      if (f.scroll) view.dispatch({ effects: f.scroll });
    }
    // the disk's text changed (saved elsewhere, a rename, git): taken unless there are unsaved changes
    // (the other group's editor follows: the change is mirrored)
    const b = session.bases.get(key)!;
    if (text !== undefined && text !== b.base && !loaded?.cached && !loaded?.truncated && !loaded?.missing && !b.saving && f.state.doc.eq(b.baseDoc)) {
      b.base = text;
      view.dispatch({ changes: minimalChange(f.state.doc.toString(), text.replace(/\r\n/g, "\n")), annotations: [Transaction.userEvent.of(FROM_DISK), Transaction.addToHistory.of(false)] });
      b.baseDoc = view.state.doc;
    }
  }, [skey, key, side, loaded, editable, file, snapshot.rootDir]);
  const shown = () => !!viewRef.current && session.views.get(viewRef.current)?.skey === skey;

  // the focused group's editor is the one ⌘S, ⌘F and the moves act on
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !focused || !shown()) return;
    session.current = { view, key: skey };
    const f = session.files.get(skey);
    if (f && handled.current === reveal) reportCaret(f);
    if (f) useCodeEditor.setState({ eol: session.bases.get(key)?.base.includes("\r\n") ? "CRLF" : "LF" });
    if (import.meta.env.DEV) (window as unknown as { __pvEditor?: EditorView }).__pvEditor = view;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `shown` reads the session
  }, [focused, skey, loaded]);

  // another snapshot (files changed elsewhere): problems asked again
  useEffect(() => {
    const view = viewRef.current;
    if (view && shown() && editable) forceLinting(view);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `shown` reads the session
  }, [snapshot, loaded, skey, editable]);

  // diff marks while comparing or with Claude's changes (against "before Claude"); else bars against HEAD (or the base branch) for a changed file, kept
  // in step as you type — not while the file is shown as a diff (that has its own)
  const diffShown = diffOn && original?.text !== undefined;
  useEffect(() => {
    const view = viewRef.current;
    if (view && shown()) view.dispatch({ effects: setDiffMarks.of(diffShown ? null : (marks ?? null)) });
    // following Claude: its first change scrolled to (⅓ down)
    if (view && shown() && !diffShown && marks?.size && useCodeFollow.getState().scrollTo === file) {
      useCodeFollow.setState({ scrollTo: undefined });
      const first = Math.min(...marks.keys());
      if (first <= view.state.doc.lines) view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.line(first).from, { y: "start", yMargin: view.dom.clientHeight / 3 }) });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `shown` reads the session
  }, [marks, loaded, skey, diffShown, followScroll]);
  const live = !diffShown && original?.text !== undefined ? original.text : null;
  useEffect(() => {
    const view = viewRef.current;
    if (view && shown() && liveOriginal(view.state) !== live) view.dispatch({ effects: setLiveOriginal.of(live) });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `shown` reads the session
  }, [live, loaded, skey]);

  // the file as a diff against HEAD (the Changes view): on, off, or against another original
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !shown()) return;
    const entry = session.files.get(skey);
    if (!entry) return;
    const want = diffShown ? original!.text! : undefined;
    if (merged.get(entry) === want) return void (focused && publishChanges(file, view.state));
    view.dispatch({ effects: mergeConf.reconfigure(want === undefined ? [] : diffAgainst(want, (v) => focusedView() === v && publishChanges(file, v.state))) });
    merged.set(entry, want);
    if (focused) publishChanges(file, view.state);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `shown` reads the session
  }, [diffShown, original, loaded, skey, focused]);

  // Only an explicit navigation target replaces the selection. Re-reads must not replay it.
  useEffect(() => {
    const view = viewRef.current;
    // (the other group's jump too: a tree pick opens the site in the Code beside it, the focus staying on the tree)
    const r = useCodeEditor.getState().revealIn;
    const theirs = !focused && r?.side === side && r.n === reveal;
    if (!view || !shown() || (!focused && !theirs)) return;
    if (handled.current === reveal) return;
    handled.current = reveal;
    const caret = r?.side === side && r.n === reveal ? useCodeEditor.getState().caret[file] : undefined;
    if (caret) {
      const pos = offsetOf(view.state.doc, caret.line, caret.col ?? 0);
      const coords = view.coordsAtPos(pos);
      const box = view.scrollDOM.getBoundingClientRect();
      const visible = !!coords && coords.top >= box.top + 20 && coords.bottom <= box.bottom - 20;
      const sel = view.state.selection.main;
      view.dispatch({
        selection: sel.empty && sel.head === pos ? undefined : EditorSelection.cursor(pos),
        effects: visible ? [] : EditorView.scrollIntoView(pos, { y: "center" }),
      });
    }
    const f = session.files.get(skey);
    if (f && focused) reportCaret(f);
    if (theirs) return;
    // (a click in the tree or a result list shows the file and keeps the keys there: Enter moves here)
    if (useCodeEditor.getState().quietReveal === reveal) return;
    // the keys act on the code: focus it — unless typing elsewhere, or in the Live preview's page (clicked
    // while the file was still loading: its keys, scrolling too, stay there)
    // (and unless a menu opened while the file was loading: it would close under the pointer)
    focusUnlessMenu(() => {
      const active = document.activeElement as HTMLElement | null;
      if (shown() && (!active?.closest("input, textarea, iframe, [role=dialog]") || active.closest(".cm-editor"))) view.focus();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on a jump, the tab shown or its text arriving
  }, [reveal, loaded, skey, file]);

  // a diff just asked for: its change on screen (one near the end of a long file looked like no diff at all).
  // After the jump above, which goes to the line asked for
  const diffGo = useCodeEditor((s) => (s.diffGo?.file === file ? s.diffGo : undefined));
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !focused || !shown() || !diffGo || !diffShown) return;
    useCodeEditor.setState({ diffGo: undefined });
    if (diffGo.inSight && changeInSight(view)) return;
    const pos = changeFrom(view.state, diffGo.line);
    if (pos !== undefined) view.dispatch({ selection: EditorSelection.cursor(pos), effects: EditorView.scrollIntoView(pos, { y: "center" }) });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `shown` reads the session
  }, [diffGo, diffShown, original, loaded, skey, focused]);

  // peek declaration: a block under the line, filled by React (in the focused group)
  const peekHere = focused ? peek : undefined;
  const peekDom = useMemo(() => (peekHere ? document.createElement("div") : undefined), [peekHere]);
  // compare with master (lib/baseCompare.ts): the base's lines in the same kind of block, under the change
  const baseOpen = useBaseCompare((s) => (s.open?.where === "code" ? s.open : undefined));
  const baseNode = baseOpen ? snapshot.nodes[baseOpen.id] : undefined;
  const baseHunks = useBaseHunks(baseNode?.filePath === file ? baseNode.id : undefined);
  const baseAt = baseHunks.length ? Math.min(baseOpen?.hunk ?? 0, baseHunks.length - 1) : 0;
  const baseLine = focused && !peekHere && baseNode && baseHunks[baseAt] ? hunkAnchor(baseHunks[baseAt]!, baseNode.loc?.line ?? 1) : undefined;
  const basePeekOn = baseLine !== undefined;
  // the quick diff: open in this group's file while no declaration peek is (and not in a diff tab, which shows every change)
  const quickOn = !!quick && quick.skey === skey && !peekHere && !diffShown;
  const [docTick, setDocTick] = useState(0);
  useEffect(() => {
    if (!quickOn) return;
    const watch = (f: string) => void (f === file && setDocTick((n) => n + 1));
    docWatchers.add(watch);
    return () => void docWatchers.delete(watch);
  }, [quickOn, file]);
  const quickData = useMemo(() => {
    const view = viewRef.current;
    const ch = quickOn && view ? liveChanges(view.state) : undefined;
    return ch && view ? quickHunks(ch.a, view.state.doc, ch.chunks) : undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `docTick` / `loaded`: the text changed
  }, [quickOn, docTick, loaded]);
  const quickHunk = quickData?.length && quick ? quickData[Math.min(quick.at, quickData.length - 1)] : undefined;
  const quickShown = !!quickHunk;
  const quickDom = useMemo(() => (quickShown ? document.createElement("div") : undefined), [quickShown]);
  useEffect(() => {
    if (!quickOn) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector("[role=menu]")) return;
      if ((e.target as HTMLElement | null)?.closest?.(".cm-search, .cm-tooltip, [role=dialog]")) return;
      setQuick(undefined);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [quickOn]);
  // the peek as wide as the code on screen (a block widget is as wide as the longest line)
  const [peekW, setPeekW] = useState<number>();
  useEffect(() => {
    const view = viewRef.current;
    if ((!basePeekOn && !quickShown) || !view) return;
    const measure = () => setPeekW(peekWidth(view));
    const ro = new ResizeObserver(measure);
    ro.observe(view.scrollDOM);
    measure();
    return () => ro.disconnect();
  }, [basePeekOn, quickShown]);
  const baseDom = useMemo(() => (basePeekOn ? document.createElement("div") : undefined), [basePeekOn]);
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !shown()) return;
    view.dispatch({
      effects: setPeek.of(
        peekHere && peekDom ? { line: peekHere.line, dom: peekDom } : quickHunk && quickDom ? { line: quickHunk.anchor, dom: quickDom } : baseLine !== undefined && baseDom ? { line: baseLine, dom: baseDom } : null,
      ),
    });
    // the change in view
    if (!peekHere && !quickHunk && baseLine !== undefined && baseLine <= view.state.doc.lines) view.dispatch({ effects: EditorView.scrollIntoView(view.state.doc.line(baseLine).from, { y: "center" }) });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `shown` reads the session
  }, [peekHere, peekDom, baseLine, baseDom, quickHunk?.anchor, quickDom, loaded, skey]);
  const revertHunk = (hunk: DiffLine[]) => {
    const view = viewRef.current;
    if (!view || !writable) return;
    const doc = view.state.doc;
    const edit = revertEdit(hunk, doc.toString().split("\n"));
    if (!edit) return void useExplorer.getState().notify("The file changed since: save it, then compare again", "warning");
    const text = edit.lines.join("\n");
    const change =
      edit.to >= edit.from
        ? edit.lines.length
          ? { from: doc.line(edit.from).from, to: doc.line(edit.to).to, insert: text }
          : edit.to < doc.lines
            ? { from: doc.line(edit.from).from, to: doc.line(edit.to + 1).from, insert: "" }
            : { from: edit.from > 1 ? doc.line(edit.from - 1).to : 0, to: doc.line(edit.to).to, insert: "" }
        : edit.from <= doc.lines
          ? { from: doc.line(edit.from).from, insert: `${text}\n` }
          : { from: doc.length, insert: `\n${text}` };
    view.dispatch({ changes: change, userEvent: "input.revert", scrollIntoView: true });
  };

  // the menu replaces the browser's, so the clipboard is ours to offer (VS Code's and IntelliJ's editor menus end with it)
  const writable = editable && !loaded?.truncated;
  const clip = {
    selected: () => {
      const v = viewRef.current;
      const r = v?.state.selection.main;
      return v && r && !r.empty ? v.state.sliceDoc(r.from, r.to) : "";
    },
    copy: () => void navigator.clipboard?.writeText(clip.selected()),
    cut: () => {
      const v = viewRef.current;
      const text = clip.selected();
      if (!v || !text) return;
      void navigator.clipboard?.writeText(text).then(() => v.dispatch(v.state.replaceSelection(""), { userEvent: "delete.cut", scrollIntoView: true }));
    },
    paste: () => {
      const v = viewRef.current;
      void navigator.clipboard
        ?.readText()
        .then((text) => v && text && v.dispatch(v.state.replaceSelection(text), { userEvent: "input.paste", scrollIntoView: true }))
        .catch(() => useExplorer.getState().notify(`Pasting needs clipboard access: ${keyHint("paste")} works without it`, "warning"));
    },
    selectAll: () => {
      const v = viewRef.current;
      if (!v) return;
      v.focus();
      selectAll(v);
    },
  };

  const note = !(editable && useCodeEditor.getState().dirty[file]) && !session.files.has(skey) && !session.files.has(stateKey(side === "left" ? "right" : "left", key))
    ? !loaded
      ? <><Spinner size="xs" /> Reading {file}…</>
      : loaded.error
        ? `Couldn't read ${file}: ${loaded.error}`
        : loaded.missing
          ? `${file} isn't there in the ${sourceOf(snapshot).label}.`
          : loaded.binary
            ? `${file} is a binary file (${formatBytes(loaded.size ?? 0)}): it can't be shown as text.`
            : undefined
    : undefined;
  // the change marks beside the scrollbar (contract IDE-101): where each change is in the whole file
  // (a new or deleted file has none; what its bars are against: a comparison's base, else the Changes view's)
  const gitFiles = useGitStatus((s) => (s.dir === snapshot.rootDir ? s.status?.files : undefined));
  const whole = useMemo(() => isWholeChange(file, snapshot.diff ? snapshot.diff.files : gitFiles), [file, snapshot, gitFiles]);
  const [stripItems, setStripItems] = useState<(StripItem & LineChange)[]>([]);
  const strip = useStripBox(
    () => viewRef.current?.scrollDOM,
    !note && !whole,
    () => {
      const view = viewRef.current;
      const next = view && shown()
        ? changedLinesIn(view.state).map((c) => {
            const a = view.lineBlockAt(view.state.doc.line(c.from).from);
            const b = view.lineBlockAt(view.state.doc.line(c.to).from);
            return { ...c, key: `${c.kind}:${c.from}`, label: lineLabel(c), top: a.top + view.documentPadding.top, height: c.kind === "removed" && !diffShown ? 0 : b.bottom - a.top };
          })
        : [];
      setStripItems((old) => keepItems(next)(old) as (StripItem & LineChange)[]);
    },
  );
  // (once a frame, after the editor's own update: it can't be asked where its lines are during one)
  const frame = useRef(0);
  useLayoutEffect(() => {
    layoutChanged.current = () => {
      cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(strip.measure);
    };
  });
  useEffect(() => {
    layoutChanged.current();
    return () => cancelAnimationFrame(frame.current);
  }, [skey, loaded, live, marks, diffShown]);
  const unlight = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(unlight.current), []);
  const goToMark = (i: number) => {
    const view = viewRef.current;
    const c = stripItems[i];
    if (!view || !c || !shown() || c.to > view.state.doc.lines) return;
    const line = view.state.doc.line(c.from);
    // a change higher than the view: from its top
    const tall = c.height > view.scrollDOM.clientHeight * 0.8;
    const middle = view.state.doc.line(Math.floor((c.from + c.to) / 2));
    view.dispatch({ effects: [setLitLines.of(c), EditorView.scrollIntoView(tall ? line.from : middle.from, tall ? { y: "start", yMargin: 60 } : { y: "center" })] });
    clearTimeout(unlight.current);
    unlight.current = setTimeout(() => view.dom.isConnected && view.dispatch({ effects: setLitLines.of(null) }), LIT_MS);
  };
  const markMenu = (i: number, e: ReactMouseEvent) => {
    const hunk = hunksNow()?.hunks[i];
    const steps = changeStepEntries(i, stripItems.length, goToMark);
    const c = stripItems[i];
    // a change against HEAD has the change bar's own actions too (its steps go by the strip)
    const own = hunk && c && !marks?.size && !diffShown ? quickDiffEntries(hunk, stripItems.length, quickActions(i, true)).filter((x) => x.type !== "item" || !["qd-prev", "qd-next", "qd-close"].includes(x.value)) : [];
    openMenu(e, own.length ? [...steps, ...own] : steps, c?.label);
  };

  /** The live changes against HEAD as the quick diff shows them, now. */
  const hunksNow = () => {
    const view = viewRef.current;
    const ch = view && shown() ? liveChanges(view.state) : undefined;
    return view && ch ? { view, ch, hunks: quickHunks(ch.a, view.state.doc, ch.chunks) } : undefined;
  };
  /** Opens the quick diff on a change; `move`: the caret to it, and it in view. */
  const openQuick = (i: number, move: boolean) => {
    if (peek) closePeek();
    setQuick({ skey, at: i });
    const h = hunksNow();
    const hk = h?.hunks[i];
    if (!h || !hk || !move) return;
    const doc = h.view.state.doc;
    h.view.dispatch({ selection: { anchor: doc.line(hk.fromLine).from }, effects: EditorView.scrollIntoView(doc.line(Math.min(hk.anchor, doc.lines)).from, { y: "center" }) });
  };
  const quickActions = (i: number, inPeek: boolean): QuickDiffActions => ({
    show: inPeek || (quickOn && quick?.at === i) ? undefined : () => openQuick(i, false),
    step: (by) => {
      const n = hunksNow()?.hunks.length ?? 0;
      if (n) openQuick(stepHunk(i, by, n), true);
    },
    copyOld: () => {
      const hk = hunksNow()?.hunks[i];
      if (hk) copyText(hk.oldLines.join("\n"), "the old text");
    },
    ask: () => {
      const hk = hunksNow()?.hunks[i];
      if (hk) useAgent.getState().attachLines(file, hk.fromLine, hk.toLine);
    },
    revert: writable
      ? () => {
          const h = hunksNow();
          const c = h?.ch.chunks[i];
          if (!h || !c) return;
          h.view.dispatch({ changes: revertChange(h.ch.a, h.view.state.doc, c, h.view.state.lineBreak), userEvent: "input.revert", scrollIntoView: true });
          setQuick(undefined);
          h.view.focus();
        }
      : undefined,
    close: inPeek || (quickOn && quick?.at === i) ? () => setQuick(undefined) : undefined,
  });
  // a press on a change bar (codeMirror.ts `diffGutter`): a click opens / closes its quick diff, a right-click its menu
  useLayoutEffect(() => {
    barPress.current = (line, at, asMenu) => {
      const h = hunksNow();
      const i = h ? hunkAtLine(h.hunks, line) : undefined;
      if (i === undefined) return false;
      if (asMenu) setBarMenu({ at, index: i });
      else if (quickOn && quick?.at === i) setQuick(undefined);
      else openQuick(i, false);
      return true;
    };
  });

  const menuEntries = (pos: CodePos): MenuEntry[] => {
    const el = elementAt(pos.file, pos.line);
    const hasSelection = !!clip.selected();
    const sel = viewRef.current?.state.selection.main;
    const doc = viewRef.current?.state.doc;
    const lines = sel && doc && !sel.empty ? ([doc.lineAt(sel.from).number, doc.lineAt(sel.to).number] as const) : el?.loc && el.endLine ? ([el.loc.line, el.endLine] as const) : ([pos.line, pos.line] as const);
    const abs = `${snapshot.rootDir.replace(/\/$/, "")}/${file}`;
    const keyPath = hasKeyLevels(file) && viewRef.current && doc ? keyPathOf(keyLevels(viewRef.current.state, offsetOf(doc, pos.line, pos.col))) : "";
    const copy: MenuEntry = {
      type: "submenu",
      value: "copy",
      label: COPY_REFERENCE,
      icon: <IconCopy size={14} />,
      entries: [
        ...(keyPath ? [{ type: "item" as const, value: "copy:keypath", label: "Key path", hint: keyPath, onSelect: () => copyText(keyPath, "key path") }] : []),
        ...(pos.name ? [{ type: "item" as const, value: "copy:name", label: "Name", hint: pos.name, onSelect: () => copyText(pos.name!, "name") }] : []),
        { type: "item", value: "copy:rel", label: "Relative path", onSelect: () => copyText(file, "relative path") },
        { type: "item", value: "copy:abs", label: "Absolute path", onSelect: () => copyText(abs, "path") },
        { type: "item", value: "copy:line", label: "Path:line", hint: `:${pos.line}`, onSelect: () => copyText(`${file}:${pos.line}`, "path and line") },
        ...((imp) => (imp ? [{ type: "item" as const, value: "copy:import", label: "Import statement", hint: el!.name, onSelect: () => copyText(imp, "import") }] : []))(el ? importStatement(el) : undefined),
      ],
    };
    const target = el?.id ?? fileNodeId(snapshot, file);
    const showIn = target ? showInSubmenu(target) : undefined;
    return groups(
      // a diff tab (from Changes): back to the file's current code (AC3)
      currentFileGroup(file, diffOn),
      [
        { type: "item", value: "decl", label: "Go to declaration", icon: <IconRelations size={14} />, hint: keyHint("declaration"), disabled: !pos.name, onSelect: () => void goToDeclaration(pos, pos.name!) },
        { type: "item", value: "peek", label: "Peek declaration", hint: keyHint("peek"), disabled: !pos.name, onSelect: () => void peekDeclaration(pos, pos.name!) },
        { type: "item", value: "impl", label: "Go to implementation", hint: keyHint("implementation"), disabled: !pos.name, onSelect: () => void goToImplementation(pos, pos.name!) },
        { type: "item", value: "type", label: "Go to type definition", icon: <IconType size={14} />, hint: keyHint("typeDefinition"), disabled: !pos.name, onSelect: () => void goToTypeDefinition(pos, pos.name!) },
        { type: "item", value: "uses", label: "Find usages", icon: <IconSearch size={14} />, hint: keyHint("usages"), disabled: !pos.name, onSelect: () => void findUsages(pos, pos.name!) },
        { type: "item", value: "calls", label: "Show call hierarchy", icon: <IconCallHierarchy size={14} />, hint: keyHint("callHierarchy"), disabled: !el || el.kind === "type" || !fileCan(snapshot, useExplorer.getState().index, file).calls, onSelect: () => void showCallHierarchy(pos.file, pos.line) },
        ...historyEntries(file),
        // git blame (GT2): also here, so the keyboard (⇧F10) reaches it
        ...(writable && blameApplies() ? [{ type: "item" as const, value: "blame-line", label: `Show commit for line ${pos.line}`, onSelect: ((at) => () => void setTimeout(() => void showCommitForLine(file, pos.line, at), 0))(menu?.at ?? { x: 200, y: 200 }) }, annotateEntry(file)] : []),
      ],
      [
        { type: "item", value: "rename", label: "Rename…", hint: keyHint("rename"), disabled: !pos.name || !editable, onSelect: () => startRename(pos, pos.name!) },
        { type: "item", value: "format", label: "Format document", icon: <IconFormat size={14} />, hint: keyHint("format"), disabled: !writable, onSelect: () => void reformatCurrent() },
      ],
      [
        { type: "item", value: "search", label: pos.name ? `Find "${pos.name}" in files` : "Find in files…", icon: <IconSearch size={14} />, hint: keyHint("findInFiles"), onSelect: () => openSearch(pos.name ?? "") },
        { type: "item", value: "symbol", label: "Go to symbol in file…", hint: keyHint("symbolInFile"), onSelect: () => openPalette("symbols") },
        { type: "item", value: "line", label: "Go to line…", hint: keyHint("line"), onSelect: () => openPalette("line") },
      ],
      [
        { type: "item", value: "cut", label: "Cut", icon: <IconCut size={14} />, hint: keyHint("cut"), disabled: !hasSelection || !writable, onSelect: clip.cut },
        { type: "item", value: "clip-copy", label: "Copy", icon: <IconCopy size={14} />, hint: keyHint("copy"), disabled: !hasSelection, onSelect: clip.copy },
        { type: "item", value: "paste", label: "Paste", icon: <IconPaste size={14} />, hint: keyHint("paste"), disabled: !writable, onSelect: clip.paste },
        { type: "item", value: "select-all", label: "Select all", hint: keyHint("selectAll"), onSelect: clip.selectAll },
      ],
      [copy, ...(showIn ? [showIn] : [])],
      [
        {
          type: "item",
          value: "ask",
          label: hasSelection ? "Ask Claude about selection" : el ? `Ask Claude about ${el.name}` : "Ask Claude about this line",
          icon: <IconAgent size={14} />,
          onSelect: () => (!hasSelection && el ? useAgent.getState().attach([el.id]) : useAgent.getState().attachLines(file, lines[0], lines[1])),
        },
      ],
      // the running plugins' entries (D11): last, named by their plugin; more than 4 fold into one submenu
      ((entries) => (entries.length > 4 ? [{ type: "submenu" as const, value: "plugins", label: "Plugins", icon: <IconPlugin size={14} />, entries }] : entries))(
        pluginMenuEntries(file).map((e): MenuEntry => ({ type: "item", value: `plugin:${e.key}`, label: e.label, hint: e.hint, onSelect: e.run })),
      ),
    );
  };

  return (
    <div className="pv-codev__code" data-pv-lang={editorLanguage(file)} data-readonly={!editable || undefined} data-strip-host="" aria-label={`Code of ${file}`}>
      <div ref={host} className="pv-codev__cm" hidden={!!note} />
      {!note && sticky && <StickyScroll viewRef={viewRef} snapshot={snapshot} file={file} />}
      {!note && <ChangeStrip box={strip.box} items={stripItems} go={goToMark} menu={markMenu} />}
      {note && <div className="pv-codev__note">{note}</div>}
      {loaded?.truncated && (
        <div className="pv-codev__note">
          <ReadOnlyBadge why={TOO_LONG} /> The file is longer than shown here.
        </div>
      )}
      <ContextMenu at={menu?.at ?? null} onClose={() => setMenu(undefined)} entries={menu ? menuEntries(menu.pos) : []} />
      <ContextMenu
        at={barMenu?.at ?? null}
        onClose={() => setBarMenu(undefined)}
        entries={((h) => (barMenu && h?.hunks[barMenu.index] ? quickDiffEntries(h.hunks[barMenu.index]!, h.hunks.length, quickActions(barMenu.index, false)) : []))(barMenu ? hunksNow() : undefined)}
      />
      {quickHunk && quickDom && quickData &&
        createPortal(
          <QuickDiffPeek
            hunk={quickHunk}
            count={quickData.length}
            actions={quickActions(quickHunk.index, true)}
            width={peekW}
            onMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setBarMenu({ at: { x: e.clientX, y: e.clientY }, index: quickHunk.index });
            }}
          />,
          quickDom,
        )}
      {peekHere && peekDom && createPortal(<PeekBox peek={peekHere} snapshot={snapshot} rev={rev} />, peekDom)}
      {baseLine !== undefined && baseDom && baseNode && createPortal(<BasePeek id={baseNode.id} hunks={baseHunks} at={baseAt} onRevert={writable ? revertHunk : undefined} width={peekW} />, baseDom)}
    </div>
  );
}


const formatBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** Which original each file's editor state is diffed against (undefined: not a diff). */
const merged = new WeakMap<object, string | undefined>();
const focusedView = () => session.current?.view;
/** The originals read lately (useOriginal's key → text): a tab picked again has its diff at once, at the place it was left. */
const originals = new Map<string, { key: string; text?: string; missing?: boolean }>();

/**
 * The text a project file is compared with outside a comparison: at HEAD, or at the merge-base with
 * the base branch (the Changes view's choice), or at an assistant's start for a diff of what it
 * changed and was committed since (`fileChangeOf`). Asked of git only for a file that changed;
 * any other file is as committed. `missing`: a file new since then (all of it added).
 */
function useOriginal(snapshot: Snapshot, file: string, text: string | undefined, diffOn: boolean): { key: string; text?: string; missing?: boolean } | undefined {
  const comparing = isComparison(snapshot);
  // Claude's changes on screen: the bars are against "before Claude" (useDiffMarks), not HEAD;
  // a diff asked for is against HEAD all the same (contract IDE-132)
  const session = !!snapshot.diff?.session && !diffOn;
  const sha = useGitStatus((s) => (s.dir === snapshot.rootDir ? s.status?.compared?.sha : undefined));
  const against = useFileChange(snapshot, file)?.diff;
  const ask = !comparing && !session && !!against;
  // asked again when the commit changes, or when git's counts for the file do (a pull, a revert)
  const key = against?.key ?? `${snapshot.rootDir}|${sha}|${file}|`;
  const [base, setBase] = useState<{ key: string; text?: string; missing?: boolean }>();
  useEffect(() => {
    if (!ask || !against || originals.has(key)) return;
    let live = true;
    fetchSource(snapshot.rootDir, against.sha, against.from)
      .then((r) => {
        const read = { key, text: r.missing ? "" : r.text, missing: r.missing };
        if ((read.text?.length ?? 0) <= READ_CACHE_FILE_MAX) originals.set(key, read);
        if (originals.size > READ_CACHE_MAX) originals.delete(originals.keys().next().value!);
        if (live) setBase(read);
      })
      .catch((e: Error) => {
        if (!live) return;
        setBase({ key });
        if (diffOn) useExplorer.getState().notify(`Can't show the diff of ${file}: its earlier version couldn't be read from git (${e.message}). Press Show file, then Show diff to try again.`, "failed");
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` names everything asked (a diff turned on again asks again: a read that failed)
  }, [ask, key, diffOn]);
  // a file git doesn't list is as committed (or ignored): its text on disk is the original, so the
  // bars show what you type before it's saved
  if (comparing || session || (!sha && !against)) return undefined;
  if (!against) return text === undefined ? undefined : { key, text };
  return originals.get(key) ?? (base?.key === key ? base : undefined);
}

/**
 * While comparing, or with Claude's changes on the working tree (against "before Claude"): each line's
 * change against the base (the file's version compared against).
 */
function useDiffMarks(snapshot: Snapshot, file: string, text: string | undefined): Map<number, DiffMark> | undefined {
  const diff = snapshot.diff;
  const comparing = !!diff && (isComparison(snapshot) || (!!diff.session && !!diff.compared));
  const baseSha = diff?.compared;
  const [compared, setCompared] = useState<{ key: string; text?: string; missing?: boolean; failed?: boolean }>();
  const ckey = `${snapshot.rootDir}|${baseSha}|${file}`;
  useEffect(() => {
    if (!comparing || !baseSha) return;
    let live = true;
    fetchSource(snapshot.rootDir, baseSha, file)
      .then((r) => live && setCompared({ key: ckey, text: r.text, missing: r.missing }))
      // Claude's baseline commit may be gone (git gc): no marks, no error
      .catch(() => live && setCompared(diff?.session ? { key: ckey, failed: true } : { key: ckey, missing: true }));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `diff.session` is read once per key
  }, [comparing, baseSha, ckey, snapshot.rootDir, file]);
  return useMemo(() => {
    const base = compared;
    if (!comparing || text === undefined || !base || base.key !== ckey || base.failed) return undefined;
    const head = text.replace(/\r/g, "").split("\n");
    const marks = new Map<number, DiffMark>();
    // a file the base didn't have: all of it added
    if (base.missing || base.text === undefined) {
      head.forEach((_, i) => marks.set(i + 1, "added"));
      return marks;
    }
    const rows = diffLines(base.text.replace(/\r/g, "").split("\n"), head);
    let dels = 0;
    for (const r of rows) {
      if (r.type === "del") dels++;
      else if (r.type === "add") {
        marks.set(r.b, dels > 0 ? "changed" : "added");
        if (dels > 0) dels--;
      } else {
        if (dels > 0) marks.set(r.b, "removed");
        dels = 0;
      }
    }
    return marks;
  }, [comparing, text, compared, ckey]);
}

/** A peek as wide as the code on screen (a block widget is as wide as the longest line). */
const peekWidth = (view: EditorView) => {
  const gutter = (view.dom.querySelector(".cm-gutters") as HTMLElement | null)?.offsetWidth ?? 0;
  const w = view.scrollDOM.clientWidth - gutter - 30;
  return w > 200 ? w : undefined;
};

const PEEK_BEFORE = 3;
const PEEK_LINES = 14;

/** Peek declaration: the declaration's lines in a box under the line asked from; Open goes there, Esc or ✕ closes. */
function PeekBox({ peek, snapshot, rev }: { peek: CodePeek; snapshot: Snapshot; rev: string | undefined }) {
  const { target } = peek;
  const loaded = useSource(snapshot, target.file, rev);
  const text = loaded?.text;
  const lines = useMemo(() => (text === undefined ? [] : lexSource(text)), [text]);
  const from = Math.max(1, target.line - PEEK_BEFORE);
  const shown = lines.slice(from - 1, from - 1 + PEEK_LINES);
  return (
    <div className="pv-codev__peek">
      <div className="pv-codev__peek-bar">
        <b>{peek.name}</b>
        <span className="pv-codev__tab-dir">
          {target.file}:{target.line}
        </span>
        <span className="pv-rtree__tools-gap" />
        <button type="button" className="pv-codev__peek-open" onClick={() => (closePeek(), openCode({ file: target.file, line: target.line, col: target.col, endCol: target.endCol, name: peek.name }))}>
          Open
        </button>
        <ActionIconButton label="Close (Esc)" icon={<IconClose />} size="2xs" onClick={closePeek} />
      </div>
      {!loaded ? (
        <div className="pv-codev__note">
          <Spinner size="xs" /> Reading {target.file}…
        </div>
      ) : (
        <div className="pv-codev__peek-code">
          {shown.map((toks, i) => (
            <div key={i} className="pv-code-view__line" data-at={from + i === target.line || undefined}>
              <span className="pv-code-view__no" aria-hidden>
                {from + i}
              </span>
              <span className="pv-code">
                {toks.map((t, j) => (
                  <span key={j} className={`pv-tok--${t.k}`}>
                    {t.t}
                  </span>
                ))}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

