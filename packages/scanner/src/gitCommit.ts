import { readFileSync, statSync } from "node:fs";
import { isAbsolute, join, normalize } from "node:path";
import { git, readOnlyGit } from "./git.ts";
import { AGENT_ENGINES, type AgentEngine, ENGINE_NAME } from "@pervidere/schema";
import { type Answer, err, isAnswer } from "./gitBranch.ts";
import { type GitWriteCtx, writable } from "./gitWrite.ts";
import { withRepoLock } from "./repoLock.ts";
import { NOHOOKS } from "./threads.ts";

/*
 * The Changes panel's Commit dialog (Bart 2026-12-18): commit the files ticked there, optionally push,
 * and a commit message written by Claude on request. Three routes both servers answer:
 *   POST /api/git/commit-files    {path, files: [{file, from?}], message, hooks?}  → {sha, branch, files}
 *   POST /api/git/push            {path, hooks?}                                 → {branch, remote, upstream, created}
 *   POST /api/git/commit-message  {path, files: [{file, from?}], model?, engine?} → {message}
 * Paths are relative to the project folder (as the Changes view lists them). A commit takes only the
 * listed paths (`git add -A` of those, then `git commit --only` of those), so whatever else was staged
 * before stays staged and out of the commit. Hooks run unless `hooks: false` (an IDE's "Run Git
 * hooks"). The same guards as the Git panel's writes: a project the app has read, not a thread's copy,
 * not while Claude works there, a scan runs or a merge / rebase is in progress; one write at a time.
 * A push never forces: a branch without an upstream is pushed to its remote (origin, or the only one)
 * with `-u`; a rejection says to pull first.
 */

export const GIT_COMMIT_ROUTES = new Set(["/commit-files", "/push", "/commit-message", "/open-request"]);
/** A thousand paths and a long message fit. */
export const GIT_COMMIT_BODY_MAX = 512 * 1024;
export const COMMIT_FILES_MAX = 5000;
export const MESSAGE_MAX = 64 * 1024;
/** Hooks (lint-staged, tests) can take a while. */
const HOOK_TIMEOUT = 600_000;
const PUSH_TIMEOUT = 300_000;

export interface CommitFile {
  file: string;
  from?: string;
}

const short = (e: unknown) => String((e as Error)?.message ?? e).trim();
/** git's own words, its "hint:" lines dropped, up to 600 characters. */
const gitWords = (m: string) =>
  m
    .split("\n")
    .filter((l) => !/^hint:/.test(l))
    .join("\n")
    .trim()
    .slice(0, 600);

/** A project-relative path the commit may name: no absolute path, no `..`, never inside .git. */
export function pathProblem(p: unknown): string | undefined {
  if (typeof p !== "string" || !p || p.length > 4096) return "a file path is required";
  if (p.includes("\0")) return "file paths can't hold a NUL";
  if (isAbsolute(p) || /^[a-zA-Z]:[\\/]/.test(p)) return `${p}: paths are relative to the project`;
  const n = normalize(p).split("\\").join("/");
  if (n === ".." || n.startsWith("../") || n.split("/").includes("..")) return `${p}: outside the project`;
  if (n === ".git" || n.startsWith(".git/") || n.includes("/.git/")) return `${p}: inside .git`;
  return undefined;
}

/** The request's `files`, checked; or the problem. */
export function commitFilesOf(v: unknown): CommitFile[] | string {
  if (!Array.isArray(v) || !v.length) return "Pick at least one file to commit";
  if (v.length > COMMIT_FILES_MAX) return `At most ${COMMIT_FILES_MAX} files at once`;
  const out: CommitFile[] = [];
  for (const x of v) {
    const o = x as Record<string, unknown> | null;
    if (!o || typeof o !== "object") return "files must be [{file, from?}]";
    const bad = pathProblem(o.file) ?? (o.from !== undefined ? pathProblem(o.from) : undefined);
    if (bad) return bad;
    out.push({ file: o.file as string, ...(typeof o.from === "string" ? { from: o.from } : {}) });
  }
  return out;
}

/** A commit message as git will keep it: comment lines are left alone (`--cleanup=strip` would drop "#123"). */
export function messageProblem(m: unknown): string | undefined {
  if (typeof m !== "string" || !m.trim()) return "Write a commit message";
  if (m.length > MESSAGE_MAX) return "The commit message is too long";
  if (m.includes("\0")) return "The commit message can't hold a NUL";
  return undefined;
}

/** Literal pathspecs (no globs, no magic) for every path, renames' old paths too. */
export const pathspecs = (files: CommitFile[]) => [...new Set(files.flatMap((f) => (f.from ? [f.file, f.from] : [f.file])))].map((p) => `:(literal)${p}`);

/** What a failed commit says, in words for the dialog. */
export function commitFailure(m: string): string {
  if (/Please tell me who you are|empty ident|unable to auto-detect email/i.test(m)) return "Git doesn't know who you are yet. Set user.name and user.email (git config --global user.name \"…\"), then commit again.";
  if (/nothing (added )?to commit|no changes added to commit/i.test(m)) return "Nothing to commit: those files have no changes any more.";
  if (/pathspec .* did not match/i.test(m)) return "Some of those files are gone or have no changes any more. Refresh the list and try again.";
  if (/index\.lock/i.test(m)) return "Another git command is running in this repository (index.lock). Try again in a moment.";
  if (/hook/i.test(m) || /pre-commit|commit-msg/i.test(m)) return `A git hook stopped the commit:\n${gitWords(m)}`;
  return `Couldn't commit: ${gitWords(m)}`;
}

/** What a failed push says, in words for the dialog. */
export function pushFailure(m: string, remote: string): string {
  if (/\[rejected\]|non-fast-forward|fetch first|Updates were rejected/i.test(m)) return `${remote} has commits you don't have yet. Pull first, then push again.`;
  if (/Authentication failed|could not read Username|Permission denied|terminal prompts disabled|403|401/i.test(m)) return `Git couldn't sign in to ${remote}. Push once from a terminal (or log in with gh / glab) so your credentials are saved, then try again.`;
  if (/Could not resolve host|unable to access|Connection (timed out|refused)|Network is unreachable/i.test(m)) return `Couldn't reach ${remote}: ${gitWords(m)}`;
  if (/pre-push|hook/i.test(m)) return `A git hook stopped the push:\n${gitWords(m)}`;
  return `Couldn't push: ${gitWords(m)}`;
}

const currentBranch = async (repo: string) => (await git(repo, ["symbolic-ref", "--short", "-q", "HEAD"]).catch(() => "")).trim() || null;

/** POST /api/git/commit-files: the listed files (and only those) as one commit on the current branch. */
export async function gitCommit(ctx: GitWriteCtx, path: unknown, files: unknown, message: unknown, hooks: unknown): Promise<Answer> {
  const list = commitFilesOf(files);
  if (typeof list === "string") return err(400, "invalid", list);
  const bad = messageProblem(message);
  if (bad) return err(400, "invalid", bad);
  if (hooks !== undefined && typeof hooks !== "boolean") return err(400, "invalid", "hooks must be true or false");
  const w = await writable(ctx, path, true);
  if (isAnswer(w)) return w;
  return withRepoLock(w.repo, async () => {
    // the guards again inside the lock: a write that waited may find Claude or a merge there now
    const r = await writable(ctx, path, true);
    if (isAnswer(r)) return r;
    const specs = pathspecs(list);
    const noHooks = hooks === false ? NOHOOKS : [];
    try {
      // new, changed and deleted files of the list into the index (only these paths)
      await git(r.root, [...NOHOOKS, "add", "-A", "--", ...specs]);
    } catch (e) {
      return err(400, "invalid", commitFailure(short(e)));
    }
    try {
      await git(r.root, [...noHooks, "commit", "--quiet", "--cleanup=whitespace", "-F", "-", "--only", "--", ...specs], undefined, HOOK_TIMEOUT, String(message));
    } catch (e) {
      return err(400, "commit_failed", commitFailure(short(e)));
    }
    const sha = (await git(r.repo, ["rev-parse", "HEAD"])).trim();
    return { status: 200, body: { sha, branch: await currentBranch(r.repo), files: list.length } };
  });
}

/** The remote a branch pushes to: its configured one, the repository's push default, origin, or the only remote. */
async function pushRemote(repo: string, branch: string): Promise<string | undefined> {
  const cfg = async (k: string) => (await git(repo, ["config", "--get", k]).catch(() => "")).trim();
  const named = (await cfg(`branch.${branch}.pushRemote`)) || (await cfg("remote.pushDefault")) || (await cfg(`branch.${branch}.remote`));
  if (named && named !== ".") return named;
  const remotes = (await git(repo, ["remote"]).catch(() => "")).split("\n").map((s) => s.trim()).filter(Boolean);
  if (remotes.includes("origin")) return "origin";
  return remotes.length === 1 ? remotes[0] : undefined;
}

/** POST /api/git/push: the current branch to its upstream; one without an upstream is published with `-u`. Never forced. */
export async function gitPush(ctx: GitWriteCtx, path: unknown, hooks: unknown): Promise<Answer> {
  if (hooks !== undefined && typeof hooks !== "boolean") return err(400, "invalid", "hooks must be true or false");
  const w = await writable(ctx, path, true);
  if (isAnswer(w)) return w;
  return withRepoLock(w.repo, async () => {
    const branch = await currentBranch(w.repo);
    if (!branch) return err(400, "detached", "Not on a branch (detached HEAD): there's nothing to push to.");
    const upstream = (await git(w.repo, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).catch(() => "")).trim();
    const remote = upstream ? upstream.slice(0, upstream.indexOf("/")) : await pushRemote(w.repo, branch);
    if (!remote) return err(400, "no_remote", "This repository has no remote to push to.");
    const noHooks = hooks === false ? NOHOOKS : [];
    // an upstream: a plain push (push.default decides, as in a terminal); none: publish the branch under its name
    const args = upstream ? [...noHooks, "push", "--porcelain"] : [...noHooks, "push", "--porcelain", "-u", "--", remote, `refs/heads/${branch}:refs/heads/${branch}`];
    try {
      await git(w.repo, args, undefined, PUSH_TIMEOUT);
    } catch (e) {
      return err(400, "push_failed", pushFailure(short(e), remote));
    }
    const now = (await git(w.repo, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).catch(() => "")).trim();
    return { status: 200, body: { branch, remote, upstream: now || `${remote}/${branch}`, created: !upstream } };
  });
}

/** How much of the diff Claude reads (the rest is named, not shown). */
const DIFF_MAX = 60_000;
const NEW_FILE_MAX = 4_000;

/** The listed files' changes against HEAD as text for Claude: a stat, the diff (cut), new files' first lines. */
export async function changesText(root: string, files: CommitFile[]): Promise<string> {
  return readOnlyGit("the commit message", async () => {
    const specs = pathspecs(files);
    const hasHead = await git(root, ["rev-parse", "--verify", "--quiet", "HEAD"]).then(() => true, () => false);
    const tracked = new Set((await git(root, ["ls-files", "-z", "--", ...specs]).catch(() => "")).split("\0").filter(Boolean));
    const fresh = files.filter((f) => !tracked.has(f.file) && !f.from);
    const known = files.filter((f) => !fresh.includes(f));
    let diff = "";
    if (hasHead && known.length) {
      const ks = pathspecs(known);
      const stat = await git(root, ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--stat=120", "HEAD", "--", ...ks]).catch(() => "");
      const patch = await git(root, ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--find-renames", "HEAD", "--", ...ks]).catch(() => "");
      diff = `${stat}\n${patch.length > DIFF_MAX ? `${patch.slice(0, DIFF_MAX)}\n… (the rest of the diff is cut)` : patch}`;
    }
    let budget = DIFF_MAX;
    const news = fresh.map((f) => {
      let text = "";
      try {
        const abs = join(root, f.file);
        if (statSync(abs).size < 512 * 1024) {
          const t = readFileSync(abs, "utf8");
          text = t.includes("\0") ? "(binary)" : t.slice(0, Math.min(NEW_FILE_MAX, Math.max(0, budget)));
          budget -= text.length;
        } else text = "(large file)";
      } catch {
        text = "(unreadable)";
      }
      return `--- new file ${f.file}\n${text}`;
    });
    return [diff.trim(), ...news].filter(Boolean).join("\n\n");
  });
}

/** The repository's recent subjects: Claude writes in the same style (Conventional Commits, ticket keys…). */
const recentSubjects = (root: string) => readOnlyGit("the commit message", () => git(root, ["log", "-12", "--no-merges", "--format=%s"]).catch(() => ""));

export const COMMIT_PROMPT = (subjects: string, changes: string) =>
  [
    "Write a git commit message for the changes below.",
    "Answer with the message only: no preamble, no code fences, no quotes.",
    "First line: an imperative summary of at most 72 characters. Then, if it helps, a blank line and a short body (wrapped at 72) saying what changed and why.",
    subjects.trim() ? `Match the style of this repository's recent subjects:\n${subjects.trim()}` : "",
    `The changes:\n${changes}`,
  ]
    .filter(Boolean)
    .join("\n\n");

/** Claude's answer as a commit message: fences, quotes and a "Commit message:" lead dropped. */
export function cleanMessage(text: string): string {
  let t = text.trim();
  const fence = /^```[\w-]*\n([\s\S]*?)\n```$/.exec(t);
  if (fence) t = fence[1]!.trim();
  t = t.replace(/^(commit message|message)\s*:\s*\n?/i, "").trim();
  if (/^".*"$/s.test(t) && !t.slice(1, -1).includes('"')) t = t.slice(1, -1).trim();
  return t;
}

/** The fake agent's message (PERVIDERE_FAKE_AGENT=1): what a test can predict. */
export const fakeMessage = (files: CommitFile[]) => {
  const names = files.map((f) => f.file.slice(f.file.lastIndexOf("/") + 1));
  return `Update ${names.slice(0, 3).join(", ")}${names.length > 3 ? ` and ${names.length - 3} more` : ""}\n\n${files.map((f) => `- ${f.file}`).join("\n")}`;
};

/** POST /api/git/commit-message: Claude reads the listed files' changes and writes a message. Nothing in the repository changes. */
export async function gitCommitMessage(ctx: GitWriteCtx, path: unknown, files: unknown, model: unknown, engine: unknown = "claude"): Promise<Answer> {
  const list = commitFilesOf(files);
  if (typeof list === "string") return err(400, "invalid", list);
  if (!AGENT_ENGINES.includes(engine as AgentEngine)) return err(400, "invalid", "engine must be claude, codex or gemini");
  if (model !== undefined && (typeof model !== "string" || !/^\w[\w.[\]-]{0,99}$/.test(model))) return err(400, "invalid", "model must be a model name");
  const { repoFor } = await import("./gitBranch.ts");
  const r = await repoFor(ctx, path, true);
  if (isAnswer(r)) return r;
  const { fakeAgentOn } = await import("./fakeAgent.ts");
  if (fakeAgentOn()) return { status: 200, body: { message: fakeMessage(list) } };
  const changes = await changesText(r.root, list);
  if (!changes.trim()) return err(400, "invalid", "Those files have no changes to describe.");
  const other = engine === "codex" || engine === "gemini" ? engine : undefined;
  const name = ENGINE_NAME[other ?? "claude"];
  const { engineQuery, findClaude } = await import("./agent.ts");
  const { claudeEnv, findEngine } = await import("./engines.ts");
  const { claude, error } = other ? await findEngine(other).then((s) => ({ claude: s.path, error: s.error })) : findClaude();
  if (!claude) return err(503, "no_claude", error ?? "Claude Code not found");
  // another assistant answers in its read-only mode (it has no way to go without tools)
  const query = other ? engineQuery(other, { path: claude, mode: "ask", log: () => {} }) : (await import("@anthropic-ai/claude-agent-sdk")).query;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 120_000);
  let text = "";
  let failed: string | undefined;
  try {
    const prompt = COMMIT_PROMPT(await recentSubjects(r.repo), changes);
    for await (const m of query({
      prompt,
      options: {
        cwd: r.root,
        pathToClaudeCodeExecutable: claude,
        ...(other ? {} : { env: await claudeEnv(claude) }),
        abortController: abort,
        // a plain answer: no tools, one turn, nothing kept as a session
        tools: [],
        maxTurns: 1,
        persistSession: false,
        systemPrompt: "You write concise, accurate git commit messages from diffs. You answer with the commit message only.",
        ...(typeof model === "string" ? { model } : {}),
      },
    })) {
      if (m.type === "result") {
        if (m.subtype === "success") text = m.result;
        else failed = `${name} couldn't write a message this time.`;
      }
    }
  } catch (e) {
    failed = abort.signal.aborted ? `${name} took too long to answer.` : `${name} couldn't write a message: ${short(e).slice(0, 200)}`;
  } finally {
    clearTimeout(timer);
  }
  if (failed && !text) return err(502, "claude_failed", failed);
  const message = cleanMessage(text);
  if (!message) return err(502, "claude_failed", `${name} answered with an empty message.`);
  return { status: 200, body: { message } };
}

/** The four routes (POST JSON; the server caps the body at GIT_COMMIT_BODY_MAX); null for another route. */
export async function gitCommitRequest(sub: string, method: string | undefined, contentType: string, body: unknown, ctx: GitWriteCtx): Promise<Answer | null> {
  if (!GIT_COMMIT_ROUTES.has(sub)) return null;
  if (method !== "POST") return err(405, "invalid", "POST only");
  if (!contentType.startsWith("application/json")) return err(415, "invalid", "Content-Type must be application/json");
  const b = body as Record<string, unknown> | undefined;
  if (!b || typeof b !== "object" || Array.isArray(b)) return err(400, "invalid", "Invalid JSON body");
  if (sub === "/commit-files") return gitCommit(ctx, b.path, b.files, b.message, b.hooks);
  if (sub === "/push") return gitPush(ctx, b.path, b.hooks);
  if (sub === "/open-request") {
    const { gitOpenRequest } = await import("./gitRequestOpen.ts");
    return gitOpenRequest(ctx, b);
  }
  return gitCommitMessage(ctx, b.path, b.files, b.model, b.engine);
}
