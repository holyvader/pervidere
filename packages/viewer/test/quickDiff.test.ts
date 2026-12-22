import { describe, expect, test } from "bun:test";
import { Chunk } from "@codemirror/merge";
import { EditorState, Text } from "@codemirror/state";
import type { MenuEntry } from "@pervidere/design-system";
import { quickDiffEntries } from "../src/components/views/quickDiffMenu.tsx";
import { isOldText } from "../src/lib/codeMirror.ts";
import { hunkAtLine, quickHunks, revertChange, stepHunk } from "../src/lib/quickDiff.ts";

const text = (s: string) => Text.of(s.split("\n"));
const OLD = ["import a;", "", "const x = 1;", "const y = 2;", "keep();", "gone();", "end();", "one();", "two();", "three();", ""].join("\n");
const NEW = ["import a;", "", "const x = 10;", "const z = 3;", "const y = 2;", "keep();", "end();", "one();", "two();", "three();", "added();", ""].join("\n");

function setup() {
  const a = text(OLD);
  const b = text(NEW);
  const chunks = Chunk.build(a, b);
  return { a, b, chunks, hunks: quickHunks(a, b, chunks) };
}

describe("quick diff: the change bars' hunks", () => {
  test("each change: its kind, its lines now and then, where the peek goes", () => {
    const { hunks } = setup();
    expect(hunks.map((h) => h.kind)).toEqual(["changed", "removed", "added"]);
    const [changed, removed, added] = hunks;
    expect(changed).toMatchObject({ index: 0, fromLine: 3, toLine: 4, anchor: 4, oldFromLine: 3, oldLines: ["const x = 1;"], newLines: ["const x = 10;", "const z = 3;"] });
    // a removal: its bar on the line after the gap, the peek under the line before it
    expect(removed).toMatchObject({ fromLine: 7, toLine: 7, anchor: 6, oldLines: ["gone();"], newLines: [] });
    expect(added).toMatchObject({ fromLine: 11, toLine: 11, oldLines: [], newLines: ["added();"] });
  });

  test("the bar a line has; stepping wraps around", () => {
    const { hunks } = setup();
    expect(hunkAtLine(hunks, 3)).toBe(0);
    expect(hunkAtLine(hunks, 4)).toBe(0);
    expect(hunkAtLine(hunks, 5)).toBeUndefined();
    expect(hunkAtLine(hunks, 7)).toBe(1);
    expect(hunkAtLine(hunks, 11)).toBe(2);
    expect(stepHunk(2, 1, 3)).toBe(0);
    expect(stepHunk(0, -1, 3)).toBe(2);
    expect(stepHunk(0, 1, 0)).toBe(0);
  });

  test("Revert puts each change back as committed, one at a time (an ordinary edit: undo brings it back)", () => {
    for (let i = 0; i < 3; i++) {
      const { a, b, chunks } = setup();
      const st = EditorState.create({ doc: b });
      const next = st.update({ changes: revertChange(a, b, chunks[i]!) }).state.doc;
      const left = Chunk.build(a, next);
      expect(left.length).toBe(2);
      // the other changes are still there
      expect(quickHunks(a, next, left).map((h): string => h.kind)).toEqual(["changed", "removed", "added"].filter((_, j) => j !== i));
    }
    // all three, last first: the committed text
    const { a, b, chunks } = setup();
    let doc = b;
    for (const c of [...chunks].reverse()) doc = EditorState.create({ doc }).update({ changes: revertChange(a, doc, c) }).state.doc;
    expect(doc.toString()).toBe(OLD);
  });

  test("a change at the very end, and a whole new file", () => {
    const a = text("one\ntwo");
    const b = text("one\nTWO");
    const c = Chunk.build(a, b);
    expect(EditorState.create({ doc: b }).update({ changes: revertChange(a, b, c[0]!) }).state.doc.toString()).toBe("one\ntwo");
    const empty = text("");
    const fresh = text("x\ny");
    const h = quickHunks(empty, fresh, Chunk.build(empty, fresh));
    expect(h).toHaveLength(1);
    expect(h[0]!.newLines).toEqual(["x", "y"]);
  });
});

describe("quick diff: the bar's and the peek's menu", () => {
  const values = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : "value" in e ? e.value : ""));
  const noop = () => {};
  test("navigate · copy · Ask Claude · Revert last; Revert off where the file can't be edited", () => {
    const { hunks } = setup();
    const es = quickDiffEntries(hunks[0]!, 3, { show: noop, step: noop, copyOld: noop, ask: noop, revert: noop });
    expect(values(es)).toEqual(["qd-show", "qd-prev", "qd-next", "|", "qd-copy", "|", "qd-ask", "|", "qd-revert"]);
    const ro = quickDiffEntries(hunks[0]!, 3, { step: noop, copyOld: noop, ask: noop, close: noop });
    expect(values(ro)).toEqual(["qd-prev", "qd-next", "qd-close", "|", "qd-copy", "|", "qd-ask", "|", "qd-revert"]);
    const revert = ro.find((e) => e.type === "item" && e.value === "qd-revert");
    expect(revert && revert.type === "item" && revert.disabled).toBe(true);
  });
  test("one change: no Previous / Next; an addition has no old text to copy", () => {
    const { hunks } = setup();
    const es = quickDiffEntries(hunks[2]!, 1, { step: noop, copyOld: noop, ask: noop, revert: noop });
    const item = (v: string) => es.find((e) => e.type === "item" && e.value === v) as Extract<MenuEntry, { type: "item" }>;
    expect(item("qd-prev").disabled).toBe(true);
    expect(item("qd-next").disabled).toBe(true);
    expect(item("qd-copy").disabled).toBe(true);
    expect(item("qd-revert").disabled).toBe(false);
    let stepped = 0;
    quickDiffEntries(hunks[0]!, 3, { step: (by) => (stepped += by), copyOld: noop, ask: noop }).forEach((e) => e.type === "item" && /qd-(prev|next)/.test(e.value) && e.onSelect?.());
    expect(stepped).toBe(0);
  });
});

describe("hover over a diff's removed lines (AC5)", () => {
  // CodeMirror's hover over the removed lines' widget answers for the line after them: no hover there
  const el = (inside: boolean) => ({ closest: (sel: string) => (inside && sel === ".cm-deletedChunk" ? {} : null) }) as unknown as EventTarget;
  test("the pointer over the old lines counts as old text; anywhere else it doesn't", () => {
    expect(isOldText(el(true))).toBe(true);
    expect(isOldText(el(false))).toBe(false);
    expect(isOldText(null)).toBe(false);
  });
});
