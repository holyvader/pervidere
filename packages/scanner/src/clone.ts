import { NOT_JSON } from "@pervidere/schema/say";
import { spawn } from "node:child_process";
import { accessSync, constants, lstatSync, mkdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, isAbsolute, join, sep } from "node:path";
import type { CloneEvent, CloneHost, CloneListing, CloneProtocol, CloneProvider, CloneRepo } from "@pervidere/schema";
import { fakeHostOn } from "./fakeHost.ts";
import { GIT_MISSING, gitPath } from "./git.ts";
import { type HostTool, run, runOutput, toolPath } from "./hostCli.ts";

/*
 * Clone a repository from the user's own GitHub / GitLab logins (G2, Bart: "get a project from a repo
 * without a folder"). Listing: every host `gh auth status` / `glab auth status` names (github.com, GitHub
 * Enterprise, gitlab.com, self-hosted GitLab), each asked through its CLI's `api` with the CLI's own login
 * (no token is read here), briefly cached. Cloning: `git clone --progress` into a new folder of a folder
 * the user chose, its progress streamed as NDJSON `CloneEvent`s; cancelling kills git and removes the
 * folder it was cloning into (which this module created, so nothing else is ever removed).
 */

const PUBLIC: Record<HostTool, string> = { gh: "github.com", glab: "gitlab.com" };
const PROVIDER: Record<HostTool, CloneProvider> = { gh: "github", glab: "gitlab" };
const HOST_RE = /^[a-z0-9][a-z0-9.-]*(:\d{1,5})?$/i;
/** 100 per page, at most this many pages per host (1,000 repositories); a search asks the host past that. */
export const MAX_PAGES = 10;
const PER_PAGE = 100;
const TTL = 60_000;

// ── auth status ──────────────────────────────────────────────────────────────────────────────────

export interface AuthHost {
  host: string;
  authed: boolean;
  account?: string;
  protocol?: CloneProtocol;
  /** The CLI's own words when it couldn't log in. */
  why?: string;
}

/**
 * The hosts in `gh auth status` / `glab auth status` (no `--hostname`): each host alone on a line, its
 * checks indented under it. gh 2.40+: "✓ Logged in to H account A (keyring)", "- Git operations protocol:
 * https", "X Failed to log in to H account A"; older gh and glab: "✓ Logged in to H as A (…)", "✓ Git
 * operations for H configured to use ssh protocol.", glab's failure "x H: API call failed: …".
 */
export function parseAuthStatus(output: string): AuthHost[] {
  const out = new Map<string, AuthHost>();
  let cur: AuthHost | undefined;
  for (const raw of output.split("\n")) {
    const line = raw.replace(/\r$/, "");
    if (!line.trim()) continue;
    if (!/^\s/.test(line) && HOST_RE.test(line.trim())) {
      const host = line.trim().toLowerCase();
      cur = out.get(host) ?? { host, authed: false };
      out.set(host, cur);
      continue;
    }
    if (!cur || !/^\s/.test(line)) continue;
    const t = line.trim();
    const logged = t.match(/Logged in to \S+ (?:account|as) (\S+)/);
    if (logged && /^[✓✔]/.test(t)) {
      // the first account listed is the active one
      if (!cur.authed) cur.account = logged[1];
      cur.authed = true;
    } else if (/^[xX✗×!]\s/.test(t) && !cur.why) cur.why = t.replace(/^[xX✗×!]\s+/, "");
    const proto = t.match(/Git operations protocol:\s*(https|ssh)/i) ?? t.match(/configured to use (https|ssh) protocol/i);
    if (proto && !cur.protocol) cur.protocol = proto[1]!.toLowerCase() as CloneProtocol;
  }
  return [...out.values()];
}

/** What to run to sign in to a host. */
export const loginHint = (tool: HostTool, host: string) => (host === PUBLIC[tool] ? `${tool} auth login` : `${tool} auth login --hostname ${host}`);

// ── the host APIs' answers ───────────────────────────────────────────────────────────────────────

const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);

/** GitHub's `user/repos` items → ours (unusable items dropped). */
export function parseGhRepos(list: unknown, host: string): CloneRepo[] {
  if (!Array.isArray(list)) throw new Error("gh answered something unexpected");
  return list.flatMap((r: Record<string, unknown>): CloneRepo[] => {
    const name = str(r?.name);
    const fullPath = str(r?.full_name);
    const httpsUrl = str(r?.clone_url);
    if (!name || !fullPath || !httpsUrl) return [];
    const vis = str(r.visibility);
    return [
      {
        host,
        provider: "github",
        name,
        fullPath,
        description: str(r.description),
        visibility: vis === "internal" ? "internal" : vis === "private" || r.private === true ? "private" : "public",
        defaultBranch: str(r.default_branch),
        updatedAt: str(r.pushed_at) ?? str(r.updated_at),
        httpsUrl,
        sshUrl: str(r.ssh_url),
        webUrl: str(r.html_url),
        ...(r.archived === true ? { archived: true } : {}),
        ...(r.fork === true ? { fork: true } : {}),
      },
    ];
  });
}

/** GitLab's `projects` items → ours. */
export function parseGlabProjects(list: unknown, host: string): CloneRepo[] {
  if (!Array.isArray(list)) throw new Error("glab answered something unexpected");
  return list.flatMap((p: Record<string, unknown>): CloneRepo[] => {
    const fullPath = str(p?.path_with_namespace);
    const httpsUrl = str(p?.http_url_to_repo);
    if (!fullPath || !httpsUrl) return [];
    const vis = str(p.visibility);
    return [
      {
        host,
        provider: "gitlab",
        name: str(p.name) ?? fullPath.split("/").pop()!,
        fullPath,
        description: str(p.description),
        visibility: vis === "internal" ? "internal" : vis === "public" ? "public" : "private",
        defaultBranch: str(p.default_branch),
        updatedAt: str(p.last_activity_at),
        httpsUrl,
        sshUrl: str(p.ssh_url_to_repo),
        webUrl: str(p.web_url),
        ...(p.archived === true ? { archived: true } : {}),
        ...(p.forked_from_project ? { fork: true } : {}),
      },
    ];
  });
}

/** The endpoint of one page (and an optional server-side search, GitLab only). */
export function listEndpoint(tool: HostTool, page: number, search?: string): string {
  if (tool === "gh") return `user/repos?affiliation=owner,collaborator,organization_member&sort=pushed&per_page=${PER_PAGE}&page=${page}`;
  return `projects?membership=true&order_by=last_activity_at&per_page=${PER_PAGE}&page=${page}${search ? `&search=${encodeURIComponent(search)}` : ""}`;
}

async function listHost(tool: HostTool, host: string, search?: string): Promise<{ repos: CloneRepo[]; truncated: boolean }> {
  const repos: CloneRepo[] = [];
  const cwd = homedir();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const out = await run(tool, ["api", "--hostname", host, listEndpoint(tool, page, search)], cwd, 30_000, undefined, host);
    let list: unknown;
    try {
      list = JSON.parse(out);
    } catch {
      throw new Error(`${tool} answered something unexpected`);
    }
    const got = tool === "gh" ? parseGhRepos(list, host) : parseGlabProjects(list, host);
    repos.push(...got);
    if ((list as unknown[]).length < PER_PAGE) return { repos, truncated: false };
  }
  return { repos, truncated: true };
}

// ── the listing ──────────────────────────────────────────────────────────────────────────────────

const cache = new Map<string, { at: number; value: Promise<unknown> }>();
function cached<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.value as Promise<T>;
  const value = fn();
  cache.set(key, { at: Date.now(), value });
  // a failure isn't kept: the next ask tries again
  value.catch(() => cache.delete(key));
  return value;
}
/** Forgets the listings (Refresh, or after signing in). */
export const forgetCloneListings = () => cache.clear();

/** Whether a repository matches a search (name, path, description; every word). */
export function matchesSearch(r: CloneRepo, q: string): boolean {
  const hay = `${r.name} ${r.fullPath} ${r.description ?? ""} ${r.host}`.toLowerCase();
  return q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

/** Where clones go by default: the first of ~/Projects, ~/projects, ~/Developer, ~/dev, ~/code, ~/src that exists, else home. */
export function defaultParent(home = homedir()): string {
  for (const d of ["Projects", "projects", "Developer", "dev", "code", "src"]) {
    const p = join(home, d);
    try {
      if (statSync(p).isDirectory()) return p;
    } catch {
      /* not there */
    }
  }
  return home;
}

async function hostsOf(tool: HostTool): Promise<AuthHost[]> {
  const { output } = await runOutput(tool, ["auth", "status"], homedir());
  return parseAuthStatus(output);
}

/** Every host a CLI knows and its repositories (`q`: filtered; GitLab hosts past the page limit are searched there). */
export async function listCloneRepos(opts: { q?: string; refresh?: boolean } = {}): Promise<CloneListing> {
  if (opts.refresh) forgetCloneListings();
  const q = (opts.q ?? "").trim().slice(0, 200);
  const tools: HostTool[] = ["gh", "glab"];
  const missing = tools.filter((t) => !toolPath(t));
  const perTool = await Promise.all(
    tools
      .filter((t) => !missing.includes(t))
      .map(async (tool) => {
        const hosts = await cached(`hosts:${tool}`, () => hostsOf(tool)).catch(() => [] as AuthHost[]);
        // installed, signed in nowhere: say how for its public host
        const list = hosts.length ? hosts : [{ host: PUBLIC[tool], authed: false } as AuthHost];
        return Promise.all(
          list.map(async (h): Promise<{ host: CloneHost; repos: CloneRepo[] }> => {
            const base = { host: h.host, provider: PROVIDER[tool], tool, protocol: h.protocol ?? "https", ...(h.account ? { account: h.account } : {}) } as const;
            if (!h.authed) {
              const why = h.why ? `${h.why}. ` : "";
              return { host: { ...base, state: "signed-out", error: `${why}Sign in: run \`${loginHint(tool, h.host)}\`` }, repos: [] };
            }
            try {
              const all = await cached(`repos:${tool}@${h.host}`, () => listHost(tool, h.host));
              let repos = all.repos;
              if (q) {
                repos = repos.filter((r) => matchesSearch(r, q));
                // past the page limit the host is asked (GitLab searches cheaply; GitHub's user/repos can't)
                if (all.truncated && tool === "glab") {
                  const more = await cached(`search:${tool}@${h.host}:${q}`, () => listHost(tool, h.host, q)).catch(() => ({ repos: [] as CloneRepo[] }));
                  const seen = new Set(repos.map((r) => r.fullPath));
                  repos = [...repos, ...more.repos.filter((r) => !seen.has(r.fullPath))];
                }
              }
              return { host: { ...base, state: "ok", count: all.repos.length, ...(all.truncated ? { truncated: true } : {}) }, repos };
            } catch (e) {
              const msg = String((e as Error)?.message ?? e).slice(0, 300);
              const login = /auth|login|401|403 forbidden|token/i.test(msg) ? ` Run \`${loginHint(tool, h.host)}\`` : "";
              return { host: { ...base, state: "error", error: `${msg}.${login}`.replace(/\.\./, ".") }, repos: [] };
            }
          }),
        );
      }),
  );
  const flat = perTool.flat();
  const repos = flat.flatMap((x) => x.repos).sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  return { hosts: flat.map((x) => x.host), repos, missing, defaultParent: defaultParent(), ...(fakeHostOn() ? { fake: true as const } : {}) };
}

// ── where a clone may go ─────────────────────────────────────────────────────────────────────────

/**
 * The URLs git is given: https / http / ssh / git / file URLs and scp-like `user@host:path`; never an
 * option (`-…`), a `transport::address` (ext:: runs commands), whitespace or control characters.
 */
export function cloneUrlProblem(url: unknown): string | undefined {
  if (typeof url !== "string" || !url.trim()) return "A repository URL is required";
  const u = url.trim();
  if (u.length > 2048) return "That URL is too long";
  // oxlint-disable-next-line no-control-regex -- deliberately refusing control characters
  if (/[\s\0-\x1f\x7f]/.test(u)) return "A repository URL has no spaces or control characters";
  if (u.startsWith("-")) return "Not a repository URL";
  if (/^[A-Za-z][\w+.-]*::/.test(u)) return "Only https, ssh, git and file URLs can be cloned";
  const scp = u.match(/^([\w.-]+)@([A-Za-z0-9][A-Za-z0-9.-]*):(.+)$/);
  if (scp && !u.includes("://")) return scp[3]!.startsWith("-") ? "Not a repository URL" : undefined;
  let parsed: URL;
  try {
    parsed = new URL(u);
  } catch {
    return "Not a repository URL: paste an https:// or git@host:path address";
  }
  if (!["https:", "http:", "ssh:", "git:", "file:"].includes(parsed.protocol)) return "Only https, ssh, git and file URLs can be cloned";
  if (parsed.password || (parsed.protocol !== "ssh:" && parsed.username) || parsed.search || parsed.hash)
    return "Use a clean repository URL without credentials, query or fragment. Use SSH or your Git credential manager.";
  if (parsed.protocol !== "file:" && (!parsed.hostname || parsed.hostname.startsWith("-"))) return "That URL has no host";
  if (parsed.pathname.replace(/\/+/g, "") === "") return "That URL names no repository";
  return undefined;
}

/** The folder name a URL suggests: its last part without `.git`. */
export function repoNameOf(url: string): string {
  const last = url.trim().replace(/[/\\]+$/, "").split(/[/:\\]/).pop() ?? "";
  return last.replace(/\.git$/i, "");
}

/** A folder name: one path segment, not hidden, no option-like start, at most 255 characters. */
export function folderNameProblem(name: unknown): string | undefined {
  if (typeof name !== "string" || !name.trim()) return "A folder name is required";
  const n = name.trim();
  if (n.length > 255) return "That folder name is too long";
  // oxlint-disable-next-line no-control-regex -- deliberately refusing control characters
  if (n === "." || n === ".." || /[/\\\0-\x1f\x7f]/.test(n)) return "A folder name can't contain / or \\";
  if (n.startsWith("-") || n.startsWith(".")) return "A folder name can't start with - or .";
  return undefined;
}

/** The places clones may go into: home, the temp folder, external volumes on macOS, and `PERVIDERE_CLONE_ROOTS` (path list). */
export function cloneRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const roots = [homedir(), tmpdir(), ...(process.platform === "darwin" ? ["/Volumes"] : []), ...(env.PERVIDERE_CLONE_ROOTS ?? "").split(delimiter).filter(Boolean)];
  return roots.flatMap((r) => {
    try {
      return [realpathSync(r)];
    } catch {
      return [];
    }
  });
}
const inside = (p: string, root: string) => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep);

export interface CloneTarget {
  url: string;
  parent: string;
  name: string;
  dest: string;
}

/** Checks a clone request: a usable URL, a parent folder that exists, is writable and is in a clone root, a new folder name. */
export function cloneTarget(body: unknown, roots = cloneRoots()): CloneTarget | { error: string } {
  const b = (body && typeof body === "object" ? body : {}) as { url?: unknown; parentDir?: unknown; folderName?: unknown };
  const urlProblem = cloneUrlProblem(b.url);
  if (urlProblem) return { error: urlProblem };
  const nameProblem = folderNameProblem(b.folderName);
  if (nameProblem) return { error: nameProblem };
  // "~/Projects" as typed in Settings: the home folder
  if (typeof b.parentDir === "string" && /^~(?=$|[/\\])/.test(b.parentDir.trim())) b.parentDir = homedir() + b.parentDir.trim().slice(1);
  if (typeof b.parentDir !== "string" || !b.parentDir || !isAbsolute(b.parentDir)) return { error: "Choose the folder to clone into" };
  let parent: string;
  try {
    parent = realpathSync(b.parentDir);
    if (!statSync(parent).isDirectory()) return { error: `Not a folder: ${b.parentDir}` };
  } catch {
    return { error: `That folder doesn't exist: ${b.parentDir}` };
  }
  if (!roots.some((r) => inside(parent, r))) return { error: `Clone into a folder inside your home folder (${b.parentDir} isn't)` };
  try {
    accessSync(parent, constants.W_OK);
  } catch {
    return { error: `You can't write to ${b.parentDir}` };
  }
  const name = (b.folderName as string).trim();
  const dest = join(parent, name);
  if (lstatExists(dest)) return { error: `${name} already exists in that folder: pick another name` };
  return { url: (b.url as string).trim(), parent, name, dest };
}
const lstatExists = (p: string) => {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
};

// ── git clone's progress ─────────────────────────────────────────────────────────────────────────

export interface CloneProgress {
  phase: string;
  percent?: number;
  detail?: string;
}

/** git's progress lines (`\r`-separated updates on stderr): "Receiving objects:  45% (450/1000), 1.2 MiB | 2 MiB/s". */
export function parseCloneProgress(text: string): CloneProgress[] {
  const out: CloneProgress[] = [];
  for (const raw of text.split(/[\r\n]+/)) {
    const line = raw.replace(/^remote:\s*/, "").trim();
    const m = line.match(/^([A-Z][A-Za-z ]+?):\s+(\d{1,3})%\s*(?:\(([^)]*)\))?\s*(?:,\s*(.*?))?(?:,\s*done\.?)?$/);
    if (m) {
      out.push({ phase: m[1]!, percent: Math.min(100, Number(m[2])), detail: [m[3], m[4]].filter(Boolean).join(", ") || undefined });
      continue;
    }
    const c = line.match(/^(Cloning into|Counting objects|Enumerating objects|Compressing objects)\b/);
    if (c) out.push({ phase: c[1]! === "Cloning into" ? "Connecting" : c[1]! });
  }
  return out;
}

/** The whole clone's share done: receiving is most of it, then resolving deltas, then checking out files. */
export function overallPercent(p: CloneProgress): number {
  const pct = p.percent ?? 0;
  switch (p.phase) {
    case "Receiving objects":
      return Math.round(5 + pct * 0.75);
    case "Resolving deltas":
      return Math.round(80 + pct * 0.12);
    case "Updating files":
    case "Checking out files":
      return Math.round(92 + pct * 0.08);
    case "Connecting":
      return 0;
    default:
      // the remote's counting / compressing
      return Math.round(pct * 0.05);
  }
}

/** git's last meaningful line ("fatal: …"), with what to do about the usual login failures. */
export function cloneFailure(stderr: string): string {
  const lines = stderr.split(/[\r\n]+/).map((l) => l.trim()).filter(Boolean);
  const fatal = lines.filter((l) => /^(fatal|error):/i.test(l)).pop() ?? lines.pop() ?? "git clone failed";
  const msg = fatal.replace(/^(fatal|error):\s*/i, "");
  if (/Permission denied \(publickey|Host key verification failed/i.test(stderr)) return `${msg}. SSH couldn't sign in to the host: add your SSH key there, or clone with HTTPS`;
  if (/could not read Username|terminal prompts disabled|Authentication failed/i.test(stderr)) return `${msg}. Git has no login for this host: run \`gh auth setup-git\` (GitHub) or clone with SSH`;
  return msg;
}

// ── the clone itself ─────────────────────────────────────────────────────────────────────────────

const running = new Set<{ dest: string }>();
export const MAX_CLONES = 3;
export const CLONE_BODY_MAX = 8 * 1024;

export interface CloneJob {
  cancel: () => void;
  done: Promise<void>;
}

/**
 * POST /api/clone: the request checked first (405 / 415 / 400 / 409 / 429 with `{error}`), else the clone
 * starts and `onEvent` gets its events; `cancel()` (the request aborted) stops it.
 */
export function startClone(method: string, contentType: string, body: unknown, onEvent: (e: CloneEvent) => void): { status: number; body: { error: string } } | { job: CloneJob } {
  if (method !== "POST") return { status: 405, body: { error: "POST only" } };
  if (!contentType.startsWith("application/json")) return { status: 415, body: { error: NOT_JSON } };
  const target = cloneTarget(body);
  if ("error" in target) return { status: 400, body: { error: target.error } };
  const git = gitPath();
  if (!git) return { status: 400, body: { error: GIT_MISSING } };
  if (running.size >= MAX_CLONES) return { status: 429, body: { error: "Three clones are running already: wait for one to finish" } };
  if ([...running].some((r) => r.dest === target.dest)) return { status: 409, body: { error: "That folder is being cloned into already" } };
  try {
    // created here (fails if something appeared meanwhile), so removing it on failure removes only ours
    mkdirSync(target.dest);
  } catch (e) {
    return { status: 409, body: { error: `Couldn't create ${target.name}: ${(e as Error).message}` } };
  }
  const entry = { dest: target.dest };
  running.add(entry);
  onEvent({ type: "started", dest: target.dest });
  const child = spawn(git, ["-c", "protocol.ext.allow=never", "clone", "--progress", "--", target.url, target.dest], {
    cwd: target.parent,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", LC_ALL: "C", LANG: "C" },
  });
  let cancelled = false;
  let stderr = "";
  let last = "";
  child.stdout?.resume();
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (d: string) => {
    stderr = (stderr + d).slice(-16_384);
    for (const p of parseCloneProgress(d)) {
      const key = `${p.phase}:${p.percent ?? ""}`;
      if (key === last) continue;
      last = key;
      onEvent({ type: "progress", phase: p.phase, ...(p.percent !== undefined ? { percent: p.percent } : {}), ...(p.detail ? { detail: p.detail } : {}), overall: overallPercent(p) });
    }
  });
  const kill = (signal: NodeJS.Signals) => {
    try {
      if (child.pid && process.platform !== "win32") process.kill(-child.pid, signal);
      else child.kill(signal);
    } catch {
      /* gone */
    }
  };
  const done = new Promise<void>((resolveDone) => {
    const finish = (code: number | null, error?: string) => {
      running.delete(entry);
      if (code === 0 && !cancelled) {
        onEvent({ type: "done", path: target.dest });
        return resolveDone();
      }
      // a half-made clone goes (the folder is the one created above)
      try {
        rmSync(target.dest, { recursive: true, force: true, maxRetries: 3 });
      } catch {
        /* best effort */
      }
      onEvent(cancelled ? { type: "cancelled" } : { type: "error", message: error ?? cloneFailure(stderr) });
      resolveDone();
    };
    child.on("error", (e) => finish(null, `Couldn't run git: ${e.message}`));
    child.on("close", (code) => finish(code));
  });
  return {
    job: {
      done,
      cancel: () => {
        if (cancelled || !running.has(entry)) return;
        cancelled = true;
        kill("SIGTERM");
        setTimeout(() => running.has(entry) && kill("SIGKILL"), 2000).unref?.();
      },
    },
  };
}

/** GET /api/clone/repos?q=&refresh=1 (the one read route; both servers call it). */
export async function cloneReposRequest(method: string, params: URLSearchParams): Promise<{ status: number; body: unknown }> {
  if (method !== "GET") return { status: 405, body: { error: "GET only" } };
  return { status: 200, body: await listCloneRepos({ q: params.get("q") ?? undefined, refresh: params.get("refresh") === "1" }) };
}

/** GET /api/clone/check?url=&parentDir=&folderName=: what Clone would refuse now (the dialog's line before Clone); no url: the folder only. */
export function cloneCheck(params: URLSearchParams): { status: number; body: unknown } {
  const t = cloneTarget({ url: params.get("url") || "https://example.invalid/x", parentDir: params.get("parentDir"), folderName: params.get("folderName") });
  return { status: 200, body: "error" in t ? { ok: false, error: t.error } : { ok: true, dest: t.dest } };
}
