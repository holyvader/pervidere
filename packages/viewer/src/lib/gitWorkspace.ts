import { useExplorer } from "../store.ts";
import { focusGitLog, goTo, goToCommit, openGitLog, useGitLog } from "./gitLog.ts";
import { setGitTab, showGitSpace } from "./gitSpace.ts";
import { filterRows, loadMergeRequests, pickRequest, setMrFilter, useMergeRequests } from "./mergeRequests.ts";
import { useWorkspace } from "./workspace.ts";

export { gitShown, leaveGitSpace, setGitTab, showGitSpace, toggleGitSpace, useGitTab } from "./gitSpace.ts";

/** The folder the Git workspace shows: the home project's (also while a comparison is open). */
export const gitHomeDir = (): string | undefined => useWorkspace.getState().home?.rootDir ?? useExplorer.getState().snapshot?.rootDir;

const FULL_SHA = /^[0-9a-f]{40,64}$/i;

/** Resolves once the log has an answer for its folder (ready, or a state that says why not), at most `ms`. */
function logSettled(ms = 15_000): Promise<boolean> {
  const done = () => !["idle", "loading"].includes(useGitLog.getState().phase);
  if (done()) return Promise.resolve(useGitLog.getState().phase === "ready");
  return new Promise((ok) => {
    const t = setTimeout(() => (off(), ok(false)), ms);
    const off = useGitLog.subscribe(() => {
      if (!done()) return;
      clearTimeout(t);
      off();
      ok(useGitLog.getState().phase === "ready");
    });
  });
}

/**
 * Opens the Git workspace (GT1). `commit`: on the Log tab with that commit selected and scrolled to
 * (a full sha, or anything Go to understands: a short hash, a branch, a tag); `request`: on the Merge
 * requests tab with that pull / merge request previewed. For other features (blame's "Show commit",
 * a commit popover's MR link) to call.
 */
export async function openGitWorkspace(opts: { commit?: string; request?: number } = {}): Promise<void> {
  if (!useExplorer.getState().snapshot) return;
  showGitSpace();
  const dir = gitHomeDir();
  if (dir) openGitLog(dir);
  if (opts.request !== undefined) {
    setGitTab("requests");
    const n = opts.request;
    await loadMergeRequests(dir);
    // a filter that hides it gives way to All
    const s = useMergeRequests.getState();
    if (s.list && !filterRows(s.list.requests, s.filter, s.list.me).some((r) => r.number === n)) setMrFilter("all");
    pickRequest(n);
    return;
  }
  setGitTab("log");
  if (opts.commit) {
    const c = opts.commit.trim();
    if (await logSettled()) await (FULL_SHA.test(c) ? goToCommit(c.toLowerCase()) : goTo(c));
  }
  focusGitLog();
}
