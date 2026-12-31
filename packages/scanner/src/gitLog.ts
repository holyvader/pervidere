import { appSent } from "@pervidere/schema/say";
import { createHash } from "node:crypto";
import { existsSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { GitAncestor, GitBranchFlow, GitCommit, GitCommitDetails, GitCommitFile, GitLocate, GitLogPage, GitRefBranch, GitRefLabel, GitRefs, GitResolve, GitSynced, GitSyncedCommit, GitTag } from "@pervidere/schema";
import { hasControlChar } from "@pervidere/schema/plugins";
import { git, GIT_MISSING, gitPath, isBranchName, parseChanges, readOnlyGit, repoOf, repoRootOf, splitFrom, changedFiles, type FileChange } from "./git.ts";
import { repoPath } from "./repoPath.ts";

/*
 * The Git panel's reads (spec F1, review A2–A8, A18–A20): refs, pages of the log with parents and ref
 * labels, one commit's details, what a typed sha / name means, where a commit sits in the log, and a
 * branch's flow (where it forked, which commit merged it). Read only: every command runs under
 * `readOnlyGit`, as arrays (no shell), with user values only (a) inside one `--key=value` argument,
 * (b) after `--end-of-options` as validated revisions, (c) after `--` as a contained, literal path
 * (GIT_LITERAL_PATHSPECS=1). Everything a request sends is validated before any process starts.
 * Both servers route GET /api/git/{refs,log,commit,resolve,locate,branch-flow,commit-requests,ancestor,synced,blame,blame-origin} through `gitLogRequest`.
 */

type Answer = { status: number; body: unknown };

/** The commands' common options: no user config can change what's printed (F1.7, A5). */
export const LOG_PREFIX = [
  "--no-color",
  "--no-show-signature",
  "--no-notes",
  "--no-mailmap",
  "--encoding=UTF-8",
  "--decorate=full",
  "--decorate-refs=refs/heads/",
  "--decorate-refs=refs/remotes/",
  "--decorate-refs=refs/tags/",
  "--decorate-refs=HEAD",
];
/** One commit's fields, NUL-separated (records end with NUL under -z). */
const FORMAT = "--format=%H%x00%P%x00%an%x00%ae%x00%aI%x00%cI%x00%D%x00%s";
const FIELDS = 8;
export const LOCATE_MAX = 10_000;
export const LOG_LIMIT_MAX = 1000;
export const LOG_LIMIT_DEFAULT = 200;
export const FILES_MAX = 2000;
export const REFS_CAP = { local: 2000, remote: 5000, tags: 2000 } as const;
const SHA = /^[0-9a-f]{40,64}$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:\d{2})?)?$/;

let logTimeout = 30_000;
/** Tests: a 1 ms timeout makes `git log` time out (F1.17). */
export const setLogTimeout = (ms: number) => void (logTimeout = ms);

// ── validation (pure) ─────────────────────────────────────────────────────────────────────────────

export interface LogQuery {
  refs: string[];
  skip: number;
  limit: number;
  author?: string;
  grep?: string;
  since?: string;
  until?: string;
  /** As sent (project-relative); the repo-relative form is made once the repository is known. */
  file?: string;
  follow: boolean;
  fp?: string;
}

/** A revision the panel may name: HEAD, a sha, or a full ref name under heads / remotes / tags. */
export function isLogRef(v: string): boolean {
  if (v === "HEAD" || SHA.test(v)) return true;
  const m = /^refs\/(heads|remotes|tags)\/(.+)$/.exec(v);
  return !!m && isBranchName(m[2]!);
}

const intParam = (v: string | null, def: number, min: number, max: number): number | undefined => {
  if (v === null || v === "") return def;
  if (!/^\d{1,7}$/.test(v)) return undefined;
  const n = Number(v);
  return n >= min && n <= max ? n : undefined;
};
const textParam = (v: string | null): string | undefined | false => {
  if (v === null || v === "") return undefined;
  return v.length > 200 || hasControlChar(v) ? false : v;
};
/** A date the panel sends, as git reads it: date-only `since` starts the day, `until` ends it. */
export function dateParam(v: string | null, end: boolean): string | undefined | false {
  if (v === null || v === "") return undefined;
  const m = DATE.exec(v);
  if (!m) return false;
  const [, y, mo, d, h = end ? "23" : "00", mi = end ? "59" : "00", s = end ? "59" : "00", zone = ""] = m;
  const iso = `${y}-${mo}-${d}T${h}:${mi}:${s}${zone}`;
  const t = new Date(zone ? iso : `${y}-${mo}-${d}T${h}:${mi}:${s}Z`);
  if (Number.isNaN(t.getTime()) || t.getUTCMonth() + 1 !== Number(mo) || t.getUTCDate() !== Number(d)) return false;
  return iso;
}

/** The log's query parameters, checked (F1.6): a query, or why not. Pure: no process, no disk. */
export function parseLogQuery(sp: URLSearchParams): LogQuery | { error: string } {
  const refs = sp.getAll("ref");
  if (refs.length > 20) return { error: "Too many refs (20 at most)" };
  if (!refs.every(isLogRef)) return { error: "Invalid ref" };
  const skip = intParam(sp.get("skip"), 0, 0, 1_000_000);
  if (skip === undefined) return { error: "Invalid skip" };
  const limit = intParam(sp.get("limit"), LOG_LIMIT_DEFAULT, 1, LOG_LIMIT_MAX);
  if (limit === undefined) return { error: "Invalid limit" };
  const author = textParam(sp.get("author"));
  if (author === false) return { error: "Invalid author" };
  const grep = textParam(sp.get("grep"));
  if (grep === false) return { error: "Invalid text" };
  const since = dateParam(sp.get("since"), false);
  const until = dateParam(sp.get("until"), true);
  if (since === false || until === false) return { error: "Invalid date" };
  if (since && until && Date.parse(since.length > 19 ? since : `${since}Z`) > Date.parse(until.length > 19 ? until : `${until}Z`)) return { error: "The start is after the end" };
  const files = sp.getAll("file");
  if (files.length > 1) return { error: "One path at most" };
  const file = files[0] || undefined;
  if (file !== undefined && (file.length > 4096 || hasControlChar(file) || isAbsolute(file) || /^[A-Za-z]:[\\/]/.test(file))) return { error: "Outside the repository" };
  const fp = sp.get("fp") || undefined;
  if (fp !== undefined && !/^[0-9a-f]{16,64}$/.test(fp)) return { error: "Invalid fp" };
  return { refs, skip, limit, author: author || undefined, grep: grep || undefined, since: since || undefined, until: until || undefined, file, follow: !!file && sp.get("follow") === "1", fp };
}

export const isFiltered = (q: Pick<LogQuery, "author" | "grep" | "since" | "until" | "file">) => !!(q.author || q.grep || q.since || q.until || q.file);

/** `git log` arguments for a page (or a locate: `format` %H, no -z) of `q`, with `path` repo-relative. */
export function logArgs(q: LogQuery, path: string | undefined, opts: { skip: number; max: number; locate?: boolean; names?: boolean }): string[] {
  const args = ["log", ...LOG_PREFIX, "--topo-order"];
  if (opts.locate) args.push("--format=%H");
  // a followed file's name in each commit (before a rename: the old one)
  else if (opts.names) args.push("-z", "--format=%x01%H", "--name-only");
  else args.push("-z", FORMAT);
  if (opts.skip) args.push(`--skip=${opts.skip}`);
  args.push(`--max-count=${opts.max}`);
  if (q.author || q.grep) args.push("--fixed-strings", "--regexp-ignore-case");
  if (q.author) args.push(`--author=${q.author}`);
  if (q.grep) args.push(`--grep=${q.grep}`);
  if (q.since) args.push(`--since=${q.since}`);
  if (q.until) args.push(`--until=${q.until}`);
  args.push(path && q.follow ? "--follow" : "--no-follow");
  // "all" = branches, remotes, tags and HEAD: not --all (refs/pervidere, refs/stash, notes, fetched PR refs)
  if (q.refs.length) args.push("--end-of-options", ...q.refs);
  else args.push("--branches", "--remotes", "--tags", "HEAD");
  args.push("--");
  if (path) args.push(path);
  return args;
}

// ── parsing (pure) ────────────────────────────────────────────────────────────────────────────────

/** `log --follow -z --format=%x01%H --name-only`: sha → the file's (repo-relative) name in that commit. */
export function parseFollowNames(out: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const rec of out.split("\x01")) {
    const [sha, rest] = [rec.slice(0, rec.indexOf("\0")), rec.slice(rec.indexOf("\0") + 1)];
    const name = rest.replace(/^\n/, "").split("\0").find(Boolean);
    if (/^[0-9a-f]{40,64}$/.test(sha) && name) map.set(sha, name);
  }
  return map;
}

/** `%D` with full names → labels; anything but heads / remotes / tags / HEAD is dropped. */
export function parseDecorations(d: string): GitRefLabel[] {
  const out: GitRefLabel[] = [];
  for (const raw of d.split(", ")) {
    const item = raw.trim();
    if (!item) continue;
    if (item === "HEAD") out.push({ kind: "head", name: "HEAD" });
    else if (item.startsWith("HEAD -> refs/heads/")) out.push({ kind: "head", name: item.slice("HEAD -> refs/heads/".length) });
    else if (item.startsWith("tag: refs/tags/")) out.push({ kind: "tag", name: item.slice("tag: refs/tags/".length) });
    else if (item.startsWith("refs/heads/")) out.push({ kind: "local", name: item.slice("refs/heads/".length) });
    else if (item.startsWith("refs/remotes/") && !item.endsWith("/HEAD")) out.push({ kind: "remote", name: item.slice("refs/remotes/".length) });
  }
  return out;
}

/** `git log -z` output of FORMAT → commits. */
export function parseLog(out: string): GitCommit[] {
  const parts = out.split("\0");
  const commits: GitCommit[] = [];
  for (let i = 0; i + FIELDS <= parts.length; i += FIELDS) {
    // a record after the first starts with the newline git puts between them in some modes
    const sha = parts[i]!.replace(/^\n/, "");
    if (!SHA.test(sha)) break;
    const [, parents = "", author = "", email = "", authorDate = "", commitDate = "", deco = "", subject = ""] = parts.slice(i, i + FIELDS);
    const refs = parseDecorations(deco);
    commits.push({ sha, parents: parents ? parents.split(" ") : [], author, email, authorDate, commitDate, subject, ...(refs.length ? { refs } : {}) });
  }
  return commits;
}

/** `%(upstream:track)` → ahead / behind / gone. */
export function parseTrack(t: string): { ahead?: number; behind?: number; gone?: true } {
  if (t === "[gone]") return { gone: true };
  const ahead = /ahead (\d+)/.exec(t)?.[1];
  const behind = /behind (\d+)/.exec(t)?.[1];
  return { ...(ahead ? { ahead: Number(ahead) } : {}), ...(behind ? { behind: Number(behind) } : {}) };
}

const REF_FORMAT = ["%(refname)", "%(objectname)", "%(*objectname)", "%(objecttype)", "%(upstream:short)", "%(upstream:track)", "%(HEAD)", "%(contents:subject)", "%(committerdate:iso-strict)", "%(authorname)", "%(creatordate:iso-strict)", "%(*objecttype)"];

/** One `for-each-ref` line of REF_FORMAT (+ ahead-behind). */
export function parseRefLine(line: string): { ref: string; sha: string; peeled: string; type: string; upstream: string; track: string; head: boolean; subject: string; date: string; author: string; created: string; peeledType: string; ab?: string } {
  const [ref = "", sha = "", peeled = "", type = "", upstream = "", track = "", head = "", subject = "", date = "", author = "", created = "", peeledType = "", ab] = line.split("\0");
  return { ref, sha, peeled, type, upstream, track, head: head === "*", subject, date, author, created, peeledType, ab };
}

// ── helpers ───────────────────────────────────────────────────────────────────────────────────────

const why = (e: unknown) => ((e as Error).message ?? String(e)).trim().split("\n").filter(Boolean).pop() ?? "git failed";
const folderOf = (path: string) => (existsSync(path) && statSync(path).isFile() ? join(path, "..") : path);
const ro = <T>(fn: () => Promise<T>) => readOnlyGit("the git log", fn);

/** A small LRU of promises: identical requests share one git process (A8), finished ones are kept. */
class Lru<V> {
  private map = new Map<string, V>();
  constructor(private max: number) {}
  get(k: string): V | undefined {
    const v = this.map.get(k);
    if (v !== undefined) {
      this.map.delete(k);
      this.map.set(k, v);
    }
    return v;
  }
  set(k: string, v: V) {
    this.map.delete(k);
    this.map.set(k, v);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value!);
  }
  delete(k: string) {
    this.map.delete(k);
  }
  clear() {
    this.map.clear();
  }
}
const pages = new Lru<Promise<GitLogPage>>(64);
const commits = new Lru<Promise<GitCommitDetails>>(200);
const fps = new Map<string, { at: number; fp: Promise<string> }>();
/** Tests: forget every cached answer. */
export function clearGitLogCache() {
  pages.clear();
  commits.clear();
  fps.clear();
}

/** The refs' state: sha-256 of every ref and HEAD (memoised per root for 1 s). */
export function fingerprint(root: string): Promise<string> {
  const hit = fps.get(root);
  if (hit && Date.now() - hit.at < 1000) return hit.fp;
  const fp = Promise.all([
    git(root, ["for-each-ref", "--format=%(objectname) %(refname)", "refs/heads", "refs/remotes", "refs/tags"]),
    git(root, ["rev-parse", "--verify", "--quiet", "HEAD"]).catch(() => ""),
    git(root, ["symbolic-ref", "-q", "HEAD"]).catch(() => ""),
  ]).then((parts) => createHash("sha256").update(parts.join("\0")).digest("hex").slice(0, 32));
  fps.set(root, { at: Date.now(), fp });
  fp.catch(() => fps.delete(root));
  return fp;
}

let aheadBehind: Promise<boolean> | undefined;
/** Whether this git has `%(ahead-behind:…)` (2.41+), probed once (tests set it: F6.8). */
function hasAheadBehind(root: string): Promise<boolean> {
  aheadBehind ??= git(root, ["--version"]).then(
    (v) => {
      const [major = 0, minor = 0] = (v.match(/(\d+)\.(\d+)/) ?? []).slice(1).map(Number);
      return major > 2 || (major === 2 && minor >= 41);
    },
    () => false,
  );
  return aheadBehind;
}
export const setAheadBehindSupport = (v: boolean | undefined) => void (aheadBehind = v === undefined ? undefined : Promise.resolve(v));

/** The branch a branch is measured against: the default branch, local when it exists, else `origin/<it>`. */
async function baseRef(root: string, defaultBranch: string | undefined): Promise<{ name: string; sha: string } | undefined> {
  if (!defaultBranch) return undefined;
  for (const [name, ref] of [
    [defaultBranch, `refs/heads/${defaultBranch}`],
    [`origin/${defaultBranch}`, `refs/remotes/origin/${defaultBranch}`],
  ] as const) {
    const sha = (await git(root, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]).catch(() => "")).trim();
    if (SHA.test(sha)) return { name, sha };
  }
  return undefined;
}

/** The repository of a project folder, found on disk (no process); with whether it has a commit. */
async function repoAt(path: string): Promise<{ root: string; dir: string } | undefined> {
  let dir: string;
  try {
    dir = realpathSync(folderOf(path));
  } catch {
    return undefined;
  }
  const root = repoRootOf(dir);
  return root ? { root, dir } : undefined;
}
const hasCommit = async (root: string) => SHA.test((await git(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).catch(() => "")).trim());
export const NO_COMMIT = "This repository has no commit yet";

// ── the reads ─────────────────────────────────────────────────────────────────────────────────────

/** GET /api/git/refs */
export async function gitRefs(path: string): Promise<GitRefs> {
  const empty = { local: [], remote: [], tags: [] };
  if (!gitPath()) return { repo: null, ...empty, error: GIT_MISSING };
  return ro(async () => {
    try {
      const info = await repoOf(folderOf(path));
      if (!info) return { repo: null, ...empty };
      const root = info.root;
      const status = await git(root, ["status", "--porcelain", "--untracked-files=no"]).catch(() => "");
      const repo = { ...info, dirty: status.trim().length > 0 };
      if (!(await hasCommit(root))) return { repo, ...empty, error: NO_COMMIT };
      const [base, ab, fp, me] = await Promise.all([baseRef(root, info.defaultBranch), hasAheadBehind(root), fingerprint(root), git(root, ["config", "--get", "user.name"]).then((s) => s.trim(), () => "")]);
      const fmt = (extra: string[] = []) => `--format=${[...REF_FORMAT, ...extra].join("%00")}`;
      const each = (ns: string, cap: number, sort: string, extra: string[] = []) => git(root, ["for-each-ref", `--count=${cap + 1}`, `--sort=${sort}`, fmt(extra), ns], undefined, 15_000).then((o) => o.split("\n").filter(Boolean).map(parseRefLine));
      const [heads, remotes, tagLines] = await Promise.all([
        each("refs/heads", REFS_CAP.local, "-committerdate", base && ab ? [`%(ahead-behind:${base.sha})`] : []),
        each("refs/remotes", REFS_CAP.remote, "-committerdate"),
        each("refs/tags", REFS_CAP.tags, "-creatordate"),
      ]);
      const branch = (l: ReturnType<typeof parseRefLine>, remote: boolean): GitRefBranch => {
        const name = l.ref.replace(remote ? /^refs\/remotes\// : /^refs\/heads\//, "");
        const t = parseTrack(l.track);
        const abm = l.ab ? /^(\d+) (\d+)$/.exec(l.ab) : null;
        return {
          name,
          ref: l.ref,
          sha: l.sha,
          remote,
          subject: l.subject,
          date: l.date,
          ...(l.author ? { author: l.author } : {}),
          ...(l.head ? { current: true } : {}),
          ...(l.upstream ? { upstream: l.upstream } : {}),
          ...t,
          ...(abm ? { base: { ahead: Number(abm[1]), behind: Number(abm[2]) } } : {}),
        };
      };
      const local = heads.slice(0, REFS_CAP.local).map((l) => branch(l, false));
      const remote = remotes.filter((l) => !l.ref.endsWith("/HEAD")).slice(0, REFS_CAP.remote).map((l) => branch(l, true));
      const tags: GitTag[] = tagLines
        .slice(0, REFS_CAP.tags)
        .filter((l) => l.type === "commit" || l.peeledType === "commit")
        .map((l) => ({ name: l.ref.slice("refs/tags/".length), sha: l.type === "tag" ? l.peeled : l.sha, annotated: l.type === "tag", ...(l.created ? { date: l.created } : {}), ...(l.subject ? { subject: l.subject } : {}) }));
      const truncated = { ...(heads.length > REFS_CAP.local ? { local: true as const } : {}), ...(remotes.length > REFS_CAP.remote ? { remote: true as const } : {}), ...(tagLines.length > REFS_CAP.tags ? { tags: true as const } : {}) };
      return {
        repo,
        head: { sha: info.head, ...(info.branch ? { branch: info.branch } : {}) },
        local,
        remote,
        tags,
        ...(Object.keys(truncated).length ? { truncated } : {}),
        ...(base ? { base: base.name } : {}),
        fingerprint: fp,
        ...(me ? { me } : {}),
      };
    } catch (e) {
      return { repo: null, ...empty, error: why(e) };
    }
  });
}

/** GET /api/git/log */
export async function gitLog(path: string, q: LogQuery): Promise<GitLogPage | { status: 400; error: string }> {
  const filtered = isFiltered(q);
  if (!gitPath()) return { commits: [], more: false, fingerprint: "", filtered, error: GIT_MISSING };
  const at = await repoAt(path);
  if (!at) return { repo: null, commits: [], more: false, fingerprint: "", filtered };
  const file = q.file !== undefined ? repoPath(at.dir, at.root, q.file) : undefined;
  if (q.file !== undefined && !file) return { status: 400, error: "Outside the repository" };
  // a folder has no --follow (git refuses it); a path gone from disk is taken for a file
  const follow = q.follow && !!file && file !== "." && !(existsSync(join(at.root, file)) && statSync(join(at.root, file)).isDirectory());
  return ro(async () => {
    try {
      if (!(await hasCommit(at.root))) return { commits: [], more: false, fingerprint: "", filtered, error: NO_COMMIT };
      const fp = await fingerprint(at.root);
      if (q.fp && q.skip > 0 && q.fp !== fp) return { commits: [], more: false, fingerprint: fp, filtered, stale: true };
      const key = [at.root, fp, JSON.stringify({ ...q, fp: undefined, file, follow })].join("\0");
      const hit = pages.get(key);
      if (hit) return await hit;
      const run = (async (): Promise<GitLogPage> => {
        // --follow switches to the old name only when it *shows* the rename commit: with --skip past
        // it, git keeps looking for the new name and finds nothing (code review B1). A followed file's
        // history is read from the top and sliced (it's small, and cached by fp).
        const skip = follow ? 0 : q.skip;
        const drop = follow ? q.skip : 0;
        const out = await git(at.root, logArgs({ ...q, follow }, file, { skip, max: drop + q.limit + 1 }), file ? { GIT_LITERAL_PATHSPECS: "1" } : undefined, logTimeout);
        const list = parseLog(out).slice(drop);
        const commits = list.slice(0, q.limit);
        if (follow && file && commits.length) {
          const names = parseFollowNames(await git(at.root, logArgs({ ...q, follow }, file, { skip, max: drop + q.limit, names: true }), { GIT_LITERAL_PATHSPECS: "1" }, logTimeout));
          for (const c of commits) {
            const name = names.get(c.sha);
            if (name && name !== file) c.path = toProject({ path: name, status: "modified", additions: 0, deletions: 0 } as FileChange, at.root, at.dir).path;
          }
        }
        return { commits, more: list.length > q.limit, fingerprint: fp, filtered };
      })();
      pages.set(key, run);
      run.catch(() => pages.delete(key));
      return await run;
    } catch (e) {
      const error = why(e);
      // a ref of the filter that's gone (deleted, pruned): named, so the client can drop it (code review B3)
      const gone = /bad revision '([^']+)'/.exec(error)?.[1];
      return { commits: [], more: false, fingerprint: "", filtered, error, ...(gone && q.refs.includes(gone) ? { code: "bad_ref" as const, ref: gone } : {}) };
    }
  });
}

/** Repo-relative paths → relative to the opened folder (`../…` and `outside` when not under it). */
function toProject(f: FileChange, root: string, dir: string): GitCommitFile {
  const sub = relative(root, dir).split(sep).join("/");
  const prefix = sub ? `${sub}/` : "";
  const rel = (p: string) => (p.startsWith(prefix) ? p.slice(prefix.length) : relative(dir, join(root, p)).split(sep).join("/"));
  const outside = !!prefix && !f.path.startsWith(prefix);
  return { path: rel(f.path), status: f.status, ...(f.from ? { from: rel(f.from) } : {}), additions: f.additions, deletions: f.deletions, ...(outside ? { outside: true as const } : {}) };
}

/** GET /api/git/commit (sha checked by the caller; `against` must be one of its parents, A7). */
export async function gitCommit(path: string, sha: string, against?: string): Promise<GitCommitDetails | { status: 400; error: string }> {
  if (!gitPath()) return { files: [], branches: [], error: GIT_MISSING };
  const at = await repoAt(path);
  if (!at) return { files: [], branches: [], error: "Not in a git repository" };
  const key = [at.root, sha, against ?? "", at.dir].join("\0");
  const hit = commits.get(key);
  if (hit) return hit;
  const read = ro(async (): Promise<GitCommitDetails | { status: 400; error: string }> => {
    const out = await git(at.root, ["log", "-1", ...LOG_PREFIX, "--no-follow", "-z", "--format=%H%x00%P%x00%an%x00%ae%x00%aI%x00%cn%x00%ce%x00%cI%x00%D%x00%s%x00%b", "--end-of-options", sha, "--"], undefined, 15_000);
    const [h = "", parents = "", author = "", email = "", authorDate = "", committer = "", committerEmail = "", commitDate = "", deco = "", subject = "", body = ""] = out.split("\0");
    if (h !== sha) return { files: [], branches: [], error: "Not a commit here" };
    const ps = parents ? parents.split(" ") : [];
    if (against && !ps.includes(against)) return { status: 400, error: appSent("against", "one of the commit's parents") };
    const parent = against ?? ps[0];
    const [changes, contains] = await Promise.all([
      parent
        ? changedFiles(at.root, parent, sha, { whitespace: true })
        : Promise.all([
            // diff-tree --root: `git show` follows the user's log.showRoot (code review N8)
            git(at.root, ["diff-tree", "--root", "--no-commit-id", "-r", "-z", "-M", "--name-status", "--end-of-options", sha, "--"]),
            git(at.root, ["diff-tree", "--root", "--no-commit-id", "-r", "-z", "-M", "--numstat", "--end-of-options", sha, "--"]),
          ]).then(([n, c]) => parseChanges(n.replace(/^\0+/, ""), c.replace(/^\0+/, ""))),
      git(at.root, ["for-each-ref", "--count=22", `--contains=${sha}`, "--format=%(refname)", "refs/heads", "refs/remotes"]),
    ]);
    const branches = contains
      .split("\n")
      .filter((r) => r && !r.endsWith("/HEAD"))
      .map((r) => r.replace(/^refs\/(heads|remotes)\//, ""));
    const refs = parseDecorations(deco);
    const files = changes.slice(0, FILES_MAX).map((f) => toProject(f, at.root, at.dir));
    return {
      commit: { sha, parents: ps, author, email, authorDate, commitDate, subject, body: body.replace(/\n+$/, ""), committer, committerEmail, ...(refs.length ? { refs } : {}) },
      ...(parent ? { against: parent } : {}),
      files,
      ...(changes.length > FILES_MAX ? { filesTruncated: changes.length } : {}),
      branches: branches.slice(0, 20),
      ...(branches.length > 20 ? { branchesMore: true } : {}),
    };
  }).catch((e) => ({ files: [], branches: [], error: why(e) }) as GitCommitDetails);
  commits.set(key, read as Promise<GitCommitDetails>);
  void read.then((r) => ("error" in r && r.error) || "status" in r ? commits.delete(key) : undefined);
  return read;
}

/** Commits by sha, described in one `git log --no-walk`. */
async function describe(root: string, shas: string[]): Promise<Map<string, GitCommit>> {
  if (!shas.length) return new Map();
  const out = await git(root, ["log", "--no-walk=unsorted", ...LOG_PREFIX, "--no-follow", "-z", FORMAT, "--end-of-options", ...shas, "--"], undefined, 15_000);
  return new Map(parseLog(out).map((c) => [c.sha, c]));
}

/** HEAD or a name, then `~N` / `^N` steps: a revision relative to it (code review N7). */
const REL_REV = /^(.+?)((?:~\d{0,6}|\^[0-9]?)+)$/;
/**
 * What a typed text could be: a sha (prefix) candidate, a name candidate, a relative revision
 * (HEAD, HEAD~2, main^), some of these or none (pure).
 */
export function resolveCandidates(raw: string): { sha?: string; name?: string; rev?: string } | { error: string } {
  const q = raw.trim();
  if (hasControlChar(raw)) return { error: "Invalid text" };
  if (!q || q.length > 250) return {};
  const m = REL_REV.exec(q);
  const rev = q === "HEAD" || (m && (m[1] === "HEAD" || isBranchName(m[1]!))) ? q : undefined;
  return { ...(/^[0-9a-fA-F]{4,64}$/.test(q) ? { sha: q.toLowerCase() } : {}), ...(isBranchName(q) && q !== "HEAD" ? { name: q } : {}), ...(rev ? { rev } : {}) };
}

/** GET /api/git/resolve: at most 4 git processes (A2). */
export async function gitResolve(path: string, raw: string): Promise<GitResolve | { status: 400; error: string }> {
  const c = resolveCandidates(raw);
  if ("error" in c) return { status: 400, error: c.error };
  if (!c.sha && !c.name && !c.rev) return { matches: [] };
  if (!gitPath()) return { matches: [], error: GIT_MISSING };
  const at = await repoAt(path);
  if (!at) return { matches: [], error: "Not in a git repository" };
  return ro(async () => {
    try {
      const found: { kind: GitResolve["matches"][number]["kind"]; name?: string; sha: string }[] = [];
      let ambiguous = false;
      await Promise.all([
        (async () => {
          if (!c.sha) return;
          // every object with the prefix, typed in one cat-file (A2c), commits kept; the cap is
          // applied to commits, not before typing them (blobs crowd a short prefix: code review N7)
          const objs = (await git(at.root, ["rev-parse", "--disambiguate=" + c.sha]).catch(() => "")).split("\n").filter((s) => SHA.test(s)).slice(0, 5000);
          if (!objs.length) return;
          const typed = await git(at.root, ["cat-file", "--batch-check=%(objectname) %(objecttype)"], undefined, 15_000, objs.join("\n") + "\n");
          const commitShas = typed
            .split("\n")
            .map((l) => l.split(" "))
            .filter(([s, t]) => t === "commit" && SHA.test(s ?? ""))
            .map(([s]) => s!);
          if (commitShas.length > 1) ambiguous = true;
          for (const s of commitShas.slice(0, 20)) found.push({ kind: "commit", sha: s });
        })(),
        (async () => {
          if (!c.rev) return;
          const sha = (await git(at.root, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${c.rev}^{commit}`]).catch(() => "")).trim();
          if (SHA.test(sha)) found.push({ kind: "commit", sha });
        })(),
        (async () => {
          if (!c.name) return;
          const out = await git(at.root, ["for-each-ref", "--format=%(refname)%00%(objectname)%00%(*objectname)%00%(objecttype)%00%(*objecttype)", `refs/heads/${c.name}`, `refs/remotes/${c.name}`, `refs/tags/${c.name}`]);
          for (const line of out.split("\n").filter(Boolean)) {
            const [ref = "", sha = "", peeled = "", type = "", peeledType = ""] = line.split("\0");
            // exact names only: for-each-ref's patterns match prefixes (A2a)
            const kind = ref === `refs/heads/${c.name}` ? "branch" : ref === `refs/remotes/${c.name}` ? "remote" : ref === `refs/tags/${c.name}` ? "tag" : undefined;
            if (!kind) continue;
            const target = type === "tag" ? (peeledType === "commit" ? peeled : "") : type === "commit" ? sha : "";
            if (target) found.push({ kind, name: c.name, sha: target });
          }
        })(),
      ]);
      const described = await describe(at.root, [...new Set(found.map((f) => f.sha))]);
      const matches = found.filter((f) => described.has(f.sha)).map((f) => ({ kind: f.kind, ...(f.name ? { name: f.name } : {}), commit: described.get(f.sha)! }));
      return { matches, ...(ambiguous || matches.length > 1 ? { ambiguous: true } : {}) };
    } catch (e) {
      return { matches: [], error: why(e) };
    }
  });
}

/** GET /api/git/locate: the index of `sha` in the log under the same query (A3: the page's builder). */
export async function gitLocate(path: string, sha: string, q: LogQuery): Promise<GitLocate | { status: 400; error: string }> {
  if (!gitPath()) return { index: -1, error: GIT_MISSING };
  const at = await repoAt(path);
  if (!at) return { index: -1, error: "Not in a git repository" };
  const file = q.file !== undefined ? repoPath(at.dir, at.root, q.file) : undefined;
  if (q.file !== undefined && !file) return { status: 400, error: "Outside the repository" };
  const follow = q.follow && !!file && !(existsSync(join(at.root, file)) && statSync(join(at.root, file)).isDirectory());
  return ro(async () => {
    try {
      const out = await git(at.root, logArgs({ ...q, follow }, file, { skip: 0, max: LOCATE_MAX, locate: true }), file ? { GIT_LITERAL_PATHSPECS: "1" } : undefined, logTimeout);
      const list = out.split("\n").filter(Boolean);
      const index = list.indexOf(sha);
      return index >= 0 ? { index } : { index: -1, ...(list.length >= LOCATE_MAX ? { beyond: true } : {}) };
    } catch (e) {
      return { index: -1, error: why(e) };
    }
  });
}

/**
 * GET /api/git/branch-flow (A20): `mergedBy` = the oldest first-parent commit of the base that has
 * the tip as an ancestor; `forkPoint` = merge-base(mergedBy^1, tip) when merged, else where the comparisons count from (`splitFrom`).
 * A tip that is itself on the base's first-parent line (fast-forwarded) is `inBase`, with neither.
 */
export async function gitBranchFlow(path: string, ref: string, base?: string): Promise<GitBranchFlow> {
  if (!gitPath()) return { error: GIT_MISSING };
  const at = await repoAt(path);
  if (!at) return { error: "Not in a git repository" };
  return ro(async () => {
    try {
      const rev = (r: string) => git(at.root, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${r}^{commit}`]).then((s) => s.trim(), () => "");
      let baseName = base?.replace(/^refs\/(heads|remotes|tags)\//, "");
      let baseSha = base ? await rev(base) : "";
      if (!base) {
        const info = await repoOf(at.dir);
        const b = await baseRef(at.root, info?.defaultBranch);
        baseName = b?.name;
        baseSha = b?.sha ?? "";
      }
      const tip = await rev(ref);
      if (!SHA.test(tip)) return { error: "Unknown ref" };
      if (!SHA.test(baseSha)) return { error: "No base branch" };
      if (tip === baseSha) return { base: baseName };
      const path1 = (await git(at.root, ["rev-list", "--ancestry-path", "--first-parent", `--max-count=${LOCATE_MAX}`, "--end-of-options", `${tip}..${baseSha}`, "--"]).catch(() => "")).split("\n").filter(Boolean);
      const merged = path1[path1.length - 1];
      let fork = "";
      if (merged) {
        const first = (await git(at.root, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${merged}^1`]).catch(() => "")).trim();
        // the tip already on the base's first-parent line (fast-forwarded): the walk ended at the
        // commit after it, which merged nothing (code review S2)
        if (first && (await git(at.root, ["merge-base", "--is-ancestor", tip, first]).then(() => true, () => false))) return { base: baseName, inBase: true };
        fork = first ? (await git(at.root, ["merge-base", first, tip]).catch(() => "")).trim() : "";
      } else fork = await splitFrom(at.root, baseName ?? "", baseSha, tip).catch(() => "");
      const d = await describe(at.root, [merged, fork].filter((s): s is string => !!s && SHA.test(s)));
      return { base: baseName, ...(fork && d.get(fork) ? { forkPoint: d.get(fork) } : {}), ...(merged && d.get(merged) ? { mergedBy: d.get(merged) } : {}) };
    } catch (e) {
      return { error: why(e) };
    }
  });
}

/**
 * GET /api/git/ancestor: whether `older` is an ancestor of `newer`, for a range the client's log
 * can't tell (a filtered log has gaps, impl review N5). Exit 1 means no; anything else is an error.
 */
export async function gitAncestor(path: string, older: string, newer: string): Promise<GitAncestor> {
  if (!gitPath()) return { error: GIT_MISSING };
  const at = await repoAt(path);
  if (!at) return { error: "Not in a git repository" };
  return ro(async () => {
    try {
      await git(at.root, ["merge-base", "--is-ancestor", older, newer]);
      return { ancestor: true };
    } catch (e) {
      const m = why(e);
      return m === "git merge-base failed" ? { ancestor: false } : { error: m };
    }
  });
}

/** At most this many commits of a sync are described (What changed); `more` says there were others. */
export const SYNC_MAX = 50;
/** Files listed per commit (all are counted). */
export const SYNC_FILES_MAX = 100;

/** The target a sync is measured against: `origin/<name>` first (a pull updates it), else the local branch. */
async function syncTarget(root: string, name: string): Promise<{ name: string; sha: string } | undefined> {
  for (const [label, ref] of [
    [`origin/${name}`, `refs/remotes/origin/${name}`],
    [name, `refs/heads/${name}`],
  ] as const) {
    const sha = (await git(root, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]).catch(() => "")).trim();
    if (SHA.test(sha)) return { name: label, sha };
  }
  return undefined;
}

/** `git log` records for the synced commits: fields NUL-separated, the body ends with NUL, numstat lines follow. */
export function parseSynced(out: string): GitSyncedCommit[] {
  const list: GitSyncedCommit[] = [];
  for (const rec of out.split("\x1e")) {
    if (!rec.trim()) continue;
    const parts = rec.split("\0");
    if (parts.length < 9) continue;
    const [sha = "", parents = "", author = "", email = "", authorDate = "", commitDate = "", subject = "", body = "", rest = ""] = parts;
    const files: GitSyncedCommit["files"] = [];
    let additions = 0;
    let deletions = 0;
    let fileCount = 0;
    for (const line of rest.split("\n")) {
      const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
      if (!m) continue;
      const a = m[1] === "-" ? 0 : Number(m[1]);
      const d = m[2] === "-" ? 0 : Number(m[2]);
      additions += a;
      deletions += d;
      fileCount++;
      if (files.length < SYNC_FILES_MAX) files.push({ path: m[3]!, additions: a, deletions: d });
    }
    list.push({ sha: sha.trim(), parents: parents.split(" ").filter(Boolean), author, email, authorDate, commitDate, subject, body: body.trim(), files, fileCount, additions, deletions });
  }
  return list;
}

/** What HEAD's reflog says of a commit made in this checkout: a commit, one picked, reverted or replayed, a merge's own. */
const MADE_HERE = /^(commit|cherry-pick|revert|am)\b|^(rebase|pull)\b.*\((pick|reword|edit|squash|fixup|continue)\)|: Merge made by\b/;

/** The commits made in this checkout since HEAD was at `from`, by its reflog (`%H NUL %gs`, newest first). Pure. */
export function madeHere(reflog: string, from: string): Set<string> {
  const own = new Set<string>();
  for (const line of reflog.split("\n")) {
    const [sha = "", what = ""] = line.split("\0");
    if (sha === from) break;
    if (MADE_HERE.test(what)) own.add(sha);
  }
  return own;
}

/**
 * GET /api/git/synced: what a sync brought in from the target branch (What changed): the commits
 * reachable from `to` (the new HEAD) and from the target, but not from `from` (the HEAD before).
 * A rebase works too: the rewritten commits of the branch itself are not on the target. Commits made
 * here since are left out: pushed from the target branch itself they are on it, yet no sync brought them. `target`:
 * a branch name, else the repository's default branch.
 */
export async function gitSynced(path: string, from: string, to: string, target?: string): Promise<GitSynced> {
  const none = (error: string): GitSynced => ({ commits: [], more: false, error });
  if (!gitPath()) return none(GIT_MISSING);
  const at = await repoAt(path);
  if (!at) return none("Not in a git repository");
  return ro(async () => {
    try {
      const name = target ?? (await repoOf(at.dir))?.defaultBranch;
      const t = name ? await syncTarget(at.root, name) : undefined;
      if (!t) return none(name ? `No branch ${name}` : "No target branch (origin's default branch is unknown)");
      const fromTarget = new Set((await git(at.root, ["rev-list", "--max-count=5000", "--end-of-options", t.sha, `^${from}`])).split("\n").map((x) => x.trim()).filter(Boolean));
      let brought = (await git(at.root, ["rev-list", "--max-count=1000", "--end-of-options", to, `^${from}`])).split("\n").map((x) => x.trim()).filter((x) => x && fromTarget.has(x));
      // (no reflog, e.g. turned off: nothing is known to be made here)
      const own = brought.length ? madeHere(await git(at.root, ["log", "--walk-reflogs", "--max-count=1000", "--format=%H%x00%gs", "--end-of-options", "HEAD"]).catch(() => ""), from) : new Set<string>();
      brought = brought.filter((x) => !own.has(x));
      const shown = brought.slice(0, SYNC_MAX);
      if (!shown.length) return { target: t.name, commits: [], more: false };
      const out = await git(at.root, ["log", ...LOG_PREFIX.slice(0, 5), "--no-walk=unsorted", "--numstat", "--format=%x1e%H%x00%P%x00%an%x00%ae%x00%aI%x00%cI%x00%s%x00%b%x00", "--end-of-options", ...shown], undefined, logTimeout);
      return { target: t.name, commits: parseSynced(out), more: brought.length > shown.length };
    } catch (e) {
      return none(why(e));
    }
  });
}

// ── the router both servers call ──────────────────────────────────────────────────────────────────

const bad = (error: string): Answer => ({ status: 400, body: { error } });
const answer = (r: unknown): Answer => (r && typeof r === "object" && "status" in r && (r as { status: number }).status === 400 ? bad((r as unknown as { error: string }).error) : { status: 200, body: r });

/** The read routes this module answers (paths under /api/git). */
export const GIT_LOG_ROUTES = new Set(["/refs", "/log", "/commit", "/resolve", "/locate", "/branch-flow", "/commit-requests", "/ancestor", "/synced", "/mrs", "/mr", "/branch-requests", "/moves", "/request-news", "/failed-logs", "/remote-main", "/blame", "/blame-origin"]);

/**
 * GET /api/git/<sub> of the Git panel, for both servers (one function: they can't drift). Null when
 * `sub` isn't one of these routes. Everything is checked before any process starts.
 */
export async function gitLogRequest(sub: string, method: string | undefined, sp: URLSearchParams): Promise<Answer | null> {
  if (!GIT_LOG_ROUTES.has(sub)) return null;
  if (method !== "GET" && method !== "HEAD" && method !== undefined) return { status: 405, body: { error: "GET only" } };
  const p = sp.get("path");
  if (!p) return bad("path is required");
  const path = resolve(p);
  if (sub === "/refs") return answer(await gitRefs(path));
  if (sub === "/commit") {
    const sha = sp.get("sha") ?? "";
    if (!SHA.test(sha)) return bad("Not a commit sha");
    const against = sp.get("against") || undefined;
    if (against !== undefined && !SHA.test(against)) return bad(appSent("against", "one of the commit's parents"));
    return answer(await gitCommit(path, sha, against));
  }
  if (sub === "/resolve") return answer(await gitResolve(path, sp.get("q") ?? ""));
  if (sub === "/commit-requests") {
    const sha = sp.get("sha") ?? "";
    if (!SHA.test(sha)) return bad("Not a commit sha");
    // gitApi imports this module (its re-export): loaded on use, no import cycle at start
    const { gitCommitRequests } = await import("./gitApi.ts");
    // under the read-only guard as every read route (spec F1, code review N2)
    return answer(await readOnlyGit("the commit's requests", () => gitCommitRequests(path, sha)));
  }
  // the Git workspace's Merge requests pane (GT3): through gh / glab, read only (loaded on use, as above)
  if (sub === "/mrs" || sub === "/mr") {
    const { gitHostRequests, gitHostRequest } = await import("./gitMrs.ts");
    if (sub === "/mrs") return answer(await gitHostRequests(path));
    const n = Number(sp.get("number"));
    if (!Number.isInteger(n) || n <= 0) return bad("Invalid request number");
    return answer(await gitHostRequest(path, n));
  }
  // the number beside a branch in the top bar and the Projects panel
  if (sub === "/branch-requests") {
    const { gitBranchRequests } = await import("./gitMrs.ts");
    return answer(await gitBranchRequests(path));
  }
  // what a flow's event steps watch
  if (sub === "/moves") {
    const { gitMoves } = await import("./gitMoves.ts");
    return answer(await gitMoves(path));
  }
  if (sub === "/request-news" || sub === "/failed-logs" || sub === "/remote-main") {
    const news = await import("./gitNews.ts");
    if (sub === "/request-news") return answer(await news.gitRequestNews(path));
    if (sub === "/failed-logs") {
      const n = Number(sp.get("number"));
      return Number.isInteger(n) && n > 0 ? answer(await news.gitFailedLogs(path, n)) : { status: 400, body: { error: "number is required" } };
    }
    const known = sp.get("known");
    return answer(await news.gitRemoteMain(path, known && /^[0-9a-f]{40,64}$/.test(known) ? known : undefined));
  }
  // Git blame in the Code view (GT2, gitBlame.ts)
  if (sub === "/blame") {
    const file = sp.get("file") ?? "";
    if (!file || file.length > 4096 || hasControlChar(file) || isAbsolute(file) || /^[A-Za-z]:[\\/]/.test(file)) return bad("Outside the repository");
    const { gitBlame } = await import("./gitBlame.ts");
    return answer(await gitBlame(path, file));
  }
  if (sub === "/blame-origin") {
    const sha = sp.get("sha") ?? "";
    if (!SHA.test(sha)) return bad("Not a commit sha");
    const { gitBlameOrigin } = await import("./gitBlame.ts");
    return answer(await gitBlameOrigin(path, sha));
  }
  if (sub === "/ancestor") {
    const older = sp.get("older") ?? "";
    const newer = sp.get("newer") ?? "";
    if (!SHA.test(older) || !SHA.test(newer)) return bad("Not a commit sha");
    return answer(await gitAncestor(path, older, newer));
  }
  if (sub === "/synced") {
    const from = sp.get("from") ?? "";
    const to = sp.get("to") ?? "";
    const target = sp.get("target") || undefined;
    if (!SHA.test(from) || !SHA.test(to)) return bad("Not a commit sha");
    if (target !== undefined && !isBranchName(target)) return bad("Invalid branch name");
    return answer(await gitSynced(path, from, to, target));
  }
  if (sub === "/branch-flow") {
    const ref = sp.get("ref") ?? "";
    const base = sp.get("base") || undefined;
    if (!isLogRef(ref) || (base !== undefined && !isLogRef(base))) return bad("Invalid ref");
    return answer(await gitBranchFlow(path, ref, base));
  }
  const q = parseLogQuery(sp);
  if ("error" in q) return bad(q.error);
  if (sub === "/locate") {
    const sha = sp.get("sha") ?? "";
    if (!SHA.test(sha)) return bad("Not a commit sha");
    return answer(await gitLocate(path, sha, q));
  }
  return answer(await gitLog(path, q));
}
