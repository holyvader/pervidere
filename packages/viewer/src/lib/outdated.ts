import type { Snapshot } from "@pervidere/schema";
import { isOutdated } from "./api.ts";
import { isComparison } from "./diff.ts";
import { diffRequestOf, read, wasUpdated } from "./projects.ts";
import { isScanning } from "./scanJob.ts";
import { useExplorer } from "../store.ts";

/** How to read again the view a snapshot shows (its working tree, a branch's newest commit, a comparison); none for Claude's in-memory changes. */
function viewOf(s: Snapshot): Parameters<typeof read>[1] | undefined {
  if (s.diff) return isComparison(s) ? { diff: diffRequestOf(s.diff) } : undefined;
  return s.commit ? { latest: s.commit.ref } : {};
}

let timer: ReturnType<typeof setTimeout> | undefined;

/**
 * The project on screen built by an older version of the app (its cache, from before an update) is
 * read again, as an IDE rebuilds its index after an upgrade: with progress, the fresh result swapped
 * in. Whichever way it was opened (a project, a branch, a comparison, a snapshot picked from a menu).
 * Waits for a read already running — opening a project starts one, which does this itself
 * (projects.ts `read`) — then looks again. Once per project and version of the app.
 */
function check() {
  clearTimeout(timer);
  // after the current task: a project being opened starts its own read right after loading its cache
  timer = setTimeout(() => {
    const st = useExplorer.getState();
    const s = st.snapshot;
    if (!s?.rootDir || !isOutdated(s) || isScanning(st.scan) || wasUpdated(s.rootDir)) return;
    const view = viewOf(s);
    if (view) void read(s.rootDir, view, true);
  }, 0);
}

/** Starts watching for outdated projects on screen (App.tsx, once). Returns the cleanup. */
export function startOutdatedCheck(): () => void {
  check();
  const unsubscribe = useExplorer.subscribe((s, prev) => {
    if (s.snapshot !== prev.snapshot || (isScanning(prev.scan) && !isScanning(s.scan))) check();
  });
  return () => {
    unsubscribe();
    clearTimeout(timer);
  };
}
