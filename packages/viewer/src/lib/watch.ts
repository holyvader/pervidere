import type { Snapshot } from "@pervidere/schema";
import { readNdjson, type ScanSettings } from "./api.ts";
import { diffRequestOf, read } from "./projects.ts";
import { isScanning } from "./scanJob.ts";
import { useExplorer } from "../store.ts";
import { followLoading, mainWorkingIn, refreshClaudeChanges } from "./agent.ts";
import { filesWritten, startDiskFocus } from "./diskFiles.ts";
import { homeSnapshot, markHomeStale } from "./workspace.ts";
import { isRootPackageJson, refreshProjectLabel } from "./projectLabels.ts";

/** What a viewer's watch stream says (servers' `/api/watch`, scanner/src/watch.ts). */
type WatchEvent = { type: "watching"; path: string } | { type: "changed"; files: string[] } | { type: "disk"; files: string[] } | { type: "ping" } | { type: "error"; message: string };

/** Waits before connecting again after the stream ends (the server restarted, the laptop slept). */
const RETRY_MS = 3000;

/**
 * What of the project on screen follows its files: the working tree, or a comparison with its
 * uncommitted changes — what it was read from (`settings`: how to read it again). A branch or a
 * comparison of commits is read from git: editing files doesn't change it.
 */
export function followed(s: Snapshot | undefined): { dir: string; settings: Pick<ScanSettings, "latest" | "diff">; key: string; session?: true; away?: true } | undefined {
  // a read-only workspace (a comparison) open over the project: the project's files are still
  // followed, and a change is read once you're back (lib/workspace.ts)
  const home = homeSnapshot();
  if (home?.rootDir && !home.diff && !home.commit) return { dir: home.rootDir, settings: {}, key: `${home.rootDir}|worktree`, away: true };
  if (!s?.rootDir) return undefined;
  // Claude's changes (a session diff) on the working tree: the user's own edits still come in, read
  // with the diff kept (refreshClaudeChanges); while a turn runs, its own refreshes do (claudeWorking)
  if (s.diff?.session) return { dir: s.rootDir, settings: {}, key: `${s.rootDir}|worktree`, session: true };
  if (s.diff) return s.diff.head.worktree ? { dir: s.rootDir, settings: { diff: diffRequestOf(s.diff) }, key: `${s.rootDir}|diff:${s.diff.base.ref}+wt` } : undefined;
  if (s.commit) return undefined;
  return { dir: s.rootDir, settings: {}, key: `${s.rootDir}|worktree` };
}

/**
 * Claude is working in the project's folder, in Main (shown or not: S5): its own refresh events read the open snapshot again as it edits
 * (and the last one at the turn's end, read after its stream ends: followLoading), so the watcher keeps out of it — its read would replace the
 * snapshot under them, and the diagram, the trees and the preview would lose the turn's live follow. What changes meanwhile and its events don't bring is read once it's done (`missed`).
 * Another thread's turn has no such events (the server gives them to Main only): the watcher reads the project during it.
 */
export const claudeWorking = (dir: string) => mainWorkingIn(dir) || followLoading();

/** Told of every changed file the watcher reports (project-relative), whoever is editing (coverage: A38). */
export const changeListeners = new Set<(dir: string, files: readonly string[]) => void>();

let current: { key: string; stop: AbortController } | undefined;
let pending = false;
let reading = false;

/** Changes the watcher kept out of (Claude at work) that no snapshot has brought since. */
let missed: ReturnType<typeof setInterval> | undefined;
function clearMissed() {
  clearInterval(missed);
  missed = undefined;
}
/** Reads the project once Claude is done, unless a snapshot newer than the change came first. */
function readLater(dir: string) {
  clearMissed();
  missed = setInterval(() => {
    if (claudeWorking(dir)) return;
    clearMissed();
    void refresh();
  }, 1000);
}

/**
 * Re-reads the project on screen, quietly (no progress panel, the diagram stays): the scanner's
 * cache re-parses only the changed files. Never interrupts a read already running (a project being
 * opened, a comparison): waits for it, then reads once for everything changed meanwhile.
 */
async function refresh() {
  pending = true;
  if (reading) return;
  reading = true;
  try {
    while (pending) {
      // someone else's read first (startScan would cancel it)
      while (isScanning(useExplorer.getState().scan)) await new Promise((ok) => setTimeout(ok, 500));
      pending = false;
      const target = followed(useExplorer.getState().snapshot);
      if (!target || !useExplorer.getState().watchFiles) break;
      if (claudeWorking(target.dir)) {
        readLater(target.dir);
        break;
      }
      if (target.away) {
        markHomeStale();
        break;
      }
      const shown = target.session ? await refreshClaudeChanges() : "plain";
      if (shown === "plain") await read(target.dir, target.settings, true);
      else if (shown === "busy") readLater(target.dir);
    }
  } finally {
    reading = false;
  }
}

async function follow(key: string, dir: string, stop: AbortController) {
  let again = false;
  while (!stop.signal.aborted) {
    try {
      const res = await fetch(`/api/watch?path=${encodeURIComponent(dir)}`, { signal: stop.signal });
      if (!res.ok || !res.body) throw new Error(`watch: ${res.status}`);
      await readNdjson<WatchEvent>(res.body, (e) => {
        // what's open is read again at once, whoever writes and before the project is read; after a cut, all of it
        if (e.type === "disk") filesWritten(dir, e.files);
        if (e.type === "watching") {
          if (again) filesWritten(dir, ["*"]);
          again = true;
        }
        // its package.json: the project's name in the tabs (whoever is editing, Claude too)
        if (e.type === "changed" && e.files.some(isRootPackageJson)) void refreshProjectLabel(dir);
        if (e.type === "changed") for (const l of changeListeners) l(dir, e.files);
        if (e.type === "changed" && current?.key === key) void refresh();
      });
    } catch {
      if (stop.signal.aborted) return;
    }
    // the stream ended: again in a moment (changes meanwhile: one read once it's back)
    await new Promise((ok) => setTimeout(ok, RETRY_MS));
    if (!stop.signal.aborted) void refresh();
  }
}

/** Points the watcher at what's on screen now: a new project or view starts a new stream, the old one stops. */
function sync() {
  const target = followed(useExplorer.getState().snapshot);
  if (target?.key === current?.key) return;
  current?.stop.abort();
  current = undefined;
  if (!target) return;
  const stop = new AbortController();
  current = { key: target.key, stop };
  void follow(target.key, target.dir, stop);
}

/**
 * Follows the open project's files (App.tsx, once): while its working tree (or a comparison with
 * uncommitted changes) is on screen, the files open follow the disk, and with "Follow file changes" on
 * each batch of changes the scanner would read differently re-reads the project quietly. Returns the cleanup.
 */
export function startWatching(): () => void {
  sync();
  const unsubscribe = useExplorer.subscribe((s, prev) => {
    if (s.snapshot === prev.snapshot) return;
    clearMissed();
    sync();
  });
  const offFocus = startDiskFocus();
  return () => {
    unsubscribe();
    offFocus();
    clearMissed();
    current?.stop.abort();
    current = undefined;
  };
}
