import { NOT_JSON, appSent, youGave } from "@pervidere/schema/say";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import type { ForkLane, ForkRecord } from "@pervidere/schema";
import { APP_BRANCH, isStepBranch } from "@pervidere/schema/legacy";
import { handoffProblem } from "./agentLoops.ts";
import { LOCAL_FILES, stopRunsIn } from "./branchRun.ts";
import { git, gitPath } from "./git.ts";
import { worktreeCommit } from "./sessionDiff.ts";
import { withRepoLock } from "./repoLock.ts";
import { APPLY, applyConflicts, captureTree, findThread, hash20, HttpError, isFinishing, isWorkingTree, isInside, isOwnMarker, isThreadBranch, MARKER_NAME, type Marker, newId, NOHOOKS, noSymlinks, patchBetween, readMarker, real, relInside, removeTree, resolveLaneTree, resolveThread, THREAD_ID, type ThreadsCtx } from "./threads.ts";

export type { ForkLane, ForkRecord };

/*
 * Parallel writers (a loop's parallel step whose branches edit): a *fork* is one snapshot commit of the
 * folder the loop works in (the host: the project, or an isolated thread's worktree folder), uncommitted
 * and untracked files included, no ref moved, and one linked worktree per writer on its own
 * `pervidere/par-<fork6>-<lane>` branch, in threadsRoot beside the thread trees (marker `{fork, lane}`, never a
 * thread: A11). When the branches have ended, `finishFork`:
 *
 *   merge    each lane's result as a commit, merged in branch order with plain `git merge-tree` (the host
 *            taken as a commit on the base, so merge-tree's own merge base is the base: git 2.38+, A1);
 *            one `git apply` of the result into the host as uncommitted changes (no HEAD, index or
 *            branch moved); a lane that conflicts is kept on its branch (refs moved before applying: A5)
 *   keep     every changed lane's result on its branch, trees removed, nothing applied
 *   discard  trees removed, branches deleted where the app left them
 *
 * A tree is removed only once its work is applied, on its branch, or explicitly discarded; a server
 * start never removes an open fork's trees. Records: `<dataDir>/fork-records/<rootHash>.json`.
 */

/** A lane as kept on disk: the public fields plus its folders and the head it was made at (A12c). */
interface LaneRec extends ForkLane {
  dir: string;
  tree: string;
  head: string;
}
interface ForkRec extends Omit<ForkRecord, "lanes"> {
  hostDir: string;
  repo: string;
  commonDir: string;
  lanes: LaneRec[];
}

export const FORK_OPEN_TEXT = "This thread has parallel steps to finish: keep, apply or discard their changes first.";
export const FORK_MAX_OPEN = 3;
const LANE_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const LOOP_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const WRITES_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const HANDOFF_FILES_MAX = 200;
const HANDOFF_BYTES_MAX = 8 * 1024 * 1024;
const HANDOFF_FILE_MAX = 2 * 1024 * 1024;
const FILES_MAX = 200;

/** For tests: runs between the merge's capture of the host and its apply (F2.9, A6). */
export const forkTestHooks: { beforeApply?: () => void | Promise<void>; afterCapture?: () => void | Promise<void>; beforeCapture?: (lane: string) => void | Promise<void> } = {};

// ── Records ─────────────────────────────────────────────────────────────────────────────────────

const recordsFile = (ctx: ThreadsCtx, root: string) => join(ctx.dataDir, "fork-records", `${hash20(real(root))}.json`);
function readForks(ctx: ThreadsCtx, root: string): ForkRec[] {
  try {
    const v = JSON.parse(readFileSync(recordsFile(ctx, root), "utf8")) as { forks?: ForkRec[] };
    return Array.isArray(v.forks) ? v.forks : [];
  } catch {
    return [];
  }
}
const locks = new Map<string, Promise<unknown>>();
function withForks<T>(ctx: ThreadsCtx, root: string, fn: (list: ForkRec[]) => T | Promise<T>): Promise<T> {
  const file = recordsFile(ctx, root);
  const run = (locks.get(file) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const list = readForks(ctx, root);
    const out = await fn(list);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify({ rootDir: real(root), forks: list }));
    renameSync(`${file}.tmp`, file);
    return out;
  });
  locks.set(file, run);
  void run.finally(() => locks.get(file) === run && locks.delete(file)).catch(() => {});
  return run;
}
const update = (ctx: ThreadsCtx, root: string, id: string, fn: (f: ForkRec) => void) =>
  withForks(ctx, root, (l) => {
    const f = l.find((x) => x.id === id);
    if (f) fn(f);
  });

/** What an answer carries: no absolute path but the project's (A12c). */
export function publicFork(f: ForkRec): ForkRecord {
  const { hostDir: _h, repo: _r, commonDir: _c, lanes, ...rest } = f;
  return { ...rest, lanes: lanes.map(({ dir: _d, tree: _t, head: _hd, ...l }) => l) };
}

/** The thread's open fork, if it has one (L7, finishThread's 409). */
export const openForkOf = (ctx: ThreadsCtx, root: string, thread: string) => readForks(ctx, real(root)).find((f) => f.state === "open" && f.thread === thread);

/** A writer lane's turn (L1c): its folder from the record, and the folders its tree guard protects (A2). */
export function forkLane(ctx: ThreadsCtx, root: string, thread: string, id: string, lane: string): { dir: string; tree: string; branch: string; guarded: string[] } | { error: string; status: number } {
  const f = readForks(ctx, root).find((x) => x.id === id);
  if (!f || f.rootDir !== real(root) || f.thread !== thread) return { error: "No such parallel step in this thread", status: 404 };
  if (f.state !== "open") return { error: "These parallel steps are finished already", status: 409 };
  const l = f.lanes.find((x) => x.lane === lane);
  if (!l) return { error: "This step isn't one of the fork's", status: 404 };
  if (!existsSync(l.dir)) return { error: "This step's copy is missing", status: 409 };
  return { dir: real(l.dir), tree: real(l.tree), branch: l.branch, guarded: [f.hostDir, f.repo, f.commonDir, real(root), real(ctx.threadsRoot)] };
}

// ── Finishing blocks the thread and the host (A6) ──────────────────────────────────────────────

const finishingThreads = new Set<string>();
/**
 * Hosts being finished into, counted: Main and every shared thread have the same host, and each may finish
 * a fork of its own, so one finish ending never unblocks a host another is still merging into (code review S3).
 */
const finishingHosts = new Map<string, number>();
/** Hosts a fork is being made of, from its base until its record is written (a merge and finishThread wait). */
const startingHosts = new Map<string, number>();
const count = (m: Map<string, number>, k: string, d: 1 | -1) => {
  const v = (m.get(k) ?? 0) + d;
  if (v > 0) m.set(k, v);
  else m.delete(k);
};
const overlaps = (m: Map<string, number>, dir: string) => [...m.keys()].some((h) => isInside(h, dir) || isInside(dir, h));
/** Why a turn can't start while a fork of its thread, or of its folder, is being finished (A6); else undefined. */
export function forkFinishingBlocks(root: string, thread: string, cwd: string): string | undefined {
  if (finishingThreads.has(`${real(root)}\n${thread}`)) return "This thread's parallel steps are being merged: wait for it";
  if (overlaps(finishingHosts, cwd)) return "Parallel steps are being merged into this folder: wait for it";
  return undefined;
}
/** Whether a fork of this folder is being made now (no record yet): finishThread and a merge wait for it. */
export const forkStarting = (dir: string) => overlaps(startingHosts, dir);

// ── git helpers ─────────────────────────────────────────────────────────────────────────────────

/** git with its exit code (merge-tree answers 1 for a conflict). */
function gitCode(cwd: string, args: string[]): Promise<{ code: number; out: string; err: string }> {
  const bin = gitPath();
  if (!bin) return Promise.reject(new HttpError(400, "git isn't installed"));
  return new Promise((ok) =>
    execFile(bin, args, { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }, maxBuffer: 256 * 1024 * 1024, timeout: 300_000, windowsHide: true }, (e, out, err) => ok({ code: e ? (typeof (e as { code?: unknown }).code === "number" ? ((e as { code: number }).code) : -1) : 0, out: String(out), err: String(err) })),
  );
}

/** The git version as [major, minor]; merge needs 2.38 (`merge-tree --write-tree`); `--merge-base` (2.40) is never used (A1). */
export async function gitVersion(): Promise<[number, number] | undefined> {
  const m = /(\d+)\.(\d+)/.exec(await git(process.cwd(), ["version"]).catch(() => ""));
  return m ? [Number(m[1]), Number(m[2])] : undefined;
}
export const gitTooOld = (v: [number, number] | undefined) => !v || v[0] < 2 || (v[0] === 2 && v[1] < 38);

/** `git merge-tree --write-tree` of two commits, merge base found by git (A1): the tree, or the conflicted files. */
export async function mergeTrees(repo: string, a: string, b: string): Promise<{ tree: string } | { conflicts: string[] }> {
  const args = ["merge-tree", "--write-tree", "--name-only", "-z", "--no-messages", a, b];
  // a guard (A1): no one puts the 2.40-only option back
  if (args.includes("--merge-base")) throw new Error("--merge-base needs git 2.40");
  const r = await gitCode(repo, args);
  const parts = r.out.split("\0").filter(Boolean);
  if (r.code === 0 && parts[0]) return { tree: parts[0] };
  if (r.code === 1 && parts[0]) return { conflicts: [...new Set(parts.slice(1))] };
  throw new HttpError(500, `The merge failed: ${r.err.trim().split("\n")[0] || `git exited ${r.code}`}`);
}

const rev = async (repo: string, ref: string) => (await git(repo, ["rev-parse", "--verify", "--quiet", ref]).catch(() => "")).trim();
// plumbing, so no diff.* config changes the names (code review S2)
const namesBetween = async (repo: string, a: string, b: string) => (await git(repo, ["diff-tree", "-r", "--name-only", "-z", "--no-renames", a, b])).split("\0").filter(Boolean);

/** A branch set to `to` by compare-and-swap from `from` (or already there, or holding the same tree: a repeated finish). */
async function moveBranch(repo: string, branch: string, to: string, from: string): Promise<void> {
  const tip = await rev(repo, `refs/heads/${branch}`);
  if (tip === to) return;
  const same = tip && tip !== from && (await rev(repo, `${tip}^{tree}`)) === (await rev(repo, `${to}^{tree}`));
  if (tip !== from && !same) throw new HttpError(409, `${branch} moved: nothing was applied`);
  try {
    await git(repo, [...NOHOOKS, "update-ref", `refs/heads/${branch}`, to, tip]);
  } catch {
    throw new HttpError(409, `${branch} moved: nothing was applied`);
  }
}
/** Deletes a lane's branch only where the app left it (its head at creation or at the finish) and no worktree has it. */
async function dropBranch(repo: string, branch: string, heads: string[]): Promise<string | undefined> {
  const tip = await rev(repo, `refs/heads/${branch}`);
  if (!tip) return undefined;
  if (!isThreadBranch(branch) || !heads.includes(tip)) return `${branch} has commits the step didn't make: kept as it is`;
  await git(repo, [...NOHOOKS, "update-ref", "-d", `refs/heads/${branch}`, tip]).catch(() => {});
  return undefined;
}

/** Copies the regular files of a folder (no link followed, at most `maxFiles` / `maxBytes`): how many were skipped. */
function copyRegular(src: string, dst: string, budget = { files: HANDOFF_FILES_MAX, bytes: HANDOFF_BYTES_MAX }): number {
  let skipped = 0;
  let entries: string[] = [];
  try {
    entries = readdirSync(src);
  } catch {
    return 0;
  }
  for (const name of entries) {
    const s = join(src, name);
    const d = join(dst, name);
    const st = lstatSync(s);
    if (st.isDirectory()) skipped += copyRegular(s, d, budget);
    else if (!st.isFile() || budget.files <= 0 || st.size > budget.bytes) skipped++;
    else if (!existsSync(d)) {
      mkdirSync(dst, { recursive: true });
      copyFileSync(s, d);
      budget.files--;
      budget.bytes -= st.size;
    }
  }
  return skipped;
}

// ── Create ──────────────────────────────────────────────────────────────────────────────────────

const validLabel = (t: unknown): t is string => typeof t === "string" && t.length >= 1 && t.length <= 60 && ![...t].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127);

export interface ForkRequest {
  path: string;
  thread?: string;
  group: string;
  loop?: string;
  handoff?: string;
  lanes: { lane: string; label?: string; carry?: "all" | "handoff"; writes?: string }[];
}

/** Checks a fork request's fields (400s), never touching the disk. */
export function parseForkRequest(b: Record<string, unknown>): ForkRequest | string {
  if (typeof b.path !== "string" || !b.path) return "path is required";
  if (b.thread !== undefined && (typeof b.thread !== "string" || (b.thread !== "main" && !THREAD_ID.test(b.thread)))) return appSent("thread", "a thread id");
  if (typeof b.group !== "string" || !LANE_RE.test(b.group)) return appSent("group", "a step id");
  if (b.loop !== undefined && (typeof b.loop !== "string" || !LOOP_NAME_RE.test(b.loop))) return appSent("loop", "a loop name");
  if (b.handoff !== undefined && (typeof b.handoff !== "string" || !!handoffProblem(b.handoff))) return appSent("handoff", "a project-relative folder outside .git, .claude and node_modules");
  if (!Array.isArray(b.lanes) || b.lanes.length < 1 || b.lanes.length > 4) return appSent("lanes", "1 to 4 steps");
  const lanes: ForkRequest["lanes"] = [];
  for (const raw of b.lanes as unknown[]) {
    const l = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    if (typeof l.lane !== "string" || !LANE_RE.test(l.lane)) return appSent("lane", "a step id");
    if (lanes.some((x) => x.lane === l.lane)) return `lane "${l.lane}" is listed twice`;
    if (l.label !== undefined && !validLabel(l.label)) return youGave("A step's label", "1–60 characters without control characters");
    if (l.carry !== undefined && l.carry !== "all" && l.carry !== "handoff") return appSent("carry", "all or handoff");
    if (l.writes !== undefined && (typeof l.writes !== "string" || !WRITES_RE.test(l.writes))) return appSent("writes", "a file name");
    if (l.writes !== undefined && b.handoff === undefined) return "writes needs a handoff folder";
    lanes.push({ lane: l.lane, ...(l.label !== undefined ? { label: l.label as string } : {}), carry: (l.carry as "all" | "handoff" | undefined) ?? "all", ...(l.writes !== undefined ? { writes: l.writes as string } : {}) });
  }
  return { path: b.path, ...(b.thread !== undefined ? { thread: b.thread as string } : {}), group: b.group, ...(b.loop !== undefined ? { loop: b.loop as string } : {}), ...(b.handoff !== undefined ? { handoff: (b.handoff as string).replace(/\/+$/, "") } : {}), lanes };
}

export async function createFork(ctx: ThreadsCtx, req: ForkRequest): Promise<ForkRecord & { skipped: number }> {
  const rootDir = real(req.path);
  if (!existsSync(rootDir) || !statSync(rootDir).isDirectory()) throw new HttpError(400, `Not a folder: ${req.path}`);
  if (resolveLaneTree(ctx, rootDir)) throw new HttpError(400, "This folder is a parallel step's own copy");
  if (resolveThread(ctx, rootDir) || isInside(ctx.threadsRoot, rootDir)) throw new HttpError(400, "A thread's own folder can't have parallel steps of its own: use its project");
  if (ctx.knownRoot && !ctx.knownRoot(rootDir)) throw new HttpError(400, `Not a project the app has read: ${req.path}`);
  const thread = req.thread ?? "main";
  const rec = findThread(ctx, rootDir, thread);
  if (!rec || rec.archived) throw new HttpError(404, "No such thread in this project");
  // the host from the thread's record, never from the request
  const hostDir = rec.isolated && rec.dir ? real(rec.dir) : rootDir;
  if (req.handoff && !noSymlinks(hostDir, join(hostDir, req.handoff))) throw new HttpError(400, "The handoff folder is a link");
  const v = await gitVersion();
  if (gitTooOld(v)) throw new HttpError(400, `Parallel steps that edit need git 2.38 or newer (found ${v ? v.join(".") : "none"})`);
  let repo: string;
  let commonDir: string;
  try {
    repo = real((await git(hostDir, ["rev-parse", "--show-toplevel"])).trim());
    const common = (await git(repo, ["rev-parse", "--git-common-dir"])).trim();
    commonDir = real(isAbsolute(common) ? common : join(repo, common));
    await git(repo, ["rev-parse", "--verify", "HEAD"]);
  } catch {
    throw new HttpError(400, "parallel steps that edit need a git repository with a commit");
  }
  /** Nothing may run in, or finish into, the host while its base is taken (code review S3). */
  const busy = () => {
    if (ctx.running?.(rootDir, thread)) return "An assistant is working in this thread: stop it first";
    if (ctx.workingIn?.(hostDir)) return `An assistant is already working in ${hostDir}: stop it first`;
    if (thread !== "main" && isFinishing(rootDir, thread)) return "This thread is being finished: no new parallel steps";
    return forkFinishingBlocks(rootDir, thread, hostDir);
  };
  const early = busy();
  if (early) throw new HttpError(409, early);
  // the host is marked from the base until the record is written: a merge into it, or finishThread, waits
  let marked = false;
  try {
    return await withForks(ctx, rootDir, async (list) => {
      if (list.some((f) => f.state === "open" && f.thread === thread)) throw new HttpError(409, FORK_OPEN_TEXT);
      if (list.filter((f) => f.state === "open").length >= FORK_MAX_OPEN) throw new HttpError(409, "Finish the interrupted parallel steps first");
      // again after the awaits since the first check, and the host marked in the same step (no await between)
      const late = busy();
      if (late) throw new HttpError(409, late);
      if (findThread(ctx, rootDir, thread)?.archived) throw new HttpError(404, "No such thread in this project");
      count(startingHosts, hostDir, 1);
      marked = true;
      const id = newId();
      // the base: the host's whole repository as it is (A1: at the toplevel, so a subfolder project loses nothing)
      const base = await worktreeCommit(repo, `${req.loop ?? "loop"}: before ${req.group}`);
      mkdirSync(ctx.threadsRoot, { recursive: true, mode: 0o700 });
      const troot = real(ctx.threadsRoot);
      const grp = join(troot, hash20(repo));
      if (!noSymlinks(troot, grp)) throw new HttpError(400, "Refused: a symlink in the threads folder");
      mkdirSync(grp, { recursive: true, mode: 0o700 });
      const sub = relative(repo, hostDir);
      const made: LaneRec[] = [];
      let skipped = 0;
      try {
        for (const l of req.lanes) {
          const branch = `${APP_BRANCH}par-${id.slice(0, 6)}-${l.lane}`;
          if (!isThreadBranch(branch)) throw new HttpError(400, "The step's id doesn't make a branch name");
          if (await rev(repo, `refs/heads/${branch}`)) throw new HttpError(409, `A branch ${branch} already exists`);
          const folder = join(grp, newId());
          const tree = join(folder, "tree");
          if (existsSync(folder)) throw new HttpError(409, "That folder already exists");
          mkdirSync(folder, { mode: 0o700 });
          const marker: Marker = { dataDir: real(ctx.dataDir), commonDir, repo, rootDir, branch, base, id: folder.slice(grp.length + 1), fork: id, lane: l.lane };
          writeFileSync(join(folder, MARKER_NAME), JSON.stringify(marker));
          const dir = join(tree, sub);
          made.push({ lane: l.lane, ...(l.label ? { label: l.label } : {}), branch, carry: l.carry ?? "all", ...(l.writes ? { writes: l.writes } : {}), dir, tree, head: base });
          await git(repo, [...NOHOOKS, "worktree", "add", "-b", branch, tree, base], undefined, 300_000);
          await git(repo, [...NOHOOKS, "worktree", "lock", "--reason", `Pervidere parallel step ${id}/${l.lane}`, tree]);
          // the project's local files a dev server needs (ignored by git): regular files only
          for (const f of LOCAL_FILES) {
            try {
              if (!existsSync(join(dir, f)) && lstatSync(join(hostDir, f)).isFile()) copyFileSync(join(hostDir, f), join(dir, f));
            } catch {
              /* not there */
            }
          }
          // the handoff files written before the group started (ignored by git, so not in the base)
          if (req.handoff && existsSync(join(hostDir, req.handoff)) && noSymlinks(dir, join(dir, req.handoff))) skipped = copyRegular(join(hostDir, req.handoff), join(dir, req.handoff));
        }
      } catch (e) {
        for (const l of made) {
          await removeTree(ctx, dirname(l.tree)).catch(() => false);
          rmSync(dirname(l.tree), { recursive: true, force: true });
          await git(repo, [...NOHOOKS, "update-ref", "-d", `refs/heads/${l.branch}`, base]).catch(() => {});
        }
        if (e instanceof HttpError) throw e;
        throw new HttpError(400, `Couldn't make the step's copy: ${(e as Error).message.split("\n")[0]}`);
      }
      const f: ForkRec = { id, rootDir, thread, group: req.group, ...(req.loop ? { loop: req.loop } : {}), createdAt: new Date().toISOString(), base, ...(req.handoff ? { handoff: req.handoff } : {}), state: "open", hostDir, repo, commonDir, lanes: made };
      list.push(f);
      return { ...publicFork(f), skipped };
    });
  } finally {
    if (marked) count(startingHosts, hostDir, -1);
  }
}

// ── Finish ──────────────────────────────────────────────────────────────────────────────────────

export type FinishAction = "merge" | "keep" | "discard";

export async function finishFork(ctx: ThreadsCtx, path: string, id: string, action: FinishAction): Promise<{ ok: true; fork: ForkRecord; note?: string }> {
  const root = real(path);
  const f = readForks(ctx, root).find((x) => x.id === id);
  if (!f) throw new HttpError(404, "No such parallel step in this project");
  if (f.state !== "open") throw new HttpError(409, "These parallel steps are finished already");
  const k = `${root}\n${f.thread}`;
  if (finishingThreads.has(k)) throw new HttpError(409, "These parallel steps are being finished already");
  // the checks and the marks in one step (no await between): resolveTurn sees them from here on (A6)
  if (ctx.running?.(root, f.thread)) throw new HttpError(409, "A step of this group is still running: stop it first");
  if (action === "merge" && ctx.workingIn?.(f.hostDir)) throw new HttpError(409, "An assistant is working in your project: wait for it before applying");
  // one merge into a host at a time, and none while a fork of it is being made (code review S3)
  if (action === "merge" && overlaps(finishingHosts, f.hostDir)) throw new HttpError(409, "Other parallel steps are being merged into this folder: try again when they're done");
  if (action === "merge" && forkStarting(f.hostDir)) throw new HttpError(409, "Parallel steps are starting in this folder: try again");
  finishingThreads.add(k);
  count(finishingHosts, f.hostDir, 1);
  try {
    return await finishOnce(ctx, root, f, action);
  } finally {
    finishingThreads.delete(k);
    count(finishingHosts, f.hostDir, -1);
  }
}

interface Capture {
  l: LaneRec;
  present: boolean;
  /** Its copy is there but isn't a worktree any more: removed like a present one, counted as a missing one (S6). */
  broken?: boolean;
  head: string;
  result: string;
}

async function finishOnce(ctx: ThreadsCtx, root: string, f: ForkRec, action: FinishAction): Promise<{ ok: true; fork: ForkRecord; note?: string }> {
  // the folders are ours, as the markers beside them say, before anything is touched
  for (const l of f.lanes) {
    const folder = dirname(l.tree);
    if (!existsSync(folder)) continue;
    const m = readMarker(folder);
    if (!m || m.fork !== f.id || m.branch !== l.branch || !isThreadBranch(m.branch) || !relInside(relative(real(ctx.threadsRoot), real(folder)))) throw new HttpError(409, "A step's copy isn't ours any more: nothing was touched");
  }
  const notes: string[] = [];
  const caps: Capture[] = [];
  for (const l of f.lanes) {
    const tip = async () => (await rev(f.repo, `refs/heads/${l.branch}`)) || l.head;
    if (!existsSync(l.tree)) {
      const t = await tip();
      caps.push({ l, present: false, head: t, result: t });
      continue;
    }
    await stopRunsIn(real(l.tree)).catch(() => {});
    // discard needs no capture: its branch's tip says what to drop (code review S6)
    if (action === "discard") {
      const t = await tip();
      caps.push({ l, present: true, head: t, result: t });
      continue;
    }
    try {
      await forkTestHooks.beforeCapture?.(l.lane);
      // the agent's own commits count, and what it left uncommitted (A26's rule for threads), by tree (B1)
      const { head, result } = await captureTree(l.tree, `${f.loop ?? "loop"}: ${l.label ?? l.lane}`);
      caps.push({ l, present: true, head, result });
    } catch (e) {
      const why = (e as Error).message.split("\n")[0];
      // a healthy copy that failed to read (a file git can't add, a full disk): nothing is changed, the
      // fork stays open and the copy keeps its work (impl review SF1)
      if (await isWorkingTree(l.tree)) throw new HttpError(409, `${l.label ?? l.lane}'s copy couldn't be read (${why}): nothing was changed, try again`);
      // a copy that isn't a working worktree any more: as a missing one (A8), kept if its branch holds work (S6)
      const t = await tip();
      caps.push({ l, present: false, broken: true, head: t, result: t });
      notes.push(`${l.label ?? l.lane}'s copy couldn't be read (${why}): ${t !== f.base ? `its branch ${l.branch} is kept` : "what it left uncommitted is lost"}`);
    }
  }
  await forkTestHooks.afterCapture?.();
  const out = new Map<string, Partial<ForkLane>>();
  /** A missing tree's work: on its branch when the branch holds more than the base (A8), else lost. */
  const missing = (c: Capture) => out.set(c.l.lane, c.result !== f.base && c.result ? { outcome: "kept", sha: c.result } : { outcome: "lost" });
  if (action === "discard") {
    for (const c of caps) {
      if (!c.present) {
        if (c.result !== f.base && c.result) {
          missing(c);
          notes.push(`${c.l.branch} has work the step left: kept as it is`);
        } else out.set(c.l.lane, { outcome: "discarded" });
        continue;
      }
      out.set(c.l.lane, { outcome: "discarded" });
    }
  } else {
    // keep and merge: each changed lane's result, and the merge in branch order
    // by tree: a commit and its revert change nothing (code review S1)
    const treeOf = (sha: string) => rev(f.repo, `${sha}^{tree}`);
    const baseTree = await treeOf(f.base);
    const changed: Capture[] = [];
    for (const c of caps) if (c.present && c.l.carry === "all" && (await treeOf(c.result)) !== baseTree) changed.push(c);
    for (const c of caps) if (!c.present) missing(c);
    for (const c of caps) if (c.present && !changed.includes(c)) out.set(c.l.lane, { outcome: "unchanged", files: [] });
    if (action === "keep") {
      for (const c of changed) await moveBranch(f.repo, c.l.branch, c.result, c.head);
      for (const c of changed) out.set(c.l.lane, { outcome: "kept", sha: c.result, ...projectNames(f, await namesBetween(f.repo, f.base, c.result)) });
    } else {
      // A1: the host as a commit on the base, so plain merge-tree takes the base as the merge base
      const H = await worktreeCommit(f.repo, "the project before the merge", { parent: f.base });
      let acc = H;
      const merged: { label: string; files: string[]; result: string }[] = [];
      const conflicted: Capture[] = [];
      for (const c of changed) {
        const files = (await namesBetween(f.repo, f.base, c.result)).slice(0, FILES_MAX);
        const m = await mergeTrees(f.repo, acc, c.result);
        if ("tree" in m) {
          acc = (await git(f.repo, ["commit-tree", m.tree, "-p", acc, "-m", `merge ${c.l.lane}`], { GIT_AUTHOR_NAME: "Pervidere", GIT_AUTHOR_EMAIL: "pervidere@localhost", GIT_COMMITTER_NAME: "Pervidere", GIT_COMMITTER_EMAIL: "pervidere@localhost" })).trim();
          merged.push({ label: c.l.label ?? c.l.lane, files, result: c.result });
          out.set(c.l.lane, { outcome: "merged", ...projectNames(f, files) });
        } else {
          conflicted.push(c);
          out.set(c.l.lane, { outcome: "conflict", conflicts: m.conflicts.slice(0, FILES_MAX).map((p) => projectPath(f, p)), with: await whoClashes(f.repo, H, c.result, merged, m.conflicts), sha: c.result, ...projectNames(f, files) });
        }
      }
      // A5: refs first; only when every conflicted lane's work is on its branch is anything applied
      for (const c of conflicted) await moveBranch(f.repo, c.l.branch, c.result, c.head);
      await forkTestHooks.beforeApply?.();
      // by tree: a merge whose net change is nothing (the user has it already) applies nothing (code review S1)
      if (acc !== H && (await treeOf(acc)) === (await treeOf(H))) notes.push("Your project already had these changes");
      else if (acc !== H) {
        const patch = join(ctx.dataDir, `fork-${f.id}-${randomUUID()}.patch`);
        mkdirSync(ctx.dataDir, { recursive: true });
        writeFileSync(patch, await patchBetween(f.repo, H, acc));
        try {
          // one write at a time in the checkout: never in the middle of the Git panel's switch (code review S7)
          await withRepoLock(f.repo, async () => {
            try {
              await git(f.repo, [...APPLY, "--check", patch]);
            } catch (e) {
              // A7: the host as it is now; unchanged means the patch itself can't land (an ignored file a step created…)
              const now = await worktreeCommit(f.repo, "check", { parent: f.base });
              if ((await rev(f.repo, `${now}^{tree}`)) === (await rev(f.repo, `${H}^{tree}`))) {
                const conflicts = applyConflicts((e as Error).message);
                throw new HttpError(409, `These files couldn't be applied: ${conflicts.join(", ") || "see the steps"}`, { conflicts });
              }
              throw new HttpError(409, "The project changed while merging: try again");
            }
            await git(f.repo, [...APPLY, patch]);
          });
        } finally {
          rmSync(patch, { force: true });
        }
      } else notes.push(changed.length ? "Nothing was merged" : "Nothing to merge: the steps changed nothing");
      // a subfolder project: what landed in the repository beyond the project's folder is said (code review S5)
      const beyond = [...new Set([...out.values()].filter((o) => o.outcome === "merged").flatMap((o) => o.outside ?? []))];
      if (beyond.length) notes.push(`Also changed outside this project's folder: ${beyond.slice(0, 5).join(", ")}${beyond.length > 5 ? ` and ${beyond.length - 5} more` : ""}`);
    }
    // handoff files (git-ignored, so never in the merge): copied back for every lane that writes one
    if (action === "merge" && f.handoff)
      for (const c of caps) {
        if (!c.present || !c.l.writes) continue;
        const src = join(c.l.dir, f.handoff, c.l.writes);
        const dst = join(f.hostDir, f.handoff, c.l.writes);
        let ok = false;
        try {
          const st = lstatSync(src);
          ok = st.isFile() && st.size <= HANDOFF_FILE_MAX && noSymlinks(c.l.dir, src) && noSymlinks(f.hostDir, dst);
          if (ok) {
            mkdirSync(dirname(dst), { recursive: true });
            copyFileSync(src, dst);
          }
        } catch {
          ok = false;
        }
        if (!ok) out.set(c.l.lane, { ...out.get(c.l.lane), handoffMissing: true });
      }
  }
  // from here the action has taken effect: closed whatever the clean-up says
  const lanes: ForkLane[] = [];
  for (const c of caps) {
    const o = out.get(c.l.lane) ?? {};
    if (c.broken) {
      // its folder goes (its work is on its branch, or was never committed); the branch stays when it holds work
      await removeTree(ctx, dirname(c.l.tree)).catch(() => false);
      if (o.outcome === "lost") await dropBranch(f.repo, c.l.branch, [c.l.head]);
    } else if (c.present) {
      try {
        await removeTree(ctx, dirname(c.l.tree));
      } catch (e) {
        notes.push(`A step's copy couldn't be removed (${(e as Error).message.split("\n")[0]}): it goes at the next start`);
      }
      if (o.outcome !== "conflict" && o.outcome !== "kept") {
        // a branch set by hand to a commit not built on the step's base is no step's work: spared (N3)
        const own = c.head === c.l.head || (await git(f.repo, ["merge-base", "--is-ancestor", c.l.head, c.head]).then(() => true, () => false));
        const n = await dropBranch(f.repo, c.l.branch, own ? [c.l.head, c.head] : [c.l.head]);
        if (n) notes.push(n);
      }
    } else if (action === "discard" && o.outcome === "discarded") {
      const n = await dropBranch(f.repo, c.l.branch, [c.l.head]);
      if (n) notes.push(n);
    }
    const { dir: _d, tree: _t, head: _h, ...pub } = c.l;
    lanes.push({ ...pub, ...o });
  }
  const closedAt = new Date().toISOString();
  await update(ctx, root, f.id, (r) => {
    r.state = "closed";
    r.closedBy = action;
    r.closedAt = closedAt;
    r.lanes = r.lanes.map((l) => ({ ...l, ...out.get(l.lane) }));
  });
  const fork = publicFork({ ...f, state: "closed", closedBy: action, closedAt, lanes: f.lanes.map((l) => ({ ...l, ...out.get(l.lane) })) });
  return { ok: true, fork, ...(notes.length ? { note: notes.join(". ") } : {}) };
}

/** Whom a conflicted lane clashes with: the user's own changes (against the host alone), else each earlier merged step it can't merge with. */
async function whoClashes(repo: string, host: string, result: string, merged: { label: string; files: string[]; result: string }[], conflicts: string[]): Promise<string> {
  if ("conflicts" in (await mergeTrees(repo, host, result))) return "your changes";
  const who: string[] = [];
  for (const m of merged) if ("conflicts" in (await mergeTrees(repo, m.result, result))) who.push(m.label);
  if (!who.length) who.push(...merged.filter((x) => x.files.some((p) => conflicts.includes(p))).map((x) => x.label));
  return who.length ? who.join(", ") : "your changes";
}

/** A repo-relative path as the project sees it (a subfolder project: `app/x.ts` → `x.ts`, `lib.ts` → `../lib.ts`). */
const projectPath = (f: ForkRec, p: string) => relative(f.hostDir, join(f.repo, p)).split("\\").join("/");
/** A lane's files relative to the project, and those outside it apart, repo-relative (code review S5). */
function projectNames(f: ForkRec, names: string[]): { files: string[]; outside?: string[] } {
  const files: string[] = [];
  const outside: string[] = [];
  for (const p of names.slice(0, FILES_MAX)) {
    const q = projectPath(f, p);
    if (relInside(q)) files.push(q);
    else outside.push(p);
  }
  return { files, ...(outside.length ? { outside } : {}) };
}

// ── List and sweep ──────────────────────────────────────────────────────────────────────────────

/** Open forks, and ones closed in the last day (at most 20); a lane whose copy is gone says so (A8). */
export function listForks(ctx: ThreadsCtx, path: string): ForkRecord[] {
  const root = real(path);
  const day = Date.now() - 86_400_000;
  const all = readForks(ctx, root);
  const open = all.filter((f) => f.state === "open").map((f) => ({ ...f, lanes: f.lanes.map((l) => (existsSync(l.tree) ? l : { ...l, missing: true })) }));
  const closed = all.filter((f) => f.state === "closed" && Date.parse(f.closedAt ?? f.createdAt) >= day).slice(-20);
  return [...open, ...closed].map(publicFork);
}

/** On start: closed forks' leftover copies are removed (marker and data folder checked); open forks are never touched. */
export async function sweepForks(ctx: ThreadsCtx): Promise<{ removed: string[] }> {
  const out = { removed: [] as string[] };
  const dir = join(ctx.dataDir, "fork-records");
  for (const file of existsSync(dir) ? readdirSync(dir).filter((x) => x.endsWith(".json")) : []) {
    try {
      const { rootDir } = JSON.parse(readFileSync(join(dir, file), "utf8")) as { rootDir: string };
      for (const f of readForks(ctx, rootDir)) {
        if (f.state !== "closed") continue;
        for (const l of f.lanes) {
          const folder = dirname(l.tree);
          const m = existsSync(folder) ? readMarker(folder) : undefined;
          if (!m || m.fork !== f.id || !isOwnMarker(ctx, m)) continue;
          if (await removeTree(ctx, folder).catch(() => false)) out.removed.push(folder);
        }
      }
    } catch {
      /* unreadable: left */
    }
  }
  await sweepHalfMade(ctx, out.removed);
  return out;
}

/**
 * A crash while a fork was made (after `worktree add`, before its record) leaves copies no record names.
 * They go, with their branch, only when nothing in them was touched (branch at its base, the copy as the
 * base, this server's data folder): no work is ever deleted (code review N2).
 */
async function sweepHalfMade(ctx: ThreadsCtx, removed: string[]): Promise<void> {
  const dir = join(ctx.dataDir, "fork-records");
  const known = new Set<string>();
  try {
    for (const file of existsSync(dir) ? readdirSync(dir).filter((x) => x.endsWith(".json")) : []) {
      const v = JSON.parse(readFileSync(join(dir, file), "utf8")) as { forks?: { id?: string }[] };
      for (const f of v.forks ?? []) if (f.id) known.add(f.id);
    }
  } catch {
    return; // a record unreadable: nothing can be said to be unrecorded
  }
  if (!existsSync(ctx.threadsRoot)) return;
  const troot = real(ctx.threadsRoot);
  for (const grp of readdirSync(troot)) {
    let folders: string[] = [];
    try {
      folders = readdirSync(join(troot, grp));
    } catch {
      continue;
    }
    for (const name of folders) {
      const folder = join(troot, grp, name);
      try {
        const m = readMarker(folder);
        if (!m?.fork || known.has(m.fork) || !isOwnMarker(ctx, m) || !isThreadBranch(m.branch) || !isStepBranch(m.branch)) continue;
        const tip = existsSync(m.repo) ? await rev(m.repo, `refs/heads/${m.branch}`) : "";
        if (tip && tip !== m.base) continue;
        const tree = join(folder, "tree");
        if (existsSync(tree)) {
          const { result } = await captureTree(tree, "sweep");
          if ((await rev(tree, `${result}^{tree}`)) !== (await rev(tree, `${m.base}^{tree}`))) continue;
        }
        if (!(await removeTree(ctx, folder))) continue;
        if (tip) await git(m.repo, [...NOHOOKS, "update-ref", "-d", `refs/heads/${m.branch}`, m.base]).catch(() => {});
        removed.push(folder);
      } catch {
        /* unreadable, or not a worktree: left */
      }
    }
  }
}

// ── Routes (inside threadsRequest: both servers, the same gates) ────────────────────────────────

export async function forksRequest(sub: string, method: string, query: URLSearchParams, contentType: string, body: unknown, ctx: ThreadsCtx): Promise<{ status: number; body: unknown }> {
  try {
    if (sub === "/forks") {
      if (method !== "GET") return { status: 405, body: { error: "GET only" } };
      const path = query.get("path");
      if (!path) return { status: 400, body: { error: "path is required" } };
      return { status: 200, body: { forks: listForks(ctx, path) } };
    }
    if (method !== "POST") return { status: 405, body: { error: "POST only" } };
    if (!contentType.startsWith("application/json")) return { status: 415, body: { error: NOT_JSON } };
    const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
    if (sub === "/fork") {
      const req = parseForkRequest(b);
      if (typeof req === "string") return { status: 400, body: { error: req } };
      return { status: 200, body: await createFork(ctx, req) };
    }
    if (typeof b.path !== "string" || !b.path) return { status: 400, body: { error: "path is required" } };
    if (typeof b.id !== "string" || !THREAD_ID.test(b.id)) return { status: 400, body: { error: appSent("id", "a fork id") } };
    if (b.action !== "merge" && b.action !== "keep" && b.action !== "discard") return { status: 400, body: { error: appSent("action", "merge, keep or discard") } };
    return { status: 200, body: await finishFork(ctx, b.path, b.id, b.action) };
  } catch (e) {
    if (e instanceof HttpError) return { status: e.status, body: { error: e.message, ...e.extra } };
    // git, file-system and record failures are the server's: logged whole, answered short, no path (N1, A12c)
    console.error(`parallel steps: ${(e as Error).stack ?? String(e)}`);
    return { status: 500, body: { error: "The parallel steps' copies couldn't be handled: see the server's log" } };
  }
}
