import { type Extension, Facet, MapMode, RangeSet, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, GutterMarker, gutter, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import type { DebugBreakpoint } from "@pervidere/schema";
import { moveBreakpoints, toggleBreakpoint, useDebugger } from "./debugger.ts";

/*
 * The Code view's breakpoint gutter (left of the line numbers, as VS Code's glyph margin): a click
 * sets or clears a breakpoint, a right-click opens its menu (condition, logpoint, disable). A red dot
 * is a breakpoint, a diamond a logpoint, a dot with a bar a conditional one; hollow when disabled,
 * faded when the page hasn't bound it. The line the page is paused on is marked with an arrow and a
 * band. Breakpoints move with the lines as you type.
 */

interface Mark {
  line: number;
  kind: "bp" | "cond" | "log" | "here";
  off?: boolean;
  unbound?: boolean;
  /** The paused line also has a breakpoint. */
  withBp?: DebugBreakpoint["id"];
  title: string;
}

class BpMarker extends GutterMarker {
  constructor(readonly m: Mark) {
    super();
  }
  eq(o: BpMarker) {
    return o.m.kind === this.m.kind && o.m.off === this.m.off && o.m.unbound === this.m.unbound && o.m.title === this.m.title && o.m.withBp === this.m.withBp;
  }
  toDOM() {
    const el = document.createElement("div");
    el.className = "cm-pvBp";
    el.dataset.kind = this.m.kind;
    if (this.m.off) el.dataset.off = "";
    if (this.m.unbound) el.dataset.unbound = "";
    if (this.m.withBp) el.dataset.withBp = "";
    el.title = this.m.title;
    return el;
  }
}

class GhostMarker extends GutterMarker {
  toDOM() {
    const el = document.createElement("div");
    el.className = "cm-pvBp";
    el.dataset.kind = "ghost";
    return el;
  }
}
const GHOST = new GhostMarker();

const fileOf = Facet.define<string, string>({ combine: (v) => v[0] ?? "" });
const setMarks = StateEffect.define<Mark[]>();
const marksField = StateField.define<{ gutter: RangeSet<GutterMarker>; lines: DecorationSet; set: Set<number> }>({
  create: () => ({ gutter: RangeSet.empty, lines: Decoration.none, set: new Set() }),
  update(v, tr) {
    let next = tr.docChanged ? { ...v, gutter: v.gutter.map(tr.changes), lines: v.lines.map(tr.changes) } : v;
    for (const e of tr.effects) {
      if (!e.is(setMarks)) continue;
      const doc = tr.state.doc;
      const ms = e.value.filter((m) => m.line >= 1 && m.line <= doc.lines).sort((a, b) => a.line - b.line);
      const here = ms.filter((m) => m.kind === "here");
      next = {
        gutter: RangeSet.of(ms.map((m) => new BpMarker(m).range(doc.line(m.line).from))),
        lines: Decoration.set(here.map((m) => Decoration.line({ class: "cm-pvPausedLine" }).range(doc.line(m.line).from))),
        set: new Set(ms.map((m) => m.line)),
      };
    }
    if (tr.docChanged && next === v) next = { ...next };
    return next;
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.lines),
});

function marksFor(file: string): Mark[] {
  const s = useDebugger.getState();
  const bound = new Map(s.status?.bindings.map((b) => [b.id, b]) ?? []);
  const attached = !!s.status?.attached;
  const out: Mark[] = [];
  const paused = s.status?.paused?.frames[s.frame];
  const hereLine = paused?.file === file ? paused.line : undefined;
  for (const b of s.breakpoints) {
    if (b.file !== file) continue;
    const bind = bound.get(b.id);
    const line = bind?.line ?? b.line;
    if (line === hereLine) continue;
    const kind = b.log ? "log" : b.condition ? "cond" : "bp";
    const what = b.log ? `Logpoint: ${b.log}` : b.condition ? `Breakpoint when ${b.condition}` : "Breakpoint";
    const unbound = attached && b.enabled && bind && !bind.bound;
    out.push({
      line,
      kind,
      off: !b.enabled,
      unbound: !!unbound,
      title: `${what}${!b.enabled ? " (disabled)" : unbound ? " (not in the page's code yet: is this line run in the browser?)" : bind?.hits ? ` · hit ${bind.hits}×` : ""}\nClick to remove · right-click to edit`,
    });
  }
  if (hereLine) {
    const bp = s.breakpoints.find((b) => (bound.get(b.id)?.line ?? b.line) === hereLine && b.file === file);
    out.push({ line: hereLine, kind: "here", withBp: bp?.id, title: "Paused here (F8 resume · F10 step over)" });
  }
  return out;
}

const sync = ViewPlugin.fromClass(
  class {
    unsub: () => void;
    queued = false;
    gone = false;
    constructor(readonly view: EditorView) {
      this.unsub = useDebugger.subscribe((s, p) => {
        if (s.breakpoints !== p.breakpoints || s.status !== p.status || s.frame !== p.frame) this.push();
      });
      this.push();
    }
    file() {
      return this.view.state.facet(fileOf);
    }
    push() {
      if (this.queued) return;
      this.queued = true;
      // never inside another update
      queueMicrotask(() => {
        this.queued = false;
        if (!this.gone) this.view.dispatch({ effects: setMarks.of(marksFor(this.file())) });
      });
    }
    update(u: ViewUpdate) {
      // typing moves the breakpoints with their lines: only the editor typed in says so (a twin of it gets the same edit)
      if (!u.docChanged || !u.view.hasFocus) return;
      const file = this.file();
      const before = u.startState.doc;
      const after = u.state.doc;
      const mine = useDebugger.getState().breakpoints.some((b) => b.file === file);
      if (!mine) return;
      moveBreakpoints(file, (line) => {
        if (line > before.lines) return line;
        const l = before.line(line);
        // the line's text gone with it: so is its breakpoint
        const start = u.changes.mapPos(l.from, 1, MapMode.TrackDel);
        const end = u.changes.mapPos(l.to, -1, MapMode.TrackDel);
        if (start === null && end === null && l.length > 0) return undefined;
        const at = start ?? end ?? u.changes.mapPos(l.from, 1);
        return after.lineAt(Math.min(at, after.length)).number;
      });
    }
    destroy() {
      this.gone = true;
      this.unsub();
    }
  },
);

/** The breakpoint gutter of a file's editor (`file`: project-relative). */
export function breakpointGutter(file: string): Extension {
  return [
    fileOf.of(file),
    marksField,
    sync,
    gutter({
      class: "cm-pvBpGutter",
      markers: (view) => view.state.field(marksField).gutter,
      lineMarker: (view, line, others) => (others.length ? null : view.state.field(marksField).set.has(view.state.doc.lineAt(line.from).number) ? null : GHOST),
      lineMarkerChange: (u) => u.transactions.some((t) => t.effects.some((e) => e.is(setMarks))),
      domEventHandlers: {
        mousedown: (view, line, event) => {
          const e = event as MouseEvent;
          if (e.button !== 0) return false;
          toggleBreakpoint(view.state.facet(fileOf), view.state.doc.lineAt(line.from).number);
          return true;
        },
        contextmenu: (view, line, event) => {
          const e = event as MouseEvent;
          e.preventDefault();
          useDebugger.setState({ menu: { file: view.state.facet(fileOf), line: view.state.doc.lineAt(line.from).number, x: e.clientX, y: e.clientY } });
          return true;
        },
      },
    }),
  ];
}

/** Styles (a breakpoint's colours are the theme's Debugger seeds). */
export const breakpointTheme = EditorView.baseTheme({
  ".cm-pvBpGutter": { cursor: "pointer" },
  ".cm-pvBpGutter .cm-gutterElement": { width: "14px", display: "flex", alignItems: "center", justifyContent: "center", padding: "0 0 0 4px" },
  ".cm-pvBp": { width: "9px", height: "9px", borderRadius: "50%", boxSizing: "border-box" },
  ".cm-pvBp[data-kind=bp], .cm-pvBp[data-kind=cond]": { background: "var(--chakra-colors-debug-breakpoint-solid)" },
  ".cm-pvBp[data-kind=cond]": { background: "linear-gradient(var(--chakra-colors-debug-breakpoint-solid) 0 36%, var(--chakra-colors-bg) 36% 64%, var(--chakra-colors-debug-breakpoint-solid) 64%)" },
  ".cm-pvBp[data-kind=log]": { background: "var(--chakra-colors-debug-logpoint-solid)", borderRadius: "1px", transform: "rotate(45deg) scale(0.85)" },
  ".cm-pvBp[data-off]": { background: "transparent", border: "1.5px solid var(--chakra-colors-fg-subtle)" },
  ".cm-pvBp[data-unbound]": { opacity: "0.45" },
  ".cm-pvBp[data-kind=ghost]": { opacity: "0", background: "var(--chakra-colors-debug-breakpoint-solid)" },
  ".cm-pvBpGutter .cm-gutterElement:hover .cm-pvBp[data-kind=ghost]": { opacity: "0.35" },
  ".cm-pvBp[data-kind=here]": {
    borderRadius: "0",
    width: "11px",
    height: "10px",
    background: "var(--chakra-colors-debug-paused-solid)",
    clipPath: "polygon(0 15%, 55% 15%, 55% 0, 100% 50%, 55% 100%, 55% 85%, 0 85%)",
  },
  ".cm-pvBp[data-kind=here][data-with-bp]": { boxShadow: "inset 0 0 0 20px var(--chakra-colors-debug-paused-solid)", outline: "2px solid var(--chakra-colors-debug-breakpoint-solid)", outlineOffset: "-1px" },
  ".cm-pvPausedLine": { backgroundColor: "color-mix(in srgb, var(--chakra-colors-debug-paused-solid) 18%, transparent) !important", boxShadow: "inset 2px 0 0 var(--chakra-colors-debug-paused-solid)" },
});
