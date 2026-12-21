import type { Text } from "@codemirror/state";

/*
 * The change bars' quick diff (VS Code's): a click on a bar beside the code opens a peek under its
 * change with the lines as they were and as they are, Revert, Previous / Next and Copy old text.
 * The changes are the live diff against HEAD (codeMirror.ts `liveField`); everything here is pure.
 */

/** A change as @codemirror/merge's `Chunk` gives it (offsets; `to*` just past the last line's break). */
export interface ChunkLike {
  fromA: number;
  toA: number;
  fromB: number;
  toB: number;
}

export interface QuickHunk {
  /** Its place among the file's changes (0-based). */
  index: number;
  kind: "added" | "changed" | "removed";
  /** The lines it spans now (1-based, inclusive); a removal: the line its bar sits by, both. */
  fromLine: number;
  toLine: number;
  /** Where the old lines started (1-based, in the text at HEAD). */
  oldFromLine: number;
  /** The line the peek goes under. */
  anchor: number;
  /** The lines as they were (none for an addition) and as they are (none for a removal). */
  oldLines: string[];
  newLines: string[];
}

const linesOf = (doc: Text, from: number, to: number) => (from >= to ? [] : doc.sliceString(from, Math.min(Math.max(from, to - 1), doc.length)).split("\n"));

/** The file's changes as the quick diff shows them, in order. */
export function quickHunks(a: Text, b: Text, chunks: readonly ChunkLike[]): QuickHunk[] {
  return chunks.map((c, index) => {
    const removed = c.fromB >= c.toB;
    const kind = removed ? "removed" : c.fromA >= c.toA ? "added" : "changed";
    const fromLine = b.lineAt(Math.min(c.fromB, b.length)).number;
    const toLine = removed ? fromLine : b.lineAt(Math.min(Math.max(c.fromB, c.toB - 1), b.length)).number;
    // a removal: under the line before the gap (its bar is on the line after it), else under the change
    const anchor = removed ? (c.fromB >= b.length ? b.lines : Math.max(1, fromLine - 1)) : toLine;
    return { index, kind, fromLine, toLine, oldFromLine: a.lineAt(Math.min(c.fromA, a.length)).number, anchor, oldLines: linesOf(a, c.fromA, c.toA), newLines: linesOf(b, c.fromB, c.toB) };
  });
}

/** The change whose bar is on a line (1-based), if any. */
export function hunkAtLine(hunks: readonly QuickHunk[], line: number): number | undefined {
  const at = hunks.findIndex((h) => line >= h.fromLine && line <= h.toLine);
  return at < 0 ? undefined : at;
}

/** The step from one change to the previous / next, wrapping around. */
export const stepHunk = (at: number, by: 1 | -1, count: number) => (count ? (at + by + count) % count : 0);

/**
 * The edit that puts a change back as it was (what @codemirror/merge's own Revert does): its lines
 * replaced by the old ones, a line break kept after them unless the change runs to the end.
 */
export function revertChange(a: Text, b: Text, c: ChunkLike, lineBreak = "\n"): { from: number; to: number; insert: string } {
  let insert = a.sliceString(c.fromA, Math.max(c.fromA, c.toA - 1));
  if (c.fromA !== c.toA && c.toB <= b.length) insert += lineBreak;
  return { from: c.fromB, to: Math.min(b.length, c.toB), insert };
}
