import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import type { GitBlame, GitBlameCommit, GitBlameOrigin, GitRequest } from "@pervidere/schema";
import { git, GIT_MISSING, gitPath, readOnlyGit, repoOf, repoRootOf } from "./git.ts";
import { remoteRepo } from "./hostCli.ts";
import { repoPath } from "./repoPath.ts";

/*
 * Git blame for the Code view (GT2): who last changed each line of a working-tree file
 * (`git blame --porcelain`, lines not committed yet under the all-zero sha), cached per file, HEAD and
 * the file's size and time; and "which pull / merge request brought this commit in": the host's CLI
 * when Auto picks it (gh / glab, through gitCommitRequests), else offline from the commit's own
 * subject (a squash's "… (#12)") or the mainline merge that brought it in ("Merge pull request #7",
 * "See merge request group/project!7"). Read only, under the read-only guard; arrays, no shell.
 */

export const ZERO_SHA = /^0+$/;
const SHA = /^[0-9a-f]{40,64}$/;

/** `git blame --porcelain`'s output → the commits it names (first seen first) and a commit index per final line. */
export function parseBlamePorcelain(out: string): { commits: GitBlameCommit[]; lines: number[] } {
  const commits: GitBlameCommit[] = [];
  const index = new Map<string, number>();
  const lines: number[] = [];
  const rows = out.split("\n");
  let cur: GitBlameCommit | undefined;
  let curLine = 0;
  let tz = "";
  let time = 0;
  for (const row of rows) {
    if (row.startsWith("\t")) {
      // the line's text: the header before it is done
      if (cur && curLine > 0) {
        if (time && !cur.date) cur.date = isoDate(time, tz);
        lines[curLine - 1] = index.get(cur.sha)!;
      }
      continue;
    }
    const head = /^([0-9a-f]{40,64}) (\d+) (\d+)(?: (\d+))?$/.exec(row);
    if (head) {
      const sha = head[1]!;
      curLine = Number(head[3]);
      let i = index.get(sha);
      if (i === undefined) {
        i = commits.length;
        index.set(sha, i);
        commits.push({ sha, author: "", email: "", date: "", summary: "", ...(ZERO_SHA.test(sha) ? { uncommitted: true as const } : {}) });
        time = 0;
        tz = "";
      }
      cur = commits[i];
      continue;
    }
    if (!cur) continue;
    const sp = row.indexOf(" ");
    const key = sp < 0 ? row : row.slice(0, sp);
    const val = sp < 0 ? "" : row.slice(sp + 1);
    if (key === "author") cur.author = val;
    else if (key === "author-mail") cur.email = val.replace(/^<|>$/g, "");
    else if (key === "author-time") time = Number(val);
    else if (key === "author-tz") tz = val;
    else if (key === "summary") cur.summary = val;
    else if (key === "previous") {
      const [p, ...path] = val.split(" ");
      if (p && SHA.test(p)) cur.previous = { sha: p, path: path.join(" ") };
    }
  }
  // a line git left out (never: every final line has a header) reads as not committed yet
  for (let i = 0; i < lines.length; i++) if (lines[i] === undefined) lines[i] = uncommittedIndex(commits, index);
  return { commits, lines };
}
function uncommittedIndex(commits: GitBlameCommit[], index: Map<string, number>): number {
  const zero = "0".repeat(40);
  let i = index.get(zero);
  if (i === undefined) {
    i = commits.length;
    index.set(zero, i);
    commits.push({ sha: zero, author: "Not Committed Yet", email: "", date: "", summary: "", uncommitted: true });
  }
  return i;
}
function isoDate(seconds: number, tz: string): string {
  const m = /^([+-])(\d{2})(\d{2})$/.exec(tz);
  const offset = m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
  const d = new Date((seconds + offset * 60) * 1000).toISOString().replace(/\.\d{3}Z$/, "");
  const sign = offset < 0 ? "-" : "+";
  const abs = Math.abs(offset);
  return `${d}${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

const blames = new Map<string, Promise<GitBlame>>();
const BLAME_KEPT = 40;
const origins = new Map<string, Promise<GitBlameOrigin>>();
const ORIGINS_KEPT = 500;
const keep = <V>(m: Map<string, V>, key: string, v: V, max: number) => {
  m.delete(key);
  m.set(key, v);
  if (m.size > max) m.delete(m.keys().next().value!);
};
/** Tests: forget what was read. */
export const clearBlameCache = () => (blames.clear(), origins.clear());

function repoAt(path: string): { root: string; dir: string } | undefined {
  let dir: string;
  try {
    dir = realpathSync(existsSync(path) && statSync(path).isFile() ? join(path, "..") : path);
  } catch {
    return undefined;
  }
  const root = repoRootOf(dir);
  return root ? { root, dir } : undefined;
}

/** GET /api/git/blame?path=<project>&file=<project-relative> */
export async function gitBlame(path: string, file: string): Promise<GitBlame | { status: 400; error: string }> {
  const empty = (error: string): GitBlame => ({ file, commits: [], lines: [], error });
  if (!gitPath()) return empty(GIT_MISSING);
  const at = repoAt(path);
  if (!at) return empty("Not in a git repository");
  const rel = repoPath(at.dir, at.root, file);
  if (!rel || rel === ".") return { status: 400, error: "Outside the repository" };
  let stamp: string;
  try {
    const st = statSync(join(at.root, rel));
    if (!st.isFile()) return empty("Not a file");
    stamp = `${st.size}:${st.mtimeMs}`;
  } catch {
    return empty("The file isn't on disk");
  }
  return readOnlyGit("the blame", async () => {
    const head = (await git(at.root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).catch(() => "")).trim();
    const key = [at.root, rel, head, stamp].join("\0");
    const hit = blames.get(key);
    if (hit) return hit;
    const read = (async (): Promise<GitBlame> => {
      // not tracked (a new file): every line is the working tree's own
      if (!head || !(await git(at.root, ["ls-files", "--error-unmatch", "--", rel], { GIT_LITERAL_PATHSPECS: "1" }).then(() => true, () => false))) {
        const text = readFileSync(join(at.root, rel), "utf8");
        const n = Math.max(1, text.endsWith("\n") ? text.split("\n").length - 1 : text.split("\n").length);
        return { file, ...(head ? { head } : {}), commits: [{ sha: "0".repeat(40), author: "Not Committed Yet", email: "", date: "", summary: "Not in git yet", uncommitted: true }], lines: Array<number>(n).fill(0) };
      }
      const out = await git(at.root, ["blame", "--porcelain", "--", rel], { GIT_LITERAL_PATHSPECS: "1" }, 30_000);
      const parsed = parseBlamePorcelain(out);
      return { file, head, ...parsed };
    })().catch((e: Error) => empty(e.message));
    keep(blames, key, read, BLAME_KEPT);
    void read.then((r) => r.error && blames.delete(key));
    return read;
  });
}

// ── which request brought a commit in ─────────────────────────────────────────────────────────────

export interface Mention {
  number: number;
  provider?: "github" | "gitlab";
}

/** A squash commit's subject: "Fix typo (#9)" → #9 (GitHub's squash and merge). */
export function subjectMention(subject: string): Mention | undefined {
  const m = /\(#(\d{1,7})\)\s*$/.exec(subject);
  return m ? { number: Number(m[1]) } : undefined;
}

/** A merge commit's message: GitHub's "Merge pull request #7 from …", GitLab's "See merge request group/project!7". */
export function mergeMention(subject: string, body: string): Mention | undefined {
  const gh = /^Merge pull request #(\d{1,7})\b/.exec(subject);
  if (gh) return { number: Number(gh[1]), provider: "github" };
  const gl = /(?:^|\n)See merge request [^\s!]*!(\d{1,7})\b/.exec(body) ?? /^Merge branch .* into .*!(\d{1,7})/.exec(subject);
  if (gl) return { number: Number(gl[1]), provider: "gitlab" };
  return undefined;
}

/** The request a number names, with its page on the project's remote when known. */
export function mentionRequest(m: Mention, remote: { url: string; provider?: "github" | "gitlab" } | undefined, title?: string): GitRequest | undefined {
  const provider = m.provider ?? remote?.provider;
  if (!provider) return undefined;
  const r = remote ? remoteRepo(remote.url) : undefined;
  const url = r ? (provider === "github" ? `https://${r.host}/${r.path}/pull/${m.number}` : `https://${r.host}/${r.path}/-/merge_requests/${m.number}`) : undefined;
  return {
    number: m.number,
    provider,
    ref: provider === "github" ? `refs/pull/${m.number}/head` : `refs/merge-requests/${m.number}/head`,
    sha: "",
    ...(title ? { title } : {}),
    ...(url ? { url } : {}),
    source: "git",
  };
}

/** `log -z` records of %H %P %s %b (NUL-separated, a record per commit ending in \x1e). */
function parseRecords(out: string): { sha: string; parents: string[]; subject: string; body: string }[] {
  return out
    .split("\x1e")
    .map((r) => r.replace(/^\n+/, ""))
    .filter((r) => r.trim())
    .map((r) => {
      const [sha = "", parents = "", subject = "", body = ""] = r.split("\0");
      return { sha, parents: parents ? parents.split(" ") : [], subject, body };
    });
}

/**
 * The mainline merge that brought `sha` into HEAD (offline): the oldest first-parent merge after it,
 * when `sha` isn't already in that merge's first parent (else it was committed on the mainline, or
 * fast-forwarded: no merge). Two git processes.
 */
export async function mergeOf(root: string, sha: string): Promise<{ sha: string; subject: string; body: string } | undefined> {
  const out = await git(root, ["log", "--no-color", "--no-show-signature", "--first-parent", "--ancestry-path", "--merges", "--reverse", "--format=%H%x00%P%x00%s%x00%b%x1e", "--end-of-options", `${sha}..HEAD`, "--"], undefined, 15_000);
  const first = parseRecords(out)[0];
  if (!first || !first.parents[0]) return undefined;
  const already = await git(root, ["merge-base", "--is-ancestor", sha, first.parents[0]]).then(() => true, () => false);
  return already ? undefined : first;
}

/** GET /api/git/blame-origin?path=&sha= */
export async function gitBlameOrigin(path: string, sha: string): Promise<GitBlameOrigin> {
  if (!gitPath()) return { requests: [], error: GIT_MISSING };
  const at = repoAt(path);
  if (!at) return { requests: [], error: "Not in a git repository" };
  const key = `${at.root}\0${sha}`;
  const hit = origins.get(key);
  if (hit) return hit;
  const read = readOnlyGit("the commit's request", async (): Promise<GitBlameOrigin> => {
    // the host first, when Auto picks gh / glab (installed and logged in)
    const { gitCommitRequests } = await import("./gitApi.ts");
    const hosted = await gitCommitRequests(path, sha).catch((e: Error) => ({ requests: [] as GitRequest[], error: e.message, fallback: undefined }));
    if (hosted.requests.length) {
      // merged ones first: that's how it came in
      const requests = [...hosted.requests].sort((a, b) => Number(b.state === "merged") - Number(a.state === "merged"));
      return { requests, via: "host" };
    }
    const note = hosted.error ?? hosted.fallback;
    const info = await repoOf(at.dir).catch(() => undefined);
    const remote = info?.remote && info.remote.setting !== "none" ? { url: info.remote.url, ...(info.remote.provider ? { provider: info.remote.provider } : {}) } : undefined;
    const [own = { subject: "", body: "" }] = parseRecords(await git(at.root, ["log", "-1", "--no-color", "--no-show-signature", "--format=%H%x00%P%x00%s%x00%b%x1e", "--end-of-options", sha, "--"]));
    const fromSubject = subjectMention(own.subject) ?? mergeMention(own.subject, own.body);
    if (fromSubject) {
      const r = mentionRequest(fromSubject.provider ? fromSubject : { ...fromSubject, provider: remote?.provider ?? "github" }, remote, own.subject.replace(/\s*\(#\d+\)\s*$/, ""));
      if (r) return { requests: [r], via: "subject", ...(note ? { note } : {}) };
    }
    const merge = await mergeOf(at.root, sha).catch(() => undefined);
    const m = merge && mergeMention(merge.subject, merge.body);
    if (merge && m) {
      // GitHub's merge body is the request's title
      const title = merge.body.split("\n")[0]?.trim();
      const r = mentionRequest(m, remote, title && !title.startsWith("See merge request") ? title : undefined);
      if (r) return { requests: [r], via: "merge", merge: merge.sha, ...(note ? { note } : {}) };
    }
    return { requests: [], ...(merge ? { merge: merge.sha } : {}), ...(note ? { note } : {}) };
  }).catch((e: Error) => ({ requests: [], error: e.message }));
  keep(origins, key, read, ORIGINS_KEPT);
  // an error or nothing found is asked again next time (a merge may come, the CLI may log in)
  void read.then((r) => (r.error || !r.requests.length) && origins.delete(key));
  return read;
}
