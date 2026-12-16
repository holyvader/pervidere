import { appendFileSync, readFileSync } from "node:fs";
import type { HostTool } from "./hostCli.ts";

/*
 * The fake GitHub / GitLab CLIs (Git panel spec F0): on only when RAE_FAKE_HOST is exactly "1",
 * like the other test worlds (fakeNet.ts, fakeAgent.ts). `toolPath` and `run` in hostCli.ts ask
 * here instead of the disk and `execFile`: no process is started. The world is a JSON file named by
 * RAE_FAKE_HOST_FILE (read only when the fake is on), re-read on every call so a test switches modes
 * by rewriting it; a missing or unreadable file reads as both tools missing. Only the calls the app
 * makes are answered; anything else rejects, so a new call site can't pass by accident. Every call
 * is appended to `world.log` (one JSON argument list per line) when it names a file, and to
 * `world.hostLog` as `{tool, host, env, args}` (the host it answered for, and GH_HOST / GITLAB_HOST).
 *
 * Hosts: a tool is logged in to its own public host (gh: github.com, glab: gitlab.com) and to the
 * hosts the world lists (`hosts: {glab: [...], gh: [...]}`) or RAE_FAKE_HOST_HOSTS names
 * ("repo.example.test" = glab, "gh:ghe.example.test" = gh, comma-separated); `configured` hosts are
 * in its config but can't log in (an expired token). Like the real CLIs, a call is for the host its
 * `--hostname` / `-R` names, else GH_HOST / GITLAB_HOST, else the public one, and fails for a host
 * the tool isn't logged in to. With no world `hosts` and no RAE_FAKE_HOST_HOSTS, the public host only.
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
  configured?: Partial<Record<HostTool, string[]>>;
}

export const fakeHostOn = (env: NodeJS.ProcessEnv = process.env) => env.RAE_FAKE_HOST === "1";

function readWorld(env: NodeJS.ProcessEnv = process.env): World | undefined {
  if (!fakeHostOn(env)) return undefined;
  const file = env.RAE_FAKE_HOST_FILE;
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

/** The hosts a fake tool is logged in to: its public host, the world's `hosts`, RAE_FAKE_HOST_HOSTS. */
export function fakeLoggedIn(tool: HostTool, w: World | undefined, env: NodeJS.ProcessEnv = process.env): string[] {
  const fromEnv = (env.RAE_FAKE_HOST_HOSTS ?? "")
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

/** `run(tool, args, …)` of the fake: the answer the real CLI would print, or its failure. */
export async function fakeHostRun(tool: HostTool, args: readonly string[], timeoutMs: number, env: Record<string, string> = {}): Promise<string> {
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
  // gh pr list -R host/owner/repo --state open --limit N --json …
  if (tool === "gh" && args[0] === "pr" && args[1] === "list") {
    return JSON.stringify(
      requests
        .filter((r) => r.state === "open")
        .map((r) => ({ number: r.number, title: r.title, author: { login: r.author }, headRefOid: r.sha, headRefName: r.headBranch, baseRefName: r.baseBranch, isDraft: !!r.draft, url: `https://${host}/${repoOfCall(tool, args) ?? "acme/demo"}/pull/${r.number}`, updatedAt: "2026-01-10T10:00:00Z" })),
    );
  }
  // glab mr list -R https://host/path --per-page N --output json
  if (tool === "glab" && args[0] === "mr" && args[1] === "list") {
    return JSON.stringify(
      requests
        .filter((r) => r.state === "open")
        .map((r) => ({ iid: r.number, title: r.title, author: { username: r.author }, sha: r.sha, source_branch: r.headBranch, target_branch: r.baseBranch, draft: !!r.draft, web_url: `https://${host}/${repoOfCall(tool, args) ?? "acme/demo"}/-/merge_requests/${r.number}`, updated_at: "2026-01-10T10:00:00Z" })),
    );
  }
  // gh api --method GET --hostname H repos/<owner>/<repo>/commits/<sha>/pulls
  // glab api --method GET --hostname H projects/<encoded>/repository/commits/<sha>/merge_requests
  if (args[0] === "api") {
    const endpoint = args[args.length - 1] ?? "";
    if (args.includes("graphql")) return JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false, endCursor: "" }, nodes: [] } } } } });
    if (args.includes("-f") || args.includes("-F") || args.includes("--input")) return fail("unknown command (a field would make it a POST)");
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
  }
  return fail(`unknown command: ${tool} ${args.join(" ")}`);
}
