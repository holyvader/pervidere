import type { Condition, GraphNode, JsxNode, Snapshot } from "@pervidere/schema";
import {
  addTotals,
  BRANCH_LABEL,
  type ConditionCoverage,
  conditionCoverage,
  type CoverageBranch,
  type CoverageCounts,
  type CoverageFileData,
  type CoverageState,
  type CoverageSummaryRow,
  type CoverageTotals,
  type FileCoverage,
  functionOf,
  holds,
  hitsAt,
  missingIn,
  missingOf,
  pctText,
  rollup,
  worstState,
} from "@pervidere/schema/coverage";
import type { CallSite } from "../graph/callTree.ts";
import type { StackNode } from "../graph/renderStack.ts";

/*
 * The coverage lens's facts about elements and tree rows (F13, F14, F15): pure over the snapshot and
 * the coverage data, so test/coverageLens.test.ts checks them against Appendix C. Components draw.
 */

export interface ElementCov {
  state: Exclude<CoverageState, "none">;
  totals: CoverageTotals;
  /** Its function's count (a declaration); undefined for a file. */
  entered?: number;
  /** The chip: "60%", "0×" (never entered). */
  chip: string;
  /** Numbers from before your edits. */
  stale?: boolean;
  /** Changed lines mode (F17): some of its changed lines never ran or ran partly (⚠). */
  risk?: boolean;
}

/** Kinds that never carry a mark: a type, a package, a route, an asset. */
const UNMARKED = new Set(["type", "external", "route"]);

/** Nothing missing → covered; nothing ran (or never entered) → missed; else partial. */
export function stateOfTotals(t: CoverageTotals, entered?: number): ElementCov["state"] {
  if (entered === 0) return "missed";
  if (t.statements.total > 0 && t.statements.covered === 0) return "missed";
  const full = (c: CoverageCounts | null) => !c || c.covered === c.total;
  return full(t.statements) && full(t.branches) && full(t.functions) ? "covered" : "partial";
}

/** A file from its summary row (no per-file fetch: F15). */
export function fileCov(row: CoverageSummaryRow): ElementCov {
  return { state: stateOfTotals(row), totals: row, chip: `${pctText(row.statements)}%`, ...(row.stale ? { stale: true } : {}) };
}

/**
 * The function an element is (S9): one whose declaration starts on the element's own line (its name,
 * its arrow). Never a class's (it has methods: its first method is not the class) and never a function
 * that only starts further down (a constant's first callback).
 */
function ownFunction(n: Pick<GraphNode, "loc" | "endLine" | "functions">, d: CoverageFileData, end: number) {
  if (!n.loc || d.lines || n.functions?.length) return undefined;
  const fn = functionOf(d, n.loc.line, n.loc.col - 1, end);
  return fn && fn.decl[0] === n.loc.line ? fn : undefined;
}

/**
 * A declaration: its lines' numbers and whether its function was entered. `staleLines`: lines changed
 * since the run (B1); an element wholly on them is not measured yet.
 */
export function declCov(n: Pick<GraphNode, "loc" | "endLine" | "functions">, d: CoverageFileData, stale?: boolean, staleLines?: readonly number[]): ElementCov | undefined {
  if (!n.loc) return undefined;
  const end = n.endLine ?? n.loc.line;
  if (staleLines?.length) {
    const set = new Set(staleLines);
    let all = true;
    for (let l = n.loc.line; l <= end && all; l++) if (!set.has(l)) all = false;
    if (all) return undefined;
  }
  const totals = rollup(d, n.loc.line, end);
  const fn = ownFunction(n, d, end);
  if (!fn && totals.statements.total === 0 && !totals.branches?.total) return undefined;
  const entered = fn?.n;
  return { state: stateOfTotals(totals, entered), totals, ...(entered !== undefined ? { entered } : {}), chip: entered === 0 ? "0×" : `${pctText(totals.statements)}%`, ...(stale ? { stale: true } : {}) };
}

/** A file node, or a declaration standing for its file (the merged scan). */
export const isFileLike = (n: GraphNode) => n.kind === "module" || !!n.file;

/**
 * An element's coverage in the shown run, or undefined: not measured (its file isn't in the run, a type,
 * a package, a route, an asset) or not fetched yet.
 */
export function elementCoverage(n: GraphNode | undefined, row: CoverageSummaryRow | undefined, fc: FileCoverage | null | undefined): ElementCov | undefined {
  if (!n || UNMARKED.has(n.kind) || n.asset || n.missing || !row) return undefined;
  if (isFileLike(n)) return fileCov(row);
  return fc ? declCov(n, fc.data, fc.stale, fc.staleLines) : undefined;
}

/** A folder's rows summed (the Explorer's folder %, a folder frame). */
export function folderCov(rows: CoverageSummaryRow[]): ElementCov | undefined {
  if (!rows.length) return undefined;
  const totals = addTotals(rows);
  return { state: stateOfTotals(totals), totals, chip: `${pctText(totals.statements)}%` };
}

/** "3 of 5 statements · 7 of 11 branches · entered 1×" (the node tooltip, Copy coverage). */
export function coverageLine(c: ElementCov): string {
  const t = c.totals;
  return [`${t.statements.covered} of ${t.statements.total} statements`, t.branches ? `${t.branches.covered} of ${t.branches.total} branches` : "", c.entered !== undefined ? `entered ${c.entered}×` : `${t.functions.covered} of ${t.functions.total} functions`].filter(Boolean).join(" · ");
}

/** A spot changed since the run (F11: "not measured yet"). */
export const STALE_WORDS = "Changed since the last coverage run: not measured yet";

export const STATE_WORD: Record<CoverageState, string> = { covered: "covered", partial: "partly covered", missed: "not covered", none: "not measured" };

// ── the Render tree (F13) ──────────────────────────────────────────────────────────────────────────

export interface RowCov {
  state: CoverageState;
  /** How often each site ran. */
  ran: number[];
  entered?: number;
  /** Its own numbers (the right end: "60%" / "0×"). */
  own?: ElementCov;
  /** Each shown condition's coverage (index of `row.conditions`); undefined: no chip. */
  conds: (ConditionCoverage | undefined)[];
  /** The tooltip's lines. */
  tip: string[];
  /** Changed lines mode (F17): ⚠ after the glyph. */
  risk?: boolean;
}

/** The condition of a site that a pill stands for: same kind and words, with its `at`. */
function siteCond(site: NonNullable<StackNode["sites"]>[number], c: Condition): Condition | undefined {
  return site.conds.find((x) => x.kind === c.kind && x.expr === c.expr && x.at) ?? (c.at ? c : undefined);
}

/**
 * A Render tree row against its parent's file data (`parent`: undefined = the parent's file isn't in
 * the run, or not fetched; the row is then "not measured", whatever its own file says).
 */
export function renderRowCoverage(row: Pick<StackNode, "sites" | "conditions">, name: string, parent: CoverageFileData | undefined, own: ElementCov | undefined, staleLines?: readonly number[]): RowCov {
  // "not measured" is about this render (its parent's file): the component's own numbers still stand (F13 AC 1)
  const ownTip = own ? [`Own code: ${own.totals.statements.covered} of ${own.totals.statements.total} statements`] : [];
  const none: RowCov = { state: "none", ran: [], ...(own?.entered !== undefined ? { entered: own.entered } : {}), ...(own ? { own } : {}), conds: (row.conditions ?? []).map(() => undefined), tip: [`${name}: not measured in this run`, ...ownTip] };
  const sites = row.sites;
  if (!parent || !sites?.length) return none;
  // a site on a line changed since the run: what ran there is unknown (B1), never another line's count
  if (staleLines?.length && sites.some((x) => staleLines.includes(x.line))) return { ...none, tip: [`${name}: ${STALE_WORDS.toLowerCase()}`, ...ownTip] };
  const ran = sites.map((s) => hitsAt(parent, s.line, s.col - 1) ?? 0);
  const entered = own?.entered;
  const some = ran.some((n) => n > 0);
  const all = ran.every((n) => n > 0);
  const state: CoverageState = !some ? "missed" : !all || entered === 0 ? "partial" : "covered";
  const site = sites[0]!;
  const conds = (row.conditions ?? []).map((c) => {
    const sc = siteCond(site, c);
    return sc ? conditionCoverage(parent, sc, { line: site.line, col: site.col }) : undefined;
  });
  const base = site.file.split("/").pop();
  const tip = [
    `${state === "missed" ? `${name} never rendered here` : state === "partial" && entered === 0 ? `${name} created but never entered` : `${name} rendered here`}`,
    `Rendered here ${ran.join(" + ")}× (${sites.map((s) => `${base}:${s.line}`).join(", ")})`,
    ...(entered !== undefined ? [`\`${name}\` entered ${entered}×`] : []),
    ...ownTip,
  ];
  return { state, ran, ...(entered !== undefined ? { entered } : {}), ...(own ? { own } : {}), conds, tip };
}

/** One chip per `when` row (D5): the worst of its conditions. */
export function pillChip(conds: (ConditionCoverage | undefined)[]): ConditionCoverage | undefined {
  return worstState(conds.filter((c): c is ConditionCoverage => !!c));
}

/** Copy "when user.admin: never true (0 of 1)". */
export const pillText = (expr: string, c: ConditionCoverage) => `when ${expr}: ${c.hint} (${c.chip})`;

// ── the Call tree (F14) ────────────────────────────────────────────────────────────────────────────

export interface CallPill {
  label: string;
  state: Exclude<CoverageState, "none">;
  line: number;
  col: number;
}
export interface CallCov {
  state: CoverageState;
  /** How often the call ran; undefined: not measured. */
  ran?: number;
  entered?: number;
  own?: ElementCov;
  pills: CallPill[];
  /** "This call ran 1×", or why it is not measured. */
  sentence: string;
  /** Changed lines mode (F17): ⚠ after the glyph. */
  risk?: boolean;
}

const armState = (n: number, others: number): CallPill["state"] => (n === 0 ? "missed" : others === 0 ? "partial" : "covered");

/** The positional arms that hold the call, innermost first (at most two), and an enclosing `if` with both counts. */
export function callPills(d: CoverageFileData, line: number, col: number): CallPill[] {
  const out: (CallPill & { start: [number, number] })[] = [];
  let enclosingIf: (CallPill & { start: [number, number] }) | undefined;
  for (const b of d.b ?? []) {
    if (b.type === "default-arg" || !holds(b.at, line, col)) continue;
    if (b.type === "if") {
      const p = { label: `if · line ${b.at[0]} · true ${b.arms[0]?.n ?? 0}×, false ${b.arms[1]?.n ?? 0}×`, state: armState(Math.min(...b.arms.map((a) => a.n)), 1), line: b.at[0], col: b.at[1], start: [b.at[0], b.at[1]] as [number, number] };
      if (!enclosingIf || p.start[0] > enclosingIf.start[0] || (p.start[0] === enclosingIf.start[0] && p.start[1] > enclosingIf.start[1])) enclosingIf = p;
      continue;
    }
    const i = b.arms.findIndex((a) => a.at && holds(a.at, line, col));
    if (i < 0) continue;
    const a = b.arms[i]!;
    const total = b.type === "binary-expr" ? (b.arms[0]?.n ?? 0) : b.arms.reduce((t, x) => t + x.n, 0);
    out.push({ label: `${pillLabel(b, i)} · ${a.n} of ${total}`, state: armState(a.n, total - a.n), line: a.at![0], col: a.at![1], start: [b.at[0], b.at[1]] });
  }
  out.sort((x, y) => y.start[0] - x.start[0] || y.start[1] - x.start[1]);
  const pills = out.slice(0, 2);
  if (enclosingIf && pills.length < 2) pills.push(enclosingIf);
  return pills.map(({ start: _s, ...p }) => p);
}
function pillLabel(b: CoverageBranch, arm: number): string {
  if (b.type === "cond-expr") return `?: when ${arm === 0 ? "true" : "false"}`;
  if (b.type === "binary-expr") return arm === 0 ? `${BRANCH_LABEL[b.type]} left side` : `${BRANCH_LABEL[b.type]} right side`;
  if (b.type === "switch") return `switch case ${arm + 1}`;
  return BRANCH_LABEL[b.type];
}

/**
 * A call row against its caller's file data. A site without a column (an older snapshot) is answered
 * by the line's state: a partial line can't say which call ran.
 */
export function callRowCoverage(site: CallSite | undefined, caller: CoverageFileData | undefined, _lineState: CoverageState | undefined, own: ElementCov | undefined, staleLines?: readonly number[]): CallCov {
  if (!caller || !site) return { state: "none", pills: [], sentence: "Not measured in this run" };
  if (staleLines?.includes(site.line)) return { state: "none", pills: [], sentence: STALE_WORDS, ...(own ? { own } : {}) };
  const entered = own?.entered;
  // A32 (c): no column (a value use, an older snapshot): no "call ran" mark, the row follows "callee entered"
  if (!site.col) {
    if (entered === undefined) return { state: "none", pills: [], sentence: "Not measured: the call's column is unknown", ...(own ? { own } : {}) };
    return { state: entered === 0 ? "missed" : "covered", entered, ...(own ? { own } : {}), pills: [], sentence: entered === 0 ? "Never entered (the call's column is unknown)" : `Entered ${entered}× (the call's column is unknown)` };
  }
  const ran = hitsAt(caller, site.line, site.col - 1);
  if (ran === undefined) return { state: "none", pills: [], sentence: "Not measured in this run", ...(own ? { own } : {}) };
  const state: CoverageState = ran === 0 ? "missed" : entered === 0 ? "partial" : "covered";
  const pills = callPills(caller, site.line, site.col - 1);
  return { state, ran, ...(entered !== undefined ? { entered } : {}), ...(own ? { own } : {}), pills, sentence: ran === 0 ? "This call never ran" : `This call ran ${ran}×` };
}

/** "audit: call never ran (checkout.ts:3) · never entered". */
export function callLine(name: string, site: CallSite | undefined, c: CallCov, file?: string): string {
  const where = site && file ? ` (${file.split("/").pop()}:${site.line})` : "";
  const ran = c.ran === undefined ? "not measured" : c.ran === 0 ? "call never ran" : `call ran ${c.ran}×`;
  const entered = c.entered === undefined ? "" : c.entered === 0 ? " · never entered" : ` · entered ${c.entered}×`;
  return `${name}: ${ran}${where}${entered}`;
}

// ── What's missing in an element (Details, the element menu) ──────────────────────────────────────

export function elementMissing(n: Pick<GraphNode, "loc" | "endLine">, fc: FileCoverage, text?: string) {
  const m = missingOf(fc.data, text ?? fc.text);
  return n.loc ? missingIn(m, n.loc.line, n.endLine ?? n.loc.line) : m;
}

/** The ids of rows to step through with F7 (missed or partial), in order. */
export const uncoveredOf = <T>(rows: readonly T[], state: (r: T) => CoverageState | undefined) => rows.filter((r) => {
  const s = state(r);
  return s === "missed" || s === "partial";
});

/** The snapshot node of a file path (its module). */
export const moduleOf = (s: Snapshot, file: string) => s.nodes[file];

/** The dim text at a Render tree row's right end (F13): the component's own %, or `0×`. */
export const rowRightText = (rc: RowCov): string => rc.own?.chip ?? (rc.state === "none" ? "not measured" : "");

/** An entry row's count of the component rows under it (F13): `5 ran · 3 never`; nothing measured: none. */
export function entryCountText(states: readonly CoverageState[]): string | undefined {
  const ran = states.filter((s) => s === "covered" || s === "partial").length;
  const never = states.filter((s) => s === "missed").length;
  const parts = [ran ? `${ran} ran` : "", never ? `${never} never` : ""].filter(Boolean);
  return parts.length ? parts.join(" · ") : undefined;
}

/** A JSX element of Details' render tree as its own site (A31): did it run, and its conditions' chips. */
export interface JsxCov {
  state: CoverageState;
  ran?: number;
  conds: ConditionCoverage[];
}
export function jsxNodeCoverage(n: JsxNode, d: CoverageFileData | undefined, staleLines?: readonly number[]): JsxCov {
  if (!d || d.lines || staleLines?.includes(n.loc.line)) return { state: "none", conds: [] };
  const ran = hitsAt(d, n.loc.line, n.loc.col - 1);
  if (ran === undefined) return { state: "none", conds: [] };
  const conds = n.conditions.flatMap((c) => (c.kind === "prop" ? [] : (conditionCoverage(d, c, { line: n.loc.line, col: n.loc.col }) ?? [])));
  return { state: ran > 0 ? "covered" : "missed", ran, conds };
}
