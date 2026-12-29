import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import type { Snapshot, SnapshotIndexEntry } from "@pervidere/schema";
import { addTypes, scanStructure, writeSnapshot } from "./scan.ts";

export interface RefreshResult {
  file: string;
  ms: number;
  /** Whether the snapshot written has types (a structure-only refresh keeps the cached types of unchanged files). */
  typed: boolean;
  nodeCount: number;
}

/**
 * Reads an open snapshot's project again, into the same file (same `createdAt`, so the same name and
 * index entry): while Claude edits the project, the diagram follows. The incremental cache makes a
 * structure-only refresh re-parse only the changed files; `types` adds the type pass (once a turn ends).
 *
 * Only a working-tree snapshot can be refreshed: a branch or a comparison is read from commits.
 *
 * `rootDir`: the project, for when `file` is gone — the viewer replaced it meanwhile (its own refresh
 * deletes the older snapshots of a view): its newest working-tree snapshot is refreshed instead, and
 * named in the result.
 */
export async function refreshSnapshot(outDir: string, file: string, opts: { types?: boolean; rootDir?: string; signal?: AbortSignal; onWarn?: (m: string) => void; index?: (entry: SnapshotIndexEntry) => void } = {}): Promise<RefreshResult> {
  const t0 = performance.now();
  const name = pickSnapshot(outDir, basename(file), opts.rootDir);
  const path = join(outDir, name);
  const old = JSON.parse(readFileSync(path, "utf8")) as Snapshot;
  if (old.diff || old.commit) throw new Error("Only the working tree can follow edits (this snapshot is a branch or a comparison)");
  const scanOpts = { types: !!opts.types, mergeSingleExport: old.options?.mergeSingleExport !== false, signal: opts.signal, onWarn: opts.onWarn };
  const structure = await scanStructure(old.rootDir, scanOpts);
  const fresh = opts.types ? await addTypes(structure, scanOpts) : structure.snapshot;
  opts.signal?.throwIfAborted();
  writeSnapshot({ ...fresh, createdAt: old.createdAt }, outDir, opts.index);
  return { file: name, ms: Math.round(performance.now() - t0), typed: fresh.stats.types, nodeCount: Object.keys(fresh.nodes).length };
}

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/** `file` if it is there, else the newest working-tree snapshot of `rootDir` (index order: newest first). */
export function pickSnapshot(outDir: string, file: string, rootDir?: string): string {
  if (file.endsWith(".json") && file !== "index.json" && existsSync(join(outDir, file))) return file;
  if (rootDir) {
    try {
      const index = JSON.parse(readFileSync(join(outDir, "index.json"), "utf8")) as SnapshotIndexEntry[];
      const root = real(rootDir);
      const hit = index.find((e) => (e.kind ?? "worktree") === "worktree" && e.rootDir && real(e.rootDir) === root && existsSync(join(outDir, e.file)));
      if (hit) return hit.file;
    } catch {
      /* no index: nothing to fall back to */
    }
  }
  throw new Error(`No such snapshot: ${file}`);
}
