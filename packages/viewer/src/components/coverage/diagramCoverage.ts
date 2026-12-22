import type { Snapshot } from "@pervidere/schema";
import { useMemo } from "react";
import { FOLDER_PREFIX } from "../../graph/drawn.ts";
import { rowFor, useCoverage, useFilesCoverage, useLensOn } from "../../lib/coverage.ts";
import { type ChangedFiles, elementPatch, patchCov, useChangedLines } from "../../lib/coverageChanged.ts";
import { type ElementCov, elementCoverage, folderCov, isFileLike } from "../../lib/coverageLens.ts";

export type { ChangedFiles };

/*
 * The diagram's coverage (F15): each drawn element's state and chip. Files and folders from the
 * run's summary (no per-file fetch); declarations from their file's data, fetched once per run.
 * Changed lines (F17): only changed elements, their chip the patch figure (`⚠ 3 of 3 never ran`).
 * Off: undefined (the nodes are the same objects as without the feature). `opts`: the All changes
 * window's own switch and changed lines instead of the app's lens.
 */
export function useDiagramCoverage(snapshot: Snapshot | undefined, placed: readonly { element: { id: string } }[], opts?: { on: boolean; changed?: ChangedFiles }): ReadonlyMap<string, ElementCov> | undefined {
  const lensOn = useLensOn();
  const lensChanged = useCoverage((s) => s.mode === "changed");
  const appChanged = useChangedLines((s) => s.files);
  const on = opts ? opts.on : lensOn;
  const changed: ChangedFiles | undefined = opts ? opts.changed : lensChanged ? appChanged : undefined;
  const summaries = useCoverage((s) => s.summaries);
  const ids = useMemo(() => placed.map((p) => p.element.id), [placed]);
  const files = useMemo(() => {
    if (!on || !snapshot) return [];
    const set = new Set<string>();
    for (const id of ids) {
      const n = snapshot.nodes[id];
      // changed lines need a file's data for its file node too (the patch is per line)
      if (n && (changed ? !!changed[n.filePath] : !isFileLike(n)) && n.kind !== "external" && rowFor(n.filePath, { summaries })) set.add(n.filePath);
    }
    return [...set].sort();
  }, [on, snapshot, ids, summaries, changed]);
  const fcs = useFilesCoverage(files, on);
  return useMemo(() => {
    if (!on || !snapshot || !Object.keys(summaries).length) return undefined;
    const out = new Map<string, ElementCov>();
    const rows = Object.values(summaries).flatMap((s) => s.files);
    for (const id of ids) {
      if (id.startsWith(FOLDER_PREFIX)) {
        if (changed) continue;
        const dir = id.slice(FOLDER_PREFIX.length);
        const c = folderCov(rows.filter((r) => r.file.startsWith(`${dir}/`)));
        if (c) out.set(id, c);
        continue;
      }
      const n = snapshot.nodes[id];
      if (changed) {
        const c = n && n.kind !== "external" ? patchCov(elementPatch(n, changed, fcs.get(n.filePath))) : undefined;
        if (c) out.set(id, c);
        continue;
      }
      const c = elementCoverage(n, n ? rowFor(n.filePath, { summaries }) : undefined, n ? fcs.get(n.filePath) : undefined);
      if (c) out.set(id, c);
    }
    return out;
  }, [on, snapshot, ids, fcs, summaries, changed]);
}
