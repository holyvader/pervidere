import { closeSearchPanel, openSearchPanel, searchPanelOpen } from "@codemirror/search";
import { EditorSelection, EditorState, type Extension, RangeSetBuilder } from "@codemirror/state";
import { Decoration, EditorView, type KeyBinding } from "@codemirror/view";
import { Alert, Flex, HStack, Spinner, Text } from "@pervidere/design-system";
import type { GraphNode, Snapshot } from "@pervidere/schema";
import { useEffect, useRef, useState } from "react";
import { fetchSource } from "../lib/api.ts";
import { checkerAnswers } from "../lib/codeEditor.ts";
import { useDiskVersion } from "../lib/diskFiles.ts";
import { declarationStep } from "../lib/dialogCodeNav.ts";
import { editorHooks } from "../lib/codeEditorSession.ts";
import { type CodeHooks, codeExtensions, lineCol, nameAt, offsetOf } from "../lib/codeMirror.ts";
import { sourceOf } from "../lib/diff.ts";
import { editorLanguage } from "../lib/editorThemes.ts";
import { isFindKey, pushFindHandler } from "../lib/findText.ts";
import { isWholeFile } from "../lib/nodeDiff.ts";
import { useExplorer } from "../store.ts";
import { CodeNavBar } from "./codeNav.tsx";
import "./views/codeView.css";

/*
 * The Code dialog's Code tab (CM3): the element's file in the real editor, read only — the checker's
 * hover (types, docs), ⌘ / Ctrl-click and F12 on a name, ⌘F's search, the editor's colours. The
 * element's lines are marked and scrolled to. A jump stays in the dialog: it's a step of the
 * dialog's history (`codeGo`), to the element around the declaration, at its line.
 */

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const mod = (e: MouseEvent) => (isMac ? e.metaKey : e.ctrlKey);

/** The lines of the element shown, marked (a declaration with the rest of its file around it). */
function shownLines(doc: EditorState["doc"], from: number, to: number): Extension {
  const b = new RangeSetBuilder<Decoration>();
  const mark = Decoration.line({ class: "cm-pvShown" });
  for (let n = Math.max(1, from); n <= Math.min(to, doc.lines); n++) b.add(doc.line(n).from, doc.line(n).from, mark);
  return EditorView.decorations.of(b.finish());
}

const dialogTheme = EditorView.theme({
  ".cm-pvShown": { backgroundColor: "color-mix(in srgb, var(--chakra-colors-selection-solid, #3b82f6) 7%, transparent)" },
  ".cm-pvShown + .cm-line:not(.cm-pvShown)": { boxShadow: "inset 0 1px 0 color-mix(in srgb, var(--chakra-colors-selection-solid, #3b82f6) 30%, transparent)" },
});

export function DialogCodeEditor({ node, snapshot, line: at }: { node: GraphNode; snapshot: Snapshot; line?: number }) {
  const host = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView>(undefined);
  const source = sourceOf(snapshot);
  const file = node.filePath;
  const key = `${snapshot.rootDir}|${source.sha}|${file}`;
  const [state, setState] = useState<{ key: string; text?: string; truncated?: boolean; missing?: boolean; error?: string }>();
  const disk = useDiskVersion(snapshot.rootDir, file, source.sha);
  useEffect(() => {
    let live = true;
    fetchSource(snapshot.rootDir, source.sha, file)
      .then((r) => live && setState({ key, ...r }))
      .catch((e: Error) => live && setState({ key, error: e.message }));
    return () => {
      live = false;
    };
  }, [key, snapshot.rootDir, source.sha, file, disk]);
  const loaded = state?.key === key ? state : undefined;
  const text = loaded?.text;

  // the view, once
  useEffect(() => {
    const view = new EditorView({ parent: host.current! });
    viewRef.current = view;
    return () => {
      viewRef.current = undefined;
      view.destroy();
    };
  }, []);

  // the file's state: again for another file or element (the element's lines marked, scrolled to)
  const whole = isWholeFile(node);
  const from = whole ? 0 : (node.loc?.line ?? 0);
  const to = whole ? 0 : (node.endLine ?? from);
  // (the element and line it was last scrolled to: the same ones with another text, the file changed on disk, keep the place)
  const placed = useRef<string>(undefined);
  useEffect(() => {
    const view = viewRef.current;
    if (!view || text === undefined) return;
    const place = `${key}|${node.id}|${at ?? ""}`;
    const kept = placed.current === place ? { scroll: view.scrollSnapshot(), head: view.state.selection.main.head } : undefined;
    placed.current = place;
    const go = async (v: EditorView, pos: number) => {
      const name = nameAt(v.state, pos);
      if (!name) return false;
      const { line, col } = lineCol(v.state.doc, name.from);
      const step = await declarationStep(snapshot, file, line, col, name.name);
      if (step) useExplorer.getState().codeGo(step.id, step.line);
      else useExplorer.getState().notify(`No other declaration of ${name.name} to go to`);
      return true;
    };
    const keys: KeyBinding[] = ["F12", "Mod-b"].map((k) => ({ key: k, run: (v) => (void go(v, v.state.selection.main.head), true) }));
    const hooks: CodeHooks = {
      ...editorHooks,
      keys,
      changeBar: undefined,
      changed: () => {},
      dom: {
        mousedown(e, v) {
          if (!mod(e) || e.button !== 0) return false;
          const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
          if (pos === null || !nameAt(v.state, pos)) return false;
          e.preventDefault();
          void go(v, pos);
          return true;
        },
        // the ⌘ underline, as in the Code view
        mousemove: editorHooks.dom.mousemove,
        mouseleave: editorHooks.dom.mouseleave,
        keyup: editorHooks.dom.keyup,
        // the dialog's own menu (NodeCodeDialog): the caret moves to the point first
        contextmenu(e, v) {
          const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
          const sel = v.state.selection.main;
          if (pos !== null && (pos < sel.from || pos > sel.to)) v.dispatch({ selection: { anchor: pos } });
          return false;
        },
      },
    };
    const doc = EditorState.create({ doc: text }).doc;
    const target = Math.min(at ?? (from || 1), doc.lines);
    view.setState(
      EditorState.create({
        doc,
        selection: EditorSelection.cursor(kept ? Math.min(kept.head, doc.length) : offsetOf(doc, target, 0)),
        extensions: [codeExtensions(file, true, hooks), whole ? [] : shownLines(doc, from, to), dialogTheme],
      }),
    );
    view.dispatch({ effects: kept?.scroll ?? EditorView.scrollIntoView(doc.line(target).from, { y: "start", yMargin: 48 }) });
  }, [text, key, node.id, file, from, to, at, whole, snapshot]);

  // ⌘F: the editor's search (from anywhere in the dialog; the desktop menu's Edit › Find too);
  // Esc in it closes the search, not the dialog (which hears Esc first, on the document's capture)
  useEffect(() => {
    const open = () => {
      const view = viewRef.current;
      if (!view) return false;
      view.focus();
      openSearchPanel(view);
      return true;
    };
    const onKey = (e: KeyboardEvent) => {
      const view = viewRef.current;
      if (!view) return;
      if (isFindKey(e)) {
        e.preventDefault();
        e.stopPropagation();
        open();
      } else if (e.key === "Escape" && searchPanelOpen(view.state) && view.dom.contains(e.target as Node) && (e.target as HTMLElement).closest(".cm-search")) {
        e.preventDefault();
        e.stopPropagation();
        closeSearchPanel(view);
        view.focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    const pop = pushFindHandler(open);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      pop();
    };
  }, []);

  const where = `${file}${!whole && node.loc ? `:${node.loc.line}` : ""}`;
  return (
    <Flex direction="column" gap="3" h="full" minH="0" flex="1">
      <HStack gap="3" wrap="wrap">
        <CodeNavBar id={node.id} />
        <Text as="span" fontSize="xs" color="fg.muted" fontFamily="mono">
          {where}
        </Text>
        <Text as="span" fontSize="xs" color="fg.subtle">
          {source.label}
          {checkerAnswers(snapshot) ? "" : " · types need the working tree"}
        </Text>
      </HStack>
      {loaded?.error && <Alert status="error" title="Couldn't read the code">{loaded.error}</Alert>}
      {loaded?.missing && <Alert status="warning" title="The file isn't there">{file} is missing in the {source.label}.</Alert>}
      {!loaded && (
        <HStack gap="2" color="fg.muted">
          <Spinner size="sm" /> <Text>Reading {file}…</Text>
        </HStack>
      )}
      <div className="pv-codev__code pv-codedlg__code" data-pv-lang={editorLanguage(file)} data-readonly aria-label={`Code of ${file}`} hidden={text === undefined}>
        <div ref={host} className="pv-codev__cm" />
      </div>
      {loaded?.truncated && <Text fontSize="xs" color="fg.subtle">The file is longer than shown here.</Text>}
    </Flex>
  );
}
