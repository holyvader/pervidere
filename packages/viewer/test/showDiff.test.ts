import { afterEach, describe, expect, test } from "bun:test";
import { EditorState } from "@codemirror/state";
import { changeFrom, diffAgainst } from "../src/lib/codeMirror.ts";
import { setTabDiff, showDiffHere, useCodeEditor } from "../src/lib/codeEditor.ts";
import { openDiff } from "../src/lib/gitStatus.ts";
import { openAllChanges, openChangesOf, useCompareDialog } from "../src/lib/compareDialog.ts";
import { useExplorer } from "../src/store.ts";

const lines = (n: number, change: Record<number, string> = {}) => Array.from({ length: n }, (_, i) => change[i + 1] ?? `line ${i + 1}`).join("\n");
const code = useCodeEditor.getState();
const explorer = useExplorer.getState();
afterEach(() => {
  useCodeEditor.setState(code, true);
  useExplorer.setState(explorer, true);
  useCompareDialog.setState({ open: false, startAt: undefined });
});

describe("a file's diff", () => {
  test("IDE-132 it goes to the first change from the line asked for, else the last one", () => {
    const state = EditorState.create({ doc: lines(100, { 40: "x", 80: "y" }), extensions: diffAgainst(lines(100)) });
    const at = (line: number) => state.doc.lineAt(changeFrom(state, line)!).number;
    expect([at(1), at(3), at(40), at(41), at(80), at(95)]).toEqual([40, 40, 40, 80, 80, 80]);
    expect(changeFrom(EditorState.create({ doc: "a", extensions: diffAgainst("a") }), 1)).toBeUndefined();
    // a new file: all of it; an emptied one
    expect(changeFrom(EditorState.create({ doc: "a\nb", extensions: diffAgainst("") }), 1)).toBe(0);
    expect(changeFrom(EditorState.create({ doc: "", extensions: diffAgainst("a\nb") }), 1)).toBe(0);
  });

  test("IDE-132 from Changes, and in Code, it is shown in Code", () => {
    const fromChanges = () => openDiff("a.ts");
    for (const open of [() => showDiffHere("a.ts", "left"), fromChanges]) {
      setTabDiff("a.ts", false);
      useExplorer.getState().setFileView(open === fromChanges ? "calls" : "code", "left");
      open();
      expect(useExplorer.getState().groupViews.left).toBe("code");
      expect(useCodeEditor.getState().diff["a.ts"]).toBe(true);
      expect(useCodeEditor.getState().diffGo?.file).toBe("a.ts");
    }
    setTabDiff("a.ts", false);
    expect(useCodeEditor.getState().diffGo).toBeUndefined();
  });

  test("IDE-132 a deleted file's opens in All changes; All changes itself opens on everything", () => {
    openChangesOf("gone.ts");
    expect(useCompareDialog.getState()).toMatchObject({ open: true, source: "worktree", startAt: "gone.ts" });
    openAllChanges();
    expect(useCompareDialog.getState().startAt).toBeUndefined();
  });
});

test("IDE-133 the path row has no declaration, and Show diff ends it before the view switch", async () => {
  const src = await Bun.file(new URL("../src/components/views/CodeView.tsx", import.meta.url)).text();
  const crumbs = src.slice(src.indexOf("function PathCrumbs"), src.indexOf("function folderEntries"));
  expect(crumbs).not.toContain("caret");
  expect(src).toMatch(/<DiffTools [^\n]+\n\s+\{mdMode \? <DocViewSwitch/);
  const css = await Bun.file(new URL("../src/components/views/codeView.css", import.meta.url)).text();
  expect(css).toMatch(/\.pv-codev__diff \{[^}]*margin-left: auto/);
});
