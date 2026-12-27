import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { agentRunning, parseAgentRequest, resolveTurn, runAgent, threadRunning, treeDenial, type AgentEvent } from "../src/agent.ts";
import { createFork, finishFork, forkLane, forkTestHooks, gitTooOld, mergeTrees, parseForkRequest, sweepForks, type ForkRequest } from "../src/forks.ts";
import { createThread, resolveThread, type ThreadsCtx } from "../src/threads.ts";
import { finishThread, threadsRequest } from "../src/threadsFinish.ts";

const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env }).replace(/\n$/, "");

let tmp: string;
let ctx: ThreadsCtx;
let n = 0;
/** A fresh repo with one commit: src/a.txt (three lines), src/b.txt, .gitignore (.env, .handoff/). */
function repo(): string {
  const r = join(tmp, `r${++n}`);
  mkdirSync(join(r, "src"), { recursive: true });
  git(r, "init", "-q", "-b", "main");
  writeFileSync(join(r, "src/a.txt"), "1\n2\n3\n");
  writeFileSync(join(r, "src/b.txt"), "b\n");
  writeFileSync(join(r, ".gitignore"), ".env\n.handoff/\n");
  git(r, "add", "-A");
  git(r, "commit", "-qm", "init");
  return r;
}
const req = (path: string, lanes = ["dev-a", "dev-b"], extra: Partial<ForkRequest> = {}): ForkRequest => ({ path, group: "build", loop: "par", lanes: lanes.map((lane) => ({ lane, label: lane })), ...extra });
const dirOf = (root: string, id: string, lane: string, thread = "main") => {
  const l = forkLane(ctx, root, thread, id, lane);
  if ("error" in l) throw new Error(l.error);
  return l.dir;
};
const setLine = (file: string, i: number, text: string) => {
  const lines = readFileSync(file, "utf8").split("\n");
  lines[i - 1] = text;
  writeFileSync(file, lines.join("\n"));
};
const state = (r: string) => ({ head: git(r, "rev-parse", "HEAD"), branch: git(r, "rev-parse", "--abbrev-ref", "HEAD"), index: git(r, "diff", "--cached", "--stat") });
const parBranches = (r: string) => git(r, "branch", "--list", "pervidere/par-*").trim();
const events = async (body: Record<string, unknown>) => {
  const parsed = parseAgentRequest(body);
  if ("error" in parsed) throw new Error(parsed.error);
  const out: AgentEvent[] = [];
  await runAgent(parsed, (e) => out.push(e), { watch: false, threads: ctx });
  return out;
};
const texts = (ev: AgentEvent[]) => ev.flatMap((e) => (e.type === "text" ? [e.text] : e.type === "error" ? [`error: ${e.message}`] : []));

beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-forks-")));
  ctx = { threadsRoot: join(tmp, "threads"), dataDir: join(tmp, "data"), running: threadRunning, workingIn: (d) => !!agentRunning(d) };
  process.env.PERVIDERE_FAKE_AGENT = "1";
});
afterAll(() => {
  delete process.env.PERVIDERE_FAKE_AGENT;
  rmSync(tmp, { recursive: true, force: true });
});
afterEach(() => {
  forkTestHooks.beforeApply = undefined;
  forkTestHooks.afterCapture = undefined;
});

describe("forks: create (F1)", () => {
  test("F1.1 each copy holds the host's modified, untracked and .env files; the host's HEAD, branch and index unchanged; locked worktrees on pervidere/par-<id6>-<lane>", async () => {
    const r = repo();
    setLine(join(r, "src/a.txt"), 1, "WIP");
    writeFileSync(join(r, "src/new.txt"), "untracked\n");
    writeFileSync(join(r, ".env"), "SECRET=1\n");
    writeFileSync(join(r, "src/b.txt"), "staged\n");
    git(r, "add", "src/b.txt");
    const before = state(r);
    const f = await createFork(ctx, req(r));
    expect(f.lanes.map((l) => l.branch)).toEqual([`pervidere/par-${f.id.slice(0, 6)}-dev-a`, `pervidere/par-${f.id.slice(0, 6)}-dev-b`]);
    for (const l of f.lanes) {
      const d = dirOf(r, f.id, l.lane);
      expect(d.startsWith(realpathSync(ctx.threadsRoot))).toBe(true);
      expect(readFileSync(join(d, "src/a.txt"), "utf8")).toBe("WIP\n2\n3\n");
      expect(readFileSync(join(d, "src/new.txt"), "utf8")).toBe("untracked\n");
      expect(readFileSync(join(d, ".env"), "utf8")).toBe("SECRET=1\n");
      expect(readFileSync(join(d, "src/b.txt"), "utf8")).toBe("staged\n");
      expect(git(d, "status", "--porcelain")).toBe("");
      expect(git(d, "rev-parse", "--abbrev-ref", "HEAD")).toBe(l.branch);
    }
    expect(state(r)).toEqual(before);
    expect(git(r, "worktree", "list", "--porcelain").match(/locked/g)?.length).toBe(2);
    expect(JSON.stringify(f)).not.toContain(realpathSync(ctx.threadsRoot));
    await finishFork(ctx, r, f.id, "discard");
  });

  test("F1.2 the handoff folder's regular files are copied (no link); F1.11 a copy is not a thread", async () => {
    const r = repo();
    mkdirSync(join(r, ".handoff/x"), { recursive: true });
    writeFileSync(join(r, ".handoff/x/spec.md"), "spec\n");
    symlinkSync(join(r, "src/a.txt"), join(r, ".handoff/x/link.md"));
    const f = await createFork(ctx, req(r, ["dev-a"], { handoff: ".handoff/x" }));
    const d = dirOf(r, f.id, "dev-a");
    expect(readFileSync(join(d, ".handoff/x/spec.md"), "utf8")).toBe("spec\n");
    expect(existsSync(join(d, ".handoff/x/link.md"))).toBe(false);
    expect(f.skipped).toBe(1);
    expect(resolveThread(ctx, d)).toBeUndefined();
    const created = await threadsRequest("", "POST", new URLSearchParams(), "application/json", { path: d, title: "x", isolated: false }, ctx);
    expect(created.status).toBe(400);
    // A11: no ordinary turn can be rooted in it
    expect(resolveTurn({ path: d, prompt: "x" }, ctx)).toMatchObject({ status: 400, error: "This folder is a parallel step's own copy" });
    await finishFork(ctx, r, f.id, "discard");
  });

  test("F1.3 refusals: non-git 400, 5 lanes / ../x / duplicates / .git handoff 400, a second fork 409, non-JSON 415", async () => {
    const plain = join(tmp, "plain");
    mkdirSync(plain, { recursive: true });
    const call = (body: unknown, type = "application/json") => threadsRequest("/fork", "POST", new URLSearchParams(), type, body, ctx);
    expect((await call(req(plain))).body).toMatchObject({ error: "parallel steps that edit need a git repository with a commit" });
    const r = repo();
    expect((await call(req(r, ["a1", "a2", "a3", "a4", "a5"]))).status).toBe(400);
    expect((await call(req(r, ["../x"]))).status).toBe(400);
    expect((await call(req(r, ["a1", "a1"]))).status).toBe(400);
    expect((await call(req(r, ["a1"], { handoff: ".git/x" }))).status).toBe(400);
    expect((await call(req(r), "text/plain")).status).toBe(415);
    const ok = await call(req(r));
    expect(ok.status).toBe(200);
    expect((await call(req(r))).status).toBe(409);
    expect(parseForkRequest({ path: r, group: "g", lanes: [{ lane: "a", writes: "x.md" }] })).toBe("writes needs a handoff folder");
    // a known-roots check, as both servers pass it
    const strict = { ...ctx, knownRoot: () => false };
    expect((await threadsRequest("/fork", "POST", new URLSearchParams(), "application/json", req(repo()), strict)).status).toBe(400);
    await finishFork(ctx, r, (ok.body as { id: string }).id, "discard");
  });

  test("git floor is 2.38 (A1): merge-tree is never given --merge-base", async () => {
    expect(gitTooOld([2, 37])).toBe(true);
    expect(gitTooOld([2, 38])).toBe(false);
    expect(gitTooOld([3, 0])).toBe(false);
    expect(mergeTrees.toString()).toContain("--merge-base needs git 2.40");
  });
});

describe("forks: turns in a copy (L1c, L6, L7, guard)", () => {
  test("F1.4 F0.4 a writer lane runs in its copy (cwd from the record, configRoot the project, pervidere/par- branch) with the A3 guards", async () => {
    const r = repo();
    const f = await createFork(ctx, req(r));
    const ev = await events({ path: r, prompt: "[[where]] [[settings]]", lane: "dev-a", fork: f.id, mode: "edit" });
    const where = JSON.parse(texts(ev).find((t) => t.startsWith("fake-where"))!.slice(11)) as { cwd: string; worktree: boolean; branch: string; configRoot: string };
    expect(where).toEqual({ cwd: dirOf(r, f.id, "dev-a"), worktree: true, branch: f.lanes[0]!.branch, configRoot: r });
    expect(texts(ev).find((t) => t.startsWith("fake-settings"))).toContain('"blockWritesOutsideWorkingDirectories":true');
    expect(texts(ev)[0]).toContain('"EnterWorktree","ExitWorktree"');
    await finishFork(ctx, r, f.id, "discard");
  });

  test("F1.5 fork without lane / with scope / in ask mode → 400; an unlisted lane 404; a closed fork 409", async () => {
    const r = repo();
    const f = await createFork(ctx, req(r, ["dev-a"]));
    expect(resolveTurn({ path: r, prompt: "x", fork: f.id }, ctx)).toMatchObject({ status: 400 });
    expect(resolveTurn({ path: r, prompt: "x", fork: f.id, lane: "dev-a", scope: "x.md" }, ctx)).toMatchObject({ status: 400 });
    expect(resolveTurn({ path: r, prompt: "x", fork: f.id, lane: "dev-a", mode: "ask" }, ctx)).toMatchObject({ status: 400 });
    expect(resolveTurn({ path: r, prompt: "x", fork: f.id, lane: "other", mode: "edit" }, ctx)).toMatchObject({ status: 404 });
    await finishFork(ctx, r, f.id, "discard");
    expect(resolveTurn({ path: r, prompt: "x", fork: f.id, lane: "dev-a", mode: "edit" }, ctx)).toMatchObject({ status: 409 });
  });

  test("F1.7 L6 while a writer runs, another thread's turn in its host → 409; F1.8 L7 an open fork refuses the thread's ordinary turn, not a lane", async () => {
    const r = repo();
    const other = await createThread(ctx, r, "Other", false);
    const iso = await createThread(ctx, r, "Iso", true);
    const f = await createFork(ctx, req(r, ["dev-a"]));
    const running = events({ path: r, prompt: "[[sleep 1500]]", lane: "dev-a", fork: f.id, mode: "edit" });
    await Bun.sleep(150);
    expect(resolveTurn({ path: r, prompt: "x", thread: other.id }, ctx)).toMatchObject({ status: 409 });
    expect(await finishThread(ctx, r, iso.id, "apply").catch((e) => (e as Error).message)).toContain("working in your project");
    await running;
    expect(resolveTurn({ path: r, prompt: "x" }, ctx)).toMatchObject({ status: 409, error: "This thread has parallel steps to finish: keep, apply or discard their changes first." });
    expect(resolveTurn({ path: r, prompt: "x", lane: "reader", mode: "ask" }, ctx)).not.toHaveProperty("error");
    expect(resolveTurn({ path: r, prompt: "x", thread: iso.id }, ctx)).not.toHaveProperty("error");
    await finishFork(ctx, r, f.id, "discard");
    expect(resolveTurn({ path: r, prompt: "x" }, ctx)).not.toHaveProperty("error");
    await finishThread(ctx, r, iso.id, "discard");
  });

  test("F1.9 an absolute host path or a sibling's copy is denied by the hook, also in bypass; a relative edit lands in the copy only", async () => {
    const r = repo();
    const f = await createFork(ctx, req(r));
    const a = dirOf(r, f.id, "dev-a");
    const b = dirOf(r, f.id, "dev-b");
    for (const mode of ["edit", "bypass"]) {
      const ev = await events({ path: r, prompt: `[[write ${join(r, "src/a.txt")}]] [[write ${join(b, "src/a.txt")}]] [[write src/x.ts]]`, lane: "dev-a", fork: f.id, mode });
      expect(texts(ev).filter((t) => t.startsWith("fake-edit denied")).every((t) => t.includes("This step edits its own copy"))).toBe(true);
      expect(texts(ev).filter((t) => t.startsWith("fake-edit denied")).length).toBe(2);
    }
    expect(readFileSync(join(r, "src/a.txt"), "utf8")).toBe("1\n2\n3\n");
    expect(readFileSync(join(b, "src/a.txt"), "utf8")).toBe("1\n2\n3\n");
    expect(existsSync(join(a, "src/x.ts"))).toBe(true);
    expect(existsSync(join(r, "src/x.ts"))).toBe(false);
    // the second line (Ask before edits): canUseTool, called directly (A12b)
    let opts: Options | undefined;
    const parsed = parseAgentRequest({ path: r, prompt: "x", lane: "dev-a", fork: f.id, mode: "default" });
    if ("error" in parsed) throw new Error(parsed.error);
    await runAgent(parsed, () => {}, { watch: false, threads: ctx, query: ((p: { options: Options }) => ((opts = p.options), (async function* () {})())) as never });
    const answer = await opts!.canUseTool!("Edit", { file_path: join(r, "src/a.txt") }, { signal: new AbortController().signal, toolUseID: "t" } as never);
    expect(answer).toMatchObject({ behavior: "deny" });
    await finishFork(ctx, r, f.id, "discard");
  });

  test("F1.10 treeDenial: a link into the host, `..` into threadsRoot, a subfolder project's repo (A2) denied; /tmp no decision; errors deny", () => {
    const r = repo();
    const tree = join(tmp, "tdtree");
    mkdirSync(join(tree, "app"), { recursive: true });
    symlinkSync(r, join(tree, "app/host"));
    const guarded = [join(r, "app"), r, join(r, ".git"), ctx.threadsRoot];
    expect(treeDenial(tree, guarded, "Edit", { file_path: join(tree, "app/ok.ts") }, { fold: false })).toBeUndefined();
    expect(treeDenial(tree, guarded, "Edit", { file_path: join(tree, "app/host/src/a.txt") }, { fold: false })).toContain("own copy");
    expect(treeDenial(tree, guarded, "Edit", { file_path: join(r, "other/x.ts") }, { fold: false })).toContain("own copy");
    mkdirSync(ctx.threadsRoot, { recursive: true });
    expect(treeDenial(tree, guarded, "Write", { file_path: join(ctx.threadsRoot, "x/y") }, { fold: false })).toContain("own copy");
    expect(treeDenial(tree, guarded, "Edit", { file_path: "/tmp/pv-elsewhere.txt" }, { fold: false })).toBeUndefined();
    expect(treeDenial(tree, guarded, "Read", { file_path: join(r, "src/a.txt") })).toBeUndefined();
    expect(treeDenial(join(tmp, "nope"), guarded, "Edit", { file_path: "x" })).toContain("own copy");
    expect(treeDenial(tree, guarded, "Edit", {})).toContain("own copy");
  });
});

describe("forks: merge back (F2)", () => {
  test("F2.1 two lanes, different files: both land uncommitted; HEAD, branch, index unchanged; trees and branches gone", async () => {
    const r = repo();
    const before = state(r);
    const wt = git(r, "worktree", "list");
    const f = await createFork(ctx, req(r));
    writeFileSync(join(dirOf(r, f.id, "dev-a"), "src/a.txt"), "A\n");
    writeFileSync(join(dirOf(r, f.id, "dev-b"), "src/new.txt"), "B\n");
    const res = await finishFork(ctx, r, f.id, "merge");
    expect(res.fork.lanes.map((l) => [l.outcome, l.files])).toEqual([
      ["merged", ["src/a.txt"]],
      ["merged", ["src/new.txt"]],
    ]);
    expect(readFileSync(join(r, "src/a.txt"), "utf8")).toBe("A\n");
    expect(readFileSync(join(r, "src/new.txt"), "utf8")).toBe("B\n");
    expect(state(r)).toEqual(before);
    expect(git(r, "status", "--porcelain")).toBe(" M src/a.txt\n?? src/new.txt");
    expect(parBranches(r)).toBe("");
    expect(git(r, "worktree", "list")).toBe(wt);
    expect((await threadsRequest("/fork/finish", "POST", new URLSearchParams(), "application/json", { path: r, id: f.id, action: "merge" }, ctx)).status).toBe(409);
  });

  test("F2.2 different lines of one file merge; F2.3 the same line: first wins, second conflicts and is kept on its branch, no markers", async () => {
    const r = repo();
    const f = await createFork(ctx, req(r, ["dev-a", "dev-b", "dev-c"]));
    setLine(join(dirOf(r, f.id, "dev-a"), "src/a.txt"), 1, "A1");
    setLine(join(dirOf(r, f.id, "dev-b"), "src/a.txt"), 3, "B3");
    setLine(join(dirOf(r, f.id, "dev-c"), "src/a.txt"), 1, "C1");
    const res = await finishFork(ctx, r, f.id, "merge");
    const [a, b, c] = res.fork.lanes;
    expect([a!.outcome, b!.outcome, c!.outcome]).toEqual(["merged", "merged", "conflict"]);
    expect(c).toMatchObject({ conflicts: ["src/a.txt"], with: "dev-a" });
    expect(readFileSync(join(r, "src/a.txt"), "utf8")).toBe("A1\n2\nB3\n");
    expect(parBranches(r)).toBe(c!.branch);
    expect(git(r, "show", `${c!.branch}:src/a.txt`)).toBe("C1\n2\n3");
    expect(c!.sha).toBe(git(r, "rev-parse", c!.branch));
  });

  test("F2.4 the same change twice merges once; F2.5 delete vs edit conflicts; a delete alone lands", async () => {
    const r = repo();
    const f = await createFork(ctx, req(r, ["dev-a", "dev-b", "dev-c"]));
    writeFileSync(join(dirOf(r, f.id, "dev-a"), "src/s.txt"), "same\n");
    writeFileSync(join(dirOf(r, f.id, "dev-b"), "src/s.txt"), "same\n");
    rmSync(join(dirOf(r, f.id, "dev-a"), "src/b.txt"));
    writeFileSync(join(dirOf(r, f.id, "dev-c"), "src/b.txt"), "edited\n");
    const res = await finishFork(ctx, r, f.id, "merge");
    expect(res.fork.lanes.map((l) => l.outcome)).toEqual(["merged", "merged", "conflict"]);
    expect(readFileSync(join(r, "src/s.txt"), "utf8")).toBe("same\n");
    expect(existsSync(join(r, "src/b.txt"))).toBe(false);
  });

  test("F2.6 lanes that change nothing: unchanged, nothing applied, a note; F2.7 commits made in a copy and later edits both arrive", async () => {
    const r = repo();
    const f = await createFork(ctx, req(r));
    const res = await finishFork(ctx, r, f.id, "merge");
    expect(res.fork.lanes.map((l) => l.outcome)).toEqual(["unchanged", "unchanged"]);
    expect(res.note).toContain("changed nothing");
    const g = await createFork(ctx, req(r, ["dev-a"]));
    const d = dirOf(r, g.id, "dev-a");
    writeFileSync(join(d, "src/c1.txt"), "committed\n");
    git(d, "add", "-A");
    git(d, "commit", "-qm", "agent commit");
    writeFileSync(join(d, "src/c2.txt"), "later\n");
    const res2 = await finishFork(ctx, r, g.id, "merge");
    expect(res2.fork.lanes[0]!.files).toEqual(["src/c1.txt", "src/c2.txt"]);
    expect(existsSync(join(r, "src/c1.txt")) && existsSync(join(r, "src/c2.txt"))).toBe(true);
    expect(git(r, "log", "--oneline").split("\n").length).toBe(1);
    expect(parBranches(r)).toBe("");
  });

  test("F2.8 A1 the user's edits meanwhile: another file kept; a line already WIP at fork time edited again + a lane's other line both land; the same line → with: your changes", async () => {
    const r = repo();
    setLine(join(r, "src/a.txt"), 1, "WIP1");
    const f = await createFork(ctx, req(r));
    setLine(join(r, "src/a.txt"), 1, "WIP2");
    writeFileSync(join(r, "src/mine.txt"), "mine\n");
    setLine(join(dirOf(r, f.id, "dev-a"), "src/a.txt"), 3, "A3");
    setLine(join(dirOf(r, f.id, "dev-b"), "src/a.txt"), 1, "B1");
    const res = await finishFork(ctx, r, f.id, "merge");
    expect(res.fork.lanes.map((l) => l.outcome)).toEqual(["merged", "conflict"]);
    expect(res.fork.lanes[1]!.with).toBe("your changes");
    expect(readFileSync(join(r, "src/a.txt"), "utf8")).toBe("WIP2\n2\nA3\n");
    expect(readFileSync(join(r, "src/mine.txt"), "utf8")).toBe("mine\n");
  });

  test("F2.9 the host changed between capture and apply: 409, nothing applied, still open; a second call succeeds", async () => {
    const r = repo();
    const f = await createFork(ctx, req(r, ["dev-a"]));
    setLine(join(dirOf(r, f.id, "dev-a"), "src/a.txt"), 2, "A2");
    forkTestHooks.beforeApply = () => setLine(join(r, "src/a.txt"), 2, "USER");
    const r1 = await threadsRequest("/fork/finish", "POST", new URLSearchParams(), "application/json", { path: r, id: f.id, action: "merge" }, ctx);
    expect(r1).toMatchObject({ status: 409, body: { error: "The project changed while merging: try again" } });
    expect(readFileSync(join(r, "src/a.txt"), "utf8")).toBe("1\nUSER\n3\n");
    expect(existsSync(dirOf(r, f.id, "dev-a"))).toBe(true);
    forkTestHooks.beforeApply = undefined;
    setLine(join(r, "src/a.txt"), 2, "2");
    const r2 = await finishFork(ctx, r, f.id, "merge");
    expect(r2.fork.lanes[0]!.outcome).toBe("merged");
    expect(readFileSync(join(r, "src/a.txt"), "utf8")).toBe("1\nA2\n3\n");
  });

  test("A7 a patch that can't land on an unchanged host (a step made an ignored .env): the specific 409, the user's .env intact, still open", async () => {
    const r = repo();
    writeFileSync(join(r, ".env"), "SECRET=1\n");
    const f = await createFork(ctx, req(r, ["dev-a"]));
    const d = dirOf(r, f.id, "dev-a");
    writeFileSync(join(d, ".gitignore"), ".handoff/\n");
    writeFileSync(join(d, ".env"), "OTHER=2\n");
    const res = await threadsRequest("/fork/finish", "POST", new URLSearchParams(), "application/json", { path: r, id: f.id, action: "merge" }, ctx);
    expect(res.status).toBe(409);
    expect((res.body as { error: string }).error).toStartWith("These files couldn't be applied");
    expect((res.body as { conflicts: string[] }).conflicts).toContain(".env");
    expect(readFileSync(join(r, ".env"), "utf8")).toBe("SECRET=1\n");
    expect(existsSync(d)).toBe(true);
    await finishFork(ctx, r, f.id, "keep");
  });

  test("A5 a conflicted lane's branch moved by someone else: 409, nothing applied, trees and record intact", async () => {
    const r = repo();
    const f = await createFork(ctx, req(r));
    setLine(join(dirOf(r, f.id, "dev-a"), "src/a.txt"), 1, "A1");
    setLine(join(dirOf(r, f.id, "dev-b"), "src/a.txt"), 1, "B1");
    forkTestHooks.afterCapture = () => void git(r, "update-ref", `refs/heads/${f.lanes[1]!.branch}`, git(r, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "moved"));
    const res = await threadsRequest("/fork/finish", "POST", new URLSearchParams(), "application/json", { path: r, id: f.id, action: "merge" }, ctx);
    expect(res).toMatchObject({ status: 409, body: { error: `${f.lanes[1]!.branch} moved: nothing was applied` } });
    expect(readFileSync(join(r, "src/a.txt"), "utf8")).toBe("1\n2\n3\n");
    expect(existsSync(dirOf(r, f.id, "dev-a")) && existsSync(dirOf(r, f.id, "dev-b"))).toBe(true);
    forkTestHooks.afterCapture = undefined;
    await finishFork(ctx, r, f.id, "discard");
  });

  test("A6 while a fork is merged, a lane of its thread and a turn of another thread in the host → 409 (Main)", async () => {
    const r = repo();
    const other = await createThread(ctx, r, "Other", false);
    const f = await createFork(ctx, req(r, ["dev-a"]));
    setLine(join(dirOf(r, f.id, "dev-a"), "src/a.txt"), 1, "A1");
    let release!: () => void;
    forkTestHooks.beforeApply = () => new Promise<void>((ok) => (release = ok));
    const merging = finishFork(ctx, r, f.id, "merge");
    await Bun.sleep(300);
    expect(resolveTurn({ path: r, prompt: "x", lane: "reader", mode: "ask" }, ctx)).toMatchObject({ status: 409 });
    expect(resolveTurn({ path: r, prompt: "x", thread: other.id }, ctx)).toMatchObject({ status: 409 });
    expect(await finishFork(ctx, r, f.id, "merge").catch((e) => (e as Error).message)).toContain("being finished");
    release();
    expect((await merging).fork.lanes[0]!.outcome).toBe("merged");
  });

  test("F2.10 carry handoff: only the handoff file comes back; F2.11 a linked or 3 MB handoff file is not copied", async () => {
    const r = repo();
    const f = await createFork(ctx, { path: r, group: "g", handoff: ".handoff", lanes: [{ lane: "h1", carry: "handoff", writes: "h1.md" }, { lane: "h2", writes: "h2.md" }, { lane: "h3", writes: "h3.md" }] });
    const [d1, d2, d3] = ["h1", "h2", "h3"].map((l) => dirOf(r, f.id, l));
    writeFileSync(join(d1!, "src/a.txt"), "edited by a handoff-only step\n");
    mkdirSync(join(d1!, ".handoff"), { recursive: true });
    writeFileSync(join(d1!, ".handoff/h1.md"), "report\n");
    mkdirSync(join(d2!, ".handoff"), { recursive: true });
    symlinkSync(join(r, "src/b.txt"), join(d2!, ".handoff/h2.md"));
    mkdirSync(join(d3!, ".handoff"), { recursive: true });
    writeFileSync(join(d3!, ".handoff/h3.md"), "x".repeat(3 * 1024 * 1024));
    const res = await finishFork(ctx, r, f.id, "merge");
    expect(res.fork.lanes[0]).toMatchObject({ outcome: "unchanged", files: [] });
    expect(readFileSync(join(r, ".handoff/h1.md"), "utf8")).toBe("report\n");
    expect(readFileSync(join(r, "src/a.txt"), "utf8")).toBe("1\n2\n3\n");
    expect(res.fork.lanes[1]!.handoffMissing).toBe(true);
    expect(res.fork.lanes[2]!.handoffMissing).toBe(true);
    expect(existsSync(join(r, ".handoff/h2.md")) || existsSync(join(r, ".handoff/h3.md"))).toBe(false);
    expect(parBranches(r)).toBe("");
  });

  test("F2.12 keep: nothing applied, branches hold the work; discard: trees and branches gone, a branch moved by hand left with a note", async () => {
    const r = repo();
    const f = await createFork(ctx, req(r));
    writeFileSync(join(dirOf(r, f.id, "dev-a"), "src/k.txt"), "kept\n");
    const k = await finishFork(ctx, r, f.id, "keep");
    expect(k.fork.lanes.map((l) => l.outcome)).toEqual(["kept", "unchanged"]);
    expect(existsSync(join(r, "src/k.txt"))).toBe(false);
    expect(git(r, "show", `${f.lanes[0]!.branch}:src/k.txt`)).toBe("kept");
    expect(parBranches(r)).toBe(f.lanes[0]!.branch);
    const g = await createFork(ctx, req(r));
    writeFileSync(join(dirOf(r, g.id, "dev-a"), "src/d.txt"), "gone\n");
    // moved by hand during the finish (before it, the copy is on that branch: a move is the step's own commit)
    forkTestHooks.afterCapture = () => void git(r, "update-ref", `refs/heads/${g.lanes[1]!.branch}`, git(r, "commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "by hand"));
    const d = await finishFork(ctx, r, g.id, "discard");
    expect(d.fork.lanes.map((l) => l.outcome)).toEqual(["discarded", "discarded"]);
    expect(d.note).toContain(g.lanes[1]!.branch);
    expect(parBranches(r)).toContain(g.lanes[1]!.branch);
    expect(parBranches(r)).not.toContain(g.lanes[0]!.branch);
    expect(existsSync(join(r, "src/d.txt"))).toBe(false);
  });

  test("F2.13 finish while a lane runs → 409; another project's id → 404; a marker naming another branch → 409, nothing removed", async () => {
    const r = repo();
    const f = await createFork(ctx, req(r, ["dev-a"]));
    const running = events({ path: r, prompt: "[[sleep 800]]", lane: "dev-a", fork: f.id, mode: "edit" });
    await Bun.sleep(150);
    expect(await finishFork(ctx, r, f.id, "merge").catch((e) => (e as Error).message)).toContain("still running");
    await running;
    expect(await finishFork(ctx, repo(), f.id, "merge").catch((e) => (e as Error).message)).toContain("No such parallel step");
    const d = dirOf(r, f.id, "dev-a");
    const markerFile = join(d, "..", ".pervidere-thread");
    const m = JSON.parse(readFileSync(markerFile, "utf8")) as { branch: string };
    writeFileSync(markerFile, JSON.stringify({ ...m, branch: "pervidere/other" }));
    expect(await finishFork(ctx, r, f.id, "discard").catch((e) => (e as Error).message)).toContain("nothing was touched");
    expect(existsSync(d)).toBe(true);
    writeFileSync(markerFile, JSON.stringify(m));
    await finishFork(ctx, r, f.id, "discard");
  });

  test("F2.14 A8 sweep: a closed fork's leftover copy removed, an open fork untouched; a lane whose copy is gone is kept (branch has work), never discarded", async () => {
    const r = repo();
    const open = await createFork(ctx, req(r, ["dev-a", "dev-b"]));
    const a = dirOf(r, open.id, "dev-a");
    const stray = join(ctx.threadsRoot, "stray");
    mkdirSync(stray, { recursive: true });
    await sweepForks(ctx);
    expect(existsSync(a)).toBe(true);
    expect(existsSync(stray)).toBe(true);
    const listed = await threadsRequest("/forks", "GET", new URLSearchParams({ path: r }), "", undefined, ctx);
    expect((listed.body as { forks: { id: string; state: string }[] }).forks.some((x) => x.id === open.id && x.state === "open")).toBe(true);
    // dev-a's copy goes missing after its agent committed
    writeFileSync(join(a, "src/w.txt"), "w\n");
    git(a, "add", "-A");
    git(a, "commit", "-qm", "work");
    git(r, "worktree", "unlock", a.replace(/\/$/, ""));
    git(r, "worktree", "remove", "--force", a);
    const res = await finishFork(ctx, r, open.id, "discard");
    expect(res.fork.lanes[0]!.outcome).toBe("kept");
    expect(parBranches(r)).toContain(open.lanes[0]!.branch);
  });

  test("F2.15 a loop in an isolated thread: base and merge in the thread's tree, the checkout and the thread's tip unchanged; finishThread refuses while open", async () => {
    const r = repo();
    const t = await createThread(ctx, r, "Iso", true);
    writeFileSync(join(t.dir!, "src/t.txt"), "thread wip\n");
    const f = await createFork(ctx, req(r, ["dev-a"], { thread: t.id }));
    const d = dirOf(r, f.id, "dev-a", t.id);
    expect(readFileSync(join(d, "src/t.txt"), "utf8")).toBe("thread wip\n");
    expect(await finishThread(ctx, r, t.id, "apply").catch((e) => (e as Error).message)).toContain("parallel steps to finish");
    writeFileSync(join(d, "src/m.txt"), "merged\n");
    await finishFork(ctx, r, f.id, "merge");
    expect(readFileSync(join(t.dir!, "src/m.txt"), "utf8")).toBe("merged\n");
    expect(existsSync(join(r, "src/m.txt"))).toBe(false);
    expect(git(t.tree!, "rev-parse", "HEAD")).toBe(t.base!);
    await finishThread(ctx, r, t.id, "apply");
    expect(readFileSync(join(r, "src/m.txt"), "utf8")).toBe("merged\n");
  });

  test("F2.16 a subfolder project: the copy's cwd is <tree>/app, a change outside app/ is merged too", async () => {
    const r = repo();
    mkdirSync(join(r, "app"));
    writeFileSync(join(r, "app/x.txt"), "x\n");
    git(r, "add", "-A");
    git(r, "commit", "-qm", "app");
    writeFileSync(join(r, "other.txt"), "outside wip\n");
    const app = join(r, "app");
    const f = await createFork(ctx, req(app, ["dev-a"]));
    const d = dirOf(app, f.id, "dev-a");
    expect(d.endsWith("/tree/app")).toBe(true);
    expect(readFileSync(join(d, "../other.txt"), "utf8")).toBe("outside wip\n");
    writeFileSync(join(d, "../lib.txt"), "lib\n");
    writeFileSync(join(d, "x.txt"), "X\n");
    await finishFork(ctx, app, f.id, "merge");
    expect(readFileSync(join(r, "lib.txt"), "utf8")).toBe("lib\n");
    expect(readFileSync(join(app, "x.txt"), "utf8")).toBe("X\n");
  });
});

describe("forks: code-review fixes (B1, S1, S2, S3, S5, S6, N1, N2, N3, N5)", () => {
  /** Edits this project's fork records in place (a crash, a fork made days ago). */
  const editRecords = (fn: (forks: { id: string; createdAt: string }[]) => { id: string; createdAt: string }[]) => {
    const recs = join(ctx.dataDir, "fork-records");
    for (const file of readdirSync(recs)) {
      const p = join(recs, file);
      const v = JSON.parse(readFileSync(p, "utf8")) as { forks: { id: string; createdAt: string }[] };
      v.forks = fn(v.forks);
      writeFileSync(p, JSON.stringify(v));
    }
  };

  test("B1 status.showUntrackedFiles=no: a lane that only adds a file still merges it", async () => {
    const r = repo();
    git(r, "config", "status.showUntrackedFiles", "no");
    const f = await createFork(ctx, req(r, ["dev-a"]));
    writeFileSync(join(dirOf(r, f.id, "dev-a"), "src/new.txt"), "work\n");
    const out = await finishFork(ctx, r, f.id, "merge");
    expect(out.fork.lanes[0]).toMatchObject({ outcome: "merged", files: ["src/new.txt"] });
    expect(readFileSync(join(r, "src/new.txt"), "utf8")).toBe("work\n");
  });

  test("S1 a lane that commits and reverts, and a lane whose edit the user already has: no 409, closed; keep moves no branch", async () => {
    const r = repo();
    const f = await createFork(ctx, req(r, ["dev-a"]));
    const d = dirOf(r, f.id, "dev-a");
    setLine(join(d, "src/a.txt"), 2, "X");
    git(d, "commit", "-qam", "x");
    setLine(join(d, "src/a.txt"), 2, "2");
    git(d, "commit", "-qam", "revert");
    const out = await finishFork(ctx, r, f.id, "merge");
    expect(out.fork.state).toBe("closed");
    expect(out.fork.lanes[0]!.outcome).toBe("unchanged");
    expect(git(r, "status", "--porcelain")).toBe("");

    const r2 = repo();
    const f2 = await createFork(ctx, req(r2, ["dev-a"]));
    setLine(join(dirOf(r2, f2.id, "dev-a"), "src/a.txt"), 1, "SAME");
    setLine(join(r2, "src/a.txt"), 1, "SAME");
    const out2 = await finishFork(ctx, r2, f2.id, "merge");
    expect(out2.fork.state).toBe("closed");
    expect(out2.note).toContain("already had");
    expect(readFileSync(join(r2, "src/a.txt"), "utf8")).toBe("SAME\n2\n3\n");

    const r3 = repo();
    const f3 = await createFork(ctx, req(r3, ["dev-a"]));
    const d3 = dirOf(r3, f3.id, "dev-a");
    writeFileSync(join(d3, "src/z.txt"), "z\n");
    git(d3, "add", "-A");
    git(d3, "commit", "-qm", "z");
    git(d3, "rm", "-q", "src/z.txt");
    git(d3, "commit", "-qm", "unz");
    const out3 = await finishFork(ctx, r3, f3.id, "keep");
    expect(out3.fork.lanes[0]!.outcome).toBe("unchanged");
    expect(parBranches(r3)).toBe("");
  });

  test("S2 diff.noprefix, color.diff=always, diff.external and apply.whitespace=error don't break the merge", async () => {
    const r = repo();
    for (const [k, v] of [["diff.noprefix", "true"], ["color.diff", "always"], ["color.ui", "always"], ["diff.external", "false"], ["apply.whitespace", "error"]] as const) git(r, "config", k, v);
    const f = await createFork(ctx, req(r, ["dev-a"]));
    setLine(join(dirOf(r, f.id, "dev-a"), "src/a.txt"), 2, "X   ");
    const out = await finishFork(ctx, r, f.id, "merge");
    expect(out.fork.lanes[0]!.outcome).toBe("merged");
    expect(readFileSync(join(r, "src/a.txt"), "utf8")).toBe("1\nX   \n3\n");
  });

  test("S3 two forks into one host (Main and a shared thread): the host stays blocked until both finishes end; no fork starts and no second merge runs mid-merge", async () => {
    const r = repo();
    const other = await createThread(ctx, r, "Other", false);
    const third = await createThread(ctx, r, "Third", false);
    const f1 = await createFork(ctx, req(r, ["dev-a"]));
    const f2 = await createFork(ctx, req(r, ["dev-a"], { thread: other.id }));
    setLine(join(dirOf(r, f1.id, "dev-a"), "src/a.txt"), 1, "A1");
    let release!: () => void;
    let calls = 0;
    forkTestHooks.beforeApply = () => (++calls === 1 ? new Promise<void>((ok) => (release = ok)) : undefined);
    const first = finishFork(ctx, r, f1.id, "merge");
    await Bun.sleep(300);
    // another fork into the same host can't start while it is being merged into, nor a second merge run
    expect(await createFork(ctx, req(r, ["dev-a"], { thread: third.id })).catch((e) => (e as { status: number }).status)).toBe(409);
    expect(await finishFork(ctx, r, f2.id, "merge").catch((e) => (e as { status: number }).status)).toBe(409);
    // a second finish (discard) into the host ends while the first is still merging: the host stays blocked
    await finishFork(ctx, r, f2.id, "discard");
    expect(resolveTurn({ path: r, prompt: "x", thread: third.id }, ctx)).toMatchObject({ status: 409 });
    release();
    expect((await first).fork.lanes[0]!.outcome).toBe("merged");
    expect(resolveTurn({ path: r, prompt: "x", thread: third.id }, ctx)).not.toHaveProperty("status");
  });

  test("S5 a subfolder project: files are project-relative; files outside the project are listed apart", async () => {
    const r = repo();
    mkdirSync(join(r, "app"));
    writeFileSync(join(r, "app/x.txt"), "x\n");
    git(r, "add", "-A");
    git(r, "commit", "-qm", "app");
    const app = join(r, "app");
    const f = await createFork(ctx, req(app, ["dev-a"]));
    const d = dirOf(app, f.id, "dev-a");
    writeFileSync(join(d, "../lib.txt"), "lib\n");
    writeFileSync(join(d, "x.txt"), "X\n");
    const out = await finishFork(ctx, app, f.id, "merge");
    expect(out.fork.lanes[0]).toMatchObject({ outcome: "merged", files: ["x.txt"], outside: ["lib.txt"] });
    expect(out.note).toBe("Also changed outside this project's folder: lib.txt");
  });

  test("S6 a lane copy that isn't a worktree any more: discard still closes; merge loses it with a note and merges the rest", async () => {
    const r = repo();
    const f = await createFork(ctx, req(r, ["dev-a"]));
    rmSync(join(dirOf(r, f.id, "dev-a"), ".git"), { force: true });
    const out = await finishFork(ctx, r, f.id, "discard");
    expect(out.fork.state).toBe("closed");
    expect(out.fork.lanes[0]!.outcome).toBe("discarded");
    expect(parBranches(r)).toBe("");

    const r2 = repo();
    const f2 = await createFork(ctx, req(r2, ["dev-a", "dev-b"]));
    const da = dirOf(r2, f2.id, "dev-a");
    setLine(join(dirOf(r2, f2.id, "dev-b"), "src/a.txt"), 1, "B1");
    rmSync(join(da, ".git"), { force: true });
    const out2 = await finishFork(ctx, r2, f2.id, "merge");
    expect(out2.fork.state).toBe("closed");
    expect(out2.fork.lanes.map((l) => l.outcome)).toEqual(["lost", "merged"]);
    expect(out2.note).toContain("couldn't be read");
    expect(readFileSync(join(r2, "src/a.txt"), "utf8")).toBe("B1\n2\n3\n");
  });

  test("SF1 a healthy copy that fails to read: 409, nothing changed, the copy and fork stay for a retry", async () => {
    const r = repo();
    const f = await createFork(ctx, req(r, ["dev-a"]));
    const d = dirOf(r, f.id, "dev-a");
    writeFileSync(join(d, "src/work.txt"), "work\n");
    forkTestHooks.beforeCapture = () => {
      throw new Error("disk full");
    };
    try {
      await expect(finishFork(ctx, r, f.id, "keep")).rejects.toMatchObject({ status: 409 });
    } finally {
      forkTestHooks.beforeCapture = undefined;
    }
    expect(readFileSync(join(d, "src/work.txt"), "utf8")).toBe("work\n");
    const out = await finishFork(ctx, r, f.id, "merge");
    expect(out.fork.lanes[0]).toMatchObject({ outcome: "merged", files: ["src/work.txt"] });
  });

  test("SF2 a copy whose .git file is gone is removed at finish and git forgets it", async () => {
    const r = repo();
    const f = await createFork(ctx, req(r, ["dev-a"]));
    const d = dirOf(r, f.id, "dev-a");
    rmSync(join(d, ".git"), { force: true });
    await finishFork(ctx, r, f.id, "discard");
    expect(existsSync(d)).toBe(false);
    expect(git(r, "worktree", "list")).not.toContain(f.id.slice(0, 6));
  });

  test("N1 a non-HTTP failure in a fork route is a 500 with a short message (no absolute path)", async () => {
    const r = repo();
    const blocker = join(tmp, `blocker-${++n}`);
    writeFileSync(blocker, "a file where the threads folder goes");
    const res = await threadsRequest("/fork", "POST", new URLSearchParams(), "application/json", { path: r, group: "build", lanes: [{ lane: "dev-a" }] }, { ...ctx, threadsRoot: join(blocker, "sub") });
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain(tmp);
  });

  test("N2 sweep removes a half-made fork's copy (no record, branch at its base, nothing changed) and its branch; a copy with work stays", async () => {
    const r = repo();
    const f = await createFork(ctx, req(r, ["dev-a", "dev-b"]));
    const da = dirOf(r, f.id, "dev-a");
    const db = dirOf(r, f.id, "dev-b");
    writeFileSync(join(db, "src/work.txt"), "work\n");
    // a crash before the record was written: no record names this fork
    editRecords((forks) => forks.filter((x) => x.id !== f.id));
    await sweepForks(ctx);
    expect(existsSync(da)).toBe(false);
    expect(parBranches(r).replace(/^[+* ]+/, "")).toBe(`pervidere/par-${f.id.slice(0, 6)}-dev-b`);
    expect(readFileSync(join(db, "src/work.txt"), "utf8")).toBe("work\n");
  });

  test("N3 discard spares a branch set by hand to a commit not built on the step's base", async () => {
    const r = repo();
    const f = await createFork(ctx, req(r, ["dev-a"]));
    const d = dirOf(r, f.id, "dev-a");
    // an unrelated history, checked out in the copy by hand
    git(d, "checkout", "-q", "--orphan", "tmp-orphan");
    git(d, "commit", "-qm", "unrelated", "--allow-empty");
    const orphan = git(d, "rev-parse", "HEAD");
    git(d, "checkout", "-q", "-B", `pervidere/par-${f.id.slice(0, 6)}-dev-a`, orphan);
    const out = await finishFork(ctx, r, f.id, "discard");
    expect(out.note).toContain("didn't make");
    expect(git(r, "rev-parse", `pervidere/par-${f.id.slice(0, 6)}-dev-a`)).toBe(orphan);
  });

  test("N5 a closed fork is listed for a day after it closed, whenever it was made", async () => {
    const r = repo();
    const f = await createFork(ctx, req(r, ["dev-a"]));
    editRecords((forks) => forks.map((x) => (x.id === f.id ? { ...x, createdAt: new Date(Date.now() - 3 * 86_400_000).toISOString() } : x)));
    await finishFork(ctx, r, f.id, "discard");
    const res = await threadsRequest("/forks", "GET", new URLSearchParams({ path: r }), "", undefined, ctx);
    expect((res.body as { forks: { id: string }[] }).forks.map((x) => x.id)).toContain(f.id);
  });
});
