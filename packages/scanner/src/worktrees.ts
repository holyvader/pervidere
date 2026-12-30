import { appSent, youGave } from "@pervidere/schema/say";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { PackageLabel, WorktreeInfo, WorktreeList, WorktreeRepo } from "@pervidere/schema";
import { isAppBranch, isStepBranch } from "@pervidere/schema/legacy";
import { pluginBranchError } from "@pervidere/schema/plugins";
import { type Answer, err, isAnswer } from "./answer.ts";
import { git, gitPath, GIT_MISSING, repoOf, resolveRef } from "./git.ts";
import { branchIssueOf, linkChat, linkIssue, operationIn, readBranchChats, readBranchIssues, repoFor, unsetIssue } from "./gitBranch.ts";
import { withRepoLock } from "./repoLock.ts";
import { findThread, hash20, isInside, NOHOOKS, real, relInside, resolveLaneTree, resolveThread, slugOf, type ThreadsCtx, validTitle } from "./threads.ts";

/*
 * The Projects panel (Bart 2026-12-18): every folder the app knows, grouped by repository, with every
 * worktree git lists for it — the main checkout, Claude threads' copies, parallel steps' copies, the
 * worktrees the app makes for a ticket ("Start work") and the user's own `git worktree add`s.
 *
 *   POST /api/git/worktrees        {paths}                             → WorktreeList (reads only)
 *   POST /api/git/worktree         {path, branch, base?, issue?, chat?} → {tree, dir, branch, base}
 *   POST /api/git/worktree-remove  {path, tree, branch?: boolean, force?: boolean} → {removed, branch?}
 *   POST /api/git/worktree-prune   {path}                              → {ok}
 *
 * The app's worktrees go in its own folder (`worktreesRootOf`), one folder per repository, named by the
 * branch. Writes run one at a time per repository (repoLock), hooks off. Removing refuses the main
 * checkout, a thread's or a parallel step's copy (they have their own finish), a folder where Claude
 * works, and uncommitted changes unless `force`.
 */

/** Folders asked about in one list, and worktrees read per repository. */
export const MAX_LIST_PATHS = 64;
export const MAX_TREES = 40;

/** Where the app's worktrees go: PERVIDERE_WORKTREES_DIR, else the servers' choice, else beside the threads' folder. */
export const worktreesRootOf = (ctx: ThreadsCtx & { worktreesRoot?: string }, env = process.env) => env.PERVIDERE_WORKTREES_DIR || ctx.worktreesRoot || join(resolve(ctx.threadsRoot, ".."), "worktrees");

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** A folder's package.json name and version (0.0.0 left out), or undefined. */
export function packageLabel(dir: string): PackageLabel | undefined {
  try {
    const v = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: unknown; version?: unknown };
    const name = typeof v.name === "string" && v.name.length <= 214 ? v.name : undefined;
    const version = typeof v.version === "string" && v.version.length <= 64 && v.version !== "0.0.0" ? v.version : undefined;
    return name || version ? { ...(name ? { name } : {}), ...(version ? { version } : {}) } : undefined;
  } catch {
    return undefined;
  }
}

interface Porcelain {
  path: string;
  head?: string;
  branch?: string;
  detached?: boolean;
  locked?: boolean;
  prunable?: boolean;
  bare?: boolean;
}

/** `git worktree list --porcelain` → its entries, the main worktree first. */
export function parseWorktreeList(out: string): Porcelain[] {
  return out
    .split(/\n\n+/)
    .map((block) => {
      const w: Porcelain = { path: "" };
      for (const line of block.split("\n")) {
        const sp = line.indexOf(" ");
        const key = sp < 0 ? line : line.slice(0, sp);
        const val = sp < 0 ? "" : line.slice(sp + 1);
        if (key === "worktree") w.path = val;
        else if (key === "HEAD") w.head = val;
        else if (key === "branch") w.branch = val.replace(/^refs\/heads\//, "");
        else if (key === "detached") w.detached = true;
        else if (key === "locked") w.locked = true;
        else if (key === "prunable") w.prunable = true;
        else if (key === "bare") w.bare = true;
      }
      return w;
    })
    .filter((w) => w.path);
}

/** `git status --porcelain=v2 --branch` → upstream, ahead / behind and the number of changed files. */
export function parseStatusV2(out: string): Pick<WorktreeInfo, "upstream" | "ahead" | "behind" | "changed"> {
  let upstream: string | undefined;
  let ahead: number | undefined;
  let behind: number | undefined;
  let changed = 0;
  for (const line of out.split("\n")) {
    if (!line) continue;
    if (line.startsWith("# branch.upstream ")) upstream = line.slice("# branch.upstream ".length);
    else if (line.startsWith("# branch.ab ")) {
      const m = /^# branch\.ab \+(\d+) -(\d+)/.exec(line);
      if (m) {
        ahead = Number(m[1]);
        behind = Number(m[2]);
      }
    } else if (!line.startsWith("#")) changed++;
  }
  return { ...(upstream ? { upstream } : {}), ...(ahead !== undefined ? { ahead, behind } : {}), changed };
}

/** The repository a folder is in: its top folder and common git dir (real paths), or undefined (no git). */
async function repoKeyOf(dir: string): Promise<{ top: string; common: string } | undefined> {
  try {
    const out = (await git(dir, ["rev-parse", "--show-toplevel", "--git-common-dir"])).trim().split("\n");
    const top = real(out[0]!.trim());
    const c = out[1]!.trim();
    return { top, common: real(isAbsolute(c) ? c : resolve(dir, c)) };
  } catch {
    return undefined;
  }
}

/** The Projects panel's list: each asked folder, its repository and that repository's worktrees. */
export async function listWorktrees(ctx: ThreadsCtx, paths: unknown): Promise<Answer> {
  if (!Array.isArray(paths) || paths.some((p) => typeof p !== "string" || !p || p.length > 4096)) return err(400, "invalid", appSent("paths", "a list of folders"));
  if (paths.length > MAX_LIST_PATHS) return err(400, "invalid", `At most ${MAX_LIST_PATHS} folders`);
  const body: WorktreeList = { repos: [], folders: [] };
  if (!gitPath()) body.error = GIT_MISSING;
  // folders → their repository (one key per common dir) and their place in it (a monorepo's package)
  const byKey = new Map<string, string>();
  for (const raw of [...new Set(paths as string[])]) {
    const p = real(raw);
    if (!isDir(p)) {
      body.folders.push({ path: raw, missing: true });
      continue;
    }
    const k = gitPath() ? await repoKeyOf(p) : undefined;
    const pkg = packageLabel(p);
    if (!k) {
      body.folders.push({ path: raw, ...(pkg ? { pkg } : {}) });
      continue;
    }
    const sub = relative(k.top, p).split(sep).join("/");
    body.folders.push({ path: raw, repo: k.common, ...(sub && relInside(sub) ? { sub } : {}), ...(pkg ? { pkg } : {}) });
    if (!byKey.has(k.common)) byKey.set(k.common, k.top);
  }
  body.repos = await Promise.all([...byKey].map(([key, top]) => readRepo(ctx, key, top)));
  return { status: 200, body };
}

async function readRepo(ctx: ThreadsCtx, key: string, anyTop: string): Promise<WorktreeRepo> {
  const [listed, info, issues, chats] = await Promise.all([git(anyTop, ["worktree", "list", "--porcelain"]).then(parseWorktreeList, () => [] as Porcelain[]), repoOf(anyTop).catch(() => undefined), readBranchIssues(anyTop), readBranchChats(anyTop)]);
  const all = listed.filter((w) => !w.bare);
  const top = all[0] ? real(all[0].path) : anyTop;
  const appRoot = real(worktreesRootOf(ctx));
  const read = all.slice(0, MAX_TREES);
  const worktrees = await Promise.all(
    read.map(async (w, i): Promise<WorktreeInfo> => {
      const tree = real(w.path);
      const missing = !!w.prunable || !isDir(tree);
      const base: WorktreeInfo = {
        tree,
        dir: tree,
        kind: "worktree",
        ...(w.branch ? { branch: w.branch } : {}),
        ...(w.head ? { head: w.head.slice(0, 7) } : {}),
        ...(w.detached ? { detached: true } : {}),
        ...(w.locked ? { locked: true } : {}),
        ...(missing ? { missing: true } : {}),
      };
      if (i === 0) base.kind = "main";
      else {
        const t = resolveThread(ctx, tree);
        const lane = t ? undefined : resolveLaneTree(ctx, tree);
        if (t) {
          base.kind = "thread";
          const rec = findThread(ctx, t.rootDir, t.id);
          base.thread = { rootDir: t.rootDir, id: t.id, title: rec?.title ?? t.id };
          if (rec?.dir && isDir(rec.dir)) base.dir = rec.dir;
        } else if (lane || (w.branch && isStepBranch(w.branch))) base.kind = "parallel";
        else if (isInside(appRoot, tree) && tree !== appRoot) base.app = true;
      }
      if (w.branch && Object.hasOwn(issues, w.branch)) base.issue = issues[w.branch];
      if (base.kind === "worktree" && w.branch && Object.hasOwn(chats, w.branch)) base.chat = chats[w.branch];
      if (missing) return base;
      const [st, op] = await Promise.all([
        git(tree, ["--no-optional-locks", "status", "--porcelain=v2", "--branch", "--untracked-files=normal", "--ignore-submodules=dirty"], undefined, 20_000).then(parseStatusV2, () => undefined),
        operationIn(tree).catch(() => undefined),
      ]);
      return { ...base, ...(st ?? {}), ...(op ? { operation: op } : {}) };
    }),
  );
  return {
    key,
    top,
    ...(info?.remote ? { remote: info.remote } : {}),
    ...(info?.defaultBranch ? { defaultBranch: info.defaultBranch } : {}),
    worktrees,
    ...(all.length > read.length ? { more: all.length - read.length } : {}),
  };
}

/** The folder a new worktree of `repo` for `branch` goes in: unused, inside the app's worktrees folder. */
export function worktreeFolder(root: string, repo: string, branch: string): string {
  const dir = join(root, `${slugOf(basename(repo))}-${hash20(real(repo)).slice(0, 6)}`);
  const name = branch
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "")
    .slice(0, 60) || "worktree";
  let out = join(dir, name);
  for (let n = 2; existsSync(out); n++) out = join(dir, `${name}-${n}`);
  return out;
}

/**
 * A new branch in a new worktree (Start work from a ticket, or New worktree…): `git worktree add -b`
 * from `base` (default: origin's default branch when known, else HEAD), hooks off; the ticket recorded
 * on the branch like Create branch does, and the chat that asked for it (`chat`, its title) beside it. The checkout the user has open isn't touched.
 */
export async function gitCreateWorktree(ctx: ThreadsCtx, path: unknown, name: unknown, base: unknown, issue: unknown, chat?: unknown): Promise<Answer> {
  const bad = pluginBranchError(name);
  if (bad) return err(400, "invalid", bad);
  const branch = name as string;
  if (base !== undefined && (typeof base !== "string" || !base || base.length > 200 || base.startsWith("-"))) return err(400, "invalid", youGave("The branch to start from", "a branch or commit"));
  if (chat !== undefined && !validTitle(chat)) return err(400, "invalid", youGave("The chat's title", "a thread's title"));
  const r = await repoFor(ctx, path);
  if (isAnswer(r)) return r;
  const k = await repoKeyOf(r.root);
  if (!k) return err(400, "not_repo", "This project isn't in git.");
  return withRepoLock(r.repo, async () => {
    const exists = await git(r.repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).then(() => true, () => false);
    if (exists) return err(409, "exists", `A branch named ${branch} already exists.`);
    let from = base as string | undefined;
    if (!from) {
      const info = await repoOf(r.repo).catch(() => undefined);
      const remote = info?.defaultBranch && info.remote ? `${info.remote.name}/${info.defaultBranch}` : undefined;
      from = remote && (await resolveRef(r.repo, remote).then(() => true, () => false)) ? remote : "HEAD";
    }
    let sha: string;
    try {
      sha = await resolveRef(r.repo, from);
    } catch {
      return err(400, "invalid", `Unknown branch or commit: ${from}`);
    }
    const root = worktreesRootOf(ctx);
    const tree = worktreeFolder(root, k.common.replace(/[\\/]\.git$/, ""), branch);
    try {
      mkdirSync(join(tree, ".."), { recursive: true });
      await git(r.repo, [...NOHOOKS, "worktree", "add", "--no-track", "-b", branch, tree, sha], undefined, 300_000);
    } catch (e) {
      const m = (e as Error).message;
      return /already exists/.test(m) ? err(409, "exists", `A branch named ${branch} already exists.`) : err(400, "invalid", `Couldn't create the worktree: ${m.trim().split("\n").pop()?.slice(0, 200)}`);
    }
    let linked = false;
    const link = issue === undefined ? undefined : branchIssueOf(issue);
    if (link) linked = await linkIssue(r.repo, branch, link);
    if (chat !== undefined) await linkChat(r.repo, branch, chat as string);
    const sub = relative(k.top, r.root);
    const dir = sub && relInside(sub) && isDir(join(tree, sub)) ? join(real(tree), sub) : real(tree);
    return { status: 200, body: { tree: real(tree), dir, branch, base: from, head: sha.slice(0, 7), linked } };
  });
}

/** Removes a worktree (never the main checkout, a thread's or a step's copy); its branch too when asked and merged (or `force`). */
export async function gitRemoveWorktree(ctx: ThreadsCtx, path: unknown, tree: unknown, withBranch: unknown, force: unknown): Promise<Answer> {
  if (typeof path !== "string" || !path || typeof tree !== "string" || !tree) return err(400, "invalid", "path and tree are required");
  const k = isDir(path) ? await repoKeyOf(real(path)) : undefined;
  if (!k) return err(400, "not_repo", "Not in a git repository");
  const t = real(tree);
  if (resolveThread(ctx, t)) return err(400, "thread", "This is an assistant thread's copy: finish the thread instead.");
  if (resolveLaneTree(ctx, t)) return err(400, "thread", "This is a parallel step's copy: it's removed when its flow finishes.");
  return withRepoLock(k.top, async () => {
    const listed = parseWorktreeList(await git(k.top, ["worktree", "list", "--porcelain"]).catch(() => ""));
    const i = listed.findIndex((w) => real(w.path) === t);
    if (i < 0) return err(404, "not_found", "Git doesn't list this worktree.");
    if (i === 0) return err(400, "main", "The main checkout can't be removed.");
    const w = listed[i]!;
    if (ctx.workingIn?.(t)) return err(409, "busy", "An assistant is working there. Try again when it's done.");
    if (isDir(t) && force !== true) {
      const st = await git(t, ["status", "--porcelain", "--untracked-files=normal"]).catch(() => "");
      if (st.trim()) return err(409, "dirty", "It has uncommitted changes.");
    }
    try {
      if (w.locked) await git(k.top, [...NOHOOKS, "worktree", "unlock", t]).catch(() => {});
      await git(k.top, [...NOHOOKS, "worktree", "remove", ...(force === true || !isDir(t) ? ["--force"] : []), t]);
    } catch (e) {
      if (isDir(t)) return err(400, "invalid", `Couldn't remove the worktree: ${(e as Error).message.trim().split("\n").pop()?.slice(0, 200)}`);
      await git(k.top, ["worktree", "prune"]).catch(() => {});
    }
    let branch: { name: string; deleted: boolean; note?: string } | undefined;
    if (withBranch === true && w.branch && !isAppBranch(w.branch)) {
      try {
        await git(k.top, [...NOHOOKS, "branch", force === true ? "-D" : "-d", "--", w.branch]);
        await unsetIssue(k.top, w.branch);
        branch = { name: w.branch, deleted: true };
      } catch (e) {
        const m = (e as Error).message;
        branch = { name: w.branch, deleted: false, note: /not fully merged/.test(m) ? `${w.branch} isn't merged: kept` : `Couldn't delete ${w.branch}` };
      }
    }
    return { status: 200, body: { removed: t, ...(branch ? { branch } : {}) } };
  });
}

/** `git worktree prune`: worktrees whose folder is gone leave the list. */
export async function gitPruneWorktrees(path: unknown): Promise<Answer> {
  if (typeof path !== "string" || !path || !isDir(path)) return err(400, "invalid", "path is required");
  const k = await repoKeyOf(real(path));
  if (!k) return err(400, "not_repo", "Not in a git repository");
  await withRepoLock(k.top, () => git(k.top, ["worktree", "prune"]));
  return { status: 200, body: { ok: true } };
}
