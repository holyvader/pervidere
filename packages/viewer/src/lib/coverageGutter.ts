import { type EditorState, type Extension, Facet, RangeSet, StateEffect, StateField, type Text } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, GutterMarker, gutter, hoverTooltip, keymap, ViewPlugin } from "@codemirror/view";
import { type CoverageFileData, type FileCoverage, firstColsOf, hitsAt, type LineState, lineMapOf, lineStates, type MissingBranch, missingOf, remapCoverage } from "@rae/schema/coverage";
import { openMenu } from "../components/menus/menuHost.ts";
import { codeStripMenu } from "../components/coverage/coverageMenus.tsx";
import { useExplorer } from "../store.ts";
import { ensureFiles, fileCoverageOf, sourceFor, useCoverage } from "./coverage.ts";
import { useDebugger } from "./debugger.ts";

/*
 * The coverage lens in Code (F9): a 4 px strip left of the line numbers (width-coded: covered 2 px,
 * not covered 4 px, partly dashed, changed since the run dotted grey), a tint on the line, a dotted
 * underline under each branch arm that never ran and each function never called, hover words, a
 * right-click menu on the strip and the underlines, F7 / ⇧F7 to the next / previous uncovered line.
 *
 * Marks are computed against the text the editor held when they came (`base`); as you type they
 * follow by a line diff against it, so a line you touch loses its marks at once and undo brings them
 * back. A file saved since the run comes stale from the server: its run-time text is remapped onto
 * the file (`remapCoverage`) and the lines it cannot place say "not measured yet".
 */

export interface LineMark {
  state: LineState;
  hits?: number;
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
 * counts and the missing arms / functions as underlines. `stale`: the server says the file changed.
 */
export function coverageModel(fc: Pick<FileCoverage, "data" | "stale" | "text">, text: string, fnName: (line: number, name: string) => string = (_l, n) => n): CovModel {
  let d: CoverageFileData = fc.data;
  let stale: number[] = [];
  const lineCount = text.split("\n").length;
  if (fc.stale) {
    if (fc.text !== undefined) {
      const r = remapCoverage(d, lineMapOf(fc.text, text), lineCount);
      d = r.data;
      stale = r.stale;
    } else {
      // no text kept with the run: nothing can be placed
      stale = Object.keys(firstColsOf(text)).map(Number);
      d = { ...d, s: [], f: [], b: d.b ? [] : null, ...(d.lines ? { lines: {} } : {}) };
    }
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
    if (staleSet.has(f.line)) continue;
    const name = fnName(f.line, f.name);
    unders.push({ line: f.range[0], col: f.range[1], endLine: f.range[2], endCol: f.range[3], sentence: name === "this function" ? "This function was never called" : `\`${name}()\` was never called` });
  }
  return { base: text, lines, unders };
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
    el.title = this.words;
    el.setAttribute("aria-hidden", "true");
    return el;
  }
}

interface Shown {
  model: CovModel | null;
  /** base line → line now (identity when the text is unchanged). */
  map?: Map<number, number>;
  gutter: RangeSet<GutterMarker>;
  deco: DecorationSet;
  /** Line now → its mark (and the underlines in today's positions), for hovers, menus and F7. */
  now: Map<number, LineMark>;
  unders: (Under & { from: number; to: number })[];
}
const EMPTY: Shown = { model: null, gutter: RangeSet.empty, deco: Decoration.none, now: new Map(), unders: [] };

function takenWords(model: CovModel, baseLine: number): string | undefined {
  const b = model.unders.find((u) => u.branch && u.branch.line === baseLine)?.branch;
  return b ? `${b.taken} of ${b.total} branches taken` : undefined;
}

function build(model: CovModel, doc: Text): Shown {
  const text = doc.toString();
  const same = text === model.base;
  const map = same ? undefined : lineMapOf(model.base, text);
  const at = (l: number) => (same ? l : map!.get(l));
  const marks: { line: number; m: LineMark; words: string }[] = [];
  const now = new Map<number, LineMark>();
  for (const [l, m] of model.lines) {
    const n = at(l);
    if (n === undefined || n > doc.lines) continue;
    now.set(n, m);
    marks.push({ line: n, m, words: stripWords(m, takenWords(model, l)) });
  }
  marks.sort((a, b) => a.line - b.line);
  const deco = [];
  for (const k of marks) if (k.m.state !== "stale") deco.push(Decoration.line({ attributes: { class: "cm-raeCovLine", "data-state": k.m.state } }).range(doc.line(k.line).from));
  const unders: Shown["unders"] = [];
  for (const u of model.unders) {
    const sl = at(u.line);
    const el = at(u.endLine);
    if (sl === undefined || el === undefined || sl > doc.lines || el > doc.lines) continue;
    const startLine = doc.line(sl);
    const endLine = doc.line(el);
    const from = Math.min(startLine.from + u.col, startLine.to);
    const to = u.endCol === null ? endLine.to : Math.min(endLine.from + u.endCol, endLine.to);
    if (to <= from) continue;
    unders.push({ ...u, line: sl, endLine: el, from, to });
    deco.push(Decoration.mark({ class: "cm-raeCovMiss", attributes: { "data-line": String(sl) } }).range(from, to));
  }
  return {
    model,
    ...(map ? { map } : {}),
    gutter: RangeSet.of(marks.map((k) => new CovMarker(k.m, k.words).range(doc.line(k.line).from))),
    deco: Decoration.set(deco, true),
    now,
    unders,
  };
}

const covField = StateField.define<Shown>({
  create: () => EMPTY,
  update(v, tr) {
    let next = v;
    if (tr.docChanged && v.model) next = build(v.model, tr.state.doc);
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
      codeStripMenu(file, line, { text, ...(m?.hits !== undefined ? { hits: m.hits } : m?.state === "missed" ? { hits: 0 } : {}), ...(under ? { sentence: under.sentence, ...(under.branch ? { branch: under.branch } : {}) } : {}) }, {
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

const covHover = hoverTooltip(
  (view, pos) => {
    const shown = view.state.field(covField, false);
    if (!shown?.model) return null;
    const u = shown.unders.find((x) => pos >= x.from && pos <= x.to);
    if (u) {
      const m = /^(.*?)( \(\d+ of \d+ branches taken\))?$/.exec(u.sentence)!;
      return { pos: u.from, end: u.to, above: true, create: () => ({ dom: tip(m[1]!, m[2] ? `${m[2].slice(2, -1)} · line ${u.line}` : `line ${u.line}`) }) };
    }
    // the leading whitespace of a marked line: the strip's words
    const line = view.state.doc.lineAt(pos);
    const mark = shown.now.get(line.number);
    const lead = line.text.search(/\S/);
    if (!mark || lead < 0 || pos - line.from > lead) return null;
    const baseLine = [...(shown.map ?? new Map())].find(([, n]) => n === line.number)?.[0] ?? line.number;
    return { pos: line.from, end: line.from + lead, above: true, create: () => ({ dom: tip(stripWords(mark, takenWords(shown.model!, baseLine))) }) };
  },
  { hoverTime: 300 },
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
    constructor(readonly view: EditorView) {
      editors.add(view);
      this.unsub = useCoverage.subscribe((s, p) => {
        if (s.mode !== p.mode || s.summaries !== p.summaries || s.files !== p.files) this.push();
      });
      this.push();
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
        if (fc === this.last && st.mode === this.lastMode) return;
        this.last = fc;
        this.lastMode = st.mode;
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
        this.view.dispatch({ effects: setCoverage.of(coverageModel(fc, this.view.state.doc.toString(), name)) });
      });
    }
    destroy() {
      this.gone = true;
      editors.delete(this.view);
      this.unsub();
    }
  },
);

/** The lens in a working-tree editor: placed between the breakpoints and the line numbers. */
export function coverageLens(file: string): Extension {
  return [
    fileOf.of(file),
    covField,
    sync,
    gutter({
      class: "cm-raeCovGutter",
      markers: (view) => view.state.field(covField).gutter,
      domEventHandlers: {
        contextmenu: (view, line, event) => stripMenu(view, event as MouseEvent, view.state.doc.lineAt(line.from).number),
      },
    }),
    covHover,
    EditorView.domEventHandlers({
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
  ".cm-raeCovLine[data-state=covered]": { background: "var(--cov-tint-covered)" },
  ".cm-raeCovLine[data-state=missed]": { background: "var(--cov-tint-missed)" },
  ".cm-raeCovLine[data-state=partial]": { background: "var(--cov-tint-partial)" },
  ".cm-raeCovMiss": { textDecoration: "underline dotted 2px var(--cov-missed)", textUnderlineOffset: "3px" },
  ".cm-raeCovTip": { padding: "4px 8px", fontSize: "12px", maxWidth: "420px", fontFamily: "var(--chakra-fonts-body)" },
  ".cm-raeCovTip__title": { fontWeight: "600" },
  ".cm-raeCovTip__title code": { fontFamily: "var(--chakra-fonts-mono)", fontWeight: "400" },
  ".cm-raeCovTip__sub": { color: "var(--chakra-colors-fg-muted)" },
});
