import type { CoverageSnapshotInfo } from "@pervidere/schema/coverage";
import { useExplorer } from "../store.ts";
import { refreshSnapshots, shownSummaries, useCoverage } from "./coverage.ts";
import { beforeClaudeRun, inOrder, keptRuns, previousRun } from "./coverageCompare.ts";
import { openRunsCompare } from "./compareDialog.ts";
import { create } from "zustand";

/*
 * The ways into comparing two coverage runs (F18): the Coverage bar's Compare ▾ and menu, the run
 * picker's row menu, the Coverage tab's header, the status item and the palette all come here. The
 * shown run (the newest shown package's) is compared with a baseline: the previous run of the same
 * scope, a kept run, or the newest run from before Claude's session (only while a session diff is
 * shown). Nothing here changes the lens.
 */

/** The run the comparison is about: the shown run of the newest package shown. */
export const shownRun = (): CoverageSnapshotInfo | undefined => shownSummaries()[0]?.snapshot;

/** Claude's session start (ms), while its changes are shown (`snapshot.diff.session`). */
export function sessionStart(): number | undefined {
  const at = useExplorer.getState().snapshot?.diff?.session?.at;
  const ms = at ? Date.parse(at) : NaN;
  return Number.isFinite(ms) ? ms : undefined;
}

export interface Baselines {
  head?: CoverageSnapshotInfo;
  previous?: CoverageSnapshotInfo;
  beforeClaude?: CoverageSnapshotInfo;
  /** A session diff is shown (else "Before Claude's changes" is left out, not disabled). */
  claudeShown: boolean;
  kept: CoverageSnapshotInfo[];
  others: CoverageSnapshotInfo[];
}

/** What the shown run can be compared with now. */
export function baselines(snaps: readonly CoverageSnapshotInfo[] = useCoverage.getState().snapshots, head: CoverageSnapshotInfo | undefined = shownRun(), at: number | undefined = sessionStart()): Baselines {
  if (!head) return { claudeShown: at !== undefined, kept: [], others: [] };
  const previous = previousRun(snaps, head);
  const beforeClaude = beforeClaudeRun(snaps, head, at);
  return { head, ...(previous ? { previous } : {}), ...(beforeClaude ? { beforeClaude } : {}), claudeShown: at !== undefined, kept: keptRuns(snaps, head), others: snaps.filter((s) => s.package === head.package && s.id !== head.id).sort((a, b) => b.at - a.at) };
}

/** Opens the window on two runs, the older on the left (whatever order they are given in). */
export function compareRuns(a: CoverageSnapshotInfo, b: CoverageSnapshotInfo) {
  const { base, head } = inOrder(a, b);
  openRunsCompare(base.id, head.id);
}

/** The shown run against `base` (a baseline, or any run of the package). */
export function compareShownWith(base: CoverageSnapshotInfo) {
  const head = shownRun();
  if (head && head.id !== base.id) compareRuns(base, head);
}

/** The palette's / a menu's "Compare with the previous run": refreshes the list first (a run may have just ended). */
export async function compareWithPrevious(): Promise<boolean> {
  await refreshSnapshots();
  const b = baselines();
  if (!b.head || !b.previous) {
    useExplorer.getState().notify(b.head ? "No earlier run of the same tests to compare with" : "No coverage run to compare yet", "info");
    return false;
  }
  compareRuns(b.previous, b.head);
  return true;
}

/** "Choose a run…": the window on the shown run and the newest other run, with its run chooser open on the older side. */
export function chooseRunToCompare() {
  const b = baselines();
  const base = b.previous ?? b.others[0];
  if (!b.head || !base) return useExplorer.getState().notify("No other coverage run of this package to compare with", "info");
  compareRuns(base, b.head);
  useRunChooser.setState({ side: "base", seq: useRunChooser.getState().seq + 1 });
}

/** The window's run chooser, opened from outside (Choose a run…) or from its header. */
export const useRunChooser = create<{ side?: "base" | "head"; seq: number }>(() => ({ seq: 0 }));
