import { basename } from "node:path";
import type { ScanEvent, Snapshot, SnapshotIndexEntry } from "@pervidere/schema";
import { scanDiff } from "./diffScan.ts";
import { latestTree } from "./latestScan.ts";
import { addTypes, alreadyTyped, type ScanOptions, scanStructure, writeSnapshot } from "./scan.ts";

export type { ScanEvent };

/**
 * A scan as a stream of events, for UIs: the structure snapshot is written (and announced) first,
 * so the diagram can show right away; the type pass then runs and overwrites the same file.
 *
 * The packaged app's server runs this on a thread of its own (apart.ts); `pervidere-scan --events` prints it as NDJSON for the
 * Vite dev plugin. Both send the events (`ScanEvent`, in @pervidere/schema) to the viewer as NDJSON.
 */
export interface ScanJobOptions extends Omit<ScanOptions, "onCount"> {
  outDir: string;
  /** Cancels the job: it emits `cancelled` and resolves. */
  signal?: AbortSignal;
  /** Diff mode: scan the folder at two commits and compare them (see scanDiff). */
  diff?: ScanDiffRequest;
  /** Scan the newest commit of origin's default branch (fetched and exported; the checkout isn't touched). Ignored in diff mode. */
  /** Read the newest commit of a branch instead of the folder: origin's default one (`true`), or this one. */
  latest?: boolean | string;
  /** Where commits are exported (`exportCommit`): the app's data in the desktop app; the temp folder by default. */
  treesDir?: string;
  /** Who puts what was written in the index (writeSnapshot). */
  index?: (entry: SnapshotIndexEntry) => void;
}

/** What a UI asks to compare: a base ref, and a head ref or a pull / merge request's ref. */
export interface ScanDiffRequest {
  base?: string;
  head?: string;
  request?: string;
  /** The checkout with its uncommitted changes. */
  worktree?: boolean;
  /** The base, and `head` as a branch, read from origin first. */
  latest?: boolean;
  /** What the host CLI said about `request` (shown in the viewer). */
  requestInfo?: { title?: string; author?: string; url?: string };
  against?: "merge-base" | "base";
}

export function summary(snapshot: Snapshot): string {
  const nodes = Object.values(snapshot.nodes);
  const count = (k: string) => nodes.filter((n) => n.kind === k).length;
  return `✔ ${snapshot.stats.files} files → ${nodes.length} nodes (${count("component")} components, ${count("hook")} hooks, ${count("serverAction")} actions, ${count("external")} external), ${snapshot.edges.length} edges in ${snapshot.stats.durationMs}ms`;
}

/** Runs a scan, emitting events; resolves after `done` (or `error`). Never throws. */
export async function runScanJob(input: string, opts: ScanJobOptions, emit: (e: ScanEvent) => void): Promise<void> {
  const t0 = performance.now();
  const ms = () => Math.round(performance.now() - t0);
  let warnings: string[] = [];
  // progress events at most every ~50ms per stage (plus the last one), not one per file
  const last = new Map<string, number>();
  const onCount = (stage: "parse" | "types", done: number, total: number, loading?: boolean) => {
    const now = performance.now();
    // always send the first, the last and loading changes; in between, at most every ~50ms
    if (loading === undefined && done > 0 && done < total && now - (last.get(stage) ?? 0) < 50) return;
    last.set(stage, now);
    emit({ type: "progress", stage, done, total, ...(loading !== undefined ? { loading } : {}) });
  };
  const scanOpts: ScanOptions = {
    ...opts,
    onCount,
    onWarn: (m) => {
      warnings.push(m);
      opts.onWarn?.(m);
    },
  };
  try {
    emit({ type: "progress", stage: "discover" });
    if (opts.diff) {
      // the diff snapshot without types first, then the typed one replacing the same file
      let file = "";
      const typesPending = opts.types !== false;
      const typed = await scanDiff(input, {
        ...scanOpts,
        ...opts.diff,
        onStructure: (snap) => {
          emit({ type: "progress", stage: "graph" });
          file = basename(writeSnapshot(snap, opts.outDir, opts.index));
          emit({ type: "result", file, stdout: summary(snap), ms: ms(), warnings, typesPending });
          warnings = [];
        },
      });
      if (typesPending) {
        writeSnapshot(typed, opts.outDir, opts.index);
        emit({ type: "types", file, ms: ms(), typed: typed.stats.types, warnings });
      }
      emit({ type: "done" });
      return;
    }
    const latest = opts.latest ? await latestTree(input, { branch: typeof opts.latest === "string" ? opts.latest : undefined, treesDir: opts.treesDir, onProgress: opts.onProgress, signal: opts.signal }) : undefined;
    const asProject = (s: Snapshot) => (latest ? latest.finish(s) : s);
    const structure = await scanStructure(latest?.path ?? input, scanOpts);
    emit({ type: "progress", stage: "graph" });
    // nothing changed since the types were read: they are all in it, and there's no second pass
    const typed = opts.types !== false && alreadyTyped(structure);
    if (typed) structure.snapshot.stats.types = true;
    const file = basename(writeSnapshot(asProject(structure.snapshot), opts.outDir, opts.index));
    const typesPending = opts.types !== false && !typed;
    emit({ type: "result", file, stdout: summary(structure.snapshot), ms: ms(), warnings, typesPending });
    if (typesPending) {
      warnings = [];
      const typed = asProject(await addTypes(structure, scanOpts));
      writeSnapshot(typed, opts.outDir, opts.index);
      emit({ type: "types", file, ms: ms(), typed: typed.stats.types, warnings });
    }
    emit({ type: "done" });
  } catch (e) {
    if (opts.signal?.aborted) emit({ type: "cancelled" });
    else emit({ type: "error", message: (e as Error).message ?? String(e) });
  }
}
