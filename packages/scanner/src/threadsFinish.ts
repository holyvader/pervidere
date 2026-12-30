import { NOT_JSON, appSent } from "@pervidere/schema/say";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { stopRunsIn } from "./branchRun.ts";
import { FORK_OPEN_TEXT, forksRequest, forkStarting, openForkOf } from "./forks.ts";
import { git } from "./git.ts";
import { withRepoLock } from "./repoLock.ts";
import { APPLY, applyConflicts, captureTree, createThread, finishing, HttpError, isThreadBranch, listedWorktrees, mainOf, MAX_THREADS, NOHOOKS, patchBetween, readMarker, readRecords, real, removeTree, resolveThread, THREAD_ID, type ThreadsCtx, updateTip, withRecords } from "./threads.ts";

/* How a thread ends (applied, kept or discarded), and /api/threads. Apart from threads.ts, which the parallel steps' copies (forks.ts) use. */

/** Puts a chat that works in the project's own folder away: no file, branch or folder is touched. */
export async function closeThread(ctx: ThreadsCtx, path: string, id: string): Promise<{ ok: true }> {
  const root = real(path);
  const k = `${root}\n${id}`;
  if (finishing.has(k)) throw new HttpError(409, "This thread is being finished already");
  if (ctx.running?.(root, id)) throw new HttpError(409, "An assistant is working in this thread: stop it first");
  if (openForkOf(ctx, root, id)) throw new HttpError(409, FORK_OPEN_TEXT);
  finishing.add(k);
  try {
    await withRecords(ctx, root, (l) => {
      const rec = l.find((t) => t.id === id);
      if (!rec) throw new HttpError(404, "No such thread in this project");
      if (rec.isolated) throw new HttpError(409, "This thread has its own copy of the project: apply, keep or discard it");
      rec.archived = "closed";
    });
    return { ok: true };
  } finally {
    finishing.delete(k);
  }
}

/** Apply (as uncommitted changes in the checkout), Keep as branch, or Discard (A13, A26). `tidy`: Discard, but only a copy nothing was changed in; else it stays (`kept`). */
export async function finishThread(ctx: ThreadsCtx, path: string, id: string, action: "apply" | "keep" | "discard" | "tidy"): Promise<{ ok: true; note?: string; kept?: true }> {
  const root = real(path);
  const k = `${root}\n${id}`;
  if (finishing.has(k)) throw new HttpError(409, "This thread is being finished already");
  // the check and the mark in one step (no await between): a turn's resolveTurn sees it from here on
  if (ctx.running?.(root, id)) throw new HttpError(409, "An assistant is working in this thread: stop it first");
  if (openForkOf(ctx, root, id)) throw new HttpError(409, FORK_OPEN_TEXT);
  finishing.add(k);
  try {
    // a flow's own commit step isn't a turn: what is committed in its copy is the run's
    if (readRecords(ctx, root).find((t) => t.id === id)?.flow) await updateTip(ctx, root, id);
    if (action === "tidy") {
      const rec = readRecords(ctx, root).find((t) => t.id === id);
      if (!rec?.tree || !rec.base || !existsSync(rec.tree)) return { ok: true, kept: true };
      const { head, result } = await captureTree(rec.tree, rec.title);
      if (head !== rec.base || result !== head) return { ok: true, kept: true };
      return await finishOnce(ctx, root, id, "discard");
    }
    return await finishOnce(ctx, root, id, action);
  } finally {
    finishing.delete(k);
  }
}

export async function finishOnce(ctx: ThreadsCtx, root: string, id: string, action: "apply" | "keep" | "discard"): Promise<{ ok: true; note?: string }> {
  const rec = readRecords(ctx, root).find((t) => t.id === id);
  if (!rec || !rec.isolated || !rec.tree || !rec.branch || !rec.dir) throw new HttpError(404, "No such isolated thread in this project");
  if (rec.archived && rec.archived !== "lost") throw new HttpError(409, "That thread is finished already");
  // before the first await: a fork of this thread's folder being made now has no record yet (code review S3)
  if (forkStarting(rec.dir)) throw new HttpError(409, "Parallel steps are starting in this thread: try again");
  if (ctx.running?.(root, id)) throw new HttpError(409, "An assistant is working in this thread: stop it first");
  if (action === "apply" && ctx.workingIn?.(root)) throw new HttpError(409, "An assistant is working in your project: wait for it before applying");
  const folder = dirname(rec.tree);
  const m = readMarker(folder);
  if (!m || m.id !== id) throw new HttpError(409, "The thread's folder isn't ours any more: nothing was touched");
  // the branch is the one the app made, as the marker beside the tree says, and always a pervidere/ one:
  // an altered record never gets another branch moved or deleted
  if (!isThreadBranch(m.branch) || m.branch !== rec.branch) throw new HttpError(409, "The thread's branch isn't one the app made: nothing was touched");
  const branch = m.branch;
  const lost = !existsSync(rec.tree);
  let note: string | undefined;
  if (!lost) await stopRunsIn(real(rec.tree));
  // capture: the tree as a commit (no ref moved, no hook), its parent the tree's HEAD (A26)
  let head = rec.tip ?? rec.base!;
  let result = head;
  // a discard only needs where the branch is: nothing of the tree is read, however much is in it
  if (!lost && action === "discard") head = (await git(rec.tree, ["rev-parse", "HEAD"])).trim();
  else if (!lost) ({ head, result } = await captureTree(rec.tree, rec.title));
  if (action === "apply") {
    if (lost) throw new HttpError(409, "The thread's folder is missing: nothing to apply");
    // one write at a time in the checkout: never in the middle of the Git panel's switch (code review S7)
    note = await withRepoLock(m.repo, () => applyPatch(ctx, m.repo, id, rec.base!, result));
  }
  // moved since the app last saw it (a commit made in the tree after a turn, an update-ref): left as it is
  if (action === "keep" && !lost && head !== (rec.tip ?? rec.base)) throw new HttpError(409, `${branch} moved: kept as it is`);
  if (action === "keep" && !lost && result !== head) {
    try {
      await git(m.repo, [...NOHOOKS, "update-ref", `refs/heads/${branch}`, result, head]);
    } catch {
      throw new HttpError(409, `${branch} moved: kept as it is`);
    }
  }
  // from here the action has taken effect: the thread is archived whatever the clean-up says (S2)
  const archive = () =>
    withRecords(ctx, root, (l) => {
      const r = l.find((t) => t.id === id);
      if (r) r.archived = action === "apply" ? "applied" : action === "keep" ? "kept" : "discarded";
    });
  const cleanUp = async () => {
    if (!lost) await removeTree(ctx, folder);
    else await removeTree(ctx, folder).catch(() => false);
    if (action === "keep") return;
    // the branch goes only if it is where the app left it and no other worktree has it (A13, A26)
    const tip = (await git(m.repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).catch(() => "")).trim();
    const elsewhere = (await listedWorktrees(m.repo))?.some((w) => w.branch === branch);
    if (tip && tip === rec.tip && (lost || tip === head) && !elsewhere) await git(m.repo, [...NOHOOKS, "update-ref", "-d", `refs/heads/${branch}`, tip]);
    else if (tip) note = `${branch} has commits the thread didn't make: kept as it is`;
  };
  if (action !== "discard") await archive();
  try {
    await cleanUp();
  } catch (e) {
    if (action === "discard") await archive();
    return { ok: true, note: `${note ? `${note}. ` : ""}Its folder couldn't be removed (${(e as Error).message.split("\n")[0]}): it goes at the next start` };
  }
  if (action === "discard") await archive();
  return { ok: true, ...(note ? { note } : {}) };
}

/** A thread's changes as uncommitted changes in the checkout (checked first, nothing half applied); a note when there's nothing. */
export async function applyPatch(ctx: ThreadsCtx, repo: string, id: string, base: string, result: string): Promise<string | undefined> {
  // by tree: a commit and its revert change nothing, and an empty patch never applies (code review S1)
  if ((await git(repo, ["rev-parse", `${result}^{tree}`])).trim() === (await git(repo, ["rev-parse", `${base}^{tree}`])).trim()) return "Nothing to apply: the thread changed nothing";
  const patch = join(ctx.dataDir, `thread-${id}-${randomUUID()}.patch`);
  mkdirSync(ctx.dataDir, { recursive: true });
  writeFileSync(patch, await patchBetween(repo, base, result));
  try {
    try {
      await git(repo, [...APPLY, "--check", patch]);
    } catch (e) {
      const msg = (e as Error).message;
      const conflicts = applyConflicts(msg);
      throw new HttpError(409, "These files didn't apply: keep the thread as a branch instead?", { conflicts });
    }
    await git(repo, [...APPLY, patch]);
  } finally {
    rmSync(patch, { force: true });
  }
  return undefined;
}

/** The most a request body to the threads routes may carry (a path, a title, an id: A23). */
export const THREADS_BODY_MAX = 64 * 1024;

/** `/api/threads` (GET ?path=, POST {path,title,isolated}) and `/finish`: status and body. */
export async function threadsRequest(subPath: string, method: string, query: URLSearchParams, contentType: string, body: unknown, ctx: ThreadsCtx): Promise<{ status: number; body: unknown }> {
  // `/api/threads/` is `/api/threads` in both servers (N2)
  const sub = subPath.replace(/\/+$/, "");
  try {
    if (sub === "" && method === "GET") {
      const path = query.get("path");
      if (!path) return { status: 400, body: { error: "path is required" } };
      const self = resolveThread(ctx, path);
      const root = self?.rootDir ?? real(path);
      const list = readRecords(ctx, root).map((t) => (t.isolated && !t.archived && t.tree && !existsSync(t.tree) ? { ...t, archived: "lost" as const } : t));
      return { status: 200, body: { threads: [mainOf(root), ...list], limit: MAX_THREADS, ...(self ? { self } : {}) } };
    }
    if (sub === "/fork" || sub === "/fork/finish" || sub === "/forks") return await forksRequest(sub, method, query, contentType, body, ctx);
    if (method !== "POST") return { status: 405, body: { error: "GET or POST only" } };
    if (!contentType.startsWith("application/json")) return { status: 415, body: { error: NOT_JSON } };
    const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
    if (typeof b.path !== "string" || !b.path) return { status: 400, body: { error: "path is required" } };
    if (sub === "") return { status: 200, body: await createThread(ctx, b.path, b.title as string, b.isolated === true, b.flow === true, b.uncommitted === true) };
    if (typeof b.id !== "string" || !THREAD_ID.test(b.id)) return { status: 400, body: { error: appSent("id", "a thread id") } };
    if (sub === "/finish") {
      if (b.action === "close") return { status: 200, body: await closeThread(ctx, b.path, b.id) };
      if (b.action !== "apply" && b.action !== "keep" && b.action !== "discard" && b.action !== "tidy") return { status: 400, body: { error: appSent("action", "apply, keep, discard, close or tidy") } };
      return { status: 200, body: await finishThread(ctx, b.path, b.id, b.action) };
    }
    return { status: 404, body: { error: "not found" } };
  } catch (e) {
    if (e instanceof HttpError) return { status: e.status, body: { error: e.message, ...e.extra } };
    return { status: 400, body: { error: (e as Error).message } };
  }
}
