import { closeSync, existsSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { GitOverview, GitRequestList, GitStatus, GitStatusFile, GitTools, GitToolStatus, RequestSource, ReviewThreadList } from "@pervidere/schema";
import { type HostTool, listViaGh, listViaGlab, remoteRepo, requestsOfCommitViaGh, requestsOfCommitViaGlab, resetToolPaths, reviewViaGh, reviewViaGlab, SOURCES, toolFor, toolPath, toolStatus } from "./hostCli.ts";
import type { ScanDiffRequest } from "./job.ts";
import { fakeHostOn } from "./fakeHost.ts";
import { changedFiles, git, GIT_MISSING, gitPath, isBranchName, listBranches, listRequests, mergeBase, removeTrees, repoOf, repoRootOf, resolveRef, urlProvider } from "./git.ts";
import { withRepoLock } from "./repoLock.ts";

import { readBranchIssues } from "./gitBranch.ts";

export { gitPath, isBranchName, removeTrees };
export { GIT_BRANCH_BODY_MAX, GIT_BRANCH_ROUTES, gitBranchBodyMax, gitBranchRequest, gitCreateBranch, gitSetProvider, readBranchIssues } from "./gitBranch.ts";
export { GIT_LOG_ROUTES, gitLogRequest } from "./gitLog.ts";
export { GIT_WRITE_BODY_MAX, GIT_WRITE_ROUTES, gitBranchAt, gitInit, gitSwitch, gitSwitchCheck, gitWriteRequest, type GitWriteCtx } from "./gitWrite.ts";
export { GIT_COMMIT_BODY_MAX, GIT_COMMIT_ROUTES, gitCommit, gitCommitMessage, gitCommitRequest, gitPush } from "./gitCommit.ts";

/*
 * What the viewer's scan dialog asks about git (GET /api/git, /api/git/requests), shared by the
 * desktop app's server (Bun) and the Vite dev plugin (Node): plain git commands only.
 */


export const folderOf = (path: string) => (existsSync(path) && statSync(path).isFile() ? dirname(path) : path);

export async function gitOverview(path: string): Promise<GitOverview> {
  if (!gitPath()) return { repo: null, branches: [], error: GIT_MISSING };
  try {
    const info = await repoOf(folderOf(path));
    if (!info) return { repo: null, branches: [] };
    const [branches, status, issues] = await Promise.all([listBranches(info.root), git(info.root, ["status", "--porcelain", "--untracked-files=no"]), readBranchIssues(info.root)]);
    return { repo: { ...info, dirty: status.trim().length > 0 }, branches: branches.slice(0, 300), ...(Object.keys(issues).length ? { issues } : {}) };
  } catch (e) {
    return { repo: null, branches: [], error: (e as Error).message };
  }
}

/**
 * The Changes view's list (an editor's Source Control): the project folder's working tree against
 * `HEAD` (`against` "head"), or against the base branch from the merge-base ("base"). Whitespace
 * changes count. Read only: `diff`, `ls-files`, `rev-parse` and `merge-base`, nothing written.
 */
export async function gitStatus(path: string, against: GitStatus["against"] = "head"): Promise<GitStatus> {
  if (!gitPath()) return { repo: null, against, files: [], error: GIT_MISSING };
  try {
    const dir = realpathSync(folderOf(path));
    const info = await repoOf(dir);
    if (!info) return { repo: null, against, files: [] };
    const repo = { ...info, dirty: false };
    const head = (await git(info.root, ["rev-parse", "--verify", "--quiet", "HEAD"]).catch(() => "")).trim();
    // no commit yet (a fresh `git init`): every file is new, against git's empty tree, so the first
    // commit can be made from the Changes view (review #3)
    if (!head && against === "base") return { repo, against, files: [], error: "This repository has no commit yet: there's no base to compare with" };
    let compared: NonNullable<GitStatus["compared"]> = head ? { ref: "HEAD", sha: head } : { ref: "HEAD", sha: await emptyTree(info.root), unborn: true };
    if (against === "base") {
      const ref = info.defaultBranch;
      if (!ref) return { repo, against, files: [], error: "No base branch (no origin/HEAD, main or master)" };
      compared = { ref, sha: await mergeBase(info.root, await resolveRef(info.root, ref), head) };
    }
    const sub = relative(info.root, dir).split(sep).join("/");
    const prefix = sub ? `${sub}/` : "";
    const changes = await changedFiles(info.root, compared.sha, undefined, { whitespace: true, scope: sub || undefined });
    const files: GitStatusFile[] = changes
      .filter((f) => !/(^|\/)\.explorer\//.test(f.path))
      .map((f) => ({
        path: f.path.slice(prefix.length),
        status: f.untracked ? "untracked" : f.status,
        ...(f.from ? { from: f.from.startsWith(prefix) ? f.from.slice(prefix.length) : `${relative(dir, join(info.root, f.from)).split(sep).join("/")}` } : {}),
        additions: f.additions,
        deletions: f.deletions,
      }));
    files.sort((a, b) => a.path.localeCompare(b.path));
    repo.dirty = files.length > 0;
    return { repo, against, compared, files };
  } catch (e) {
    return { repo: null, against, files: [], error: why(e) };
  }
}

/** git's empty tree in this repository's hash (SHA-1 or SHA-256): what an unborn HEAD is compared with. */
export const EMPTY_TREE = { sha1: "4b825dc642cb6eb9a060e54bf8d69288fbee4904", sha256: "6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321" } as const;
export const emptyTree = async (root: string) => ((await git(root, ["rev-parse", "--show-object-format"]).catch(() => "")).trim() === "sha256" ? EMPTY_TREE.sha256 : EMPTY_TREE.sha1);

/** A git command's failure in one line (its last line of output usually says why). */
const why = (e: unknown) => ((e as Error).message ?? String(e)).trim().split("\n").filter(Boolean).pop() ?? "git failed";

/**
 * Fetch (as an IDE's "Fetch"): origin's branches and their newest commits, branches gone from origin
 * pruned. The checkout isn't touched. Then the repo as it is now.
 */
export async function gitFetch(path: string): Promise<GitOverview> {
  const info = await repoOf(folderOf(path)).catch(() => null);
  if (!info) return { repo: null, branches: [], error: "Not in a git repository" };
  if (!info.remote) return { ...(await gitOverview(path)), error: "No origin remote to fetch from" };
  try {
    await git(info.root, ["fetch", "--prune", "--quiet", info.remote.name], undefined, 180_000);
  } catch (e) {
    return { ...(await gitOverview(path)), error: `Couldn't fetch: ${why(e)}` };
  }
  return gitOverview(path);
}

/**
 * Update the project (as an IDE's "Update Project", the safe way): pull the checked-out branch from
 * its upstream, fast-forward only. Refused with uncommitted changes, a detached HEAD or a branch that
 * has diverged — nothing is merged or rebased here; the user does that in their own tools.
 */
export async function gitPull(path: string): Promise<GitOverview> {
  const now = await gitOverview(path);
  const repo = now.repo;
  if (!repo) return { ...now, error: now.error ?? "Not in a git repository" };
  if (!repo.branch) return { ...now, error: "Not on a branch (detached HEAD): nothing to update" };
  if (repo.dirty) return { ...now, error: "There are uncommitted changes: commit or stash them first" };
  try {
    // one write at a time in the checkout (code review S7)
    await withRepoLock(repo.root, () => git(repo.root, ["pull", "--ff-only", "--quiet"], undefined, 180_000));
  } catch (e) {
    const msg = why(e);
    return { ...(await gitOverview(path)), error: /not possible to fast-forward|diverg/i.test(msg) ? `${repo.branch} has diverged from its upstream: merge or rebase it in your own tools` : `Couldn't update: ${msg}` };
  }
  return gitOverview(path);
}

/** Tool statuses, briefly remembered (`auth status` may ask the host): per tool and host. */
const statusCache = new Map<string, { at: number; status: GitToolStatus }>();
const STATUS_TTL = 60_000;
export async function cachedStatus(tool: HostTool, host: string | undefined, cwd: string): Promise<GitToolStatus> {
  const key = `${tool}@${host ?? ""}`;
  const hit = statusCache.get(key);
  if (hit && Date.now() - hit.at < STATUS_TTL) return hit.status;
  const status = await toolStatus(tool, host, cwd);
  statusCache.set(key, { at: Date.now(), status });
  return status;
}
/** Forgets tool statuses and paths (after installing or logging in to one). */
export function refreshTools() {
  statusCache.clear();
  resetToolPaths();
}

/** The provider of a host the URL doesn't name: the CLI logged in to it (glab first, then gh), else the one that has it in its config. */
export function loginProvider(s: { gh: GitToolStatus; glab: GitToolStatus }): "github" | "gitlab" | undefined {
  if (s.glab.installed && s.glab.authed) return "gitlab";
  if (s.gh.installed && s.gh.authed) return "github";
  if (s.glab.configured) return "gitlab";
  if (s.gh.configured) return "github";
  return undefined;
}

/** What the Git panel says about a host neither the URL, the setting nor a CLI's login names (Bart: never "Couldn't ask GitLab: No GitHub or GitLab remote"). */
export const unknownHostMessage = (host: string | undefined) => `${host ?? "This remote's host"} isn't a known GitHub or GitLab host. Log in with glab/gh, or set the provider.`;
/** The answer when the remote's provider is set to None: nothing is asked of a host. */
export const PROVIDER_NONE = "This remote's provider is set to None: no pull or merge requests are asked for";

/**
 * The host CLIs for the folder's repo, the remote's provider and what Auto picks. The provider, in
 * order: the per-remote setting (`remote.origin.pervidereprovider`), the URL (github / gitlab in it), a CLI
 * logged in to the host (`auth status --hostname`, cached per host for a minute: `cachedStatus`),
 * else unknown. Auto = the provider's CLI when installed and logged in, else git; with the setting
 * None, git (and nothing is asked: see `gitRequests`).
 */
export async function gitTools(path: string): Promise<GitTools> {
  const info = await repoOf(folderOf(path)).catch(() => undefined);
  const r = info?.remote;
  const remote = r ? remoteRepo(r.url) : undefined;
  const cwd = info?.root ?? folderOf(path);
  // None: not even `auth status` (it asks the host's API): only whether the CLIs are there
  const quiet = (t: HostTool): GitToolStatus => (toolPath(t) ? { installed: true, path: toolPath(t)!, authed: false } : { installed: false });
  const [ghStatus, glabStatus] = r?.setting === "none" ? [quiet("gh"), quiet("glab")] : await Promise.all([cachedStatus("gh", remote?.host, cwd), cachedStatus("glab", remote?.host, cwd)]);
  const statuses = { gh: ghStatus, glab: glabStatus };
  // what Auto finds, the setting aside: the URL, else a CLI logged in to the host
  const byUrl = r ? urlProvider(r.url) : undefined;
  const byLogin = r && remote && !byUrl ? loginProvider(statuses) : undefined;
  const detected: GitTools["detected"] = byUrl ? { provider: byUrl, from: "url" } : byLogin ? { provider: byLogin, from: "login" } : undefined;
  let provider = r?.provider;
  let providerFrom: GitTools["providerFrom"] = r?.providerFrom;
  if (r && !provider && r.setting !== "none" && detected) {
    provider = detected.provider;
    providerFrom = detected.from;
  }
  const auto = provider && r?.setting !== "none" ? (toolFor(provider).find((t) => statuses[t].installed && statuses[t].authed) ?? "git") : "git";
  return {
    host: remote?.host,
    ...(r ? { remote: r.name } : {}),
    ...(provider ? { provider, providerFrom } : {}),
    ...(r?.setting ? { setting: r.setting } : {}),
    ...(detected ? { detected } : {}),
    gh: ghStatus,
    glab: glabStatus,
    auto,
    ...(fakeHostOn() ? { fake: true as const } : {}),
  };
}

/**
 * Pull / merge requests on origin. `git`: the refs the host publishes (`ls-remote`: open and closed,
 * no titles). `gh` / `glab`: open ones with title, author, target branch. `auto` (default): the
 * host's CLI when installed and logged in, else git — and git when the CLI fails (`fallback` says why).
 * Auto's git listing is for a known GitHub / GitLab host only; the provider set to None: nothing at all.
 */
export async function gitRequests(path: string, source: RequestSource = "auto"): Promise<GitRequestList> {
  if (!SOURCES.includes(source)) return { requests: [], source: "git", error: `Unknown source: ${source}` };
  const info = await repoOf(folderOf(path)).catch(() => undefined);
  const named = source === "auto" ? "git" : source;
  if (!info) return { requests: [], source: named, error: "Not in a git repository" };
  if (info.remote?.setting === "none") return { requests: [], source: named, fallback: PROVIDER_NONE };
  // a known provider's own kind of refs only (a GitLab host's refs/pull/* aren't its merge requests)
  const viaGit = async (fallback?: string, provider = info.remote?.provider): Promise<GitRequestList> => {
    try {
      if (!info.remote) return { requests: [], source: "git", error: "No origin remote", fallback };
      const refs = (await listRequests(info.root)).filter((r) => !provider || r.provider === provider);
      return { requests: refs.slice(0, 200).map((r) => ({ ...r, source: "git" as const })), source: "git", ...(fallback ? { fallback } : {}) };
    } catch (e) {
      return { requests: [], source: "git", error: (e as Error).message, fallback };
    }
  };
  if (source === "git") return viaGit();
  const remote = info.remote ? remoteRepo(info.remote.url) : undefined;
  if (!remote) return source === "auto" ? viaGit() : { requests: [], source, error: "No origin remote" };

  let tool: HostTool;
  // Auto's git listing is for a GitHub or GitLab host only: another host's refs/pull/* are no pull
  // requests of ours (spec F9.6: no host, no chips; test report m5). An explicit `git` still lists them.
  let known = info.remote?.provider;
  const autoGit = (fallback?: string) => (known ? viaGit(fallback, known) : Promise.resolve<GitRequestList>({ requests: [], source: "git", fallback: fallback ?? unknownHostMessage(remote.host) }));
  if (source === "auto") {
    const tools = await gitTools(path);
    known = tools.provider;
    if (!tools.provider) return autoGit();
    if (tools.auto === "git") {
      const wanted = toolFor(tools.provider)[0]!;
      return autoGit(tools[wanted].installed ? (tools[wanted].error ?? `${wanted} isn't logged in to ${remote.host}`) : `${wanted} isn't installed`);
    }
    tool = tools.auto;
  } else tool = source;

  try {
    const requests = tool === "gh" ? await listViaGh(info.root, remote) : await listViaGlab(info.root, remote);
    return { requests, source: tool };
  } catch (e) {
    const why = `${tool}: ${(e as Error).message}`;
    return source === "auto" ? autoGit(why) : { requests: [], source: tool, error: why };
  }
}

/**
 * The pull / merge requests that brought a commit in (open, merged or closed), through the host's
 * CLI only when Auto picks it (installed and logged in); otherwise an empty list with the reason in
 * `fallback`. Failures are an `error` in a 200: the panel shows a quiet line (spec F9).
 */
export async function gitCommitRequests(path: string, sha: string): Promise<GitRequestList> {
  const info = await repoOf(folderOf(path)).catch(() => undefined);
  if (!info) return { requests: [], source: "git", error: "Not in a git repository" };
  if (info.remote?.setting === "none") return { requests: [], source: "git", fallback: PROVIDER_NONE };
  const remote = info.remote ? remoteRepo(info.remote.url) : undefined;
  if (!remote) return { requests: [], source: "git", fallback: "No origin remote" };
  const tools = await gitTools(path);
  if (!tools.provider) return { requests: [], source: "git", fallback: unknownHostMessage(remote.host) };
  if (tools.auto === "git") {
    const wanted = toolFor(tools.provider)[0]!;
    return { requests: [], source: "git", fallback: tools[wanted].installed ? (tools[wanted].error ?? `${wanted} isn't logged in`) : `${wanted} isn't installed` };
  }
  const tool = tools.auto;
  try {
    const requests = tool === "gh" ? await requestsOfCommitViaGh(info.root, remote, sha) : await requestsOfCommitViaGlab(info.root, remote, sha);
    return { requests, source: tool };
  } catch (e) {
    return { requests: [], source: tool, error: e instanceof SyntaxError ? `${tool} answered something unexpected` : (e as Error).message };
  }
}

/**
 * A pull / merge request's review threads on lines, through the host's CLI (gh for GitHub, glab for
 * GitLab, logged in), with paths relative to the opened folder `path` (threads on files outside it
 * are left out). `url`: the request's page, for GitLab notes' links.
 */
export async function gitReviewThreads(path: string, provider: "github" | "gitlab", number: number, url?: string): Promise<ReviewThreadList> {
  if (!Number.isInteger(number) || number <= 0) return { threads: [], error: "Invalid request number" };
  const info = await repoOf(folderOf(path)).catch(() => undefined);
  if (!info) return { threads: [], error: "Not in a git repository" };
  const remote = info.remote ? remoteRepo(info.remote.url) : undefined;
  if (!remote) return { threads: [], error: "No origin remote" };
  if (info.remote?.setting === "none") return { threads: [], error: "This remote's provider is set to None: review comments aren't read" };
  const tool: HostTool = provider === "github" ? "gh" : "glab";
  const status = await cachedStatus(tool, remote.host, info.root);
  if (!status.installed) return { threads: [], source: tool, error: `${tool} isn't installed: review comments are read through it` };
  if (!status.authed) return { threads: [], source: tool, error: status.error ?? `${tool} isn't logged in` };
  try {
    // the notes' links are built on it: only the request's page on this remote's own host and project
    const safeUrl = url && isRequestUrl(url, { host: remote.host, provider, path: remote.path }) ? url : undefined;
    const threads = tool === "gh" ? await reviewViaGh(info.root, remote, number) : await reviewViaGlab(info.root, remote, number, safeUrl);
    // repo-relative → relative to the opened folder (which may be a package inside the repo)
    // (symlinked folders, /tmp → /private/tmp: whichever spelling sits inside the root)
    const real = (() => {
      try {
        return realpathSync(folderOf(path));
      } catch {
        return folderOf(path);
      }
    })();
    const rel = [relative(info.root, real), relative(info.root, folderOf(path))].find((r) => !r.startsWith("..") && !isAbsolute(r)) ?? "";
    const prefix = rel.split(sep).join("/");
    const inside = threads
      .filter((t) => !prefix || t.path.startsWith(`${prefix}/`))
      .map((t) => ({ ...t, path: prefix ? t.path.slice(prefix.length + 1) : t.path }));
    return { threads: inside, source: tool };
  } catch (e) {
    return { threads: [], source: tool, error: `${tool}: ${(e as Error).message}` };
  }
}

/**
 * A pull / merge request's page (what the CLIs link to): https, and a PR / MR path — nothing else is
 * opened. With `only` (the project's remote: its host, provider and path, from git config), also on
 * that host (no other port), in that project, with that provider's kind of path: a self-hosted
 * GitLab's MR page is accepted there because it's this project's detected host, never because a
 * request named it (no widening by what a caller sends).
 */
export function isRequestUrl(raw: string, only?: { host: string; provider: "github" | "gitlab"; path?: string }): boolean {
  try {
    const u = new URL(raw);
    if (!(u.protocol === "https:" && !u.username && !u.password && /^\/[^?#]+\/(pull|-\/merge_requests)\/\d+\/?$/.test(u.pathname))) return false;
    if (!only) return true;
    if (u.hostname.toLowerCase() !== only.host.toLowerCase() || u.port) return false;
    const kind = only.provider === "github" ? /\/pull\/\d+\/?$/ : /\/-\/merge_requests\/\d+\/?$/;
    return kind.test(u.pathname) && (!only.path || u.pathname.toLowerCase().startsWith(`/${only.path.toLowerCase()}/`));
  } catch {
    return false;
  }
}

/**
 * A ref a UI may send: never an option (`-…`), no whitespace, control characters or the characters git
 * forbids in ref names (except `name~N`); whether it exists is checked when it's resolved.
 */
function isSafeRef(v: string): boolean {
  if (!v || v.length > 250 || v.startsWith("-")) return false;
  const tilde = v.match(/^([\w./-]+)~\d{1,4}$/);
  const name = tilde ? tilde[1]! : v;
  for (const ch of name) {
    const c = ch.charCodeAt(0);
    if (c <= 0x20 || c === 0x7f || "~^:?*[\\".includes(ch)) return false;
  }
  return !name.includes("..");
}

/** The `diff` of a scan request body, checked: undefined when absent; throws on anything malformed. */
export function parseDiffRequest(raw: unknown): ScanDiffRequest | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object") throw new Error("diff must be an object");
  const d = raw as Record<string, unknown>;
  const ref = (k: string) => {
    const v = d[k];
    if (v === undefined || v === null || v === "") return undefined;
    if (typeof v !== "string" || !isSafeRef(v)) throw new Error(`Invalid ${k} ref`);
    return v;
  };
  const request = ref("request");
  if (request && !/^refs\/(pull|merge-requests)\/\d+\/head$/.test(request)) throw new Error("Invalid request ref");
  const against = d.against === "base" ? "base" : "merge-base";
  // what the CLI said about the request (shown, linked): plain strings, a request page link only
  let requestInfo: { title?: string; author?: string; url?: string } | undefined;
  if (request && d.requestInfo && typeof d.requestInfo === "object") {
    const r = d.requestInfo as Record<string, unknown>;
    // control characters become spaces
    const text = (v: unknown, max: number) => (typeof v === "string" && v ? [...v].map((c) => (c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f ? " " : c)).join("").slice(0, max) : undefined);
    const url = typeof r.url === "string" && isRequestUrl(r.url) ? r.url : undefined;
    requestInfo = { title: text(r.title, 300), author: text(r.author, 100), url };
  }
  return { base: ref("base"), head: ref("head"), request, ...(requestInfo ? { requestInfo } : {}), ...(d.worktree === true ? { worktree: true } : {}), against };
}

/** Most of a file sent for a code diff (bigger ones are cut, and say so). */
const SOURCE_MAX = 2 * 1024 * 1024;

/** Source-like files, nothing hidden: what quick open lists of a plugin language's files the project doesn't import. */
const READABLE = /\.(?:[cm]?[jt]sx?|json|css|scss|sass|less|svg|md|mdx|vue|svelte|astro|graphql|gql)$/i;
/** A hidden file or folder on the way (`.env`, `.ssh/`); `.` and `..` are left to the containment check. */
const HIDDEN_SEGMENT = /(?:^|[\\/])\.(?!\.?(?:[\\/]|$))/;
/**
 * Folders the code view never reads in, whatever the file: git's own store, and credential folders
 * (a project scanned from the home folder). Everything else in the project opens, as an IDE's would.
 */
const NEVER_READ = new Set([".git", ".ssh", ".gnupg", ".aws"]);

/** Whether the code view may read this working-tree file at all (its extension, no hidden folder). */
export const isReadableSource = (file: string): boolean => READABLE.test(file) && !HIDDEN_SEGMENT.test(file);
/** Whether the code view may open this project file (any file, dotfiles too, but nothing in `NEVER_READ`). */
export const isOpenableFile = (file: string): boolean => !!file && !file.split(/[\\/]/).some((part) => NEVER_READ.has(part));

/** How much of a file is looked at to tell binary from text (git's own rule: a NUL byte in it). */
const BINARY_SNIFF = 8000;
export const looksBinary = (bytes: Uint8Array): boolean => bytes.subarray(0, BINARY_SNIFF).includes(0);

export type SourceRead = { text: string; truncated?: boolean; missing?: boolean; binary?: boolean; size?: number };

/**
 * A working-tree file under `root`, read only if no folder on the way is one never read (`.git`,
 * `.ssh`…), and its real path (symlinks resolved) stays inside `root`'s. A binary file (an image, a
 * font) isn't sent: `binary` and its size; a long one only its first `SOURCE_MAX`.
 */
function readWorktree(root: string, file: string): SourceRead | { error: string } {
  if (!isOpenableFile(file)) return { error: "Not a file the code view opens" };
  const abs = resolve(root, file);
  if (!existsSync(abs)) return { text: "", missing: true };
  const realRoot = realpathSync(root);
  const real = realpathSync(abs);
  const rel = relative(realRoot, real);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return { error: "Outside the project folder" };
  const st = statSync(real);
  if (!st.isFile()) return { error: "Not a file" };
  const fd = openSync(real, "r");
  try {
    const buf = Buffer.alloc(Math.min(st.size, SOURCE_MAX));
    const n = readSync(fd, buf, 0, buf.length, 0);
    const bytes = buf.subarray(0, n);
    if (looksBinary(bytes)) return { text: "", binary: true, size: st.size };
    const text = bytes.toString("utf8");
    return st.size > SOURCE_MAX ? { text, truncated: true } : { text };
  } finally {
    closeSync(fd);
  }
}

/**
 * A file's text at a commit (`git show <sha>:<path>`), or in the working tree (`sha` = "worktree"),
 * for the viewer's code diff and code view. Outside a repository, the working tree only. `file` is relative to the scanned folder `dir` (it may climb out of it,
 * like a workspace package's `../../packages/ui/x.tsx`) but must stay inside the repo.
 */
export async function gitSource(dir: string, sha: string, file: string): Promise<SourceRead | { error: string }> {
  if (sha !== "worktree" && !/^[0-9a-f]{40,64}$/.test(sha)) return { error: "Not a commit sha" };
  if (!file || file.includes("\0") || isAbsolute(file)) return { error: "Invalid file" };
  // (only the repo's folder is needed: found on disk, no git process, so a file opens at once)
  const root = repoRootOf(folderOf(dir));
  if (!root) {
    // not a repository: the working tree only, and only inside the scanned folder
    if (sha !== "worktree") return { error: "Not in a git repository" };
    try {
      return readWorktree(folderOf(dir), file);
    } catch (e) {
      return { error: (e as Error).message };
    }
  }
  const abs = resolve(folderOf(dir), file);
  const rel = relative(root, abs);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return { error: "Outside the repository" };
  try {
    let text: string;
    if (sha === "worktree") {
      // the working tree: the same limits as outside a repository, within the repository
      return readWorktree(root, rel);
    } else {
      text = await git(root, ["show", `${sha}:${rel.split(sep).join("/")}`]).catch((e: Error) => {
        if (/does not exist|exists on disk, but not in/.test(e.message)) return "\0missing";
        throw e;
      });
      if (text === "\0missing") return { text: "", missing: true };
      if (!isOpenableFile(rel)) return { error: "Not a file the code view opens" };
      if (text.slice(0, BINARY_SNIFF).includes("\0")) return { text: "", binary: true, size: Buffer.byteLength(text) };
    }
    return text.length > SOURCE_MAX ? { text: text.slice(0, SOURCE_MAX), truncated: true } : { text };
  } catch (e) {
    return { error: (e as Error).message };
  }
}
