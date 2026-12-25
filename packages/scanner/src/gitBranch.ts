import { existsSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { ISSUE_KEYS, PROVIDER_KEYS } from "@pervidere/schema/legacy";
import { type BranchIssue, branchNameProblem, hasControlChar, PLUGIN_ID_RE, PLUGIN_ITEM_ID_RE, pluginBranchError } from "@pervidere/schema/plugins";
import { git } from "./git.ts";
import { withRepoLock } from "./repoLock.ts";
import { findThread, NOHOOKS, real, resolveLaneTree, resolveThread, type ThreadsCtx } from "./threads.ts";

/*
 * A plugin's "Create branch" (spec F5, review A7, design §17): a NEW branch at HEAD, switched to
 * (`git switch -c`, which never changes a file), hooks off, only in a project the app has read,
 * never in a thread's or parallel step's own copy, never while Claude works there or while a
 * merge / rebase / cherry-pick / bisect is in progress. The ticket it came from is recorded in
 * `git config --local branch.<name>.pervidereissue` (renames and deletes follow the branch; never pushed).
 * Both servers route POST /api/git/branch, /api/git/branch-issue and /api/git/provider here.
 */

export type Answer = { status: number; body: unknown };
export const err = (status: number, code: string, error: string): Answer => ({ status, body: { error, code } });

/** A ticket link as written by the app (lengths, https url, ids), else undefined. */
export function branchIssueOf(v: unknown): BranchIssue | undefined {
  const o = v as Record<string, unknown> | null;
  if (!o || typeof o !== "object") return undefined;
  const s = (x: unknown, max: number) => typeof x === "string" && x.length > 0 && x.length <= max && !hasControlChar(x);
  if (typeof o.plugin !== "string" || !PLUGIN_ID_RE.test(o.plugin) || typeof o.view !== "string" || !PLUGIN_ITEM_ID_RE.test(o.view) || !s(o.row, 200) || !s(o.kicker, 40) || !s(o.title, 300)) return undefined;
  let url: string | undefined;
  if (o.url !== undefined) {
    if (typeof o.url !== "string" || o.url.length > 2048) return undefined;
    try {
      const u = new URL(o.url);
      if (u.protocol !== "https:") return undefined;
      url = u.href;
    } catch {
      return undefined;
    }
  }
  const out: BranchIssue = { plugin: o.plugin, view: o.view, row: o.row as string, kicker: o.kicker as string, title: o.title as string, ...(url ? { url } : {}) };
  return JSON.stringify(out).length <= 1024 ? out : undefined;
}

/** Removes a branch's ticket link, under the app's old name too. */
export async function unsetIssue(repo: string, branch: string): Promise<void> {
  for (const key of ISSUE_KEYS) await git(repo, ["config", "--local", "--unset", `branch.${branch}.${key}`]).catch(() => {});
}
/** Keeps a branch's ticket link; whether git took it. */
export const linkIssue = (repo: string, branch: string, link: BranchIssue): Promise<boolean> => git(repo, ["config", "--local", `branch.${branch}.${ISSUE_KEYS[0]}`, JSON.stringify(link)]).then(() => true, () => false);

/** Every local branch's ticket link, from one `git config --get-regexp`; bad entries dropped. */
export async function readBranchIssues(root: string): Promise<Record<string, BranchIssue>> {
  // no prototype: a branch named `__proto__` or `constructor` is a plain key (code review N4)
  const out: Record<string, BranchIssue> = Object.create(null);
  let text = "";
  try {
    text = await git(root, ["config", "--local", "--get-regexp", `^branch\\..*\\.(${ISSUE_KEYS.join("|")})$`]);
  } catch {
    return out; // none (exit 1) or not a repo
  }
  for (const line of text.split("\n")) {
    const sp = line.indexOf(" ");
    if (sp < 0) continue;
    const key = line.slice(0, sp);
    const name = ISSUE_KEYS.find((k) => key.endsWith(`.${k}`));
    if (!name) continue;
    const branch = key.slice("branch.".length, -(name.length + 1));
    if (name !== ISSUE_KEYS[0] && Object.hasOwn(out, branch)) continue; // saved again under the new name
    try {
      const v = branchIssueOf(JSON.parse(line.slice(sp + 1)));
      if (v && branch) out[branch] = v;
    } catch {
      /* hand-edited: ignored */
    }
  }
  return out;
}

/** The project's repo, refusing what a plugin may never touch (A7). Also the Git panel's writes (gitWrite.ts). `flows`: the copy a flow's run works in is fine too (its commit, push and request steps). */
export async function repoFor(ctx: ThreadsCtx, path: unknown, flows = false): Promise<{ root: string; repo: string } | Answer> {
  if (typeof path !== "string" || !path) return err(400, "invalid", "path is required");
  const root = real(path);
  if (!existsSync(root) || !statSync(root).isDirectory()) return err(400, "invalid", `Not a folder: ${path}`);
  const thread = resolveThread(ctx, root);
  const rec = flows && thread ? findThread(ctx, thread.rootDir, thread.id) : undefined;
  const copy = rec?.flow && !rec.archived && !!rec.dir && real(rec.dir) === root ? rec : undefined;
  if ((thread && !copy) || resolveLaneTree(ctx, root)) return err(400, "thread", "Threads have their own branch: switch to Main first.");
  if (ctx.knownRoot && !ctx.knownRoot(copy?.rootDir ?? root)) return err(400, "invalid", `Not a project the app has read: ${path}`);
  try {
    return { root, repo: real((await git(root, ["rev-parse", "--show-toplevel"])).trim()) };
  } catch {
    return err(400, "not_repo", "This project isn't in git.");
  }
}
export const isAnswer = (x: unknown): x is Answer => !!x && typeof x === "object" && "status" in x;

/** A merge, rebase, cherry-pick, revert or bisect in progress, by the files git leaves in its folder. */
export async function operationIn(repo: string): Promise<string | undefined> {
  const d = (await git(repo, ["rev-parse", "--git-dir"])).trim();
  const dir = isAbsolute(d) ? d : join(repo, d);
  if (existsSync(join(dir, "rebase-merge")) || existsSync(join(dir, "rebase-apply"))) return "rebase";
  if (existsSync(join(dir, "MERGE_HEAD"))) return "merge";
  if (existsSync(join(dir, "CHERRY_PICK_HEAD"))) return "cherry-pick";
  if (existsSync(join(dir, "REVERT_HEAD"))) return "revert";
  if (existsSync(join(dir, "sequencer"))) return "cherry-pick or revert"; // a multi-commit one between picks
  if (existsSync(join(dir, "BISECT_LOG"))) return "bisect";
  return undefined;
}

/** Creates `name` at HEAD and switches to it; records `issue` on it when given and valid. */
export async function gitCreateBranch(ctx: ThreadsCtx, path: unknown, name: unknown, issue?: unknown): Promise<Answer> {
  const bad = pluginBranchError(name);
  if (bad) return err(400, "invalid", bad);
  const branch = name as string;
  const r = await repoFor(ctx, path);
  if (isAnswer(r)) return r;
  // one write at a time in the checkout (code review S7)
  return withRepoLock(r.repo, () => createBranch(ctx, r, branch, issue));
}

async function createBranch(ctx: ThreadsCtx, r: { root: string; repo: string }, branch: string, issue: unknown): Promise<Answer> {
  if (ctx.workingIn?.(r.root)) return err(409, "busy", "Claude is working in this project. Try again when it's done.");
  let head: string;
  try {
    head = (await git(r.repo, ["rev-parse", "--verify", "HEAD^{commit}"])).trim();
  } catch {
    return err(400, "not_repo", "This project has no commit yet.");
  }
  const op = await operationIn(r.repo);
  if (op) return err(409, "busy", `A ${op} is in progress. Finish it first.`);
  const exists = await git(r.repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).then(() => true, () => false);
  if (exists) return err(409, "exists", `A branch named ${branch} already exists.`);
  const from = (await git(r.repo, ["symbolic-ref", "--short", "-q", "HEAD"]).catch(() => "")).trim() || null;
  try {
    await git(r.repo, [...NOHOOKS, "switch", "--no-track", "-c", branch]);
  } catch (e) {
    const m = (e as Error).message;
    return /already exists/.test(m) ? err(409, "exists", `A branch named ${branch} already exists.`) : err(400, "invalid", `Couldn't create the branch: ${m.slice(0, 200)}`);
  }
  let linked = false;
  const link = issue === undefined ? undefined : branchIssueOf(issue);
  if (link) linked = await linkIssue(r.repo, branch, link);
  return { status: 200, body: { branch, from, head: head.slice(0, 7), linked } };
}

/**
 * Attaches a ticket to a local branch that exists (its link replaced), or removes its link when
 * `issue` is left out. Only the link changes: the branch keeps its name and its files.
 */
export async function gitBranchIssue(ctx: ThreadsCtx, path: unknown, branch: unknown, issue?: unknown): Promise<Answer> {
  if (typeof branch !== "string" || branchNameProblem(branch)) return err(400, "invalid", "A valid branch name is required");
  const link = issue === undefined ? undefined : branchIssueOf(issue);
  if (issue !== undefined && !link) return err(400, "invalid", "That isn't a ticket the app can keep");
  const r = await repoFor(ctx, path);
  if (isAnswer(r)) return r;
  if (!link) {
    await unsetIssue(r.repo, branch);
    return { status: 200, body: { ok: true } };
  }
  const exists = await git(r.repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).then(() => true, () => false);
  if (!exists) return err(404, "no_branch", `There's no branch named ${branch}.`);
  if (!(await linkIssue(r.repo, branch, link))) return err(500, "failed", "Git couldn't save the ticket on the branch");
  return { status: 200, body: { ok: true, linked: true } };
}

/** A remote's name as the Provider setting accepts it: what `git remote add` makes of ordinary names, nothing that reads as an option or a path. */
export const isRemoteName = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/.test(v) && !v.includes("..") && !v.endsWith(".") && !v.endsWith(".lock");
/** The values POST /api/git/provider takes: a provider, none (ask no host), or auto (the setting removed). */
export const PROVIDER_VALUES = ["github", "gitlab", "none", "auto"] as const;

/**
 * The Git panel's Provider setting (self-hosted GitLab / GitHub Enterprise, Bart 2026-12-16): written
 * to `git config --local remote.<name>.pervidereprovider` (github | gitlab | none; auto unsets it), like a
 * branch's ticket link — local to the clone, never pushed. Only in a project the app has read (not a
 * thread's copy), for a remote that exists, with a value from the list; the readOnlyGit guard refuses
 * `config` writes, so like the ticket link this runs outside it, as its own one-key write.
 */
export async function gitSetProvider(ctx: ThreadsCtx, path: unknown, remote: unknown, provider: unknown): Promise<Answer> {
  if (!isRemoteName(remote)) return err(400, "invalid", "A valid remote name is required");
  if (typeof provider !== "string" || !(PROVIDER_VALUES as readonly string[]).includes(provider)) return err(400, "invalid", "provider must be github, gitlab, none or auto");
  const r = await repoFor(ctx, path);
  if (isAnswer(r)) return r;
  const exists = await git(r.repo, ["config", "--local", "--get", `remote.${remote}.url`]).then((s) => !!s.trim(), () => false);
  if (!exists) return err(404, "no_remote", `There's no remote named ${remote}.`);
  const [key, oldKey] = PROVIDER_KEYS.map((k) => `remote.${remote}.${k}`) as [string, string];
  // Auto, or a new value: the key under the app's old name goes too (`--unset-all` of a key that isn't there fails: only when it's set)
  const unset = async (k: string) => (await git(r.repo, ["config", "--local", "--get-all", k]).then((v) => !!v.trim(), () => false)) && git(r.repo, ["config", "--local", "--unset-all", k]);
  try {
    await withRepoLock(r.repo, async () => {
      if (provider !== "auto") await git(r.repo, ["config", "--local", key, provider]);
      else await unset(key);
      await unset(oldKey);
    });
  } catch (e) {
    return err(400, "invalid", `Couldn't save the provider: ${(e as Error).message.slice(0, 200)}`);
  }
  return { status: 200, body: { remote, provider } };
}

/** The routes of `gitBranchRequest` (both servers send these here). */
export const GIT_BRANCH_ROUTES = new Set(["/branch", "/branch-issue", "/provider", "/worktrees", "/worktree", "/worktree-remove", "/worktree-prune", "/setup", "/setup-env", "/packages"]);

/** POST /api/git/branch {path, name, issue?}, /api/git/branch-issue {path, branch, issue?} and /api/git/provider {path, remote, provider}: what both servers answer. */
export async function gitBranchRequest(sub: string, method: string | undefined, contentType: string, body: unknown, ctx: ThreadsCtx): Promise<Answer> {
  if (method !== "POST") return err(405, "invalid", "POST only");
  if (!contentType.startsWith("application/json")) return err(415, "invalid", "Content-Type must be application/json");
  const b = body as Record<string, unknown> | undefined;
  if (!b || typeof b !== "object") return err(400, "invalid", "Invalid JSON body");
  if (sub === "/branch") return gitCreateBranch(ctx, b.path, b.name, b.issue);
  if (sub === "/branch-issue") return gitBranchIssue(ctx, b.path, b.branch, b.issue);
  if (sub === "/provider") return gitSetProvider(ctx, b.path, b.remote, b.provider);
  // the Projects panel (worktrees.ts)
  const wt = await import("./worktrees.ts");
  if (sub === "/worktrees") return wt.listWorktrees(ctx, b.paths);
  if (sub === "/worktree") return wt.gitCreateWorktree(ctx, b.path, b.branch, b.base, b.issue);
  if (sub === "/worktree-remove") return wt.gitRemoveWorktree(ctx, b.path, b.tree, b.branch, b.force);
  if (sub === "/worktree-prune") return wt.gitPruneWorktrees(b.path);
  // the Welcome tab (setup.ts)
  const setup = await import("./setup.ts");
  if (sub === "/setup") return setup.setupInfo(ctx, b.path);
  if (sub === "/setup-env") return setup.copyEnv(ctx, b.path);
  if (sub === "/packages") return (await import("./packages.ts")).packagesInfo(ctx, b.path, b.subfolders !== false);
  return err(404, "invalid", "Not found");
}
/** Every route's body stays small, but the Projects panel's list (64 folders of up to 4 KB each). */
export const GIT_BRANCH_BODY_MAX = 4 * 1024;
export const gitBranchBodyMax = (sub: string) => (sub === "/worktrees" ? 300 * 1024 : GIT_BRANCH_BODY_MAX);
