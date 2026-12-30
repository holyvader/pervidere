import { appSent } from "@pervidere/schema/say";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { agentRunning, agentStatus, parseAgentRequest, resolveTurn, runAgent, stopAgent, threadRunning, type AgentEvent } from "../src/agent.ts";
import { historyFile } from "../src/agentHistory.ts";
import { createThread, historyTarget, isIndexedRoot, isProjectOrThread, isThreadBranch, readRecords, resolveThread, sweepThreads, type ThreadsCtx, threadsRootFor, updateTip, withRecords } from "../src/threads.ts";
import { finishThread, threadsRequest } from "../src/threadsFinish.ts";

const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env }).trim();

let tmp: string;
let ctx: ThreadsCtx;
/** A fresh repo with one commit (src/a.txt). */
function repo(name: string): string {
  const r = join(tmp, name);
  mkdirSync(join(r, "src"), { recursive: true });
  git(r, "init", "-q", "-b", "main");
  writeFileSync(join(r, "src/a.txt"), "a\n");
  git(r, "add", "-A");
  git(r, "commit", "-qm", "init");
  return r;
}
const events = async (req: Parameters<typeof runAgent>[0]) => {
  const out: AgentEvent[] = [];
  await runAgent(req, (e) => out.push(e), { watch: false, threads: ctx });
  return out;
};
const texts = (ev: AgentEvent[]) => ev.flatMap((e) => (e.type === "text" ? [e.text] : e.type === "error" ? [`error: ${e.message}`] : []));

beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-threads-")));
  ctx = { threadsRoot: join(tmp, "threads"), dataDir: join(tmp, "data"), running: threadRunning, workingIn: (d) => !!agentRunning(d) };
  process.env.PERVIDERE_FAKE_AGENT = "1";
});
afterAll(() => {
  delete process.env.PERVIDERE_FAKE_AGENT;
  rmSync(tmp, { recursive: true, force: true });
});

describe("threads: worktrees (F2.1)", () => {
  test("F2.1.a an isolated thread: a linked, locked worktree on pervidere/<slug>-<id6> at HEAD, the marker beside it; the checkout untouched", async () => {
    const r = repo("a");
    writeFileSync(join(r, ".git/info/exclude"), "# mine\n");
    const exclude = readFileSync(join(r, ".git/info/exclude"));
    const status = git(r, "status", "--porcelain");
    const t = await createThread(ctx, r, "Fix header!", true);
    expect(t.branch).toBe(`pervidere/fix-header-${t.id.slice(0, 6)}`);
    expect(t.base).toBe(git(r, "rev-parse", "HEAD"));
    expect(existsSync(join(t.tree!, ".git"))).toBe(true);
    expect(git(t.tree!, "rev-parse", "--abbrev-ref", "HEAD")).toBe(t.branch!);
    expect(git(r, "worktree", "list", "--porcelain")).toContain("locked");
    expect(existsSync(join(t.tree!, "..", ".pervidere-thread"))).toBe(true);
    expect(existsSync(join(t.tree!, ".pervidere-thread"))).toBe(false);
    expect(git(r, "status", "--porcelain")).toBe(status);
    expect(git(r, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(readFileSync(join(r, ".git/info/exclude")).equals(exclude)).toBe(true);
    expect(resolveThread(ctx, join(t.tree!, "src"))).toEqual({ rootDir: r, id: t.id });
    const list = (await threadsRequest("", "GET", new URLSearchParams({ path: t.tree! }), "", undefined, ctx)).body as { threads: { id: string }[]; self?: { id: string } };
    expect(list.self?.id).toBe(t.id);
    expect(list.threads.map((x) => x.id)).toEqual(["main", t.id]);
  });

  test("closing a chat of the project's folder only archives it; one with its own copy is refused", async () => {
    const r = repo("close");
    const chat = await createThread(ctx, r, "Chat", false);
    const own = await createThread(ctx, r, "Own", true);
    const close = (id: string, c: ThreadsCtx = ctx) => threadsRequest("/finish", "POST", new URLSearchParams(), "application/json", { path: r, id, action: "close" }, c);
    expect((await close(chat.id, { ...ctx, running: () => true })).status).toBe(409);
    expect(await close(chat.id)).toEqual({ status: 200, body: { ok: true } });
    expect((await close(own.id)).status).toBe(409);
    expect((await close("abcd1234")).status).toBe(404);
    expect(readRecords(ctx, r).map((t) => t.archived)).toEqual(["closed", undefined]);
    expect(existsSync(own.tree!)).toBe(true);
  });

  test("F2.1.b / F2.1.i several threads at once; one turn per thread; the 4th is refused; stopping one leaves the other", async () => {
    const r = repo("b");
    const [t1, t2, t3] = [await createThread(ctx, r, "One", true), await createThread(ctx, r, "Two", true), await createThread(ctx, r, "Three", true)];
    const a = events({ path: r, prompt: "[[sleep 600]]", thread: t1.id });
    const b = events({ path: r, prompt: "[[sleep 1500]]", thread: t2.id });
    const c = events({ path: r, prompt: "[[sleep 1500]]", thread: t3.id });
    await Bun.sleep(50);
    expect(agentStatus().running?.length).toBe(3);
    expect(resolveTurn({ path: r, prompt: "x", thread: t1.id }, ctx)).toMatchObject({ status: 409 });
    expect(resolveTurn({ path: r, prompt: "x" }, ctx)).toMatchObject({ status: 429 });
    expect(stopAgent({ path: r, thread: t2.id }, ctx)).toBe(true);
    const [ea, eb] = await Promise.all([a, b]);
    expect(eb.some((e) => e.type === "cancelled")).toBe(true);
    expect(ea.some((e) => e.type === "result")).toBe(true);
    expect(threadRunning(r, t3.id)).toBe(true);
    expect((await c).some((e) => e.type === "result")).toBe(true);
  });

  test("F2.1.c / F2.1.m / F2.1.n a turn works in the tree on its branch; agentRunning; the tree's path is its thread", async () => {
    const r = repo("c");
    const t = await createThread(ctx, r, "Work", true);
    const ev = await events({ path: r, prompt: "[[where]] [[write src/t.txt]]", thread: t.id, mode: "edit" });
    const where = JSON.parse(texts(ev).find((x) => x.startsWith("fake-where"))!.slice(11));
    expect(where).toMatchObject({ worktree: true, branch: t.branch, configRoot: r });
    expect(existsSync(join(t.tree!, "src/t.txt"))).toBe(true);
    expect(existsSync(join(r, "src/t.txt"))).toBe(false);
    // the tree's path with no thread runs that thread; naming main there is refused
    expect(resolveTurn({ path: t.tree!, prompt: "x" }, ctx)).toMatchObject({ thread: t.id, root: r, isolated: true });
    expect(resolveTurn({ path: t.tree!, prompt: "x", thread: "main" }, ctx)).toMatchObject({ status: 400 });
    expect(historyTarget(ctx, t.tree!, "main")).toEqual({ root: r, thread: t.id });
    expect(historyFile("/h", r, t.id)).toMatch(new RegExp(`-${t.id}\\.json$`));
    // while it works: the tree and inside it are busy; the checkout only by config
    const run = events({ path: t.tree!, prompt: "[[sleep 400]]" });
    await Bun.sleep(50);
    expect(agentStatus().running).toEqual([{ root: r, thread: t.id }]);
    expect(!!agentRunning(t.tree!)).toBe(true);
    expect(!!agentRunning(join(t.tree!, "src"))).toBe(true);
    expect(!!agentRunning(r)).toBe(false);
    expect(!!agentRunning(r, { config: true })).toBe(true);
    expect(await finishThread(ctx, r, t.id, "discard").catch((e) => e.status)).toBe(409);
    await run;
  });

  test("a thread's own folder counts as its project's; a folder in it, or one of a project that isn't open, doesn't", async () => {
    const r = repo("own");
    const t = await createThread(ctx, r, "Mine", true);
    const open = [{ rootDir: r }];
    expect(isProjectOrThread(open, ctx, r)).toBe(true);
    expect(isProjectOrThread(open, ctx, t.dir!)).toBe(true);
    expect(isProjectOrThread(open, ctx, join(t.dir!, "src"))).toBe(false);
    expect(isProjectOrThread([], ctx, t.dir!)).toBe(false);
    expect(isProjectOrThread(open, ctx, tmp)).toBe(false);
  });
  test("F2.1.d another project's path, or an unknown id: refused, nothing runs", async () => {
    const r = repo("d");
    const other = repo("d2");
    const t = await createThread(ctx, r, "Mine", true);
    expect(resolveTurn({ path: other, prompt: "x", thread: t.id }, ctx)).toMatchObject({ status: 404 });
    expect(resolveTurn({ path: r, prompt: "x", thread: "zzzzzz" }, ctx)).toMatchObject({ status: 404 });
    expect(parseAgentRequest({ path: r, prompt: "x", thread: "../x" })).toEqual({ error: appSent("thread", "a thread id") });
  });

  test("F2.1.e apply: the checkout gains the file uncommitted; a conflict touches nothing", async () => {
    const r = repo("e");
    const head = git(r, "rev-parse", "HEAD");
    const t = await createThread(ctx, r, "Apply me", true);
    writeFileSync(join(t.tree!, "src/t.txt"), "new\n");
    await finishThread(ctx, r, t.id, "apply");
    expect(readFileSync(join(r, "src/t.txt"), "utf8")).toBe("new\n");
    expect(git(r, "status", "--porcelain")).toBe("?? src/t.txt");
    expect(git(r, "rev-parse", "HEAD")).toBe(head);
    expect(existsSync(t.tree!)).toBe(false);
    expect(git(r, "branch", "--list", t.branch!)).toBe("");
    expect(readRecords(ctx, r).find((x) => x.id === t.id)?.archived).toBe("applied");
    // a conflicting local edit
    const t2 = await createThread(ctx, r, "Conflict", true);
    writeFileSync(join(t2.tree!, "src/a.txt"), "theirs\n");
    writeFileSync(join(r, "src/a.txt"), "mine\n");
    const before = readFileSync(join(r, "src/a.txt"), "utf8");
    const res = await threadsRequest("/finish", "POST", new URLSearchParams(), "application/json", { path: r, id: t2.id, action: "apply" }, ctx);
    expect(res.status).toBe(409);
    expect((res.body as { conflicts: string[] }).conflicts).toContain("src/a.txt");
    expect(readFileSync(join(r, "src/a.txt"), "utf8")).toBe(before);
    expect(existsSync(t2.tree!)).toBe(true);
  });

  test("F2.1.f / F2.1.k / F2.1.l keep and discard; captured commits; hooks never run; tips Claude moved", async () => {
    const r = repo("f");
    // a post-checkout hook that writes a file, a pre-commit hook that fails
    writeFileSync(join(r, ".git/hooks/post-checkout"), "#!/bin/sh\ntouch HOOK_RAN\n");
    writeFileSync(join(r, ".git/hooks/pre-commit"), "#!/bin/sh\nexit 1\n");
    chmodSync(join(r, ".git/hooks/post-checkout"), 0o755);
    chmodSync(join(r, ".git/hooks/pre-commit"), 0o755);
    // a reference-transaction hook (update-ref runs it) and the worktree lock / unlock (S3)
    const refHook = join(tmp, "REF_HOOK_RAN_f");
    writeFileSync(join(r, ".git/hooks/reference-transaction"), `#!/bin/sh\necho "$1" >> ${refHook}\n`);
    chmodSync(join(r, ".git/hooks/reference-transaction"), 0o755);
    const base = git(r, "rev-parse", "HEAD");
    const t = await createThread(ctx, r, "Keep me", true);
    expect(existsSync(join(t.tree!, "HOOK_RAN"))).toBe(false);
    writeFileSync(join(t.tree!, "src/new.txt"), "n\n");
    await finishThread(ctx, r, t.id, "keep");
    expect(existsSync(refHook)).toBe(false);
    expect(existsSync(t.tree!)).toBe(false);
    const kept = git(r, "rev-parse", t.branch!);
    expect(git(r, "rev-parse", `${kept}^`)).toBe(base);
    expect(git(r, "ls-tree", "-r", "--name-only", kept)).toContain("src/new.txt");
    expect(git(r, "ls-tree", "-r", "--name-only", kept)).not.toContain(".pervidere-thread");
    expect(git(r, "worktree", "list", "--porcelain")).not.toContain(t.tree!);
    expect(existsSync(join(r, ".git/worktrees")) ? readdirSync(join(r, ".git/worktrees")).length : 0).toBe(0);
    // Keep after the user moved the branch: 409, the branch untouched
    const t2 = await createThread(ctx, r, "Moved", true);
    writeFileSync(join(t2.tree!, "src/x.txt"), "x\n");
    // the branch moved after the turn (a commit made in the tree by hand): Keep leaves it as it is
    git(t2.tree!, "commit", "-q", "--allow-empty", "--no-verify", "-m", "by hand");
    const moved = git(r, "rev-parse", t2.branch!);
    expect(await finishThread(ctx, r, t2.id, "keep").catch((e) => e.status)).toBe(409);
    expect(git(r, "rev-parse", t2.branch!)).toBe(moved);
    // Discard of a thread that made nothing: its tree and its pervidere/ branch go, with no hook run (S3)
    rmSync(refHook, { force: true }); // the test's own commit above ran it
    const t3 = await createThread(ctx, r, "Extra", true);
    const res3 = await finishThread(ctx, r, t3.id, "discard");
    expect(res3.note).toBeUndefined();
    expect(git(r, "branch", "--list", t3.branch!)).toBe("");
    expect(existsSync(t3.tree!)).toBe(false);
    expect(existsSync(refHook)).toBe(false);
    rmSync(join(r, ".git/hooks/reference-transaction")); // the test's own update-refs below would run it
    // Discard reads nothing of the tree: what was in it never goes into the repository first
    const big = await createThread(ctx, r, "Big", true);
    writeFileSync(join(big.tree!, "big.txt"), "only in the discarded thread\n");
    const blob = git(big.tree!, "hash-object", "big.txt");
    expect(await finishThread(ctx, r, big.id, "discard")).toEqual({ ok: true });
    expect(() => execFileSync("git", ["cat-file", "-e", blob], { cwd: r, stdio: "ignore" })).toThrow();
    // Discard keeps a branch with a commit the thread didn't make, and says so
    const t4 = await createThread(ctx, r, "User commit", true);
    git(r, "update-ref", `refs/heads/${t4.branch}`, kept, t4.base!);
    git(t4.tree!, "reset", "-q", "--hard", t4.base!);
    git(r, "update-ref", `refs/heads/${t4.branch}`, kept);
    const res = await finishThread(ctx, r, t4.id, "discard");
    expect(res.note).toContain("kept as it is");
    expect(git(r, "rev-parse", t4.branch!)).toBe(kept);
    // a commit made in the tree during a turn (A26): the tip follows it, Keep works and Discard removes it
    const t5 = await createThread(ctx, r, "Claude commits", true);
    writeFileSync(join(t5.tree!, "src/c.txt"), "c\n");
    git(t5.tree!, "add", "-A");
    git(t5.tree!, "-c", "core.hooksPath=/dev/null", "commit", "-qm", "by claude");
    await updateTip(ctx, r, t5.id);
    writeFileSync(join(t5.tree!, "src/d.txt"), "d\n");
    await finishThread(ctx, r, t5.id, "keep");
    expect(git(r, "ls-tree", "-r", "--name-only", t5.branch!)).toContain("src/d.txt");
    const t6 = await createThread(ctx, r, "Claude commits again", true);
    git(t6.tree!, "commit", "-q", "--allow-empty", "--no-verify", "-m", "by claude");
    await updateTip(ctx, r, t6.id);
    await finishThread(ctx, r, t6.id, "discard");
    expect(git(r, "branch", "--list", t6.branch!)).toBe("");
    expect(git(r, "worktree", "list", "--porcelain")).not.toContain(t6.id);
  });

  test("F2.1.g symlinks, bad ids, and the sweep's rules", async () => {
    const r = repo("g");
    expect((await threadsRequest("/finish", "POST", new URLSearchParams(), "application/json", { path: r, id: "../x", action: "discard" }, ctx)).status).toBe(400);
    // a symlinked group folder is refused
    const hash = (await import("node:crypto")).createHash("sha1").update(r).digest("hex").slice(0, 20);
    mkdirSync(join(tmp, "elsewhere"), { recursive: true });
    mkdirSync(ctx.threadsRoot, { recursive: true });
    symlinkSync(join(tmp, "elsewhere"), join(ctx.threadsRoot, hash));
    expect(await createThread(ctx, r, "Linked", true).catch((e) => e.status)).toBe(400);
    rmSync(join(ctx.threadsRoot, hash));
    // a folder without the marker is never removed; a marked tree whose repo is gone is, and only it
    const stray = join(ctx.threadsRoot, "strayhash", "abcdef12");
    mkdirSync(join(stray, "tree"), { recursive: true });
    const r2 = repo("g2");
    const t = await createThread(ctx, r2, "Orphan", true);
    rmSync(r2, { recursive: true, force: true });
    // finished in the records (its clean-up failed): swept
    await withRecords(ctx, r2, (l) => void (l.find((x) => x.id === t.id)!.archived = "discarded"));
    // a live tree whose record isn't there (being created, or another server's records): never touched (S1, N11)
    const r3 = repo("g3");
    const live = await createThread(ctx, r3, "No record", true);
    await withRecords(ctx, r3, (l) => void l.splice(0));
    // a tree of another data folder sharing the threads folder, finished in neither: never touched (S1)
    const other: ThreadsCtx = { ...ctx, dataDir: join(tmp, "data-other") };
    const r4 = repo("g4");
    const theirs = await createThread(other, r4, "Theirs", true);
    const swept = await sweepThreads(ctx);
    expect(existsSync(join(stray, "tree"))).toBe(true);
    expect(existsSync(t.tree!)).toBe(false);
    expect(swept.removed.some((f) => f.endsWith(t.id))).toBe(true);
    expect(existsSync(live.tree!)).toBe(true);
    expect(existsSync(theirs.tree!)).toBe(true);
    expect(git(r4, "status", "--porcelain")).toBe("");
    // the other server's sweep removes none of ours either, and keeps its own live one
    await sweepThreads(other);
    expect(existsSync(live.tree!)).toBe(true);
    expect(existsSync(theirs.tree!)).toBe(true);
    // dev: each data folder its own threads folder (S1)
    expect(threadsRootFor("/a/data", false, {})).not.toBe(threadsRootFor("/b/data", false, {}));
    expect(threadsRootFor("/a/data", true, {})).toBe("/a/data/threads");
    expect(threadsRootFor("/a/data", false, { PERVIDERE_THREADS_DIR: "/x" })).toBe("/x");
  });

  test("F2.1 an altered record never gets a non-pervidere/ branch deleted: the branch comes from the marker and must be pervidere/", async () => {
    const r = repo("tamper");
    git(r, "branch", "side");
    const side = git(r, "rev-parse", "side");
    const t = await createThread(ctx, r, "Tamper", true);
    // the records file says the thread's branch is the user's `side`
    await withRecords(ctx, r, (l) => {
      const rec = l.find((x) => x.id === t.id)!;
      rec.branch = "side";
      rec.tip = side;
    });
    expect(await finishThread(ctx, r, t.id, "discard").catch((e) => e.status)).toBe(409);
    expect(git(r, "rev-parse", "side")).toBe(side);
    expect(existsSync(t.tree!)).toBe(true);
    // the marker altered too (record and marker agree on a non-pervidere/ branch): still refused
    const marker = join(t.tree!, "..", ".pervidere-thread");
    writeFileSync(marker, JSON.stringify({ ...JSON.parse(readFileSync(marker, "utf8")), branch: "side" }));
    for (const action of ["discard", "apply", "keep"] as const) expect(await finishThread(ctx, r, t.id, action).catch((e) => e.status)).toBe(409);
    expect(git(r, "rev-parse", "side")).toBe(side);
    // put right, the thread finishes and only its own pervidere/ branch goes
    writeFileSync(marker, JSON.stringify({ ...JSON.parse(readFileSync(marker, "utf8")), branch: t.branch }));
    await withRecords(ctx, r, (l) => {
      const rec = l.find((x) => x.id === t.id)!;
      rec.branch = t.branch;
      rec.tip = t.base;
    });
    await finishThread(ctx, r, t.id, "discard");
    expect(git(r, "branch", "--list", t.branch!)).toBe("");
    expect(git(r, "rev-parse", "side")).toBe(side);
    expect(isThreadBranch("pervidere/x-abc123")).toBe(true);
    for (const b of ["side", "main", "pervidere/", "pervidere", "raex/y", "pervidere/../main", undefined]) expect(isThreadBranch(b)).toBe(false);
  });

  test("F2.1 a thread is made only on a project the app has read (knownRoot), never on any folder such as /etc", async () => {
    const r = repo("known");
    const known: ThreadsCtx = { ...ctx, knownRoot: (d) => isIndexedRoot([{ rootDir: r }, {}], d) };
    const post = (path: string, isolated: boolean) => threadsRequest("", "POST", new URLSearchParams(), "application/json", { path, title: "x", isolated }, known);
    expect((await post("/etc", false)).status).toBe(400);
    expect((await post(tmp, false)).status).toBe(400);
    expect((await post(join(r, "src"), false)).status).toBe(400);
    expect((await post(join(r, "src"), true)).status).toBe(400);
    expect(readRecords(known, "/etc")).toEqual([]);
    expect((await post(r, false)).status).toBe(200);
    expect((await post(join(r, "src", ".."), true)).status).toBe(200);
  });

  test("F2.1.j twenty concurrent writes: every change kept (mutex); past the limit, 409", async () => {
    const r = repo("j");
    const post = (i: number) => threadsRequest("", "POST", new URLSearchParams(), "application/json", { path: r, title: `t${i}`, isolated: false }, ctx).then((x) => x.status);
    const statuses = await Promise.all(Array.from({ length: 12 }, (_, i) => post(i)));
    expect(statuses.every((s) => s === 200)).toBe(true);
    expect(new Set(readRecords(ctx, r).map((t) => t.title)).size).toBe(12);
    const more = await Promise.all(Array.from({ length: 8 }, (_, i) => post(12 + i)));
    expect(more.every((s) => s === 409)).toBe(true);
    expect(readRecords(ctx, r).length).toBe(12);
  });

  test("a flow's runs: a limit of their own, only the copies that wait count, the oldest runs leave the records", async () => {
    const r = repo("flowruns");
    for (let i = 0; i < 12; i++) await createThread(ctx, r, `t${i}`, false);
    for (let i = 0; i < 53; i++) await createThread(ctx, r, `run ${i}`, false, true);
    const flows = readRecords(ctx, r).filter((t) => t.flow);
    expect(flows).toHaveLength(50);
    expect(flows[0]!.title).toBe("run 3");
    expect(readRecords(ctx, r).filter((t) => !t.flow)).toHaveLength(12);
    const copies = [];
    for (let i = 0; i < 12; i++) copies.push(await createThread(ctx, r, `copy ${i}`, true, true));
    expect(createThread(ctx, r, "one more", true, true)).rejects.toThrow("12 runs of flows wait with changes");
    await finishThread(ctx, r, copies[0]!.id, "discard");
    expect((await createThread(ctx, r, "one more", true, true)).flow).toBe(true);
  });

  test("tidy lets a flow's copy go only when nothing was changed in it; what the flow committed is its own", async () => {
    const r = repo("tidy");
    const clean = await createThread(ctx, r, "clean", true, true);
    expect(await finishThread(ctx, r, clean.id, "tidy")).toEqual({ ok: true });
    expect(existsSync(clean.tree!)).toBe(false);
    const edited = await createThread(ctx, r, "edited", true, true);
    writeFileSync(join(edited.tree!, "new.txt"), "x\n");
    expect(await finishThread(ctx, r, edited.id, "tidy")).toEqual({ ok: true, kept: true });
    expect(existsSync(join(edited.tree!, "new.txt"))).toBe(true);
    // the flow's Commit step isn't a turn of Claude's: the branch is still the app's
    const done = await createThread(ctx, r, "done", true, true);
    writeFileSync(join(done.tree!, "c.txt"), "c\n");
    git(done.tree!, "add", "-A");
    git(done.tree!, "commit", "-qm", "by the flow");
    expect(await finishThread(ctx, r, done.id, "tidy")).toEqual({ ok: true, kept: true });
    expect(await finishThread(ctx, r, done.id, "keep")).toEqual({ ok: true });
    expect(git(r, "log", "-1", "--format=%s", done.branch!)).toBe("by the flow");
    const gone = await createThread(ctx, r, "gone", true, true);
    git(gone.tree!, "commit", "-q", "--allow-empty", "-m", "by the flow");
    expect(await finishThread(ctx, r, gone.id, "discard")).toEqual({ ok: true });
    expect(() => git(r, "rev-parse", "--verify", "--quiet", `refs/heads/${gone.branch}`)).toThrow();
  });
});

describe("request fields (F3.1.b)", () => {
  test("effort and instructions", () => {
    expect(parseAgentRequest({ path: "/p", prompt: "x", effort: "ultra" })).toHaveProperty("error");
    expect(parseAgentRequest({ path: "/p", prompt: "x", instructions: "a".repeat(4001) })).toHaveProperty("error");
    for (const effort of ["low", "medium", "high", "xhigh", "max"]) expect(parseAgentRequest({ path: "/p", prompt: "x", effort })).toMatchObject({ effort });
    expect(parseAgentRequest({ path: "/p", prompt: "x", instructions: "Be terse." })).toMatchObject({ instructions: "Be terse." });
  });
});

describe("parity (F2.1.h)", () => {
  test("both servers route /api/threads to threadsRequest and cap its bodies", () => {
    const root = join(import.meta.dir, "../..");
    for (const f of ["server/src/server.ts", "viewer/vite-plugin-snapshots.ts"]) {
      const src = readFileSync(join(root, f), "utf8");
      expect(src).toContain("threadsRequest(");
      expect(src).toContain("THREADS_BODY_MAX");
      expect(src).toMatch(/"\/api\/threads"/);
      expect(src).toContain("resolveTurn(");
      expect(src).toContain("historyTarget(");
    }
  });
});

describe("finishing (S2) and folders (N1, N2)", () => {
  test("S2 one finish at a time, and no turn while a thread is being finished", async () => {
    const r = repo("s2");
    const t = await createThread(ctx, r, "Twice", true);
    writeFileSync(join(t.tree!, "src/s.txt"), "s\n");
    const first = finishThread(ctx, r, t.id, "apply");
    // marked at once: a second finish and a turn are refused while it runs
    expect(resolveTurn({ path: r, prompt: "x", thread: t.id }, ctx)).toMatchObject({ status: 409 });
    const second = await threadsRequest("/finish", "POST", new URLSearchParams(), "application/json", { path: r, id: t.id, action: "apply" }, ctx);
    expect(second.status).toBe(409);
    expect(String((second.body as { error: string }).error)).toContain("being finished");
    await first;
    expect(readFileSync(join(r, "src/s.txt"), "utf8")).toBe("s\n");
    expect(readRecords(ctx, r).find((x) => x.id === t.id)?.archived).toBe("applied");
  });

  test("S2 applied but the clean-up failed: archived as applied, said so, and a retry isn't a false conflict", async () => {
    const r = repo("s2b");
    const t = await createThread(ctx, r, "Locked ref", true);
    writeFileSync(join(t.tree!, "src/l.txt"), "l\n");
    // the branch's ref is locked: deleting it fails after the files are applied
    const lock = join(r, ".git/refs/heads", `${t.branch}.lock`);
    mkdirSync(join(lock, ".."), { recursive: true });
    writeFileSync(lock, "");
    const res = await threadsRequest("/finish", "POST", new URLSearchParams(), "application/json", { path: r, id: t.id, action: "apply" }, ctx);
    expect(res.status).toBe(200);
    expect(String((res.body as { note?: string }).note)).toContain("couldn't be removed");
    expect(readFileSync(join(r, "src/l.txt"), "utf8")).toBe("l\n");
    expect(readRecords(ctx, r).find((x) => x.id === t.id)?.archived).toBe("applied");
    const again = await threadsRequest("/finish", "POST", new URLSearchParams(), "application/json", { path: r, id: t.id, action: "apply" }, ctx);
    expect(again.status).toBe(409);
    expect(String((again.body as { error: string }).error)).toContain("finished already");
    rmSync(lock);
  });

  test("N1 a folder inside a folder Claude works in counts as busy (nested projects)", async () => {
    const r = repo("n1");
    const run = events({ path: r, prompt: "[[sleep 600]]" });
    await Bun.sleep(50);
    expect(resolveTurn({ path: join(r, "src"), prompt: "x" }, ctx)).toMatchObject({ status: 409 });
    await run;
    expect(resolveTurn({ path: join(r, "src"), prompt: "x" }, ctx)).toMatchObject({ thread: "main" });
  });

  test("N2 /api/threads/ is /api/threads", async () => {
    const r = repo("n2");
    const a = await threadsRequest("/", "GET", new URLSearchParams({ path: r }), "", undefined, ctx);
    expect(a.status).toBe(200);
    expect((a.body as { threads: unknown[] }).threads.length).toBe(1);
  });
});

describe("threads: finish under a hostile git config (code review B1, S2)", () => {
  test("B1 status.showUntrackedFiles=no: an isolated thread that only added a file applies it, and keep puts it on the branch", async () => {
    const r = repo("cr-b1");
    git(r, "config", "status.showUntrackedFiles", "no");
    const t = await createThread(ctx, r, "Adds", true);
    writeFileSync(join(t.tree!, "src/t.txt"), "new\n");
    const out = await finishThread(ctx, r, t.id, "apply");
    expect(out.note).toBeUndefined();
    expect(readFileSync(join(r, "src/t.txt"), "utf8")).toBe("new\n");
    const t2 = await createThread(ctx, r, "Keeps", true);
    writeFileSync(join(t2.tree!, "src/k.txt"), "keep\n");
    await finishThread(ctx, r, t2.id, "keep");
    expect(git(r, "show", `${t2.branch!}:src/k.txt`)).toBe("keep");
  });

  test("S2 diff.noprefix, color.diff=always, diff.external and apply.whitespace=error don't break apply", async () => {
    const r = repo("cr-s2");
    for (const [k, v] of [["diff.noprefix", "true"], ["color.diff", "always"], ["color.ui", "always"], ["diff.external", "false"], ["apply.whitespace", "error"]] as const) git(r, "config", k, v);
    const t = await createThread(ctx, r, "Edits", true);
    writeFileSync(join(t.tree!, "src/a.txt"), "A   \n");
    await finishThread(ctx, r, t.id, "apply");
    expect(readFileSync(join(r, "src/a.txt"), "utf8")).toBe("A   \n");
  });

  test("S1 a thread that commits and reverts: apply is a no-op, never an empty-patch 409", async () => {
    const r = repo("cr-s1");
    const t = await createThread(ctx, r, "Reverts", true);
    writeFileSync(join(t.tree!, "src/a.txt"), "X\n");
    git(t.tree!, "commit", "-qam", "x");
    writeFileSync(join(t.tree!, "src/a.txt"), "a\n");
    git(t.tree!, "commit", "-qam", "revert");
    expect((await finishThread(ctx, r, t.id, "apply")).ok).toBe(true);
    expect(git(r, "status", "--porcelain")).toBe("");
  });
});
