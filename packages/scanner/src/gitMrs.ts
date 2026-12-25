import type { HostCiState, HostRequestCheck, HostRequestComment, HostRequestDetail, HostRequestFile, HostRequestRow, HostRequestRows } from "@pervidere/schema";
import { fakeHostOn } from "./fakeHost.ts";
import { folderOf, gitTools, PROVIDER_NONE, unknownHostMessage } from "./gitApi.ts";
import { repoOf } from "./git.ts";
import { ghState, glabState, type HostTool, hostProjectPath, remoteRepo, run, toolFor } from "./hostCli.ts";

/*
 * The Git workspace's Merge requests pane (GT3): the open pull / merge requests of the repository's
 * origin with who reviews, CI and comment counts (GET /api/git/mrs), and one request's description,
 * changed files, checks and comments (GET /api/git/mr). Read only, through the host's CLI with its
 * own login (gh for GitHub, glab for GitLab incl. self-hosted); never git refs (they carry none of
 * this). Every call names the repository explicitly (`-R`, `--hostname`), like hostCli.ts.
 */

type Remote = { host: string; path: string };
export interface Target {
  root: string;
  remote: Remote;
  tool: HostTool;
  provider: "github" | "gitlab";
}

/** Who the CLI is logged in as, per tool and host (asked once in a while: it's one API call). */
const meCache = new Map<string, { at: number; me: string | undefined }>();
const ME_TTL = 10 * 60_000;
export const resetMe = () => meCache.clear();

export async function whoAmI(t: Target): Promise<string | undefined> {
  const key = `${t.tool}@${t.remote.host}`;
  const hit = meCache.get(key);
  if (hit && Date.now() - hit.at < ME_TTL) return hit.me;
  const me = await run(t.tool, ["api", "--method", "GET", "--hostname", t.remote.host, "user"], t.root, 15_000, undefined, t.remote.host).then(
    (out) => {
      const u = JSON.parse(out) as { login?: unknown; username?: unknown };
      const name = t.tool === "gh" ? u.login : u.username;
      return typeof name === "string" && name ? name : undefined;
    },
    () => undefined,
  );
  meCache.set(key, { at: Date.now(), me });
  return me;
}

/** The repository's host CLI, or why none can be asked. */
export async function target(path: string): Promise<Target | { unavailable: string; provider?: "github" | "gitlab"; host?: string }> {
  const info = await repoOf(folderOf(path)).catch(() => undefined);
  if (!info) return { unavailable: "Not in a git repository" };
  if (info.remote?.setting === "none") return { unavailable: PROVIDER_NONE };
  const remote = info.remote ? remoteRepo(info.remote.url) : undefined;
  if (!remote) return { unavailable: "No origin remote: there are no pull or merge requests to list" };
  const tools = await gitTools(path);
  if (!tools.provider) return { unavailable: unknownHostMessage(remote.host), host: remote.host };
  const wanted = toolFor(tools.provider)[0]!;
  if (tools.auto === "git") {
    const st = tools[wanted];
    return { unavailable: st.installed ? (st.error ?? `${wanted} isn't logged in to ${remote.host}: run \`${wanted} auth login --hostname ${remote.host}\``) : `${wanted} isn't installed: the ${tools.provider === "github" ? "pull" : "merge"} requests are read through it`, provider: tools.provider, host: remote.host };
  }
  return { root: info.root, remote, tool: tools.auto, provider: tools.provider };
}

// ── CI words ────────────────────────────────────────────────────────────────────────────────────

/** One check of gh's statusCheckRollup (a CheckRun: status + conclusion; a StatusContext: state). */
export interface GhCheck {
  __typename?: string;
  name?: string;
  context?: string;
  status?: string;
  conclusion?: string | null;
  state?: string;
  detailsUrl?: string;
  targetUrl?: string;
}
export function ghCheckState(c: GhCheck): HostCiState {
  const s = (c.state ?? (c.status && c.status !== "COMPLETED" ? c.status : c.conclusion) ?? "").toUpperCase();
  if (s === "SUCCESS" || s === "NEUTRAL") return "passed";
  if (s === "FAILURE" || s === "ERROR" || s === "TIMED_OUT" || s === "ACTION_REQUIRED" || s === "STARTUP_FAILURE") return "failed";
  if (s === "CANCELLED") return "canceled";
  if (s === "SKIPPED" || s === "STALE") return "skipped";
  if (s === "IN_PROGRESS") return "running";
  return "pending"; // QUEUED, PENDING, EXPECTED, WAITING, REQUESTED
}
/** GitLab's pipeline / job status words. */
export function glabCiState(status: unknown): HostCiState | undefined {
  switch (status) {
    case "success":
      return "passed";
    case "failed":
      return "failed";
    case "running":
      return "running";
    case "canceled":
    case "canceling":
      return "canceled";
    case "skipped":
    case "manual":
      return "skipped";
    case "created":
    case "pending":
    case "preparing":
    case "waiting_for_resource":
    case "scheduled":
    case "waiting_for_callback":
      return "pending";
    default:
      return undefined;
  }
}
/** The whole CI from its checks: any failed → failed, any running → running, any waiting → pending, else passed (none: undefined). */
export function rollup(states: readonly HostCiState[]): HostCiState | undefined {
  if (!states.length) return undefined;
  if (states.includes("failed")) return "failed";
  if (states.includes("running")) return "running";
  if (states.includes("pending")) return "pending";
  if (states.every((s) => s === "skipped")) return "skipped";
  if (states.every((s) => s === "canceled" || s === "skipped")) return "canceled";
  return "passed";
}

// ── GitHub ──────────────────────────────────────────────────────────────────────────────────────

interface GhPrRow {
  number: number;
  title?: string;
  body?: string;
  author?: { login?: string };
  headRefOid?: string;
  headRefName?: string;
  baseRefName?: string;
  isDraft?: boolean;
  url?: string;
  updatedAt?: string;
  createdAt?: string;
  state?: string;
  mergedAt?: string | null;
  reviewRequests?: { login?: string; slug?: string; name?: string; __typename?: string }[];
  comments?: { author?: { login?: string }; body?: string; createdAt?: string; url?: string }[];
  statusCheckRollup?: GhCheck[] | null;
  files?: { path: string; additions?: number; deletions?: number; changeType?: string }[];
  additions?: number;
  deletions?: number;
}
const GH_ROW_FIELDS = "number,title,author,headRefOid,headRefName,baseRefName,isDraft,url,updatedAt,createdAt,reviewRequests,comments,statusCheckRollup";

export const ghReviewers = (r: GhPrRow["reviewRequests"]) => (r ?? []).map((x) => (x.login ? x.login : x.slug ? `team:${x.slug}` : (x.name ?? ""))).filter(Boolean);
function ghRow(p: GhPrRow): HostRequestRow {
  const checks = Array.isArray(p.statusCheckRollup) ? p.statusCheckRollup : [];
  return {
    number: p.number,
    provider: "github",
    ref: `refs/pull/${p.number}/head`,
    sha: typeof p.headRefOid === "string" ? p.headRefOid : "",
    title: p.title,
    author: p.author?.login,
    headBranch: p.headRefName,
    baseBranch: p.baseRefName,
    draft: !!p.isDraft,
    state: p.state ? ghState(p.state.toLowerCase(), p.mergedAt) : "open",
    url: p.url,
    updatedAt: p.updatedAt,
    ...(p.createdAt ? { createdAt: p.createdAt } : {}),
    source: "gh",
    reviewers: ghReviewers(p.reviewRequests),
    ...(checks.length ? { ci: rollup(checks.map(ghCheckState)) } : {}),
    comments: Array.isArray(p.comments) ? p.comments.length : 0,
  };
}

async function listGh(t: Target): Promise<HostRequestRow[]> {
  const out = await run("gh", ["pr", "list", "-R", `${t.remote.host}/${t.remote.path}`, "--state", "open", "--limit", "100", "--json", GH_ROW_FIELDS], t.root, 30_000, undefined, t.remote.host);
  const list = JSON.parse(out) as GhPrRow[];
  if (!Array.isArray(list)) throw new SyntaxError("not a list");
  return list.filter((p) => Number.isInteger(p?.number)).map(ghRow);
}

/**
 * The requests branches here can belong to (GET /api/git/branch-requests): the open ones and the last
 * merged ones, without what costs the host work (CI, reviews). A fork's are left out: its branch may
 * have the name of one here ("main") and isn't it.
 */
const MERGED_LIMIT = 50;
const GH_BRANCH_FIELDS = "number,title,author,headRefOid,headRefName,baseRefName,isDraft,url,updatedAt,state,mergedAt,isCrossRepository";
const slim = ({ reviewers: _r, comments: _c, ci: _ci, ...r }: HostRequestRow): HostRequestRow => r;

async function branchGh(t: Target, state: "open" | "merged"): Promise<HostRequestRow[]> {
  const out = await run("gh", ["pr", "list", "-R", `${t.remote.host}/${t.remote.path}`, "--state", state, "--limit", String(state === "open" ? 100 : MERGED_LIMIT), "--json", GH_BRANCH_FIELDS], t.root, 30_000, undefined, t.remote.host);
  const list = JSON.parse(out) as (GhPrRow & { isCrossRepository?: boolean })[];
  if (!Array.isArray(list)) throw new SyntaxError("not a list");
  return list.filter((p) => Number.isInteger(p?.number) && !p.isCrossRepository).map((p) => slim(ghRow(p)));
}

const GH_FILE_STATUS: Record<string, HostRequestFile["status"]> = { ADDED: "added", DELETED: "deleted", RENAMED: "renamed", MODIFIED: "modified", CHANGED: "modified", COPIED: "added" };
async function detailGh(t: Target, number: number): Promise<HostRequestDetail> {
  const out = await run("gh", ["pr", "view", String(number), "-R", `${t.remote.host}/${t.remote.path}`, "--json", `${GH_ROW_FIELDS},body,state,mergedAt,files,additions,deletions`], t.root, 30_000, undefined, t.remote.host);
  const p = JSON.parse(out) as GhPrRow;
  if (!p || !Number.isInteger(p.number)) throw new SyntaxError("not a pull request");
  const checks: HostRequestCheck[] = (Array.isArray(p.statusCheckRollup) ? p.statusCheckRollup : []).map((c) => ({ name: c.name ?? c.context ?? "check", state: ghCheckState(c), ...(c.detailsUrl || c.targetUrl ? { url: c.detailsUrl ?? c.targetUrl } : {}) }));
  const files: HostRequestFile[] = (p.files ?? []).filter((f) => typeof f?.path === "string").map((f) => ({ path: f.path, status: GH_FILE_STATUS[(f.changeType ?? "").toUpperCase()] ?? "modified", additions: f.additions, deletions: f.deletions }));
  const comments: HostRequestComment[] = (p.comments ?? []).map((c) => ({ author: c.author?.login, body: c.body ?? "", createdAt: c.createdAt, ...(c.url ? { url: c.url } : {}) }));
  return {
    request: { ...ghRow(p), body: p.body ?? "", additions: p.additions, deletions: p.deletions, ...(p.mergedAt ? { mergedAt: p.mergedAt } : {}) },
    files,
    // gh's files field stops at 100 files
    ...(files.length >= 100 ? { filesMore: true } : {}),
    checks,
    comments,
    source: "gh",
  };
}

// ── GitLab ──────────────────────────────────────────────────────────────────────────────────────

interface GlabMrRow {
  iid: number;
  title?: string;
  description?: string | null;
  author?: { username?: string };
  sha?: string;
  source_branch?: string;
  target_branch?: string;
  draft?: boolean;
  work_in_progress?: boolean;
  web_url?: string;
  updated_at?: string;
  created_at?: string;
  merged_at?: string | null;
  state?: string;
  reviewers?: { username?: string }[];
  user_notes_count?: number;
  head_pipeline?: { id?: number; status?: string; web_url?: string } | null;
  pipeline?: { id?: number; status?: string; web_url?: string } | null;
}
function glabRow(m: GlabMrRow): HostRequestRow {
  const pipe = m.head_pipeline ?? m.pipeline;
  const ci = glabCiState(pipe?.status);
  return {
    number: m.iid,
    provider: "gitlab",
    ref: `refs/merge-requests/${m.iid}/head`,
    sha: typeof m.sha === "string" ? m.sha : "",
    title: m.title,
    author: m.author?.username,
    headBranch: m.source_branch,
    baseBranch: m.target_branch,
    draft: !!(m.draft ?? m.work_in_progress),
    state: m.state ? glabState(m.state) : "open",
    url: m.web_url,
    updatedAt: m.updated_at,
    ...(m.created_at ? { createdAt: m.created_at } : {}),
    source: "glab",
    reviewers: (m.reviewers ?? []).map((r) => r.username ?? "").filter(Boolean),
    ...(ci ? { ci } : {}),
    ...(typeof m.user_notes_count === "number" ? { comments: m.user_notes_count } : {}),
  };
}

async function listGlab(t: Target): Promise<HostRequestRow[]> {
  const out = await run("glab", ["mr", "list", "-R", `https://${t.remote.host}/${t.remote.path}`, "--per-page", "100", "--output", "json"], t.root, 30_000, undefined, t.remote.host);
  const list = JSON.parse(out) as GlabMrRow[];
  if (!Array.isArray(list)) throw new SyntaxError("not a list");
  return list.filter((m) => Number.isInteger(m?.iid)).map(glabRow);
}

async function branchGlab(t: Target, state: "open" | "merged"): Promise<HostRequestRow[]> {
  const out = await run("glab", ["mr", "list", "-R", `https://${t.remote.host}/${t.remote.path}`, ...(state === "merged" ? ["--merged"] : []), "--per-page", String(state === "open" ? 100 : MERGED_LIMIT), "--output", "json"], t.root, 30_000, undefined, t.remote.host);
  const list = JSON.parse(out) as (GlabMrRow & { source_project_id?: number; target_project_id?: number })[];
  if (!Array.isArray(list)) throw new SyntaxError("not a list");
  return list.filter((m) => Number.isInteger(m?.iid) && m.source_project_id === m.target_project_id).map((m) => slim(glabRow(m)));
}

/** A unified diff's added / removed lines. */
export function diffCounts(diff: string | undefined): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const l of (diff ?? "").split("\n")) {
    if (l.startsWith("+") && !l.startsWith("+++")) additions++;
    else if (l.startsWith("-") && !l.startsWith("---")) deletions++;
  }
  return { additions, deletions };
}

interface GlabDiff {
  old_path?: string;
  new_path?: string;
  new_file?: boolean;
  renamed_file?: boolean;
  deleted_file?: boolean;
  diff?: string;
}
interface GlabNote {
  id: number;
  body?: string;
  system?: boolean;
  author?: { username?: string };
  created_at?: string;
}
interface GlabJob {
  name?: string;
  status?: string;
  web_url?: string;
}

async function detailGlab(t: Target, number: number): Promise<HostRequestDetail> {
  const project = hostProjectPath("glab", t.remote.path);
  if (!project) throw new Error("The origin remote isn't a GitLab project path");
  const base = `projects/${encodeURIComponent(project)}/merge_requests/${number}`;
  const api = (endpoint: string) => run("glab", ["api", "--method", "GET", "--hostname", t.remote.host, endpoint], t.root, 30_000, undefined, t.remote.host).then((o) => JSON.parse(o) as unknown);
  const m = (await api(base)) as GlabMrRow;
  if (!m || !Number.isInteger(m.iid)) throw new SyntaxError("not a merge request");
  // the rest is optional: what can't be read stays empty
  const [diffs, notes] = await Promise.all([api(`${base}/diffs?per_page=100`).catch(() => api(`${base}/changes`).then((c) => (c as { changes?: GlabDiff[] }).changes ?? []).catch(() => [])), api(`${base}/notes?sort=asc&order_by=created_at&per_page=100`).catch(() => [])]);
  const pipe = m.head_pipeline ?? m.pipeline;
  const jobs = pipe?.id ? ((await api(`projects/${encodeURIComponent(project)}/pipelines/${pipe.id}/jobs?per_page=100`).catch(() => [])) as GlabJob[]) : [];
  const files: HostRequestFile[] = (Array.isArray(diffs) ? (diffs as GlabDiff[]) : []).map((d) => {
    const status: HostRequestFile["status"] = d.new_file ? "added" : d.deleted_file ? "deleted" : d.renamed_file ? "renamed" : "modified";
    return { path: (d.deleted_file ? d.old_path : d.new_path) ?? d.old_path ?? "", ...(d.renamed_file && d.old_path ? { from: d.old_path } : {}), status, ...diffCounts(d.diff) };
  });
  const checks: HostRequestCheck[] = (Array.isArray(jobs) ? jobs : []).map((j) => ({ name: j.name ?? "job", state: glabCiState(j.status) ?? "pending", ...(j.web_url ? { url: j.web_url } : {}) }));
  if (!checks.length && pipe?.status) checks.push({ name: `Pipeline${pipe.id ? ` #${pipe.id}` : ""}`, state: glabCiState(pipe.status) ?? "pending", ...(pipe.web_url ? { url: pipe.web_url } : {}) });
  const comments: HostRequestComment[] = (Array.isArray(notes) ? (notes as GlabNote[]) : [])
    .filter((n) => !n.system)
    .map((n) => ({ author: n.author?.username, body: n.body ?? "", createdAt: n.created_at, ...(m.web_url ? { url: `${m.web_url}#note_${n.id}` } : {}) }));
  const sum = files.reduce((a, f) => ({ additions: a.additions + (f.additions ?? 0), deletions: a.deletions + (f.deletions ?? 0) }), { additions: 0, deletions: 0 });
  return {
    request: { ...glabRow(m), body: m.description ?? "", ...sum, ...(m.merged_at ? { mergedAt: m.merged_at } : {}) },
    files,
    ...(files.length >= 100 ? { filesMore: true } : {}),
    checks,
    comments,
    source: "glab",
  };
}

// ── the routes' functions ───────────────────────────────────────────────────────────────────────

export const failure = (tool: HostTool, e: unknown) => {
  if (e instanceof SyntaxError) return `${tool} answered something unexpected`;
  const msg = (e as Error).message;
  return msg.startsWith(`${tool}`) ? msg : `${tool}: ${msg}`;
};

/** GET /api/git/mrs: the open requests, newest first as the host lists them, and who's logged in. */
export async function gitHostRequests(path: string): Promise<HostRequestRows> {
  const fake = fakeHostOn() ? { fake: true as const } : {};
  const t = await target(path);
  if ("unavailable" in t) return { requests: [], unavailable: t.unavailable, ...(t.provider ? { provider: t.provider } : {}), ...(t.host ? { host: t.host } : {}), ...fake };
  try {
    const [requests, me] = await Promise.all([t.tool === "gh" ? listGh(t) : listGlab(t), whoAmI(t)]);
    return { requests, provider: t.provider, source: t.tool, host: t.remote.host, ...(me ? { me } : {}), ...fake };
  } catch (e) {
    return { requests: [], provider: t.provider, source: t.tool, host: t.remote.host, error: failure(t.tool, e), ...fake };
  }
}

/** GET /api/git/branch-requests: which pull / merge requests this repository's branches have (open, then recently merged). */
export async function gitBranchRequests(path: string): Promise<HostRequestRows> {
  const fake = fakeHostOn() ? { fake: true as const } : {};
  const t = await target(path);
  if ("unavailable" in t) return { requests: [], unavailable: t.unavailable, ...(t.provider ? { provider: t.provider } : {}), ...(t.host ? { host: t.host } : {}), ...fake };
  const list = t.tool === "gh" ? branchGh : branchGlab;
  try {
    // the merged ones are a hint (this worktree can go): without them the open ones still show
    const [open, merged] = await Promise.all([list(t, "open"), list(t, "merged").catch(() => [])]);
    return { requests: [...open, ...merged], provider: t.provider, source: t.tool, host: t.remote.host, ...fake };
  } catch (e) {
    return { requests: [], provider: t.provider, source: t.tool, host: t.remote.host, error: failure(t.tool, e), ...fake };
  }
}

/** GET /api/git/mr: one request's description, files, checks and comments. */
export async function gitHostRequest(path: string, number: number): Promise<HostRequestDetail> {
  if (!Number.isInteger(number) || number <= 0) return { files: [], checks: [], comments: [], error: "Invalid request number" };
  const t = await target(path);
  if ("unavailable" in t) return { files: [], checks: [], comments: [], error: t.unavailable };
  try {
    return t.tool === "gh" ? await detailGh(t, number) : await detailGlab(t, number);
  } catch (e) {
    return { files: [], checks: [], comments: [], error: failure(t.tool, e), source: t.tool };
  }
}
