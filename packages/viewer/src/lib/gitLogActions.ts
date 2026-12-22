import type { GitAncestor, GitCommit, GitRefBranch, GitRequest } from "@pervidere/schema";
import { create } from "zustand";
import type { ChangesScope } from "./allChanges.ts";
import { openCompare } from "./compareDialog.ts";
import { branchRequest, checkoutRequest, branchBase, commitLabel, commitRequest, compareTwoRequest, currentRequest, isAncestorIn, rangeLabel, rangeRequest, rangeText, requestForm, requestOf, worktreeRequest } from "./gitCompare.ts";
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

/**
 * The server's answers to "is `older` an ancestor of `newer`" for ranges the loaded log can't tell
 * (a filtered log has gaps, impl review N5), by folder and pair. "unknown": asked, no answer.
 */
export const useRelations = create<Record<string, boolean | "unknown">>(() => ({}));
const relationKey = (d: string, older: string, newer: string) => `${d}\n${older}\n${newer}`;

/**
 * The selected commits, newest first (log order), the oldest one's commit, and whether the two ends
 * are on one line (`related`: the oldest is an ancestor of the newest; from the loaded log, else the
 * server's answer; undefined when unknown).
 */
export function selectionEnds(shas: readonly string[]) {
  const s = useGitLog.getState();
  const order = inLogOrder(s.index, shas);
  const newest = order[0];
  const oldest = order.at(-1);
  let related = newest && oldest ? isAncestorIn(s.commits, s.index, oldest, newest) : undefined;
  if (related === undefined && newest && oldest && s.dir) {
    const known = useRelations.getState()[relationKey(s.dir, oldest, newest)];
    if (typeof known === "boolean") related = known;
  }
  return { order, newest, oldest: oldest ? commitOf(oldest) : undefined, related };
}

/** Whether the selection's ends are known not to be on one line, or not known at all (asked, no answer). */
export function relationUnknown(shas: readonly string[]): boolean {
  const { newest, oldest, related } = selectionEnds(shas);
  const d = dir();
  return related === undefined && !!newest && !!oldest && !!d && useRelations.getState()[relationKey(d, oldest.sha, newest)] === "unknown";
}

/** Asks the server when the loaded log can't tell whether the ends are on one line (once per pair). */
export async function loadRelation(shas: readonly string[]): Promise<boolean | undefined> {
  const { newest, oldest, related } = selectionEnds(shas);
  const d = dir();
  if (related !== undefined || !newest || !oldest || !d) return related;
  const key = relationKey(d, oldest.sha, newest);
  if (useRelations.getState()[key] === "unknown") return undefined;
  let answer: boolean | "unknown" = "unknown";
  try {
    const res = await fetch(`/api/git/ancestor?${new URLSearchParams({ path: d, older: oldest.sha, newer: newest })}`, { cache: "no-store" });
    const body = (await res.json().catch(() => ({}))) as GitAncestor;
    if (res.ok && typeof body.ancestor === "boolean") answer = body.ancestor;
  } catch {
    // no answer: stays unknown
  }
  useRelations.setState({ [key]: answer });
  return typeof answer === "boolean" ? answer : undefined;
}

/**
 * The range action for a selection (menus, the summary): its words, and whether it can run (an
 * oldest root has no parent to start from; two commits not on one line use the merge-base form, m6).
 */
export function rangeAction(shas: readonly string[], suffix = "") {
  const { newest, oldest, related } = selectionEnds(shas);
  const disabled = related !== false && !!oldest && oldest.parents.length === 0;
  const label = newest && oldest ? `${rangeText(newest, oldest.sha, related)}${suffix}` : `Show changes${suffix || " of the range"}`;
  return { label, disabled, related, newest, oldest };
}

/** The changes of the selected range (oldest's parent .. newest; not on one line: newest since they split, m6). */
export async function showRangeChanges(shas: readonly string[]) {
  const d = dir();
  // a filtered log can't tell: the server says which form is honest before the dialog opens (N5)
  await loadRelation(shas);
  if (dir() !== d) return;
  const { newest, oldest, related } = selectionEnds(shas);
  const r = newest && oldest && rangeRequest(newest, oldest, related);
  if (!d || !r || !newest || !oldest) return;
  void openCompare(d, r, { label: rangeLabel(newest, oldest.sha, related) });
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
