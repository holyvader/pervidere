import { appendFileSync, readFileSync } from "node:fs";
import type { HostTool } from "./hostCli.ts";

/*
 * The fake GitHub / GitLab CLIs (Git panel spec F0): on only when RAE_FAKE_HOST is exactly "1",
 * like the other test worlds (fakeNet.ts, fakeAgent.ts). `toolPath` and `run` in hostCli.ts ask
 * here instead of the disk and `execFile`: no process is started. The world is a JSON file named by
 * RAE_FAKE_HOST_FILE (read only when the fake is on), re-read on every call so a test switches modes
 * by rewriting it; a missing or unreadable file reads as both tools missing. Only the calls the app
 * makes are answered; anything else rejects, so a new call site can't pass by accident. Every call
 * is appended to `world.log` (one JSON argument list per line) when it names a file.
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
export async function fakeHostRun(tool: HostTool, args: readonly string[], timeoutMs: number): Promise<string> {
  const w = readWorld();
  if (w?.log) {
    try {
      appendFileSync(w.log, `${JSON.stringify([tool, ...args])}\n`);
    } catch {
      /* the test's log folder is gone */
    }
  }
  const mode = modeOf(w, tool);
  if (mode === "missing") return fail(`${tool} isn't installed`);
  if (args[0] === "--version") return `${tool} version 9.9.9 (fake)\n`;
  if (args[0] === "auth" && args[1] === "status") return mode === "unauthed" ? fail(`You are not logged into any hosts. Run ${tool} auth login to authenticate.`) : `Logged in (fake)\n`;
  if (mode === "unauthed") return fail(`To get started with ${tool === "gh" ? "GitHub" : "GitLab"} CLI, please run: ${tool} auth login`);
  if (mode === "offline") return fail(`${tool}: error connecting to ${HOST_OF[tool]}`);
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
        .map((r) => ({ number: r.number, title: r.title, author: { login: r.author }, headRefOid: r.sha, headRefName: r.headBranch, baseRefName: r.baseBranch, isDraft: !!r.draft, url: `https://github.com/acme/demo/pull/${r.number}`, updatedAt: "2026-01-10T10:00:00Z" })),
    );
  }
  // glab mr list -R https://host/path --per-page N --output json
  if (tool === "glab" && args[0] === "mr" && args[1] === "list") {
    return JSON.stringify(
      requests
        .filter((r) => r.state === "open")
        .map((r) => ({ iid: r.number, title: r.title, author: { username: r.author }, sha: r.sha, source_branch: r.headBranch, target_branch: r.baseBranch, draft: !!r.draft, web_url: `https://gitlab.com/acme/demo/-/merge_requests/${r.number}`, updated_at: "2026-01-10T10:00:00Z" })),
    );
  }
  // gh api --method GET --hostname H repos/<owner>/<repo>/commits/<sha>/pulls
  // glab api --method GET --hostname H projects/<encoded>/repository/commits/<sha>/merge_requests
  if (args[0] === "api") {
    const host = args[args.indexOf("--hostname") + 1] ?? "";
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
