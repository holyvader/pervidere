import type { Snapshot } from "@pervidere/schema";
import { fetchSnapshot, runScan, type ScanSettings, serverLogFile } from "./api.ts";
import { type ScanState, useExplorer } from "../store.ts";
import { readSetting } from "./settings.ts";

/** The last folder or file scanned from the UI, and whether single-export files are merged (remembered). */
export const SCAN_PATH_KEY = "pervidere.scanPath";
export const SCAN_MERGE_KEY = "pervidere.scanMerge";
/** Off unless turned on (Open project → "Merge single-export files"): a file stays a file, its declarations rows in it. */
export const readMergeSetting = () => readSetting(SCAN_MERGE_KEY, false, (raw) => raw !== "off");

/** How long the "Types added" note stays before the progress panel goes away. */
const DONE_LINGER_MS = 2500;
let clearTimer: ReturnType<typeof setTimeout> | undefined;
let running: AbortController | undefined;

/** A failure always says why — and, in the desktop app, where the details are. */
const failed = (why: string | undefined): Partial<ScanState> => ({
  phase: "failed",
  message: `${why?.trim() || "Opening the project failed for an unknown reason."}${serverLogFile ? `\nDetails: ${serverLogFile}` : ""}`,
});

const patch = (p: Partial<ScanState>) => {
  const cur = useExplorer.getState().scan;
  if (cur) useExplorer.getState().setScan({ ...cur, ...p });
};

/**
 * Runs a scan from the UI. Its progress lives in the store (`scan`) — the panel over the canvas
 * shows it from start to end. The structure snapshot is loaded as soon as it's written
 * (`onStructure`); the type pass continues and its typed snapshot replaces the loaded one in place.
 * Lives outside components so it survives dialogs closing; `cancelScan` stops it.
 */
/** How a read ended: the snapshot it wrote, and whether it is complete (typed when types were asked for, the type pass not failed). */
export interface ScanOutcome {
  file?: string;
  ok: boolean;
}

export async function startScan(
  path: string,
  settings: ScanSettings,
  onStructure: (file: string) => void,
  opts: { quiet?: boolean; reason?: ScanState["reason"]; onProgress?: (s: ScanState) => void } = {},
): Promise<ScanOutcome> {
  // `onProgress`: a read with its own progress (the All changes dialog reading a comparison): the
  // panel over the canvas and the main window's snapshot are left alone; the structure snapshot
  // and then the typed one both go to `onStructure`
  const own = opts.onProgress;
  if (!own) clearTimeout(clearTimer);
  running?.abort();
  const controller = new AbortController();
  running = controller;
  // once another read starts, this one no longer owns the progress state, nor loads anything
  const mine = () => running === controller;
  let local: ScanState = { path, phase: "structure", stage: "discover", withTypes: settings.types, startedAt: Date.now(), quiet: !!opts.quiet, reason: opts.reason };
  const current = () => (own ? local : useExplorer.getState().scan);
  const set = (p: Partial<ScanState>) => {
    if (!mine()) return;
    if (own) own((local = { ...local, ...p }));
    else patch(p);
  };
  const finish = (after?: number) => !own && finishPanel(after);
  const quiet = !!opts.quiet && !own;
  let file: string | undefined;
  let ok = false;
  if (own) own(local);
  else useExplorer.getState().setScan(local);
  try {
    await runScan(
      path,
      settings,
      (e) => {
        if (!mine()) return;
        switch (e.type) {
          case "progress":
            if (e.stage === "parse" && e.total) set({ stage: "parse", parse: { done: e.done ?? 0, total: e.total } });
            else if (e.stage === "types" && e.total !== undefined) {
              const prev = current()?.types;
              const loading = e.loading ?? prev?.loading ?? false;
              set({ phase: "types", stage: "types", types: { done: e.done ?? 0, total: e.total, loading, since: prev?.since ?? Date.now() } });
            } else set({ stage: e.stage });
            break;
          case "result": {
            file = e.file;
            if (!e.typesPending) ok = true;
            const parse = current()?.parse;
            set({ file: e.file, stage: e.typesPending ? "types" : undefined, phase: e.typesPending ? "types" : "typed", parse: parse && { done: parse.total, total: parse.total } });
            // a compare scan: its summary opens once the snapshot is on screen (not on a quiet refresh)
            if (settings.diff && !quiet && !own) useExplorer.getState().openImpactFor(e.file);
            // quiet: the cached copy (typed) stays until the fresh one is typed too
            if (!quiet || !e.typesPending) onStructure(e.file);
            if (!e.typesPending) finish();
            break;
          }
          case "types":
            ok = e.typed;
            set({ phase: "typed", typed: e.typed, message: e.typed ? undefined : (e.warnings.at(-1) ?? "The type pass failed") });
            // quiet: only a typed result replaces the typed copy on screen
            if (own) {
              if (e.typed) onStructure(e.file);
            } else if (quiet) {
              if (e.typed) onStructure(e.file);
            } else void fetchSnapshot(e.file).then((snap) => applyTyped(e.file, snap));
            finish(e.typed ? DONE_LINGER_MS : 8000);
            break;
          case "error":
            set(failed(e.message));
            break;
          case "cancelled":
            set({ phase: "cancelled" });
            finish(DONE_LINGER_MS);
            break;
          case "done":
            break;
        }
      },
      controller.signal,
    );
    // the stream ended without an outcome (server stopped mid-scan)
    const s = current();
    if (mine() && s && (s.phase === "structure" || s.phase === "types")) {
      ok = false;
      set(failed("The connection to the app closed before the project was read."));
    }
  } catch (e) {
    ok = false;
    if (!mine()) return { file, ok }; // superseded: the new read owns the state now
    if (controller.signal.aborted) {
      set({ phase: "cancelled" });
      finish(DONE_LINGER_MS);
    } else set(failed((e as Error).message));
  } finally {
    if (running === controller) running = undefined;
  }
  return { file, ok };
}

/**
 * Stops the running scan: the request is aborted, and the server stops parsing or kills the type
 * checker. A structure snapshot already loaded stays (without types).
 */
export function cancelScan() {
  running?.abort();
}

export const isScanning = (s: ScanState | undefined) => s?.phase === "structure" || s?.phase === "types";

let unsubscribe: (() => void) | undefined;

/**
 * Puts the typed snapshot on screen — now if `file` is the one shown, or as soon as it is: on a
 * fast project the types can land before the structure snapshot has finished loading (which would
 * otherwise win and leave the diagram untyped).
 */
function applyTyped(file: string, typed: Snapshot) {
  unsubscribe?.();
  const apply = () => {
    const s = useExplorer.getState();
    if (s.snapshotName === file && s.snapshot !== typed && !s.snapshot?.stats.types) s.updateSnapshot(typed, file);
  };
  apply();
  unsubscribe = useExplorer.subscribe((s, prev) => {
    if (s.snapshot !== prev.snapshot) apply();
  });
  setTimeout(() => {
    unsubscribe?.();
    unsubscribe = undefined;
  }, 30_000);
}

/** Clears the panel after a moment — finished, cancelled, or typed without types; errors stay until dismissed. */
function finishPanel(after = DONE_LINGER_MS) {
  clearTimeout(clearTimer);
  clearTimer = setTimeout(() => {
    const s = useExplorer.getState().scan;
    if (s && !isScanning(s) && s.phase !== "failed") useExplorer.getState().setScan(undefined);
  }, after);
}

/** Dismisses a finished, failed or cancelled scan's panel. */
export function dismissScan() {
  clearTimeout(clearTimer);
  if (!isScanning(useExplorer.getState().scan)) useExplorer.getState().setScan(undefined);
}
