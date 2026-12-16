/**
 * Coverage: the types shared by the server and the viewer, and the pure mapping library that lays
 * istanbul's statement, function and branch ranges over the scanner's elements (spec F8, F11, F12).
 * No DOM, no fs: the scanner parses runner output into `CoverageFileData`, the viewer asks these
 * functions what a line, a JSX element, a call or a condition did.
 */
import type { Condition, Loc } from "./index.ts";
import type { TestRunnerId } from "./tests.ts";

/** A source range as istanbul gives it: lines 1-based, columns 0-based. `endCol: null` = to the end of that line (the v8 provider). */
export type CovRange = [line: number, col: number, endLine: number, endCol: number | null];
export type CoverageBranchType = "if" | "cond-expr" | "binary-expr" | "switch" | "default-arg" | "other";
export type CoverageProvider = "v8" | "istanbul" | "lcov";
export interface CoverageArm {
  /** `null`: istanbul's empty location (the implicit else of an `if`). */
  at: CovRange | null;
  n: number;
}
export interface CoverageBranch {
  type: CoverageBranchType;
  at: CovRange;
  arms: CoverageArm[];
}
export interface CoverageFn {
  name: string;
  decl: CovRange;
  body: CovRange;
  n: number;
}
export interface CoverageFileData {
  /** Project-relative path. */
  file: string;
  /** sha1 of the file's bytes when the run ended: what "stale" is decided by. "" = unknown (always stale). */
  hash: string;
  provider: CoverageProvider;
  s: { at: CovRange; n: number }[];
  f: CoverageFn[];
  /** `null`: the runner reports no branches (bun's lcov). */
  b: CoverageBranch[] | null;
  /** lcov only: line → hits (there are no statement ranges). */
  lines?: Record<number, number>;
  /** lcov with FNF / FNH but no FN lines (bun): the function counts, without ranges. */
  fnTotals?: CoverageCounts;
}
export interface CoverageCounts {
  total: number;
  covered: number;
}
export interface CoverageTotals {
  statements: CoverageCounts;
  lines: CoverageCounts;
  functions: CoverageCounts;
  branches: CoverageCounts | null;
}
export interface CoverageSummaryRow extends CoverageTotals {
  file: string;
  /** The file changed since the run: its numbers are from before your edits. */
  stale?: true;
  /** sha1 of the file's bytes when the run ended (comparing two runs: did the text change between them, F18). */
  hash?: string;
  /** What's missing, counted: never-run lines, untaken arms, never-called functions. */
  missing?: { lines: number; branches: number; functions: number };
}
/** One coverage run, kept (F11). */
export interface CoverageSnapshotInfo {
  id: string;
  /** The test run that made it. */
  run: string;
  root: string;
  package: string;
  at: number;
  /** key: "all", or a hash of the sorted test files / test ids; `files` / `tests`: what ran (Run again runs them again). */
  scope: { label: string; key: string; files?: string[]; tests?: string[] };
  runner: TestRunnerId;
  provider: CoverageProvider;
  git?: { branch?: string; sha?: string; dirty: boolean };
  total: CoverageTotals;
  files: number;
  /** Kept as a baseline, under this name ("main"). */
  pinned?: string;
  /** Sources are kept with it (false when it was over the size cap: it can be shown, not remapped across edits). */
  texts: boolean;
}
export interface CoverageSummary {
  snapshot: CoverageSnapshotInfo;
  files: CoverageSummaryRow[];
}
export interface FileCoverage {
  snapshot: string;
  /** Placed on `text` (the file as it is on disk now): a file changed since the run comes remapped by the server (B1). */
  data: CoverageFileData;
  /** The file on disk no longer has `data.hash`: its numbers are from before your edits. */
  stale: boolean;
  /** The text `data` lies on, with "\n" line ends (the file now; when not stale, the run's text if kept). */
  text?: string;
  /** Lines of `text` nothing of the run could be placed on (changed or new since the run): "not measured yet". */
  staleLines?: number[];
  /** Asked `raw` (F18): `data` lies on the run's own text, which is `text` when the run kept it (never the file now). */
  raw?: true;
}
export type CoverageState = "covered" | "partial" | "missed" | "none";
/** A line's state in the lens: a coverage state, or `stale` (changed since the run: not measured yet). */
export type LineState = Exclude<CoverageState, "none"> | "stale";
export type CoverageMode = "off" | "all" | "changed";

// ---- parsing istanbul's JSON ------------------------------------------------------------------

type IstLoc = { start?: { line?: number; column?: number | null }; end?: { line?: number; column?: number | null } };
const BRANCH_TYPES = new Set<CoverageBranchType>(["if", "cond-expr", "binary-expr", "switch", "default-arg"]);

function rangeOf(l: IstLoc | undefined): CovRange | null {
  const s = l?.start;
  const e = l?.end;
  if (!s || typeof s.line !== "number") return null;
  const sc = typeof s.column === "number" ? s.column : 0;
  const el = typeof e?.line === "number" ? e.line : s.line;
  const ec = typeof e?.column === "number" ? e.column : null;
  return [s.line, sc, el, ec];
}

/**
 * One file object of `coverage-final.json` (vitest with either provider, jest) → `CoverageFileData`.
 * `provider` is v8 when the object has `meta` (vitest's v8 provider), else istanbul.
 */
export function fromIstanbul(o: any, file: string, hash = ""): CoverageFileData {
  const s: CoverageFileData["s"] = [];
  for (const [k, v] of Object.entries<IstLoc>(o?.statementMap ?? {})) {
    const at = rangeOf(v);
    if (at) s.push({ at, n: Number(o.s?.[k]) || 0 });
  }
  const f: CoverageFn[] = [];
  for (const [k, v] of Object.entries<IstLoc & { name?: string; decl?: IstLoc; loc?: IstLoc }>(o?.fnMap ?? {})) {
    const body = rangeOf(v.loc) ?? rangeOf(v);
    const decl = rangeOf(v.decl) ?? body;
    if (body && decl) f.push({ name: String(v.name ?? "(anonymous)"), decl, body, n: Number(o.f?.[k]) || 0 });
  }
  const b: CoverageBranch[] = [];
  for (const [k, v] of Object.entries<IstLoc & { type?: string; loc?: IstLoc; locations?: IstLoc[] }>(o?.branchMap ?? {})) {
    const at = rangeOf(v.loc) ?? rangeOf(v.locations?.[0]);
    if (!at) continue;
    const counts: unknown[] = Array.isArray(o.b?.[k]) ? o.b[k] : [];
    const locs = v.locations ?? [];
    const arms = counts.map((n, i) => ({ at: rangeOf(locs[i]), n: Number(n) || 0 }));
    const type = BRANCH_TYPES.has(v.type as CoverageBranchType) ? (v.type as CoverageBranchType) : "other";
    b.push({ type, at, arms });
  }
  return { file, hash, provider: o?.meta ? "v8" : "istanbul", s, f, b };
}

// ---- positions ----------------------------------------------------------------------------------

/** Lines 1-based, columns 0-based. `endCol: null` = the whole end line. */
export function holds(r: CovRange, line: number, col: number): boolean {
  const [sl, sc, el, ec] = r;
  if (line < sl || line > el) return false;
  if (line === sl && col < sc) return false;
  if (line === el && ec !== null && col >= ec) return false;
  return true;
}
/** `a` starts after `b`. */
const later = (a: CovRange, b: CovRange) => (a[0] !== b[0] ? a[0] > b[0] : a[1] > b[1]);
const sameStart = (a: CovRange, b: CovRange) => a[0] === b[0] && a[1] === b[1];
/** v8 can't tell a default parameter used from unused (its count mirrors the function's): never a mark. */
const ignoredArm = (d: CoverageFileData, b: CoverageBranch) => b.type === "default-arg" && d.provider === "v8";

/** The innermost function whose body holds the position. */
export function functionAt(d: CoverageFileData, line: number, col: number): CoverageFn | undefined {
  let fn: CoverageFn | undefined;
  for (const f of d.f) if (holds(f.body, line, col) && (!fn || later(f.body, fn.body))) fn = f;
  return fn;
}

/**
 * How often the code at a position ran (spec F12): the statement or positional branch arm that holds
 * it and starts latest wins (an arm beats a statement on a tie; `if` and `default-arg` arms are not
 * positional), unless the innermost function holding it starts later or was never entered.
 * `undefined` = not measured here. lcov: the line's hits.
 */
export function hitsAt(d: CoverageFileData, line: number, col: number): number | undefined {
  if (d.lines) return d.lines[line];
  let best: { at: CovRange; n: number } | undefined;
  for (const s of d.s) if (holds(s.at, line, col) && (!best || later(s.at, best.at))) best = s;
  for (const b of d.b ?? []) {
    if (b.type === "if" || b.type === "default-arg") continue;
    for (const a of b.arms) {
      if (!a.at || !holds(a.at, line, col)) continue;
      if (!best || later(a.at, best.at) || sameStart(a.at, best.at)) best = { at: a.at, n: a.n };
    }
  }
  const fn = functionAt(d, line, col);
  if (fn && fn.n === 0) return 0;
  if (best && (!fn || !later(fn.body, best.at))) return best.n;
  if (fn) return fn.n;
  return undefined;
}

/** Each line's first non-blank column (0-based), for `lineStates`. */
export function firstColsOf(text: string): Record<number, number> {
  const out: Record<number, number> = {};
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const c = lines[i]!.search(/\S/);
    if (c >= 0) out[i + 1] = c;
  }
  return out;
}

/**
 * Per line with text: covered / partial / missed, following ranges (not only statement starts): the
 * JSX inside a long `return (…)` by the arm that holds it, a function's header by whether it was
 * entered. Lines no range holds (imports, types) have no state.
 */
export function lineStates(d: CoverageFileData, firstCols: Record<number, number>): Record<number, Exclude<CoverageState, "none">> {
  const out: Record<number, Exclude<CoverageState, "none">> = {};
  for (const [k, c] of Object.entries(firstCols)) {
    const l = Number(k);
    let n = hitsAt(d, l, c);
    if (n === undefined && !d.lines) {
      const f = d.f.find((x) => x.decl[0] === l);
      if (f) n = f.n;
    }
    if (n === undefined) continue;
    if (n === 0) {
      out[l] = "missed";
      continue;
    }
    let partial = false;
    for (const b of d.b ?? []) {
      if (ignoredArm(d, b)) continue;
      if (b.type === "if") {
        if (b.at[0] === l && b.arms.some((a) => a.n === 0)) partial = true;
        continue;
      }
      for (const a of b.arms) if (a.n === 0 && (a.at ? a.at[0] === l : b.at[0] === l)) partial = true;
    }
    for (const s of d.s) if (s.at[0] === l && s.n === 0) partial = true;
    out[l] = partial ? "partial" : "covered";
  }
  return out;
}

// ---- numbers ------------------------------------------------------------------------------------

const counts = (ns: number[]): CoverageCounts => ({ total: ns.length, covered: ns.filter((n) => n > 0).length });

/** istanbul's line rule: a line's hits = the max over the statements that start on it. */
function statementLines(d: CoverageFileData): Map<number, number> {
  if (d.lines) return new Map(Object.entries(d.lines).map(([l, n]) => [Number(l), n]));
  const m = new Map<number, number>();
  for (const s of d.s) m.set(s.at[0], Math.max(m.get(s.at[0]) ?? 0, s.n));
  return m;
}

/** F8's numbers: statements, lines, functions, branch arms. Equal to the runner's own report. */
export function summaryOf(d: CoverageFileData): CoverageTotals {
  const lines = counts([...statementLines(d).values()]);
  return {
    statements: d.lines ? lines : counts(d.s.map((s) => s.n)),
    lines,
    functions: d.fnTotals ?? counts(d.f.map((f) => f.n)),
    branches: d.b ? counts(d.b.flatMap((b) => b.arms.map((a) => a.n))) : null,
  };
}

/** Adds totals (a package, a folder, a selection of files). */
export function addTotals(rows: CoverageTotals[]): CoverageTotals {
  const add = (pick: (r: CoverageTotals) => CoverageCounts | null) => {
    let any = false;
    const c = { total: 0, covered: 0 };
    for (const r of rows) {
      const x = pick(r);
      if (!x) continue;
      any = true;
      c.total += x.total;
      c.covered += x.covered;
    }
    return any ? c : null;
  };
  return {
    statements: add((r) => r.statements)!,
    lines: add((r) => r.lines)!,
    functions: add((r) => r.functions)!,
    branches: add((r) => r.branches),
  } as CoverageTotals;
}

/** `Math.floor(covered / total * 1000) / 10`: never rounded up (99.96 → 99.9); `null` when there is nothing to count. */
export function pct(c: CoverageCounts | null | undefined): number | null {
  if (!c || c.total === 0) return null;
  return Math.floor((c.covered * 1000) / c.total + 1e-9) / 10;
}
/** "60", "69.2", "–" (a trailing .0 is dropped: the number formats that way already). */
export function pctText(c: CoverageCounts | null | undefined): string {
  const p = pct(c);
  return p === null ? "–" : String(p);
}

/** Counts of the statements, arms and functions that start inside the lines: an element's own numbers. */
export function rollup(d: CoverageFileData, fromLine: number, toLine: number): CoverageTotals {
  const inside = (r: CovRange) => r[0] >= fromLine && r[0] <= toLine;
  const lines = [...statementLines(d).entries()].filter(([l]) => l >= fromLine && l <= toLine).map(([, n]) => n);
  return {
    statements: d.lines ? counts(lines) : counts(d.s.filter((s) => inside(s.at)).map((s) => s.n)),
    lines: counts(lines),
    functions: counts(d.f.filter((f) => inside(f.decl)).map((f) => f.n)),
    branches: d.b ? counts(d.b.filter((b) => inside(b.at)).flatMap((b) => b.arms.map((a) => a.n))) : null,
  };
}

/**
 * The function an element is: the one whose `decl` starts earliest inside the element's range (from
 * its name to its last line). By range, not exact position: an arrow's `decl` differs by provider.
 */
export function functionOf(d: CoverageFileData, line: number, col: number, endLine: number): CoverageFn | undefined {
  let fn: CoverageFn | undefined;
  for (const f of d.f) {
    const [l, c] = f.decl;
    const inside = (l > line || (l === line && c >= col)) && l <= endLine;
    if (inside && (!fn || later(fn.decl, f.decl))) fn = f;
  }
  return fn;
}

/** Branch types whose position is their keyword: matched exactly or not at all (code review N7). */
const EXACT_ONLY = new Set<CoverageBranchType>(["if", "switch", "cond-expr"]);

/**
 * The branch of one of `types` whose range starts at `at`; failing that (`&&` / `||` chains only,
 * whose start varies by provider), the one that holds it and starts latest. An `if`, `switch` or
 * `?:` never falls back: an enclosing one of the same type is another condition.
 */
export function branchAt(d: CoverageFileData, line: number, col: number, types: CoverageBranchType[]): CoverageBranch | undefined {
  const of = (d.b ?? []).filter((b) => types.includes(b.type));
  const exact = of.find((b) => b.at[0] === line && b.at[1] === col);
  if (exact) return exact;
  if (types.every((t) => EXACT_ONLY.has(t))) return undefined;
  let best: CoverageBranch | undefined;
  for (const b of of) if (holds(b.at, line, col) && (!best || later(b.at, best.at))) best = b;
  return best;
}

/** The arm of a branch that holds a position (latest start: v8's arms can overlap by a column). */
function armHolding(b: CoverageBranch, line: number, col: number): number {
  let best = -1;
  b.arms.forEach((a, i) => {
    if (a.at && holds(a.at, line, col) && (best < 0 || later(a.at, b.arms[best]!.at!) || sameStart(a.at, b.arms[best]!.at!))) best = i;
  });
  return best;
}

// ---- conditions (Render tree pills) ------------------------------------------------------------

export interface ConditionCoverage {
  /** How often this side happened (the render was reached through it). */
  shown: number;
  /** How often the other side happened; `derived`: istanbul doesn't count it, it is worked out (`&&` / `||`). */
  other?: number;
  derived?: true;
  /** How often the deciding construct was evaluated (the pill's "of N"); 0 = never reached. */
  reached: number;
  state: Exclude<CoverageState, "none">;
  /** The pill's words: "never true in the tests", "never returned early", "ran 0×"… */
  hint: string;
  /** The chip: "0 of 1", "ran 1×". */
  chip: string;
}

/**
 * A render condition (with `at`) against coverage: was this side taken, how often, and did the other
 * side ever happen (spec F13's table). `site` = the rendered JSX's own position (1-based col, as Loc).
 * `undefined`: nothing to say (no `at`, a `prop` / `suspense` / `error-boundary`, no matching branch).
 */
export function conditionCoverage(d: CoverageFileData, cond: Condition, site: Loc): ConditionCoverage | undefined {
  if (!cond.at || d.lines) return undefined;
  const at = { line: cond.at.line, col: cond.at.col - 1 };
  const sl = site.line;
  const sc = site.col - 1;
  const state = (shown: number, reached: number, other: number | undefined, derived: boolean) =>
    reached === 0 || shown === 0 ? "missed" : other === 0 && !derived ? "partial" : "covered";
  const make = (shown: number, reached: number, other: number | undefined, derived: boolean, hint: string, chip = `${shown} of ${reached}`): ConditionCoverage => ({
    shown,
    reached,
    ...(other !== undefined ? { other } : {}),
    ...(derived ? { derived: true as const } : {}),
    state: state(shown, reached, other, derived),
    hint,
    chip,
  });
  switch (cond.kind) {
    case "and":
    case "or": {
      const b = branchAt(d, at.line, at.col, ["binary-expr"]);
      if (!b || b.arms.length < 2) return undefined;
      let i = armHolding(b, sl, sc);
      if (i < 0) i = b.arms.length - 1;
      const reached = b.arms[0]!.n;
      const shown = b.arms[i]!.n;
      const other = Math.max(0, reached - shown);
      const hint = reached === 0 ? "never reached" : shown === 0 ? "never shown in the tests" : other === 0 ? "never hidden in the tests" : `hidden ${other}×`;
      return make(shown, reached, other, true, hint);
    }
    case "ternary-true":
    case "ternary-false": {
      const b = branchAt(d, at.line, at.col, ["cond-expr"]);
      if (!b || b.arms.length < 2) return undefined;
      const i = cond.kind === "ternary-true" ? 0 : 1;
      const shown = b.arms[i]!.n;
      const other = b.arms[1 - i]!.n;
      const hint = shown === 0 ? (i === 0 ? "never true in the tests" : "never false in the tests") : other === 0 ? "the other side never ran" : "both sides ran";
      return make(shown, shown + other, other, false, hint);
    }
    case "if":
    case "early-return": {
      const b = branchAt(d, at.line, at.col, ["if"]);
      if (!b || b.arms.length < 2) return undefined;
      const side = cond.side ?? 0;
      const shown = b.arms[side]!.n;
      const other = b.arms[1 - side]!.n;
      const hint =
        cond.kind === "early-return"
          ? shown === 0 ? "always returned early" : other === 0 ? "never returned early" : "returned early sometimes"
          : shown === 0 ? (side === 0 ? "never true in the tests" : "never false in the tests") : other === 0 ? "the other side never ran" : "both sides ran";
      return make(shown, shown + other, other, false, hint);
    }
    case "switch-case": {
      const b = branchAt(d, at.line, at.col, ["switch"]);
      if (!b) return undefined;
      const i = armHolding(b, sl, sc);
      if (i < 0) return undefined;
      const shown = b.arms[i]!.n;
      const reached = b.arms.reduce((t, a) => t + a.n, 0);
      return make(shown, reached, reached - shown, false, shown === 0 ? "this case never matched" : reached - shown === 0 ? "the other cases never matched" : "matched");
    }
    case "map":
    case "render-prop": {
      const reached = hitsAt(d, at.line, at.col) ?? 0;
      const fn = functionAt(d, sl, sc);
      const shown = fn && holds(fn.body, at.line, at.col) === false ? fn.n : reached;
      if (reached === 0) return { shown: 0, reached: 0, state: "missed", hint: "never reached", chip: "never reached" };
      const hint = shown === 0 ? (cond.kind === "map" ? "the list was never rendered with an item" : "never called") : `ran ${shown}×`;
      return { shown, reached, state: shown === 0 ? "missed" : "covered", hint, chip: `ran ${shown}×` };
    }
    default:
      return undefined;
  }
}

/** Worst first: what a pill of several conditions (joined with ∧) shows. */
export const STATE_RANK: Record<CoverageState, number> = { missed: 0, partial: 1, covered: 2, none: 3 };
export function worstState<T extends { state: CoverageState }>(xs: T[]): T | undefined {
  let w: T | undefined;
  for (const x of xs) if (!w || STATE_RANK[x.state] < STATE_RANK[w.state]) w = x;
  return w;
}

// ---- what's missing -----------------------------------------------------------------------------

export interface MissingBranch {
  /** The branch's own line (what the list shows). */
  line: number;
  /** Where to go: the arm's start, or the branch's keyword when the arm has no position. */
  go: { line: number; col: number };
  /** Range to underline (0-based cols; endCol null = to the end of the line). */
  range: CovRange;
  type: CoverageBranchType;
  arm: number;
  taken: number;
  total: number;
  /** The list's words: `if · never true`, `?: · never the value when true`, `switch · case "half":`. */
  label: string;
  /** The hover's sentence, ending with "(1 of 2 branches taken)". */
  sentence: string;
}
/** istanbul's / v8's name for a function with none: `(anonymous_2)`. */
export const ANONYMOUS = /^\(anonymous(_\d+)?\)$/;
export interface MissingFn {
  name: string;
  /** The line the list names: the declaration's, an anonymous function's body's. */
  line: number;
  /** Where to go (the list): the same place. */
  go: { line: number; col: number };
  /** The declaration (Code's underline). */
  range: CovRange;
}
export interface Missing {
  /** istanbul's lines (statement starts) that never ran. */
  lines: number[];
  /** `null` when the runner reports no branches. */
  branches: MissingBranch[] | null;
  functions: MissingFn[];
}

function clip(s: string, max = 40): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}
/** The text of a range (first line only when it spans several), cut at 40 characters. */
function textOf(lines: string[] | undefined, r: CovRange | null): string {
  if (!lines || !r) return "";
  const l = lines[r[0] - 1] ?? "";
  const end = r[2] === r[0] && r[3] !== null ? r[3] : l.length;
  let t = l.slice(r[1], end);
  if (r[2] !== r[0]) t = `${t.trimEnd()} …`;
  return clip(t.replace(/[;,]\s*$/, ""));
}
/** `&&`, `||` or `??` between a binary branch's first two arms. */
function operatorOf(lines: string[] | undefined, b: CoverageBranch): string {
  const a = b.arms[0]?.at;
  const c = b.arms[1]?.at;
  if (lines && a && c && a[2] === c[0] && a[3] !== null) {
    const between = (lines[c[0] - 1] ?? "").slice(a[3], c[1]);
    const m = between.match(/&&|\|\||\?\?/);
    if (m) return m[0];
  }
  return "&&";
}
/** Short names of branch types (chips, pills). */
export const BRANCH_LABEL: Record<CoverageBranchType, string> = { if: "if", "cond-expr": "?:", "binary-expr": "&&", switch: "switch", "default-arg": "default", other: "branch" };

/** The words for an untaken arm: the list's label and the hover's sentence (spec F9's table). */
export function armWords(d: CoverageFileData, b: CoverageBranch, arm: number, lines?: string[]): { label: string; sentence: string } {
  const taken = b.arms.filter((a) => a.n > 0).length;
  const of = ` (${taken} of ${b.arms.length} branches taken)`;
  const armText = textOf(lines, b.arms[arm]?.at ?? null);
  const code = (s: string) => (s ? ` (\`${s}\`)` : "");
  switch (b.type) {
    case "if":
      return arm === 0
        ? { label: "if · never true", sentence: `The \`if\` was never true here: its body never ran${of}` }
        : { label: "if · never false", sentence: `The \`if\` was always true: the else path (or skipping it) never happened${of}` };
    case "cond-expr":
      return arm === 0
        ? { label: "?: · never the value when true", sentence: `Never the value when true${code(armText)}${of}` }
        : { label: "?: · never the value when false", sentence: `Never the value when false${code(armText)}${of}` };
    case "binary-expr": {
      const op = operatorOf(lines, b);
      return arm === 0
        ? { label: `${op} · never evaluated`, sentence: `\`${armText || "the left side"}\` was never evaluated${of}` }
        : { label: `${op} · right side never evaluated`, sentence: `Right side${armText ? ` \`${armText}\`` : ""} was never evaluated${of}` };
    }
    case "switch": {
      const at = b.arms[arm]?.at;
      const caseLine = at && lines ? clip(lines[at[0] - 1] ?? "") : "";
      const isDefault = /^default\b/.test(caseLine);
      const name = caseLine || `case ${arm + 1}`;
      return { label: `switch · ${name}`, sentence: isDefault ? `\`${name}\` never ran${of}` : `\`${name}\` never matched${of}` };
    }
    case "default-arg":
      return { label: "default · never used", sentence: `The default value was never used${of}` };
    default:
      return { label: `branch · path ${arm + 1} never taken`, sentence: `Path ${arm + 1} of this branch was never taken${of}` };
  }
}

/** The What's missing list: never-run lines (istanbul's), untaken arms in line order, never-called functions. */
export function missingOf(d: CoverageFileData, text?: string): Missing {
  const lines = text?.split("\n");
  const never = [...statementLines(d).entries()].filter(([, n]) => n === 0).map(([l]) => l).sort((a, b) => a - b);
  let branches: MissingBranch[] | null = null;
  if (d.b) {
    branches = [];
    for (const b of d.b) {
      if (ignoredArm(d, b)) continue;
      b.arms.forEach((a, i) => {
        if (a.n !== 0) return;
        const keyword: CovRange = [b.at[0], b.at[1], b.at[0], b.at[1] + (b.type === "if" ? 2 : 1)];
        const range = b.type === "if" || !a.at ? keyword : a.at;
        const go = b.type === "if" || !a.at ? { line: b.at[0], col: b.at[1] } : { line: a.at[0], col: a.at[1] };
        const words = armWords(d, b, i, lines);
        branches!.push({ line: b.at[0], go, range, type: b.type, arm: i, taken: b.arms.filter((x) => x.n > 0).length, total: b.arms.length, ...words });
      });
    }
    branches.sort((x, y) => x.line - y.line || x.go.line - y.go.line || x.arm - y.arm);
  }
  // an anonymous function (a `.map` callback) is where its body is: its `decl` is where the call is written (F15 AC 5)
  const functions = d.f
    .filter((f) => f.n === 0)
    .map((f) => {
      const at = ANONYMOUS.test(f.name) ? f.body : f.decl;
      return { name: f.name, line: at[0], go: { line: at[0], col: at[1] }, range: f.decl };
    })
    .sort((a, b) => a.line - b.line);
  return { lines: never, branches, functions };
}

/** Only what starts inside the lines (an element's own list). */
export function missingIn(m: Missing, fromLine: number, toLine: number): Missing {
  const inside = (l: number) => l >= fromLine && l <= toLine;
  return {
    lines: m.lines.filter(inside),
    branches: m.branches ? m.branches.filter((b) => inside(b.line)) : null,
    functions: m.functions.filter((f) => inside(f.line)),
  };
}

/** `3, 10, 14, 18`; consecutive lines join as `20–24`. */
export function lineRanges(lines: number[]): string {
  const out: string[] = [];
  const xs = [...lines].sort((a, b) => a - b);
  for (let i = 0; i < xs.length; i++) {
    let j = i;
    while (j + 1 < xs.length && xs[j + 1] === xs[j]! + 1) j++;
    out.push(j > i ? `${xs[i]}–${xs[j]}` : String(xs[i]));
    i = j;
  }
  return out.join(", ");
}

/** `4 lines · 4 branches · 1 function` (empty when nothing is missing). */
export function missingWords(m: { lines: number; branches: number; functions: number }): string {
  const w = (n: number, one: string) => (n ? `${n} ${one}${n === 1 ? "" : one.endsWith("h") ? "es" : "s"}` : "");
  return [w(m.lines, "line"), w(m.branches, "branch"), w(m.functions, "function")].filter(Boolean).join(" · ");
}
export function missingCounts(m: Missing): { lines: number; branches: number; functions: number } {
  return { lines: m.lines.length, branches: m.branches?.length ?? 0, functions: m.functions.length };
}

// ---- edits since the run ------------------------------------------------------------------------

/** A text's lines with Windows line ends read as "\n" (the editor's text has none; a kept run text may). */
export const toLf = (text: string) => (text.includes("\r") ? text.replace(/\r\n?/g, "\n") : text);

/** Below this many cells (middle lines × middle lines) the middle is matched by a plain LCS. */
const LCS_CELLS = 250_000;

/**
 * Old line → new line for the lines a line diff kept (both texts split into lines, `\r\n` read as
 * `\n`). The common head and tail are matched first; a small middle by LCS; a big one is cut at the
 * lines that occur once on each side, in order (patience), and each piece matched the same way. No
 * size cap: a big file with edits far apart keeps every unchanged line. Lines not in the map changed
 * or are new.
 */
export function lineMapOf(oldText: string, newText: string): Map<number, number> {
  const a = toLf(oldText).split("\n");
  const b = toLf(newText).split("\n");
  const map = new Map<number, number>();
  // pieces to match, as [aFrom, aTo, bFrom, bTo) (0-based); a stack, not recursion
  const todo: [number, number, number, number][] = [[0, a.length, 0, b.length]];
  while (todo.length) {
    let [as, ae, bs, be] = todo.pop()!;
    while (as < ae && bs < be && a[as] === b[bs]) map.set(++as, ++bs);
    while (ae > as && be > bs && a[ae - 1] === b[be - 1]) map.set(ae--, be--);
    const n = ae - as;
    const m = be - bs;
    if (!n || !m) continue;
    if (n * m <= LCS_CELLS) {
      lcsInto(a, b, as, bs, n, m, map);
      continue;
    }
    const anchors = uniqueAnchors(a, b, as, ae, bs, be);
    if (!anchors.length) continue;
    let pa = as;
    let pb = bs;
    for (const [i, j] of anchors) {
      map.set(i + 1, j + 1);
      if (i > pa && j > pb) todo.push([pa, i, pb, j]);
      pa = i + 1;
      pb = j + 1;
    }
    if (ae > pa && be > pb) todo.push([pa, ae, pb, be]);
  }
  return map;
}

function lcsInto(a: string[], b: string[], as: number, bs: number, n: number, m: number, map: Map<number, number>) {
  const w = m + 1;
  const dp = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) dp[i * w + j] = a[as + i] === b[bs + j] ? dp[(i + 1) * w + j + 1]! + 1 : Math.max(dp[(i + 1) * w + j]!, dp[i * w + j + 1]!);
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[as + i] === b[bs + j]) {
      map.set(as + i + 1, bs + j + 1);
      i++;
      j++;
    } else if (dp[(i + 1) * w + j]! >= dp[i * w + j + 1]!) i++;
    else j++;
  }
}

/** The lines that occur exactly once in each piece, as (old, new) index pairs: the longest run that keeps their order. */
function uniqueAnchors(a: string[], b: string[], as: number, ae: number, bs: number, be: number): [number, number][] {
  const inA = new Map<string, number>();
  for (let i = as; i < ae; i++) inA.set(a[i]!, inA.has(a[i]!) ? -1 : i);
  const inB = new Map<string, number>();
  for (let j = bs; j < be; j++) inB.set(b[j]!, inB.has(b[j]!) ? -1 : j);
  const pairs: [number, number][] = [];
  for (let j = bs; j < be; j++) {
    const i = inA.get(b[j]!);
    if (i !== undefined && i >= 0 && inB.get(b[j]!) === j) pairs.push([i, j]);
  }
  // longest increasing subsequence on the old index (patience sorting)
  const tails: number[] = [];
  const prev = new Int32Array(pairs.length).fill(-1);
  for (let k = 0; k < pairs.length; k++) {
    const v = pairs[k]![0];
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairs[tails[mid]!]![0] < v) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[k] = tails[lo - 1]!;
    tails[lo] = k;
  }
  const out: [number, number][] = [];
  for (let k = tails.length ? tails[tails.length - 1]! : -1; k >= 0; k = prev[k]!) out.push(pairs[k]!);
  return out.reverse();
}

/**
 * Coverage moved onto an edited file (F11): each range through the old → new line map. A statement or
 * branch whose lines are not all kept, in order, is dropped; a function keeps its count while its
 * declaration and its last line are kept. `stale` = the new lines nothing maps onto (changed or new).
 */
export function remapCoverage(d: CoverageFileData, map: Map<number, number>, newLineCount: number): { data: CoverageFileData; stale: number[] } {
  const move = (r: CovRange, whole = true): CovRange | null => {
    const l = map.get(r[0]);
    const el = map.get(r[2]);
    if (l === undefined || el === undefined) return null;
    if (whole) for (let x = r[0]; x <= r[2]; x++) if (map.get(x) !== l + (x - r[0])) return null;
    return [l, r[1], el, r[3]];
  };
  const s = d.s.flatMap((x) => {
    const at = move(x.at);
    return at ? [{ at, n: x.n }] : [];
  });
  const f = d.f.flatMap((x) => {
    const decl = move(x.decl);
    const body = move(x.body, false);
    return decl && body ? [{ ...x, decl, body }] : [];
  });
  const b = d.b
    ? d.b.flatMap((x) => {
        const at = move(x.at);
        if (!at) return [];
        const arms: CoverageArm[] = [];
        for (const a of x.arms) {
          if (!a.at) {
            arms.push(a);
            continue;
          }
          const m = move(a.at);
          if (!m) return [];
          arms.push({ at: m, n: a.n });
        }
        return [{ ...x, at, arms }];
      })
    : null;
  let lines: Record<number, number> | undefined;
  if (d.lines) {
    lines = {};
    for (const [k, n] of Object.entries(d.lines)) {
      const to = map.get(Number(k));
      if (to !== undefined) lines[to] = n;
    }
  }
  const kept = new Set(map.values());
  const stale: number[] = [];
  for (let l = 1; l <= newLineCount; l++) if (!kept.has(l)) stale.push(l);
  return { data: { ...d, s, f, b, ...(lines ? { lines } : {}) }, stale };
}

/**
 * The run's data placed on `text` (B1: the server does it once for a file saved since the run, the
 * Code lens again for unsaved edits): through the line diff from the run's text. Without the run's
 * text nothing can be placed, and every line with text is `stale` ("not measured yet").
 */
export function placeCoverage(d: CoverageFileData, runText: string | undefined, text: string): { data: CoverageFileData; stale: number[] } {
  const now = toLf(text);
  if (runText === undefined) {
    const empty: CoverageFileData = { ...d, s: [], f: [], b: d.b ? [] : null, ...(d.lines ? { lines: {} } : {}) };
    return { data: empty, stale: Object.keys(firstColsOf(now)).map(Number) };
  }
  const was = toLf(runText);
  if (was === now) return { data: d, stale: [] };
  return remapCoverage(d, lineMapOf(was, now), now.split("\n").length);
}

/** F18 (stage 4): per line of the newer run, how it compares with the older one. */
export type LineDelta = "gained" | "lost" | "same" | "new-missed" | "new-covered";
export function deltaOf(
  older: Record<number, Exclude<CoverageState, "none">>,
  newer: Record<number, Exclude<CoverageState, "none">>,
  map: Map<number, number>,
): Record<number, LineDelta> {
  const back = new Map<number, number>();
  for (const [o, n] of map) back.set(n, o);
  const rank = (s: string | undefined) => (s === "covered" ? 2 : s === "partial" ? 1 : 0);
  const out: Record<number, LineDelta> = {};
  for (const [k, st] of Object.entries(newer)) {
    const l = Number(k);
    const o = back.get(l);
    const was = o === undefined ? undefined : older[o];
    if (was === undefined) out[l] = st === "missed" ? "new-missed" : "new-covered";
    else out[l] = rank(st) > rank(was) ? "gained" : rank(st) < rank(was) ? "lost" : "same";
  }
  return out;
}

// ---- changed lines (F17) ------------------------------------------------------------------------

/** What the tests did with a change's lines: the Coverage bar's patch line (F17). */
export interface Patch {
  /** Changed lines with text. */
  changed: number;
  ran: number;
  partly: number;
  never: number;
  /** No range holds the line (an import, a type), or its file isn't in the run. */
  none: number;
  /** Changed since the run: not measured yet. */
  stale: number;
  /** The runner's line rule (istanbul's: a line holding a statement start ran when one of them did), for comparison with "patch coverage". */
  rule: CoverageCounts;
  /** Changed lines that never ran or ran partly (the ⚠ marks), in order. */
  risk: number[];
}
export const EMPTY_PATCH: Patch = { changed: 0, ran: 0, partly: 0, never: 0, none: 0, stale: 0, rule: { total: 0, covered: 0 }, risk: [] };

/**
 * The patch numbers of one file (F17): of its changed lines (`added`; lines without text are left
 * out when `firstCols` is given), how many ran, partly, never, not measured, stale. `d` undefined:
 * the file isn't in the run (every changed line not measured).
 */
export function patchOf(states: Readonly<Record<number, LineState | undefined>>, added: Iterable<number>, d?: CoverageFileData, opts: { firstCols?: Record<number, number>; stale?: Iterable<number> } = {}): Patch {
  const stale = new Set(opts.stale ?? []);
  const starts = d ? statementLines(d) : undefined;
  const p: Patch = { changed: 0, ran: 0, partly: 0, never: 0, none: 0, stale: 0, rule: { total: 0, covered: 0 }, risk: [] };
  for (const l of [...new Set(added)].sort((a, b) => a - b)) {
    if (opts.firstCols && opts.firstCols[l] === undefined) continue;
    p.changed++;
    const st = stale.has(l) ? "stale" : d ? states[l] : undefined;
    if (st === "stale") p.stale++;
    else if (st === "covered") p.ran++;
    else if (st === "partial") {
      p.partly++;
      p.risk.push(l);
    } else if (st === "missed") {
      p.never++;
      p.risk.push(l);
    }
    else p.none++;
    if (st !== "stale" && starts?.has(l)) {
      p.rule.total++;
      if (starts.get(l)! > 0) p.rule.covered++;
    }
  }
  return p;
}

/** Several files' patches added up (the bar, the window's header). */
export function addPatches(ps: readonly Patch[]): Patch {
  const out: Patch = { changed: 0, ran: 0, partly: 0, never: 0, none: 0, stale: 0, rule: { total: 0, covered: 0 }, risk: [] };
  for (const p of ps) {
    out.changed += p.changed;
    out.ran += p.ran;
    out.partly += p.partly;
    out.never += p.never;
    out.none += p.none;
    out.stale += p.stale;
    out.rule.total += p.rule.total;
    out.rule.covered += p.rule.covered;
  }
  return out;
}

/** "8 changed lines · 3 never ran · 3 partly · 1 ran" (counts at 0 are left out, but for the lines). */
export function patchLine(p: Patch): string {
  const parts = [`${p.changed} changed ${p.changed === 1 ? "line" : "lines"}`];
  if (p.never) parts.push(`${p.never} never ran`);
  if (p.partly) parts.push(`${p.partly} partly`);
  if (p.ran) parts.push(`${p.ran} ran`);
  if (p.stale) parts.push(`${p.stale} not measured yet`);
  return parts.join(" · ");
}

/** "By the runner's line rule: 3 of 4 changed lines that hold a statement ran (75%)". */
export function patchRuleLine(p: Patch): string {
  if (!p.rule.total) return "By the runner's line rule: no changed line holds a statement";
  return `By the runner's line rule: ${p.rule.covered} of ${p.rule.total} changed ${p.rule.total === 1 ? "line" : "lines"} that hold a statement ran (${pctText(p.rule)}%)`;
}
