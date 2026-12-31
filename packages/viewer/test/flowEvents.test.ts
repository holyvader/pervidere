import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { GitMove, GitMoves, HostRequestRow, LoopGraph, LoopNode } from "@pervidere/schema";
import { paneEntries, stepEntries } from "../src/components/loops/loopMenu.tsx";
import { type AgentItem, threadHooks, useAgent } from "../src/lib/agent.ts";
import { runGraph, useLoop } from "../src/lib/agentLoop.ts";
import { useAssistants } from "../src/lib/assistants.ts";
import { EVENT_GROUPS, EVENT_KINDS, EVENT_MS, EVENTS, type FlowEvent, gitEvents, hostEvents, hostSeen, watchEvents } from "../src/lib/flowEvents.ts";
import { useFlowRuns } from "../src/lib/flowRuns.ts";
import { flowId, flowSaved, startEvent, startFlowTriggers, turnFlowOff, turnFlowOn, useFlowTriggers } from "../src/lib/flowTriggers.ts";
import { currentGraph, useLoopEditor, whensOf } from "../src/lib/loopEditor.ts";
import { useLoopFiles } from "../src/lib/loopFiles.ts";
import { armedChip, loopVersion, newLoop, nodeAria, validateLoop } from "../src/lib/loopGraph.ts";
import { useExplorer } from "../src/store.ts";

/* A flow's event steps: what counts as each, waiting for one, and flows that start by themselves. */

const mv = (n: number, what: string, subject = `s${n}`): GitMove => ({ sha: `${n}`.padStart(40, "0"), at: 1000 + n, what, subject });
const git = (head: GitMove[], remote: GitMove[] = [], over: Partial<GitMoves> = {}): GitMoves => ({ now: 1000, branch: "feature", defaultBranch: "main", remoteName: "origin", branches: ["feature", "main"], head, remote, ...over });
const kinds = (es: FlowEvent[]) => es.map((e) => e.on);

describe("what counts as an event", () => {
  const start = mv(1, "commit: one");
  test("a commit, not a pull, a rebase or a switch; several are one event", () => {
    const from = git([start]);
    expect(gitEvents(from, git([start]))).toEqual([]);
    for (const what of ["pull: Fast-forward", "rebase (pick): x", "checkout: moving from a to b", "reset: moving to HEAD~1"]) expect(gitEvents(from, git([mv(2, what), start]))).toEqual([]);
    const two = gitEvents(from, git([mv(3, "commit (amend): c"), mv(2, "commit: b"), start]));
    expect(two).toMatchObject([{ on: "commit", title: "2 commits on feature" }]);
    expect(two[0]!.text).toContain("s3");
    expect(gitEvents(git([]), git([mv(1, "commit (initial): one")]))).toMatchObject([{ on: "commit", title: 'Committed "s1" on feature' }]);
  });
  test("a push, not a fetch; also of a branch just made", () => {
    const from = git([start], [mv(1, "update by push")]);
    expect(gitEvents(from, git([start], [mv(2, "fetch origin: fast-forward"), mv(1, "update by push")]))).toEqual([]);
    const push = gitEvents(from, git([start], [mv(2, "update by push"), mv(1, "update by push")]));
    expect(push).toMatchObject([{ on: "push", title: "Pushed feature" }]);
    expect(push[0]!.text).toContain("git log --oneline 000000000..000000000");
    expect(kinds(gitEvents(git([start], [], { branch: "main" }), git([start], [mv(5, "update by push")])))).toEqual(["push"]);
    // another branch checked out that was pushed long ago
    expect(gitEvents(git([start], [], { branch: "main", now: 5000 }), git([start], [mv(5, "update by push")]))).toEqual([]);
  });
  test("merged on main here; not main brought up to date, not a merge on a feature branch", () => {
    const at = (what: string, branch = "main") => kinds(gitEvents(git([start], [], { branch }), git([mv(2, what), start], [], { branch })));
    expect(at("merge feature: Fast-forward")).toEqual(["merged"]);
    expect(at("commit (merge): Merge branch 'feature'")).toEqual(["commit", "merged"]);
    expect(at("merge origin/main: Fast-forward")).toEqual([]);
    expect(at("merge main: Fast-forward", "feature")).toEqual([]);
    expect(kinds(gitEvents(git([start], [], { branch: "master" }), git([mv(2, "merge x: y"), start], [], { branch: "master" })))).toEqual(["merged"]);
  });
  test("requests: only of branches that are here; opened, merged to main, and old ones never", () => {
    const pr = (number: number, over: Partial<HostRequestRow> = {}): HostRequestRow => ({ number, provider: "github", ref: "", sha: "", title: `T${number}\nx`, headBranch: "feature", baseBranch: "main", state: "open", ...over });
    const seen = hostSeen([pr(4)]);
    expect(hostEvents(seen, [pr(4)], git([]))).toEqual([]);
    expect(hostEvents(seen, [pr(5), pr(4)], git([]))).toMatchObject([{ on: "request", title: "Pull request #5 opened", text: 'Pull request #5 "T5 x", feature → main, was opened.' }]);
    expect(hostEvents(seen, [pr(5, { headBranch: "stranger" })], git([]))).toEqual([]);
    expect(kinds(hostEvents(seen, [pr(4, { state: "merged" })], git([])))).toEqual(["merged"]);
    expect(hostEvents(seen, [pr(4, { state: "merged", baseBranch: "develop" })], git([]))).toEqual([]);
    expect(hostEvents(seen, [pr(2, { state: "merged" })], git([]))).toEqual([]);
    expect(kinds(hostEvents(seen, [pr(5, { state: "merged" })], git([])))).toEqual(["request", "merged"]);
  });
  test("a host that can't be asked is no event, and what it knew stays", async () => {
    const real = globalThis.fetch;
    const lists = [{ requests: [{ number: 1, headBranch: "feature", baseBranch: "main", state: "open" }] }, { requests: [], error: "offline" }, { requests: [{ number: 1, headBranch: "feature", baseBranch: "main", state: "merged" }] }];
    let n = 0;
    globalThis.fetch = (async (u: string) => new Response(JSON.stringify(u.startsWith("/api/git/moves") ? git([]) : lists[Math.min(n++, 2)]))) as unknown as typeof fetch;
    const told: FlowEvent[] = [];
    const w = watchEvents("/p", ["request", "merged"], (e) => told.push(e), { git: 5, host: 0 });
    await w.ready;
    await new Promise((r) => setTimeout(r, 60));
    w.stop();
    globalThis.fetch = real;
    expect(kinds(told)).toEqual(["merged"]);
  });
});

const ev = (id: string, on: "commit" | "push" = "push"): LoopNode => ({ id, kind: "event", label: EVENTS[on].label, on, x: 0, y: 0 });
const agent = (id: string): LoopNode => ({ id, kind: "agent", label: id, agent: "", instructions: "", x: 0, y: 0 });
const end: LoopNode = { id: "end", kind: "end", label: "end", x: 0, y: 0 };
const chain = (...nodes: LoopNode[]): LoopGraph => ({ ...newLoop("notes"), start: nodes[0]!.id, nodes, edges: nodes.slice(1).map((n, i) => ({ id: `c${i}`, from: nodes[i]!.id, to: n.id, when: "always" })) });
const labels = (es: MenuEntry[]): string[] => es.flatMap((e) => (e.type === "separator" ? ["|"] : [String((e as { label: unknown }).label)]));

describe("event steps in the editor", () => {
  test("added with a fixed name, the start of an empty flow, one way out; the menus", () => {
    const ed = () => useLoopEditor.getState();
    ed().openLoop("/p", newLoop("events-editor"));
    const id = ed().addStep("event:push")!;
    ed().addStep("agent");
    expect(currentGraph(ed())).toMatchObject({ start: id, nodes: [{ kind: "event", on: "push", label: "Push" }, { kind: "agent" }] });
    ed().connect(id, "step-1", "pass");
    expect(currentGraph(ed())!.edges).toEqual([]);
    ed().connect(id, "step-1");
    expect(currentGraph(ed())!.edges).toMatchObject([{ when: "always" }]);
    expect(whensOf(currentGraph(ed())!.nodes[0])).toEqual(["always"]);
    expect(labels(stepEntries(id))).toEqual(["Show", "Set as start", "|", "Copy name", "|", "Ask Claude to change this…", "|", "Remove step"]);
    const add = paneEntries(() => {})[0] as { entries: MenuEntry[] };
    expect(labels(add.entries)).toEqual(["Start", "Step", "Parallel group", "Check", "Contracts", "Checkpoint", "Wait for…", "Do…", "End"]);
    expect(labels((add.entries[0] as { entries: MenuEntry[] }).entries)).toEqual(EVENT_GROUPS.flatMap((g, i) => [...(i ? ["|"] : []), ...g.map((k) => EVENTS[k].when)]));
    expect(EVENT_GROUPS.flat().sort()).toEqual([...EVENT_KINDS].sort());
    ed().close();
  });
  test("version, words and problems", () => {
    const g = chain(ev("on-push"), agent("a"), ev("on-commit", "commit"), end);
    expect(loopVersion(g)).toBe(5);
    expect(validateLoop(g)).toEqual([]);
    expect(armedChip(g, "edit")).toContain("waits: Commit");
    expect(nodeAria(g, g.nodes[0]!)).toBe("Event Push, when you push, start. Goes to a always.");
    expect(validateLoop({ ...g, edges: g.edges.map((e) => (e.from === "on-push" ? { ...e, when: "pass" as const } : e)) }).map((p) => p.message)).toContain("An event has no result: use one connection, always.");
  });
});

const ROOT = "/fe";
const real = { fetch: globalThis.fetch, key: threadHooks.key, send: useAgent.getState().send, load: useLoopFiles.getState().load, on: useAssistants.getState().on };
let state: GitMoves;
let sent: string[];
let working: (() => void | Promise<void>) | undefined;
const until = async (f: () => boolean, ms = 9000) => {
  for (let i = 0; i < ms / 20 && !f(); i++) await new Promise((r) => setTimeout(r, 20));
  return f();
};
const commit = (n: number) => (state = { ...state, head: [mv(n, `commit: c${n}`), ...state.head] });
let made = 0;
/** The conversation of the last run outside the chat, or Main's. */
const items = () => threadHooks.get(ROOT, made ? `run${made}` : "main").items;
const ended = () => items().some((it) => it.kind === "loop" && !it.step && (it as Extract<AgentItem, { kind: "loop" }>).phase === "passed");

describe("events in a run", () => {
  beforeEach(() => {
    EVENT_MS.git = 20;
    state = git([mv(1, "commit: old")]);
    sent = [];
    made = 0;
    useFlowRuns.setState({ runs: {}, place: {} });
    working = undefined;
    threadHooks.key = () => ({ root: ROOT, thread: "main" });
    threadHooks.update(ROOT, "main", () => ({ items: [], running: false, changed: [], sessionId: "mine" }));
    useLoop.setState({ running: false, stopRequested: false });
    useAssistants.setState({ on: ["claude"] });
    globalThis.fetch = (async (u: string) => (u.startsWith("/api/git/moves") ? new Response(JSON.stringify(state)) : u === "/api/threads" ? new Response(JSON.stringify({ id: `run${++made}`, rootDir: ROOT, title: "notes", createdAt: "", isolated: false, flow: true })) : new Response("{}", { status: 404 }))) as unknown as typeof fetch;
    useAgent.setState({ send: async (text: string) => (sent.push(text), await working?.(), { ok: true, stopped: false, lastText: "done", sessionId: "flow" }) } as never);
  });
  afterEach(() => {
    EVENT_MS.git = 4000;
    globalThis.fetch = real.fetch;
    threadHooks.key = real.key;
    useLoopFiles.setState({ load: real.load, loops: undefined, root: undefined });
    useFlowTriggers.setState({ on: {} });
    useExplorer.setState({ snapshot: null } as never);
    useAssistants.setState({ on: real.on });
    useAgent.setState({ send: real.send, loopAt: undefined, loopRun: undefined, items: [], sessionId: undefined });
  });
  test("run by hand, a start event passes at once; the flow waits at a later one, and the next step is told", async () => {
    const done = runGraph(chain(ev("on-push"), agent("a"), ev("on-commit", "commit"), agent("b"), end), "task");
    expect(await until(() => sent.length === 1)).toBe(true);
    await new Promise((r) => setTimeout(r, 100));
    expect(sent).toHaveLength(1);
    commit(2);
    await done;
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain('From the previous step, "Commit" (finished):\n1 commit on feature:');
    expect(ended()).toBe(true);
  });
  test("what a step before it already did counts", async () => {
    working = () => void (sent.length === 1 && commit(2));
    await runGraph(chain(agent("a"), ev("on-commit", "commit"), agent("b"), end), "task");
    expect(sent).toHaveLength(2);
  });
  test("Stop flow ends the waiting", async () => {
    const done = runGraph(chain(agent("a"), ev("on-commit", "commit"), end), "task");
    await until(() => sent.length === 1);
    await new Promise((r) => setTimeout(r, 50));
    useLoop.setState({ stopRequested: true });
    await done;
    expect(items().at(-1)).toMatchObject({ phase: "stopped", detail: "Flow stopped" });
  });

  const g = chain(ev("on-commit", "commit"), agent("a"), end);
  const follow = async (turnOn: boolean) => {
    const entry = { name: "notes", scope: "project" as const, steps: 2, graph: g };
    useLoopFiles.setState({ root: ROOT, loops: [entry], load: async () => {} });
    useExplorer.setState({ snapshot: { rootDir: ROOT, nodes: {}, edges: [] } } as never);
    if (turnOn) await turnFlowOn(ROOT, "project", g);
    const stop = startFlowTriggers();
    await new Promise((r) => setTimeout(r, 50));
    return stop;
  };
  test("IDE-14 a flow that is off never starts; turned on, it runs once per event, and its own commit doesn't start it", async () => {
    let stop = await follow(false);
    commit(2);
    await new Promise((r) => setTimeout(r, 200));
    expect(sent).toEqual([]);
    stop();
    stop = await follow(true);
    // seen while the flow still works, and once more right as it ends
    working = async () => {
      commit(9);
      await new Promise((r) => setTimeout(r, 120));
      commit(10);
    };
    commit(3);
    expect(await until(ended)).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("This flow started by itself. 1 commit on feature:");
    // in a conversation of its own: yours isn't touched
    expect(threadHooks.get(ROOT, "main")).toMatchObject({ sessionId: "mine", items: [] });
    await new Promise((r) => setTimeout(r, 1600));
    expect(sent).toHaveLength(1);
    stop();
  });
  test("IDE-14 in the project folder it waits until nobody works there, and a file changed outside the app turns it off", async () => {
    const stop = await follow(true);
    threadHooks.update(ROOT, "main", () => ({ running: true }));
    commit(2);
    await new Promise((r) => setTimeout(r, 1300));
    expect(sent).toEqual([]);
    useLoopFiles.setState({ loops: [{ name: "notes", scope: "project", steps: 2, graph: { ...g, max: 9 } }] });
    threadHooks.update(ROOT, "main", () => ({ running: false }));
    expect(await until(() => !useFlowTriggers.getState().on[flowId(ROOT, "project", "notes")])).toBe(true);
    expect(sent).toEqual([]);
    stop();
  });
  test("saved in the editor it stays on, also moved; without its event it's off", async () => {
    await turnFlowOn(ROOT, "project", g);
    await flowSaved(ROOT, { ...g, max: 7 }, "user", "project");
    expect(Object.keys(useFlowTriggers.getState().on)).toEqual([flowId(ROOT, "user", "notes")]);
    expect(startEvent(g)).toBe("commit");
    await flowSaved(ROOT, { ...g, start: "a", nodes: g.nodes.slice(1), edges: g.edges.slice(1) }, "user");
    expect(useFlowTriggers.getState().on).toEqual({});
    turnFlowOff(ROOT, "user", "notes");
  });
});
