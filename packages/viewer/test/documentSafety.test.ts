import { expect, test } from "bun:test";
import { history, undoDepth } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { closeGroup, closeTab, discardTab, focusGroup, markBuffer, moveToOtherGroup, useCodeEditor } from "../src/lib/codeEditor.ts";
import { documentKey, fileState, stateKey } from "../src/lib/codeEditorSession.ts";
import { keepDraft, readDraft, serialize } from "../src/lib/editorDrafts.ts";
import { session } from "../src/lib/editorSession.ts";

test("drafts keep the common ancestor, including line endings, per project", () => {
  const draft = { base: "x\r\ny", text: "z\ny" };
  keepDraft("/one", "a.ts", draft);
  expect(readDraft("/one", "a.ts")).toEqual(draft);
  expect(readDraft("/two", "a.ts")).toBeUndefined();
  expect(serialize(draft.text, draft.base)).toBe("z\r\ny");
  expect(serialize("z\ny\n", draft.base)).toBe("z\r\ny\r\n");
  expect(serialize("z\ny", "x\ny")).toBe("z\ny");
  keepDraft("/one", "a.ts", null);
  expect(readDraft("/one", "a.ts")).toBeUndefined();
});

test("IDE-1 both directions of a tab move and closing the left group retain the unsaved state and undo stack", () => {
  const root = "/move-test", file = "draft.ts";
  const key = documentKey(root, file);
  const old = useCodeEditor.getState();
  const base = EditorState.create({ doc: "original", extensions: history() });
  const state = base.update({ changes: { from: 0, insert: "edit " }, selection: { anchor: 5, head: 2 } }).state;
  try {
    useCodeEditor.setState({ root, active: file, tabs: [file, "keep.ts"], side: "left", other: undefined, dirty: { [file]: true } });
    session.files.set(stateKey("left", key), { root, file, key, side: "left", state });
    session.bases.set(key, { base: "original", baseDoc: base.doc });
    moveToOtherGroup(file);
    expect(fileState(root, file)?.side).toBe("right");
    expect(fileState(root, file)?.state).toBe(state);
    useCodeEditor.setState({ tabs: [file, "second.ts"] });
    moveToOtherGroup(file);
    expect(fileState(root, file)?.side).toBe("left");
    focusGroup("left");
    closeGroup();
    expect(fileState(root, file)?.state).toBe(state);
    expect(undoDepth(fileState(root, file)!.state)).toBe(1);
    expect(session.bases.get(key)?.base).toBe("original");
    closeTab(file);
    closeTab(file);
    expect(useCodeEditor.getState().tabs).toContain(file);
    markBuffer(file, "changed", "original");
    discardTab(file);
    expect(useCodeEditor.getState().tabs).toContain(file);
    closeTab(file);
    discardTab(file);
    expect(useCodeEditor.getState().tabs).not.toContain(file);
    expect(readDraft(root, file)).toBeUndefined();
  } finally {
    keepDraft(root, file, null);
    useCodeEditor.setState(old, true);
  }
});

test("Format Document follows the original file when an identical tab takes the view", async () => {
  const { reformatCurrent } = await import("../src/lib/codeEditorSession.ts");
  const old = useCodeEditor.getState();
  const current = session.current;
  const fetchBefore = globalThis.fetch;
  const root = "/format-identity";
  const a = "a.ts", b = "b.ts", original = "const x=1;";
  const view = { focus() { throw new Error("format stole focus"); } } as unknown as import("@codemirror/view").EditorView;
  const key = (file: string) => stateKey("left", documentKey(root, file));
  const formatted = Promise.withResolvers<Response>();
  globalThis.fetch = (async (url: string) => {
    if (url.startsWith("/api/code/formatter?")) return Response.json({ name: "prettier", bin: "prettier", indent: { tabs: false, width: 2 } });
    if (url === "/api/code/format") return formatted.promise;
    return Response.json({});
  }) as typeof fetch;
  try {
    useCodeEditor.setState({ root, active: a, tabs: [a, b], side: "left", other: undefined, dirty: {} });
    for (const file of [a, b]) {
      const state = EditorState.create({ doc: original, extensions: history() });
      session.files.set(key(file), { root, file, key: documentKey(root, file), side: "left", state });
      session.bases.set(documentKey(root, file), { base: original, baseDoc: state.doc });
    }
    session.current = { view, key: key(a) };
    const pending = reformatCurrent();
    useCodeEditor.setState({ active: b });
    session.current = { view, key: key(b) };
    formatted.resolve(Response.json({ text: "const x = 1;" }));
    expect(await pending).toBe(true);
    expect(fileState(root, a)?.state.doc.toString()).toBe("const x = 1;");
    expect(fileState(root, b)?.state.doc.toString()).toBe(original);
    expect(useCodeEditor.getState().dirty).toEqual({ [a]: true });
  } finally {
    globalThis.fetch = fetchBefore;
    session.current = current;
    keepDraft(root, a, null);
    useCodeEditor.setState(old, true);
  }
});
