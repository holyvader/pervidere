import { type CoverageFileData, type FileCoverage, firstColsOf, hitsAt, lineMapOf, type LineState, lineStates, type MissingBranch, missingOf, placeCoverage, remapCoverage, toLf } from "@pervidere/schema/coverage";

/* A file's coverage placed on its text: what the gutter, the lens and the changed-lines count all read. */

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
