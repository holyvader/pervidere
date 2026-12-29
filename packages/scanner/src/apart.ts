import type { ScanEvent, Snapshot } from "@pervidere/schema";
import type { ScanJobOptions } from "./job.ts";
import { indexSnapshot } from "./indexFile.ts";
import type { RefreshResult } from "./refresh.ts";
import type { ScanOptions } from "./scan.ts";
import type { JobMessage, JobRequest } from "./workers/job.worker.ts";

/*
 * Reading a project on a thread of its own, for the app's server: linking the graph and writing the cache and
 * the snapshot take seconds on a big project, and on the server's thread nothing else was answered meanwhile
 * (saving, opening a file, the terminal). Same answers as `runScanJob`, `refreshSnapshot` and `scan`.
 */

/** The type checker is told to stop when a read ends and killed if it hasn't after 2 s (types/tsgo.ts): the thread stays for that. */
const LINGER_MS = 3000;

interface Apart {
  /** Where snapshots are written, if they are. */
  outDir?: string;
  signal?: AbortSignal;
  onWarn?: (m: string) => void;
  onProgress?: (m: string) => void;
}

function run(request: JobRequest, opts: Apart, onEvent?: (e: ScanEvent) => void): Promise<RefreshResult | Snapshot | undefined> {
  return new Promise((ok, fail) => {
    // Compiled executables (the desktop app's server) pack the worker elsewhere: the build passes its path.
    const w = new Worker(process.env.PERVIDERE_JOB_WORKER || new URL("./workers/job.worker.ts", import.meta.url).href, {
      // (a thread has the environment the process started with, not what was set since)
      env: { ...process.env } as Record<string, string>,
    });
    const abort = () => w.postMessage({ do: "abort" } satisfies JobRequest);
    let over = false;
    const end = (settle: () => void) => {
      if (over) return;
      over = true;
      opts.signal?.removeEventListener("abort", abort);
      setTimeout(() => w.terminate(), LINGER_MS).unref?.();
      settle();
    };
    const failed = (why: string) => end(() => fail(new Error(why)));
    w.onmessage = (ev: MessageEvent<JobMessage>) => {
      if (over) return;
      const m = ev.data;
      try {
        if (m.is === "event") onEvent?.(m.event);
        // the index is changed on this thread only: deleting snapshots changes it here too
        else if (m.is === "index") indexSnapshot(opts.outDir!, m.entry);
        else if (m.is === "end") end(() => ok(m.result));
        else if (m.is === "failed") failed(m.message);
        else (m.is === "warn" ? opts.onWarn : opts.onProgress)?.(m.text);
      } catch (e) {
        abort();
        failed((e as Error).message);
      }
    };
    w.onerror = (ev: ErrorEvent) => {
      ev.preventDefault?.();
      failed(`Reading the project failed: ${ev.message || "its thread couldn't start"}`);
    };
    w.addEventListener("close", () => failed("Reading the project stopped unexpectedly"));
    w.postMessage(request);
    if (opts.signal?.aborted) abort();
    else opts.signal?.addEventListener("abort", abort, { once: true });
  });
}

/** `runScanJob`, apart. Never throws. */
export async function scanApart(input: string, opts: Omit<ScanJobOptions, "index">, emit: (e: ScanEvent) => void): Promise<void> {
  const { signal, onWarn, onProgress, ...rest } = opts;
  try {
    await run({ do: "scan", input, opts: rest }, { outDir: opts.outDir, signal, onWarn, onProgress }, emit);
  } catch (e) {
    emit(signal?.aborted ? { type: "cancelled" } : { type: "error", message: (e as Error).message });
  }
}

/** `refreshSnapshot`, apart. */
export async function refreshApart(outDir: string, file: string, opts: { types?: boolean; rootDir?: string; signal?: AbortSignal; onWarn?: (m: string) => void } = {}): Promise<RefreshResult> {
  const { signal, onWarn, ...rest } = opts;
  return (await run({ do: "refresh", outDir, file, opts: rest }, { outDir, signal, onWarn })) as RefreshResult;
}

/** `scan`, apart: the snapshot, written nowhere. */
export async function snapshotApart(input: string, opts: Pick<ScanOptions, "types" | "mergeSingleExport" | "onWarn"> = {}): Promise<Snapshot> {
  const { onWarn, ...rest } = opts;
  return (await run({ do: "snapshot", input, opts: rest }, { onWarn })) as Snapshot;
}
