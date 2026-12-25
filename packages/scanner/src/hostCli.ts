import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import type { GitRequest, GitToolStatus, RequestSource, ReviewThread } from "@pervidere/schema";
import { fakeHostOn, fakeHostRun, fakeToolPath } from "./fakeHost.ts";

/*
 * Optional: the GitHub CLI (`gh`) and GitLab CLI (`glab`), for what git doesn't know about pull /
 * merge requests — title, author, draft, target branch, link — and to list open ones only. They're
 * asked for the list only: commits are still fetched with plain git (refs/pull/N/head,
 * refs/merge-requests/N/head), so the repo isn't changed. They use their own logins: no token is
 * read here. Commands run without a shell, user input never becomes an option.
 */

export type HostTool = "gh" | "glab";

const ENV_OVERRIDE: Record<HostTool, string> = { gh: "PERVIDERE_GH", glab: "PERVIDERE_GLAB" };
const found = new Map<HostTool, string | null>();

/** Where `gh` / `glab` is: `PERVIDERE_GH` / `PERVIDERE_GLAB`, Homebrew (apps from the Finder get a bare PATH), PATH. Null when missing. */
export function toolPath(tool: HostTool): string | null {
  // the test world (PERVIDERE_FAKE_HOST=1): nothing is looked up on disk
  if (fakeHostOn()) return fakeToolPath(tool);
  if (found.has(tool)) return found.get(tool)!;
  const exe = process.platform === "win32" ? `${tool}.exe` : tool;
  const env = process.env[ENV_OVERRIDE[tool]];
  const candidates = [
    ...(env ? [env] : []),
    ...(process.platform === "darwin" ? [`/opt/homebrew/bin/${tool}`, `/usr/local/bin/${tool}`] : []),
    ...(process.env.PATH ?? "").split(delimiter).filter(Boolean).map((d) => join(d, exe)),
    ...(process.platform === "linux" ? [`/usr/bin/${tool}`, `/snap/bin/${tool}`, `/home/linuxbrew/.linuxbrew/bin/${tool}`] : []),
  ];
  const path = candidates.find((p) => existsSync(p)) ?? null;
  found.set(tool, path);
  return path;
}

/** Forgets where the tools are (tests, or after the user installed one). */
export const resetToolPaths = () => found.clear();

class ToolError extends Error {
  constructor(
    message: string,
    readonly code?: number,
    /** What it printed (stderr, then stdout): `auth status` names the hosts it knows. */
    readonly output = "",
  ) {
    super(message);
  }
}

/**
 * The host a CLI call is for, in its environment too (`GH_HOST` for gh, `GITLAB_HOST` for glab): the
 * calls name it already (`--hostname`, `-R host/owner/repo`, `-R https://host/path`), the variable
 * covers anything that falls back to the default host (gitlab.com / github.com). Verified with glab
 * 1.140 and gh 2.89: `glab api` with `GITLAB_HOST=h` asks https://h/api/v4/…, `gh api` with
 * `GH_HOST=h` asks https://h/api/v3/….
 */
export function hostEnv(tool: HostTool, host: string | undefined): Record<string, string> {
  if (!host || !/^[a-z0-9][a-z0-9.-]*(:\d{1,5})?$/i.test(host)) return {};
  return tool === "gh" ? { GH_HOST: host } : { GITLAB_HOST: host };
}

/** A failed CLI's one-line reason: its first real line (not glab's "ERROR" banner or a deprecation warning). */
export function failureLine(tool: HostTool, stderr: string): string {
  const lines = stderr.split("\n").map((l) => l.trim()).filter((l) => l && l !== "ERROR" && !/^DEPRECATION WARNING/i.test(l));
  return lines[0] ?? `${tool} failed`;
}

/** Runs `gh` / `glab` (no shell); `input` goes to its standard input (`api --input -`); `host` → `hostEnv`. */
export function run(tool: HostTool, args: string[], cwd: string, timeoutMs = 20_000, input?: string, host?: string): Promise<string> {
  const bin = toolPath(tool);
  if (!bin) return Promise.reject(new ToolError(`${tool} isn't installed`));
  const forHost = hostEnv(tool, host);
  if (fakeHostOn()) return fakeHostRun(tool, args, timeoutMs, forHost, input).catch((e: Error) => Promise.reject(new ToolError(e.message, 1, e.message)));
  return new Promise((ok, fail) => {
    const child = execFile(
      bin,
      args,
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
        // never prompt, never page, never check for updates, plain output
        env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", GH_PAGER: "", NO_COLOR: "1", NO_PROMPT: "1", GLAB_CHECK_UPDATE: "false", GLAB_NO_PROMPT: "1", PAGER: "cat", ...forHost },
      },
      (err, stdout, stderr) => {
        if (!err) return ok(String(stdout));
        const msg = err.killed ? `${tool} timed out` : failureLine(tool, String(stderr));
        fail(new ToolError(msg, typeof err.code === "number" ? err.code : undefined, `${String(stderr)}\n${String(stdout)}`));
      },
    );
    if (input === undefined) return;
    // a CLI that ends before reading it breaks the pipe: its exit says why
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

/**
 * Runs `gh` / `glab` and resolves with what it printed (stderr, then stdout) and whether it exited 0,
 * never rejecting for a non-zero exit: `auth status` (no host) exits 1 when any host fails, and
 * still names every host it knows. Rejects only when the tool is missing.
 */
export function runOutput(tool: HostTool, args: string[], cwd: string, timeoutMs = 15_000): Promise<{ ok: boolean; output: string }> {
  const bin = toolPath(tool);
  if (!bin) return Promise.reject(new ToolError(`${tool} isn't installed`));
  if (fakeHostOn())
    return fakeHostRun(tool, args, timeoutMs).then(
      (out) => ({ ok: true, output: out }),
      (e: Error) => ({ ok: false, output: e.message }),
    );
  return new Promise((ok) => {
    execFile(
      bin,
      args,
      { cwd, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, windowsHide: true, env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", GH_PAGER: "", NO_COLOR: "1", NO_PROMPT: "1", GLAB_CHECK_UPDATE: "false", GLAB_NO_PROMPT: "1", PAGER: "cat" } },
      (err, stdout, stderr) => ok({ ok: !err, output: err?.killed ? `${tool} timed out` : `${String(stderr)}\n${String(stdout)}` }),
    );
  });
}

/** The host and project path of a remote URL: `https://github.com/a/b.git`, `git@gitlab.com:g/s/p.git`, `ssh://git@host:22/a/b`. */
export function remoteRepo(url: string): { host: string; path: string } | undefined {
  const scp = url.match(/^[\w.-]+@([^:/]+):(.+?)(?:\.git)?\/?$/);
  if (scp) return { host: scp[1]!.toLowerCase(), path: scp[2]! };
  try {
    const u = new URL(url);
    const path = u.pathname.replace(/^\/+/, "").replace(/\.git\/?$/, "").replace(/\/+$/, "");
    return u.hostname && path ? { host: u.hostname.toLowerCase(), path } : undefined;
  } catch {
    return undefined;
  }
}

/** Whether a tool is installed and logged in for `host` (`gh auth status --hostname`, `glab auth status --hostname`). */
export async function toolStatus(tool: HostTool, host: string | undefined, cwd: string): Promise<GitToolStatus> {
  const path = toolPath(tool);
  if (!path) return { installed: false };
  const version = await run(tool, ["--version"], cwd, 5_000).then(
    (s) => s.match(/\d+\.\d+(\.\d+)?/)?.[0],
    () => undefined,
  );
  if (!host) return { installed: true, path, version, authed: false, error: "No origin remote to log in to" };
  // glab prints its status to stderr and exits non-zero when not logged in; gh likewise
  const status = await run(tool, ["auth", "status", "--hostname", host], cwd, 15_000, undefined, host).then(
    () => ({ authed: true, configured: false, why: "" }),
    (e: ToolError) => ({ authed: false, configured: namesHost(e.output ?? "", host), why: e.message }),
  );
  if (status.authed) return { installed: true, path, version, authed: true };
  // the host is in the CLI's config, but logging in failed (an expired token, the host unreachable)
  if (status.configured) return { installed: true, path, version, authed: false, configured: true, error: `${tool} couldn't log in to ${host}: ${status.why}. Run \`${tool} auth login --hostname ${host}\`` };
  return { installed: true, path, version, authed: false, error: `${tool} isn't logged in to ${host}: run \`${tool} auth login --hostname ${host}\`` };
}

/**
 * Whether `auth status --hostname H`'s output names H as a host it has in its config: both CLIs print
 * the host alone on a line, then its checks (glab 1.140: "x H: API call failed…"; gh 2.89: "X Failed
 * to log in to H account …"). A host it doesn't know is only named inside a sentence ("x H has not been
 * authenticated with glab", "You are not logged into any GitHub hosts").
 */
export const namesHost = (output: string, host: string): boolean => output.split("\n").some((l) => l.trim().toLowerCase() === host.toLowerCase());

interface GhPr {
  number: number;
  title: string;
  author?: { login?: string };
  headRefOid: string;
  headRefName?: string;
  baseRefName?: string;
  isDraft?: boolean;
  url?: string;
  updatedAt?: string;
}

/** Open pull requests, newest first, from `gh pr list` (the repo named explicitly: `-R host/owner/repo`). */
export async function listViaGh(root: string, remote: { host: string; path: string }, limit = 100): Promise<GitRequest[]> {
  const out = await run("gh", ["pr", "list", "-R", `${remote.host}/${remote.path}`, "--state", "open", "--limit", String(limit), "--json", "number,title,author,headRefOid,headRefName,baseRefName,isDraft,url,updatedAt"], root, undefined, undefined, remote.host);
  const list = JSON.parse(out) as GhPr[];
  return list
    .filter((p) => Number.isInteger(p.number) && typeof p.headRefOid === "string")
    .map((p) => ({
      number: p.number,
      provider: "github" as const,
      ref: `refs/pull/${p.number}/head`,
      sha: p.headRefOid,
      title: p.title,
      author: p.author?.login,
      headBranch: p.headRefName,
      baseBranch: p.baseRefName,
      draft: !!p.isDraft,
      state: "open" as const,
      url: p.url,
      updatedAt: p.updatedAt,
      source: "gh" as const,
    }));
}
interface GlabMr {
  iid: number;
  title: string;
  author?: { username?: string };
  sha: string;
  source_branch?: string;
  target_branch?: string;
  draft?: boolean;
  work_in_progress?: boolean;
  web_url?: string;
  updated_at?: string;
}

/** Open merge requests, newest first, from `glab mr list` (the project named by its URL: self-hosted GitLab works). */
export async function listViaGlab(root: string, remote: { host: string; path: string }, limit = 100): Promise<GitRequest[]> {
  const out = await run("glab", ["mr", "list", "-R", `https://${remote.host}/${remote.path}`, "--per-page", String(limit), "--output", "json"], root, undefined, undefined, remote.host);
  const list = JSON.parse(out) as GlabMr[];
  return list
    .filter((m) => Number.isInteger(m.iid) && typeof m.sha === "string")
    .map((m) => ({
      number: m.iid,
      provider: "gitlab" as const,
      ref: `refs/merge-requests/${m.iid}/head`,
      sha: m.sha,
      title: m.title,
      author: m.author?.username,
      headBranch: m.source_branch,
      baseBranch: m.target_branch,
      draft: !!(m.draft ?? m.work_in_progress),
      state: "open" as const,
      url: m.web_url,
      updatedAt: m.updated_at,
      source: "glab" as const,
    }));
}

// ── the requests that brought a commit in (Git panel, spec F9 / review A11) ──

const SEGMENT = /^[\w.-]+$/;
/** GitHub: exactly owner/repo; GitLab: 1–20 segments. Undefined when the path isn't safe to put in an endpoint. */
export function hostProjectPath(tool: HostTool, path: string): string | undefined {
  const parts = path.split("/");
  if (parts.some((p) => !SEGMENT.test(p) || p === "." || p === "..")) return undefined;
  if (tool === "gh" ? parts.length !== 2 : parts.length < 1 || parts.length > 20) return undefined;
  return parts.join("/");
}
const COMMIT_SHA = /^[0-9a-f]{40,64}$/;

/** GitHub's REST state → ours: closed with merged_at is merged. */
export function ghState(state: unknown, mergedAt: unknown): GitRequest["state"] {
  return state === "open" ? "open" : mergedAt ? "merged" : "closed";
}
/** GitLab's: opened → open, merged, closed / locked → closed. */
export function glabState(state: unknown): GitRequest["state"] {
  return state === "opened" ? "open" : state === "merged" ? "merged" : "closed";
}

interface GhCommitPull {
  number: number;
  title?: string;
  state?: string;
  merged_at?: string | null;
  html_url?: string;
  user?: { login?: string };
  head?: { ref?: string; sha?: string };
  base?: { ref?: string };
  draft?: boolean;
}
interface GlabCommitMr {
  iid: number;
  title?: string;
  state?: string;
  web_url?: string;
  author?: { username?: string };
  source_branch?: string;
  target_branch?: string;
  sha?: string;
  draft?: boolean;
}

/** `gh api --method GET --hostname H repos/<owner>/<repo>/commits/<sha>/pulls` (no field: a field would make it a POST). */
export async function requestsOfCommitViaGh(root: string, remote: { host: string; path: string }, sha: string): Promise<GitRequest[]> {
  const repo = hostProjectPath("gh", remote.path);
  if (!repo) throw new Error("The origin remote isn't an owner/repository path");
  if (!COMMIT_SHA.test(sha)) throw new Error("Not a commit sha");
  const out = await run("gh", ["api", "--method", "GET", "--hostname", remote.host, `repos/${repo}/commits/${sha}/pulls`], root, undefined, undefined, remote.host);
  const list = JSON.parse(out) as GhCommitPull[];
  if (!Array.isArray(list)) throw new Error("gh answered something unexpected");
  return list
    .filter((p) => Number.isInteger(p?.number) && p.number > 0)
    .map((p) => ({
      number: p.number,
      provider: "github" as const,
      ref: `refs/pull/${p.number}/head`,
      sha: typeof p.head?.sha === "string" ? p.head.sha : "",
      title: p.title,
      author: p.user?.login,
      headBranch: p.head?.ref,
      baseBranch: p.base?.ref,
      draft: !!p.draft,
      state: ghState(p.state, p.merged_at),
      url: p.html_url,
      source: "gh" as const,
    }));
}

/** `glab api --method GET --hostname H projects/<url-encoded path>/repository/commits/<sha>/merge_requests`. */
export async function requestsOfCommitViaGlab(root: string, remote: { host: string; path: string }, sha: string): Promise<GitRequest[]> {
  const project = hostProjectPath("glab", remote.path);
  if (!project) throw new Error("The origin remote isn't a GitLab project path");
  if (!COMMIT_SHA.test(sha)) throw new Error("Not a commit sha");
  const out = await run("glab", ["api", "--method", "GET", "--hostname", remote.host, `projects/${encodeURIComponent(project)}/repository/commits/${sha}/merge_requests`], root, undefined, undefined, remote.host);
  const list = JSON.parse(out) as GlabCommitMr[];
  if (!Array.isArray(list)) throw new Error("glab answered something unexpected");
  return list
    .filter((m) => Number.isInteger(m?.iid) && m.iid > 0)
    .map((m) => ({
      number: m.iid,
      provider: "gitlab" as const,
      ref: `refs/merge-requests/${m.iid}/head`,
      sha: typeof m.sha === "string" ? m.sha : "",
      title: m.title,
      author: m.author?.username,
      headBranch: m.source_branch,
      baseBranch: m.target_branch,
      draft: !!m.draft,
      state: glabState(m.state),
      url: m.web_url,
      source: "glab" as const,
    }));
}

/** The tool Auto would use for a remote: gh for GitHub hosts, glab for GitLab hosts; for others, whichever is logged in there. */
export function toolFor(provider: "github" | "gitlab" | undefined): HostTool[] {
  return provider === "github" ? ["gh"] : provider === "gitlab" ? ["glab"] : ["gh", "glab"];
}

export const SOURCES: readonly RequestSource[] = ["auto", "git", "gh", "glab"];

// ---- review comments ------------------------------------------------------------------------------

/** A thread as the host has it: its path relative to the repository root. */
export type HostThread = Omit<ReviewThread, "path"> & { path: string };

const GH_THREADS = `query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      reviewThreads(first: 100, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id isResolved isOutdated path line originalLine diffSide
          comments(first: 50) { nodes { author { login } body createdAt url } }
        }
      }
    }
  }
}`;

interface GhThread {
  id: string;
  isResolved: boolean;
  isOutdated: boolean;
  path: string;
  line: number | null;
  originalLine: number | null;
  diffSide: "LEFT" | "RIGHT";
  comments: { nodes: { author?: { login?: string } | null; body: string; createdAt?: string; url?: string }[] };
}

/** A pull request's review threads (`gh api graphql`: resolved state included), up to 500. */
export async function reviewViaGh(root: string, remote: { host: string; path: string }, number: number): Promise<HostThread[]> {
  const [owner, ...rest] = remote.path.split("/");
  const out: HostThread[] = [];
  let after: string | undefined;
  for (let page = 0; page < 5; page++) {
    const args = ["api", "graphql", "--hostname", remote.host, "-f", `query=${GH_THREADS}`, "-f", `owner=${owner}`, "-f", `name=${rest.join("/")}`, "-F", `number=${number}`];
    if (after) args.push("-f", `after=${after}`);
    const res = JSON.parse(await run("gh", args, root, 30_000, undefined, remote.host)) as {
      data?: { repository?: { pullRequest?: { reviewThreads?: { pageInfo: { hasNextPage: boolean; endCursor: string }; nodes: GhThread[] } } } };
    };
    const threads = res.data?.repository?.pullRequest?.reviewThreads;
    if (!threads) break;
    for (const t of threads.nodes) {
      out.push({
        id: t.id,
        path: t.path,
        line: t.line ?? undefined,
        side: t.diffSide === "LEFT" ? "old" : "new",
        resolved: t.isResolved,
        outdated: t.isOutdated || t.line === null,
        comments: t.comments.nodes.map((c) => ({ author: c.author?.login, body: c.body, createdAt: c.createdAt, url: c.url })),
      });
    }
    if (!threads.pageInfo.hasNextPage) break;
    after = threads.pageInfo.endCursor;
  }
  return out;
}

interface GlabNote {
  id: number;
  body: string;
  system?: boolean;
  author?: { username?: string };
  created_at?: string;
  resolvable?: boolean;
  resolved?: boolean;
  position?: { new_path?: string; old_path?: string; new_line?: number | null; old_line?: number | null } | null;
}

/** A merge request's line discussions (`glab api …/discussions`), up to 500; `url` is the request's page, each note gets its anchor. */
export async function reviewViaGlab(root: string, remote: { host: string; path: string }, iid: number, url?: string): Promise<HostThread[]> {
  const project = encodeURIComponent(remote.path);
  const out: HostThread[] = [];
  for (let page = 1; page <= 5; page++) {
    const list = JSON.parse(await run("glab", ["api", "--hostname", remote.host, `projects/${project}/merge_requests/${iid}/discussions?per_page=100&page=${page}`], root, 30_000, undefined, remote.host)) as { id: string; notes: GlabNote[] }[];
    for (const d of list) {
      const notes = d.notes.filter((n) => !n.system);
      const first = notes[0];
      const pos = first?.position;
      if (!first || !pos) continue; // general comments: not on a line
      const onNew = pos.new_line != null;
      out.push({
        id: d.id,
        path: (onNew ? pos.new_path : pos.old_path) ?? pos.new_path ?? pos.old_path ?? "",
        line: (onNew ? pos.new_line : pos.old_line) ?? undefined,
        side: onNew ? "new" : "old",
        resolved: notes.every((n) => !n.resolvable || n.resolved),
        comments: notes.map((n) => ({ author: n.author?.username, body: n.body, createdAt: n.created_at, url: url ? `${url}#note_${n.id}` : undefined })),
      });
    }
    if (list.length < 100) break;
  }
  return out;
}
