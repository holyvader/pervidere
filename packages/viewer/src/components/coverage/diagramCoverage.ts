import type { Snapshot } from "@rae/schema";
import { useMemo } from "react";
import { FOLDER_PREFIX } from "../../graph/drawn.ts";
import { rowFor, useCoverage, useFilesCoverage, useLensOn } from "../../lib/coverage.ts";
import { type ElementCov, elementCoverage, folderCov, isFileLike } from "../../lib/coverageLens.ts";

/*
 * The diagram's coverage (F15): each drawn element's state and chip. Files and folders from the
 * run's summary (no per-file fetch); declarations from their file's data, fetched once per run.
 * Off: undefined (the nodes are the same objects as without the feature).
 */
export function useDiagramCoverage(snapshot: Snapshot | undefined, placed: readonly { element: { id: string } }[]): ReadonlyMap<string, ElementCov> | undefined {
  const on = useLensOn();
  const summaries = useCoverage((s) => s.summaries);
  const ids = useMemo(() => placed.map((p) => p.element.id), [placed]);
  const files = useMemo(() => {
    if (!on || !snapshot) return [];
    const set = new Set<string>();
    for (const id of ids) {
      const n = snapshot.nodes[id];
      if (n && !isFileLike(n) && n.kind !== "external" && rowFor(n.filePath, { summaries })) set.add(n.filePath);
    }
    return [...set].sort();
  }, [on, snapshot, ids, summaries]);
  const fcs = useFilesCoverage(files, on);
  return useMemo(() => {
    if (!on || !snapshot || !Object.keys(summaries).length) return undefined;
    const out = new Map<string, ElementCov>();
    const rows = Object.values(summaries).flatMap((s) => s.files);
    for (const id of ids) {
      if (id.startsWith(FOLDER_PREFIX)) {
        const dir = id.slice(FOLDER_PREFIX.length);
        const c = folderCov(rows.filter((r) => r.file.startsWith(`${dir}/`)));
        if (c) out.set(id, c);
        continue;
      }
      const n = snapshot.nodes[id];
      const c = elementCoverage(n, n ? rowFor(n.filePath, { summaries }) : undefined, n ? fcs.get(n.filePath) : undefined);
      if (c) out.set(id, c);
    }
    return out;
  }, [on, snapshot, ids, fcs, summaries]);
}
