import { describe, expect, test } from "bun:test";
import { foldable, foldState } from "@codemirror/language";
import { yaml } from "@codemirror/lang-yaml";
import { javascript } from "@codemirror/lang-javascript";
import { EditorState, type Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { MenuEntry } from "@pervidere/design-system";
import { lineNumberMenu } from "../src/components/blame/blameMenus.tsx";
import { foldActions, foldLabel, hiddenLines } from "../src/lib/foldMarks.ts";

/* Folding in the Code view: the label's count and the chevron's menu. */

const TS = "function a() {\n  one();\n  two();\n}\nfunction b() {\n}\n";
const state = (doc: string, language: Extension) => EditorState.create({ doc, extensions: [language, foldState] });
const hiddenFrom = (s: EditorState, line: number) => {
  const at = s.doc.line(line);
  return hiddenLines(s, foldable(s, at.from, at.to)!);
};
const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));

describe("IDE-60 folded code says how many lines it hides", () => {
  test("the closing bracket stays in sight, so its line isn't counted", () => {
    expect(hiddenFrom(state(TS, javascript()), 1)).toBe(2);
  });
  test("without a closing line every line under the first counts", () => {
    expect(hiddenFrom(state("a:\n  b: 1\n  c: 2\nd: 3\n", yaml()), 1)).toBe(2);
  });
  test("the label", () => {
    expect([0, 1, 6].map(foldLabel)).toEqual(["…", "1 line", "6 lines"]);
  });
});

test("the chevron's menu folds and unfolds, then has the line number's entries", () => {
  const view = {
    state: state(TS, javascript()),
    dispatch(spec: Parameters<EditorState["update"]>[0]) {
      this.state = this.state.update(spec).state;
    },
  };
  const menu = (pos: number) => lineNumberMenu({ file: "a.ts", line: 1, writable: false, at: { x: 0, y: 0 }, fold: foldActions(view as unknown as EditorView, pos) });
  const pick = (value: string) => (menu(0).find((e) => "value" in e && e.value === value) as { onSelect: () => void }).onSelect();
  const rest = ["Fold All", "Unfold All", "|", "Copy", "|", "Ask Claude about line 1"];
  expect(labels(menu(0))).toEqual(["Fold", ...rest]);
  pick("fold");
  expect(labels(menu(0))).toEqual(["Unfold", ...rest]);
  pick("fold");
  expect(labels(menu(0))).toEqual(["Fold", ...rest]);
  // a line that doesn't fold
  expect(labels(menu(TS.indexOf("one")))).toEqual(rest);
});
