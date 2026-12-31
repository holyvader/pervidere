import { codeFolding, foldable, foldAll, foldedRanges, foldEffect, foldGutter, unfoldAll, unfoldEffect } from "@codemirror/language";
import type { EditorState, Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { chevronElement } from "@pervidere/design-system";
import { lineNumberContextMenu } from "./blameGutter.ts";
import type { FoldActions } from "./codeUi.ts";

/*
 * Folding in the editor (IDE-60): the gutter's chevron on a tile with the logo's cut corners, and the
 * label where code is folded. An open block's chevron shows with the pointer over the gutters; a
 * folded one's tile always.
 */

/** How many lines a fold hides: a last line that goes on after it (`}`) stays in sight, so it isn't counted. */
export function hiddenLines(state: EditorState, range: { from: number; to: number }): number {
  const last = state.doc.lineAt(range.to);
  const between = last.number - state.doc.lineAt(range.from).number;
  return range.to < last.to && !state.sliceDoc(last.from, range.to).trim() ? between - 1 : between;
}

/** The folded code's label: "6 lines"; "…" when no whole line is hidden. */
export const foldLabel = (lines: number) => (lines < 1 ? "…" : `${lines} ${lines === 1 ? "line" : "lines"}`);

/** The fold that starts on the line at `pos`, if it's folded. */
function foldedAt(state: EditorState, pos: number) {
  const line = state.doc.lineAt(pos);
  let found: { from: number; to: number } | undefined;
  foldedRanges(state).between(line.from, line.to, (from, to) => {
    if (from >= line.from && (!found || from < found.from)) found = { from, to };
  });
  return found;
}

/** What the chevron's menu does on the line at `pos`; no `toggle` where nothing folds. */
export function foldActions(view: EditorView, pos: number): FoldActions {
  const line = view.state.doc.lineAt(pos);
  const folded = foldedAt(view.state, pos);
  const range = folded ?? foldable(view.state, line.from, line.to);
  return {
    folded: !!folded,
    toggle: range ? () => view.dispatch({ effects: (folded ? unfoldEffect : foldEffect).of(range) }) : undefined,
    foldAll: () => void foldAll(view),
    unfoldAll: () => void unfoldAll(view),
  };
}

function chevron(open: boolean): HTMLElement {
  const el = document.createElement("span");
  el.className = "cm-pvFold pv-cut";
  el.title = open ? "Fold" : "Unfold";
  if (open) el.dataset.open = "";
  el.append(chevronElement(open ? "down" : "right"));
  return el;
}

/** The gutter and the label, for a file's editor. */
export const foldMarks = (file: string, readOnly: boolean): Extension => [
  foldGutter({
    markerDOM: chevron,
    domEventHandlers: { contextmenu: (view, line, event) => lineNumberContextMenu(view, line.from, event, file, readOnly, foldActions(view, line.from)) },
  }),
  codeFolding({
    preparePlaceholder: hiddenLines,
    placeholderDOM: (_view, onclick, lines: number) => {
      const el = document.createElement("span");
      el.className = "cm-foldPlaceholder";
      el.textContent = foldLabel(lines);
      el.title = "Unfold";
      el.setAttribute("aria-label", lines < 1 ? "folded code" : `${foldLabel(lines)} folded`);
      el.onclick = onclick;
      return el;
    },
  }),
  foldTheme,
];

const foldTheme = EditorView.theme({
  ".cm-foldGutter .cm-gutterElement": { padding: "0 4px 0 2px", cursor: "pointer", display: "flex", alignItems: "center" },
  // (in em: it grows with the code's text)
  ".cm-pvFold": { "--cut": ".4em", "--cut-round": ".12em", "--round": ".3em", display: "flex", alignItems: "center", justifyContent: "center", width: "1.4em", height: "1.4em", color: "var(--pv-ed-gutter, var(--chakra-colors-fg-subtle))", transition: "opacity var(--pv-dur-hover) var(--pv-ease)" },
  ".cm-pvFold svg": { width: "1em", height: "1em" },
  ".cm-pvFold[data-open]": { opacity: "0" },
  ".cm-gutters:hover .cm-pvFold[data-open]": { opacity: "1" },
  ".cm-foldGutter .cm-gutterElement:hover .cm-pvFold[data-open]": { backgroundColor: "var(--chakra-colors-bg-emphasized)", color: "var(--chakra-colors-fg)" },
  ".cm-pvFold:not([data-open])": { backgroundColor: "var(--chakra-colors-accent-muted)", color: "var(--chakra-colors-accent-fg)" },
  ".cm-foldPlaceholder": { backgroundColor: "var(--chakra-colors-bg-emphasized)", border: "none", color: "var(--chakra-colors-fg-muted)", fontFamily: "var(--chakra-fonts-body)", fontSize: ".92em", padding: "0 6px", margin: "0 3px", borderRadius: "4px", cursor: "pointer" },
  ".cm-foldPlaceholder:hover": { color: "var(--chakra-colors-fg)" },
});
