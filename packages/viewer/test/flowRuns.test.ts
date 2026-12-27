import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import { type FlowSchedule, INSTALL_SCRIPT, type LoopGraph, type LoopNode, type ThreadRecord } from "@pervidere/schema";
import { flowEntries, runEntries } from "../src/components/flows/flowsMenu.tsx";
import { type AgentItem, threadHooks, useAgent } from "../src/lib/agent.ts";
import { answerCheckpoint, useLoop } from "../src/lib/agentLoop.ts";
import { useAssistants } from "../src/lib/assistants.ts";
import { type FlowRun, flowId, runNow, runsOf, runTiming, startRun, strikesOf, useFlowRuns } from "../src/lib/flowRuns.ts";
import { lookAtClock, startFlowTriggers, turnFlowOn, useFlowTriggers } from "../src/lib/flowTriggers.ts";
import { currentGraph, useLoopEditor } from "../src/lib/loopEditor.ts";
import { loopEntries, useLoopFiles } from "../src/lib/loopFiles.ts";
import { loopVersion, newLoop, startIds, validateLoop } from "../src/lib/loopGraph.ts";
import { useScripts } from "../src/lib/scripts.ts";
import { convOf, threadsWithState, useThreads } from "../src/lib/threads.ts";
import { useExplorer } from "../src/store.ts";

/* Flows that run outside the chat: by hand, on a schedule, in their own copy or the project's folder. */

const ROOT = "/fr";
const ev = (id: string, on: "commit" | "ticket" = "commit"): LoopNode => ({ id, kind: "event", on, label: id, x: 0, y: 0 });
const sch = (every: FlowSchedule, id = "s"): LoopNode => ({ id, kind: "event", on: "schedule", every, label: "Schedule", x: 0, y: 0 });
const agent = (id: string): LoopNode => ({ id, kind: "agent", label: id, agent: "", instructions: `do ${id}`, x: 0, y: 0 });
const human = (id: string): LoopNode => ({ id, kind: "human", label: id, instructions: "ok?", x: 0, y: 0 });
const chain = (...nodes: LoopNode[]): LoopGraph => ({ ...newLoop("notes"), start: nodes[0]!.id, nodes, edges: nodes.slice(1).map((n, i) => ({ id: `c${i}`, from: nodes[i]!.id, to: n.id, when: "always" as const })) });
const DAILY: FlowSchedule = { every: "day", at: "09:00" };

const real = { fetch: globalThis.fetch, key: threadHooks.key, send: useAgent.getState().send, load: useLoopFiles.getState().load, on: useAssistants.getState().on, notify: useExplorer.getState().notify };
const scripts = { load: useScripts.getState().load, info: useScripts.getState().info };
let sent: { text: string; thread?: string; engine?: string; model?: string; resume?: string | null }[];
let said: string[];
let posts: { url: string; body: Record<string, unknown> }[];
let kept: boolean;
/** The copy has no packages; what their install ends with. */
let needs = false;
let exit = 0;
let turn: () => Promise<{ ok: boolean; stopped: boolean }>;
let made = 0;
const until = async (f: () => boolean, ms = 6000) => {
  for (let i = 0; i < ms / 10 && !f(); i++) await new Promise((r) => setTimeout(r, 10));
  return f();
};
const runs = () => runsOf(ROOT);
const list = (g: LoopGraph) => useLoopFiles.setState({ root: ROOT, loops: [{ name: g.name, scope: "project", steps: 1, graph: g }], load: async () => {} });

beforeEach(() => {
  sent = [];
  said = [];
  posts = [];
  kept = false;
  needs = false;
  exit = 0;
  turn = async () => ({ ok: true, stopped: false });
  useFlowRuns.setState({ runs: {}, place: {}, asking: undefined, shown: undefined });
  useFlowTriggers.setState({ on: {}, times: {}, waiting: [] });
  useThreads.setState({ byProject: {}, shown: undefined });
  useLoop.setState({ running: false, stopRequested: false });
  useAssistants.setState({ on: ["claude"] });
  useExplorer.setState({ snapshot: { rootDir: ROOT, nodes: {}, edges: [] }, notify: (t: string) => void said.push(t) } as never);
  threadHooks.key = () => ({ root: ROOT, thread: "main" });
  globalThis.fetch = (async (u: string, o?: { body?: string }) => {
    const body = o?.body ? (JSON.parse(o.body) as Record<string, unknown>) : {};
    if (o?.body) posts.push({ url: u, body });
    if (u === "/api/threads") return Response.json({ id: `run${++made}`, rootDir: ROOT, title: body.title, createdAt: "", isolated: body.isolated, flow: true, ...(body.isolated ? { dir: `/copies/run${made}`, branch: `pervidere/notes-${made}`, base: "0" } : {}) } as ThreadRecord);
    if (u === "/api/threads/finish") return Response.json({ ok: true, ...(kept && body.action === "tidy" ? { kept: true } : {}) });
    if (u.startsWith("/api/git/setup")) return Response.json({ dir: body.path, kind: "thread", stack: [], ...(needs ? { install: { command: "bun install", done: false } } : {}) });
    if (u === "/api/scripts/run") return Response.json({ id: `s-${String(body.script)}`, dir: body.path, script: body.script, status: "running" });
    if (u.startsWith("/api/scripts/log")) return new Response(`${JSON.stringify({ type: "out", seq: 0, text: "said\n" })}\n${JSON.stringify({ type: "exit", run: { status: exit ? "failed" : "exited", exitCode: u.includes("install") ? exit : 0 } })}\n`);
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  useAgent.setState({ running: false, items: [], send: async (text: string, over: { target?: { thread: string }; engine?: string; model?: string; resume?: string | null }) => (sent.push({ text, thread: over.target?.thread, ...(over.engine === "claude" ? {} : { engine: over.engine, model: over.model, resume: over.resume }) }), { ...(await turn()), lastText: "done", sessionId: "flow" }) } as never);
});
afterEach(() => {
  globalThis.fetch = real.fetch;
  threadHooks.key = real.key;
  runTiming.tick = 5000;
  useLoopFiles.setState({ load: real.load, loops: undefined, root: undefined });
  useExplorer.setState({ snapshot: null, notify: real.notify } as never);
  useAssistants.setState({ on: real.on });
  useAgent.setState({ send: real.send, loopAt: undefined, loopRun: undefined, items: [] });
  useFlowTriggers.setState({ on: {}, times: {}, waiting: [] });
  useFlowRuns.setState({ runs: {}, place: {}, asking: undefined, shown: undefined });
  useThreads.setState({ byProject: {}, shown: undefined });
  useLoopEditor.setState({ open: undefined, current: undefined, drafts: {} });
});

describe("a run by hand", () => {
  test("IDE-17 it runs with nothing typed, in a conversation of its own that the panel's strip leaves out", async () => {
    const r = await startRun(ROOT, { ...chain(agent("a")), description: "Tidy the notes" }, "project", "project");
    expect(r).toMatchObject({ flow: "notes", why: "You ran it", byHand: true, state: "passed", where: "project" });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ thread: r!.id });
    expect(sent[0]!.text).toContain("The task:\nTidy the notes");
    expect(useAgent.getState().items).toEqual([]);
    expect(threadsWithState(ROOT).map((t) => t.rec.id)).not.toContain(r!.id);
    expect(threadsWithState(ROOT, true).map((t) => t.rec.id)).toContain(r!.id);
    expect(useExplorer.getState().pluginSpace?.view).toBe("flows");
  });
  test("IDE-30 with Codex or Gemini in use, its steps, roles and session are that one's; with every assistant off it says so", async () => {
    const other = globalThis.fetch;
    const asked: string[] = [];
    globalThis.fetch = (async (u: string, o?: { body?: string }) => (String(u).startsWith("/api/agent/library") ? (asked.push(u), Response.json({ agents: [{ name: "planner", description: "", source: "project", model: "gpt-b", prompt: "" }], skills: [] })) : other(u, o as RequestInit))) as unknown as typeof fetch;
    for (const engine of ["codex", "gemini"] as const) {
      sent = [];
      useAssistants.setState({ on: [engine] });
      const g = chain({ ...agent("a"), agent: "planner" } as LoopNode, agent("b"));
      expect((await startRun(ROOT, g, "project", "project"))!.state).toBe("passed");
      expect(sent).toMatchObject([{ engine, model: "gpt-b" }, { engine, resume: null }]);
      expect(asked.at(-1)).toContain(`engine=${engine}`);
      // a role only another assistant has
      const none = await startRun(ROOT, chain({ ...agent("a"), agent: "elsewhere" } as LoopNode), "project", "project");
      expect(none!.state).not.toBe("passed");
    }
    sent = [];
    useAssistants.setState({ on: [] });
    const r = await startRun(ROOT, chain(agent("a")), "project", "project");
    expect(sent).toEqual([]);
    expect(convOf(ROOT, r!.id)!.items.some((it) => it.kind === "note" && it.text.includes("every one is off"))).toBe(true);
  });
  test("ENG-5 a step starts with its skill, by name at the very start; one the assistant doesn't have stops the flow before it begins", async () => {
    const other = globalThis.fetch;
    globalThis.fetch = (async (u: string, o?: { body?: string }) => (String(u).startsWith("/api/agent/library") ? Response.json({ agents: [], skills: [{ name: "notes", description: "", source: "project", file: "x" }] }) : other(u, o as RequestInit))) as unknown as typeof fetch;
    const g = chain({ ...agent("a"), skill: "notes" } as LoopNode);
    expect(loopVersion(g)).toBe(8);
    // what the server lists with that version is shown
    expect(loopEntries({ loops: [{ name: "notes", steps: 1, graph: { ...g, version: loopVersion(g) } }] })).toHaveLength(1);
    expect((await startRun(ROOT, g, "project", "project"))!.state).toBe("passed");
    expect(sent[0]!.text).toStartWith("/notes Round 1 of");
    sent = [];
    expect((await startRun(ROOT, chain({ ...agent("a"), skill: "gone" } as LoopNode), "project", "project"))!.state).not.toBe("passed");
    expect(sent).toEqual([]);
    expect(validateLoop(g, { skills: ["notes"] })).toEqual([]);
  });
  test("IDE-18 where it works is asked the first time, then kept", async () => {
    const g = chain(agent("a"));
    useLoopFiles.setState({ root: ROOT, loops: [] });
    await runNow(ROOT, g, "project");
    expect(sent).toEqual([]);
    await new Promise((r) => setTimeout(r, 5));
    expect(useFlowRuns.getState().asking).toMatchObject({ root: ROOT, scope: "project" });
    useFlowRuns.setState({ asking: undefined, place: { [flowId(ROOT, "project", "notes")]: "copy" } });
    await runNow(ROOT, g, "project");
    expect(posts.find((p) => p.url === "/api/threads")!.body).toMatchObject({ isolated: true, flow: true });
    expect(runs()[0]).toMatchObject({ where: "copy", state: "passed" });
  });
  test("a copy nothing was changed in goes; one with changes waits for you", async () => {
    await startRun(ROOT, chain(agent("a")), "project", "copy");
    expect(posts.at(-1)!.body).toMatchObject({ action: "tidy" });
    expect(runs()[0]!.changes).toBeUndefined();
    kept = true;
    await startRun(ROOT, chain(agent("a")), "project", "copy");
    expect(runs()[0]!.changes).toBe("waiting");
  });
  test("a copy gets its packages before a flow with a script; when that fails nothing runs, and it says why", async () => {
    const g = chain(agent("a"), { id: "t", kind: "script", label: "t", script: "test", x: 0, y: 0 });
    useScripts.setState({ load: async () => {}, info: { scripts: { test: "x" } } } as never);
    needs = true;
    expect(await startRun(ROOT, g, "project", "copy")).toMatchObject({ state: "passed" });
    const ran = () => posts.filter((p) => p.url === "/api/scripts/run").map((p) => [p.body.path, p.body.script]);
    expect(ran()).toEqual([[`/copies/run${made}`, INSTALL_SCRIPT], [`/copies/run${made}`, "test"]]);
    exit = 1;
    sent = [];
    const r = await startRun(ROOT, g, "project", "copy");
    expect(r!.state).toBe("failed");
    expect(r!.detail).toContain("the packages couldn't be installed in its copy");
    expect(sent).toEqual([]);
    useScripts.setState({ load: scripts.load, info: scripts.info });
  });
  test("in the project folder it doesn't start while Claude works there", async () => {
    useFlowRuns.setState({ place: { [flowId(ROOT, "project", "notes")]: "project" } });
    threadHooks.update(ROOT, "main", () => ({ running: true }));
    useThreads.setState({ shown: { root: ROOT, thread: "main" } });
    useAgent.setState({ running: true });
    await runNow(ROOT, chain(agent("a")), "project");
    expect(sent).toEqual([]);
    expect(said.at(-1)).toContain("an assistant is working there now");
    useAgent.setState({ running: false });
  });
  test("IDE-19 it stops after its time of work, and that is a failure; waiting for you doesn't count", async () => {
    runTiming.tick = 20;
    let end: (() => void) | undefined;
    turn = () => new Promise((ok) => (end = () => ok({ ok: false, stopped: true })));
    const off = useLoop.subscribe((s) => s.stopRequested && end?.());
    // 5 minutes would take a while: the clock counts its ticks
    const slow = startRun(ROOT, { ...chain(agent("a")), limit: 0.001 }, "project", "project");
    expect(await slow).toMatchObject({ state: "failed", detail: "Stopped after 0.001 minutes of work" });
    off();
    turn = async () => ({ ok: true, stopped: false });
    const asks = startRun(ROOT, { ...chain(agent("a"), human("look"), agent("b")), limit: 0.001 }, "project", "project");
    const card = () => (convOf(ROOT, runs()[0]!.id)?.items.find((it) => it.kind === "checkpoint") as Extract<AgentItem, { kind: "checkpoint" }> | undefined)?.id;
    expect(await until(() => !!card())).toBe(true);
    await new Promise((r) => setTimeout(r, 200));
    expect(runs()[0]!.state).toBe("running");
    answerCheckpoint(card()!, true, "");
    expect(await asks).toMatchObject({ state: "passed" });
  });
});

describe("on a schedule", () => {
  const today = (h: number, m = 0) => new Date(2026, 11, 24, h, m);
  const on = async (g: LoopGraph, seen: Date, place: "copy" | "project" = "copy") => {
    list(g);
    await turnFlowOn(ROOT, "project", g, place);
    const id = flowId(ROOT, "project", g.name);
    useFlowTriggers.setState({ times: { [id]: { on: 0, seen: seen.getTime() } } });
    return startFlowTriggers();
  };
  const settledRuns = () => runs().filter((r) => r.state !== "running");
  test("IDE-20 it runs once when its time comes, and once for all the times the app was closed", async () => {
    const stop = await on(chain(sch(DAILY), agent("a")), today(8));
    lookAtClock(today(8, 59));
    expect(runs()).toEqual([]);
    lookAtClock(today(9));
    expect(await until(() => settledRuns().length === 1)).toBe(true);
    expect(runs()[0]).toMatchObject({ why: "On schedule", state: "passed", where: "copy" });
    expect(sent[0]!.text).toContain("It runs on a schedule: Every day at 09:00.");
    lookAtClock(today(9, 1));
    expect(runs()).toHaveLength(1);
    // three days later
    lookAtClock(new Date(2026, 11, 27, 12));
    expect(await until(() => settledRuns().length === 2)).toBe(true);
    expect(runs()[0]!.why).toBe("Its time was today 09:00");
    lookAtClock(new Date(2026, 11, 27, 12, 1));
    expect(runs()).toHaveLength(2);
    stop();
  });
  test("a missed time can be skipped; the next one still runs", async () => {
    const stop = await on(chain(sch({ ...DAILY, missed: "skip" }), agent("a")), today(8));
    lookAtClock(today(12));
    await new Promise((r) => setTimeout(r, 50));
    expect(runs()).toEqual([]);
    useFlowTriggers.setState((s) => ({ times: Object.fromEntries(Object.entries(s.times).map(([k, t]) => [k, { ...t, seen: today(12).getTime() }])) }));
    lookAtClock(new Date(2026, 11, 25, 9, 0, 30));
    expect(await until(() => settledRuns().length === 1)).toBe(true);
    stop();
  });
  test("off, or changed outside the app: it doesn't run", async () => {
    const g = chain(sch(DAILY), agent("a"));
    const stop = await on(g, today(8));
    list({ ...g, max: 9 });
    lookAtClock(today(9));
    expect(await until(() => said.some((t) => t.includes("changed since you turned it on")))).toBe(true);
    expect(useFlowTriggers.getState().on).toEqual({});
    lookAtClock(new Date(2026, 11, 25, 9));
    expect(runs()).toEqual([]);
    stop();
  });
  test("IDE-21 three failures in a row turn it off; a run by hand doesn't count", async () => {
    turn = async () => ({ ok: false, stopped: false });
    const stop = await on(chain(sch(DAILY), agent("a")), today(8));
    await startRun(ROOT, chain(sch(DAILY), agent("a")), "project", "copy");
    for (let d = 0; d < 3; d++) {
      expect(Object.keys(useFlowTriggers.getState().on)).toHaveLength(1);
      lookAtClock(new Date(2026, 11, 24 + d, 9));
      expect(await until(() => settledRuns().length === d + 2)).toBe(true);
    }
    expect(await until(() => !Object.keys(useFlowTriggers.getState().on).length)).toBe(true);
    expect(said.at(-1)).toContain("failed 3 times in a row");
    stop();
  });
  test("a flow in its own copy starts while you talk to Claude; one in the project folder waits", async () => {
    useThreads.setState({ shown: { root: ROOT, thread: "main" } });
    useAgent.setState({ running: true });
    let stop = await on(chain(sch(DAILY), agent("a")), today(8), "project");
    lookAtClock(today(9));
    await new Promise((r) => setTimeout(r, 100));
    expect(runs()).toEqual([]);
    expect(useFlowTriggers.getState().waiting).toHaveLength(1);
    stop();
    stop = await on(chain(sch(DAILY), agent("a")), today(8), "copy");
    lookAtClock(today(9));
    expect(await until(() => settledRuns().length === 1)).toBe(true);
    useAgent.setState({ running: false });
    stop();
  });
});

describe("several starts", () => {
  const g: LoopGraph = { ...newLoop("notes"), start: "on-commit", nodes: [ev("on-commit"), sch(DAILY), agent("a"), agent("b")], edges: [{ id: "1", from: "on-commit", to: "a", when: "always" }, { id: "2", from: "s", to: "b", when: "always" }] };
  test("each begins where it leads; both are starts, and need version 7", async () => {
    expect([...startIds(g)]).toEqual(["on-commit", "s"]);
    expect(validateLoop(g).map((p) => p.message)).toEqual([]);
    expect(loopVersion(g)).toBe(7);
    await startRun(ROOT, g, "project", "project", { on: "schedule", node: "s", title: "On schedule", text: "It's time." });
    expect(sent.map((s) => s.text.includes("do b"))).toEqual([true]);
    await startRun(ROOT, g, "project", "project", { on: "commit", title: "Committed", text: "One commit." });
    expect(sent[1]!.text).toContain("do a");
  });
  test("a schedule added in the editor leads where the start leads; nothing can lead to it", () => {
    const ed = useLoopEditor.getState();
    ed.openLoop(ROOT, chain(ev("on-commit"), agent("a")));
    const id = ed.addStep("event:schedule")!;
    const now = () => currentGraph(useLoopEditor.getState())!;
    expect(now().edges.at(-1)).toMatchObject({ from: id, to: "a" });
    expect(validateLoop(now())).toEqual([]);
    expect(validateLoop({ ...now(), edges: [...now().edges, { id: "x", from: "a", to: id, when: "always" }] }).map((p) => p.message)).toContain("A schedule only starts a flow: nothing can lead to it.");
    // before a flow that starts with a step of its own, it becomes the start
    ed.openLoop(ROOT, { ...chain(agent("a")), name: "other" });
    const first = ed.addStep("event:schedule")!;
    expect(now()).toMatchObject({ start: first, edges: [{ from: first, to: "a" }] });
  });
});

describe("the list", () => {
  const labels = (es: MenuEntry[]) => es.map((e) => ("label" in e ? String(e.label) : "|"));
  const r = (over: Partial<FlowRun> = {}): FlowRun => ({ id: "x", flow: "notes", scope: "project", why: "w", at: 1, state: "passed", where: "copy", ...over });
  test("the menus of a flow and a run", () => {
    expect(labels(flowEntries(ROOT, chain(sch(DAILY), agent("a")), "project", () => {}))).toEqual(["Open in the flow editor", "Run now", "Run with a message…", "Turn on…", "|", "Copy name", "Copy file path", "|", "Delete…"]);
    expect(labels(flowEntries(ROOT, chain(agent("a")), "project"))).toEqual(["Open in the flow editor", "Run now", "Run with a message…", "|", "Copy name", "Copy file path"]);
    const g = chain(agent("a"));
    expect(labels(runEntries(ROOT, r({ changes: "waiting" }), g, () => {}))).toEqual(["Show the run", "Open its flow", "Run now", "|", "Open its copy", "|", "Take its changes", "Keep them as a branch", "Discard them…", "|", "Copy how it went", "|", "Ask Claude about it"]);
    expect(labels(runEntries(ROOT, r({ state: "running", where: "project" }), undefined))).toEqual(["Show the run", "Stop", "|", "Review the project's changes", "|", "Copy how it went"]);
  });
  test("failures in a row", () => {
    const f = (at: number, over: Partial<FlowRun> = {}) => r({ at, state: "failed", ...over });
    expect(strikesOf([f(9), f(8), f(7)], "notes", "project", 0)).toBe(3);
    expect(strikesOf([f(9), f(8, { byHand: true }), f(7), r({ at: 6 }), f(5)], "notes", "project", 0)).toBe(2);
    expect(strikesOf([f(9), f(8), f(7)], "notes", "project", 8)).toBe(2);
    expect(strikesOf([f(9, { flow: "other" }), f(8, { scope: "user" })], "notes", "project", 0)).toBe(0);
  });
});
