import type { EditorState } from "@codemirror/state";
import { type EditorView, GutterMarker, type ViewUpdate } from "@codemirror/view";

/*
 * Columns left of the code that are marked on some lines only (tests, coverage). CodeMirror draws just the
 * lines on screen, so a column as wide as its marks grows and shrinks as the file scrolls, and the caret's
 * line, which has an element in every column, would widen an empty one. So the elements have no width of
 * their own: the column's comes from here, kept while the file has a mark anywhere, none otherwise.
 */

class Room extends GutterMarker {
  elementClass = "cm-pvRoom";
  constructor(readonly width: string, readonly text: string) {
    super();
  }
  toDOM() {
    const el = document.createElement("div");
    el.style.width = this.width;
    el.textContent = this.text;
    return el;
  }
}
/** For the gutter's other elements (`.cm-gutterElement:not(.cm-pvRoom)`): as wide as the column, never what widens it. */
export const FILL = { width: "0", minWidth: "100%" };
class NoRoom extends GutterMarker {}
const NONE = new NoRoom();

/** A gutter's `initialSpacer` / `updateSpacer`: `width` wide (or as wide as `text`) while `any` says the file has marks. */
export function roomWhile(any: (state: EditorState) => boolean, { width = "", text = "" }: { width?: string; text?: string }) {
  const room = new Room(width, text);
  const now = (state: EditorState): GutterMarker => (any(state) ? room : NONE);
  return {
    initialSpacer: (view: EditorView) => now(view.state),
    updateSpacer: (_spacer: GutterMarker, update: ViewUpdate) => now(update.state),
  };
}
