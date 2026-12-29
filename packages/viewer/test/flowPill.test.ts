import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { LoopGraph, LoopNode } from "@pervidere/schema";
import { pointedEntries } from "../src/components/agent/AgentPanel.tsx";
import { columnEntries, pillEntries } from "../src/components/flows/flowsMenu.tsx";
import { type AgentItem, type LoopPhase, useAgent } from "../src/lib/agent.ts";
import { useLoop } from "../src/lib/agentLoop.ts";
import { barWidth, besidesPill, CARD_MS, goToFlow, pillAsks, type PillFlow, pillFlow, pillView, putAway, startFlowPill, useFlowPill } from "../src/lib/flowPill.ts";
import { columnRuns, flowId, type FlowRun, showFlows, showRunsOf, useFlowRuns } from "../src/lib/flowRuns.ts";
import type { AgentRef } from "../src/lib/agentRefs.ts";
import { planOf } from "../src/lib/flowRunView.ts";
import { usePlace } from "../src/lib/libraryPlace.ts";
import { useLoopEditor } from "../src/lib/loopEditor.ts";
import { newLoop } from "../src/lib/loopGraph.ts";
import { updateConv, useThreads } from "../src/lib/threads.ts";
import { useExplorer } from "../src/store.ts";

/* The flow in the top bar: which one it shows, what it says, and when its card opens by itself. */

const ROOT = "/fp";
const OTHER = "/other";
const div = (step: string | undefined, phase: LoopPhase, detail?: string): AgentItem => ({ kind: "loop", iteration: 1, max: 5, phase, ...(step ? { step } : {}), ...(detail ? { detail } : {}) });
const PLAN = ["Review", "Tests", "Fix"];
const run = (over: Partial<FlowRun> = {}): FlowRun => ({ id: "r1", flow: "nightly", title: "Nightly check", scope: "project", why: "On schedule", plan: PLAN, at: 1, state: "running", where: "copy", ...over });
const flow = (over: Partial<FlowRun> = {}): PillFlow => pillFlow({ runs: { [ROOT]: [run(over)] }, news: { [`${ROOT}\nr1`]: 1 }, root: ROOT })!.flow;
const view = (over: Partial<FlowRun>, items: AgentItem[], o: Partial<Parameters<typeof pillView>[2]> = {}) => pillView(flow(over), { items, changed: ["a.ts", "b.ts"] }, { asks: false, fresh: true, ...o });
const settle = () => new Promise((r) => setTimeout(r, 5));
const asks: AgentItem = { kind: "checkpoint", id: "c1", step: "Fix", text: "Fix them?", state: "waiting" };
const real = useExplorer.getState().snapshot;
let stop: (() => void) | undefined;

const clean = () => {
  useFlowRuns.setState({ runs: {}, shown: undefined, of: undefined });
  useFlowPill.setState({ chat: undefined, news: {}, card: undefined });
  useThreads.setState({ byProject: {}, shown: undefined });
  useLoop.setState({ running: false, flow: undefined });
  useAgent.setState({ items: [], open: false });
  usePlace.setState({ tab: "flow", query: "", page: undefined });
};
beforeEach(() => {
  clean();
  useExplorer.setState({ snapshot: { rootDir: ROOT, nodes: {}, edges: [] }, pluginSpace: undefined } as never);
});
afterEach(() => {
  stop?.();
  stop = undefined;
  clean();
  useExplorer.setState({ snapshot: real, pluginSpace: undefined } as never);
});

describe("which flow", () => {
  const pick = (runs: Record<string, FlowRun[]>, news: string[] = [], chat?: PillFlow) => pillFlow({ runs, news: Object.fromEntries(news.map((k) => [k, 1])), root: ROOT, ...(chat ? { chat } : {}) });
  test("IDE-67 the one running, of any project or the chat, before anything that ended", () => {
    const old = run({ id: "old", state: "passed", changes: "waiting", endedAt: 9 });
    expect(pick({ [ROOT]: [old], [OTHER]: [run()] })!.flow).toMatchObject({ root: OTHER, id: "r1" });
    const chat: PillFlow = { root: ROOT, id: "main", name: "Review", why: "You started it", state: "running", plan: [], from: 0, at: 5 };
    expect(pick({ [ROOT]: [old] }, [], chat)).toMatchObject({ flow: { id: "main" }, rest: 1 });
    expect(pick({})).toBeUndefined();
  });
  test("IDE-67 one that ended stays while its changes wait, or until its failure was seen; one with nothing left isn't shown", () => {
    expect(pick({ [ROOT]: [run({ state: "passed", changes: "waiting" })] })!.flow.id).toBe("r1");
    expect(pick({ [ROOT]: [run({ state: "passed", changes: "applied" })] }, [`${ROOT}\nr1`])).toBeUndefined();
    expect(pick({ [ROOT]: [run({ state: "failed" })] }, [`${ROOT}\nr1`])!.flow.id).toBe("r1");
    expect(pick({ [ROOT]: [run({ state: "failed" })] })).toBeUndefined();
    // the last that ended first; the others are counted
    expect(pick({ [ROOT]: [run({ id: "a", state: "passed", changes: "waiting", endedAt: 3 }), run({ id: "b", state: "passed", changes: "waiting", endedAt: 7 })] })).toMatchObject({ flow: { id: "b" }, rest: 1 });
  });
});

describe("what it says", () => {
  test("IDE-67 started, the step it's at, its question, and how it ended", () => {
    expect(view({}, [])).toMatchObject({ look: "started", detail: "started", headline: "Nightly check started", says: "On schedule. It works in its own copy." });
    const second = [div("Schedule", "approved", "On schedule"), div("Review", "work"), div("Tests", "check", "checking test…")];
    const v = view({}, second);
    expect(v).toMatchObject({ look: "running", detail: "step 2 of 3 · Tests" });
    // what started it is no step of it
    expect(v.steps).toEqual([{ name: "Review", state: "done" }, { name: "Tests", state: "working" }, { name: "Fix" }]);
    expect(view({}, second, { asks: true })).toMatchObject({ look: "asks", detail: "needs you", headline: "Nightly check needs you" });
    expect(view({}, second, { away: "shop-api" }).detail).toBe("in shop-api · step 2 of 3 · Tests");
    expect(view({ state: "passed", changes: "waiting" }, [...second, div(undefined, "passed")])).toMatchObject({ look: "done", detail: "finished · changes to take", says: "It changed 2 files in its own copy. Your files are as they were." });
    expect(view({ state: "passed" }, second)).toMatchObject({ look: "done", detail: "finished", says: "It changed nothing." });
    expect(view({ state: "failed", detail: "failed (exit 1)" }, [...second, div("Tests", "failed", "failed (exit 1)")])).toMatchObject({ look: "failed", detail: "failed at Tests", says: "failed (exit 1)." });
    expect(view({ state: "stopped", detail: "Flow stopped" }, second)).toMatchObject({ look: "quiet", detail: "stopped", says: "You stopped it." });
    // its failure was seen: only the changes are left
    expect(view({ state: "failed", changes: "waiting" }, second, { fresh: false })).toMatchObject({ look: "quiet", detail: "failed · changes to take" });
  });
  test("a repeat in the chat has rounds; a run from before steps were kept shows those it took", () => {
    expect(view({}, [], { round: { iteration: 2, max: 5 } }).detail).toBe("round 2 of 5");
    expect(view({ plan: undefined }, [div("Review", "work"), div("Tests", "work")]).steps.map((s) => s.name)).toEqual(["Review", "Tests"]);
  });
  test("the plan: the way on before the way back, without its start, its ends and a group's branches", () => {
    const n = (id: string, over: Partial<LoopNode> = {}) => ({ id, kind: "agent", label: id, agent: "", instructions: "", x: 0, y: 0, ...over }) as LoopNode;
    const g: LoopGraph = { ...newLoop("x"), start: "s", nodes: [n("s", { kind: "event", on: "commit" } as never), n("fix"), n("test"), n("both", { kind: "parallel" } as never), n("a", { group: "both" } as never), n("end", { kind: "end" } as never)], edges: [{ id: "1", from: "s", to: "test", when: "always" }, { id: "2", from: "test", to: "fix", when: "fail" }, { id: "3", from: "test", to: "both", when: "pass" }, { id: "4", from: "fix", to: "test", when: "always" }, { id: "5", from: "both", to: "end", when: "always" }] };
    expect(planOf(g)).toEqual(["test", "both", "fix"]);
  });
  test("the bars never take more than their place", () => {
    for (let n = 1; n <= 24; n++) expect(barWidth(n)).toBeGreaterThanOrEqual(2);
    expect(barWidth(4)).toBe(12);
    expect(12 * barWidth(12) + 11 * 2).toBeLessThanOrEqual(72);
  });
});

describe("the card", () => {
  const card = () => useFlowPill.getState().card?.by;
  const put = (over: Partial<FlowRun> = {}) => useFlowRuns.setState({ runs: { [ROOT]: [run(over)] } });
  const ask = (item?: AgentItem) => updateConv(ROOT, "r1", () => ({ items: [div("Fix", "check"), ...(item ? [item] : [])], running: true }));
  test("IDE-68 it opens when a flow starts by itself, again when it asks, and closes once answered", async () => {
    stop = startFlowPill();
    put();
    await settle();
    expect(card()).toBe("start");
    expect(CARD_MS).toBe(6000);
    useFlowPill.setState({ card: undefined });
    ask(asks);
    await settle();
    expect(card()).toBe("asks");
    expect(pillAsks(flow(), useThreads.getState().byProject[ROOT]!.conv.r1 as never).map((a) => a.item.id)).toEqual(["c1"]);
    ask({ ...asks, state: "approved" } as AgentItem);
    await settle();
    expect(card()).toBeUndefined();
  });
  test("IDE-68 one you started doesn't open it, but its question does; closed, the same question doesn't open it again", async () => {
    stop = startFlowPill();
    put({ byHand: true });
    await settle();
    expect(card()).toBeUndefined();
    ask(asks);
    await settle();
    expect(card()).toBe("asks");
    putAway(flow({ byHand: true }));
    updateConv(ROOT, "r1", (c) => ({ items: [...c.items, { kind: "text", text: "…" }] }));
    await settle();
    expect(card()).toBeUndefined();
  });
  test("IDE-67 a failure stays until its run is opened", async () => {
    stop = startFlowPill();
    put();
    await settle();
    put({ state: "failed", endedAt: 2 });
    await settle();
    expect(Object.keys(useFlowPill.getState().news)).toEqual([`${ROOT}\nr1`]);
    goToFlow(flow({ state: "failed" }));
    await settle();
    expect(useFlowPill.getState().news).toEqual({});
    expect(useFlowRuns.getState().shown).toBe("r1");
    expect(useExplorer.getState().pluginSpace?.view).toBe("flows");
  });
  test("IDE-67 a flow in the chat has the pill too, to its end", async () => {
    stop = startFlowPill();
    useThreads.setState({ shown: { root: ROOT, thread: "main" } });
    useAgent.setState({ items: [div(undefined, "stopped", "an earlier one")] });
    useLoop.setState({ running: true, flow: { root: ROOT, thread: "main", name: "Review", plan: PLAN, at: 3, from: 1, own: false } });
    expect(useFlowPill.getState().chat).toMatchObject({ state: "running", name: "Review" });
    useAgent.setState((s) => ({ items: [...s.items, div("Review", "work"), div(undefined, "passed", "Passed after 1 step")] }));
    useLoop.setState({ running: false });
    expect(useFlowPill.getState().chat).toMatchObject({ state: "passed" });
  });
});

describe("the menus and the column", () => {
  test("IDE-67 what the pill says isn't counted beside it", () => {
    const of = (d: string) => (d === "/fp-copy" ? ROOT : d);
    const waits = (ids: string[]) => besidesPill([ROOT, "/fp-copy", OTHER], { root: ROOT, id: "r1" }, of, () => ids);
    expect(waits(["r1"])).toEqual([OTHER]);
    expect(waits(["r1", "main"])).toEqual([ROOT, "/fp-copy", OTHER]);
    expect(besidesPill([ROOT], undefined, of, () => ["main"])).toEqual([ROOT]);
  });
  test("IDE-69 the chip's menu: in or out, then the file's own actions", () => {
    const ref = { id: "a.tsx", kind: "file", label: "a.tsx", path: "a.tsx" } as AgentRef;
    expect(labels(pointedEntries([ref], false))[0]).toBe("Include it");
    expect(labels(pointedEntries([ref], true))[0]).toBe("Don't include it");
    expect(labels(pointedEntries([ref, { ...ref, id: "b.tsx" }], true))).toEqual(["Don't include it", "|", "Copy their paths"]);
  });
  const labels = (es: MenuEntry[]) => es.map((e) => ("label" in e ? String(e.label) : "|"));
  test("the pill's menu: a run's here, what needs no project elsewhere, the chat's flow", () => {
    useFlowRuns.setState({ runs: { [ROOT]: [run()], [OTHER]: [run({ id: "o" })] } });
    expect(labels(pillEntries(flow(), undefined)).slice(0, 2)).toEqual(["Show the run", "Stop"]);
    const away = pillFlow({ runs: { [OTHER]: [run({ id: "o" })] }, news: {}, root: ROOT })!.flow;
    expect(labels(pillEntries(away, undefined))).toEqual(["Show the run", "Stop", "|", "Copy how it went"]);
    expect(labels(pillEntries({ root: ROOT, id: "main", name: "Review", why: "w", state: "failed", plan: [], from: 0, at: 1 }, undefined))).toEqual(["Show the chat", "|", "Copy how it went", "|", "Put it away"]);
  });
  test("IDE-70 a press on a flow lists its runs, the newest open; a run shown from elsewhere brings every flow's back", () => {
    const mine = run({ id: "m", state: "passed" });
    const others = run({ id: "x", flow: "other", state: "passed" });
    useFlowRuns.setState({ runs: { [ROOT]: [others, mine] } });
    useLoopEditor.getState().openLoop(ROOT, newLoop("nightly"));
    const of = flowId(ROOT, "project", "nightly");
    showRunsOf(of);
    expect(useLoopEditor.getState().open).toBeUndefined();
    expect(columnRuns([others, mine], useFlowRuns.getState().of, ROOT)).toEqual([mine]);
    showFlows("m");
    expect(useFlowRuns.getState()).toMatchObject({ of, shown: "m" });
    showFlows("x");
    expect(useFlowRuns.getState()).toMatchObject({ of: undefined, shown: "x" });
    // another project's pick lists everything here
    expect(columnRuns([others, mine], flowId(OTHER, "project", "nightly"), ROOT)).toHaveLength(2);
    expect(labels(columnEntries(ROOT, newLoop("nightly")))).toEqual(["Run now", "Open in the flow editor", "Show the runs of all flows", "|", "Copy how they went"]);
    expect(labels(columnEntries(ROOT, undefined))).toEqual(["Copy how they went"]);
  });
});
