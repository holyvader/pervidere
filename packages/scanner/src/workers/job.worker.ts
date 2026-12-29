/// <reference lib="webworker" />
import type { ScanEvent, Snapshot, SnapshotIndexEntry } from "@pervidere/schema";
import { runScanJob, type ScanJobOptions } from "../job.ts";
import { type RefreshResult, refreshSnapshot } from "../refresh.ts";
import { scan, type ScanOptions } from "../scan.ts";

/** What can be handed to another thread: the functions and the signal are the messages below. */
export type ApartScan = Omit<ScanJobOptions, "signal" | "onWarn" | "onProgress" | "index">;
export type JobRequest =
  | { do: "scan"; input: string; opts: ApartScan }
  | { do: "refresh"; outDir: string; file: string; opts: { types?: boolean; rootDir?: string } }
  /** The snapshot itself, written nowhere: a backend in another folder. */
  | { do: "snapshot"; input: string; opts: Pick<ScanOptions, "types" | "mergeSingleExport"> }
  | { do: "abort" };
export type JobMessage =
  | { is: "event"; event: ScanEvent }
  | { is: "index"; entry: SnapshotIndexEntry }
  | { is: "warn" | "progress"; text: string }
  | { is: "end"; result?: RefreshResult | Snapshot }
  | { is: "failed"; message: string };

declare const self: Worker;
const say = (m: JobMessage) => self.postMessage(m);
const stop = new AbortController();
const common = {
  signal: stop.signal,
  onWarn: (text: string) => say({ is: "warn", text }),
  onProgress: (text: string) => say({ is: "progress", text }),
  index: (entry: SnapshotIndexEntry) => say({ is: "index", entry }),
};

self.onmessage = async (ev: MessageEvent<JobRequest>) => {
  const m = ev.data;
  if (m.do === "abort") return stop.abort();
  try {
    if (m.do === "refresh") return say({ is: "end", result: await refreshSnapshot(m.outDir, m.file, { ...m.opts, ...common }) });
    if (m.do === "snapshot") return say({ is: "end", result: await scan(m.input, { ...m.opts, ...common }) });
    await runScanJob(m.input, { ...m.opts, ...common }, (event) => say({ is: "event", event }));
    say({ is: "end" });
  } catch (e) {
    say({ is: "failed", message: (e as Error)?.message ?? String(e) });
  }
};
