import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import type { HostTool } from "./hostCli.ts";

/*
 * The fake GitHub / GitLab CLIs (Git panel spec F0): on only when PERVIDERE_FAKE_HOST is exactly "1",
 * like the other test worlds (fakeNet.ts, fakeAgent.ts). `toolPath` and `run` in hostCli.ts ask
 * here instead of the disk and `execFile`: no process is started. The world is a JSON file named by
 * PERVIDERE_FAKE_HOST_FILE (read only when the fake is on), re-read on every call so a test switches modes
 * by rewriting it; a missing or unreadable file reads as both tools missing. Only the calls the app
 * makes are answered; anything else rejects, so a new call site can't pass by accident. Every call
 * is appended to `world.log` (one JSON argument list per line) when it names a file, and to
 * `world.hostLog` as `{tool, host, env, args}` (the host it answered for, and GH_HOST / GITLAB_HOST).
 *
 * Hosts: a tool is logged in to its own public host (gh: github.com, glab: gitlab.com) and to the
 * hosts the world lists (`hosts: {glab: [...], gh: [...]}`) or PERVIDERE_FAKE_HOST_HOSTS names
 * ("repo.example.test" = glab, "gh:ghe.example.test" = gh, comma-separated); `configured` hosts are
 * in its config but can't log in (an expired token). Like the real CLIs, a call is for the host its
 * `--hostname` / `-R` names, else GH_HOST / GITLAB_HOST, else the public one, and fails for a host
 * the tool isn't logged in to. With no world `hosts` and no PERVIDERE_FAKE_HOST_HOSTS, the public host only.
 */

export type FakeMode = "ok" | "missing" | "unauthed" | "offline" | "timeout" | "garbage" | "rate-limited";
export const FAKE_MODES: readonly FakeMode[] = ["ok", "missing", "unauthed", "offline", "timeout", "garbage", "rate-limited"];

interface FakeRequest {
  number: number;
  title: string;
  author: string;
  sha: string;
  headBranch: string;
  baseBranch: string;
  state: "open" | "merged" | "closed";
  mergedAt?: string;
  draft?: boolean;
  /** From a fork (its branch isn't this repository's). */
  fork?: boolean;
  /** The Merge requests pane's fields (GT3), all optional. */
  reviewers?: string[];
  body?: string;
  updatedAt?: string;
  checks?: { name: string; state: "passed" | "failed" | "running" | "pending" | "canceled" | "skipped"; /** Its job's number (its page is this repository's then), and its log. */ job?: number; log?: string }[];
  /** `role`: the author's say in the repository (gh's authorAssociation; default MEMBER, on GitLab a member unless NONE). */
  comments?: { author: string; body: string; createdAt?: string; role?: string }[];
  reviews?: { author: string; body: string; state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED"; role?: string }[];
  files?: { path: string; status: "added" | "modified" | "deleted" | "renamed"; from?: string; additions?: number; deletions?: number }[];
}
interface World {
  gh?: FakeMode;
  glab?: FakeMode;
  delayMs?: number;
  requests?: FakeRequest[];
  commitRequests?: Record<string, number[]>;
  log?: string;
  hostLog?: string;
  hosts?: Partial<Record<HostTool, string[]>>;
  /** Who each fake CLI is logged in as (`api user`); default "me". */
  me?: Partial<Record<HostTool, string>>;
  configured?: Partial<Record<HostTool, string[]>>;
  /** Clone dialog (G2): each host's repositories, and the git protocol its CLI is set up for. */
  repos?: Record<string, FakeRepo[]>;
  protocols?: Record<string, "https" | "ssh">;
  /** The account name shown per host (default "bart"). */
  accounts?: Record<string, string>;
}
interface FakeRepo {
  /** owner/name or group/…/project */
  path: string;
  description?: string;
  visibility?: "public" | "private" | "internal";
  defaultBranch?: string;
  updatedAt?: string;
  archived?: boolean;
  /** The https clone URL given out (a file:// URL in the clone e2e), default https://host/path.git. */
  cloneUrl?: string;
}

export const fakeHostOn = (env: NodeJS.ProcessEnv = process.env) => env.PERVIDERE_FAKE_HOST === "1";

function readWorld(env: NodeJS.ProcessEnv = process.env): World | undefined {
  if (!fakeHostOn(env)) return undefined;
  const file = env.PERVIDERE_FAKE_HOST_FILE;
  if (!file) return undefined;
  try {
    const w = JSON.parse(readFileSync(file, "utf8")) as World;
    return w && typeof w === "object" ? w : undefined;
  } catch {
    return undefined;
  }
}

const modeOf = (w: World | undefined, tool: HostTool): FakeMode => {
  const m = w?.[tool];
  return m && FAKE_MODES.includes(m) ? m : "missing";
};

/** Where the fake tool "is": null when the world says it's missing (or there's no world). */
export function fakeToolPath(tool: HostTool): string | null {
  return modeOf(readWorld(), tool) === "missing" ? null : `(fake) ${tool}`;
}

const HOST_OF: Record<HostTool, string> = { gh: "api.github.com", glab: "gitlab.com" };
const PUBLIC: Record<HostTool, string> = { gh: "github.com", glab: "gitlab.com" };

/** The hosts a fake tool is logged in to: its public host, the world's `hosts`, PERVIDERE_FAKE_HOST_HOSTS. */
export function fakeLoggedIn(tool: HostTool, w: World | undefined, env: NodeJS.ProcessEnv = process.env): string[] {
  const fromEnv = (env.PERVIDERE_FAKE_HOST_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean)
    .flatMap((h) => (h.startsWith("gh:") ? (tool === "gh" ? [h.slice(3)] : []) : h.startsWith("glab:") ? (tool === "glab" ? [h.slice(5)] : []) : tool === "glab" ? [h] : []));
  return [PUBLIC[tool], ...(w?.hosts?.[tool] ?? []).map((h) => h.toLowerCase()), ...fromEnv];
}

/** The host a call is for, as the real CLIs pick it: --hostname, then -R (gh: host/owner/repo; glab: a URL), then the env, then the public host. */
export function fakeCallHost(tool: HostTool, args: readonly string[], env: Record<string, string> = {}): string {
  const i = args.indexOf("--hostname");
  if (i >= 0 && args[i + 1]) return args[i + 1]!.toLowerCase();
  const r = args.indexOf("-R");
  const repo = r >= 0 ? args[r + 1] : undefined;
  if (repo) {
    if (/^https?:\/\//.test(repo)) {
      try {
        return new URL(repo).hostname.toLowerCase();
      } catch {
        /* not a URL */
      }
    }
    const parts = repo.split("/");
    if (tool === "gh" && parts.length === 3) return parts[0]!.toLowerCase();
  }
  const fromEnv = tool === "gh" ? env.GH_HOST : env.GITLAB_HOST;
  return (fromEnv ?? PUBLIC[tool]).toLowerCase();
}

/** The project of a `-R` (a URL's path, or gh's host/owner/repo without the host). */
const repoOfCall = (tool: HostTool, args: readonly string[]): string | undefined => {
  const r = args.indexOf("-R");
  const repo = r >= 0 ? args[r + 1] : undefined;
  if (!repo) return undefined;
  if (/^https?:\/\//.test(repo)) return new URL(repo).pathname.replace(/^\/+|\/+$/g, "");
  return tool === "gh" ? repo.split("/").slice(1).join("/") : repo;
};
const fail = (msg: string) => Promise.reject(new Error(msg));

/** A real sample of GitHub's "pull requests associated with a commit" (fields the app reads). */
const ghPull = (r: FakeRequest, host: string, repo: string) => ({
  number: r.number,
  title: r.title,
  state: r.state === "open" ? "open" : "closed",
  merged_at: r.state === "merged" ? (r.mergedAt ?? "2026-01-05T10:00:00Z") : null,
  html_url: `https://${host === "api.github.com" ? "github.com" : host}/${repo}/pull/${r.number}`,
  user: { login: r.author },
  head: { ref: r.headBranch, sha: r.sha },
  base: { ref: r.baseBranch },
  draft: !!r.draft,
});
/** …and of GitLab's "merge requests of a commit". */
const glabMr = (r: FakeRequest, host: string, repo: string) => ({
  iid: r.number,
  title: r.title,
  state: r.state === "open" ? "opened" : r.state,
  merged_at: r.state === "merged" ? (r.mergedAt ?? "2026-01-05T10:00:00Z") : null,
  web_url: `https://${host}/${repo}/-/merge_requests/${r.number}`,
  author: { username: r.author },
  source_branch: r.headBranch,
  target_branch: r.baseBranch,
  sha: r.sha,
  draft: !!r.draft,
});

const GH_CHECK: Record<string, { status: string; conclusion: string | null }> = { passed: { status: "COMPLETED", conclusion: "SUCCESS" }, failed: { status: "COMPLETED", conclusion: "FAILURE" }, running: { status: "IN_PROGRESS", conclusion: null }, pending: { status: "QUEUED", conclusion: null }, canceled: { status: "COMPLETED", conclusion: "CANCELLED" }, skipped: { status: "COMPLETED", conclusion: "SKIPPED" } };
const GL_STATUS: Record<string, string> = { passed: "success", failed: "failed", running: "running", pending: "pending", canceled: "canceled", skipped: "skipped" };
const GH_CHANGE: Record<string, string> = { added: "ADDED", modified: "MODIFIED", deleted: "DELETED", renamed: "RENAMED" };
/** The pipeline's status from its jobs (the fake's CI), as GitLab rolls it up. */
const glPipeline = (r: FakeRequest) => {
  const st = (r.checks ?? []).map((c) => c.state);
  if (!st.length) return null;
  const s = st.includes("failed") ? "failed" : st.includes("running") ? "running" : st.includes("pending") ? "pending" : "success";
  return { id: 9000 + r.number, status: s, web_url: `https://ci.example.test/pipelines/${9000 + r.number}` };
};
/** gh's PR fields for `pr list` / `pr view` (what the app asks for in --json). */
const ghPr = (r: FakeRequest, host: string, repo: string) => ({
  number: r.number,
  title: r.title,
  body: r.body ?? "",
  author: { login: r.author },
  headRefOid: r.sha,
  headRefName: r.headBranch,
  baseRefName: r.baseBranch,
  isDraft: !!r.draft,
  isCrossRepository: !!r.fork,
  state: r.state === "open" ? "OPEN" : r.state === "merged" ? "MERGED" : "CLOSED",
  mergedAt: r.state === "merged" ? (r.mergedAt ?? "2026-01-05T10:00:00Z") : null,
  url: `https://${host}/${repo}/pull/${r.number}`,
  updatedAt: r.updatedAt ?? "2026-01-10T10:00:00Z",
  createdAt: "2026-01-02T10:00:00Z",
  reviewRequests: (r.reviewers ?? []).map((login) => ({ __typename: "User", login })),
  comments: (r.comments ?? []).map((c, i) => ({ id: `IC_${i}`, authorAssociation: c.role ?? "MEMBER", author: { login: c.author }, body: c.body, createdAt: c.createdAt ?? "2026-01-09T10:00:00Z", url: `https://${host}/${repo}/pull/${r.number}#issuecomment-1` })),
  reviews: (r.reviews ?? []).map((v, i) => ({ id: `PRR_${i}`, author: { login: v.author }, authorAssociation: v.role ?? "MEMBER", body: v.body, state: v.state, submittedAt: "2026-01-09T11:00:00Z" })),
  statusCheckRollup: (r.checks ?? []).map((c) => ({ __typename: "CheckRun", name: c.name, ...GH_CHECK[c.state], detailsUrl: c.job ? `https://${host}/${repo}/actions/runs/1/job/${c.job}` : `https://ci.example.test/${encodeURIComponent(c.name)}` })),
  files: (r.files ?? []).map((f) => ({ path: f.path, additions: f.additions ?? 0, deletions: f.deletions ?? 0, changeType: GH_CHANGE[f.status] })),
  additions: (r.files ?? []).reduce((a, f) => a + (f.additions ?? 0), 0),
  deletions: (r.files ?? []).reduce((a, f) => a + (f.deletions ?? 0), 0),
});
/** GitLab's MR (list row and single get). */
const glMrFull = (r: FakeRequest, host: string, repo: string) => ({
  iid: r.number,
  title: r.title,
  description: r.body ?? "",
  author: { username: r.author },
  sha: r.sha,
  source_branch: r.headBranch,
  target_branch: r.baseBranch,
  draft: !!r.draft,
  source_project_id: r.fork ? 2 : 1,
  target_project_id: 1,
  state: r.state === "open" ? "opened" : r.state,
  web_url: `https://${host}/${repo}/-/merge_requests/${r.number}`,
  updated_at: r.updatedAt ?? "2026-01-10T10:00:00Z",
  created_at: "2026-01-02T10:00:00Z",
  reviewers: (r.reviewers ?? []).map((username) => ({ username })),
  user_notes_count: (r.comments ?? []).length,
});
/** A unified diff with `a` added and `d` removed lines (GitLab's diffs carry the text, not counts). */
const fakeDiff = (a = 0, d = 0) => ["@@ -1 +1 @@", ...Array.from({ length: d }, (_, i) => `-old ${i}`), ...Array.from({ length: a }, (_, i) => `+new ${i}`)].join("\n");

/** `run(tool, args, …)` of the fake: the answer the real CLI would print, or its failure. */
export async function fakeHostRun(tool: HostTool, args: readonly string[], timeoutMs: number, env: Record<string, string> = {}, input?: string): Promise<string> {
  const w = readWorld();
  const host = fakeCallHost(tool, args, env);
  const append = (file: string | undefined, line: unknown) => {
    if (!file) return;
    try {
      appendFileSync(file, `${JSON.stringify(line)}\n`);
    } catch {
      /* the test's log folder is gone */
    }
  };
  append(w?.log, [tool, ...args]);
  append(w?.hostLog, { tool, host, env, args });
  const mode = modeOf(w, tool);
  if (mode === "missing") return fail(`${tool} isn't installed`);
  if (args[0] === "--version") return `${tool} version 9.9.9 (fake)\n`;
  const loggedIn = fakeLoggedIn(tool, w).includes(host);
  if (args[0] === "auth" && args[1] === "status" && !args.includes("--hostname")) return fakeAuthStatusAll(tool, w, mode);
  if (args[0] === "auth" && args[1] === "status") {
    if (mode === "unauthed") return fail(`You are not logged into any hosts. Run ${tool} auth login to authenticate.`);
    // a configured host that can't log in: named alone on a line, as the real CLIs print it
    if (!loggedIn && (w?.configured?.[tool] ?? []).includes(host)) return fail(`${host}\n  x ${host}: API call failed: 401 Unauthorized (fake)`);
    if (!loggedIn) return fail(tool === "glab" ? `x ${host} has not been authenticated with glab; run \`glab auth login --hostname ${host}\` to authenticate.` : `You are not logged into any accounts on ${host}`);
    return `${host}\n  ✓ Logged in to ${host} (fake)\n`;
  }
  if (mode === "unauthed") return fail(`To get started with ${tool === "gh" ? "GitHub" : "GitLab"} CLI, please run: ${tool} auth login`);
  if (!loggedIn) return fail(`${tool}: not logged in to ${host} (fake)`);
  if (mode === "offline") return fail(`${tool}: error connecting to ${host === PUBLIC[tool] ? HOST_OF[tool] : host}`);
  if (mode === "timeout") {
    await new Promise((ok) => setTimeout(ok, Math.min(w?.delayMs ?? 30, timeoutMs)));
    return fail(`${tool} timed out`);
  }
  if (mode === "rate-limited") return fail("HTTP 403: API rate limit exceeded");
  if (mode === "garbage") return "not json";
  if (w?.delayMs) await new Promise((ok) => setTimeout(ok, Math.min(w.delayMs!, timeoutMs)));
  const requests = w?.requests ?? [];
  // gh pr list -R host/owner/repo --state open|merged --limit N --json …
  if (tool === "gh" && args[0] === "pr" && args[1] === "list") {
    const repo = repoOfCall(tool, args) ?? "acme/demo";
    const state = args[args.indexOf("--state") + 1];
    return JSON.stringify(requests.filter((r) => r.state === state).map((r) => ghPr(r, host, repo)));
  }
  // gh pr view N -R host/owner/repo --json …
  if (tool === "gh" && args[0] === "pr" && args[1] === "view") {
    const r = requests.find((x) => x.number === Number(args[2]));
    if (!r) return fail(`GraphQL: Could not resolve to a PullRequest with the number of ${args[2]}. (repository.pullRequest)`);
    return JSON.stringify(ghPr(r, host, repoOfCall(tool, args) ?? "acme/demo"));
  }
  // glab mr list -R https://host/path [--merged] --per-page N --output json
  if (tool === "glab" && args[0] === "mr" && args[1] === "list") {
    const repo = repoOfCall(tool, args) ?? "acme/demo";
    const state = args.includes("--merged") ? "merged" : "open";
    return JSON.stringify(requests.filter((r) => r.state === state).map((r) => glMrFull(r, host, repo)));
  }
  // gh api --method GET --hostname H repos/<owner>/<repo>/commits/<sha>/pulls
  // glab api --method GET --hostname H projects/<encoded>/repository/commits/<sha>/merge_requests
  if (args[0] === "api") {
    const endpoint = args[args.length - 1] ?? "";
    if (args.includes("graphql")) return JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false, endCursor: "" }, nodes: [] } } } } });
    // gh api --hostname H -X POST repos/<owner>/<repo>/pulls --input -   (glab: projects/<encoded>/merge_requests): written into the world
    const post = args[args.indexOf("-X") + 1] === "POST" ? args[args.indexOf("-X") + 2] : undefined;
    const opens = post && (tool === "gh" ? /^repos\/([\w.-]+\/[\w.-]+)\/pulls$/ : /^projects\/([^/]+)\/merge_requests$/).exec(post);
    if (opens && input !== undefined && process.env.PERVIDERE_FAKE_HOST_FILE) {
      const b = JSON.parse(input) as Record<string, string>;
      const r: FakeRequest = { number: Math.max(0, ...requests.map((x) => x.number)) + 1, title: b.title!, body: b.body ?? b.description ?? "", author: w?.me?.[tool] ?? "me", sha: "0".repeat(40), headBranch: b.head ?? b.source_branch!, baseBranch: b.base ?? b.target_branch!, state: "open" };
      writeFileSync(process.env.PERVIDERE_FAKE_HOST_FILE, JSON.stringify({ ...w, requests: [...requests, r] }));
      return JSON.stringify(tool === "gh" ? ghPull(r, host, opens[1]!) : glabMr(r, host, decodeURIComponent(opens[1]!)));
    }
    if (args.includes("-f") || args.includes("-F") || args.includes("--input")) return fail("unknown command (a field would make it a POST)");
    if (endpoint === "user") return JSON.stringify(tool === "gh" ? { login: w?.me?.gh ?? "me" } : { username: w?.me?.glab ?? "me" });
    const mr = tool === "glab" && /^projects\/([^/]+)\/merge_requests\/(\d+)(\/diffs|\/notes|\/changes)?(\?.*)?$/.exec(endpoint);
    if (mr) {
      const r = requests.find((x) => x.number === Number(mr[2]));
      if (!r) return fail("404 Not found");
      const repo = decodeURIComponent(mr[1]!);
      const diffs = (r.files ?? []).map((f) => ({ old_path: f.from ?? f.path, new_path: f.path, new_file: f.status === "added", renamed_file: f.status === "renamed", deleted_file: f.status === "deleted", diff: fakeDiff(f.additions, f.deletions) }));
      if (mr[3] === "/diffs") return JSON.stringify(diffs);
      if (mr[3] === "/changes") return JSON.stringify({ changes: diffs });
      if (mr[3] === "/notes") return JSON.stringify([{ id: 1, body: "assigned to @me", system: true, author: { username: r.author } }, ...(r.comments ?? []).map((c, i) => ({ id: 100 + i, body: c.body, system: false, author: { id: c.role === "NONE" ? 666 : 7, username: c.author }, created_at: c.createdAt ?? "2026-01-09T10:00:00Z" }))]);
      return JSON.stringify({ ...glMrFull(r, host, repo), head_pipeline: glPipeline(r) });
    }
    const log = (tool === "gh" ? /^repos\/[\w.-]+\/[\w.-]+\/actions\/jobs\/(\d+)\/logs$/ : /^projects\/[^/]+\/jobs\/(\d+)\/trace$/).exec(endpoint);
    if (log) return requests.flatMap((r) => r.checks ?? []).find((c) => c.job === Number(log[1]))?.log ?? fail("404 Not Found");
    const member = tool === "glab" && /^projects\/[^/]+\/members\/all\/(\d+)$/.exec(endpoint);
    if (member) return member[1] === "666" ? fail("404 Not found") : JSON.stringify({ id: Number(member[1]), access_level: 30 });
    const jobs = tool === "glab" && /^projects\/[^/]+\/pipelines\/(\d+)\/jobs(\?.*)?$/.exec(endpoint);
    if (jobs) {
      const r = requests.find((x) => 9000 + x.number === Number(jobs[1]));
      return JSON.stringify((r?.checks ?? []).map((c) => ({ name: c.name, status: GL_STATUS[c.state], web_url: c.job ? `https://${host}/${decodeURIComponent(endpoint.split("/")[1]!)}/-/jobs/${c.job}` : `https://ci.example.test/jobs/${encodeURIComponent(c.name)}` })));
    }
    const gh = tool === "gh" && /^repos\/([\w.-]+\/[\w.-]+)\/commits\/([0-9a-f]{40,64})\/pulls$/.exec(endpoint);
    if (gh) {
      const nums = w?.commitRequests?.[gh[2]!] ?? [];
      return JSON.stringify(requests.filter((r) => nums.includes(r.number)).map((r) => ghPull(r, host, gh[1]!)));
    }
    const gl = tool === "glab" && /^projects\/([^/]+)\/repository\/commits\/([0-9a-f]{40,64})\/merge_requests$/.exec(endpoint);
    if (gl) {
      const nums = w?.commitRequests?.[gl[2]!] ?? [];
      return JSON.stringify(requests.filter((r) => nums.includes(r.number)).map((r) => glabMr(r, host, decodeURIComponent(gl[1]!))));
    }
    if (/\/discussions\?/.test(endpoint)) return "[]";
    const listed = fakeRepoPage(tool, host, endpoint, w);
    if (listed !== undefined) return listed;
  }
  return fail(`unknown command: ${tool} ${args.join(" ")}`);
}

/** `gh auth status` / `glab auth status` with no host: every host it knows, in the real CLIs' layout (exit 1 when one fails). */
function fakeAuthStatusAll(tool: HostTool, w: World | undefined, mode: FakeMode): Promise<string> {
  if (mode === "unauthed") return fail(`You are not logged into any ${tool === "gh" ? "GitHub" : "GitLab"} hosts. To log in, run: ${tool} auth login`);
  const proto = (h: string) => w?.protocols?.[h] ?? "https";
  const account = (h: string) => w?.accounts?.[h] ?? "bart";
  const ok = fakeLoggedIn(tool, w).map((h) =>
    tool === "gh"
      ? `${h}\n  ✓ Logged in to ${h} account ${account(h)} (keyring)\n  - Active account: true\n  - Git operations protocol: ${proto(h)}\n  - Token: gho_****`
      : `${h}\n  ✓ Logged in to ${h} as ${account(h)} (/fake/glab-cli/config.yml)\n  ✓ Git operations for ${h} configured to use ${proto(h)} protocol.\n  ✓ API calls for ${h} are made over https protocol.`,
  );
  const bad = (w?.configured?.[tool] ?? []).map((h) =>
    tool === "gh" ? `${h}\n  X Failed to log in to ${h} account ${account(h)} (default)\n  - The token in default is invalid.` : `${h}\n  x ${h}: API call failed: GET https://${h}/api/v4/user: 401 {message: 401 Unauthorized}\n  ✓ Git operations for ${h} configured to use ${proto(h)} protocol.`,
  );
  const text = [...ok, ...bad].join("\n\n") + "\n";
  return bad.length ? fail(text) : Promise.resolve(text);
}

/** One page of `gh api user/repos?…&page=N` / `glab api projects?membership=true&…&page=N[&search=q]` from the world's repos. */
function fakeRepoPage(tool: HostTool, host: string, endpoint: string, w: World | undefined): string | undefined {
  const isGh = tool === "gh" && endpoint.startsWith("user/repos?");
  const isGl = tool === "glab" && endpoint.startsWith("projects?") && endpoint.includes("membership=true");
  if (!isGh && !isGl) return undefined;
  const q = new URLSearchParams(endpoint.slice(endpoint.indexOf("?") + 1));
  const per = Number(q.get("per_page") ?? 30);
  const page = Number(q.get("page") ?? 1);
  const search = (q.get("search") ?? "").toLowerCase();
  const web = (p: string) => `https://${host}/${p}`;
  const all = (w?.repos?.[host] ?? []).filter((r) => !search || r.path.toLowerCase().includes(search));
  const slice = all.slice((page - 1) * per, page * per);
  return JSON.stringify(
    slice.map((r) => {
      const name = r.path.split("/").pop()!;
      const vis = r.visibility ?? "private";
      const https = r.cloneUrl ?? `${web(r.path)}.git`;
      const ssh = `git@${host}:${r.path}.git`;
      return isGh
        ? { name, full_name: r.path, description: r.description ?? null, private: vis !== "public", visibility: vis, default_branch: r.defaultBranch ?? "main", pushed_at: r.updatedAt ?? "2026-12-01T10:00:00Z", clone_url: https, ssh_url: ssh, html_url: web(r.path), archived: !!r.archived, fork: false }
        : { name, path_with_namespace: r.path, description: r.description ?? null, visibility: vis, default_branch: r.defaultBranch ?? "main", last_activity_at: r.updatedAt ?? "2026-12-01T10:00:00Z", http_url_to_repo: https, ssh_url_to_repo: ssh, web_url: web(r.path), archived: !!r.archived };
    }),
  );
}
