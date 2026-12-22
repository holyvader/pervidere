import type { GraphNode, Snapshot } from "@pervidere/schema";
import {
  type CoverageCounts,
  type CoverageSnapshotInfo,
  type CoverageState,
  type CoverageSummary,
  type CoverageSummaryRow,
  type CoverageTotals,
  deltaOf,
  type FileCoverage,
  firstColsOf,
  hitsAt,
  lineStates,
  type LineDelta,
  pctText,
  rollup,
  STATE_RANK,
  toLf,
} from "@pervidere/schema/coverage";
import { isTestFile } from "@pervidere/schema/tests";
import type { CallSite } from "../graph/callTree.ts";
import type { StackNode } from "../graph/renderStack.ts";
import { callRowCoverage, type ElementCov, elementCoverage, isFileLike, renderRowCoverage } from "./coverageLens.ts";
import { diffLines, splitRows } from "./lineDiff.ts";

/*
 * Comparing two coverage runs (F18): the older run (base) on the left, the newer (head) on the right,
 * what was gained (▲) and lost (▼) per line, per file, per element and per tree row. Pure, over the
 * runs' summaries and file data, so test/coverageCompare.test.ts checks it against Appendix C.
 *   - the Code tab compares each run on its own text (`raw` file data, F11's kept texts), lines paired
 *     through the same line diff as every code diff (`diffLines` / `splitRows`);
 *   - the trees, the diagram and the element list compare both runs placed on the code as it is now
 *     (A36 b: the server's stale rule, `placeCoverage`), so a file edited since shows `·`, never marks
 *     at the wrong lines.
 */

export type Delta = "gained" | "lost";
export type Side = "base" | "head";

/** "▲" / "▼" / "·". */
export const ARROW: Record<Delta | "same", string> = { gained: "▲", lost: "▼", same: "·" };

const ratio = (c: CoverageCounts | null | undefined) => (c && c.total ? c.covered / c.total : null);

/** Up, down or the same, by the exact ratio (not the floored text: 13 / 22 and 13 / 23 differ). */
export function dirOf(a: CoverageCounts | null | undefined, b: CoverageCounts | null | undefined): Delta | "same" {
  const x = ratio(a);
  const y = ratio(b);
  if (x === null || y === null || x === y) return "same";
  return y > x ? "gained" : "lost";
}

// ── the runs ─────────────────────────────────────────────────────────────────────────────────────

/** Two runs in time order: the older is the base (left), the newer the head (right). */
export function inOrder(a: CoverageSnapshotInfo, b: CoverageSnapshotInfo): { base: CoverageSnapshotInfo; head: CoverageSnapshotInfo } {
  return a.at <= b.at ? { base: a, head: b } : { base: b, head: a };
}

/** Baseline (a): the newest older run of the same package with the same scope (F11). */
export function previousRun(snaps: readonly CoverageSnapshotInfo[], head: CoverageSnapshotInfo): CoverageSnapshotInfo | undefined {
  return snaps.filter((s) => s.id !== head.id && s.package === head.package && s.scope.key === head.scope.key && s.at < head.at).sort((a, b) => b.at - a.at)[0];
}
/** Baseline (b): the package's kept runs (pinned with a name), newest first. */
export function keptRuns(snaps: readonly CoverageSnapshotInfo[], head: CoverageSnapshotInfo): CoverageSnapshotInfo[] {
  return snaps.filter((s) => s.id !== head.id && s.package === head.package && !!s.pinned).sort((a, b) => b.at - a.at);
}
/** Baseline (c): the newest run of the package taken before Claude's session started (`at`: its start, ms). */
export function beforeClaudeRun(snaps: readonly CoverageSnapshotInfo[], head: CoverageSnapshotInfo, sessionAt: number | undefined): CoverageSnapshotInfo | undefined {
  if (sessionAt === undefined || !Number.isFinite(sessionAt)) return undefined;
  return snaps.filter((s) => s.id !== head.id && s.package === head.package && s.at < sessionAt).sort((a, b) => b.at - a.at)[0];
}
/** The other runs a side can be swapped for (same package), newest first. */
export function otherRuns(snaps: readonly CoverageSnapshotInfo[], base: CoverageSnapshotInfo, head: CoverageSnapshotInfo): CoverageSnapshotInfo[] {
  return snaps.filter((s) => s.package === head.package && s.id !== base.id && s.id !== head.id).sort((a, b) => b.at - a.at);
}

/** The banners (F11, F18): different scopes; a side kept without its sources. */
export function compareBanners(base: CoverageSnapshotInfo, head: CoverageSnapshotInfo): { scopes?: string; texts?: string } {
  const out: { scopes?: string; texts?: string } = {};
  if (base.scope.key !== head.scope.key) out.scopes = `Different scopes: '${base.scope.label}' and '${head.scope.label}'`;
  const bare = [!base.texts ? "older" : "", !head.texts ? "newer" : ""].filter(Boolean);
  if (bare.length) out.texts = `The sources of the ${bare.join(" and the ")} run were not kept: its lines are compared by number`;
  return out;
}

// ── totals (the header) ──────────────────────────────────────────────────────────────────────────

export interface TotalDelta {
  label: "Statements" | "Branches" | "Functions";
  from: string;
  to: string;
  dir: Delta | "same";
}
/** `Statements 59% → 63.6% ▲ · Branches 63.3% → 73.3% ▲ · Functions 50% → 66.6% ▲` (A28's floor rule). */
export function totalsDelta(a: CoverageTotals, b: CoverageTotals): TotalDelta[] {
  const out: TotalDelta[] = [];
  const add = (label: TotalDelta["label"], x: CoverageCounts | null, y: CoverageCounts | null) => {
    if (!x && !y) return;
    out.push({ label, from: x ? `${pctText(x)}%` : "–", to: y ? `${pctText(y)}%` : "–", dir: dirOf(x, y) });
  };
  add("Statements", a.statements, b.statements);
  add("Branches", a.branches, b.branches);
  add("Functions", a.functions, b.functions);
  return out;
}
export const totalsText = (ts: readonly TotalDelta[]) => ts.map((t) => `${t.label} ${t.from} → ${t.to}${t.dir === "same" ? "" : ` ${ARROW[t.dir]}`}`).join(" · ");

// ── files (the list) ─────────────────────────────────────────────────────────────────────────────

export type FileFlag = Delta | "mixed" | "text" | "same" | "only-old" | "only-new";
export interface CompareFile {
  file: string;
  flag: FileFlag;
  base?: CoverageSummaryRow;
  head?: CoverageSummaryRow;
  /** Both runs hold it and its text differs between them (the hashes). */
  textChanged: boolean;
  /** The figure the list shows: branches, else statements (bun's lcov has no branches). */
  metric: "branches" | "statements";
  from?: string;
  to?: string;
  dir: Delta | "same";
}
const FLAG_ORDER: Record<FileFlag, number> = { lost: 0, mixed: 1, gained: 2, text: 3, "only-old": 4, "only-new": 5, same: 6 };

/**
 * Every file of either run (test files have no coverage and are left out), flagged: lost / gained /
 * both (`mixed`) by any of statements, branches, functions; `text` when the numbers are equal but the
 * text changed; `same`; or in one run only (never gained or lost). Losses first, "same" last.
 */
export function compareFiles(base: CoverageSummary, head: CoverageSummary): CompareFile[] {
  const a = new Map(base.files.map((r) => [r.file, r]));
  const b = new Map(head.files.map((r) => [r.file, r]));
  const out: CompareFile[] = [];
  for (const file of new Set([...a.keys(), ...b.keys()])) {
    if (isTestFile(file)) continue;
    const x = a.get(file);
    const y = b.get(file);
    const metric = (x?.branches ?? y?.branches) ? "branches" : "statements";
    const fig = (r?: CoverageSummaryRow) => (r ? `${pctText(metric === "branches" ? r.branches : r.statements)}%` : undefined);
    if (!x || !y) {
      out.push({ file, flag: x ? "only-old" : "only-new", ...(x ? { base: x } : {}), ...(y ? { head: y } : {}), textChanged: false, metric, ...(x ? { from: fig(x) } : { to: fig(y) }), dir: "same" });
      continue;
    }
    const dirs = [dirOf(x.statements, y.statements), dirOf(x.branches, y.branches), dirOf(x.functions, y.functions)];
    const up = dirs.includes("gained");
    const down = dirs.includes("lost");
    const textChanged = !!x.hash && !!y.hash && x.hash !== y.hash;
    const flag: FileFlag = up && down ? "mixed" : up ? "gained" : down ? "lost" : textChanged ? "text" : "same";
    out.push({ file, flag, base: x, head: y, textChanged, metric, from: fig(x), to: fig(y), dir: dirOf(metric === "branches" ? x.branches : x.statements, metric === "branches" ? y.branches : y.statements) });
  }
  return out.sort((p, q) => FLAG_ORDER[p.flag] - FLAG_ORDER[q.flag] || p.file.localeCompare(q.file));
}
export const isChange = (f: CompareFile) => f.flag !== "same";
export const hasGain = (f: CompareFile) => f.flag === "gained" || f.flag === "mixed";
export const hasLoss = (f: CompareFile) => f.flag === "lost" || f.flag === "mixed";
export const FLAG_WORD: Record<FileFlag, string> = { gained: "gained", lost: "lost", mixed: "gained and lost", text: "text changed", same: "no change", "only-old": "only in the older run", "only-new": "only in the newer run" };

/** "Badge.tsx  Branches 63.6% → 90.9% ▲" (the list row's words, Copy summary). */
export function fileSummary(f: CompareFile): string {
  const name = f.file.slice(f.file.lastIndexOf("/") + 1);
  const label = f.metric === "branches" ? "Branches" : "Statements";
  if (f.flag === "only-old" || f.flag === "only-new") return `${name}  ${FLAG_WORD[f.flag]}${f.from ?? f.to ? ` (${label} ${f.from ?? f.to})` : ""}`;
  const t = f.base && f.head ? totalsText(totalsDelta(f.base, f.head)) : "";
  return `${name}  ${t}${f.textChanged ? " · text changed" : ""}`;
}

// ── lines (the Code tab) ─────────────────────────────────────────────────────────────────────────

type Mark = Exclude<CoverageState, "none">;
export interface CmpSide {
  line: number;
  text: string;
  state?: Mark;
  /** How often the line's first statement ran (undefined: nothing to count there). */
  hits?: number;
}
/** A row's delta: `new` = a line new in the text (+ with its state), `gone` = only in the older text. */
export type RowDelta = Delta | "same" | "new" | "gone" | "none";
export interface CmpRow {
  left?: CmpSide;
  right?: CmpSide;
  delta: RowDelta;
  /** The text diff's own kind: a changed line keeps it on its number cells (F17's precedence). */
  type: "same" | "del" | "add" | "change";
}
export interface CmpFile {
  rows: CmpRow[];
  /** Newer-side lines that gained / lost. */
  gained: number[];
  lost: number[];
  /** Both texts kept: paired by the line diff; else by line number, with the notice. */
  byText: boolean;
}

/** A run's data on a text: line states and the hits of each line's first statement. */
function sideOf(fc: Pick<FileCoverage, "data" | "text">, text: string | undefined) {
  const cols = text !== undefined ? firstColsOf(text) : undefined;
  const states = cols ? lineStates(fc.data, cols) : stateByNumber(fc);
  const hits = (line: number) => {
    const col = cols?.[line];
    return col === undefined ? undefined : hitsAt(fc.data, line, col);
  };
  return { states, hits };
}
/** No text: each line holding a statement start, by its worst statement (the line rule; no partly). */
function stateByNumber(fc: Pick<FileCoverage, "data">): Record<number, Mark> {
  const out: Record<number, Mark> = {};
  for (const s of fc.data.s) {
    const l = s.at[0];
    const st: Mark = s.n > 0 ? "covered" : "missed";
    if (!out[l] || STATE_RANK[st] < STATE_RANK[out[l]!]) out[l] = st;
  }
  for (const [k, n] of Object.entries(fc.data.lines ?? {})) out[Number(k)] ??= n > 0 ? "covered" : "missed";
  return out;
}

const RANK = (s: Mark | undefined) => (s === "covered" ? 2 : s === "partial" ? 1 : s === "missed" ? 0 : -1);

/**
 * The split table of one file (F18 Code tab): the older run on its own text left, the newer on its own
 * right, each line's state and a delta from `deltaOf` (gained: was not covered or partly, now better;
 * lost: the reverse). A line new in the text is `new`; one only in the older text `gone`. Without
 * either text, lines are paired by number (`byText: false`).
 */
export function compareRows(older: Pick<FileCoverage, "data" | "text">, newer: Pick<FileCoverage, "data" | "text">): CmpFile {
  const oldText = older.text !== undefined ? toLf(older.text) : undefined;
  const newText = newer.text !== undefined ? toLf(newer.text) : undefined;
  const a = sideOf(older, oldText);
  const b = sideOf(newer, newText);
  const gained: number[] = [];
  const lost: number[] = [];
  const side = (s: ReturnType<typeof sideOf>, line: number, text: string): CmpSide => {
    const state = s.states[line];
    const hits = s.hits(line);
    return { line, text, ...(state ? { state } : {}), ...(hits !== undefined ? { hits } : {}) };
  };
  const rows: CmpRow[] = [];
  if (oldText !== undefined && newText !== undefined) {
    const al = oldText.split("\n");
    const bl = newText.split("\n");
    // a final newline is not a line
    if (al.at(-1) === "") al.pop();
    if (bl.at(-1) === "") bl.pop();
    const diff = diffLines(al, bl);
    const map = new Map<number, number>();
    for (const d of diff) if (d.type === "same") map.set(d.a, d.b);
    const deltas = deltaOf(a.states, b.states, map);
    for (const r of splitRows(diff)) {
      const left = r.left ? side(a, r.left.a, r.left.text) : undefined;
      const right = r.right ? side(b, r.right.b, r.right.text) : undefined;
      const paired = r.left?.type === "same";
      const type: CmpRow["type"] = paired ? "same" : left && right ? "change" : left ? "del" : "add";
      let delta: RowDelta;
      if (!right) delta = "gone";
      else if (!paired) delta = "new";
      else delta = lineDelta(deltas[right.line], left?.state, right.state);
      if (delta === "gained") gained.push(right!.line);
      if (delta === "lost") lost.push(right!.line);
      rows.push({ ...(left ? { left } : {}), ...(right ? { right } : {}), delta, type });
    }
    return { rows, gained, lost, byText: true };
  }
  // by number: the lines either side has a state on (and the text that is there)
  const at = oldText?.split("\n");
  const bt = newText?.split("\n");
  const max = Math.max(0, ...Object.keys(a.states).map(Number), ...Object.keys(b.states).map(Number), at?.length ?? 0, bt?.length ?? 0);
  for (let l = 1; l <= max; l++) {
    const sa = a.states[l];
    const sb = b.states[l];
    if (!sa && !sb && at?.[l - 1] === undefined && bt?.[l - 1] === undefined) continue;
    const left = side(a, l, at?.[l - 1] ?? "");
    const right = side(b, l, bt?.[l - 1] ?? "");
    const delta: RowDelta = sa && sb ? (RANK(sb) > RANK(sa) ? "gained" : RANK(sb) < RANK(sa) ? "lost" : "same") : "none";
    if (delta === "gained") gained.push(l);
    if (delta === "lost") lost.push(l);
    rows.push({ left, right, delta, type: "same" });
  }
  return { rows, gained, lost, byText: false };
}
function lineDelta(d: LineDelta | undefined, was: Mark | undefined, now: Mark | undefined): RowDelta {
  if (d === "gained" || d === "lost" || d === "same") return d;
  // a paired line where only one run has a state (a runner change): nothing to say
  return was || now ? "same" : "none";
}

/** D10: `Badge.tsx:11 gained (0× → 1×)` / `… lost (1× → 0×)`. */
export function rowWords(file: string, row: CmpRow): string {
  const name = file.slice(file.lastIndexOf("/") + 1);
  const line = row.right?.line ?? row.left?.line ?? 0;
  const n = (s?: CmpSide) => (s?.hits === undefined ? "–" : `${s.hits}×`);
  if (row.delta === "gained" || row.delta === "lost") return `${name}:${line} ${row.delta} (${n(row.left)} → ${n(row.right)})`;
  if (row.delta === "new") return `${name}:${line} new${row.right?.state ? `, ${STATE_WORDS[row.right.state]}` : ""}`;
  if (row.delta === "gone") return `${name}:${row.left?.line ?? line} only in the older run`;
  return `${name}:${line}${row.right?.state ? ` ${STATE_WORDS[row.right.state]} in both runs` : ""}`;
}
const STATE_WORDS: Record<Mark, string> = { covered: "covered", partial: "partly covered", missed: "not covered" };

/** The rows a fold keeps: a text change or a coverage change (F18: "changed" for the fold means either). */
export const rowChanged = (r: CmpRow) => r.type !== "same" || r.delta === "gained" || r.delta === "lost";

// ── elements and tree rows (A36 b: both runs placed on the code as it is now) ───────────────────

export interface CompareData {
  snapshot: Snapshot;
  base: CoverageSummary;
  head: CoverageSummary;
  /** Per file, each run's data placed on the file now (null: that run doesn't hold it). */
  baseFiles: ReadonlyMap<string, FileCoverage | null>;
  headFiles: ReadonlyMap<string, FileCoverage | null>;
}
export interface DeltaMark {
  /** The newer run's state (what the glyph shows). */
  state: CoverageState;
  was: CoverageState;
  delta?: Delta;
  /** The chip / row text: "60% → 80%", "0× → 1×". */
  chip: string;
  title: string;
}

const rowsByFile = new WeakMap<CoverageSummary, Map<string, CoverageSummaryRow>>();
function rowOf(sum: CoverageSummary, file: string): CoverageSummaryRow | undefined {
  let m = rowsByFile.get(sum);
  if (!m) rowsByFile.set(sum, (m = new Map(sum.files.map((r) => [r.file, r]))));
  return m.get(file);
}
const stateRank = (s: CoverageState) => (s === "none" ? -1 : STATE_RANK[s]);

/** Gained / lost between two states (and, equal, by a figure): undefined when either is not measured. */
function deltaBetween(was: CoverageState, now: CoverageState, from?: number | null, to?: number | null): Delta | undefined {
  if (was === "none" || now === "none") return undefined;
  if (stateRank(now) !== stateRank(was)) return stateRank(now) > stateRank(was) ? "gained" : "lost";
  if (from === undefined || to === undefined || from === null || to === null || from === to) return undefined;
  return to > from ? "gained" : "lost";
}
function mark(was: ElementCov | undefined, now: ElementCov | undefined, name: string): DeltaMark | undefined {
  if (!was && !now) return undefined;
  const ws: CoverageState = was?.state ?? "none";
  const ns: CoverageState = now?.state ?? "none";
  const delta = deltaBetween(ws, ns, ratio(was?.totals.statements) ?? (was?.entered ?? null), ratio(now?.totals.statements) ?? (now?.entered ?? null));
  const chip = `${was?.chip ?? "–"} → ${now?.chip ?? "–"}`;
  return { state: ns, was: ws, ...(delta ? { delta } : {}), chip, title: `${name}: ${chip}${delta ? ` (${delta})` : ""}` };
}

/** An element (a card, an element row): its own numbers in each run. */
export function elementMark(d: CompareData, id: string): DeltaMark | undefined {
  const n = d.snapshot.nodes[id];
  if (!n || n.kind === "external") return undefined;
  const was = elementCoverage(n, rowOf(d.base, n.filePath), d.baseFiles.get(n.filePath));
  const now = elementCoverage(n, rowOf(d.head, n.filePath), d.headFiles.get(n.filePath));
  return mark(was, now, n.name);
}

/** A Render tree row: rendered here in each run (its site in the parent's file, F13), e.g. `Row` missed → partial. */
export function renderMark(d: CompareData, row: StackNode): DeltaMark | undefined {
  const el = d.snapshot.nodes[row.id];
  const site = row.sites?.[0];
  if (!site) return el ? elementMark(d, row.id) : undefined;
  const name = el?.name ?? row.tag ?? row.id;
  const own = (side: Side) => (el && el.kind !== "external" ? elementCoverage(el, rowOf(side === "base" ? d.base : d.head, el.filePath), (side === "base" ? d.baseFiles : d.headFiles).get(el.filePath)) : undefined);
  const at = (side: Side) => {
    const fc = (side === "base" ? d.baseFiles : d.headFiles).get(site.file);
    return renderRowCoverage(row, name, fc?.data, own(side), fc?.staleLines);
  };
  const was = at("base");
  const now = at("head");
  if (was.state === "none" && now.state === "none") return undefined;
  const ran = (r: typeof was) => (r.state === "none" ? "–" : `${r.ran.reduce((t, x) => t + x, 0)}×`);
  const delta = deltaBetween(was.state, now.state);
  const chip = `${ran(was)} → ${ran(now)}`;
  return { state: now.state, was: was.state, ...(delta ? { delta } : {}), chip, title: `${name} rendered here: ${chip}${delta ? ` (${delta})` : ""}` };
}

/** A Call tree row: the call ran (its site in the caller's file, F14) in each run. */
export function callMark(d: CompareData, r: { id: string; site?: CallSite }): DeltaMark | undefined {
  const el = d.snapshot.nodes[r.id];
  const from = r.site ? d.snapshot.nodes[r.site.from]?.filePath : undefined;
  if (!r.site || !from) return el ? elementMark(d, r.id) : undefined;
  const at = (side: Side) => {
    const files = side === "base" ? d.baseFiles : d.headFiles;
    const sum = side === "base" ? d.base : d.head;
    const own = el && el.kind !== "external" ? elementCoverage(el, rowOf(sum, el.filePath), files.get(el.filePath)) : undefined;
    const fc = files.get(from);
    return callRowCoverage(r.site, fc?.data, undefined, own, fc?.staleLines);
  };
  const was = at("base");
  const now = at("head");
  if (was.state === "none" && now.state === "none") return undefined;
  const ran = (c: typeof was) => (c.ran === undefined ? "–" : `${c.ran}×`);
  const delta = deltaBetween(was.state, now.state);
  const chip = `${ran(was)} → ${ran(now)}`;
  const name = el?.name ?? r.id;
  return { state: now.state, was: was.state, ...(delta ? { delta } : {}), chip, title: `${name}: call ran ${chip}${delta ? ` (${delta})` : ""}` };
}

/** One row of the "By element" list: `Badge  3 / 5 → 4 / 5 statements · 7 / 11 → 10 / 11 branches`. */
export interface ElementRow {
  id: string;
  name: string;
  file: string;
  line: number;
  base: CoverageTotals;
  head: CoverageTotals;
  delta?: Delta | "mixed";
  text: string;
}
const counts = (c: CoverageCounts | null) => (c ? `${c.covered} / ${c.total}` : "–");

/** The declarations of the given files whose numbers differ between the runs, losses first (rollup over each run on the code now). */
export function elementRows(d: CompareData, files: readonly string[]): ElementRow[] {
  const want = new Set(files);
  const out: ElementRow[] = [];
  for (const n of Object.values(d.snapshot.nodes) as GraphNode[]) {
    if (!want.has(n.filePath) || !n.loc || isFileLike(n) || n.kind === "type" || n.kind === "external" || n.kind === "route") continue;
    const a = d.baseFiles.get(n.filePath);
    const b = d.headFiles.get(n.filePath);
    if (!a || !b) continue;
    const end = n.endLine ?? n.loc.line;
    const x = rollup(a.data, n.loc.line, end);
    const y = rollup(b.data, n.loc.line, end);
    const dirs = [dirOf(x.statements, y.statements), dirOf(x.branches, y.branches), dirOf(x.functions, y.functions)];
    const up = dirs.includes("gained");
    const down = dirs.includes("lost");
    if (!up && !down) continue;
    const text = [`${counts(x.statements)} → ${counts(y.statements)} statements`, x.branches || y.branches ? `${counts(x.branches)} → ${counts(y.branches)} branches` : ""].filter(Boolean).join(" · ");
    out.push({ id: n.id, name: n.name, file: n.filePath, line: n.loc.line, base: x, head: y, delta: up && down ? "mixed" : up ? "gained" : "lost", text });
  }
  const order = { lost: 0, mixed: 1, gained: 2 } as const;
  return out.sort((p, q) => order[p.delta as keyof typeof order] - order[q.delta as keyof typeof order] || p.file.localeCompare(q.file) || p.line - q.line);
}

// ── the source (AC 8) ────────────────────────────────────────────────────────────────────────────

/** Fetches files of a run: `raw` = on its own text (F18's Code tab), else placed on the file now. */
export type FetchFiles = (snapshot: string, files: string[], raw: boolean) => Promise<FileCoverage[]>;

export interface CoverageSource {
  /** Both runs' ids: a new key, everything read again. */
  key: string;
  base: string;
  head: string;
  files: CompareFile[];
  banners: { scopes?: string; texts?: string };
  /** A file's text as that run kept it (undefined: not kept, or not in that run). */
  read: (file: string, side: Side) => Promise<string | undefined>;
  /** A file's data as that run has it, on its own text (null: not in that run). */
  raw: (file: string, side: Side) => Promise<FileCoverage | null>;
}

/** The compare window's source (F18): the two runs' files flagged, and reads from the runs' kept texts, never git. */
export function coverageSource(base: CoverageSummary, head: CoverageSummary, fetch: FetchFiles): CoverageSource {
  const cache = new Map<string, Promise<FileCoverage | null>>();
  const raw = (file: string, side: Side) => {
    const sum = side === "base" ? base : head;
    const k = `${side}|${file}`;
    let p = cache.get(k);
    if (!p) {
      p = rowOf(sum, file) ? fetch(sum.snapshot.id, [file], true).then((xs) => xs.find((x) => x.data.file === file) ?? null) : Promise.resolve(null);
      cache.set(k, p);
      // a failed read is asked again next time (the file is shown again, the window reopened)
      p.catch(() => cache.delete(k));
    }
    return p;
  };
  return {
    key: `${base.snapshot.id}|${head.snapshot.id}`,
    base: base.snapshot.id,
    head: head.snapshot.id,
    files: compareFiles(base, head),
    banners: compareBanners(base.snapshot, head.snapshot),
    raw,
    read: async (file, side) => (await raw(file, side))?.text,
  };
}
