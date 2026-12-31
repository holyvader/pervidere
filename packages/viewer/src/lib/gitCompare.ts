import type { GitRefBranch, GitRefs, GitRequest } from "@pervidere/schema";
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

/**
 * Whether `older` is an ancestor of `newer`, from the loaded log (newest first, topological order:
 * every commit between the two is loaded when both are). Undefined when the walk leaves the loaded
 * list (a log read under author / text / path filters has gaps).
 */
export function isAncestorIn(commits: readonly { sha: string; parents: readonly string[] }[], index: ReadonlyMap<string, number>, older: string, newer: string): boolean | undefined {
  if (older === newer) return true;
  const stop = index.get(older);
  const from = index.get(newer);
  if (stop === undefined || from === undefined) return undefined;
  if (from > stop) return false;
  const seen = new Set<string>([newer]);
  const todo = [newer];
  let gap = false;
  while (todo.length) {
    const c = commits[index.get(todo.pop()!)!];
    for (const p of c?.parents ?? []) {
      if (p === older) return true;
      if (seen.has(p)) continue;
      seen.add(p);
      const i = index.get(p);
      if (i === undefined) gap = true;
      // below `older` in topological order: not a descendant of it, so no way to it from there
      else if (i < stop) todo.push(p);
    }
  }
  return gap ? undefined : false;
}

/**
 * The changes of a range of commits, `newest` back to `oldest` inclusive: `oldest~1..newest`.
 * Undefined when `oldest` is a root. Two commits not on one line (`related` false: `oldest` isn't
 * an ancestor of `newest`, test report m6) have no such range — `oldest~1..newest` would show
 * `newest`'s line against a commit off it and silently drop `oldest`'s own changes. They get the
 * merge-base form instead, the one "what changed on this branch" uses: `newest`'s changes since the
 * two split (`git diff oldest...newest`), said so in the label and the summary's note.
 */
export function rangeRequest(newest: string, oldest: { sha: string; parents: readonly string[] }, related?: boolean): CompareRequest | undefined {
  if (related === false) return { base: oldest.sha, head: newest, against: "merge-base" };
  if (!oldest.parents.length) return undefined;
  return { base: `${oldest.sha}~1`, head: newest, against: "base" };
}

/** The range action's words: `a^..b`, for two commits not on one line b's changes since they split (m6), unknown: from a to b. */
export function rangeText(newest: string, oldest: string, related?: boolean): string {
  if (related === false) return `Show changes on ${short(newest)} since it split from ${short(oldest)}`;
  // unknown (a filtered log, the server not asked yet or no answer): no claim either way (impl review N5)
  return related ? `Show changes ${short(oldest)}^..${short(newest)}` : `Show changes from ${short(oldest)} to ${short(newest)}`;
}

/** The multi-selection summary's note for two commits not on one line (m6). */
export function unrelatedNote(newest: string, oldest: string): string {
  return `${short(oldest)} isn't an ancestor of ${short(newest)}: the changes shown are ${short(newest)}'s since the two split, without ${short(oldest)}'s own. Compare the two shows every difference between them.`;
}

/** The summary's note when nothing says whether the two are on one line (a filtered log, no server answer, N5). */
export function unknownRelationNote(newest: string, oldest: string): string {
  return `The log is filtered and git didn't say whether ${short(oldest)} is an ancestor of ${short(newest)}: the changes shown are everything from ${short(oldest)}'s parent to ${short(newest)}, which takes in other lines if the two aren't on one. Compare the two shows every difference between them.`;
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

/**
 * What a request is compared with: the branch it goes into, whether that is here or not (its newest
 * commit is read from origin, scanner's diffScan.ts); `base` when the host didn't say which.
 */
export const requestBase = (r: Pick<GitRequest, "baseBranch"> | undefined, base: string): string => (!r?.baseBranch || base === r.baseBranch || base === `origin/${r.baseBranch}` ? base : r.baseBranch);

/** The request form (review threads load with it). */
export function requestForm(r: GitRequest, base: string): CompareRequest {
  return { base: requestBase(r, base), request: r.ref, against: "merge-base", ...(r.title || r.url ? { requestInfo: { title: r.title, author: r.author, url: r.url } } : {}) };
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
export function rangeLabel(newest: string, oldest: string, related?: boolean) {
  return related === false ? `${short(newest)} since it split from ${short(oldest)}` : `From ${short(oldest)} to ${short(newest)}`;
}
