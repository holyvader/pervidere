import type { GraphNode, Snapshot } from "@pervidere/schema";
import { addPatches, type CoverageState, EMPTY_PATCH, type FileCoverage, type LineState, type Patch } from "@pervidere/schema/coverage";
import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { fetchSource } from "../../lib/api.ts";
import type { ChangedLines } from "../../lib/changedElements.ts";
import { rowFor, useCoverage, useFilesCoverage } from "../../lib/coverage.ts";
import { addedLinesOf, type ChangedFiles, elementPatch, filePatch, isRisk, lineStatesOn, NOT_WORKTREE, patchCov } from "../../lib/coverageChanged.ts";
import type { ElementCov } from "../../lib/coverageLens.ts";

/*
 * The All changes window's Coverage switch (F17): its own mode (A41: it starts on when the app's lens
 * is on and never touches it). The changed lines it reads are the window's own (useAllChanges); the
 * marks are the lens's: per new-side line of each file a state, ⚠ on changed lines that didn't fully
 * run, per file its patch, and the diagram / trees by each changed element's patch.
 */

export interface LineCov {
  state: LineState;
  /** A changed line that never ran or ran partly. */
  risk: boolean;
}
export interface ChangesCov {
  /** Per file: line → mark (every line of the file now that has a state). */
  lines: Map<string, Map<number, LineCov>>;
  /** Per file: its patch. */
  patches: Map<string, Patch>;
  total: Patch;
  /** Changed lines per file, for the diagram and the trees. */
  changed: ChangedFiles;
  /** The run's data of each changed file (null: none). */
  files: ReadonlyMap<string, FileCoverage | null>;
}

/** A tree row's mark in the window (F17): the element's patch; undefined: unchanged or not measured. */
export function changesElementCov(cov: ChangesCov | undefined, n: GraphNode | undefined): ElementCov | undefined {
  if (!cov || !n || n.kind === "external") return undefined;
  return patchCov(elementPatch(n, cov.changed, cov.files.get(n.filePath)));
}

/** What the window's code rows read (undefined: the switch is off). */
export const ChangesCovContext = createContext<ChangesCov | undefined>(undefined);
export const useChangesCov = () => useContext(ChangesCovContext);

/** Why the switch can't be turned on (F17): not the working tree, or no run holds any of its files. */
export function coverageUnavailable(head: string, files: readonly string[], measured: (file: string) => boolean): string | undefined {
  if (head !== "worktree") return NOT_WORKTREE;
  if (!files.some(measured)) return "Run coverage first";
  return undefined;
}

/** Marks of one file (pure): its line states on `text`, ⚠ on its changed lines that didn't fully run. */
export function fileLineMarks(states: Readonly<Record<number, LineState>>, added: readonly number[]): Map<number, LineCov> {
  const set = new Set(added);
  const out = new Map<number, LineCov>();
  for (const [k, st] of Object.entries(states)) {
    const l = Number(k);
    out.set(l, { state: st, risk: set.has(l) && isRisk(st) });
  }
  return out;
}

/** The window's coverage while its switch is on. */
export function useChangesCoverage(snapshot: Snapshot, lines: Map<string, ChangedLines> | undefined, on: boolean): ChangesCov | undefined {
  const summaries = useCoverage((s) => s.summaries);
  const paths = useMemo(() => (lines ? [...lines.keys()].filter((p) => rowFor(p, { summaries })).sort() : []), [lines, summaries]);
  const fcs = useFilesCoverage(paths, on);
  // a new file's text (the window reads none for it: every line is new)
  const [texts, setTexts] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!on || !lines) return;
    let live = true;
    const need = [...lines].filter(([p, l]) => l.all && l.after === undefined && texts[p] === undefined && paths.includes(p)).map(([p]) => p);
    void Promise.all(need.map(async (p) => [p, (await fetchSource(snapshot.rootDir, "worktree", p).catch(() => ({ text: "" }))).text] as const)).then((got) => live && got.length && setTexts((t) => ({ ...t, ...Object.fromEntries(got) })));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per set of files
  }, [on, lines, paths, snapshot.rootDir]);
  return useMemo(() => {
    if (!on || !lines) return undefined;
    const changed: Record<string, { added: number[]; text?: string }> = {};
    const out: ChangesCov = { lines: new Map(), patches: new Map(), total: EMPTY_PATCH, changed, files: fcs };
    for (const [p, l] of lines) {
      const text = (l.after ?? texts[p])?.replace(/\r/g, "");
      const added = addedLinesOf(l, text);
      changed[p] = { added, ...(text !== undefined ? { text } : {}) };
      const fc = fcs.get(p);
      out.patches.set(p, filePatch(fc, added, text));
      if (fc && text !== undefined) out.lines.set(p, fileLineMarks(lineStatesOn(fc, text), added));
    }
    out.total = addPatches([...out.patches.values()]);
    return out;
  }, [on, lines, fcs, texts]);
}

/** The ⚠ count of a file row (changed lines that never ran or ran partly). */
export const riskCount = (p: Patch | undefined) => (p ? p.never + p.partly : 0);

/** The words of a code row's mark (title, Copy). */
export function lineWords(file: string, line: number, m: LineCov): string {
  const what = m.state === "missed" ? "never ran" : m.state === "partial" ? "ran partly" : m.state === "stale" ? "not measured yet" : "ran";
  return `${file.slice(file.lastIndexOf("/") + 1)}:${line} ${what}`;
}

export type { CoverageState };
