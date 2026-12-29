/*
 * Where a line of a Markdown file is on its page, and back: the source and the page scroll together
 * (contract IDE-79). The page's blocks know the line they start on (`data-line`); between two of them the place
 * is as far along as the line is.
 */

/** A block of the page: the source line it starts on (from 1), its top on the page in px. */
export interface Anchor {
  line: number;
  top: number;
}

const along = (at: number, a: number, b: number) => (b > a ? Math.min(1, Math.max(0, (at - a) / (b - a))) : 0);

/** Sorted, each line and each place once and going down only (a table's cells, a nested list's first item). */
export function anchorsOf(found: Anchor[], end: Anchor): Anchor[] {
  const out: Anchor[] = [{ line: 1, top: 0 }];
  for (const a of [...found].sort((x, y) => x.line - y.line || x.top - y.top)) {
    const last = out.at(-1)!;
    if (a.line > last.line && a.top > last.top && a.top < end.top) out.push(a);
  }
  if (end.line > out.at(-1)!.line) out.push(end);
  return out;
}

/** The page's place of a line (a fraction: part of the way down that line). */
export function topOfLine(anchors: Anchor[], line: number): number {
  const i = anchors.findLastIndex((a) => a.line <= line);
  const a = anchors[Math.max(0, i)]!;
  const b = anchors[i + 1];
  return b ? a.top + along(line, a.line, b.line) * (b.top - a.top) : a.top;
}

/** The line at a place of the page. */
export function lineOfTop(anchors: Anchor[], top: number): number {
  const i = anchors.findLastIndex((a) => a.top <= top);
  const a = anchors[Math.max(0, i)]!;
  const b = anchors[i + 1];
  return b ? a.line + along(top, a.top, b.top) * (b.line - a.line) : a.line;
}
