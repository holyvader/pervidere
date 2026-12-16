import type { GitCommit, GitRefBranch, GitRequest } from "@rae/schema";
import type { ChangesScope } from "./allChanges.ts";
import { openCompare } from "./compareDialog.ts";
import { branchRequest, checkoutRequest, branchBase, commitLabel, commitRequest, compareTwoRequest, currentRequest, rangeLabel, rangeRequest, requestForm, requestOf, worktreeRequest } from "./gitCompare.ts";
import { useGitLog } from "./gitLog.ts";
import { inLogOrder } from "./gitLogModel.ts";

/*
 * What the Git panel's buttons and menus do with the All changes dialog (spec F8): each builds its
 * request (lib/gitCompare.ts) and opens the existing dialog on the panel's project folder.
 */

const dir = () => useGitLog.getState().dir;
export const commitOf = (sha: string): GitCommit | undefined => {
  const s = useGitLog.getState();
  const i = s.index.get(sha);
  if (i !== undefined) return s.commits[i];
  for (const d of Object.values(s.details)) if ("commit" in d && d.commit?.sha === sha) return d.commit;
  return undefined;
};

/** One commit's changes (against its first parent); `path`: opened at that file. */
export function showCommitChanges(sha: string, path?: string) {
  const c = commitOf(sha);
  const d = dir();
  const r = c && commitRequest(c);
  if (!d || !r) return;
  const scope: ChangesScope | undefined = path ? { kind: "file", path } : undefined;
  void openCompare(d, r, { label: commitLabel(sha, c.subject), ...(scope ? { scope } : {}) });
}

/** The selected commits, newest first (log order), and the oldest one's commit. */
export function selectionEnds(shas: readonly string[]) {
  const order = inLogOrder(useGitLog.getState().index, shas);
  const newest = order[0];
  const oldest = order.at(-1);
  return { order, newest, oldest: oldest ? commitOf(oldest) : undefined };
}

/** The changes of the selected range (oldest's parent .. newest). */
export function showRangeChanges(shas: readonly string[]) {
  const { order, newest, oldest } = selectionEnds(shas);
  const d = dir();
  const r = newest && oldest && rangeRequest(newest, oldest);
  if (!d || !r || !newest || !oldest) return;
  void openCompare(d, r, { label: rangeLabel(newest, oldest.sha, order.length) });
}

/** "Compare the two": the newest selected against the oldest. */
export function compareTwo(shas: readonly string[]) {
  const { newest, oldest } = selectionEnds(shas);
  const d = dir();
  if (!d || !newest || !oldest) return;
  void openCompare(d, compareTwoRequest(newest, oldest.sha), { label: `${oldest.sha.slice(0, 7)}..${newest.slice(0, 7)}` });
}

/** A commit or branch against the working tree. */
export function compareWithWorktree(ref: string) {
  const d = dir();
  if (d) void openCompare(d, worktreeRequest(ref));
}

/** A branch or commit against the checkout (`reverse`: the checkout against it). */
export function compareWithCurrent(ref: string, reverse = false) {
  const d = dir();
  if (d) void openCompare(d, currentRequest(ref, reverse));
}

/** "What changed on this branch" (A9); `withChanges` for the checked-out branch: its uncommitted changes too. */
export function showBranchChanges(b: Pick<GitRefBranch, "name" | "remote" | "sha" | "current">, withChanges?: boolean) {
  const s = useGitLog.getState();
  const d = dir();
  if (!d || !s.refs) return;
  const list = s.requests?.requests;
  if (b.current && withChanges !== undefined) {
    const base = branchBase(s.refs, requestOf(b, list));
    return void openCompare(d, checkoutRequest(base, withChanges));
  }
  const r = branchRequest(b, s.refs, list);
  if (r) void openCompare(d, r);
}

/** "Show #12's changes": the request form (A9), review threads load. */
export function showRequestChanges(r: GitRequest) {
  const s = useGitLog.getState();
  const d = dir();
  if (!d || !s.refs) return;
  void openCompare(d, requestForm(r, branchBase(s.refs, r)));
}
