import { describe, expect, test } from "bun:test";
import type { LoopEdge, LoopGraph, LoopNode } from "@pervidere/schema";
import { threadHooks, useAgent } from "../src/lib/agent.ts";
import { laneActivity, laneStatus, runGraph, useLoop } from "../src/lib/agentLoop.ts";
import { discardText, mergeClause, mergeWord } from "../src/lib/forks.ts";
import { endText, graphNext, loopVersion, mergeLine, nodeAria, outcomeOf, stepPrompt, validateLoop, type PromptCtx, type StepResult } from "../src/lib/loopGraph.ts";

/** Parallel writers in the viewer: validation, the engine's conflict rule, prompts, words, and the runner's fork calls (F3, F4). */
const node = (id: string, extra: object): LoopNode => ({ id, label: id, x: 0, y: 0, ...extra }) as LoopNode;
const edge = (id: string, from: string, to: string, when: LoopEdge["when"] = "always"): LoopEdge => ({ id, from, to, when });
const graph = (extra: Partial<LoopGraph> = {}, writer: object = { tree: true }): LoopGraph => ({
  version: 3,
  name: "t",
  max: 5,
  layout: "LR",
  start: "dev",
  handoff: ".handoff",
  nodes: [node("dev", { kind: "agent", agent: "", instructions: "" }), node("g", { kind: "parallel", join: "all" }), node("a", { kind: "agent", agent: "", instructions: "", group: "g", ...writer }), node("b", { kind: "agent", agent: "", instructions: "", group: "g", ...writer }), node("after", { kind: "agent", agent: "", instructions: "" }), node("end", { kind: "end" })],
  edges: [edge("e1", "dev", "g"), edge("e2", "g", "after"), edge("e3", "after", "end")],
  ...extra,
});
const ctx: PromptCtx = { visit: 1, task: "task", taken: {}, notes: [], written: [], changed: [] };

describe("validation and version (F3.1, F5.1)", () => {
  test("a writer is valid; tree outside a group or with readOnly is an error; the P2 text names the third way", () => {
    expect(validateLoop(graph()).filter((p) => p.level === "error")).toEqual([]);
    const outside = graph({ nodes: graph().nodes.map((n) => (n.id === "dev" ? { ...n, tree: true } : n)) as LoopNode[] });
    expect(validateLoop(outside).some((p) => p.message === "Only a step inside a parallel group edits its own copy.")).toBe(true);
    expect(validateLoop(graph({}, { tree: true, readOnly: true })).some((p) => p.message === "A read-only step can't edit its own copy.")).toBe(true);
    expect(validateLoop(graph({}, {})).some((p) => p.message === "A parallel step can't edit project files: make it read only, give it a file to write, or let it edit its own copy.")).toBe(true);
    expect(loopVersion(graph())).toBe(3);
    expect(loopVersion(graph({}, { readOnly: true }))).toBe(2);
  });
  test("F5.3 nodeAria says edits its own copy; the group says who is merged", () => {
    const g = graph({}, { tree: true, writes: "a.md" });
    expect(nodeAria(g, g.nodes[2]!)).toBe("Step a, role Default, in parallel group g, edits its own copy, writes a.md.");
    expect(nodeAria(g, g.nodes[1]!)).toContain("2 edit their own copy and are merged in order.");
  });
});

describe("the engine (F3.4, F3.7)", () => {
  const r = (conflict?: boolean, verdicts?: ("pass" | "fail")[]): StepResult => ({ kind: "parallel", branches: [{ id: "a", ok: true, ...(verdicts ? { verdict: verdicts[0] } : {}) }, { id: "b", ok: true, ...(verdicts ? { verdict: verdicts[1] } : {}) }], ...(conflict ? { conflict: { id: "b", with: "a", files: 1 } } : {}) });
  const state = { at: "g", visits: { g: 1, a: 1, b: 1, dev: 1 }, taken: {} };
  test("a conflict fails the group; no fail connection → the run ends with the spec's text", () => {
    const g = graph();
    expect(outcomeOf(g, "g", r(true))).toBe("fail");
    const end = graphNext(g, state, r(true));
    expect(end).toMatchObject({ kind: "end", reason: "conflict", branch: "b" });
    expect(endText(g, state, end as Extract<ReturnType<typeof graphNext>, { kind: "end" }>)).toBe('Flow stopped: "b" conflicts with a in 1 file');
    expect(graphNext(g, state, r(false))).toMatchObject({ kind: "run", node: "after" });
  });
  test("with a fail connection a conflict goes there; verdicts: all pass + conflict → fail, a fail + clean → fail", () => {
    const g = graph({ nodes: [...graph().nodes, node("resolve", { kind: "agent", agent: "", instructions: "" })], edges: [edge("e1", "dev", "g"), edge("e2", "g", "after", "pass"), edge("e4", "g", "resolve", "fail"), edge("e3", "after", "end")] });
    expect(graphNext(g, state, r(true))).toMatchObject({ kind: "run", node: "resolve" });
    expect(outcomeOf(g, "g", r(true, ["pass", "pass"]))).toBe("fail");
    expect(outcomeOf(g, "g", r(false, ["pass", "fail"]))).toBe("fail");
    expect(outcomeOf(g, "g", r(false, ["pass", "pass"]))).toBe("pass");
  });
});

describe("a group whose only 'fails' connection is the merge's (D13)", () => {
  test("no verdict asked; a clean merge takes 'always', a conflict takes 'fails'", () => {
    const g = graph({ nodes: [...graph().nodes, node("resolve", { kind: "agent", agent: "", instructions: "" })], edges: [edge("e1", "dev", "g"), edge("e2", "g", "after"), edge("e4", "g", "resolve", "fail"), edge("e3", "after", "end")] });
    const state = { at: "g", visits: { g: 1, a: 1, b: 1, dev: 1 }, taken: {} };
    const r = (conflict: boolean): StepResult => ({ kind: "parallel", branches: [{ id: "a", ok: true }, { id: "b", ok: true }], ...(conflict ? { conflict: { id: "b", with: "a", files: 1 } } : {}) });
    expect(graphNext(g, state, r(false))).toMatchObject({ kind: "run", node: "after" });
    expect(graphNext(g, state, r(true))).toMatchObject({ kind: "run", node: "resolve" });
    expect(stepPrompt(g, g.nodes[2] as Extract<LoopNode, { kind: "agent" }>, ctx)).not.toContain("VERDICT");
  });
});

describe("prompts (F3.5, F3.3, A4)", () => {
  test("a writer is told about its copy, not 'Change no project file'; a handoff-only sibling as before", () => {
    const g = graph({}, { tree: true });
    const p = stepPrompt(g, g.nodes[2] as Extract<LoopNode, { kind: "agent" }>, ctx);
    expect(p).toContain("your own copy of the project");
    expect(p).not.toContain("Change no project file");
    const h = graph({}, { writes: "x-{round}.md" });
    expect(stepPrompt(h, h.nodes[2] as Extract<LoopNode, { kind: "agent" }>, ctx)).toContain("Change no project file; write only in .handoff/x-1.md.");
  });
  test("the step after the group hears each writer's merge, a conflict with its branch and base (never ...HEAD)", () => {
    const g = graph();
    const prev: PromptCtx["prev"] = {
      label: "g",
      kind: "parallel",
      outcome: "finished",
      branches: [
        { label: "a", outcome: "finished", text: "ok", merge: { outcome: "merged", files: 2 } },
        { label: "b", outcome: "finished", text: "ok", merge: { outcome: "conflict", files: 1, conflicts: ["src/x.ts"], with: "a", branch: "pervidere/par-abc123-b", base: "0123456789ab" } },
      ],
    };
    const p = stepPrompt(g, g.nodes[4] as Extract<LoopNode, { kind: "agent" }>, { ...ctx, prev });
    expect(p).toContain('"a" (finished): merged (2 files).');
    expect(p).toContain("conflicted in src/x.ts with a: its work is on branch pervidere/par-abc123-b: see git diff 0123456789ab pervidere/par-abc123-b (not ...HEAD");
    expect(mergeLine({ outcome: "unchanged", files: 0 })).toBe("no changes.");
  });
});

describe("words (D5, D7, D9, D10)", () => {
  test("merge words and colours, the closing clause, the discard question", () => {
    expect(mergeWord({ outcome: "merged", files: ["a", "b", "c"] })).toEqual({ word: "merged 3 files", color: "diff.added.fg" });
    expect(mergeWord({ outcome: "conflict", conflicts: ["a"] })).toEqual({ word: "Conflict in 1 file", color: "diff.changed.fg" });
    expect(mergeWord({ outcome: "kept" })?.word).toBe("kept on its branch");
    expect(mergeWord({ outcome: "lost" })?.word).toBe("its copy is gone");
    expect(mergeWord({})).toBeUndefined();
    expect(mergeClause([{ outcome: "merged" }, { outcome: "unchanged" }])).toBe("merged");
    expect(mergeClause([{ outcome: "unchanged" }])).toBe("no changes");
    expect(mergeClause([{ outcome: "merged" }, { outcome: "conflict" }])).toBe("1 of 2 not merged");
    expect(discardText([{ lane: "a", label: "developer-a", branch: "pervidere/par-x-a" }, { lane: "b", branch: "pervidere/par-x-b" }])).toEqual({ title: "Discard the changes of 2 steps?", body: "Their copies are removed and the branches pervidere/par-x-a and pervidere/par-x-b are deleted, including any commits on them. The files they changed are lost." });
    expect(discardText([{ lane: "a", label: "developer-a", branch: "pervidere/par-x-a" }]).title).toBe("Discard the changes of developer-a?");
    expect(laneStatus({ items: [], draft: "", state: "queued", label: "a", preparing: true }).word).toBe("Getting ready");
    expect(laneActivity({ items: [], draft: "", state: "queued", label: "a", preparing: true })).toBe("making its own copy");
  });
});

/** runGraph with two writers: the fork routes and lanes faked; what the runner asked for, and what it shows. */
async function runWriters(o: { finish?: (body: Record<string, unknown>) => Response; laneBody?: () => Response; fork?: () => Response; withFail?: boolean }) {
  const realFetch = globalThis.fetch;
  const real = { key: threadHooks.key, update: threadHooks.update, send: useAgent.getState().send };
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const fork = { id: "fork1234", rootDir: "/pr", thread: "main", group: "g", createdAt: "", base: "0123456789abcdef", state: "open", lanes: [{ lane: "a", branch: "pervidere/par-fork12-a", carry: "all" }, { lane: "b", branch: "pervidere/par-fork12-b", carry: "all" }] };
  const stream = (events: object[]) => new Response(events.map((e) => `${JSON.stringify(e)}\n`).join(""));
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    calls.push({ url, body });
    if (url === "/api/threads/fork") return o.fork?.() ?? new Response(JSON.stringify({ ...fork, skipped: 0 }));
    if (url === "/api/threads/fork/finish") return o.finish?.(body) ?? new Response(JSON.stringify({ ok: true, fork: { ...fork, state: "closed", lanes: fork.lanes.map((l) => ({ ...l, outcome: "merged", files: [`src/${l.lane}.ts`] })) } }));
    if (url === "/api/agent") return o.laneBody?.() ?? stream([{ type: "file", path: `src/${body.lane}.ts`, absPath: "/x", tool: "Edit" }, { type: "text", text: "ok" }, { type: "result", ok: true, text: "ok", costUsd: 0 }, { type: "done" }]);
    if (url === "/api/agent/stop") return new Response(JSON.stringify({ stopped: true }));
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  threadHooks.key = () => ({ root: "/pr", thread: "main" });
  real.update("/pr", "main", () => ({ items: [], lanes: {}, running: false, changed: [] }));
  useAgent.setState({ send: async () => ({ ok: true, stopped: false, lastText: "done" }) });
  useLoop.setState({ running: false, stopRequested: false });
  const g = o.withFail ? graph({ nodes: [...graph().nodes, node("resolve", { kind: "agent", agent: "", instructions: "" })], edges: [edge("e1", "dev", "g"), edge("e2", "g", "after", "pass"), edge("e4", "g", "resolve", "fail"), edge("e3", "after", "end"), edge("e5", "resolve", "end")] }) : graph();
  try {
    await runGraph(g, "task");
    const st = threadHooks.get("/pr", "main");
    const lane = (id: string) => Object.entries(st.lanes ?? {}).find(([k]) => k.endsWith(`/${id}`))?.[1];
    return { st, lane, calls, items: st.items };
  } finally {
    globalThis.fetch = realFetch;
    threadHooks.key = real.key;
    threadHooks.update = real.update;
    useAgent.setState({ send: real.send });
  }
}

describe("the runner (F3.11, A9)", () => {
  test("one fork per visit, writers sent with it (no scope), one merge; writer edits reach only the row count, merged files reach changed", async () => {
    const { calls, lane, st, items } = await runWriters({});
    expect(calls.filter((c) => c.url === "/api/threads/fork")).toHaveLength(1);
    expect(calls.filter((c) => c.url === "/api/threads/fork")[0]!.body).toMatchObject({ path: "/pr", group: "g", loop: "t", lanes: [{ lane: "a" }, { lane: "b" }] });
    const lanes = calls.filter((c) => c.url === "/api/agent" && c.body.lane);
    expect(lanes.map((c) => [c.body.lane, c.body.fork, c.body.scope])).toEqual([
      ["a", "fork1234", undefined],
      ["b", "fork1234", undefined],
    ]);
    expect(calls.filter((c) => c.url === "/api/threads/fork/finish").map((c) => c.body.action)).toEqual(["merge"]);
    expect(lane("a")).toMatchObject({ copyFiles: 1, merge: { outcome: "merged", files: ["src/a.ts"] } });
    expect(st.changed).toEqual(["src/a.ts", "src/b.ts"]);
    expect(items.some((it) => it.kind === "loop" && it.close && it.detail === "done · merged")).toBe(true);
  });

  test("a stopped branch: no finish call, the block keeps its fork with the reason", async () => {
    const { calls, items } = await runWriters({ laneBody: () => new Response(`${JSON.stringify({ type: "cancelled" })}\n${JSON.stringify({ type: "done" })}\n`) });
    expect(calls.some((c) => c.url === "/api/threads/fork/finish")).toBe(false);
    const block = items.find((it) => it.kind === "parallel") as { fork?: string; forkReason?: string };
    expect(block.fork).toBe("fork1234");
    expect(block.forkReason).toBe("The flow stopped before they were merged.");
  });

  test("F3.9 a refused fork ends the run before any branch starts", async () => {
    const { calls, items } = await runWriters({ fork: () => new Response(JSON.stringify({ error: "parallel steps that edit need a git repository with a commit" }), { status: 400 }) });
    expect(calls.some((c) => c.url === "/api/agent" && c.body.lane)).toBe(false);
    expect((items.at(-1) as { detail?: string }).detail).toBe("Flow stopped: parallel steps that edit need a git repository with a commit");
  });

  test("F3.3/F3.4 a conflict: with a fail connection the resolver runs (its prompt names the branch and base); without, the run ends and says where the work is", async () => {
    const conflict = () => new Response(JSON.stringify({ ok: true, fork: { id: "fork1234", rootDir: "/pr", thread: "main", group: "g", createdAt: "", base: "0123456789abcdef", state: "closed", lanes: [{ lane: "a", branch: "pervidere/par-fork12-a", carry: "all", outcome: "merged", files: ["x"] }, { lane: "b", branch: "pervidere/par-fork12-b", carry: "all", outcome: "conflict", conflicts: ["x"], with: "a" }] } }));
    const sent: string[] = [];
    const realSend = useAgent.getState().send;
    const withFail = await (async () => {
      const r = runWriters({ finish: conflict, withFail: true });
      useAgent.setState({ send: async (text: string) => (sent.push(text), { ok: true, stopped: false, lastText: "done" }) });
      return r;
    })();
    useAgent.setState({ send: realSend });
    expect(withFail.lane("b")?.merge?.outcome).toBe("conflict");
    expect(sent.some((t) => t.includes('step "resolve"') && t.includes("pervidere/par-fork12-b") && t.includes("git diff 0123456789ab pervidere/par-fork12-b"))).toBe(true);
    const without = await runWriters({ finish: conflict });
    const texts = without.items.flatMap((it) => (it.kind === "loop" ? [it.detail ?? ""] : it.kind === "note" ? [it.text] : []));
    expect(texts).toContain('Flow stopped: "b" conflicts with a in 1 file');
    expect(texts).toContain("Its work is kept on branch pervidere/par-fork12-b. The other steps' changes are in the project.");
  });

  test("a refused merge leaves the fork open with the server's text and stops the run", async () => {
    const { items } = await runWriters({ finish: () => new Response(JSON.stringify({ error: "The project changed while merging: try again" }), { status: 409 }) });
    const block = items.find((it) => it.kind === "parallel") as { forkReason?: string };
    expect(block.forkReason).toBe("The project changed while merging: try again");
    expect((items.at(-1) as { detail?: string }).detail).toBe("Flow stopped: The project changed while merging: try again");
  });
});
