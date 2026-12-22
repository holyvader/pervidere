import type { Snapshot } from "@pervidere/schema";
import { runnableSha, stopBranchRun, useBranchRun } from "./branchRun.ts";
import { isAway } from "./workspace.ts";

/*
 * What a comparison (or branch view) leaves behind goes with it, once it's neither on screen nor
 * kept for ⌃⇧G (Exit compare, another comparison, another project): the commits it exported
 * (scanner/src/git.ts `exportCommit`, deleted through POST /api/git/trees/remove) and its Run this
 * branch (dev server stopped, clone deleted). A commit another open comparison still reads stays.
 * Checked once the change settles: a flip passes through neither for a moment.
 */

/** The commits a read-only snapshot was read from (its exported trees). */
export function exportedShas(s: Snapshot | undefined): string[] {
  if (!s || !isAway(s)) return [];
  if (s.diff) return [s.diff.compared, ...(s.diff.head.worktree ? [] : [s.diff.head.sha])];
  return s.commit ? [s.commit.sha] : [];
}

/** How long a closed comparison's trees wait (its cancelled read lets go of them first). */
const SETTLE_MS = 1500;

/** `kept`: every snapshot something still holds (the parked / home pair, every open project's slot: A3). */
export function watchAway(current: () => Snapshot | undefined, kept: () => (Snapshot | undefined)[], subscribe: (fn: () => void) => () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Commits of the comparisons seen open, to delete once they close. */
  const seen = new Set<string>();
  const check = () => {
    const open = [current(), ...kept()];
    const held = new Set(open.flatMap(exportedShas));
    for (const sha of held) seen.add(sha);
    const gone = [...seen].filter((sha) => !held.has(sha));
    if (gone.length) {
      for (const sha of gone) seen.delete(sha);
      setTimeout(() => {
        // opened again meanwhile: kept
        const now = new Set([current(), ...kept()].flatMap(exportedShas));
        const shas = gone.filter((sha) => !now.has(sha));
        if (shas.length) void fetch("/api/git/trees/remove", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ shas }) }).catch(() => {});
      }, SETTLE_MS);
    }
    // (master running beside this branch in Live preview isn't a comparison's: lib/baseCompare.ts stops it)
    const { sha, rootDir, base } = useBranchRun.getState();
    if (sha && !base && !open.some((s) => !!s && s.rootDir === rootDir && runnableSha(s) === sha)) void stopBranchRun();
  };
  const unsubscribe = subscribe(() => {
    clearTimeout(timer);
    timer = setTimeout(check, 50);
  });
  check();
  return () => {
    clearTimeout(timer);
    unsubscribe();
  };
}
