import type { GitStatusFile, GraphNode, Snapshot } from "@pervidere/schema";
import { addPatches, type CoverageState, EMPTY_PATCH, type FileCoverage, firstColsOf, type LineState, type Patch, patchOf } from "@pervidere/schema/coverage";
import { useEffect } from "react";
import { create } from "zustand";
import { useExplorer } from "../store.ts";
import { fetchSource } from "./api.ts";
import { type ChangedLines, loadFileLines, READS_AT_ONCE } from "./changedElements.ts";
import { ensureFiles, fileCoverageOf, useCoverage } from "./coverage.ts";
import { coverageModel } from "./coverageGutter.ts";
import { type ElementCov, isFileLike } from "./coverageLens.ts";
import { useGitStatus } from "./gitStatus.ts";

/*
 * Changed lines (F17): the lens with the diff. Which change (`covDiffSource`: a session diff or a
 * working-tree comparison shown, else the working tree against what the Changes view compares with),
 * its changed lines per file (`added`; lines next to a deletion are not counted), and the patch
 * numbers of a file, an element or all of it. Also the diff + coverage precedence rule (`marksFor`).
 */

export const NO_CHANGES = "No changes to show coverage for";
export const NOT_WORKTREE = "Coverage belongs to the working tree; check the branch out to see it here";

export type DiffSource = { base: string; files: GitStatusFile[]; key: string; rule: 1 | 2 } | { disabled: string };

/** Which change the lens's Changed lines mode is about (F17's three rules, in order). */
export function diffSourceOf(snapshot: Pick<Snapshot, "rootDir" | "diff"> | undefined, status: { dir?: string; compared?: string; files?: GitStatusFile[] }): DiffSource {
  if (!snapshot) return { disabled: NO_CHANGES };
  const d = snapshot.diff;
  if (d) {
    if (!d.session && !d.head.worktree) return { disabled: NOT_WORKTREE };
    const files = d.files.filter((f) => f.status !== "deleted").map((f) => ({ path: f.path, status: f.status, ...(f.from ? { from: f.from } : {}), additions: f.additions, deletions: f.deletions }) as GitStatusFile);
    if (!files.length) return { disabled: NO_CHANGES };
    return { base: d.compared, files, key: `1|${snapshot.rootDir}|${d.compared}|${files.map((f) => `${f.path}:${f.additions}/${f.deletions}`).join(",")}`, rule: 1 };
  }
  if (status.dir !== snapshot.rootDir || !status.compared) return { disabled: NO_CHANGES };
  const files = (status.files ?? []).filter((f) => f.status !== "deleted");
  if (!files.length) return { disabled: NO_CHANGES };
  return { base: status.compared, files, key: `2|${snapshot.rootDir}|${status.compared}|${files.map((f) => `${f.path}:${f.status}:${f.additions}/${f.deletions}`).join(",")}`, rule: 2 };
}

/** The lens's diff source now. */
export function covDiffSource(): DiffSource {
  const g = useGitStatus.getState();
  return diffSourceOf(useExplorer.getState().snapshot, { dir: g.dir, compared: g.status?.compared?.sha, files: g.status?.files });
}

/** The changed lines of a file, as the lens counts them: `added` (new or rewritten), every line of a new file with text. */
export function addedLinesOf(lines: Pick<ChangedLines, "added" | "all">, text?: string): number[] {
  if (lines.all) return text === undefined ? [] : Object.keys(firstColsOf(text.replace(/\r/g, ""))).map(Number);
  return [...lines.added].sort((a, b) => a - b);
}

// ── the store ────────────────────────────────────────────────────────────────────────────────────

interface ChangedState {
  /** What the lines are of (a new key: read again). */
  key?: string;
  /** Changed lines per file (project-relative), and the file's text now. */
  files: Record<string, { added: number[]; text?: string }>;
  /** Why Changed lines can't be shown (no git, no change, not the working tree). */
  reason?: string;
  loading: boolean;
}
export const useChangedLines = create<ChangedState>(() => ({ files: {}, loading: false, reason: NO_CHANGES }));

let reading = 0;
let gen = 0;
/** Reads the changed lines again when the source changed (or `force`: files saved). */
export async function refreshChanged(force = false) {
  const src = covDiffSource();
  if ("disabled" in src) {
    if (useChangedLines.getState().reason !== src.disabled || useChangedLines.getState().key) useChangedLines.setState({ key: undefined, files: {}, reason: src.disabled, loading: false });
    return;
  }
  const key = `${src.key}#${force ? ++gen : gen}`;
  if (useChangedLines.getState().key === key) return;
  const root = useExplorer.getState().snapshot!.rootDir;
  const mine = ++reading;
  useChangedLines.setState({ key, reason: undefined, loading: true });
  const out: Record<string, { added: number[]; text?: string }> = {};
  const queue = [...src.files];
  await Promise.all(
    Array.from({ length: Math.min(READS_AT_ONCE, queue.length) }, async () => {
      for (let f = queue.shift(); f; f = queue.shift()) {
        try {
          const lines = await loadFileLines(root, src.base, f);
          const text = lines.after ?? (lines.all ? (await fetchSource(root, "worktree", f.path)).text : undefined);
          out[f.path] = { added: addedLinesOf(lines, text), ...(text !== undefined ? { text: text.replace(/\r/g, "") } : {}) };
        } catch {
          /* unreadable: no changed lines known */
        }
      }
    }),
  );
  if (mine !== reading) return;
  useChangedLines.setState({ files: out, loading: false });
}

/** Keeps the changed lines current while something shows them (App, once): the mode, git status, saves. */
export function startChangedLines(): () => void {
  const wanted = () => useCoverage.getState().mode === "changed";
  // the switch says why Changed lines can't be picked even while another mode is on (no read then)
  const note = () => {
    if (wanted()) return void refreshChanged();
    const src = covDiffSource();
    const reason = "disabled" in src ? src.disabled : undefined;
    if (useChangedLines.getState().reason !== reason) useChangedLines.setState({ reason });
  };
  note();
  const offCov = useCoverage.subscribe((s, p) => {
    if (s.mode === "changed" && (p.mode !== "changed" || s.diskGen !== p.diskGen)) void refreshChanged(s.diskGen !== p.diskGen);
  });
  const offGit = useGitStatus.subscribe((s, p) => {
    if (s.status !== p.status || s.dir !== p.dir) note();
  });
  const offSnap = useExplorer.subscribe((s, p) => {
    if (s.snapshot !== p.snapshot) note();
  });
  return () => {
    offCov();
    offGit();
    offSnap();
  };
}

// ── marks and numbers ────────────────────────────────────────────────────────────────────────────

/** Line → state of a file's coverage laid on `text` (stale lines: "stale"). */
export function lineStatesOn(fc: FileCoverage, text: string): Record<number, LineState> {
  const out: Record<number, LineState> = {};
  for (const [l, m] of coverageModel(fc, text).lines) out[l] = m.state;
  return out;
}

const patchCache = new WeakMap<FileCoverage, Map<string, Record<number, LineState>>>();
function statesCached(fc: FileCoverage, text: string): Record<number, LineState> {
  let m = patchCache.get(fc);
  if (!m) patchCache.set(fc, (m = new Map()));
  let st = m.get(text);
  if (!st) m.set(text, (st = lineStatesOn(fc, text)));
  return st;
}

/** A file's patch (its changed lines between `from` and `to`, all of them by default). `fc` null / undefined: not in the run. */
export function filePatch(fc: FileCoverage | null | undefined, added: readonly number[], text: string | undefined, from = 1, to = Infinity): Patch {
  const lines = added.filter((l) => l >= from && l <= to);
  if (!lines.length) return EMPTY_PATCH;
  const t = text ?? fc?.text;
  if (!fc || t === undefined) return patchOf({}, lines);
  const states = statesCached(fc, t);
  const stale = Object.entries(states).filter(([, s]) => s === "stale").map(([l]) => Number(l));
  return patchOf(states, lines, fc.data, { firstCols: firstColsOf(t), stale });
}

/** Changed and not fully run: never or partly. */
export const isRisk = (s: LineState | CoverageState | undefined) => s === "missed" || s === "partial";

/** An element's patch as its mark (F17: Diagram, Explorer, trees): undefined when none of its lines changed. */
export function patchCov(p: Patch): ElementCov | undefined {
  if (!p.changed) return undefined;
  const measured = p.ran + p.partly + p.never;
  if (!measured) return undefined;
  const state: ElementCov["state"] = p.never && !p.ran && !p.partly ? "missed" : p.never || p.partly ? "partial" : "covered";
  const chip = p.never ? `⚠ ${p.never} of ${p.changed} never ran` : p.partly ? `⚠ ${p.partly} of ${p.changed} partly` : `${p.ran} of ${p.changed} ran`;
  const totals = { statements: { total: measured, covered: p.ran + p.partly }, lines: { total: p.changed, covered: p.ran }, functions: { total: 0, covered: 0 }, branches: null };
  return { state, totals, chip, risk: p.never + p.partly > 0 };
}

/** An element's (or a file's) patch from the changed lines and the cached coverage. */
export type ChangedFiles = Readonly<Record<string, { added: readonly number[]; text?: string }>>;
export function elementPatch(n: GraphNode | undefined, changed: ChangedFiles, fc: FileCoverage | null | undefined): Patch {
  if (!n || !n.filePath) return EMPTY_PATCH;
  const c = changed[n.filePath];
  if (!c?.added.length) return EMPTY_PATCH;
  if (isFileLike(n) || !n.loc) return filePatch(fc, c.added, c.text);
  return filePatch(fc, c.added, c.text, n.loc.line, n.endLine ?? n.loc.line);
}

/** All of it: the bar's patch line. */
export function totalPatch(changed: ChangedFiles, cov: Pick<ReturnType<typeof useCoverage.getState>, "summaries" | "files">): Patch {
  return addPatches(Object.entries(changed).map(([file, c]) => filePatch(fileCoverageOf(file, cov), c.added, c.text)));
}

/** The changed files' coverage fetched (the bar's numbers, Code). */
export function useChangedFiles(): ChangedState["files"] {
  const files = useChangedLines((s) => s.files);
  const on = useCoverage((s) => s.mode === "changed");
  const summaries = useCoverage((s) => s.summaries);
  useEffect(() => {
    if (on) void ensureFiles(Object.keys(files));
  }, [on, files, summaries]);
  return files;
}

// ── the diff and the lens together (F17's table) ─────────────────────────────────────────────────

export type MarkPlace = "code" | "row" | "card" | "explorer" | "details";
export interface MarkInput {
  place: MarkPlace;
  /** The diff's fact here: added / changed / removed, or none. */
  change?: "added" | "changed" | "removed";
  /** The lens's state here (undefined: no coverage mark). */
  cov?: CoverageState;
  /** Code: the merge view colours this line ("Show diff" on). */
  mergeColoured?: boolean;
  /** Code: a deleted chunk of the merge view (not in the file that ran). */
  deleted?: boolean;
}
export interface Channels {
  /** The diff's own marks: its gutter bar (Code), letter badge (rows), border + badge (cards), change mark (Explorer), banner (Details). */
  diff: boolean;
  /** The diff's fill: merge backgrounds (Code), the row colour of added / removed rows, the fill of added / removed cards. */
  diffFill: boolean;
  /** Coverage's own marks: strip (Code, Explorer bar), glyph (rows), left bar + chip (cards), the section (Details). */
  cov: boolean;
  /** Coverage's tint / fill. */
  covFill: boolean;
}

/**
 * Which channel draws (F17, "the diff owns borders, badges and the merge view's backgrounds;
 * coverage owns its strip, glyph, chip and the tint wherever the diff has not filled").
 */
export function marksFor({ place, change, cov, mergeColoured, deleted }: MarkInput): Channels {
  const hasCov = !!cov && cov !== "none" && !deleted;
  const diff = !!change || !!mergeColoured || !!deleted;
  // what the diff fills: merge backgrounds in Code; added / removed rows and cards (a modified card keeps coverage's fill)
  const diffFill = place === "code" ? !!mergeColoured || !!deleted : (place === "row" || place === "card") && (change === "added" || change === "removed");
  const fillable = place === "code" || place === "row" || place === "card";
  return { diff, diffFill, cov: hasCov, covFill: hasCov && fillable && !diffFill };
}
