import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { agentRunning, agentStatus, laneLine, parseAgentRequest, resolveTurn, runAgent, scopeDenial, scopeHook, scopesOverlap, stopAgent, threadRunning, type AgentEvent, type AgentRequest } from "../src/agent.ts";
import { createThread, isInside, type ThreadsCtx } from "../src/threads.ts";

/** F2: lanes (several turns of one thread in its folder, none a project writer) and the scope rule. */
const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env }).trim();
let tmp: string;
let ctx: ThreadsCtx;
let n = 0;
function repo(): string {
  const r = join(tmp, `r${++n}`);
  mkdirSync(join(r, "src"), { recursive: true });
  git(r, "init", "-q", "-b", "main");
  writeFileSync(join(r, "src/a.ts"), "a\n");
  git(r, "add", "-A");
  git(r, "commit", "-qm", "init");
  return r;
}
const running: Promise<AgentEvent[]>[] = [];
/** Starts a turn; its events once it's done. */
function start(req: AgentRequest, extra: Partial<Parameters<typeof runAgent>[2]> = {}): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  const p = runAgent(req, (e) => out.push(e), { watch: false, threads: ctx, ...extra }).then(() => out);
  running.push(p);
  return p;
}
const texts = (ev: AgentEvent[]) => ev.flatMap((e) => (e.type === "text" ? [e.text] : e.type === "error" ? [`error: ${e.message}`] : []));
const tick = () => new Promise((r) => setTimeout(r, 30));

beforeAll(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-lanes-")));
  ctx = { threadsRoot: join(tmp, "threads"), dataDir: join(tmp, "data"), running: threadRunning, workingIn: (d) => !!agentRunning(d) };
  process.env.PERVIDERE_FAKE_AGENT = "1";
});
afterEach(async () => {
  stopAgent();
  await Promise.all(running.splice(0));
});
afterAll(() => {
  delete process.env.PERVIDERE_FAKE_AGENT;
  rmSync(tmp, { recursive: true, force: true });
});

describe("lanes: requests (F2.2)", () => {
  test("lane and scope are checked as they are read", () => {
    const base = { path: "/p", prompt: "x" };
    expect(parseAgentRequest({ ...base, lane: "pm-review", scope: ".handoff/r.md" })).toMatchObject({ lane: "pm-review", scope: ".handoff/r.md" });
    for (const lane of ["A b", "-x", "", 3, "a".repeat(33)]) expect(parseAgentRequest({ ...base, lane })).toHaveProperty("error");
    for (const scope of ["../x", ".git/x", "/abs", "node_modules/x", ".claude/x", "a//b", 1]) expect(parseAgentRequest({ ...base, lane: "a", scope })).toHaveProperty("error");
  });
  test("L1: a lane is read only or scoped; a scope needs a lane", () => {
    const r = repo();
    expect(resolveTurn({ path: r, prompt: "x", lane: "a", mode: "edit" }, ctx)).toMatchObject({ status: 400 });
    expect(resolveTurn({ path: r, prompt: "x", lane: "a" }, ctx)).toMatchObject({ status: 400 });
    expect(resolveTurn({ path: r, prompt: "x", scope: ".handoff/a.md" }, ctx)).toMatchObject({ status: 400, error: "scope needs a lane" });
    expect(resolveTurn({ path: r, prompt: "x", lane: "a", mode: "ask" }, ctx)).toMatchObject({ lane: "a", thread: "main" });
    expect(resolveTurn({ path: r, prompt: "x", lane: "a", mode: "bypass", scope: ".handoff/a.md" }, ctx)).toMatchObject({ lane: "a", scope: ".handoff/a.md" });
  });
});

describe("lanes: running together (F2.1, F2.3, F2.4, F2.6, F2.10)", () => {
  test("F2.1 two lanes of one thread run in one folder, listed with their lanes", async () => {
    const r = repo();
    const a = start({ path: r, prompt: "[[sleep 300]] [[barrier 2 3000]]", lane: "a", mode: "ask" });
    const b = start({ path: r, prompt: "[[sleep 300]] [[barrier 2 3000]]", lane: "b", mode: "ask" });
    await tick();
    expect(agentStatus().running).toEqual(expect.arrayContaining([{ root: r, thread: "main", lane: "a" }, { root: r, thread: "main", lane: "b" }]));
    expect(threadRunning(r, "main")).toBe(true);
    expect(texts(await a)).toContain("fake-barrier met 2");
    expect(texts(await b)).toContain("fake-barrier met 2");
    expect(threadRunning(r, "main")).toBe(false);
  });

  test("F2.3 what a running lane refuses", async () => {
    const r = repo();
    const t = await createThread(ctx, r, "Other", false);
    const a = start({ path: r, prompt: "[[sleep 5000]]", lane: "a", mode: "ask" });
    await tick();
    expect(resolveTurn({ path: r, prompt: "x" }, ctx)).toEqual({ status: 409, error: "This thread is already working: stop it first" });
    expect(resolveTurn({ path: r, prompt: "x", lane: "a", mode: "ask" }, ctx)).toMatchObject({ status: 409 });
    expect(resolveTurn({ path: r, prompt: "x", thread: t.id, lane: "b", mode: "ask" }, ctx)).toMatchObject({ status: 409, error: expect.stringContaining("Claude is already working in") });
    expect(resolveTurn({ path: r, prompt: "x", thread: t.id }, ctx)).toMatchObject({ status: 409, error: expect.stringContaining("Claude is already working in") });
    expect(resolveTurn({ path: join(r, "src"), prompt: "x", lane: "b", mode: "ask" }, ctx)).toMatchObject({ status: 409, error: expect.stringContaining("Claude is already working in") });
    stopAgent({ path: r });
    expect((await a).map((e) => e.type)).toContain("cancelled");
    // an ordinary turn running: a lane of its thread is refused
    const o = start({ path: r, prompt: "[[sleep 5000]]" });
    await tick();
    expect(resolveTurn({ path: r, prompt: "x", lane: "a", mode: "ask" }, ctx)).toEqual({ status: 409, error: "This thread is already working: stop it first" });
    stopAgent({ path: r });
    await o;
  });

  test("F2.4 a fourth turn while three run: 429 with today's text", async () => {
    const r = repo();
    const all = ["a", "b", "c"].map((lane) => start({ path: r, prompt: "[[sleep 5000]]", lane, mode: "ask" }));
    await tick();
    expect(resolveTurn({ path: r, prompt: "x", lane: "d", mode: "ask" }, ctx)).toEqual({ status: 429, error: "3 threads are working: wait for one or stop it" });
    stopAgent({ path: r });
    await Promise.all(all);
  });

  test("F2.6 stopping the thread stops every lane", async () => {
    const r = repo();
    const all = ["a", "b"].map((lane) => start({ path: r, prompt: "[[sleep 8000]]", lane, mode: "ask" }));
    await tick();
    expect(stopAgent({ path: r, thread: "main" })).toBe(true);
    for (const ev of await Promise.all(all)) expect(ev.map((e) => e.type).slice(-2)).toEqual(["cancelled", "done"]);
    expect(agentStatus().running).toEqual([]);
  });

  test("F2.10 overlapping scopes of one thread are refused (A3)", async () => {
    const r = repo();
    const a = start({ path: r, prompt: "[[sleep 5000]]", lane: "a", mode: "edit", scope: "src" });
    await tick();
    expect(resolveTurn({ path: r, prompt: "x", lane: "b", mode: "edit", scope: "src/a.ts" }, ctx)).toEqual({ status: 409, error: "Another step of this thread writes there" });
    expect(resolveTurn({ path: r, prompt: "x", lane: "b", mode: "edit", scope: "src" }, ctx)).toMatchObject({ status: 409 });
    expect(resolveTurn({ path: r, prompt: "x", lane: "b", mode: "edit", scope: "docs/b.md" }, ctx)).toMatchObject({ lane: "b" });
    expect(scopesOverlap(".handoff/a.md", ".handoff/a.md.bak")).toBe(false);
    expect(scopesOverlap(".handoff", ".handoff/a.md")).toBe(true);
    stopAgent({ path: r });
    await a;
  });
});

describe("lanes: the scope (F2.5, F2.7, A1, A2)", () => {
  test("F2.5 the scope rule: in scope, out of scope, traversal, a link, outside the folder", () => {
    const r = repo();
    mkdirSync(join(r, ".handoff/x"), { recursive: true });
    symlinkSync("../../src", join(r, ".handoff/x/link"));
    const s = ".handoff/x";
    const edit = (p: unknown, tool = "Edit") => scopeDenial(r, s, tool, { file_path: p });
    expect(edit(join(r, ".handoff/x/r.md"))).toBeUndefined();
    expect(edit(".handoff/x/r.md")).toBeUndefined(); // relative: against the turn's folder
    expect(edit(join(r, "src/a.ts"))).toBe("This step may only write .handoff/x");
    expect(edit(join(r, ".handoff/x/../../src/a.ts"))).toBe("This step may only write .handoff/x");
    expect(edit(join(r, ".handoff/x/link/a.ts"))).toBe("This step may only write .handoff/x");
    expect(edit("/tmp/t.ts")).toBeUndefined();
    expect(scopeDenial(r, s, "Read", { file_path: join(r, "src/a.ts") })).toBeUndefined();
    // a file scope: that file only
    expect(scopeDenial(r, ".handoff/x/a.md", "Write", { file_path: join(r, ".handoff/x/a.md") })).toBeUndefined();
    expect(scopeDenial(r, ".handoff/x/a.md", "Write", { file_path: join(r, ".handoff/x/b.md") })).toBe("This step may only write .handoff/x/a.md");
    expect(scopeDenial(r, s, "NotebookEdit", { notebook_path: join(r, "n.ipynb") })).toBe("This step may only write .handoff/x");
  });

  test("B1 a folder whose name starts with '..' is inside the turn's folder (no fail-open)", () => {
    const r = repo();
    const s = ".handoff/x";
    const edit = (p: string) => scopeDenial(r, s, "Edit", { file_path: p });
    expect(edit(join(r, "..foo/x.ts"))).toBe("This step may only write .handoff/x");
    expect(edit(join(r, "..bar"))).toBe("This step may only write .handoff/x");
    expect(edit(join(r, "..", "outside.ts"))).toBeUndefined();
    expect(scopeDenial(r, "..h/a.md", "Write", { file_path: join(r, "..h/a.md") })).toBeUndefined();
    expect(isInside(r, join(r, "..x"))).toBe(true);
    expect(isInside(r, join(r, ".."))).toBe(false);
  });

  test("S3 case folding (macOS, Windows): a differently cased path is inside, scopes overlap", () => {
    const r = repo();
    expect(scopesOverlap(".handoff/A.md", ".handoff/a.md", true)).toBe(true);
    expect(scopesOverlap(".handoff/A.md", ".handoff/a.md", false)).toBe(false);
    const up = join(r.toUpperCase(), "SRC/a.ts");
    expect(scopeDenial(r, ".handoff/x", "Write", { file_path: up }, { fold: true })).toBe("This step may only write .handoff/x");
    expect(scopeDenial(r, ".handoff/x", "Write", { file_path: join(r, ".HANDOFF/X/r.md") }, { fold: true })).toBeUndefined();
    expect(scopeDenial(r, ".handoff/x", "Write", { file_path: up }, { fold: false })).toBeUndefined();
  });

  test.if(process.platform === "darwin")("S3 darwin: the real case-insensitive file system", () => {
    const r = repo();
    mkdirSync(join(r, ".handoff/x"), { recursive: true });
    expect(scopeDenial(r, ".handoff/x", "Write", { file_path: join(r, "SRC/A.ts") })).toBe("This step may only write .handoff/x");
    expect(scopeDenial(r, ".handoff/x", "Write", { file_path: join(r, ".HANDOFF/x/r.md") })).toBeUndefined();
  });

  test("S4 an isolated thread's scoped lane can't edit the main checkout by absolute path", async () => {
    const r = repo();
    const t = await createThread(ctx, r, "Iso2", true);
    const tree = t.tree!;
    expect(scopeDenial(tree, ".handoff/x", "Write", { file_path: join(r, "src/a.ts") }, { configRoot: r })).toBe("This step may only write .handoff/x");
    expect(scopeDenial(tree, ".handoff/x", "Write", { file_path: join(tree, ".handoff/x/a.md") }, { configRoot: r })).toBeUndefined();
    expect(scopeDenial(tree, ".handoff/x", "Write", { file_path: "/tmp/elsewhere.ts" }, { configRoot: r })).toBeUndefined();
    // a real turn registers the project as the second guarded folder (hook and canUseTool)
    let seen: Options | undefined;
    const q = ((p: { options: Options }) =>
      (async function* () {
        seen = p.options;
        yield { type: "result", subtype: "success", result: "ok", is_error: false, num_turns: 1, total_cost_usd: 0, duration_ms: 1, session_id: "s", uuid: "u" } as unknown as SDKMessage;
      })()) as never;
    await start({ path: r, prompt: "x", thread: t.id, lane: "a", mode: "bypass", scope: ".handoff/a.md" }, { query: q });
    const hook = seen!.hooks!.PreToolUse![0]!.hooks[0]!;
    const out = await hook({ hook_event_name: "PreToolUse", tool_name: "Write", tool_input: { file_path: join(r, "src/abs.ts") }, tool_use_id: "t", session_id: "s", transcript_path: "", cwd: tree } as never, "t", { signal: new AbortController().signal });
    expect(out).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny", permissionDecisionReason: "This step may only write .handoff/a.md" } });
    expect(await seen!.canUseTool!("Edit", { file_path: join(r, "src/a.ts") }, { signal: new AbortController().signal, toolUseID: "t" } as never)).toEqual({ behavior: "deny", message: "This step may only write .handoff/a.md" });
  });

  test("S4 end to end: the fake's [[write]] of an absolute path into the main checkout is denied by the hook", async () => {
    const r = repo();
    const t = await createThread(ctx, r, "Iso3", true);
    const ev = await start({ path: r, prompt: `[[write ${join(r, "src/abs.ts")}]] [[write ${join(t.tree!, ".handoff/a.md")}]]`, thread: t.id, lane: "a", mode: "bypass", scope: ".handoff/a.md" });
    expect(texts(ev)).toContain("fake-edit denied: This step may only write .handoff/a.md");
    expect(existsSync(join(r, "src/abs.ts"))).toBe(false);
    expect(existsSync(join(t.tree!, ".handoff/a.md"))).toBe(true);
    expect(git(r, "status", "--porcelain")).toBe("");
  });

  test("A2 fails closed: no path, a scope reached through a link, a dangling link", () => {
    const r = repo();
    for (const p of [undefined, "", 3, null]) expect(scopeDenial(r, ".handoff/a.md", "Edit", { file_path: p })).toBe("This step may only write .handoff/a.md");
    expect(scopeDenial(r, ".handoff/a.md", "Edit", null)).toBe("This step may only write .handoff/a.md");
    symlinkSync("src", join(r, ".handoff"));
    expect(scopeDenial(r, ".handoff/a.md", "Edit", { file_path: join(r, ".handoff/a.md") })).toBe("The handoff folder is a link: this step can't write");
    expect(scopeDenial(r, ".handoff/a.md", "Edit", { file_path: join(r, "src/b.ts") })).toBe("The handoff folder is a link: this step can't write");
    const r2 = repo();
    mkdirSync(join(r2, ".h"));
    symlinkSync("../src/new.ts", join(r2, ".h/a.md"));
    expect(scopeDenial(r2, ".h/a.md", "Edit", { file_path: join(r2, ".h/a.md") })).toBe("This step may only write .h/a.md");
  });

  test("Bug 4 a scope file that is itself a link says so, not that the folder is one", () => {
    const r = repo();
    mkdirSync(join(r, "lib"));
    writeFileSync(join(r, "lib/data.ts"), "export const d = 1;\n");
    mkdirSync(join(r, ".handoff/t"), { recursive: true });
    symlinkSync("../../lib/data.ts", join(r, ".handoff/t/b.md"));
    expect(scopeDenial(r, ".handoff/t/b.md", "Write", { file_path: join(r, ".handoff/t/b.md") })).toBe(".handoff/t/b.md is a link: this step can't write");
    expect(scopeDenial(r, ".handoff/t/b.md", "Write", { file_path: join(r, "lib/data.ts") })).toBe(".handoff/t/b.md is a link: this step can't write");
  });

  test("N1 a scope file that is a hard link (another name for a project file) is denied", () => {
    const r = repo();
    mkdirSync(join(r, ".handoff/t"), { recursive: true });
    linkSync(join(r, "src/a.ts"), join(r, ".handoff/t/h.md"));
    expect(scopeDenial(r, ".handoff/t/h.md", "Write", { file_path: join(r, ".handoff/t/h.md") })).toBe(".handoff/t/h.md has another name (a hard link): this step can't write");
    // an ordinary scope file that exists is still allowed
    writeFileSync(join(r, ".handoff/t/ok.md"), "x\n");
    expect(scopeDenial(r, ".handoff/t/ok.md", "Write", { file_path: join(r, ".handoff/t/ok.md") })).toBeUndefined();
  });

  test("A2 the hook: the tool checked inside, denies with the reason, never throws", async () => {
    const r = repo();
    const hook = scopeHook(r, ".handoff/a.md");
    const call = (tool: string, input: unknown) => hook({ hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: "t", session_id: "s", transcript_path: "", cwd: r } as never, "t", { signal: new AbortController().signal });
    expect(await call("Edit", { file_path: join(r, "src/a.ts") })).toEqual({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: "This step may only write .handoff/a.md" } });
    expect(await call("Bash", { command: "ls" })).toEqual({ continue: true });
    expect(await call("Write", { file_path: join(r, ".handoff/a.md") })).toEqual({ continue: true });
    const bad = { get file_path(): string {
      throw new Error("boom");
    } };
    expect(await call("Edit", bad)).toMatchObject({ hookSpecificOutput: { permissionDecision: "deny" } });
  });

  test("a scoped lane: hook registered fail-closed, canUseTool denies too, the prompt line, the fake's write denied", async () => {
    const r = repo();
    let seen: Options | undefined;
    const q = ((p: { options: Options }) =>
      (async function* () {
        seen = p.options;
        yield { type: "result", subtype: "success", result: "ok", is_error: false, num_turns: 1, total_cost_usd: 0, duration_ms: 1, session_id: "s", uuid: "u" } as unknown as SDKMessage;
      })()) as never;
    await start({ path: r, prompt: "x", lane: "a", mode: "default", scope: ".handoff/a.md" }, { query: q });
    const pre = seen!.hooks!.PreToolUse![0]!;
    expect(pre).toMatchObject({ onFailure: "block", timeout: 10 });
    expect(new RegExp(`^(${pre.matcher})$`).test("MultiEdit")).toBe(true);
    expect((seen!.systemPrompt as { append: string }).append).toContain(laneLine(".handoff/a.md"));
    expect(await seen!.canUseTool!("Edit", { file_path: join(r, "src/a.ts") }, { signal: new AbortController().signal, toolUseID: "t" } as never)).toEqual({ behavior: "deny", message: "This step may only write .handoff/a.md" });
    // through the fake agent's [[write]] (PreToolUse first)
    const ev = await start({ path: r, prompt: "[[write .handoff/a.md]] [[write src/x.ts]]", lane: "a", mode: "bypass", scope: ".handoff/a.md" });
    expect(texts(ev)).toContain("fake-edit denied: This step may only write .handoff/a.md");
    expect(existsSync(join(r, ".handoff/a.md"))).toBe(true);
    expect(existsSync(join(r, "src/x.ts"))).toBe(false);
  });

  test("F2.7 an isolated thread's lane runs in its tree, and the scope is judged there", async () => {
    const r = repo();
    const t = await createThread(ctx, r, "Iso", true);
    const ev = await start({ path: r, prompt: "[[where]] [[write .handoff/a.md]] [[write src/y.ts]]", thread: t.id, lane: "a", mode: "edit", scope: ".handoff/a.md" });
    expect(texts(ev).some((x) => x.startsWith("fake-where") && x.includes('"worktree":true'))).toBe(true);
    expect(existsSync(join(t.tree!, ".handoff/a.md"))).toBe(true);
    expect(existsSync(join(t.tree!, "src/y.ts"))).toBe(false);
    expect(existsSync(join(r, ".handoff/a.md"))).toBe(false);
  });

  test("A1 a Main lane given refresh and snapshotsDir takes no baseline and never refreshes", async () => {
    const r = repo();
    let refreshed = 0;
    const ev = await start({ path: r, prompt: "[[write .handoff/a.md]]", lane: "a", mode: "edit", scope: ".handoff/a.md", snapshot: "s.json" }, { refresh: async () => (refreshed++, { file: "s.json", ms: 0, nodeCount: 0, typed: false }) as never, snapshotsDir: join(tmp, "snaps") });
    expect(ev.some((e) => e.type === "baseline" || e.type === "refresh")).toBe(false);
    expect(refreshed).toBe(0);
    // an ordinary Main turn with the same options does refresh (control)
    const plain = await start({ path: r, prompt: "[[write src/z.ts]]", snapshot: "s.json" }, { refresh: async () => (refreshed++, { file: "s.json", ms: 0, nodeCount: 0, typed: false }) as never });
    expect(plain.some((e) => e.type === "refresh")).toBe(true);
  });
});
