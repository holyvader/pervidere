/** A hit's line before its match: from the line's first letter, or, far into a long line, from a little before the match (it was cut off past the panel's edge). */
export function beforeMatch(text: string, col: number, max = 48): string {
  const { from, cut } = leadStart(text, col, max);
  return `${cut ? "…" : ""}${text.slice(from, col)}`;
}

/** Where the shown part before a match starts, and whether anything was cut off before it. */
export function leadStart(text: string, col: number, max = 48): { from: number; cut: boolean } {
  const lead = text.slice(0, col).trimStart();
  if (lead.length <= max) return { from: col - lead.length, cut: false };
  // (from a word's start when there's one near)
  const word = /^\S*\s+/.exec(lead.slice(-max))?.[0].length ?? 0;
  return { from: col - max + (word < max - 8 ? word : 0), cut: true };
}

/** A coloured run of a line: offsets in it and its class (`pv-hl-*`). */
export interface HitRun {
  from: number;
  to: number;
  cls: string;
}

/** The part `from`–`to` of a line as pieces, each with its run's class (none: plain). */
export function runPieces(text: string, runs: readonly HitRun[], from: number, to: number): { text: string; cls?: string }[] {
  const out: { text: string; cls?: string }[] = [];
  let at = from;
  for (const r of runs) {
    if (r.to <= at) continue;
    if (r.from >= to) break;
    if (r.from > at) out.push({ text: text.slice(at, r.from) });
    const start = Math.max(r.from, at);
    at = Math.min(r.to, to);
    out.push({ text: text.slice(start, at), cls: r.cls });
  }
  if (at < to) out.push({ text: text.slice(at, to) });
  return out;
}
