import { type EditorState, type Extension, Facet, RangeSet, StateEffect, StateField, type Text, type Transaction } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, GutterMarker, gutter, keymap, showTooltip, type Tooltip, ViewPlugin } from "@codemirror/view";
import { type CoverageFileData, type FileCoverage, firstColsOf, hitsAt, type LineState, lineMapOf, lineStates, type MissingBranch, missingOf, placeCoverage, remapCoverage, toLf } from "@rae/schema/coverage";
import { openMenu } from "../components/menus/menuHost.ts";
import { codeStripMenu } from "../components/coverage/coverageMenus.tsx";
import { useExplorer } from "../store.ts";
import { type CovFlash, ensureFiles, fileCoverageOf, sourceFor, useCoverage } from "./coverage.ts";
import { useChangedLines } from "./coverageChanged.ts";
import { siteExtent, writeFocus } from "./coverageSplit.ts";
import { useDebugger } from "./debugger.ts";

/*
 * The coverage lens in Code (F9): a 4 px strip left of the line numbers (width-coded: covered 2 px,
 * not covered 4 px, partly dashed, changed since the run dotted grey), a tint on the line, a dotted
 * underline under each branch arm that never ran and each function never called, hover words, a
 * right-click menu on the strip and the underlines, F7 / ⇧F7 to the next / previous uncovered line.
 *
 * Marks are computed against the text the editor held when they came (`base`); as you type they move
 * with the transaction's changes (only the touched lines are looked at), so a line you touch loses
 * its marks at once, and going back to `base` (undo) brings them back. A file saved since the run
 * comes from the server already placed on the file (B1); the lines it couldn't place, and any unsaved
 * edit when the data comes, say "not measured yet".
 */

export interface LineMark {
  state: LineState;
  hits?: number;
  /** Changed lines mode (F17): a changed line that never ran or ran partly (⚠). */
  risk?: boolean;
}
export interface Under {
  line: number;
  col: number;
  endLine: number;
  endCol: number | null;
  sentence: string;
  branch?: MissingBranch;
}
export interface CovModel {
  base: string;
  lines: Map<number, LineMark>;
  unders: Under[];
}

const fileOf = Facet.define<string, string>({ combine: (v) => v[0] ?? "" });
export const setCoverage = StateEffect.define<CovModel | null>();

/** The words on the strip (and the leading whitespace of a tinted line). */
export function stripWords(m: LineMark, partialTaken?: string): string {
  if (m.state === "stale") return "Changed since the last coverage run: not measured yet";
  if (m.hits === 0 || m.state === "missed") return "Never ran";
  const ran = m.hits === undefined ? "Ran" : `Ran ${m.hits} ${m.hits === 1 ? "time" : "times"}`;
  return m.state === "partial" && partialTaken ? `${ran} · ${partialTaken}` : ran;
}

/**
 * The lens's marks for a file (pure): its data mapped onto `text` (the editor's), the line states, hit
 * counts and the missing arms / functions as underlines. The server sends the data placed on the file
 * on disk (`fc.text`, B1) with the lines it couldn't place (`staleLines`); when the editor holds
 * something else (unsaved edits, S1), the data is mapped once more, from the disk's text to the buffer.
 */
export function coverageModel(fc: Pick<FileCoverage, "data" | "stale" | "text" | "staleLines">, text: string, fnName: (line: number, name: string) => string = (_l, n) => n): CovModel {
  let d: CoverageFileData = fc.data;
  let stale: number[] = fc.staleLines ?? [];
  // what `data` lies on: the server's text; without it, the buffer when the file is unchanged since the run
  const base = fc.text ?? (fc.stale ? undefined : text);
  if (base === undefined) {
    // stale and no text to place it by: nothing can be placed
    const r = placeCoverage(d, undefined, text);
    d = r.data;
    stale = r.stale;
  } else if (toLf(base) !== text) {
    const map = lineMapOf(base, text);
    const r = remapCoverage(d, map, text.split("\n").length);
    d = r.data;
    stale = [...new Set([...r.stale, ...stale.flatMap((l) => map.get(l) ?? [])])].sort((a, b) => a - b);
  }
  const firsts = firstColsOf(text);
  const states = lineStates(d, firsts);
  const lines = new Map<number, LineMark>();
  for (const [l, st] of Object.entries(states)) {
    const n = Number(l);
    lines.set(n, { state: st, hits: hitsAt(d, n, firsts[n] ?? 0) });
  }
  const staleSet = new Set(stale.filter((l) => firsts[l] !== undefined));
  for (const l of staleSet) lines.set(l, { state: "stale" });
  const m = missingOf(d, text);
  const unders: Under[] = [];
  for (const b of m.branches ?? []) {
    if (staleSet.has(b.range[0])) continue;
    unders.push({ line: b.range[0], col: b.range[1], endLine: b.range[2], endCol: b.range[3], sentence: b.sentence, branch: b });
  }
  for (const f of m.functions) {
    if (staleSet.has(f.range[0])) continue;
    const name = fnName(f.range[0], f.name);
    unders.push({ line: f.range[0], col: f.range[1], endLine: f.range[2], endCol: f.range[3], sentence: name === "this function" ? "This function was never called" : `\`${name}()\` was never called` });
  }
  return { base: text, lines, unders };
}

/**
 * Changed lines mode (F17): only the changed lines keep their marks (strip, tint, underlines); a
 * changed line that never ran or ran partly carries the risk mark. Pure.
 */
export function restrictToChanged(model: CovModel, changed: ReadonlySet<number>): CovModel {
  const lines = new Map<number, LineMark>();
  for (const [l, m] of model.lines) if (changed.has(l)) lines.set(l, m.state === "missed" || m.state === "partial" ? { ...m, risk: true } : m);
  return { base: model.base, lines, unders: model.unders.filter((u) => changed.has(u.line)) };
}

/** The risk mark's words (design §2.13). */
export function riskWords(m: LineMark, line: number): { title: string; sub: string } {
  return m.state === "missed" ? { title: "⚠ Changed and never ran", sub: `Line ${line} is in your changes. No test reached it.` } : { title: "⚠ Changed and ran partly", sub: `Line ${line} is in your changes. Some of its branches never ran.` };
}

/** The lines F7 / ⇧F7 step through: every partial line and the first line of each run of missed lines. */
export function uncoveredStops(lines: Map<number, LineMark>): number[] {
  const out: number[] = [];
  const sorted = [...lines.entries()].sort((a, b) => a[0] - b[0]);
  let prevMissed = -2;
  for (const [l, m] of sorted) {
    if (m.state === "partial") out.push(l);
    if (m.state === "missed" && prevMissed !== l - 1) out.push(l);
    if (m.state === "missed") prevMissed = l;
  }
  return out;
}

class CovMarker extends GutterMarker {
  constructor(readonly m: LineMark, readonly words: string) {
    super();
  }
  eq(o: CovMarker) {
    return o.m.state === this.m.state && o.words === this.words;
  }
  toDOM() {
    const el = document.createElement("div");
    el.className = "cm-raeCov";
    el.dataset.state = this.m.state;
    // (the words show in the editor's own tooltip, covTips: no native title)
    el.dataset.words = this.words;
    if (this.m.risk) el.dataset.risk = "";
    el.setAttribute("aria-hidden", "true");
    return el;
  }
}

/** ⚠ beside the strip on a changed line that didn't fully run (F17). */
class RiskMarker extends GutterMarker {
  constructor(readonly state: LineState) {
    super();
  }
  eq(o: RiskMarker) {
    return o.state === this.state;
  }
  toDOM() {
    const el = document.createElement("div");
    el.className = "cm-raeRisk";
    el.dataset.state = this.state;
    el.textContent = "⚠";
    el.setAttribute("aria-hidden", "true");
    return el;
  }
}

interface Shown {
  model: CovModel | null;
  gutter: RangeSet<GutterMarker>;
  risk: RangeSet<GutterMarker>;
  deco: DecorationSet;
  /** Line now → its mark with the strip's words, for hovers, menus and F7 (in line order). */
  now: Map<number, LineMark & { words: string }>;
  /** The underlines in today's positions. */
  unders: (Under & { from: number; to: number })[];
}
const EMPTY: Shown = { model: null, gutter: RangeSet.empty, risk: RangeSet.empty, deco: Decoration.none, now: new Map(), unders: [] };

function takenWords(model: CovModel, baseLine: number): string | undefined {
  const b = model.unders.find((u) => u.branch && u.branch.line === baseLine)?.branch;
  return b ? `${b.taken} of ${b.total} branches taken` : undefined;
}

/** The marks of a model on a document (when the coverage comes: `doc` is the text it was made for, else one line diff). */
function build(model: CovModel, doc: Text): Shown {
  const text = doc.toString();
  const map = text === model.base ? undefined : lineMapOf(model.base, text);
  const at = (l: number) => (map ? map.get(l) : l);
  const now = new Map<number, LineMark & { words: string }>();
  for (const [l, m] of [...model.lines].sort((a, b) => a[0] - b[0])) {
    const n = at(l);
    if (n === undefined || n > doc.lines) continue;
    now.set(n, { ...m, words: stripWords(m, takenWords(model, l)) });
  }
  const unders: Under[] = [];
  for (const u of model.unders) {
    const sl = at(u.line);
    const el = at(u.endLine);
    if (sl !== undefined && el !== undefined && el - sl === u.endLine - u.line) unders.push({ ...u, line: sl, endLine: el });
  }
  return draw(model, doc, now, unders);
}

/** Strip, tints and underlines from marks already in today's lines. */
function draw(model: CovModel, doc: Text, now: Shown["now"], under: Under[]): Shown {
  const deco = [];
  const gutterMarks = [];
  const riskMarks = [];
  for (const [l, m] of now) {
    if (l > doc.lines) continue;
    const from = doc.line(l).from;
    gutterMarks.push(new CovMarker(m, m.words).range(from));
    if (m.risk) riskMarks.push(new RiskMarker(m.state).range(from));
    if (m.state !== "stale") deco.push(Decoration.line({ attributes: { class: "cm-raeCovLine", "data-state": m.state } }).range(from));
  }
  const unders: Shown["unders"] = [];
  for (const u of under) {
    if (u.line > doc.lines || u.endLine > doc.lines) continue;
    const startLine = doc.line(u.line);
    const endLine = doc.line(u.endLine);
    const from = Math.min(startLine.from + u.col, startLine.to);
    const to = u.endCol === null ? endLine.to : Math.min(endLine.from + u.endCol, endLine.to);
    if (to <= from) continue;
    unders.push({ ...u, from, to });
    deco.push(Decoration.mark({ class: "cm-raeCovMiss", attributes: { "data-line": String(u.line) } }).range(from, to));
  }
  return { model, gutter: RangeSet.of(gutterMarks), risk: RangeSet.of(riskMarks), deco: Decoration.set(deco, true), now, unders };
}

/**
 * The lines an edit touched, per change: old lines `a1..a2` became new lines `b1..b2` (either may be
 * empty). Lines whose text is the same on both sides at a change's ends are not touched: a new line
 * typed above a line leaves that line's mark (it only moves down).
 */
interface Touched {
  a1: number;
  a2: number;
  b1: number;
  b2: number;
}
function touchedOf(tr: Transaction): Touched[] {
  const old = tr.startState.doc;
  const doc = tr.state.doc;
  const raw: Touched[] = [];
  tr.changes.iterChangedRanges((fA, tA, fB, tB) => {
    const r = { a1: old.lineAt(fA).number, a2: old.lineAt(tA).number, b1: doc.lineAt(fB).number, b2: doc.lineAt(tB).number };
    const last = raw[raw.length - 1];
    // two changes on one line (several cursors) are one region
    if (last && r.a1 <= last.a2) {
      last.a2 = r.a2;
      last.b2 = r.b2;
    } else raw.push(r);
  });
  for (const r of raw) {
    while (r.a1 <= r.a2 && r.b1 <= r.b2 && old.line(r.a1).text === doc.line(r.b1).text) {
      r.a1++;
      r.b1++;
    }
    while (r.a2 >= r.a1 && r.b2 >= r.b1 && old.line(r.a2).text === doc.line(r.b2).text) {
      r.a2--;
      r.b2--;
    }
  }
  return raw;
}

/** Old line → line now through the touched regions; undefined for a touched line. */
function lineMover(regions: Touched[]): (l: number) => number | undefined {
  return (l) => {
    let delta = 0;
    for (const r of regions) {
      if (l < r.a1) return l + (r.b1 - r.a1);
      if (l <= r.a2) return undefined;
      delta = r.b2 - r.a2;
    }
    return l + delta;
  };
}

/**
 * An edit (S3): the marks move with their lines, a line the edit touched loses its marks, nothing else
 * is recomputed (no diff of the whole file per keystroke). Back at the text the marks were made for
 * (undo), they come back whole.
 */
function follow(v: Shown, tr: Transaction): Shown {
  const model = v.model!;
  const doc = tr.state.doc;
  if (doc.length === model.base.length && doc.toString() === model.base) return build(model, doc);
  const regions = touchedOf(tr);
  if (!regions.length) return v;
  const move = lineMover(regions);
  const now: Shown["now"] = new Map();
  for (const [l, m] of v.now) {
    const n = move(l);
    if (n !== undefined) now.set(n, m);
  }
  const unders: Under[] = [];
  for (const u of v.unders) {
    const sl = move(u.line);
    const el = move(u.endLine);
    if (sl !== undefined && el !== undefined && el - sl === u.endLine - u.line) unders.push({ ...u, line: sl, endLine: el });
  }
  return draw(model, doc, now, unders);
}

const covField = StateField.define<Shown>({
  create: () => EMPTY,
  update(v, tr) {
    let next = v;
    if (tr.docChanged && v.model) next = follow(v, tr);
    for (const e of tr.effects) if (e.is(setCoverage)) next = e.value ? build(e.value, tr.state.doc) : EMPTY;
    return next;
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});

/** The lens's marks in an editor now (tests, menus). */
export const coverageShown = (state: EditorState) => state.field(covField, false);

/** Moves the caret to the next (dir 1) or previous (-1) uncovered line; false when there is none or the lens isn't on. */
export function stepUncovered(view: EditorView, dir: 1 | -1): boolean {
  const shown = view.state.field(covField, false);
  // D7: F7 belongs to the debugger's step into while it is paused
  if (!shown?.model || useCoverage.getState().mode === "off" || useDebugger.getState().status?.paused) return false;
  const stops = uncoveredStops(shown.now);
  if (!stops.length) return false;
  const here = view.state.doc.lineAt(view.state.selection.main.head).number;
  const target = dir === 1 ? (stops.find((l) => l > here) ?? stops[0]!) : ([...stops].reverse().find((l) => l < here) ?? stops[stops.length - 1]!);
  const line = view.state.doc.line(target);
  const col = line.text.search(/\S/);
  view.dispatch({ selection: { anchor: line.from + Math.max(0, col) }, scrollIntoView: true });
  // F16 AC 5: each step is a deliberate act: the tree beside follows it
  writeFocus({ file: view.state.facet(fileOf), line: target, from: "code" });
  return true;
}

function stripMenu(view: EditorView, e: MouseEvent, line: number, under?: Under) {
  const shown = view.state.field(covField, false);
  const m = shown?.now.get(line);
  if (!m && !under) return false;
  const file = view.state.facet(fileOf);
  const text = view.state.doc.line(line).text;
  openMenu(
    e,
    () =>
      codeStripMenu(file, line, { text, ...(m?.risk ? { risk: true } : {}), ...(m?.hits !== undefined ? { hits: m.hits } : m?.state === "missed" ? { hits: 0 } : {}), ...(under ? { sentence: under.sentence, ...(under.branch ? { branch: under.branch } : {}) } : {}) }, {
        missing: () => useCoverage.setState({ missingFor: { file, x: e.clientX, y: e.clientY } }),
        next: () => stepUncovered(view, 1),
        prev: () => stepUncovered(view, -1),
      }),
    `Line ${line}`,
  );
  return true;
}

const tip = (title: string, sub?: string) => {
  const el = document.createElement("div");
  el.className = "cm-raeCovTip";
  const b = document.createElement("div");
  b.className = "cm-raeCovTip__title";
  // `code` in backticks: shown as code
  for (const [i, part] of title.split("`").entries()) {
    if (i % 2) {
      const c = document.createElement("code");
      c.textContent = part;
      b.appendChild(c);
    } else b.appendChild(document.createTextNode(part));
  }
  el.appendChild(b);
  if (sub) {
    const s = document.createElement("div");
    s.className = "cm-raeCovTip__sub";
    s.textContent = sub;
    el.appendChild(s);
  }
  return el;
};

/**
 * The lens's hovers (F9 AC 3): the strip, a marked line's leading whitespace and an underline get the
 * editor's tooltip (300 ms, as CodeMirror's hovers), a tooltip of its own: CodeMirror's `hoverTooltip`
 * stacks every hover source into one box, and the coverage words must not share it with TypeScript's.
 */
const setCovTip = StateEffect.define<Tooltip | null>();
/** CodeMirror puts its `cm-tooltip` class on the dom it is given: the words go inside a box of their own. */
const boxed = (el: HTMLElement) => {
  const box = document.createElement("div");
  box.appendChild(el);
  return box;
};
const covTipField = StateField.define<Tooltip | null>({
  create: () => null,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setCovTip)) v = e.value;
    return tr.docChanged ? null : v;
  },
  provide: (f) => showTooltip.from(f),
});


/** What the pointer is over: a key (the same key keeps the tooltip) and the tooltip; null: nothing of the lens. */
function covTipAt(view: EditorView, e: MouseEvent): { key: string; tip: Tooltip } | null {
  const shown = view.state.field(covField, false);
  if (!shown?.model) return null;
  const target = e.target as HTMLElement;
  if (target.closest?.(".cm-raeCovGutter, .cm-raeRiskGutter")) {
    const block = view.lineBlockAtHeight(e.clientY - view.documentTop);
    const line = view.state.doc.lineAt(block.from);
    const mark = shown.now.get(line.number);
    if (mark?.risk) {
      const r = riskWords(mark, line.number);
      return { key: `s${line.number}`, tip: { pos: line.from, above: true, create: () => ({ dom: boxed(tip(r.title, `${r.sub} ${mark.words}.`)) }) } };
    }
    return mark ? { key: `s${line.number}`, tip: { pos: line.from, above: true, create: () => ({ dom: boxed(tip(mark.words)) }) } } : null;
  }
  if (!target.closest?.(".cm-content")) return null;
  const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
  if (pos === null) return null;
  const u = shown.unders.find((x) => pos >= x.from && pos <= x.to);
  if (u) return { key: `u${u.from}`, tip: { pos: u.from, end: u.to, above: true, create: () => ({ dom: boxed(tip(u.sentence)) }) } };
  // the leading whitespace of a marked line: the strip's words
  const line = view.state.doc.lineAt(pos);
  const mark = shown.now.get(line.number);
  const lead = line.text.search(/\S/);
  if (!mark || lead < 0 || pos - line.from > lead) return null;
  return { key: `l${line.number}`, tip: { pos: line.from, end: line.from + lead, above: true, create: () => ({ dom: boxed(tip(mark.words)) }) } };
}

const covTips = ViewPlugin.fromClass(
  class {
    key: string | undefined;
    timer: ReturnType<typeof setTimeout> | undefined;
    constructor(readonly view: EditorView) {
      view.dom.addEventListener("mousemove", this.move);
      view.dom.addEventListener("mouseleave", this.leave);
    }
    move = (e: MouseEvent) => {
      const at = covTipAt(this.view, e);
      if (at?.key === this.key) return;
      this.clear();
      if (!at) return;
      this.key = at.key;
      this.timer = setTimeout(() => this.view.dispatch({ effects: setCovTip.of(at.tip) }), 300);
    };
    leave = () => this.clear();
    clear() {
      clearTimeout(this.timer);
      this.key = undefined;
      if (this.view.state.field(covTipField, false)) this.view.dispatch({ effects: setCovTip.of(null) });
    }
    destroy() {
      clearTimeout(this.timer);
      this.view.dom.removeEventListener("mousemove", this.move);
      this.view.dom.removeEventListener("mouseleave", this.leave);
    }
  },
);

/** The editors with the lens (the palette's Next uncovered goes to the focused one, else the newest). */
const editors = new Set<EditorView>();
export function stepUncoveredInEditor(dir: 1 | -1): boolean {
  const list = [...editors];
  const view = list.find((v) => v.hasFocus) ?? list[list.length - 1];
  if (!view) return false;
  const ok = stepUncovered(view, dir);
  if (ok) view.focus();
  return ok;
}

/** Keeps an editor's marks in step with the lens, the shown run and the file's data. */
const sync = ViewPlugin.fromClass(
  class {
    unsub: () => void;
    queued = false;
    gone = false;
    last?: FileCoverage | null;
    lastMode?: string;
    lastChanged?: unknown;
    flashSeq = 0;
    flashTimer: ReturnType<typeof setTimeout> | undefined;
    unsubChanged: () => void;
    constructor(readonly view: EditorView) {
      editors.add(view);
      this.unsub = useCoverage.subscribe((s, p) => {
        if (s.mode !== p.mode || s.summaries !== p.summaries || s.files !== p.files) this.push();
        if (s.flash !== p.flash) this.flash();
      });
      this.unsubChanged = useChangedLines.subscribe((s, p) => {
        if (s.files !== p.files && useCoverage.getState().mode === "changed") this.push();
      });
      this.push();
      // a site picked in a tree just before this editor opened its file (F16): flashed once it's here
      queueMicrotask(() => !this.gone && this.flash());
    }
    /** F16: the site a tree row opened, flashed for 1.2 s in its state's colour (reduced motion: until the next act). */
    flash() {
      const f: CovFlash | undefined = useCoverage.getState().flash;
      if (!f || f.seq === this.flashSeq || f.file !== this.view.state.facet(fileOf) || Date.now() - f.at > 4000) return;
      this.flashSeq = f.seq;
      const doc = this.view.state.doc;
      if (f.line > doc.lines) return;
      const line = doc.line(f.line);
      let from: number;
      let to: number;
      if (f.kind === "range") {
        from = line.from + Math.min(f.col, line.length);
        const end = doc.line(Math.min(f.endLine ?? f.line, doc.lines));
        to = f.endCol === null || f.endCol === undefined ? end.to : end.from + Math.min(f.endCol, end.length);
      } else {
        const [a, b] = siteExtent(line.text, f.col, f.kind);
        from = line.from + a;
        to = line.from + b;
      }
      if (to <= from) to = line.to;
      clearTimeout(this.flashTimer);
      this.view.dispatch({ effects: [setSiteFlash.of({ from, to, state: f.state }), EditorView.scrollIntoView(from, { y: "center" })] });
      if (!matchMedia?.("(prefers-reduced-motion: reduce)").matches) this.flashTimer = setTimeout(() => !this.gone && this.view.dispatch({ effects: setSiteFlash.of(null) }), 1200);
    }
    push() {
      if (this.queued) return;
      this.queued = true;
      queueMicrotask(() => {
        this.queued = false;
        if (this.gone) return;
        const file = this.view.state.facet(fileOf);
        const st = useCoverage.getState();
        const fc = st.mode === "off" ? null : fileCoverageOf(file);
        if (fc === undefined && st.mode !== "off" && sourceFor(file)) void ensureFiles([file]);
        const changed = st.mode === "changed" ? (useChangedLines.getState().files[file] ?? null) : undefined;
        if (fc === this.last && st.mode === this.lastMode && changed === this.lastChanged) return;
        this.last = fc;
        this.lastMode = st.mode;
        this.lastChanged = changed;
        if (!fc) {
          if (this.view.state.field(covField, false)?.model) this.view.dispatch({ effects: setCoverage.of(null) });
          return;
        }
        const snap = useExplorer.getState().snapshot;
        const name = (line: number, n: string) => {
          if (!/^\(anonymous/.test(n)) return n;
          const el = snap ? Object.values(snap.nodes).find((x) => x.filePath === file && x.loc?.line === line && x.kind !== "module") : undefined;
          return el?.name ?? "this function";
        };
        const model = coverageModel(fc, this.view.state.doc.toString(), name);
        // Changed lines (F17): marks on the changed lines only, ⚠ where they didn't fully run
        this.view.dispatch({ effects: setCoverage.of(changed === undefined ? model : restrictToChanged(model, new Set(changed?.added ?? []))) });
      });
    }
    destroy() {
      this.gone = true;
      clearTimeout(this.flashTimer);
      editors.delete(this.view);
      this.unsub();
      this.unsubChanged();
    }
  },
);

/** F16: the site a tree row opened, flashed in its state's colour. */
const setSiteFlash = StateEffect.define<{ from: number; to: number; state: string } | null>();
const siteFlashField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setSiteFlash)) v = e.value ? Decoration.set([Decoration.mark({ class: "cm-raeCovSite", attributes: { "data-state": e.value.state } }).range(e.value.from, e.value.to)]) : Decoration.none;
    // the next act (typing, a click elsewhere) ends it (reduced motion keeps it until then)
    if (tr.docChanged || tr.isUserEvent("select")) return tr.effects.some((e) => e.is(setSiteFlash)) ? v.map(tr.changes) : Decoration.none;
    return v;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** A deliberate pick of a mark in Code (F16): the strip's line, or an underlined arm's range; the tree beside follows. */
function focusLine(view: EditorView, line: number) {
  if (!view.state.field(covField, false)?.now.has(line)) return false;
  writeFocus({ file: view.state.facet(fileOf), line, from: "code" });
  return false;
}

/** The lens in a working-tree editor: placed between the breakpoints and the line numbers. */
export function coverageLens(file: string): Extension {
  return [
    fileOf.of(file),
    covField,
    siteFlashField,
    sync,
    gutter({
      class: "cm-raeRiskGutter",
      markers: (view) => view.state.field(covField).risk,
      domEventHandlers: {
        click: (view, line) => focusLine(view, view.state.doc.lineAt(line.from).number),
        contextmenu: (view, line, event) => stripMenu(view, event as MouseEvent, view.state.doc.lineAt(line.from).number),
      },
    }),
    gutter({
      class: "cm-raeCovGutter",
      markers: (view) => view.state.field(covField).gutter,
      domEventHandlers: {
        click: (view, line) => focusLine(view, view.state.doc.lineAt(line.from).number),
        contextmenu: (view, line, event) => stripMenu(view, event as MouseEvent, view.state.doc.lineAt(line.from).number),
      },
    }),
    covTipField,
    covTips,
    EditorView.domEventHandlers({
      click: (e, view) => {
        const el = (e.target as HTMLElement).closest?.(".cm-raeCovMiss");
        if (!el) return false;
        const pos = view.posAtDOM(el);
        const u = view.state.field(covField, false)?.unders.find((x) => pos >= x.from && pos < x.to);
        if (u) writeFocus({ file: view.state.facet(fileOf), line: u.line, col: u.col, endLine: u.endLine, endCol: u.endCol, from: "code" });
        return false;
      },
      contextmenu: (e, view) => {
        const el = (e.target as HTMLElement).closest?.(".cm-raeCovMiss");
        if (!el) return false;
        const pos = view.posAtDOM(el);
        const shown = view.state.field(covField, false);
        const u = shown?.unders.find((x) => pos >= x.from && pos < x.to);
        if (!u) return false;
        return stripMenu(view, e, u.line, u);
      },
    }),
    keymap.of([
      { key: "F7", run: (v) => stepUncovered(v, 1) },
      { key: "Shift-F7", run: (v) => stepUncovered(v, -1) },
    ]),
    covTheme,
  ];
}

const covTheme = EditorView.baseTheme({
  ".cm-raeCovGutter .cm-gutterElement": { width: "4px", padding: "0", display: "flex", alignItems: "stretch" },
  ".cm-raeCov": { width: "4px", height: "100%", minHeight: "1em" },
  ".cm-raeCov[data-state=covered]": { width: "2px", background: "var(--cov-covered)" },
  ".cm-raeCov[data-state=missed]": { background: "var(--cov-missed)" },
  ".cm-raeCov[data-state=partial]": { background: "var(--cov-dash-partial)" },
  ".cm-raeCov[data-state=stale]": { width: "3px", background: "repeating-linear-gradient(180deg, var(--cov-none) 0 2px, transparent 2px 4px)" },
  // F17: on a line the merge view colours ("Show diff"), its background wins; strip, underline and ⚠ carry coverage
  ".cm-raeCovLine[data-state=covered]:not(.cm-changedLine)": { background: "var(--cov-tint-covered)" },
  ".cm-raeCovLine[data-state=missed]:not(.cm-changedLine)": { background: "var(--cov-tint-missed)" },
  ".cm-raeCovLine[data-state=partial]:not(.cm-changedLine)": { background: "var(--cov-tint-partial)" },
  ".cm-raeRiskGutter .cm-gutterElement": { padding: "0 1px", fontSize: "10px", lineHeight: "inherit", display: "flex", alignItems: "center" },
  ".cm-raeRisk": { color: "var(--chakra-colors-coverage-missed-fg)" },
  ".cm-raeCovGutter .cm-gutterElement, .cm-raeRiskGutter .cm-gutterElement": { cursor: "pointer" },
  ".cm-raeCovMiss": { textDecoration: "underline dotted 2px var(--cov-missed)", textUnderlineOffset: "3px" },
  ".cm-raeCovTip": { padding: "4px 8px", fontSize: "12px", maxWidth: "420px", fontFamily: "var(--chakra-fonts-body)" },
  ".cm-raeCovTip__title": { fontWeight: "600" },
  ".cm-raeCovTip__title code": { fontFamily: "var(--chakra-fonts-mono)", fontWeight: "400" },
  ".cm-raeCovTip__sub": { color: "var(--chakra-colors-fg-muted)" },
});
