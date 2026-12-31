import { realpathSync } from "node:fs";
import { join, relative, sep } from "node:path";
import type { Snapshot, SnapshotDiff } from "@pervidere/schema";
import { diffSnapshots } from "./diff.ts";
import { changedFiles, commitInfo, exportCommit, fetchBranch, fetchRequest, forkPoint, GitError, isBranchName, readOnlyGit, repoOf, resolveRef, splitFrom } from "./git.ts";
import { fromRepo, isOutside } from "./repoPath.ts";
import { addTypes, type ScanOptions, scanStructure } from "./scan.ts";

export interface DiffScanOptions extends ScanOptions {
  /** The base: a branch (`main`), tag or sha. Default: the repo's default branch. */
  base?: string;
  /** What's compared: a branch or sha. Default: `HEAD`. */
  head?: string;
  /** What the host CLI said about `request`: kept on the diff's head side. */
  requestInfo?: { title?: string; author?: string; url?: string };
  /** Compare the working tree (the checkout with its uncommitted changes, untracked files included) instead of a commit. */
  worktree?: boolean;
  /** Or a pull / merge request's ref (`refs/pull/12/head`, `refs/merge-requests/3/head`): fetched from origin first. */
  request?: string;
  /** Compare against the merge-base of base and head (default, what a pull / merge request shows), or the base's tip. */
  against?: SnapshotDiff["against"];
  /** Read the base from origin first, and `head` too (a branch there): their newest commits, not the copies in this repository. No `base`: origin's default branch. */
  latest?: boolean;
  /** Where exported commits are kept (default: the OS temp folder). */
  treesDir?: string;
  /** Called with the diff snapshot before the head's type pass (UIs show it right away); the typed one is returned. */
  onStructure?: (snapshot: Snapshot) => void;
}

/**
 * Scans a folder at two commits and returns the head's snapshot with `diff`. Each commit is exported
 * to a folder of its own (`exportCommit`), so the checkout isn't touched. Both sides are compared
 * without types (types would differ only because one side has them); the head then gets its type
 * pass as asked, with the same diff. `rootDir` is the folder asked for; files are read from the
 * exported copies, never the checkout (unless `worktree` asks for it).
 */
export function scanDiff(input: string, opts: DiffScanOptions = {}): Promise<Snapshot> {
  // nothing in here may change the repository: the guard refuses any git command that could
  return readOnlyGit("a comparison", () => diffSnapshot(input, opts));
}

async function diffSnapshot(input: string, opts: DiffScanOptions): Promise<Snapshot> {
  const dir = realpathSync(input);
  const repo = await repoOf(dir);
  if (!repo) throw new GitError(`Not in a git repository: ${dir}`);
  const onOrigin = (name: string) => name.replace(/^origin\//, "");
  const named = opts.base ?? repo.defaultBranch;
  let baseRef = opts.latest && named ? `origin/${onOrigin(named)}` : named;
  if (!baseRef) throw new GitError("No base branch: pass one (no origin/HEAD, main or master)");
  // the checkout is named by its branch (when it's on one)
  const asked = opts.worktree ? "HEAD" : (opts.request ?? opts.head ?? "HEAD");
  const headRef = asked === "HEAD" && repo.branch ? repo.branch : asked;
  opts.onProgress?.(opts.request ? `fetching ${opts.request}` : `resolving ${headRef}`);
  const headSha = opts.request ? await fetchRequest(repo.root, { ref: opts.request }) : opts.latest && opts.head ? await fetchBranch(repo.root, onOrigin(opts.head)) : await resolveRef(repo.root, asked);
  if (opts.latest) opts.onProgress?.(`fetching ${baseRef}`);
  // a request changes what its page on the host lists: since it left its branch as that is on origin now.
  // The copy here may be behind, and what the request took in from the branch since would count as its own
  const newest = opts.request && !opts.latest && isBranchName(onOrigin(baseRef)) ? await fetchBranch(repo.root, onOrigin(baseRef)).catch(() => undefined) : undefined;
  const here = opts.latest ? undefined : await resolveRef(repo.root, baseRef).catch((e: unknown) => {
    if (newest) return undefined;
    // the branch it went into is gone everywhere (a stacked request's): the default branch instead
    if (!opts.request || !repo.defaultBranch || onOrigin(baseRef!) === repo.defaultBranch) throw e;
    baseRef = `origin/${repo.defaultBranch}`;
    return fetchBranch(repo.root, repo.defaultBranch);
  });
  const baseTip = opts.latest ? await fetchBranch(repo.root, onOrigin(baseRef)) : (newest ?? here)!;
  const against = opts.against ?? "merge-base";
  let compared = baseTip;
  if (against === "merge-base") {
    compared = opts.request || opts.latest ? await forkPoint(repo.root, baseTip, headSha) : await splitFrom(repo.root, baseRef, baseTip, headSha);
    // merged by a fast-forward: only an older copy here still tells where it began
    if (compared === headSha && here && here !== baseTip) compared = await forkPoint(repo.root, here, headSha);
  }
  opts.onProgress?.(`diff ${baseRef} (${compared.slice(0, 8)}) → ${headRef} (${headSha.slice(0, 8)})`);
  opts.signal?.throwIfAborted();

  // the scanned folder inside the repo ("" for the repo itself)
  const sub = relative(repo.root, dir).split(sep).join("/");
  const at = (tree: string) => (sub ? join(tree, sub) : tree);
  // the working tree is scanned where it is (it's the checkout); commits from their exported copies
  const [baseTree, headTree, changes, baseInfo, headInfo] = await Promise.all([
    exportCommit(repo.root, compared, opts.treesDir),
    opts.worktree ? Promise.resolve(repo.root) : exportCommit(repo.root, headSha, opts.treesDir),
    // whitespace too, as GitHub and GitLab list them (GIT-7); no element counts as changed by it
    changedFiles(repo.root, compared, opts.worktree ? undefined : headSha, { whitespace: true }),
    commitInfo(repo.root, baseTip),
    commitInfo(repo.root, headSha),
  ]);
  opts.signal?.throwIfAborted();

  const { base: _b, head: _h, request: _r, requestInfo, worktree: _w, against: _a, latest: _l, treesDir: _t, onStructure, ...scanOpts } = opts;
  // progress counts follow the head's scan (the one the UI waits on)
  const base = await scanStructure(at(baseTree), { ...scanOpts, analysisRoot: baseTree, types: false, onCount: undefined });
  const head = await scanStructure(at(headTree), { ...scanOpts, analysisRoot: opts.worktree ? opts.analysisRoot : headTree, types: false });

  // changed files as the scanned folder names them; the rest of the repository's apart (GIT-8)
  const listed = changes.map(({ untracked: _u, ...f }) => ({ ...f, path: fromRepo(sub, f.path), ...(f.from ? { from: fromRepo(sub, f.from) } : {}) }));
  const files = listed.filter((f) => !isOutside(f.path));
  const outside = listed.filter((f) => isOutside(f.path));

  const sides = {
    base: { ref: baseRef, sha: baseTip, subject: baseInfo.subject },
    head: {
      ref: headRef,
      sha: headSha,
      subject: opts.worktree ? "uncommitted changes" : headInfo.subject,
      ...(opts.worktree ? { worktree: true } : {}),
      ...(requestOf(opts.request, requestInfo) ?? {}),
    },
    against,
    compared,
  };
  const diff = diffSnapshots(base.snapshot, head.snapshot, files, sides);

  // paths stay the exported copy's (what the head has), even when the head is the checked-out
  // commit: a comparison never reads (or opens) the checkout's files, uncommitted edits and all
  const finish = (s: Snapshot, d: SnapshotDiff): Snapshot => ({ ...s, rootDir: dir, diff: outside.length ? { ...d, outside } : d });
  const structure = finish(head.snapshot, diff);
  onStructure?.(structure);
  if (opts.types === false) return structure;
  // both sides typed (the base too: inferred types — return types without an annotation — can then
  // be compared); what changed is decided by source hashes, so only `before` / `removed` gain types
  const [typedHead, typedBase] = await Promise.all([
    addTypes(head, scanOpts),
    addTypes(base, { ...scanOpts, onCount: undefined, onProgress: undefined }).catch(() => base.snapshot),
  ]);
  return finish(typedHead, diffSnapshots(typedBase, typedHead, files, sides));
}

/** A request ref as the diff's `head.request`: its number and host, with the CLI's title, author, link. */
function requestOf(ref: string | undefined, info: DiffScanOptions["requestInfo"]): { request: NonNullable<SnapshotDiff["head"]["request"]> } | undefined {
  const m = ref?.match(/^refs\/(pull|merge-requests)\/(\d+)\/head$/);
  if (!m) return undefined;
  return { request: { number: Number(m[2]), provider: m[1] === "pull" ? "github" : "gitlab", ...info } };
}
