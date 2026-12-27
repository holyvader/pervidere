import { createHash, randomBytes, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import type { ThreadRecord } from "@pervidere/schema";
import { APP_BRANCH, APP_ID, isAppBranch, LEGACY_APP_ID, LEGACY_TMP, THREAD_MARKERS } from "@pervidere/schema/legacy";
import { LOCAL_FILES, stopRunsIn } from "./branchRun.ts";
import { git, isBranchName } from "./git.ts";
import { withRepoLock } from "./repoLock.ts";
import { worktreeCommit } from "./sessionDiff.ts";
import { FORK_OPEN_TEXT, forkStarting, forksRequest, openForkOf } from "./forks.ts";

export type { ThreadRecord };

/*
 * Claude threads (both servers call `threadsRequest`). Main is the project's own folder; an isolated
 * thread works in a linked git worktree on its own `pervidere/<slug>-<id6>` branch, in the app's data:
 *
 *   <threadsRoot>/<repoHash>/<id>/tree/         the worktree (nothing of ours inside it)
 *   <threadsRoot>/<repoHash>/<id>/.pervidere-thread   the marker, beside it
 *   <dataDir>/thread-records/<rootHash>.json    the project's records (outside threadsRoot)
 *
 * threadsRoot belongs to one data folder (desktop: <dataDir>/threads, dev: <tmp>/pervidere-threads/<hash of
 * dataDir>) and each marker names its data folder: a server only ever removes trees it holds a marker
 * and a record for (S1).
 *
 * Git writes only that branch and worktree: hooks off, never `-B`, `git worktree remove` only (never
 * prune), ref updates as compare-and-swap, nothing removed outside threadsRoot or without the marker.
 */

export interface ThreadsCtx {
  threadsRoot: string;
  /** The app's data folder (the thread records). */
  dataDir: string;
  /** A turn runs in that thread / anywhere in that folder (both refuse to finish). */
  running?: (root: string, thread: string) => boolean;
  workingIn?: (dir: string) => boolean;
  /** The folders a thread may be made on: the projects the app has read (its snapshot index). */
  knownRoot?: (dir: string) => boolean;
  /** Where the app's own worktrees go (Start work, New worktree…: worktrees.ts). */
  worktreesRoot?: string;
}

export const MAX_THREADS = 12;
/** Copies of flow runs that wait for an answer (take, keep or discard), and the runs kept in the records. */
export const MAX_FLOW_COPIES = 12;
const FLOW_RUNS_KEPT = 50;
export const THREAD_ID = /^[a-z0-9]{4,32}$/;
const MARKER = THREAD_MARKERS[0];
export const NOHOOKS = ["-c", "core.hooksPath=/dev/null"];
/** `git apply` that the user's `apply.whitespace` (error, fix…) never changes or refuses (code review S2). */
export const APPLY = [...NOHOOKS, "-c", "apply.whitespace=nowarn", "apply"];

/**
 * The patch from `a` to `b`, made with plumbing and every prefix and colour spelled out, so no user config
 * (diff.noprefix, diff.mnemonicPrefix, color.diff=always, diff.external, diff.renames) changes it (S2).
 */
export const patchBetween = (repo: string, a: string, b: string) => git(repo, ["-c", "color.ui=never", "diff-tree", "-r", "-p", "--binary", "--full-index", "--no-color", "--no-ext-diff", "--no-renames", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", a, b], undefined, 300_000);

/**
 * A worktree's work as a commit: its HEAD, or a commit on it holding what is left uncommitted. Always
 * captured and compared by tree, never by `git status`, which `status.showUntrackedFiles=no` blinds to new
 * files (code review B1).
 */
export async function captureTree(tree: string, message: string): Promise<{ head: string; result: string }> {
  const head = (await git(tree, ["rev-parse", "HEAD"])).trim();
  const sha = await worktreeCommit(tree, message);
  const same = (await git(tree, ["rev-parse", `${sha}^{tree}`])).trim() === (await git(tree, ["rev-parse", `${head}^{tree}`])).trim();
  return { head, result: same ? head : sha };
}
export const MARKER_NAME = MARKER;

/** A dev server's own temp folder; one of the app's old name that still holds trees stays in use. */
const devRoot = (kind: "threads" | "worktrees", dataDir: string) => {
  const id = hash20(real(dataDir));
  const old = join(tmpdir(), LEGACY_TMP[kind], id);
  return existsSync(old) && readdirSync(old).length ? old : join(tmpdir(), `pervidere-${kind}`, id);
};
/**
 * Where thread worktrees go: PERVIDERE_THREADS_DIR, else the app's data (desktop) or, in dev, a folder of the
 * temp folder of that data folder's own (never shared by two dev servers with different records: S1).
 */
/** Where the app's worktrees go (worktrees.ts): PERVIDERE_WORKTREES_DIR, else the app's data (desktop) or a temp folder of that data folder's own (dev). */
export const worktreesRootFor = (dataDir: string, desktop: boolean, env = process.env) => env.PERVIDERE_WORKTREES_DIR || (desktop ? join(dataDir, "worktrees") : devRoot("worktrees", dataDir));
export const threadsRootFor = (dataDir: string, desktop: boolean, env = process.env) => env.PERVIDERE_THREADS_DIR || (desktop ? join(dataDir, "threads") : devRoot("threads", dataDir));

export const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};
export const hash20 = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 20);
/** Whether `rel` (a `relative()` result) stays inside: a parent segment, not a name like `..foo`, leaves. */
export const relInside = (rel: string) => rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !rel.startsWith("../") && !isAbsolute(rel));
const inside = (root: string, p: string) => relInside(relative(root, p));
export const isInside = (root: string, p: string) => inside(real(root), real(p));

/** Whether `dir` is the root of a project in the snapshot index (`ThreadsCtx.knownRoot` for both servers). */
export const isIndexedRoot = (entries: readonly object[], dir: string) => {
  const d = real(dir);
  return entries.some((e) => {
    const r = (e as { rootDir?: unknown }).rootDir;
    return typeof r === "string" && real(r) === d;
  });
};
/** Whether `dir` is a project open in the app, or the folder of one of its threads (its own worktree). */
export const isProjectOrThread = (entries: readonly object[], ctx: ThreadsCtx, dir: string) => {
  if (isIndexedRoot(entries, dir)) return true;
  const at = resolveThread(ctx, dir);
  const rec = at && findThread(ctx, at.rootDir, at.id);
  return !!rec?.isolated && !rec.archived && !!rec.dir && real(rec.dir) === real(dir) && isIndexedRoot(entries, at!.rootDir);
};
/** The only branches a thread's worktree is on, and the only ones Apply / Discard ever delete. */
export const isThreadBranch = (b: unknown): b is string => typeof b === "string" && isAppBranch(b) && isBranchName(b);

/** No symlink from `root` down to `p` (each existing level checked with lstat). */
export function noSymlinks(root: string, p: string): boolean {
  const rel = relative(root, p);
  if (rel.startsWith("..") || isAbsolute(rel)) return false;
  let cur = root;
  for (const part of ["", ...rel.split(sep).filter(Boolean)]) {
    cur = part ? join(cur, part) : cur;
    try {
      if (lstatSync(cur).isSymbolicLink()) return false;
    } catch {
      return true; // the rest doesn't exist yet
    }
  }
  return true;
}

// ── Records: one file per project, read-modify-write under a lock, written whole then renamed ─────

const recordsFile = (ctx: ThreadsCtx, root: string) => join(ctx.dataDir, "thread-records", `${hash20(real(root))}.json`);
export function readRecords(ctx: ThreadsCtx, root: string): ThreadRecord[] {
  try {
    const v = JSON.parse(readFileSync(recordsFile(ctx, root), "utf8")) as { threads?: ThreadRecord[] };
    return Array.isArray(v.threads) ? v.threads : [];
  } catch {
    return [];
  }
}
const locks = new Map<string, Promise<unknown>>();
export function withRecords<T>(ctx: ThreadsCtx, root: string, fn: (list: ThreadRecord[]) => T | Promise<T>): Promise<T> {
  const file = recordsFile(ctx, root);
  const run = (locks.get(file) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const list = readRecords(ctx, root);
    const out = await fn(list);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify({ rootDir: real(root), threads: list }));
    renameSync(`${file}.tmp`, file);
    return out;
  });
  locks.set(file, run);
  void run.finally(() => locks.get(file) === run && locks.delete(file)).catch(() => {});
  return run;
}

const mainOf = (root: string): ThreadRecord => ({ id: "main", rootDir: root, title: "Main", createdAt: "", isolated: false });

/** A thread of a project (Main included), or undefined. */
export function findThread(ctx: ThreadsCtx, root: string, id: string): ThreadRecord | undefined {
  if (id === "main") return mainOf(real(root));
  return readRecords(ctx, root).find((t) => t.id === id);
}

export interface Marker {
  /** The data folder whose records the thread is in (S1): only that server's sweep may remove it. */
  dataDir?: string;
  commonDir: string;
  repo: string;
  rootDir: string;
  branch: string;
  base: string;
  id: string;
  /** A parallel step's own copy (forks.ts): the fork's id and the lane. Never a thread (A11). */
  fork?: string;
  lane?: string;
}
export const readMarker = (folder: string): Marker | undefined => {
  for (const name of THREAD_MARKERS) {
    try {
      return JSON.parse(readFileSync(join(folder, name), "utf8")) as Marker;
    } catch {
      /* the next name, else no marker */
    }
  }
  return undefined;
};

/** Whether a marker names this data folder, or the one it was copied from under the app's old name (packages/desktop/legacy.cjs). */
export const isOwnMarker = (ctx: ThreadsCtx, m: Marker) => {
  const dir = real(ctx.dataDir);
  return m.dataDir === dir || (basename(dir) === APP_ID && m.dataDir === join(dirname(dir), LEGACY_APP_ID));
};

/** A path inside a thread's worktree → its project and thread (A9); anything else: undefined. */
export function resolveThread(ctx: ThreadsCtx, path: string): { rootDir: string; id: string } | undefined {
  const root = real(ctx.threadsRoot);
  const p = real(path);
  if (!inside(root, p) || p === root) return undefined;
  const parts = relative(root, p).split(sep);
  if (parts.length < 3 || parts[2] !== "tree" || !THREAD_ID.test(parts[1]!)) return undefined;
  const m = readMarker(join(root, parts[0]!, parts[1]!));
  return m && m.id === parts[1] && !m.fork ? { rootDir: m.rootDir, id: m.id } : undefined;
}

/** A path inside a parallel step's own copy → its marker (A11); anything else: undefined. */
export function resolveLaneTree(ctx: ThreadsCtx, path: string): Marker | undefined {
  const root = real(ctx.threadsRoot);
  const p = real(path);
  if (!inside(root, p) || p === root) return undefined;
  const parts = relative(root, p).split(sep);
  if (parts.length < 3 || parts[2] !== "tree" || !THREAD_ID.test(parts[1]!)) return undefined;
  const m = readMarker(join(root, parts[0]!, parts[1]!));
  return m && m.id === parts[1] && m.fork ? m : undefined;
}

// ── Create ──────────────────────────────────────────────────────────────────────────────────────

export const newId = () => [...randomBytes(12)].map((b) => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join("");
export const slugOf = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/, "") || "thread";
export const validTitle = (t: unknown): t is string => typeof t === "string" && t.trim().length >= 1 && t.length <= 120 && ![...t].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export async function createThread(ctx: ThreadsCtx, path: string, title: string, isolated: boolean, flow = false, uncommitted = false): Promise<ThreadRecord> {
  if (!validTitle(title)) throw new HttpError(400, "title must be 1–120 characters without control characters");
  const rootDir = real(path);
  if (!existsSync(rootDir) || !statSync(rootDir).isDirectory()) throw new HttpError(400, `Not a folder: ${path}`);
  if (resolveThread(ctx, rootDir)) throw new HttpError(400, "A thread's own folder can't have threads of its own");
  if (resolveLaneTree(ctx, rootDir)) throw new HttpError(400, "This folder is a parallel step's own copy");
  if (ctx.knownRoot && !ctx.knownRoot(rootDir)) throw new HttpError(400, `Not a project the app has read: ${path}`);
  // a flow's runs have a limit of their own: only the copies that wait for the user count
  const full = (l: ThreadRecord[]) => (flow ? isolated && l.filter((t) => t.flow && t.isolated && !t.archived).length >= MAX_FLOW_COPIES : l.filter((t) => !t.archived && !t.flow).length >= MAX_THREADS);
  const limit = () => new HttpError(409, flow ? `${MAX_FLOW_COPIES} runs of flows wait with changes in their own copies: take or discard some first` : `At most ${MAX_THREADS} threads per project: finish one first`);
  /** The oldest runs with nothing left to decide leave the records. */
  const prune = (l: ThreadRecord[]) => {
    const over = flow ? l.filter((t) => t.flow && (!t.isolated || (t.archived && t.archived !== "lost"))).slice(0, -FLOW_RUNS_KEPT) : [];
    for (const t of over) l.splice(l.indexOf(t), 1);
  };
  if (full(readRecords(ctx, rootDir))) throw limit();
  const createdAt = new Date().toISOString();
  if (!isolated) {
    const rec: ThreadRecord = { id: newId(), rootDir, title: title.trim(), createdAt, isolated: false, ...(flow ? { flow: true as const } : {}) };
    await withRecords(ctx, rootDir, (l) => {
      if (full(l)) throw limit();
      l.push(rec);
      prune(l);
    });
    return rec;
  }
  let repo: string;
  let commonDir: string;
  let base: string;
  try {
    repo = real((await git(rootDir, ["rev-parse", "--show-toplevel"])).trim());
    const common = (await git(repo, ["rev-parse", "--git-common-dir"])).trim();
    commonDir = real(isAbsolute(common) ? common : join(repo, common));
    base = (await git(repo, ["rev-parse", "--verify", "HEAD"])).trim();
  } catch {
    throw new HttpError(400, "This project isn't in git (or has no commit yet), so its threads share the working tree");
  }
  // a flow after an assistant's work: its copy begins with the project as it is, new files too (nothing in the checkout moves)
  if (flow && uncommitted) {
    const now = await worktreeCommit(repo, "What wasn't committed when the flow started");
    if ((await git(repo, ["rev-parse", `${now}^{tree}`])).trim() !== (await git(repo, ["rev-parse", `${base}^{tree}`])).trim()) base = now;
  }
  mkdirSync(ctx.threadsRoot, { recursive: true });
  const troot = real(ctx.threadsRoot);
  const group = join(troot, hash20(repo));
  if (!noSymlinks(troot, group)) throw new HttpError(400, "Refused: a symlink in the threads folder");
  for (let attempt = 0; ; attempt++) {
    const id = newId();
    const branch = `${APP_BRANCH}${slugOf(title)}-${id.slice(0, 6)}`;
    if (!isBranchName(branch)) throw new HttpError(400, "The title doesn't make a branch name");
    const folder = join(group, id);
    const tree = join(folder, "tree");
    if (existsSync(folder) || !noSymlinks(troot, folder)) throw new HttpError(409, "That thread folder already exists");
    const taken = await git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).then(() => true, () => false);
    if (taken) {
      if (attempt) throw new HttpError(409, "A branch with this name already exists. Try another title.");
      continue;
    }
    mkdirSync(folder, { recursive: true });
    const marker: Marker = { dataDir: real(ctx.dataDir), commonDir, repo, rootDir, branch, base, id };
    writeFileSync(join(folder, MARKER), JSON.stringify(marker));
    try {
      await git(repo, [...NOHOOKS, "worktree", "add", "-b", branch, tree, base], undefined, 300_000);
      await git(repo, [...NOHOOKS, "worktree", "lock", "--reason", `Pervidere thread ${id}`, tree]);
    } catch (e) {
      rmSync(folder, { recursive: true, force: true });
      throw new HttpError(400, `Couldn't create the thread: ${(e as Error).message}`);
    }
    // the project's local files a dev server needs (ignored by git): regular files only, never a link
    const sub = relative(repo, rootDir);
    const dir = join(tree, sub);
    for (const f of LOCAL_FILES) {
      try {
        if (!existsSync(join(dir, f)) && lstatSync(join(rootDir, f)).isFile()) copyFileSync(join(rootDir, f), join(dir, f));
      } catch {
        /* not there */
      }
    }
    const rec: ThreadRecord = { id, rootDir, title: title.trim(), createdAt, isolated: true, dir, tree, branch, base, tip: base, ...(flow ? { flow: true as const } : {}) };
    await withRecords(ctx, rootDir, (l) => {
      if (full(l)) throw limit();
      l.push(rec);
      prune(l);
    }).catch(async (e) => {
      await removeTree(ctx, folder).catch(() => false);
      await git(repo, [...NOHOOKS, "update-ref", "-d", `refs/heads/${branch}`, base]).catch(() => {});
      throw e;
    });
    return rec;
  }
}

// ── Finish and remove ───────────────────────────────────────────────────────────────────────────

/** Whether git lists `tree` as a worktree of the repo at `commonDir` (real paths on both sides: A30). */
export async function listedWorktrees(repo: string): Promise<{ path: string; branch?: string }[] | undefined> {
  try {
    const out = await git(repo, ["worktree", "list", "--porcelain"]);
    return out
      .split("\n\n")
      .map((b) => ({ path: real(/^worktree (.+)$/m.exec(b)?.[1] ?? ""), branch: /^branch refs\/heads\/(.+)$/m.exec(b)?.[1] }))
      .filter((w) => w.path);
  } catch {
    return undefined;
  }
}

/** Whether `tree` is still a git working tree of its own (its `.git` there and git resolving it to this folder). */
export async function isWorkingTree(tree: string): Promise<boolean> {
  if (!existsSync(join(tree, ".git"))) return false;
  try {
    return real((await git(tree, ["rev-parse", "--show-toplevel"])).trim()) === real(tree);
  } catch {
    return false;
  }
}

/**
 * Removes a thread's tree, only under the sweep's rules (A14): inside threadsRoot, no symlink on the
 * way, the marker beside it; through `git worktree remove` when the repo lists it, else (repo gone,
 * not listed) only that marked tree is deleted.
 */
export async function removeTree(ctx: ThreadsCtx, folder: string): Promise<boolean> {
  const troot = real(ctx.threadsRoot);
  const f = real(folder);
  if (!inside(troot, f) || f === troot || !noSymlinks(troot, join(f, "tree"))) return false;
  const m = readMarker(f);
  if (!m) return false;
  const tree = join(f, "tree");
  const listed = existsSync(m.repo) ? await listedWorktrees(m.repo) : undefined;
  if (listed?.some((w) => w.path === real(tree))) {
    await git(m.repo, [...NOHOOKS, "worktree", "unlock", tree]).catch(() => {});
    try {
      await git(m.repo, [...NOHOOKS, "worktree", "remove", "--force", tree]);
    } catch (e) {
      // git refuses a listed tree whose `.git` file is gone ("validation failed"), at every try, the
      // start-up sweep's too: such a tree holds no git state of its own, so its folder goes and git
      // forgets it (impl review SF2). A tree that is still a working tree keeps git's refusal.
      if (await isWorkingTree(tree)) throw e;
      rmSync(tree, { recursive: true, force: true });
      await git(m.repo, [...NOHOOKS, "worktree", "prune"]).catch(() => {});
    }
  } else rmSync(tree, { recursive: true, force: true });
  for (const name of THREAD_MARKERS) rmSync(join(f, name), { force: true });
  try {
    if (!readdirSync(f).length) rmSync(f, { recursive: true });
  } catch {
    /* gone */
  }
  return true;
}

/** The files a failed `git apply --check` names (its "patch failed: f:3" / "error: f: …" lines). */
export const applyConflicts = (msg: string) => [...new Set([...msg.matchAll(/(?:patch failed|error): ([^:\n]+?)(?::\d+)?(?::|$)/gm)].map((x) => x[1]!.trim()).filter((x) => !x.startsWith("patch")))];

/** Threads being finished (`<root>\n<id>`): one finish at a time, and no turn meanwhile (S2). */
const finishing = new Set<string>();
export const isFinishing = (root: string, id: string) => finishing.has(`${real(root)}\n${id}`);
/** Some thread of the project at `root` (or of a project inside it, or containing it) is being finished. */
export const finishingIn = (root: string) => {
  const r = real(root);
  return [...finishing].some((k) => {
    const at = k.slice(0, k.lastIndexOf("\n"));
    return at === r || at.startsWith(`${r}/`) || r.startsWith(`${at}/`);
  });
};
/** Tests: mark a thread as being finished (or not). */
export const markFinishing = (root: string, id: string, on: boolean) => void (on ? finishing.add(`${real(root)}\n${id}`) : finishing.delete(`${real(root)}\n${id}`));

/** Apply (as uncommitted changes in the checkout), Keep as branch, or Discard (A13, A26). `tidy`: Discard, but only a copy nothing was changed in; else it stays (`kept`). */
export async function finishThread(ctx: ThreadsCtx, path: string, id: string, action: "apply" | "keep" | "discard" | "tidy"): Promise<{ ok: true; note?: string; kept?: true }> {
  const root = real(path);
  const k = `${root}\n${id}`;
  if (finishing.has(k)) throw new HttpError(409, "This thread is being finished already");
  // the check and the mark in one step (no await between): a turn's resolveTurn sees it from here on
  if (ctx.running?.(root, id)) throw new HttpError(409, "Claude is working in this thread: stop it first");
  if (openForkOf(ctx, root, id)) throw new HttpError(409, FORK_OPEN_TEXT);
  finishing.add(k);
  try {
    // a flow's own commit step isn't a turn: what is committed in its copy is the run's
    if (readRecords(ctx, root).find((t) => t.id === id)?.flow) await updateTip(ctx, root, id);
    if (action === "tidy") {
      const rec = readRecords(ctx, root).find((t) => t.id === id);
      if (!rec?.tree || !rec.base || !existsSync(rec.tree)) return { ok: true, kept: true };
      const { head, result } = await captureTree(rec.tree, rec.title);
      if (head !== rec.base || result !== head) return { ok: true, kept: true };
      return await finishOnce(ctx, root, id, "discard");
    }
    return await finishOnce(ctx, root, id, action);
  } finally {
    finishing.delete(k);
  }
}

async function finishOnce(ctx: ThreadsCtx, root: string, id: string, action: "apply" | "keep" | "discard"): Promise<{ ok: true; note?: string }> {
  const rec = readRecords(ctx, root).find((t) => t.id === id);
  if (!rec || !rec.isolated || !rec.tree || !rec.branch || !rec.dir) throw new HttpError(404, "No such isolated thread in this project");
  if (rec.archived && rec.archived !== "lost") throw new HttpError(409, "That thread is finished already");
  // before the first await: a fork of this thread's folder being made now has no record yet (code review S3)
  if (forkStarting(rec.dir)) throw new HttpError(409, "Parallel steps are starting in this thread: try again");
  if (ctx.running?.(root, id)) throw new HttpError(409, "Claude is working in this thread: stop it first");
  if (action === "apply" && ctx.workingIn?.(root)) throw new HttpError(409, "Claude is working in your project: wait for it before applying");
  const folder = dirname(rec.tree);
  const m = readMarker(folder);
  if (!m || m.id !== id) throw new HttpError(409, "The thread's folder isn't ours any more: nothing was touched");
  // the branch is the one the app made, as the marker beside the tree says, and always a pervidere/ one:
  // an altered record never gets another branch moved or deleted
  if (!isThreadBranch(m.branch) || m.branch !== rec.branch) throw new HttpError(409, "The thread's branch isn't one the app made: nothing was touched");
  const branch = m.branch;
  const lost = !existsSync(rec.tree);
  let note: string | undefined;
  if (!lost) await stopRunsIn(real(rec.tree));
  // capture: the tree as a commit (no ref moved, no hook), its parent the tree's HEAD (A26)
  let head = rec.tip ?? rec.base!;
  let result = head;
  if (!lost) ({ head, result } = await captureTree(rec.tree, rec.title));
  if (action === "apply") {
    if (lost) throw new HttpError(409, "The thread's folder is missing: nothing to apply");
    // one write at a time in the checkout: never in the middle of the Git panel's switch (code review S7)
    note = await withRepoLock(m.repo, () => applyPatch(ctx, m.repo, id, rec.base!, result));
  }
  // moved since the app last saw it (a commit made in the tree after a turn, an update-ref): left as it is
  if (action === "keep" && !lost && head !== (rec.tip ?? rec.base)) throw new HttpError(409, `${branch} moved: kept as it is`);
  if (action === "keep" && !lost && result !== head) {
    try {
      await git(m.repo, [...NOHOOKS, "update-ref", `refs/heads/${branch}`, result, head]);
    } catch {
      throw new HttpError(409, `${branch} moved: kept as it is`);
    }
  }
  // from here the action has taken effect: the thread is archived whatever the clean-up says (S2)
  const archive = () =>
    withRecords(ctx, root, (l) => {
      const r = l.find((t) => t.id === id);
      if (r) r.archived = action === "apply" ? "applied" : action === "keep" ? "kept" : "discarded";
    });
  const cleanUp = async () => {
    if (!lost) await removeTree(ctx, folder);
    else await removeTree(ctx, folder).catch(() => false);
    if (action === "keep") return;
    // the branch goes only if it is where the app left it and no other worktree has it (A13, A26)
    const tip = (await git(m.repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).catch(() => "")).trim();
    const elsewhere = (await listedWorktrees(m.repo))?.some((w) => w.branch === branch);
    if (tip && tip === rec.tip && (lost || tip === head) && !elsewhere) await git(m.repo, [...NOHOOKS, "update-ref", "-d", `refs/heads/${branch}`, tip]);
    else if (tip) note = `${branch} has commits the thread didn't make: kept as it is`;
  };
  if (action !== "discard") await archive();
  try {
    await cleanUp();
  } catch (e) {
    if (action === "discard") await archive();
    return { ok: true, note: `${note ? `${note}. ` : ""}Its folder couldn't be removed (${(e as Error).message.split("\n")[0]}): it goes at the next start` };
  }
  if (action === "discard") await archive();
  return { ok: true, ...(note ? { note } : {}) };
}

/** A thread's changes as uncommitted changes in the checkout (checked first, nothing half applied); a note when there's nothing. */
async function applyPatch(ctx: ThreadsCtx, repo: string, id: string, base: string, result: string): Promise<string | undefined> {
  // by tree: a commit and its revert change nothing, and an empty patch never applies (code review S1)
  if ((await git(repo, ["rev-parse", `${result}^{tree}`])).trim() === (await git(repo, ["rev-parse", `${base}^{tree}`])).trim()) return "Nothing to apply: the thread changed nothing";
  const patch = join(ctx.dataDir, `thread-${id}-${randomUUID()}.patch`);
  mkdirSync(ctx.dataDir, { recursive: true });
  writeFileSync(patch, await patchBetween(repo, base, result));
  try {
    try {
      await git(repo, [...APPLY, "--check", patch]);
    } catch (e) {
      const msg = (e as Error).message;
      const conflicts = applyConflicts(msg);
      throw new HttpError(409, "These files didn't apply: keep the thread as a branch instead?", { conflicts });
    }
    await git(repo, [...APPLY, patch]);
  } finally {
    rmSync(patch, { force: true });
  }
  return undefined;
}

/** After each of an isolated thread's turns: its tip is the tree's HEAD (Claude's own commits are the thread's: A26). */
export async function updateTip(ctx: ThreadsCtx, root: string, id: string): Promise<void> {
  const rec = readRecords(ctx, root).find((t) => t.id === id);
  if (!rec?.tree || !existsSync(rec.tree)) return;
  const head = (await git(rec.tree, ["rev-parse", "HEAD"]).catch(() => "")).trim();
  if (head && head !== rec.tip)
    await withRecords(ctx, root, (l) => {
      const r = l.find((t) => t.id === id);
      if (r) r.tip = head;
    });
}

/**
 * On start: marked folders with no live record are removed (through git), marker-less ones are
 * never touched, records whose tree is gone become `lost`.
 */
export async function sweepThreads(ctx: ThreadsCtx): Promise<{ removed: string[]; lost: string[] }> {
  const out = { removed: [] as string[], lost: [] as string[] };
  const troot = ctx.threadsRoot;
  if (!existsSync(troot)) return out;
  for (const group of readdirSync(troot)) {
    const g = join(troot, group);
    if (!noSymlinks(real(troot), g) || !statSync(g).isDirectory()) continue;
    for (const id of readdirSync(g)) {
      const folder = join(g, id);
      const m = readMarker(folder);
      if (!m || m.id !== id) continue;
      // only a tree of this data folder's, finished in its records (a finish whose clean-up failed):
      // another server's tree, or one being created (its record not written yet), is never touched (S1, N11)
      if (!isOwnMarker(ctx, m)) continue;
      const rec = readRecords(ctx, m.rootDir).find((t) => t.id === id);
      if (!rec?.archived || rec.archived === "lost") continue;
      if (await removeTree(ctx, folder).catch(() => false)) out.removed.push(folder);
    }
  }
  const dir = join(ctx.dataDir, "thread-records");
  for (const f of existsSync(dir) ? readdirSync(dir).filter((x) => x.endsWith(".json")) : []) {
    try {
      const { rootDir } = JSON.parse(readFileSync(join(dir, f), "utf8")) as { rootDir: string };
      if (readRecords(ctx, rootDir).some((t) => t.isolated && !t.archived && t.tree && !existsSync(t.tree)))
        await withRecords(ctx, rootDir, (l) => {
          for (const t of l) {
            if (!t.isolated || t.archived || !t.tree || existsSync(t.tree)) continue;
            t.archived = "lost";
            out.lost.push(t.id);
          }
        });
    } catch {
      /* unreadable: left */
    }
  }
  return out;
}

/** Whose history a request means: a worktree path is its thread's (never a `main` file for it: A9). */
export function historyTarget(ctx: ThreadsCtx, path: string, thread?: string | null): { root: string; thread: string } {
  const self = resolveThread(ctx, path);
  return self ? { root: self.rootDir, thread: self.id } : { root: real(path), thread: thread && THREAD_ID.test(thread) ? thread : "main" };
}

/** The most a request body to the threads routes may carry (a path, a title, an id: A23). */
export const THREADS_BODY_MAX = 64 * 1024;

// ── The HTTP routes (both servers) ──────────────────────────────────────────────────────────────

/** `/api/threads` (GET ?path=, POST {path,title,isolated}) and `/finish`: status and body. */
export async function threadsRequest(subPath: string, method: string, query: URLSearchParams, contentType: string, body: unknown, ctx: ThreadsCtx): Promise<{ status: number; body: unknown }> {
  // `/api/threads/` is `/api/threads` in both servers (N2)
  const sub = subPath.replace(/\/+$/, "");
  try {
    if (sub === "" && method === "GET") {
      const path = query.get("path");
      if (!path) return { status: 400, body: { error: "path is required" } };
      const self = resolveThread(ctx, path);
      const root = self?.rootDir ?? real(path);
      const list = readRecords(ctx, root).map((t) => (t.isolated && !t.archived && t.tree && !existsSync(t.tree) ? { ...t, archived: "lost" as const } : t));
      return { status: 200, body: { threads: [mainOf(root), ...list], limit: MAX_THREADS, ...(self ? { self } : {}) } };
    }
    if (sub === "/fork" || sub === "/fork/finish" || sub === "/forks") return await forksRequest(sub, method, query, contentType, body, ctx);
    if (method !== "POST") return { status: 405, body: { error: "GET or POST only" } };
    if (!contentType.startsWith("application/json")) return { status: 415, body: { error: "Content-Type must be application/json" } };
    const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
    if (typeof b.path !== "string" || !b.path) return { status: 400, body: { error: "path is required" } };
    if (sub === "") return { status: 200, body: await createThread(ctx, b.path, b.title as string, b.isolated === true, b.flow === true, b.uncommitted === true) };
    if (typeof b.id !== "string" || !THREAD_ID.test(b.id)) return { status: 400, body: { error: "id must be a thread id" } };
    if (sub === "/finish") {
      if (b.action !== "apply" && b.action !== "keep" && b.action !== "discard" && b.action !== "tidy") return { status: 400, body: { error: "action must be apply, keep, discard or tidy" } };
      return { status: 200, body: await finishThread(ctx, b.path, b.id, b.action) };
    }
    return { status: 404, body: { error: "not found" } };
  } catch (e) {
    if (e instanceof HttpError) return { status: e.status, body: { error: e.message, ...e.extra } };
    return { status: 400, body: { error: (e as Error).message } };
  }
}
