import { NOT_JSON, appSent } from "@pervidere/schema/say";
import { realpathSync } from "node:fs";
import { isAbsolute, posix, relative, sep } from "node:path";
import { cachedStatus, folderOf } from "./gitApi.ts";
import { repoOf } from "./git.ts";
import { type HostTool, remoteRepo, run } from "./hostCli.ts";

/*
 * Writing to a pull / merge request's review, through the host's CLI with its own login (gh for
 * GitHub, glab for GitLab), never a token of ours: a comment on a line, a reply in a thread, resolve /
 * unresolve, a general comment, and a review submitted at once (its comments, Comment / Approve /
 * Request changes). POST /api/git/review/<action> on both servers. Everything posts as the user, so
 * each call is one explicit click in the UI. Arguments go to the CLI as data (`api --input -`, `-f
 * key=value`): nothing the user typed becomes an option, a path or a shell word.
 */

export type ReviewAction = "comment" | "reply" | "resolve" | "general" | "submit";
export const REVIEW_ACTIONS: readonly ReviewAction[] = ["comment", "reply", "resolve", "general", "submit"];
export const REVIEW_BODY_MAX = 256 * 1024;
const TEXT_MAX = 64 * 1024;
const COMMENTS_MAX = 100;

/** A comment on lines of a file (relative to the opened folder, `../…` elsewhere in its repository): `side` new (the head) or old (the base). */
export interface LineComment {
  file: string;
  /** For a deleted or renamed file, its path in the base. */
  from?: string;
  line: number;
  /** A range's first line (the same side). */
  startLine?: number;
  side: "new" | "old";
  body: string;
}

export type ReviewEvent = "comment" | "approve" | "request_changes";

/** A checked request: the request and what to do. */
export type ReviewWrite =
  | { action: "comment"; comment: LineComment; commit: string }
  | { action: "reply"; thread: string; body: string }
  | { action: "resolve"; thread: string; resolved: boolean }
  | { action: "general"; body: string }
  | { action: "submit"; event: ReviewEvent; body: string; commit: string; comments: LineComment[] };

export interface ReviewTarget {
  /** The opened folder. */
  path: string;
  provider: "github" | "gitlab";
  number: number;
}

type Answer = { status: number; body: { ok?: true; error?: string; url?: string } };
const bad = (error: string): Answer => ({ status: 400, body: { error } });

const isText = (v: unknown, max = TEXT_MAX): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= max;
const isLine = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0 && v < 10_000_000;
const isSha = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{40,64}$/.test(v);
/** `../` only at the start (a file elsewhere in the repository; `inRepo` checks that it is in there). */
const isFile = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length < 4096 && !v.includes("\0") && !isAbsolute(v) && !v.replace(/^(\.\.\/)+(?=.)/, "").split(/[\\/]/).includes("..");
/** gh thread ids (`PRRT_kw…`) and GitLab discussion ids (hex). */
const isThreadId = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_=-]{1,200}$/.test(v);

function lineComment(v: unknown): LineComment | string {
  const c = v as Record<string, unknown> | undefined;
  if (!c || typeof c !== "object") return appSent("A comment", "an object");
  if (!isFile(c.file)) return "Invalid file";
  if (c.from !== undefined && !isFile(c.from)) return "Invalid from";
  if (!isLine(c.line)) return "Invalid line";
  if (c.startLine !== undefined && (!isLine(c.startLine) || c.startLine > c.line)) return "Invalid startLine";
  if (c.side !== "new" && c.side !== "old") return appSent("side", "new or old");
  if (!isText(c.body)) return "A comment needs text";
  return { file: c.file, ...(c.from ? { from: c.from as string } : {}), line: c.line, ...(c.startLine !== undefined && c.startLine !== c.line ? { startLine: c.startLine as number } : {}), side: c.side, body: c.body };
}

/** Checks a request body: what to write, and to which request. Pure. */
export function parseReviewWrite(action: string, b: Record<string, unknown>): { target: ReviewTarget; write: ReviewWrite } | string {
  if (!REVIEW_ACTIONS.includes(action as ReviewAction)) return "Unknown action";
  if (typeof b.path !== "string" || !b.path) return "path is required";
  if (b.provider !== "github" && b.provider !== "gitlab") return appSent("provider", "github or gitlab");
  if (!isLine(b.number)) return "Invalid request number";
  const target: ReviewTarget = { path: b.path, provider: b.provider, number: b.number };
  switch (action as ReviewAction) {
    case "comment": {
      const c = lineComment(b.comment);
      if (typeof c === "string") return c;
      if (!isSha(b.commit)) return appSent("commit", "the head's sha");
      return { target, write: { action: "comment", comment: c, commit: b.commit } };
    }
    case "reply":
      if (!isThreadId(b.thread)) return "Invalid thread";
      if (!isText(b.body)) return "A reply needs text";
      return { target, write: { action: "reply", thread: b.thread, body: b.body } };
    case "resolve":
      if (!isThreadId(b.thread)) return "Invalid thread";
      if (typeof b.resolved !== "boolean") return appSent("resolved", "true or false");
      return { target, write: { action: "resolve", thread: b.thread, resolved: b.resolved } };
    case "general":
      if (!isText(b.body)) return "A comment needs text";
      return { target, write: { action: "general", body: b.body } };
    case "submit": {
      if (b.event !== "comment" && b.event !== "approve" && b.event !== "request_changes") return appSent("event", "comment, approve or request_changes");
      if (!isSha(b.commit)) return appSent("commit", "the head's sha");
      const list = Array.isArray(b.comments) ? b.comments : [];
      if (list.length > COMMENTS_MAX) return `At most ${COMMENTS_MAX} comments in one review`;
      const comments: LineComment[] = [];
      for (const raw of list) {
        const c = lineComment(raw);
        if (typeof c === "string") return c;
        comments.push(c);
      }
      const body = typeof b.body === "string" ? b.body : "";
      if (body.length > TEXT_MAX) return "The review's text is too long";
      if (b.event !== "approve" && !body.trim() && !comments.length) return "A review needs text or comments";
      return { target, write: { action: "submit", event: b.event, body, commit: b.commit, comments } };
    }
  }
}

/** GitHub's review comment fields of a line comment (repo-relative path). */
export function ghComment(c: LineComment, prefix: string): Record<string, unknown> {
  const side = c.side === "new" ? "RIGHT" : "LEFT";
  return {
    // the file's path in the head (GitHub places both sides of a renamed file by it)
    path: repoPath(prefix, c.file),
    line: c.line,
    side,
    ...(c.startLine !== undefined ? { start_line: c.startLine, start_side: side } : {}),
    body: c.body,
  };
}

/** GitLab's discussion position of a line comment (a range is put on its last line). */
export function glPosition(c: LineComment, prefix: string, refs: { base_sha: string; start_sha: string; head_sha: string }): Record<string, unknown> {
  const newPath = repoPath(prefix, c.file);
  const oldPath = repoPath(prefix, c.from ?? c.file);
  return { position_type: "text", base_sha: refs.base_sha, start_sha: refs.start_sha, head_sha: refs.head_sha, new_path: newPath, old_path: oldPath, ...(c.side === "new" ? { new_line: c.line } : { old_line: c.line }) };
}

export const repoPath = (prefix: string, file: string) => posix.normalize((prefix ? `${prefix}/${file}` : file).split(sep).join("/"));

/** Whether a write's comments are all on files of the repository. */
export function inRepo(prefix: string, w: ReviewWrite): boolean {
  const comments = w.action === "comment" ? [w.comment] : w.action === "submit" ? w.comments : [];
  return comments.every((c) => [c.file, c.from ?? c.file].every((f) => !/^\.\.(\/|$)/.test(repoPath(prefix, f))));
}

const GH_REPLY = `mutation($id: ID!, $body: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $id, body: $body }) { comment { url } } }`;
const GH_RESOLVE = `mutation($id: ID!) { resolveReviewThread(input: { threadId: $id }) { thread { isResolved } } }`;
const GH_UNRESOLVE = `mutation($id: ID!) { unresolveReviewThread(input: { threadId: $id }) { thread { isResolved } } }`;
const GH_EVENT: Record<ReviewEvent, string> = { comment: "COMMENT", approve: "APPROVE", request_changes: "REQUEST_CHANGES" };

/** Does the write through the logged-in CLI. */
export async function writeReview(target: ReviewTarget, write: ReviewWrite): Promise<Answer> {
  const info = await repoOf(folderOf(target.path)).catch(() => undefined);
  if (!info) return bad("Not in a git repository");
  const remote = info.remote ? remoteRepo(info.remote.url) : undefined;
  if (!remote) return bad("No origin remote");
  // the provider set to None for this remote: nothing is asked of a host, so nothing is written to one either
  if (info.remote?.setting === "none") return bad("This remote's provider is set to None: comments aren't written");
  const tool: HostTool = target.provider === "github" ? "gh" : "glab";
  // always the remote's own host (`--hostname` + GH_HOST / GITLAB_HOST), never one from the request
  const status = await cachedStatus(tool, remote.host, info.root);
  if (!status.installed) return bad(`${tool} isn't installed: comments are written through it`);
  if (!status.authed) return bad(status.error ?? `${tool} isn't logged in`);
  const prefix = folderPrefix(info.root, target.path);
  if (!inRepo(prefix, write)) return bad("Invalid file");
  try {
    return { status: 200, body: { ok: true, ...(tool === "gh" ? await viaGh(info.root, remote, target.number, prefix, write) : await viaGlab(info.root, remote, target.number, prefix, write)) } };
  } catch (e) {
    return { status: 502, body: { error: `${tool}: ${(e as Error).message}` } };
  }
}

/** The opened folder inside the repo (`packages/app`), "" at its root. */
function folderPrefix(root: string, path: string): string {
  const folder = folderOf(path);
  let real = folder;
  try {
    real = realpathSync(folder);
  } catch {
    /* as given */
  }
  const rel = [relative(root, real), relative(root, folder)].find((r) => !r.startsWith("..") && !isAbsolute(r)) ?? "";
  return rel.split(sep).join("/");
}

/** `api … --input -` with a JSON body. */
const apiJson = (tool: HostTool, root: string, host: string, method: string, endpoint: string, body: unknown) => run(tool, ["api", "--hostname", host, "-X", method, endpoint, "--input", "-"], root, 30_000, JSON.stringify(body), host);

async function viaGh(root: string, remote: { host: string; path: string }, n: number, prefix: string, w: ReviewWrite): Promise<{ url?: string }> {
  const repo = `repos/${remote.path}`;
  switch (w.action) {
    case "comment": {
      const r = JSON.parse(await apiJson("gh", root, remote.host, "POST", `${repo}/pulls/${n}/comments`, { commit_id: w.commit, ...ghComment(w.comment, prefix) })) as { html_url?: string };
      return { url: r.html_url };
    }
    case "reply":
      await run("gh", ["api", "graphql", "--hostname", remote.host, "-f", `query=${GH_REPLY}`, "-f", `id=${w.thread}`, "-f", `body=${w.body}`], root, 30_000, undefined, remote.host);
      return {};
    case "resolve":
      await run("gh", ["api", "graphql", "--hostname", remote.host, "-f", `query=${w.resolved ? GH_RESOLVE : GH_UNRESOLVE}`, "-f", `id=${w.thread}`], root, 30_000, undefined, remote.host);
      return {};
    case "general": {
      const r = JSON.parse(await apiJson("gh", root, remote.host, "POST", `${repo}/issues/${n}/comments`, { body: w.body })) as { html_url?: string };
      return { url: r.html_url };
    }
    case "submit": {
      const r = JSON.parse(
        await apiJson("gh", root, remote.host, "POST", `${repo}/pulls/${n}/reviews`, { commit_id: w.commit, event: GH_EVENT[w.event], ...(w.body.trim() ? { body: w.body } : {}), comments: w.comments.map((c) => ghComment(c, prefix)) }),
      ) as { html_url?: string };
      return { url: r.html_url };
    }
  }
}

async function viaGlab(root: string, remote: { host: string; path: string }, iid: number, prefix: string, w: ReviewWrite): Promise<{ url?: string }> {
  const mr = `projects/${encodeURIComponent(remote.path)}/merge_requests/${iid}`;
  const refs = async () => {
    const r = JSON.parse(await run("glab", ["api", "--hostname", remote.host, mr], root, 30_000, undefined, remote.host)) as { diff_refs?: { base_sha: string; start_sha: string; head_sha: string } };
    if (!r.diff_refs) throw new Error("The merge request has no diff yet");
    return r.diff_refs;
  };
  const discuss = async (c: LineComment, d: { base_sha: string; start_sha: string; head_sha: string }) => apiJson("glab", root, remote.host, "POST", `${mr}/discussions`, { body: c.body, position: glPosition(c, prefix, d) });
  switch (w.action) {
    case "comment":
      await discuss(w.comment, await refs());
      return {};
    case "reply":
      await apiJson("glab", root, remote.host, "POST", `${mr}/discussions/${w.thread}/notes`, { body: w.body });
      return {};
    case "resolve":
      await apiJson("glab", root, remote.host, "PUT", `${mr}/discussions/${w.thread}`, { resolved: w.resolved });
      return {};
    case "general":
      await apiJson("glab", root, remote.host, "POST", `${mr}/notes`, { body: w.body });
      return {};
    case "submit": {
      if (w.event === "request_changes") throw new Error("GitLab has no Request changes: comment, or approve");
      const d = w.comments.length ? await refs() : undefined;
      for (const c of w.comments) await discuss(c, d!);
      if (w.body.trim()) await apiJson("glab", root, remote.host, "POST", `${mr}/notes`, { body: w.body });
      if (w.event === "approve") await apiJson("glab", root, remote.host, "POST", `${mr}/approve`, {});
      return {};
    }
  }
}

/** POST /api/git/review/<action> (both servers): checks the body, then writes. */
export async function gitReviewRequest(action: string, method: string | undefined, contentType: string, body: unknown): Promise<Answer> {
  if (method !== "POST") return { status: 405, body: { error: "POST only" } };
  if (!contentType.startsWith("application/json")) return { status: 415, body: { error: NOT_JSON } };
  const b = body as Record<string, unknown> | undefined;
  if (!b || typeof b !== "object" || Array.isArray(b)) return bad("Invalid JSON body");
  const parsed = parseReviewWrite(action, b);
  if (typeof parsed === "string") return bad(parsed);
  return writeReview(parsed.target, parsed.write);
}
