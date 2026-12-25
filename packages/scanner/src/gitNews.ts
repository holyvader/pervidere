import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FailedCheckLogs, HostCiState, RemoteMain, RequestNews, RequestsNews, RequestWord } from "@pervidere/schema";
import { git, GIT_MISSING, gitPath, readOnlyGit, repoOf } from "./git.ts";
import { failure, type GhCheck, ghCheckState, ghReviewers, glabCiState, gitHostRequest, rollup, target, type Target, whoAmI } from "./gitMrs.ts";
import { hostProjectPath, run } from "./hostCli.ts";

/*
 * What a flow's event steps ask of the host and the remote (viewer/src/lib/flowEvents.ts), read only:
 *   GET /api/git/request-news?path=              → your open requests' CI and what others wrote on them, and who is asked to review
 *   GET /api/git/failed-logs?path=&number=       → the end of the log of a request's failed checks
 *   GET /api/git/remote-main?path=&known=<sha>   → where the remote's main branch is, and what that means for the branch here
 *
 * What others write may start an assistant, so only people with a say in the repository count: on
 * GitHub its owner, members and collaborators, on GitLab members from Reporter up. A stranger's
 * comment on a public repository is never read out.
 */

const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const TEXT_MAX = 4000;
const WORDS_MAX = 20;
/** GitLab needs calls of its own for each request: the newest of yours. */
const GLAB_MINE_MAX = 10;
const MEMBER_MIN = 20;

interface GhWord {
  id?: string;
  author?: { login?: string };
  authorAssociation?: string;
  body?: string;
  createdAt?: string;
  submittedAt?: string;
  state?: string;
  url?: string;
}
interface GhNewsRow {
  number: number;
  title?: string;
  author?: { login?: string };
  headRefOid?: string;
  headRefName?: string;
  baseRefName?: string;
  url?: string;
  reviewRequests?: { login?: string; slug?: string; name?: string }[];
  statusCheckRollup?: (GhCheck & { name?: string; context?: string })[] | null;
  comments?: GhWord[];
  reviews?: GhWord[];
}

const word = (w: GhWord, what: RequestWord["what"]): RequestWord => ({ id: w.id ?? `${w.author?.login}-${w.createdAt ?? w.submittedAt}`, what, by: w.author?.login ?? "someone", body: (w.body ?? "").slice(0, TEXT_MAX), ...(w.url ? { url: w.url } : {}) });

async function newsGh(t: Target, me: string | undefined): Promise<RequestNews[]> {
  const out = await run("gh", ["pr", "list", "-R", `${t.remote.host}/${t.remote.path}`, "--state", "open", "--limit", "100", "--json", "number,title,author,headRefOid,headRefName,baseRefName,url,reviewRequests,statusCheckRollup,comments,reviews"], t.root, 30_000, undefined, t.remote.host);
  const list = JSON.parse(out) as GhNewsRow[];
  if (!Array.isArray(list)) throw new SyntaxError("not a list");
  return list.flatMap((p): RequestNews[] => {
    if (!Number.isInteger(p?.number) || !me) return [];
    const mine = p.author?.login === me;
    const asked = !mine && ghReviewers(p.reviewRequests).includes(me);
    if (!mine && !asked) return [];
    const others = (l: GhWord[] | undefined) => (l ?? []).filter((w) => w.author?.login !== me && TRUSTED.has(w.authorAssociation ?? ""));
    const checks = Array.isArray(p.statusCheckRollup) ? p.statusCheckRollup : [];
    const ci = rollup(checks.map(ghCheckState));
    return [
      {
        number: p.number,
        provider: "github",
        title: p.title ?? "",
        sha: p.headRefOid ?? "",
        headBranch: p.headRefName ?? "",
        baseBranch: p.baseRefName ?? "",
        ...(p.url ? { url: p.url } : {}),
        ...(p.author?.login ? { author: p.author.login } : {}),
        mine,
        asked,
        ...(mine && ci ? { ci } : {}),
        failed: mine ? checks.filter((c) => ghCheckState(c) === "failed").map((c) => c.name ?? c.context ?? "check") : [],
        // an approval with nothing written asks for nothing
        words: mine ? [...others(p.comments).map((w) => word(w, "comment")), ...others(p.reviews).filter((w) => w.state === "CHANGES_REQUESTED" || w.state === "COMMENTED" || !!w.body?.trim()).map((w) => word(w, w.state === "CHANGES_REQUESTED" ? "changes" : "review"))].slice(-WORDS_MAX) : [],
      },
    ];
  });
}

interface GlabRow {
  iid: number;
  title?: string;
  author?: { username?: string };
  sha?: string;
  source_branch?: string;
  target_branch?: string;
  web_url?: string;
  updated_at?: string;
  reviewers?: { username?: string }[];
  user_notes_count?: number;
  head_pipeline?: { id?: number; status?: string } | null;
  pipeline?: { id?: number; status?: string } | null;
}
/** Whether a GitLab user has a say in the project, asked once in a while. */
const members = new Map<string, { at: number; ok: boolean }>();
const MEMBER_TTL = 10 * 60_000;

async function newsGlab(t: Target, me: string | undefined): Promise<RequestNews[]> {
  const project = hostProjectPath("glab", t.remote.path);
  if (!project || !me) return [];
  const base = `projects/${encodeURIComponent(project)}`;
  const api = <T>(endpoint: string) => run("glab", ["api", "--method", "GET", "--hostname", t.remote.host, endpoint], t.root, 30_000, undefined, t.remote.host).then((o) => JSON.parse(o) as T);
  const out = JSON.parse(await run("glab", ["mr", "list", "-R", `https://${t.remote.host}/${t.remote.path}`, "--per-page", "100", "--output", "json"], t.root, 30_000, undefined, t.remote.host)) as GlabRow[];
  if (!Array.isArray(out)) throw new SyntaxError("not a list");
  const trusted = async (id: number) => {
    const key = `${t.remote.host}/${project}#${id}`;
    const hit = members.get(key);
    if (hit && Date.now() - hit.at < MEMBER_TTL) return hit.ok;
    const ok = await api<{ access_level?: number }>(`${base}/members/all/${id}`).then((m) => (m.access_level ?? 0) >= MEMBER_MIN, () => false);
    members.set(key, { at: Date.now(), ok });
    return ok;
  };
  const row = (m: GlabRow, mine: boolean): RequestNews => ({ number: m.iid, provider: "gitlab", title: m.title ?? "", sha: m.sha ?? "", headBranch: m.source_branch ?? "", baseBranch: m.target_branch ?? "", ...(m.web_url ? { url: m.web_url } : {}), ...(m.author?.username ? { author: m.author.username } : {}), mine, asked: !mine && !!m.reviewers?.some((r) => r.username === me), failed: [], words: [] });
  const list = out.filter((m) => Number.isInteger(m?.iid));
  const mine = list
    .filter((m) => m.author?.username === me)
    .sort((a, b) => (b.updated_at ?? "").localeCompare(a.updated_at ?? ""))
    .slice(0, GLAB_MINE_MAX);
  const full = await Promise.all(
    mine.map(async (m): Promise<RequestNews> => {
      const one = await api<GlabRow>(`${base}/merge_requests/${m.iid}`);
      const pipe = one.head_pipeline ?? one.pipeline;
      const ci: HostCiState | undefined = glabCiState(pipe?.status);
      const jobs = ci === "failed" && pipe?.id ? await api<{ name?: string; status?: string }[]>(`${base}/pipelines/${pipe.id}/jobs?per_page=100`).catch(() => []) : [];
      const notes = m.user_notes_count ? await api<{ id: number; body?: string; system?: boolean; author?: { id?: number; username?: string } }[]>(`${base}/merge_requests/${m.iid}/notes?sort=desc&order_by=created_at&per_page=${WORDS_MAX}`).catch(() => []) : [];
      const words: RequestWord[] = [];
      for (const n of notes) {
        if (n.system || !n.author?.id || n.author.username === me || !(await trusted(n.author.id))) continue;
        words.unshift({ id: String(n.id), what: "comment", by: n.author.username ?? "someone", body: (n.body ?? "").slice(0, TEXT_MAX), ...(m.web_url ? { url: `${m.web_url}#note_${n.id}` } : {}) });
      }
      return { ...row({ ...m, sha: one.sha ?? m.sha }, true), ...(ci ? { ci } : {}), failed: jobs.filter((j) => glabCiState(j.status) === "failed").map((j) => j.name ?? "job"), words };
    }),
  );
  return [...full, ...list.map((m) => row(m, false)).filter((r) => r.asked && r.author !== me)];
}

export async function gitRequestNews(path: string): Promise<RequestsNews> {
  const t = await target(path);
  if ("unavailable" in t) return { requests: [], unavailable: t.unavailable };
  try {
    const me = await whoAmI(t);
    if (!me) return { requests: [], error: `${t.tool} didn't say who is logged in` };
    return { requests: await (t.tool === "gh" ? newsGh(t, me) : newsGlab(t, me)), me };
  } catch (e) {
    return { requests: [], error: failure(t.tool, e) };
  }
}

const LOG_LINES = 120;
const LOG_CHARS = 8000;
const LOGS_MAX = 3;
/** The part of a CI log worth reading: the lines up to its last error mark, else its end; colours and timestamps dropped. */
export function logEnd(text: string): string {
  const lines = text
    // oxlint-disable-next-line no-control-regex -- terminal colours and section marks
    .replace(/\x1b\[[0-9;]*[A-Za-z]|\r/g, "")
    .split("\n")
    .map((l) => l.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?(?:\d\d[OE][+ ]?)?/, "").trimEnd())
    .filter((l) => l && !/^section_(start|end):/.test(l));
  // GitHub marks the step's failure; what comes after is cleaning up
  const at = lines.findLastIndex((l) => l.startsWith("##[error]"));
  const end = at < 0 ? lines.length : at + 1;
  return lines.slice(Math.max(0, end - LOG_LINES), end).join("\n").slice(-LOG_CHARS);
}

/** The end of the log of each failed check of a request (the first few; GitHub Actions and GitLab jobs). */
export async function gitFailedLogs(path: string, number: number): Promise<FailedCheckLogs> {
  const t = await target(path);
  if ("unavailable" in t) return { checks: [], error: t.unavailable };
  const d = await gitHostRequest(path, number);
  if (d.error) return { checks: [], error: d.error };
  const project = hostProjectPath("glab", t.remote.path);
  const checks = d.checks.filter((c) => c.state === "failed").slice(0, LOGS_MAX);
  return {
    checks: await Promise.all(
      checks.map(async (c) => {
        // only this repository's own jobs: another service's check has just its link
        const job = c.url ? (t.tool === "gh" ? /\/actions\/runs\/\d+\/job\/(\d+)/.exec(c.url)?.[1] : /\/-\/jobs\/(\d+)/.exec(c.url)?.[1]) : undefined;
        const own = !!c.url && c.url.startsWith(`https://${t.remote.host}/${t.tool === "gh" ? t.remote.path : project}/`);
        const endpoint = !job || !own ? undefined : t.tool === "gh" ? `repos/${t.remote.path}/actions/jobs/${job}/logs` : `projects/${encodeURIComponent(project!)}/jobs/${job}/trace`;
        const log = endpoint ? await run(t.tool, ["api", "--method", "GET", "--hostname", t.remote.host, endpoint], t.root, 30_000, undefined, t.remote.host).then(logEnd, () => undefined) : undefined;
        return { name: c.name, ...(c.url ? { url: c.url } : {}), ...(log ? { log } : {}) };
      }),
    ),
  };
}

const MAIN_REF = "refs/pervidere/fetch/flow-main";
const COMMITS_MAX = 20;
/**
 * Where the remote's main branch is (`ls-remote`). When that isn't `known`, its commits are fetched into a
 * ref of the app's own, and said: which ones this branch doesn't have, and the files a merge would
 * conflict in (`merge-tree` with its objects written to a folder of ours: nothing here changes).
 */
export async function gitRemoteMain(path: string, known: string | undefined): Promise<RemoteMain> {
  if (!gitPath()) return { error: GIT_MISSING };
  const seen = await readOnlyGit("the remote's main branch", async () => {
    const repo = await repoOf(path);
    if (!repo) return { error: "Not in a git repository" };
    const main = repo.defaultBranch;
    const name = repo.remote?.name;
    if (!main || !name) return { error: "No remote with a main branch" };
    const sha = /^[0-9a-f]{40,64}/.exec(await git(repo.root, ["ls-remote", "--", name, `refs/heads/${main}`], undefined, 30_000))?.[0];
    if (!sha) return { error: `${name} has no branch ${main}` };
    const at: RemoteMain = { sha, main, remote: name, ...(repo.branch ? { branch: repo.branch } : {}) };
    if (!known || sha === known) return at;
    // an empty refmap: without it git moves origin/main along, as if you had fetched
    await git(repo.root, ["fetch", "--quiet", "--no-tags", "--refmap=", "--no-write-fetch-head", name, `+refs/heads/${main}:${MAIN_REF}`], undefined, 60_000);
    const list = (await git(repo.root, ["log", "--format=%H%x00%s", `--max-count=${COMMITS_MAX}`, `HEAD..${MAIN_REF}`, "--"])).split("\n").filter(Boolean);
    const total = Number((await git(repo.root, ["rev-list", "--count", `HEAD..${MAIN_REF}`, "--"])).trim());
    return { ...at, root: repo.root, commits: list.map((l) => ({ sha: l.split("\0")[0]!, subject: (l.split("\0")[1] ?? "").slice(0, 200) })), total };
  }).catch((e: Error) => ({ error: e.message }) as RemoteMain & { root?: string });
  const { root, ...at } = seen as RemoteMain & { root?: string };
  if (!root || !at.total || at.branch === at.main) return at;
  const conflicts = await mergeConflicts(root, MAIN_REF).catch(() => undefined);
  return { ...at, ...(conflicts ? { conflicts } : {}) };
}

/** The files merging `ref` into HEAD would conflict in. Undefined: can't be told (a git before 2.38). */
async function mergeConflicts(root: string, ref: string): Promise<string[] | undefined> {
  const objects = (await git(root, ["rev-parse", "--path-format=absolute", "--git-path", "objects"])).trim();
  const ours = mkdtempSync(join(tmpdir(), "pv-merge-"));
  try {
    // exit 1 is "conflicts": the list is on stdout, which `git` drops on failure, so it's asked to say it as a success
    const out = await git(root, ["-c", "alias.pv-merge-tree=!f() { git merge-tree --write-tree --name-only --no-messages \"$@\" || [ $? -eq 1 ]; }; f", "pv-merge-tree", "HEAD", ref], { GIT_OBJECT_DIRECTORY: ours, GIT_ALTERNATE_OBJECT_DIRECTORIES: objects });
    return out.split("\n").slice(1).filter(Boolean);
  } finally {
    rmSync(ours, { recursive: true, force: true });
  }
}
