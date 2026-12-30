import type { Text } from "@codemirror/state";
import type { ChangeKind, GitStatusFile } from "@pervidere/schema";

/*
 * The change marks beside the scrollbar (components/views/ChangeStrip.tsx; contracts IDE-101 and
 * LOOK-R18): where in a file's code, call tree or render tree something changed. Pure: what the
 * changes are, where each one's mark goes, and what a closed branch hides.
 */

/** A change of the view: where it is in the scrolled content (px) and what its mark says. */
export interface StripItem {
  key: string;
  kind: ChangeKind;
  top: number;
  height: number;
  /** "Changed · lines 56 to 59", "2 changes inside <Payment />". */
  label: string;
  /** Not on this row but under it, in a closed branch: the mark is hollow. */
  inside?: boolean;
}

/** A mark on the strip: one change, or several of a kind too close to tell apart. */
export interface StripMark {
  /** The first and last change it stands for (0-based). */
  first: number;
  last: number;
  kind: ChangeKind;
  inside: boolean;
  top: number;
  height: number;
  label: string;
}

const WORD: Record<ChangeKind, string> = { added: "Added", changed: "Changed", removed: "Removed" };
/** A mark's least height (px): one line of a long file must still be seen and hit. */
const LEAST = 3;
const LEAST_INSIDE = 5;

/** The marks of `items` (in order) on a strip `view` px high, for content `content` px high. */
export function placeMarks(items: readonly StripItem[], content: number, view: number): StripMark[] {
  if (!(content > 0) || !(view > 0)) return [];
  // (content shorter than the view doesn't scroll: a mark is beside its row)
  const scale = view / Math.max(content, view);
  const out: StripMark[] = [];
  items.forEach((x, i) => {
    const height = Math.min(view, Math.max(x.inside ? LEAST_INSIDE : LEAST, x.height * scale));
    const top = Math.max(0, Math.min(x.top * scale, view - height));
    const last = out.at(-1);
    if (last && last.kind === x.kind && last.inside === !!x.inside && top < last.top + last.height - 0.5) {
      last.last = i;
      last.height = Math.max(last.height, top + height - last.top);
      last.label = `${i - last.first + 1} changes`;
      return;
    }
    out.push({ first: i, last: i, kind: x.kind, inside: !!x.inside, top, height, label: x.label });
  });
  return out;
}

/** "3 of 9", or "3 to 5 of 9" for a mark that stands for several. */
export const markPlace = (m: Pick<StripMark, "first" | "last">, count: number) => `${m.first + 1}${m.last > m.first ? ` to ${m.last + 1}` : ""} of ${count}`;

/**
 * Is `file` new or deleted in one of these lists of changed files (git's, a comparison's)? All of it
 * changed then: one mark as long as the view would say nothing about where to scroll, so it has none.
 */
export const isWholeChange = (file: string | undefined, ...lists: (readonly Pick<GitStatusFile, "path" | "status">[] | undefined)[]): boolean =>
  !!file && lists.some((l) => l?.some((f) => f.path === file && (f.status === "added" || f.status === "untracked" || f.status === "deleted")));

// ── code ─────────────────────────────────────────────────────────────────────────────────────────

/** Changed lines of a file (1-based, inclusive); a removal: the line after the gap, both. */
export interface LineChange {
  kind: ChangeKind;
  from: number;
  to: number;
}

/** Each change of a diff as lines, in order (@codemirror/merge's chunks; `to*` just past the last line's break). */
export function chunkLines(doc: Text, chunks: readonly { fromA: number; toA: number; fromB: number; toB: number }[]): LineChange[] {
  return chunks.map((c) => {
    const from = doc.lineAt(Math.min(c.fromB, doc.length)).number;
    if (c.fromB >= c.toB) return { kind: "removed", from, to: from };
    return { kind: c.fromA >= c.toA ? "added" : "changed", from, to: doc.lineAt(Math.min(Math.max(c.fromB, c.toB - 1), doc.length)).number };
  });
}

/** Marked lines (a comparison's) as changes: neighbours of one kind are one. */
export function groupLines(marks: Iterable<readonly [line: number, kind: ChangeKind]>): LineChange[] {
  const out: LineChange[] = [];
  for (const [line, kind] of [...marks].sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && last.kind === kind && kind !== "removed" && line === last.to + 1) last.to = line;
    else out.push({ kind, from: line, to: line });
  }
  return out;
}

export function lineLabel(c: LineChange): string {
  if (c.kind === "removed") return c.from > 1 ? `Removed · after line ${c.from - 1}` : "Removed · at the top";
  return `${WORD[c.kind]} · ${c.from === c.to ? `line ${c.from}` : `lines ${c.from} to ${c.to}`}`;
}

// ── trees ────────────────────────────────────────────────────────────────────────────────────────

/** A row of a tree, open or not, in order: `id` its element's, if it has one. */
export interface StripRow {
  key: string;
  depth: number;
  id?: string;
  name: string;
}

export interface RowMark {
  kind: ChangeKind;
  label: string;
  inside: boolean;
  id?: string;
}

/**
 * The marked rows of a tree, by key: a row whose element changed, and a closed one with changed
 * elements under it (each counted once, however many times it is there).
 */
export function rowMarks(all: readonly StripRow[], shown: ReadonlySet<string>, changeOf: (id: string) => ChangeKind | undefined): Map<string, RowMark> {
  const out = new Map<string, RowMark>();
  for (let i = 0; i < all.length; i++) {
    const row = all[i]!;
    if (!shown.has(row.key)) continue;
    const own = row.id ? changeOf(row.id) : undefined;
    const hidden = new Map<string, ChangeKind>();
    // (the rows after it that aren't shown are what it hides)
    for (let j = i + 1; j < all.length && all[j]!.depth > row.depth && !shown.has(all[j]!.key); j++) {
      const id = all[j]!.id;
      const kind = id ? changeOf(id) : undefined;
      if (kind) hidden.set(id!, kind);
    }
    if (own) out.set(row.key, { kind: own, label: `${WORD[own]} · ${row.name}${hidden.size ? `, ${hidden.size} more inside` : ""}`, inside: false, id: row.id });
    else if (hidden.size) {
      const kinds = new Set(hidden.values());
      out.set(row.key, { kind: kinds.size === 1 ? [...kinds][0]! : "changed", label: `${hidden.size} change${hidden.size === 1 ? "" : "s"} inside ${row.name}`, inside: true, id: row.id });
    }
  }
  return out;
}
