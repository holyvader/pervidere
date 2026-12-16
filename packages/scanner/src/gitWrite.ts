import { lstatSync } from "node:fs";
import { join, resolve } from "node:path";
import type { GitSwitchCheck } from "@rae/schema";
import { branchNameProblem } from "@rae/schema/plugins";
import { git, isBranchName, readOnlyGit, repoOf } from "./git.ts";
import { type Answer, err, isAnswer, operationIn, repoFor } from "./gitBranch.ts";
import { withRepoLock } from "./repoLock.ts";
import { finishingIn, isThreadBranch, NOHOOKS, type ThreadsCtx } from "./threads.ts";

/*
 * The Git panel's only writes (spec F11, review A21–A23, design §3): a new branch at a commit
 * (`git branch --no-track`, the working tree, index and HEAD untouched) and a switch to a local
 * branch (`git switch --no-guess`), only with a clean tree and when no file git ignores would be
 * overwritten. Guards as the plugin's Create branch (gitBranch.ts): a project the app has read, never
 * a thread's copy, never while Claude works there or a scan runs, never during a merge / rebase…,
 * hooks off. Never `--force`, `--merge`, a stash or `--detach`. Everything is checked before a git
 * write runs. `GET /switch-check` is a read (under `readOnlyGit`); the two POSTs are the only code
 * of the panel not run under it. Both servers route /api/git/switch-check, /branch-at and /switch here.
 */

export interface GitWriteCtx extends ThreadsCtx {
  /** A scan is running (the desktop server's `scanning`, the Vite plugin's `running`): writes wait (A21). */
  scanning?: () => boolean;
}

export const GIT_WRITE_ROUTES = new Set(["/switch-check", "/branch-at", "/switch"]);
export const GIT_WRITE_BODY_MAX = 4 * 1024;
const SHA = /^[0-9a-f]{40,64}$/;
const SHOWN = 200;

const nul = (s: string) => s.split("\0").filter(Boolean);
/** What is on disk at `p` (not followed): "dir", "other" (a file, a symlink…) or undefined. */
const onDisk = (p: string): "dir" | "other" | undefined => {
  try {
    return lstatSync(p).isDirectory() ? "dir" : "other";
  } catch {
    return undefined;
  }
};

/** Tracked files with uncommitted changes (`status --untracked-files=no`), their paths. */
export async function dirtyFiles(repo: string): Promise<string[]> {
  const out = nul(await git(repo, ["status", "--porcelain=v1", "-z", "--untracked-files=no"]));
  const files: string[] = [];
  for (let i = 0; i < out.length; i++) {
    const e = out[i]!;
    files.push(e.slice(3));
    if (e[0] === "R" || e[0] === "C") i++; // the rename's source follows
  }
  return files;
}

/**
 * What switching from HEAD to `target` (a commit) would change: the paths that differ, and those of
 * them that exist on disk but aren't tracked here — git overwrites an ignored one silently (A22).
 */
export async function switchDiff(repo: string, target: string): Promise<{ files: string[]; clobber: string[] }> {
  const files = nul(await git(repo, ["diff", "--name-only", "-z", "--no-renames", "HEAD", target, "--"]));
  if (!files.length) return { files, clobber: [] };
  // a case-insensitive disk (macOS): readme.md tracked here *is* the README.md the target adds (code review N4)
  const fold = (await git(repo, ["config", "--get", "--bool", "core.ignorecase"]).catch(() => "")).trim() === "true";
  const norm = (p: string) => (fold ? p.toLowerCase() : p);
  const tracked = new Set(nul(await git(repo, ["ls-files", "-z"])).map(norm));
  const clobber = new Set<string>();
  for (const p of files) {
    // a file (or symlink) git doesn't track where the target needs a folder: git deletes it to make
    // the folder, so every parent of the path counts too (code review B2)
    const parts = p.split("/");
    let blocked = false;
    for (let i = 1; i < parts.length && !blocked; i++) {
      const prefix = parts.slice(0, i).join("/");
      if (onDisk(join(repo, prefix)) === "other" && !tracked.has(norm(prefix))) {
        clobber.add(prefix);
        blocked = true;
      }
    }
    // the path itself: an untracked file, or an ignored folder where the target has a file
    if (!blocked && !tracked.has(norm(p)) && onDisk(join(repo, p))) clobber.add(p);
  }
  return { files, clobber: [...clobber] };
}

/** The repo's root and the commit a local branch points at, or why not. */
async function localBranch(repo: string, branch: unknown): Promise<string | Answer> {
  if (typeof branch !== "string" || !isBranchName(branch)) return err(400, "invalid", "A valid local branch name is required");
  const sha = (await git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`]).catch(() => "")).trim();
  return sha || err(400, "invalid", `There is no local branch named ${branch}.`);
}

/** GET /api/git/switch-check?path&branch (or &sha): the confirmation's counts and refusals, read only. */
export function gitSwitchCheck(path: string, branch: string | null, sha: string | null): Promise<GitSwitchCheck> {
  return readOnlyGit("the switch check", async () => {
    const none: GitSwitchCheck = { files: 0, dirty: [], clobber: [] };
    try {
      const info = await repoOf(path);
      if (!info) return { ...none, error: "This project isn't in git." };
      let target: string;
      if (branch !== null) {
        const t = await localBranch(info.root, branch);
        if (isAnswer(t)) return { ...none, error: (t.body as { error: string }).error };
        target = t;
      } else if (sha && SHA.test(sha)) target = sha;
      else return { ...none, error: "branch or sha is required" };
      const [dirty, d] = await Promise.all([dirtyFiles(info.root), switchDiff(info.root, target)]);
      return { files: d.files.length, dirty: dirty.slice(0, SHOWN), clobber: d.clobber.slice(0, SHOWN) };
    } catch (e) {
      return { ...none, error: String((e as Error).message ?? e).split("\n")[0]!.slice(0, 200) };
    }
  });
}

/** The switch's guards for a target commit: uncommitted changes, ignored files in the way (A21, A22). */
async function switchRefusal(repo: string, target: string): Promise<Answer | undefined> {
  const dirty = await dirtyFiles(repo);
  if (dirty.length) return { status: 409, body: { error: "There are uncommitted changes: commit or stash them first.", code: "dirty", files: dirty.slice(0, SHOWN) } };
  const { clobber } = await switchDiff(repo, target);
  if (clobber.length) return { status: 409, body: { error: "Switching would overwrite files that aren't tracked here. Move them away first.", code: "clobber", files: clobber.slice(0, SHOWN) } };
  return undefined;
}

/** `git switch --no-guess -- <branch>`, hooks off; git's refusals as answers. */
async function runSwitch(repo: string, branch: string): Promise<Answer | undefined> {
  try {
    await git(repo, [...NOHOOKS, "switch", "--no-guess", "--", branch]);
    return undefined;
  } catch (e) {
    const m = String((e as Error).message ?? e).trim();
    if (/already (checked out|used by worktree)/.test(m)) return err(409, "busy", `${branch} is checked out in another worktree: ${m.replace(/^fatal:\s*/, "").slice(0, 200)}`);
    if (/would be overwritten/.test(m)) return err(409, "clobber", m.slice(0, 300));
    return err(400, "invalid", `Couldn't switch: ${m.slice(0, 200)}`);
  }
}

/** The shared guards: the repo (A7's refusals), Claude, a scan, an operation in progress. */
async function writable(ctx: GitWriteCtx, path: unknown): Promise<{ root: string; repo: string } | Answer> {
  const r = await repoFor(ctx, path);
  if (isAnswer(r)) return r;
  // anywhere in the repository: a monorepo opened as two projects shares one checkout (code review S5)
  if (ctx.workingIn?.(r.root) || ctx.workingIn?.(r.repo)) return err(409, "busy", "Claude is working in this project: try again when it's done.");
  if (ctx.scanning?.()) return err(409, "busy", "A read is running: try again in a moment.");
  // a thread's Apply writes a patch into this checkout (code review S7)
  if (finishingIn(r.root) || finishingIn(r.repo)) return err(409, "busy", "A Claude thread is being finished here: try again in a moment.");
  const op = await operationIn(r.repo).catch(() => undefined);
  if (op) return err(409, "busy", `A ${op} is in progress. Finish it first.`);
  return r;
}

const current = async (repo: string) => (await git(repo, ["symbolic-ref", "--short", "-q", "HEAD"]).catch(() => "")).trim() || null;

/** POST /api/git/branch-at {path, name, sha, switch?}: a new branch at the commit; switched to only when asked (and every switch guard passes first). */
export async function gitBranchAt(ctx: GitWriteCtx, path: unknown, name: unknown, sha: unknown, doSwitch: unknown): Promise<Answer> {
  if (typeof name !== "string") return err(400, "invalid", "name is required");
  const bad = branchNameProblem(name);
  if (bad || !isBranchName(name)) return err(400, "invalid", bad ?? "Not a valid branch name");
  if (typeof sha !== "string" || !SHA.test(sha)) return err(400, "invalid", "sha must be a full commit hash");
  if (doSwitch !== undefined && typeof doSwitch !== "boolean") return err(400, "invalid", "switch must be true or false");
  const where = await repoFor(ctx, path);
  if (isAnswer(where)) return where;
  // the guards and the write as one step against every other write to this checkout (code review S7)
  return withRepoLock(where.repo, () => branchAt(ctx, path, name, sha, doSwitch));
}

async function branchAt(ctx: GitWriteCtx, path: unknown, name: string, sha: string, doSwitch: boolean | undefined): Promise<Answer> {
  const r = await writable(ctx, path);
  if (isAnswer(r)) return r;
  const commit = (await git(r.repo, ["rev-parse", "--verify", "--quiet", `${sha}^{commit}`]).catch(() => "")).trim();
  if (commit !== sha) return err(400, "invalid", "That hash isn't a commit in this repository.");
  const taken = await git(r.repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`]).then(() => true, () => false);
  if (taken) return err(409, "exists", "That name is taken");
  if (doSwitch) {
    const no = await switchRefusal(r.repo, sha);
    if (no) return no;
  }
  try {
    await git(r.repo, [...NOHOOKS, "branch", "--no-track", "--", name, sha]);
  } catch (e) {
    const m = String((e as Error).message ?? e);
    return /already exists/.test(m) ? err(409, "exists", "That name is taken") : err(400, "invalid", `Couldn't create the branch: ${m.slice(0, 200)}`);
  }
  if (!doSwitch) return { status: 200, body: { branch: name, sha, switched: false } };
  const from = await current(r.repo);
  const failed = await runSwitch(r.repo, name);
  if (failed) {
    const b = failed.body as { error: string; code: string };
    return { status: failed.status, body: { ...b, error: `${name} was created, but switching failed: ${b.error}`, created: true } };
  }
  return { status: 200, body: { branch: name, sha, switched: true, from } };
}

/** POST /api/git/switch {path, branch}: to an existing local branch, with a clean tree and nothing ignored in the way. */
export async function gitSwitch(ctx: GitWriteCtx, path: unknown, branch: unknown): Promise<Answer> {
  if (typeof branch !== "string" || !isBranchName(branch)) return err(400, "invalid", "A valid local branch name is required");
  // a Claude thread's or parallel step's branch: the app moves and deletes it (code review S6)
  if (isThreadBranch(branch)) return err(400, "thread_branch", "Branches under rae/ belong to Claude threads: switching to one isn't offered.");
  const where = await repoFor(ctx, path);
  if (isAnswer(where)) return where;
  return withRepoLock(where.repo, () => switchTo(ctx, path, branch));
}

async function switchTo(ctx: GitWriteCtx, path: unknown, branch: string): Promise<Answer> {
  const r = await writable(ctx, path);
  if (isAnswer(r)) return r;
  const target = await localBranch(r.repo, branch);
  if (isAnswer(target)) return target;
  const from = await current(r.repo);
  if (from === branch) return err(400, "invalid", `${branch} is already checked out.`);
  const no = await switchRefusal(r.repo, target);
  if (no) return no;
  const failed = await runSwitch(r.repo, branch);
  if (failed) return failed;
  return { status: 200, body: { branch, from, head: target } };
}

/**
 * /api/git/switch-check (GET), /branch-at and /switch (POST JSON, the server caps the body at
 * GIT_WRITE_BODY_MAX): what both servers answer; null for another route.
 */
export async function gitWriteRequest(sub: string, method: string | undefined, contentType: string, body: unknown, sp: URLSearchParams, ctx: GitWriteCtx): Promise<Answer | null> {
  if (!GIT_WRITE_ROUTES.has(sub)) return null;
  if (sub === "/switch-check") {
    if (method !== "GET" && method !== "HEAD" && method !== undefined) return err(405, "invalid", "GET only");
    const p = sp.get("path");
    if (!p) return err(400, "invalid", "path is required");
    const branch = sp.get("branch");
    const sha = sp.get("sha");
    if (branch !== null && !isBranchName(branch)) return err(400, "invalid", "Invalid branch");
    if (branch === null && (!sha || !SHA.test(sha))) return err(400, "invalid", "branch or sha is required");
    return { status: 200, body: await gitSwitchCheck(resolve(p), branch, sha) };
  }
  if (method !== "POST") return err(405, "invalid", "POST only");
  if (!contentType.startsWith("application/json")) return err(415, "invalid", "Content-Type must be application/json");
  const b = body as Record<string, unknown> | undefined;
  if (!b || typeof b !== "object" || Array.isArray(b)) return err(400, "invalid", "Invalid JSON body");
  return sub === "/branch-at" ? gitBranchAt(ctx, b.path, b.name, b.sha, b.switch) : gitSwitch(ctx, b.path, b.branch);
}
