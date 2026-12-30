import { NOT_JSON, appSent } from "@pervidere/schema/say";
import { lstatSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type { GitSwitchCheck } from "@pervidere/schema";
import { type BranchIssue, branchNameProblem } from "@pervidere/schema/plugins";
import { type Answer, err, isAnswer } from "./answer.ts";
import { git, isBranchName, readOnlyGit, repoOf } from "./git.ts";
import { branchIssueOf, linkIssue, operationIn, repoFor } from "./gitBranch.ts";
import { withRepoLock } from "./repoLock.ts";
import { finishingIn, isThreadBranch, NOHOOKS, real, resolveLaneTree, resolveThread, type ThreadsCtx } from "./threads.ts";

/*
 * The Git panel's only writes (spec F11, review A21–A23, design §3): a new branch at a commit
 * (`git branch --no-track`, the working tree, index and HEAD untouched) and a switch to a local
 * branch (`git switch --no-guess`), only with a clean tree and when no file git ignores would be
 * overwritten. Guards as the plugin's Create branch (gitBranch.ts): a project the app has read, never
 * a thread's copy, never while Claude works there or a scan runs, never during a merge / rebase…,
 * hooks off. Never `--force`, `--merge` or `--detach`. Everything is checked before a git write runs.
 * `GET /switch-check` is a read (under `readOnlyGit`); the two POSTs are the only code of the panel
 * not run under it. Both servers route /api/git/switch-check, /branch-at and /switch here.
 *
 * A switch also takes a remote branch (`origin/main`, the top bar's branch picker): its local twin is
 * checked out, or made first as a tracking branch at the remote's commit (`git branch --track`). With
 * uncommitted changes it is refused unless the person chose "Stash and check out" (`stash: true`):
 * then `git stash push` (tracked files, nothing is ever discarded) runs right before the switch, and is
 * popped back if the switch fails.
 *
 * `POST /init` (owner feedback OF2, the menu bar's Git → Initialize Git Repository and the "no
 * repository" empty states): `git init` in a project folder the app has read that isn't in any
 * repository yet; the default branch is git's own (`init.defaultBranch`).
 */

export interface GitWriteCtx extends ThreadsCtx {
  /** A scan is running (the desktop server's `scanning`, the Vite plugin's `running`): writes wait (A21). */
  scanning?: () => boolean;
}

export const GIT_WRITE_ROUTES = new Set(["/switch-check", "/branch-at", "/switch", "/init"]);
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

/** What a switch to `branch` checks out: the local branch (`local`), at `sha`; `track`: the remote branch to make it from first. */
interface Target {
  local: string;
  sha: string;
  track?: string;
}

const commitOf = async (repo: string, ref: string) => (await git(repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).catch(() => "")).trim();

/**
 * The local branch a switch to `branch` checks out, or why not: a local branch by that name; else a
 * remote one (`origin/main`): its local twin (`main`) when there is one, else a new tracking branch.
 */
async function targetOf(repo: string, branch: unknown): Promise<Target | Answer> {
  if (typeof branch !== "string" || !isBranchName(branch)) return err(400, "invalid", "A valid branch name is required");
  const sha = await commitOf(repo, `refs/heads/${branch}`);
  if (sha) return { local: branch, sha };
  const slash = branch.indexOf("/");
  const remoteSha = slash > 0 ? await commitOf(repo, `refs/remotes/${branch}`) : "";
  if (!remoteSha || branch.endsWith("/HEAD")) return err(400, "invalid", `There is no branch named ${branch}.`);
  const local = branch.slice(slash + 1);
  if (!isBranchName(local)) return err(400, "invalid", `There is no branch named ${branch}.`);
  const twin = await commitOf(repo, `refs/heads/${local}`);
  return twin ? { local, sha: twin } : { local, sha: remoteSha, track: branch };
}

/** Commits the remote branch has that its local twin doesn't (the dialog's "behind origin by N"). */
async function behindBy(repo: string, local: string, remote: string): Promise<number> {
  const n = await git(repo, ["rev-list", "--count", `refs/heads/${local}..refs/remotes/${remote}`]).catch(() => "0");
  return Number(n.trim()) || 0;
}

/** GET /api/git/switch-check?path&branch (or &sha): the confirmation's counts and refusals, read only. */
export function gitSwitchCheck(path: string, branch: string | null, sha: string | null): Promise<GitSwitchCheck> {
  return readOnlyGit("the switch check", async () => {
    const none: GitSwitchCheck = { files: 0, dirty: [], clobber: [] };
    try {
      const info = await repoOf(path);
      if (!info) return { ...none, error: "This project isn't in git." };
      let target: string;
      let extra: Pick<GitSwitchCheck, "local" | "create" | "behind"> = {};
      if (branch !== null) {
        const t = await targetOf(info.root, branch);
        if (isAnswer(t)) return { ...none, error: (t.body as { error: string }).error };
        target = t.sha;
        if (t.local !== branch || t.track) {
          extra = { local: t.local, ...(t.track ? { create: true } : {}) };
          const behind = t.track ? 0 : await behindBy(info.root, t.local, branch);
          if (behind) extra.behind = behind;
        }
      } else if (sha && SHA.test(sha)) target = sha;
      else return { ...none, error: "branch or sha is required" };
      const [dirty, d] = await Promise.all([dirtyFiles(info.root), switchDiff(info.root, target)]);
      return { files: d.files.length, dirty: dirty.slice(0, SHOWN), clobber: d.clobber.slice(0, SHOWN), ...extra };
    } catch (e) {
      return { ...none, error: String((e as Error).message ?? e).split("\n")[0]!.slice(0, 200) };
    }
  });
}

/** The switch's guards for a target commit: uncommitted changes (unless they'll be stashed), ignored files in the way (A21, A22). */
async function switchRefusal(repo: string, target: string, stash = false): Promise<Answer | undefined> {
  const dirty = await dirtyFiles(repo);
  if (dirty.length && !stash) return { status: 409, body: { error: "There are uncommitted changes: commit or stash them first.", code: "dirty", files: dirty.slice(0, SHOWN) } };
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
export async function writable(ctx: GitWriteCtx, path: unknown, flows = false): Promise<{ root: string; repo: string } | Answer> {
  const r = await repoFor(ctx, path, flows);
  if (isAnswer(r)) return r;
  // anywhere in the repository: a monorepo opened as two projects shares one checkout (code review S5)
  if (ctx.workingIn?.(r.root) || ctx.workingIn?.(r.repo)) return err(409, "busy", "An assistant is working in this project: try again when it's done.");
  if (ctx.scanning?.()) return err(409, "busy", "A read is running: try again in a moment.");
  // a thread's Apply writes a patch into this checkout (code review S7)
  if (finishingIn(r.root) || finishingIn(r.repo)) return err(409, "busy", "An assistant's thread is being finished here: try again in a moment.");
  const op = await operationIn(r.repo).catch(() => undefined);
  if (op) return err(409, "busy", `A ${op} is in progress. Finish it first.`);
  return r;
}

const current = async (repo: string) => (await git(repo, ["symbolic-ref", "--short", "-q", "HEAD"]).catch(() => "")).trim() || null;

/** POST /api/git/branch-at {path, name, sha, switch?, issue?}: a new branch at the commit, with its ticket; switched to only when asked (and every switch guard passes first). */
export async function gitBranchAt(ctx: GitWriteCtx, path: unknown, name: unknown, sha: unknown, doSwitch: unknown, issue?: unknown): Promise<Answer> {
  if (typeof name !== "string") return err(400, "invalid", "name is required");
  const bad = branchNameProblem(name);
  if (bad || !isBranchName(name)) return err(400, "invalid", bad ?? "Not a valid branch name");
  if (typeof sha !== "string" || !SHA.test(sha)) return err(400, "invalid", appSent("sha", "a full commit hash"));
  if (doSwitch !== undefined && typeof doSwitch !== "boolean") return err(400, "invalid", appSent("switch", "true or false"));
  const link = issue === undefined ? undefined : branchIssueOf(issue);
  if (issue !== undefined && !link) return err(400, "invalid", "That isn't a ticket the app can keep");
  const where = await repoFor(ctx, path);
  if (isAnswer(where)) return where;
  // the guards and the write as one step against every other write to this checkout (code review S7)
  return withRepoLock(where.repo, () => branchAt(ctx, path, name, sha, doSwitch, link));
}

async function branchAt(ctx: GitWriteCtx, path: unknown, name: string, sha: string, doSwitch: boolean | undefined, link: BranchIssue | undefined): Promise<Answer> {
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
  const linked = link ? { linked: await linkIssue(r.repo, name, link) } : {};
  if (!doSwitch) return { status: 200, body: { branch: name, sha, switched: false, ...linked } };
  const from = await current(r.repo);
  const failed = await runSwitch(r.repo, name);
  if (failed) {
    const b = failed.body as { error: string; code: string };
    return { status: failed.status, body: { ...b, error: `${name} was created, but switching failed: ${b.error}`, created: true } };
  }
  return { status: 200, body: { branch: name, sha, switched: true, from, ...linked } };
}

/** POST /api/git/switch {path, branch, stash?}: to a local branch, or a remote one's local twin (made when missing), with nothing ignored in the way; uncommitted changes stashed first only when asked. */
export async function gitSwitch(ctx: GitWriteCtx, path: unknown, branch: unknown, stash?: unknown): Promise<Answer> {
  if (typeof branch !== "string" || !isBranchName(branch)) return err(400, "invalid", "A valid branch name is required");
  if (stash !== undefined && typeof stash !== "boolean") return err(400, "invalid", appSent("stash", "true or false"));
  const where = await repoFor(ctx, path);
  if (isAnswer(where)) return where;
  return withRepoLock(where.repo, () => switchTo(ctx, path, branch, !!stash));
}

const STASH_NOTE = (to: string, from: string | null) => `Pervidere: changes on ${from ?? "a detached HEAD"} before checking out ${to}`;

async function switchTo(ctx: GitWriteCtx, path: unknown, branch: string, stash: boolean): Promise<Answer> {
  const r = await writable(ctx, path);
  if (isAnswer(r)) return r;
  const target = await targetOf(r.repo, branch);
  if (isAnswer(target)) return target;
  // a Claude thread's or parallel step's branch: the app moves and deletes it (code review S6)
  if (isThreadBranch(target.local) || isThreadBranch(branch)) return err(400, "thread_branch", "Branches under pervidere/ belong to assistant threads: switching to one isn't offered.");
  const from = await current(r.repo);
  if (from === target.local) return err(400, "invalid", `${target.local} is already checked out.`);
  const no = await switchRefusal(r.repo, target.sha, stash);
  if (no) return no;
  // the changes saved first (only tracked files: untracked ones stay where they are, as a switch leaves them)
  let stashed: string | undefined;
  if (stash && (await dirtyFiles(r.repo)).length) {
    stashed = STASH_NOTE(target.local, from);
    try {
      await git(r.repo, [...NOHOOKS, "stash", "push", "--quiet", "--message", stashed]);
    } catch (e) {
      return err(400, "invalid", `Couldn't stash the changes: ${String((e as Error).message ?? e).trim().slice(0, 200)}`);
    }
  }
  const undo = async (failed: Answer): Promise<Answer> => {
    if (!stashed) return failed;
    const back = await git(r.repo, [...NOHOOKS, "stash", "pop", "--index", "--quiet"]).then(() => true, () => false);
    const b = failed.body as { error: string; code: string };
    return { status: failed.status, body: { ...b, error: back ? `${b.error} Your changes are back as they were.` : `${b.error} Your changes are saved in the stash “${stashed}”.`, ...(back ? {} : { stashed }) } };
  };
  if (target.track) {
    try {
      await git(r.repo, [...NOHOOKS, "branch", "--track", "--", target.local, `refs/remotes/${target.track}`]);
    } catch (e) {
      return undo(err(400, "invalid", `Couldn't create ${target.local}: ${String((e as Error).message ?? e).trim().slice(0, 200)}`));
    }
  }
  const failed = await runSwitch(r.repo, target.local);
  if (failed) return undo(failed);
  return { status: 200, body: { branch: target.local, from, head: target.sha, ...(target.track ? { created: true, tracking: target.track } : {}), ...(stashed ? { stashed } : {}) } };
}

/**
 * POST /api/git/init {path}: a new repository in the project folder (`git init`, git's default
 * branch). Only an absolute path to a folder (not a symbolic link) that is a project the app has
 * read, never a thread's or parallel step's copy, never while Claude works there, a scan runs or a
 * thread is being finished, and never where a `.git` entry exists or the folder is already inside
 * a repository. Checked and run under the folder's repository lock.
 */
export async function gitInit(ctx: GitWriteCtx, path: unknown): Promise<Answer> {
  if (typeof path !== "string" || !path || !isAbsolute(path) || path.includes("\0")) return err(400, "invalid", "An absolute path is required");
  const given = resolve(path);
  let kind: "dir" | "link" | "other";
  try {
    const st = lstatSync(given);
    kind = st.isSymbolicLink() ? "link" : st.isDirectory() ? "dir" : "other";
  } catch {
    return err(400, "invalid", `Not a folder: ${path}`);
  }
  if (kind === "link") return err(400, "invalid", "The project folder is a symbolic link: open the folder it points to instead.");
  if (kind !== "dir") return err(400, "invalid", `Not a folder: ${path}`);
  const root = real(given);
  if (resolveThread(ctx, root) || resolveLaneTree(ctx, root)) return err(400, "thread", "An assistant thread's copy is always in git.");
  if (ctx.knownRoot && !ctx.knownRoot(root)) return err(400, "invalid", `Not a project the app has read: ${path}`);
  return withRepoLock(root, async () => {
    if (ctx.workingIn?.(root)) return err(409, "busy", "An assistant is working in this project: try again when it's done.");
    if (ctx.scanning?.()) return err(409, "busy", "A read is running: try again in a moment.");
    if (finishingIn(root)) return err(409, "busy", "An assistant's thread is being finished here: try again in a moment.");
    if (onDisk(join(root, ".git"))) return err(409, "exists", "This folder already has a .git entry.");
    const top = (await git(root, ["rev-parse", "--show-toplevel"]).catch(() => "")).trim();
    if (top) return err(409, "exists", `This folder is already in a git repository (${top}).`);
    try {
      await git(root, [...NOHOOKS, "init", "--quiet"]);
    } catch (e) {
      return err(400, "invalid", `Couldn't initialize the repository: ${String((e as Error).message ?? e).trim().slice(0, 200)}`);
    }
    const branch = await current(root);
    return { status: 200, body: { root, branch } };
  });
}

/**
 * /api/git/switch-check (GET), /branch-at, /switch and /init (POST JSON, the server caps the body at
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
  if (!contentType.startsWith("application/json")) return err(415, "invalid", NOT_JSON);
  const b = body as Record<string, unknown> | undefined;
  if (!b || typeof b !== "object" || Array.isArray(b)) return err(400, "invalid", "Invalid JSON body");
  if (sub === "/init") return gitInit(ctx, b.path);
  return sub === "/branch-at" ? gitBranchAt(ctx, b.path, b.name, b.sha, b.switch, b.issue) : gitSwitch(ctx, b.path, b.branch, b.stash);
}
