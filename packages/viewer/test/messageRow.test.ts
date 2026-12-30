import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import { startsByHand, type LoopGraph } from "@pervidere/schema";
import { effortMenu, flowAskMenu, flowsButtonMenu, repeatMenu, suggestionMenu } from "../src/components/agent/composerMenus.tsx";
import { type AgentItem, EMPTY_CONVERSATION, effortSent, fromRecord, toRecord, useAgent } from "../src/lib/agent.ts";
import { effortBars, effortChoices, effortsOf } from "../src/lib/effort.ts";
import { askedInChat, flowAsk, useAskLater } from "../src/lib/flowAsk.ts";
import { type PillFlow, useFlowPill } from "../src/lib/flowPill.ts";
import { startKinds, useFlowRuns } from "../src/lib/flowRuns.ts";
import { loopVersion, newLoop, repeatLoop, validateLoop } from "../src/lib/loopGraph.ts";
import { removeRepeat, savedRepeats } from "../src/lib/savedRepeats.ts";
import { type BoxNow, suggestionShown } from "../src/lib/suggestion.ts";
import { useExplorer } from "../src/store.ts";

const labels = (l: MenuEntry[]) => l.flatMap((e) => (e.type === "item" ? [e.label] : []));

describe("the effort", () => {
  test("IDE-72 the conversation's effort is sent, else the AI settings'; Gemini gets none", () => {
    expect(effortSent("claude", "high", "low")).toEqual({ effort: "high" });
    expect(effortSent("codex", undefined, "low")).toEqual({ effort: "low" });
    expect(effortSent("claude", undefined, undefined)).toEqual({});
    expect(effortSent("gemini", "high", "low")).toEqual({});
  });
  test("IDE-72 it's kept with the conversation; a new one has none; one the servers refuse is dropped", () => {
    const r = toRecord({ ...EMPTY_CONVERSATION, conversationId: "c", effort: "xhigh" });
    expect(r.effort).toBe("xhigh");
    expect(fromRecord(r).effort).toBe("xhigh");
    expect(fromRecord({ ...r, effort: "huge" }).effort).toBeUndefined();
    expect("effort" in EMPTY_CONVERSATION && EMPTY_CONVERSATION.effort === undefined).toBe(true);
  });
  test("AI-1 each assistant has the levels its tool takes", () => {
    expect(effortsOf("claude").at(-1)).toBe("max");
    // Codex's most is xhigh, and the Gemini CLI has no such setting
    expect(effortsOf("codex").at(-1)).toBe("xhigh");
    expect(effortsOf("gemini")).toEqual([]);
    expect(effortChoices("codex", "Codex", "max")[0]).toMatchObject({ name: "Default", note: "Extra high, as in AI settings", bars: 4 });
    expect(effortChoices("claude", "Claude", undefined)[0]).toMatchObject({ note: "Claude's own choice", bars: 0 });
    expect(effortBars("max")).toBe(5);
  });
  test("its right-click menu", () => {
    let got: unknown = "nothing";
    const m = effortMenu(effortChoices("claude", "Claude", undefined), "high", (e) => (got = e));
    expect(labels(m)).toEqual(["Default", "Low", "Medium", "High", "Extra high", "Max", "Open AI settings"]);
    const max = m.find((e) => e.type === "item" && e.label === "Max");
    if (max?.type === "item") max.onSelect?.();
    expect(got).toBe("max");
  });
});

const on = (id: string, kind: string) => ({ id, kind: "event" as const, on: kind as never, label: id, x: 0, y: 0 });
const step = { id: "a", kind: "agent" as const, label: "a", agent: "", instructions: "x", x: 0, y: 0 };
const flow = (starts: string[]): LoopGraph => ({ ...newLoop("f"), start: starts[0] ?? "a", nodes: [...starts.map((k) => on(k, k)), step], edges: starts.map((k) => ({ id: `e${k}`, from: k, to: "a", when: "always" as const })) });

describe("the flows you start yourself", () => {
  test("IDE-73 with a manual start, also beside another one, or with no event first", () => {
    expect(startsByHand(flow([]))).toBe(true);
    expect(startsByHand(flow(["manual"]))).toBe(true);
    expect(startsByHand(flow(["commit", "manual"]))).toBe(true);
    expect(startsByHand(flow(["commit"]))).toBe(false);
    expect(startsByHand(newLoop("empty"))).toBe(false);
  });
  test("IDE-73 a manual start is nothing to turn on, and needs version 11", () => {
    expect(startKinds(flow(["manual"]))).toEqual([]);
    expect(startKinds(flow(["manual", "commit"]))).toEqual(["commit"]);
    expect(loopVersion(flow(["manual", "commit"]))).toBe(11);
  });
  test("IDE-73 repeats saved before are flows that can run, until they are removed", () => {
    const before = globalThis.localStorage;
    const kept = new Map<string, string>([["pervidere.agentLoops", JSON.stringify({ "/p": [{ name: "Types pass", max: 3, until: { kind: "script", script: "typecheck" } }, { name: "types-pass", max: 2, until: { kind: "review", agent: "reviewer" } }] })]]);
    Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) } });
    try {
      const all = savedRepeats("/p");
      expect(all.map((r) => [r.graph.name, r.graph.title, r.graph.max])).toEqual([["types-pass", "Types pass", 3], ["types-pass-2", "types-pass", 2]]);
      for (const r of all) expect(validateLoop(r.graph, { agents: ["reviewer"], skills: [], scripts: ["typecheck"] }).filter((p) => p.level === "error")).toEqual([]);
      expect(labels(repeatMenu("/p", all[0]!, () => {}, () => {}))).toEqual(["Save as a flow…", "Run with a message…", "Copy name", "Remove"]);
      removeRepeat("/p", "Types pass");
      expect(savedRepeats("/p").map((r) => r.name)).toEqual(["types-pass"]);
    } finally {
      Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: before });
    }
  });
  test("the menu's button: what's armed can be let go from there", () => {
    expect(labels(flowsButtonMenu(undefined, () => {}))).toEqual(["Show in Agents & flows"]);
    expect(labels(flowsButtonMenu(repeatLoop("x", { script: "test" }), () => {}))).toEqual(["Show in Agents & flows", "Don't run the flow", "Copy its name"]);
  });
});

describe("a flow's question over the message box", () => {
  const { snapshot } = useExplorer.getState();
  const before = useAgent.getState();
  const card = { kind: "checkpoint", id: "q1", step: "ok", text: "Go on?", state: "waiting" } as AgentItem;
  const chat = (id: string): PillFlow => ({ root: "/p", id, name: "Gate", why: "You started it", state: "running", plan: ["ok"], from: 0, at: 1 });
  beforeEach(() => {
    useExplorer.setState({ snapshot: { rootDir: "/p" } as never });
    useAgent.setState({ items: [card], running: false, open: true, historyOpen: false });
    useFlowRuns.setState({ runs: {} });
    useAskLater.setState({ id: undefined });
  });
  afterEach(() => {
    useExplorer.setState({ snapshot });
    useAgent.setState({ items: before.items, open: before.open });
    useFlowPill.setState({ chat: undefined });
    useFlowRuns.setState({ runs: {} });
  });
  test("IDE-74 the chat's own flow asks there, and the top bar's card stays closed", () => {
    useFlowPill.setState({ chat: chat("main") });
    expect(flowAsk()).toMatchObject({ here: true, item: { id: "q1" } });
    expect(askedInChat(chat("main"))).toBe(true);
    expect(labels(flowAskMenu(flowAsk()!, () => {}))).toEqual(["Approve", "Copy", "Answer later"]);
    useAgent.setState({ open: false });
    expect(askedInChat(chat("main"))).toBe(false);
  });
  test("IDE-74 answered or put aside, the box is the chat's again; another chat's flow doesn't ask here", () => {
    useFlowPill.setState({ chat: chat("main") });
    useAskLater.setState({ id: "q1" });
    expect(flowAsk()).toBeUndefined();
    expect(askedInChat(chat("main"))).toBe(false);
    useAskLater.setState({ id: undefined });
    useAgent.setState({ items: [{ ...card, state: "approved" } as AgentItem] });
    expect(flowAsk()).toBeUndefined();
    useAgent.setState({ items: [card] });
    useFlowPill.setState({ chat: chat("other") });
    expect(flowAsk()).toBeUndefined();
  });
});

describe("the suggested message", () => {
  const box: BoxNow = { text: "", engine: "claude", taken: false, attached: false, small: false };
  const c = { suggestion: "run the tests", engine: undefined };
  test("IDE-90 it stands in the empty box only, and gives way to whatever else the box is for", () => {
    expect(suggestionShown(c, box)).toBe("run the tests");
    for (const other of [{ text: "r" }, { taken: true }, { attached: true }, { small: true }]) expect(suggestionShown(c, { ...box, ...other })).toBeUndefined();
  });
  test("IDE-90 for each assistant, but not for one that hasn't seen the conversation", () => {
    for (const engine of ["claude", "codex", "gemini"] as const) expect(suggestionShown({ ...c, engine }, { ...box, engine })).toBe("run the tests");
    expect(suggestionShown(c, { ...box, engine: "codex" })).toBeUndefined();
  });
  test("IDE-90 it isn't kept with the conversation, and a new one has none", () => {
    expect(JSON.stringify(toRecord({ ...EMPTY_CONVERSATION, conversationId: "c", suggestion: "run the tests" }))).not.toContain("run the tests");
    expect("suggestion" in EMPTY_CONVERSATION).toBe(true);
  });
  test("IDE-90 its right-click menu; switched off, the one shown goes too", () => {
    const m = suggestionMenu("run the tests", () => {}, () => {});
    expect(labels(m)).toEqual(["Use the suggestion", "Copy", "Dismiss", "Stop suggesting messages"]);
    useAgent.setState({ suggestion: "run the tests" });
    const off = m.find((e) => e.type === "item" && e.value === "off");
    if (off?.type === "item") off.onSelect?.();
    expect([useAgent.getState().suggestNext, useAgent.getState().suggestion]).toEqual([false, undefined]);
    useAgent.getState().setSuggestNext(true);
  });
});
