import type { Snapshot } from "@pervidere/schema";
import { useMemo } from "react";
import type { TreeNode } from "../../graph/tree.ts";
import { rowFor, useCoverage, useFilesCoverage, useLensOn } from "../../lib/coverage.ts";
import { type ElementCov, elementCoverage, folderCov, isFileLike } from "../../lib/coverageLens.ts";
import { type ChangedFiles, elementPatch, patchCov, useChangedLines } from "../../lib/coverageChanged.ts";

/*
 * The Explorer's coverage (F15): file and declaration rows by their element's state, a folder by
 * its measured files summed. Only the shown rows are measured; declarations fetch their file's data
 * once per run. Off: undefined.
 */
export function useExplorerCoverage(snapshot: Snapshot | undefined, rows: readonly { node: TreeNode }[]): ReadonlyMap<string, ElementCov> | undefined {
  const on = useLensOn();
  const summaries = useCoverage((s) => s.summaries);
  const changedMode = useCoverage((s) => s.mode === "changed");
  const appChanged = useChangedLines((s) => s.files);
  const changed = changedMode ? appChanged : undefined;
  const files = useMemo(() => {
    if (!on || !snapshot || !Object.keys(summaries).length) return [];
    const set = new Set<string>();
    for (const { node: t } of rows) {
      const n = t.id ? snapshot.nodes[t.id] : undefined;
      if (n && (changed ? !!changed[n.filePath] : !isFileLike(n)) && n.kind !== "external" && rowFor(n.filePath, { summaries })) set.add(n.filePath);
    }
    return [...set].sort();
  }, [on, snapshot, rows, summaries, changed]);
  const fcs = useFilesCoverage(files, on);
  return useMemo(() => {
    if (!on || !snapshot || !Object.keys(summaries).length) return undefined;
    const all = Object.values(summaries).flatMap((s) => s.files);
    return explorerCoverage(snapshot, rows.map((r) => r.node), all, (f) => rowFor(f, { summaries }), (f) => fcs.get(f), changed);
  }, [on, snapshot, rows, fcs, summaries, changed]);
}

/** The marks for tree rows, by row key (pure; unit-tested). */
export function explorerCoverage(
  snapshot: Snapshot,
  nodes: readonly TreeNode[],
  all: Parameters<typeof folderCov>[0],
  row: (file: string) => ReturnType<typeof rowFor>,
  fc: (file: string) => Parameters<typeof elementCoverage>[2],
  /** Changed lines mode (F17): only changed elements, by their patch; folders carry none. */
  changed?: ChangedFiles,
): Map<string, ElementCov> {
  const out = new Map<string, ElementCov>();
  for (const t of nodes) {
    if (changed) {
      const n = t.kind === "folder" || !t.id ? undefined : snapshot.nodes[t.id];
      const c = n && n.kind !== "external" ? patchCov(elementPatch(n, changed, fc(n.filePath))) : undefined;
      if (c) out.set(t.key, c);
      continue;
    }
    if (t.kind === "folder") {
      const prefix = t.path ? `${t.path}/` : "";
      const c = folderCov(all.filter((r) => r.file.startsWith(prefix)));
      if (c) out.set(t.key, c);
      continue;
    }
    const n = t.id ? snapshot.nodes[t.id] : undefined;
    if (!n) continue;
    const c = elementCoverage(n, row(n.filePath), fc(n.filePath));
    if (c) out.set(t.key, c);
  }
  return out;
}
