import type { CoverageSummary, CoverageSummaryRow, CoverageCounts, Missing } from "@pervidere/schema/coverage";
import { ANONYMOUS, lineRanges, pctText, pct } from "@pervidere/schema/coverage";
import { ago } from "./coverage.ts";

/*
 * The coverage views' pure helpers (What's missing items, the legend's notes, the run
 * label, the Coverage table's order, the Details numbers): unit-tested, and kept out of the
 * component files so fast refresh keeps working.
 */


export interface MissingItem {
  key: string;
  line: number;
  text: string;
  group: "lines" | "branches" | "functions";
  col?: number;
}

/** The list's items, in its order (pure: tests and the e2e read it). */
export function missingItems(m: Missing): MissingItem[] {
  const out: MissingItem[] = [];
  // consecutive lines join (20–24): one item per run, going to its first line
  const runs = lineRanges(m.lines).split(", ").filter(Boolean);
  for (const r of runs) out.push({ key: `l:${r}`, line: Number(r.split("–")[0]), text: r, group: "lines" });
  for (const b of m.branches ?? []) out.push({ key: `b:${b.line}:${b.go.line}:${b.arm}`, line: b.go.line, col: b.go.col, text: `line ${b.line} · ${b.label}`, group: "branches" });
  for (const f of m.functions) out.push({ key: `f:${f.line}:${f.name}`, line: f.go.line, col: f.go.col, text: ANONYMOUS.test(f.name) ? `the function at line ${f.line}` : `${f.name} · line ${f.line}`, group: "functions" });
  return out;
}

/**
 * The Coverage bar's legend (T2): what each line background under the code means, and the gutter strip
 * that goes with it. The swatch shows both, the word names it, `meaning` says it in full (tooltip, the ?
 * popover, Copy). In the order a reader meets them.
 */
export const LEGEND_KEYS: readonly { state: "covered" | "partial" | "missed" | "stale"; word: string; meaning: string }[] = [
  { state: "covered", word: "Covered", meaning: "Covered: the line ran in the tests (a light tint under the code, a thin strip in the gutter)." },
  { state: "partial", word: "Partly", meaning: "Partly covered: the line ran, but some of its branches never did (a striped background, a dashed strip)." },
  { state: "missed", word: "Not covered", meaning: "Not covered: the line never ran in the tests (a strong tint under the code, a wide strip)." },
  { state: "stale", word: "Not measured", meaning: "Not measured: changed since the run, so no background yet (a dotted strip). Run the tests again to measure it." },
];

/** What a line with no mark at all means (no background, no strip), the last line of the legend. */
export const LEGEND_UNMARKED = "No background and no strip: the runner doesn't count that line (types, comments, imports, blank lines).";

/** The legend's honest notes (F12), verbatim, and what "partly" means. */
export const LEGEND_NOTES = [
  "The tint follows the code that ran, the numbers count lines the runner counts.",
  "Optional chaining and ||= are not counted as branches by vitest or jest.",
  "With v8 coverage a default parameter cannot be told used from unused.",
  "Partly means some branches on the line never ran.",
];

/** "all tests in shop · 2 min ago" / "3 packages". */
export function runLabel(list: CoverageSummary[], now: number): string {
  if (!list.length) return "No run yet";
  if (list.length > 1) return `${list.length} packages`;
  return `${list[0]!.snapshot.scope.label} · ${ago(list[0]!.snapshot.at, now)}`;
}

export type SortKey = "file" | "statements" | "branches" | "functions" | "lines" | "missing";
export type Sort = { key: SortKey; desc: boolean };
export const SORT_KEY = "pervidere.coverageSort";
export const DEFAULT_SORT: Sort = { key: "branches", desc: false };

const metric = (row: CoverageSummaryRow, key: SortKey): number | string => {
  if (key === "file") return row.file;
  if (key === "missing") return (row.missing?.lines ?? 0) + (row.missing?.branches ?? 0) + (row.missing?.functions ?? 0);
  const c = row[key] as CoverageCounts | null;
  return pct(c) ?? 101;
};
const nothingMissing = (r: CoverageSummaryRow) => !r.missing || r.missing.lines + r.missing.branches + r.missing.functions === 0;

/** The rows in the table's order (pure: the unit test reads it). */
export function sortRows(rows: CoverageSummaryRow[], sort: Sort): CoverageSummaryRow[] {
  return [...rows].sort((a, b) => {
    // files with nothing missing sink under the default sort (F8)
    if (sort.key === DEFAULT_SORT.key && !sort.desc && nothingMissing(a) !== nothingMissing(b)) return nothingMissing(a) ? 1 : -1;
    const x = metric(a, sort.key);
    const y = metric(b, sort.key);
    const d = typeof x === "string" ? x.localeCompare(y as string) : x - (y as number);
    return (sort.desc ? -d : d) || a.file.localeCompare(b.file);
  });
}

/** "3 / 5 · 60%" (the Details rows, F15). */
export const countsText = (c: CoverageCounts) => `${c.covered} / ${c.total} · ${pctText(c)}%`;

/** The switch's segments (F12, F17): Changed lines is disabled with its reason (no git, no change, not the working tree). */
export function lensModes(reason: string | undefined) {
  return [
    { value: "off", label: "Off" },
    { value: "all", label: "All code" },
    { value: "changed", label: "Changed lines", ...(reason ? { disabled: true, title: reason } : { title: "Only the lines your changes touch" }) },
  ];
}

/** The first `n` of a list and the rest (T3: "Not measured: a, b, c, d, e +N more", the rest in a tooltip). */
export function topAndRest<T>(list: readonly T[], n = 5): { top: T[]; rest: T[] } {
  return { top: list.slice(0, n), rest: list.slice(n) };
}
