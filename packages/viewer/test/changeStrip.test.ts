import { describe, expect, test } from "bun:test";
import { Chunk } from "@codemirror/merge";
import { EditorState, Text } from "@codemirror/state";
import type { MenuEntry } from "@pervidere/design-system";
import { changeStepEntries, rowMarkEntries } from "../src/components/views/changeStripMenu.tsx";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ChangeStrip } from "../src/components/views/ChangeStrip.tsx";
import { chunkLines, groupLines, isWholeChange, lineLabel, markPlace, placeMarks, rowMarks, type StripItem, type StripRow } from "../src/lib/changeStrip.ts";
import { changedLinesIn, codeExtensions, setDiffMarks, setLiveOriginal } from "../src/lib/codeMirror.ts";
import { editorHooks } from "../src/lib/codeEditorSession.ts";

const item = (top: number, height: number, kind: StripItem["kind"] = "changed", more: Partial<StripItem> = {}): StripItem => ({ key: `${kind}${top}`, kind, top, height, label: `at ${top}`, ...more });

describe("where the marks go", () => {
  test("IDE-101 each mark is at its change's place in the whole content, a longer change longer", () => {
    const [a, b] = placeMarks([item(1000, 20), item(2000, 800, "added")], 4000, 400);
    expect(a).toMatchObject({ top: 100, height: 3, first: 0, last: 0 });
    expect(b).toMatchObject({ top: 200, height: 80, kind: "added", label: "at 2000" });
  });
  test("content that doesn't scroll: a mark is beside its row; the last line's stays on the strip", () => {
    expect(placeMarks([item(100, 20)], 300, 400)[0]).toMatchObject({ top: 100, height: 20 });
    expect(placeMarks([item(3999, 1)], 4000, 400)[0]).toMatchObject({ top: 397, height: 3 });
    expect(placeMarks([item(0, 1)], 0, 0)).toEqual([]);
  });
  test("changes too close to tell apart are one mark that says how many; another kind keeps its own", () => {
    const marks = placeMarks([item(100, 10), item(110, 10), item(120, 10), item(121, 0, "removed")], 40_000, 400);
    expect(marks).toHaveLength(2);
    expect(marks[0]).toMatchObject({ first: 0, last: 2, label: "3 changes" });
    expect(markPlace(marks[0]!, 4)).toBe("1 to 3 of 4");
    expect(markPlace(marks[1]!, 4)).toBe("4 of 4");
  });
  test("thousands of changes stay few marks", () => {
    expect(placeMarks(Array.from({ length: 5000 }, (_, i) => item(i * 20, 20)), 100_000, 500).length).toBeLessThanOrEqual(200);
  });
});

const OLD = ["a", "b", "c", "d", "gone", "const e = 1;", "const f = 2;", "const g = 3;", ""].join("\n");
const NEW = ["a", "B", "c", "d", "const e = 1;", "const f = 2;", "const g = 3;", "new 1", "new 2", ""].join("\n");
const LINES = [{ kind: "changed", from: 2, to: 2 }, { kind: "removed", from: 5, to: 5 }, { kind: "added", from: 8, to: 9 }] as const;

describe("the changes in a file's code", () => {
  test("IDE-101 against HEAD: added, changed and removed lines, and what a mark says", () => {
    const [a, b] = [Text.of(OLD.split("\n")), Text.of(NEW.split("\n"))];
    const lines = chunkLines(b, Chunk.build(a, b));
    expect(lines).toEqual([...LINES]);
    expect(lines.map(lineLabel)).toEqual(["Changed · line 2", "Removed · after line 4", "Added · lines 8 to 9"]);
    expect(lineLabel({ kind: "removed", from: 1, to: 1 })).toBe("Removed · at the top");
  });
  test("a comparison's marked lines: neighbours of one kind are one change", () => {
    expect(groupLines([[4, "added"], [2, "changed"], [3, "added"], [9, "added"]])).toEqual([{ kind: "changed", from: 2, to: 2 }, { kind: "added", from: 3, to: 4 }, { kind: "added", from: 9, to: 9 }]);
  });
  test("IDE-101 the editor gives the changes its bars show, in step with the text", () => {
    let state = EditorState.create({ doc: NEW, extensions: codeExtensions("src/a.ts", false, editorHooks) });
    expect(changedLinesIn(state)).toEqual([]);
    state = state.update({ effects: setLiveOriginal.of(OLD) }).state;
    expect(changedLinesIn(state)).toEqual([...LINES]);
    state = state.update({ changes: { from: 0, insert: "first\n" } }).state;
    expect(changedLinesIn(state).at(-1)).toEqual({ kind: "added", from: 9, to: 10 });
    // a comparison's marks take over
    state = state.update({ effects: [setLiveOriginal.of(null), setDiffMarks.of(new Map([[2, "added"], [3, "added"]]))] }).state;
    expect(changedLinesIn(state)).toEqual([{ kind: "added", from: 2, to: 3 }]);
  });
});

test("IDE-101 a new or deleted file has no marks, a modified or renamed one has", () => {
  const files = (["added", "untracked", "deleted", "modified", "renamed"] as const).map((status) => ({ path: `src/${status}.ts`, status }));
  expect(files.filter((f) => isWholeChange(f.path, files)).map((f) => f.status)).toEqual(["added", "untracked", "deleted"]);
  // in any of the lists the view marks from; one git doesn't list isn't
  expect(isWholeChange("src/a.ts", undefined, [{ path: "src/a.ts", status: "added" }])).toBe(true);
  expect(isWholeChange("src/a.ts", files, undefined)).toBe(false);
  expect(isWholeChange(undefined, files)).toBe(false);
});

describe("the changes in a tree", () => {
  const rows: StripRow[] = [
    { key: "0", depth: 0, id: "Page", name: "<Page />" },
    { key: "0.0", depth: 1, id: "Cart", name: "<Cart />" },
    { key: "0.0.0", depth: 2, id: "Price", name: "<Price />" },
    { key: "0.0.1", depth: 2, id: "Price", name: "<Price />" },
    { key: "0.1", depth: 1, name: "when paid" },
    { key: "0.1.0", depth: 2, id: "Wallet", name: "<Wallet />" },
    { key: "0.1.1", depth: 2, id: "Price", name: "<Price />" },
  ];
  const changes: Record<string, "added" | "changed"> = { Price: "changed", Wallet: "added" };
  const of = (id: string) => changes[id];
  test("IDE-101 open: each changed row has its mark, wherever it is drawn", () => {
    const m = rowMarks(rows, new Set(rows.map((r) => r.key)), of);
    expect([...m.keys()]).toEqual(["0.0.0", "0.0.1", "0.1.0", "0.1.1"]);
    expect(m.get("0.1.0")).toEqual({ kind: "added", label: "Added · <Wallet />", inside: false, id: "Wallet" });
  });
  test("IDE-101 closed: the row that hides a change has a hollow mark, an element counted once", () => {
    const m = rowMarks(rows, new Set(["0", "0.0", "0.1"]), of);
    expect(m.get("0.0")).toEqual({ kind: "changed", label: "1 change inside <Cart />", inside: true, id: "Cart" });
    expect(m.get("0.1")).toMatchObject({ kind: "changed", label: "2 changes inside when paid", inside: true });
    expect(m.has("0")).toBe(false);
  });
  test("a closed row that changed itself: its own mark, with what else is inside", () => {
    const m = rowMarks(rows, new Set(["0"]), (id) => (id === "Page" ? "changed" : of(id)));
    expect(m.get("0")).toEqual({ kind: "changed", label: "Changed · <Page />, 2 more inside", inside: false, id: "Page" });
  });
});

describe("a mark's right-click menu", () => {
  const items = (es: MenuEntry[]) => es.filter((e) => e.type === "item");
  test("IDE-101 to the change, the one before and the one after, around the ends", () => {
    const went: number[] = [];
    const es = items(changeStepEntries(0, 3, (i) => went.push(i)));
    expect(es.map((e) => e.label)).toEqual(["Show change", "Previous change", "Next change"]);
    for (const e of es) e.onSelect?.();
    expect(went).toEqual([0, 2, 1]);
    expect(items(changeStepEntries(0, 1, () => undefined)).map((e) => !!e.disabled)).toEqual([false, true, true]);
  });
  test("then the element's own menu, when there is one", () => {
    const steps = changeStepEntries(0, 2, () => undefined);
    expect(rowMarkEntries(steps, [])).toBe(steps);
    expect(rowMarkEntries(steps, [{ type: "item", value: "x", label: "Copy", onSelect: () => undefined }]).map((e) => e.type)).toEqual(["item", "item", "item", "separator", "item"]);
  });
});

test("LOOK-R18 a strip of its own left of the scrollbar, in the diff colours; none with nothing changed", async () => {
  const none = () => undefined;
  const strip = (items: StripItem[]) => renderToStaticMarkup(h(ChangeStrip, { box: { top: 0, right: 10, view: 400, content: 4000 }, items, go: none, menu: none }));
  expect(strip([])).toBe("");
  const html = strip([item(100, 20, "added"), item(900, 0, "removed"), item(2000, 20, "changed", { inside: true })]);
  // (10px: the scrollbar's own width, which the strip leaves free)
  expect(html).toContain("right:10px;height:400px");
  expect([...html.matchAll(/data-change="(\w+)"/g)].map((m) => m[1])).toEqual(["added", "removed", "changed"]);
  expect(html.match(/data-inside/g)).toHaveLength(1);
  const css = await Bun.file(new URL("../src/components/views/changeStrip.css", import.meta.url)).text();
  for (const kind of ["added", "changed", "removed"]) expect(css).toContain(`--d: var(--chakra-colors-diff-${kind}-solid)`);
  expect(css).toMatch(/\.pv-changes-strip \{[^}]*width: 3px;/);
});
