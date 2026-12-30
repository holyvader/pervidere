import { EditorView } from "@codemirror/view";
import { ContextMenu, type MenuEntry } from "@pervidere/design-system";
import type { Snapshot } from "@pervidere/schema";
import { useEffect, useState } from "react";
import { elementAtLine } from "../../lib/codeEditor.ts";
import { hasKeyLevels } from "../../lib/codeFiles.ts";
import { pinnedHeight } from "../../lib/codeMirror.ts";
import { type KeyLevel, keyLevels, keyPathOf } from "../../lib/keyLevels.ts";
import { openElementMenu } from "../menus/elementMenuHost.ts";
import { keyLevelEntries } from "../menus/keyMenu.tsx";

/** A pinned line's height (codeView.css `.pv-codev__sticky`). */
const ROW = 22;
/** As many levels as VS Code pins. */
const ROWS_MAX = 5;

/** A line to pin: the element that starts there, or the YAML / JSON levels down to the one that does. */
interface Pin {
  line: number;
  text: string;
  id?: string;
  levels?: KeyLevel[];
}
interface Columns {
  gutter: number;
  indent: number;
  numPad: number;
}

/** The lines that start what `line` is in, outermost first. */
function pinsAround(view: EditorView, snapshot: Snapshot, file: string, line: number): Pin[] {
  const { doc } = view.state;
  const pin = (n: number, more: Partial<Pin>): Pin => ({ line: n, text: doc.line(n).text, ...more });
  if (hasKeyLevels(file)) {
    const levels = keyLevels(view.state, doc.line(line).from);
    const out: Pin[] = [];
    // (an item and its first key share a line: pinned once, as the key)
    levels.forEach((l, i) => {
      if (l.line >= line) return;
      // (an item whose line is only its bracket says nothing)
      if (l.item && /^\s*[{[]\s*$/.test(doc.line(l.line).text)) return;
      if (out.at(-1)?.line === l.line) out.pop();
      out.push(pin(l.line, { levels: levels.slice(0, i + 1) }));
    });
    return out;
  }
  const id = line > 1 ? elementAtLine(snapshot, file, line) : undefined;
  const n = id ? snapshot.nodes[id] : undefined;
  return n && n.kind !== "module" && n.loc && n.loc.line < line && n.loc.line <= doc.lines ? [pin(n.loc.line, { id })] : [];
}

/** Where the view's top is, in the document's own heights. */
const topOf = (view: EditorView) => view.scrollDOM.getBoundingClientRect().top - view.documentTop;

/** What to pin now: a level at a time, while the line that would be under it is still inside it. */
function pinsNow(view: EditorView, snapshot: Snapshot, file: string): Pin[] {
  const top = topOf(view);
  const pins: Pin[] = [];
  while (pins.length < ROWS_MAX) {
    const under = view.state.doc.lineAt(view.lineBlockAtHeight(top + ROW * (pins.length + 1)).from).number;
    const around = pinsAround(view, snapshot, file, under);
    const next = around[pins.length];
    if (!next || pins.some((p, i) => p.line !== around[i]!.line)) break;
    // (still in sight under the pinned ones: nothing to pin yet)
    if (view.lineBlockAt(view.state.doc.line(next.line).from).top >= top + ROW * pins.length) break;
    pins.push(next);
  }
  return pins;
}

/** The editor's own columns: its gutter's width, the numbers' right edge, the text's left one. */
function columnsOf(view: EditorView): Columns {
  const box = view.dom.getBoundingClientRect();
  const gutters = view.dom.querySelector(".cm-gutters")?.getBoundingClientRect();
  const lineEl = view.contentDOM.querySelector<HTMLElement>(".cm-line");
  const textLeft = lineEl ? lineEl.getBoundingClientRect().left + parseFloat(getComputedStyle(lineEl).paddingLeft || "0") - box.left : 0;
  const gutter = gutters ? gutters.right - box.left : 42;
  const num = view.dom.querySelector<HTMLElement>(".cm-lineNumbers .cm-gutterElement:not([style*='visibility'])");
  const numEnd = num ? num.getBoundingClientRect().right - parseFloat(getComputedStyle(num).paddingRight || "0") - box.left : gutter - 14;
  return { gutter, indent: Math.max(0, textLeft - gutter), numPad: Math.max(0, gutter - numEnd) };
}

/**
 * Sticky scroll (VS Code's): while the top of the view is inside a declaration that starts above
 * it, its first line stays pinned over the code; in YAML and JSON the line of each key and list item around
 * it, outermost first. A click scrolls back to it.
 */
export function StickyScroll({ viewRef, snapshot, file }: { viewRef: { current: EditorView | undefined }; snapshot: Snapshot; file: string }) {
  const [pinned, setPinned] = useState<{ pins: Pin[]; columns: Columns }>();
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; entries: MenuEntry[]; title: string }>();
  useEffect(() => {
    // the editor is created by the parent's effect, which runs after this one: wait for it
    let frame = 0;
    let view: EditorView | undefined;
    // (the gutter widening, a fold, an edit: the text's box changes with no scroll)
    const size = new ResizeObserver(() => onScroll());
    const update = () => {
      frame = 0;
      if (!view) return;
      const pins = pinsNow(view, snapshot, file);
      pinnedHeight.set(view, pins.length * ROW);
      const columns = pins.length ? columnsOf(view) : undefined;
      setPinned((prev) => {
        if (!columns) return undefined;
        const same = prev?.pins.length === pins.length && pins.every((p, i) => p.line === prev.pins[i]!.line && p.text === prev.pins[i]!.text) && columns.gutter === prev.columns.gutter && columns.indent === prev.columns.indent && columns.numPad === prev.columns.numPad;
        return same ? prev : { pins, columns };
      });
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    const attach = () => {
      frame = 0;
      view = viewRef.current;
      if (!view) {
        frame = requestAnimationFrame(attach);
        return;
      }
      view.scrollDOM.addEventListener("scroll", onScroll, { passive: true });
      size.observe(view.contentDOM);
      update();
    };
    attach();
    return () => {
      size.disconnect();
      view?.scrollDOM.removeEventListener("scroll", onScroll);
      if (view) pinnedHeight.delete(view);
      cancelAnimationFrame(frame);
    };
  }, [viewRef, snapshot, file]);
  if (!pinned) return null;
  const { pins, columns } = pinned;
  const goTo = (line: number, above: number) => {
    const view = viewRef.current;
    if (!view) return;
    const pos = view.state.doc.line(Math.min(line, view.state.doc.lines)).from;
    view.dispatch({ selection: { anchor: pos } });
    // right under the lines that stay pinned above it
    view.scrollDOM.scrollTop += view.lineBlockAt(pos).top - topOf(view) - above * ROW;
    view.focus();
  };
  return (
    <div className="pv-codev__stickies">
      {pins.map((p, i) => (
        <button
          key={p.line}
          type="button"
          className="pv-codev__sticky"
          data-menu=""
          title={p.levels ? `Go to ${keyPathOf(p.levels)}` : "Go to the start of this declaration"}
          onClick={() => goTo(p.line, i)}
          onContextMenu={(e) => {
            if (p.id) return openElementMenu(e, p.id);
            e.preventDefault();
            e.stopPropagation();
            if (p.levels) setMenu({ at: { x: e.clientX, y: e.clientY }, entries: keyLevelEntries(file, p.levels), title: keyPathOf(p.levels) });
          }}
        >
          <span className="pv-codev__sticky-no" style={{ width: columns.gutter, paddingRight: columns.numPad }}>
            {p.line}
          </span>
          <span className="pv-codev__sticky-text" style={{ paddingLeft: columns.indent }}>
            {p.text}
          </span>
        </button>
      ))}
      <ContextMenu at={menu?.at ?? null} onClose={() => setMenu(undefined)} title={menu?.title} entries={menu?.entries ?? []} />
    </div>
  );
}
