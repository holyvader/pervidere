import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { FlowFileHit, FlowFiles, GitMoves, LoopGraph, LoopNode } from "@pervidere/schema";
import { parseLoop } from "../../scanner/src/agentLoops.ts";
import { stepEntries } from "../src/components/loops/loopMenu.tsx";
import { threadHooks, useAgent } from "../src/lib/agent.ts";
import { useLoop } from "../src/lib/agentLoop.ts";
import { useAssistants } from "../src/lib/assistants.ts";
import { drawnFlow, type DrawnFlow, flowChanges } from "../src/lib/flowDraft.ts";
import { EVENT_KINDS, EVENT_MS, gitEvents } from "../src/lib/flowEvents.ts";
import { addEvent, defaultFiles, filesEvent, flowFileHooks, PUBLISHES, publishesWork } from "../src/lib/flowFiles.ts";
import { type FlowPlace, runsOf, startRun, useFlowRuns } from "../src/lib/flowRuns.ts";
import { startsWords } from "../src/lib/flowRunView.ts";
import { startFlowTriggers, turnFlowOn, useFlowTriggers } from "../src/lib/flowTriggers.ts";
import { currentGraph, useLoopEditor } from "../src/lib/loopEditor.ts";
import { useLoopFiles } from "../src/lib/loopFiles.ts";
import { loopVersion, newLoop, secondLine, validateLoop } from "../src/lib/loopGraph.ts";
import { useThreads } from "../src/lib/threads.ts";
import { useExplorer } from "../src/store.ts";

/* Events about files: an assistant's finished work, a commit or a push starts a flow, once, with the list. */

const ROOT = "/ff";
const CHANGED: FlowFiles = { where: "src/**", after: "turn" };
const file = (files: FlowFiles = CHANGED, on: "fileChanged" | "folderAdded" | "fileOver" = "fileChanged", id = "f"): LoopNode => ({ id, kind: "event", on, files, label: id, x: 0, y: 0 });
const agent = (id = "a"): LoopNode => ({ id, kind: "agent", label: id, agent: "", instructions: `do ${id}`, x: 0, y: 0 });
const chain = (...nodes: LoopNode[]): LoopGraph => ({ ...newLoop("tidy"), start: nodes[0]!.id, nodes, edges: nodes.slice(1).map((n, i) => ({ id: `c${i}`, from: nodes[i]!.id, to: n.id, when: "always" as const })) });
const hit = (files: string[], rule: FlowFiles = CHANGED, on: "fileChanged" | "folderAdded" = "fileChanged"): FlowFileHit => ({ rule: { on, ...rule }, files: files.map((f) => ({ file: f })) });

const real = { fetch: globalThis.fetch, key: threadHooks.key, get: threadHooks.get, send: useAgent.getState().send, load: useLoopFiles.getState().load, on: useAssistants.getState().on, notify: useExplorer.getState().notify, git: EVENT_MS.git };
let sent: string[];
let said: string[];
let posts: { url: string; body: Record<string, unknown> }[];
let moves: GitMoves;
let busy = false;
let made = 0;
let off: (() => void) | undefined;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 4000) => {
  for (let i = 0; i < ms / 10 && !f(); i++) await wait(10);
  return f();
};
const armed = async (g: LoopGraph, place: FlowPlace = "project") => {
  useLoopFiles.setState({ root: ROOT, loops: [{ name: g.name, scope: "project", steps: 1, graph: g }], load: async () => {} });
  await turnFlowOn(ROOT, "project", g, place);
  off = startFlowTriggers();
};
const ran = () => runsOf(ROOT).filter((r) => r.state !== "running");

beforeEach(() => {
  [sent, said, posts, busy] = [[], [], [], false];
  moves = { now: 1000, branch: "x", defaultBranch: "main", remoteName: "origin", branches: ["x"], head: [{ sha: "1".repeat(40), at: 1, what: "commit: a", subject: "a" }], remote: [] };
  EVENT_MS.git = 20;
  useFlowRuns.setState({ runs: {}, place: {}, asking: undefined, shown: undefined });
  useFlowTriggers.setState({ on: {}, times: {}, waiting: [] });
  useThreads.setState({ byProject: {}, shown: undefined });
  useLoop.setState({ running: false, stopRequested: false });
  useAssistants.setState({ on: ["codex"] });
  useExplorer.setState({ snapshot: { rootDir: ROOT, nodes: {}, edges: [] }, notify: (t: string) => void said.push(t) } as never);
  threadHooks.key = () => ({ root: ROOT, thread: "main" });
  threadHooks.get = ((root: string, thread: string) => (thread === "main" ? { items: [], running: busy, changed: [] } : real.get(root, thread))) as never;
  globalThis.fetch = (async (u: string, o?: { body?: string }) => {
    const body = o?.body ? (JSON.parse(o.body) as Record<string, unknown>) : {};
    if (o?.body) posts.push({ url: u, body });
    if (u === "/api/threads") return Response.json({ id: `run${++made}`, rootDir: ROOT, title: body.title, createdAt: "", isolated: body.isolated, flow: true, ...(body.isolated ? { dir: `/copies/${made}`, branch: "pervidere/tidy", base: "0" } : {}) });
    if (u === "/api/threads/finish") return Response.json({ ok: true });
    if (u.startsWith("/api/git/moves")) return Response.json(moves);
    if (u === "/api/agent/flow-files/range") return Response.json({ hits: [hit(["src/c.ts"], (body.rules as FlowFiles[])[0])] });
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  useAgent.setState({ running: false, items: [], send: async (text: string) => (sent.push(text), { ok: true, stopped: false, lastText: "done", sessionId: "s" }) } as never);
});
afterEach(() => {
  off?.();
  off = undefined;
  globalThis.fetch = real.fetch;
  threadHooks.key = real.key;
  threadHooks.get = real.get;
  EVENT_MS.git = real.git;
  useLoopFiles.setState({ load: real.load, loops: undefined, root: undefined });
  useExplorer.setState({ snapshot: null, notify: real.notify } as never);
  useAssistants.setState({ on: real.on });
  useAgent.setState({ send: real.send, items: [] });
  useFlowTriggers.setState({ on: {}, times: {}, waiting: [] });
  useFlowRuns.setState({ runs: {}, place: {}, asking: undefined, shown: undefined });
  useThreads.setState({ byProject: {}, shown: undefined });
  useLoopEditor.setState({ open: undefined, current: undefined, drafts: {} });
});

describe("what starts a flow", () => {
  test("IDE-35 one series of an assistant's changes is one run with every file, once it has finished", async () => {
    await armed(chain(file(), agent()));
    expect(flowFileHooks.rules!(ROOT)).toEqual([{ on: "fileChanged", ...CHANGED }]);
    expect(flowFileHooks.rules!("/other")).toEqual([]);
    busy = true;
    flowFileHooks.found!(ROOT, [hit(["src/a.ts"])]);
    flowFileHooks.found!(ROOT, [hit(["src/b.ts", "src/a.ts"])]);
    await wait(1300);
    expect(sent).toEqual([]);
    expect(useFlowTriggers.getState().waiting).toHaveLength(1);
    busy = false;
    expect(await until(() => ran().length === 1)).toBe(true);
    await wait(1200);
    expect(ran()).toHaveLength(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("- src/a.ts\n- src/b.ts");
    expect(ran()[0]!.why).toBe("2 files changed");
  });
  test("IDE-35 its copy waits for the assistant too, and begins with what isn't committed", async () => {
    await armed(chain(file(), agent()), "copy");
    busy = true;
    flowFileHooks.found!(ROOT, [hit(["src/a.ts"])]);
    await wait(1200);
    expect(sent).toEqual([]);
    busy = false;
    expect(await until(() => ran().length === 1)).toBe(true);
    expect(posts.find((p) => p.url === "/api/threads")!.body).toMatchObject({ isolated: true, flow: true, uncommitted: true });
  });
  test("IDE-33 at a commit the server is asked for its files; an assistant's turn then starts nothing", async () => {
    const at: FlowFiles = { where: "src/**", after: "commit" };
    await armed(chain(file(at), agent()), "copy");
    expect(flowFileHooks.rules!(ROOT)).toEqual([]);
    await wait(80);
    moves = { ...moves, head: [{ sha: "2".repeat(40), at: 2, what: "commit: b", subject: "b" }, ...moves.head] };
    expect(await until(() => ran().length === 1)).toBe(true);
    expect(posts.find((p) => p.url.endsWith("/range"))!.body).toMatchObject({ path: ROOT, from: "1".repeat(40), to: "2".repeat(40), rules: [{ on: "fileChanged", ...at }] });
    expect(sent[0]).toContain("- src/c.ts");
    // committed: the copy begins at the commit
    expect(posts.find((p) => p.url === "/api/threads")!.body.uncommitted).toBeUndefined();
  });
  test("two events of one flow about the same work run it once each, from their own step", async () => {
    const other: FlowFiles = { where: "src/x/*", after: "turn" };
    const g = chain(file(), agent());
    g.nodes.push(file(other, "folderAdded", "d"), agent("b"));
    g.edges.push({ id: "z", from: "d", to: "b", when: "always" });
    await armed(g);
    flowFileHooks.found!(ROOT, [hit(["src/a.ts"]), hit(["src/x/y"], other, "folderAdded")]);
    expect(await until(() => ran().length === 2)).toBe(true);
    expect(sent.map((s) => /do (a|b)/.exec(s)![1])).toEqual(["a", "b"]);
  });
  test("IDE-34 a flow that pushes doesn't run in a copy that begins with uncommitted work", async () => {
    const g = chain(file(), agent(), { id: "p", kind: "action", do: "push", label: "Push", x: 0, y: 0 });
    const starts = [g.nodes[0]] as never;
    expect(publishesWork(g, starts)).toBe(true);
    expect(await startRun(ROOT, g, "project", "copy", filesEvent("f", hit(["src/a.ts"])))).toBeUndefined();
    expect(said.join()).toContain(PUBLISHES);
    expect(posts).toEqual([]);
    expect(publishesWork(chain(file({ ...CHANGED, after: "commit" }), g.nodes[2]!), [file({ ...CHANGED, after: "commit" })] as never)).toBe(false);
  });
});

test("the range of a commit and of a push, also a branch's first one", () => {
  const m = (n: number, what: string) => ({ sha: `${n}`.repeat(40), at: n, what, subject: "s" });
  const now = { ...moves, head: [m(3, "commit: c"), m(2, "commit: b"), m(1, "commit: a")] };
  expect(gitEvents(moves, now)[0]!.range).toEqual({ from: "1".repeat(40), to: "3".repeat(40) });
  expect(gitEvents(moves, { ...moves, remote: [m(1, "update by push")] })[0]!.range).toEqual({ onto: "origin/main", to: "1".repeat(40) });
  expect(gitEvents({ ...moves, remote: [m(1, "update by push")] }, { ...moves, remote: [m(2, "update by push"), m(1, "update by push")] })[0]!.range).toEqual({ from: "1".repeat(40), to: "2".repeat(40) });
});

test("what waits: the same step's files become one list with the first size, another kind's event takes the last one's place", () => {
  const over = (now: number, before?: number): FlowFileHit => ({ rule: { on: "fileOver", where: "src/**", after: "turn", measure: "lines", limit: 300 }, files: [{ file: "src/a.ts", now, ...(before === undefined ? {} : { before }) }] });
  const one = addEvent(addEvent([], filesEvent("f", over(310, 290))), filesEvent("f", over(350, 310)));
  expect(one).toHaveLength(1);
  expect(one[0]!.text).toContain("- src/a.ts: 350 lines, 290 before");
  expect(one[0]!.text).toContain("at most 300 lines");
  const c = (title: string) => ({ on: "commit" as const, title, text: "" });
  expect(addEvent(addEvent(one, c("1")), c("2")).map((e) => e.title)).toEqual(["File over its limit: src/a.ts", "2"]);
});

describe("the editor", () => {
  test("a new one stands before the first step with its settings, and only starts the flow", () => {
    const ed = useLoopEditor.getState();
    ed.openLoop(ROOT, newLoop("x"));
    ed.addStep("agent");
    const id = useLoopEditor.getState().addStep("event:fileOver")!;
    const g = currentGraph(useLoopEditor.getState())!;
    expect(g.start).toBe(id);
    expect(g.nodes.find((n) => n.id === id)).toMatchObject({ on: "fileOver", files: { where: "src/**", after: "turn", measure: "lines", limit: 300 } });
    expect(g.edges).toHaveLength(1);
    expect(loopVersion(g)).toBe(9);
    expect(secondLine(g.nodes.find((n) => n.id === id)!)).toBe("src/** over 300 lines");
    expect((stepEntries(id) as Extract<MenuEntry, { type: "item" }>[])[0]!.label).toBe("Edit");
    const errors = (x: LoopGraph) => validateLoop(x).filter((p) => p.level === "error").map((p) => p.message).join(" ");
    const bad = structuredClone(g);
    (bad.nodes.find((n) => n.id === id) as { files: FlowFiles }).files.where = "/abs";
    expect(errors(g)).toBe("");
    expect(errors(bad)).toContain("Start the path from the project's folder");
    expect(errors({ ...g, edges: [...g.edges, { id: "back", from: "step-1", to: id, when: "always" }] })).toContain("only starts a flow");
  });
  test("every event added in the editor can be saved", () => {
    const ed = useLoopEditor.getState();
    for (const k of EVENT_KINDS) {
      ed.openLoop(ROOT, newLoop(`x-${k.toLowerCase()}`));
      ed.addStep("agent");
      ed.addStep(`event:${k}`);
      const g = currentGraph(useLoopEditor.getState())!;
      expect(parseLoop({ ...g, version: loopVersion(g) })).toBeObject();
    }
  });
  test("what starts it, in a sentence", () => {
    expect(startsWords(chain(file({ where: "src/features/*", after: "turn", uncovered: true }, "folderAdded"), agent()))).toBe("When a folder is added in src/features/* with no contract, once an assistant has finished");
    expect(startsWords(chain(file({ ...defaultFiles("fileOver"), after: "commit" }, "fileOver"), agent()))).toBe("When a file gets too big (over 300 lines) in src/**, at a commit");
  });
  test("an assistant draws such a flow, its settings are read, and what it changed is said", () => {
    const draw = (files: unknown) => drawnFlow(JSON.stringify({ name: "tidy", max: 5, start: "f", nodes: [{ id: "f", kind: "event", on: "fileOver", label: "Big", files }, { id: "a", kind: "agent", label: "Split", agent: "", instructions: "Split it." }], edges: [{ from: "f", to: "a", when: "always" }] }));
    const g = (draw({ where: "src/**", after: "turn", measure: "functions", limit: 12 }) as DrawnFlow).graph;
    expect(g.version).toBe(9);
    expect(g.nodes[0]).toMatchObject({ label: "File over a limit", files: { where: "src/**", after: "turn", measure: "functions", limit: 12 } });
    expect(draw({ where: "/x", after: "turn" })).toContain("Start the path");
    const b = structuredClone(g);
    (b.nodes[0] as { files: FlowFiles }).files.limit = 20;
    expect(flowChanges(g, b)[0]!.text).toEqual(["src/** over 12 functions → src/** over 20 functions"]);
  });
});
