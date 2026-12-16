import type { GitRefBranch, GitRefs, GitRequest } from "@rae/schema";
import { baseBranchOf } from "./branches.ts";
import type { CompareRequest } from "./compareDialog.ts";

/*
 * "Show in All changes" for what the Git panel points at (spec F8): the CompareRequest each action
 * sends to the existing All changes dialog (`openCompare`). Pure; tested in test/gitCompare.test.ts.
 * The server's ref rules accept a sha and `name~N` (gitApi.ts `isSafeRef`).
 */

const short = (sha: string) => sha.slice(0, 7);

/** Why a commit's changes can't be shown (the root commit), else undefined. */
export const ROOT_REASON = "The first commit has nothing to compare with";

/** A commit's changes: against its first parent (a merge: what it brought in). Undefined for a root. */
export function commitRequest(c: { sha: string; parents: readonly string[] }): CompareRequest | undefined {
  if (!c.parents.length) return undefined;
  return { base: `${c.sha}~1`, head: c.sha, against: "base" };
}

/** The changes of a range of commits, `newest` back to `oldest` inclusive. Undefined when `oldest` is a root. */
export function rangeRequest(newest: string, oldest: { sha: string; parents: readonly string[] }): CompareRequest | undefined {
  if (!oldest.parents.length) return undefined;
  return { base: `${oldest.sha}~1`, head: newest, against: "base" };
}

/** "Compare the two": the newer against the older. */
export const compareTwoRequest = (newer: string, older: string): CompareRequest => ({ base: older, head: newer, against: "base" });

/** A commit or branch against the working tree. */
export const worktreeRequest = (base: string): CompareRequest => ({ base, worktree: true, against: "base" });

/** A branch or commit against the checkout (`reverse`: the checkout against it). */
export const currentRequest = (ref: string, reverse = false): CompareRequest => (reverse ? { base: "HEAD", head: ref, against: "base" } : { base: ref, head: "HEAD", against: "base" });

/** Branch names as the Compare list knows them (local, then remote `origin/x`). */
export const branchNames = (refs: Pick<GitRefs, "local" | "remote">) => [...refs.local.map((b) => b.name), ...refs.remote.map((b) => b.name)];

/** The base of "what changed on this branch": the request's target when it's here, else the default branch. */
export function branchBase(refs: Pick<GitRefs, "local" | "remote" | "repo">, request?: Pick<GitRequest, "baseBranch">): string {
  const names = branchNames(refs);
  const into = request?.baseBranch && [request.baseBranch, `origin/${request.baseBranch}`].find((n) => names.includes(n));
  return into || baseBranchOf(names, refs.repo);
}

/** The open request whose head is this branch (by its name, local or `origin/…`), if any. */
export function requestOf(branch: { name: string; remote?: boolean }, requests: readonly GitRequest[] | undefined): GitRequest | undefined {
  if (!requests?.length) return undefined;
  const own = branch.remote ? branch.name.slice(branch.name.indexOf("/") + 1) : branch.name;
  return requests.find((r) => r.headBranch === own && r.state !== "closed" && r.state !== "merged") ?? requests.find((r) => r.headBranch === own);
}

/** The request form (review threads load with it). */
export function requestForm(r: GitRequest, base: string): CompareRequest {
  return { base, request: r.ref, against: "merge-base", ...(r.title || r.url ? { requestInfo: { title: r.title, author: r.author, url: r.url } } : {}) };
}

/**
 * "What changed on this branch" (A9): the branch against where it left its base. The request form
 * when the branch's tip is the request's head (so review threads load); the branch form when they
 * differ (it would hide unpushed commits). The base branch itself has none (undefined).
 */
export function branchRequest(branch: Pick<GitRefBranch, "name" | "remote" | "sha">, refs: Pick<GitRefs, "local" | "remote" | "repo">, requests?: readonly GitRequest[]): CompareRequest | undefined {
  const r = requestOf(branch, requests);
  const base = branchBase(refs, r);
  if (!base || base === branch.name) return undefined;
  if (r && r.sha && branch.sha && r.sha === branch.sha) return requestForm(r, base);
  return { base, head: branch.name, against: "merge-base" };
}

/** The checked-out branch with uncommitted changes: its commits only (`HEAD`), or with the changes (`worktree`). */
export function checkoutRequest(base: string, withChanges: boolean): CompareRequest {
  return withChanges ? { base, worktree: true, against: "merge-base" } : { base, head: "HEAD", against: "merge-base" };
}

/** The dialog's title for what the panel opened (`requestLabel`'s commit / range forms). */
export function commitLabel(sha: string, subject?: string) {
  return [short(sha), subject].filter(Boolean).join(" ");
}
/**
 * "From 1a2b3c4 to 9f8e7d6": the diff `oldest^..newest` takes in every commit between them, other
 * lanes' too, so the selection's row count would mislabel it (code review N6).
 */
export function rangeLabel(newest: string, oldest: string) {
  return `From ${short(oldest)} to ${short(newest)}`;
}
