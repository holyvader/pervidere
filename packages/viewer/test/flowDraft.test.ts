import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { LoopGraph } from "@pervidere/schema";
import { fakeFlow, FLOW_FENCE as SAID, flowBlock } from "../../scanner/src/flowDraft.ts";
import { parseLoop } from "../../scanner/src/agentLoops.ts";
import { changeEntries, flowCardEntries, noteEntries, startEntries } from "../src/components/loops/flowDrawMenu.tsx";
import { drawnFlow, type DrawnFlow, FLOW_FENCE, flowBlocks, flowChanges, sameFlow } from "../src/lib/flowDraft.ts";
import { drawnState, openDrawn, placeOf, turnDrew } from "../src/lib/flowDraw.ts";
import { currentGraph, draftKey, isUnsaved, useLoopEditor } from "../src/lib/loopEditor.ts";
import { useLoopFiles } from "../src/lib/loopFiles.ts";
import { newLoop, validateLoop } from "../src/lib/loopGraph.ts";
import { threadHooks, useAgent } from "../src/lib/agent.ts";

const ok = (v: DrawnFlow | string): DrawnFlow => {
  if (typeof v === "string") throw new Error(v);
  return v;
};
const text = (name = "update") => JSON.stringify(fakeFlow(name));
const flow = () => ok(drawnFlow(text())).graph;
const more = (f: (v: any) => void, from: unknown = fakeFlow("update")) => {
  const v = structuredClone(from);
  f(v);
  return JSON.stringify(v);
};
const values = (es: { type?: string; value?: string }[]) => es.filter((e) => e.type !== "separator").map((e) => e.value);

describe("drawnFlow", () => {
  test("the assistant and the app name the block the same", () => {
    expect(FLOW_FENCE).toBe(SAID);
    expect(flowBlocks(`Here.\n\n${flowBlock({ name: "a" })}\n\nDone.`)).toEqual(['{\n  "name": "a"\n}\n']);
    expect(flowBlocks("```json\n{}\n```")).toEqual([]);
  });

  test("a new flow is laid out, valid, and what the server saves", () => {
    const g = flow();
    expect(validateLoop(g, { agents: [], scripts: ["test"] }).filter((p) => p.level === "error")).toEqual([]);
    expect(parseLoop(g)).toEqual(g);
    expect(new Set(g.nodes.map((n) => `${n.x},${n.y}`)).size).toBe(g.nodes.length);
  });

  test("a fence or words around the JSON don't matter; no JSON is said", () => {
    expect(ok(drawnFlow(`Sure:\n${flowBlock(fakeFlow("update"))}\nThere.`)).graph).toEqual(flow());
    expect(drawnFlow("I can't.")).toBe("The answer holds no flow.");
    expect(drawnFlow("{ half")).toBe("The answer holds no flow.");
  });

  test("only the app's own steps: another kind, event or action is refused, unknown fields are dropped", () => {
    expect(drawnFlow(more((v) => (v.nodes[1].kind = "http")))).toContain('no kind of step "http"');
    expect(drawnFlow(more((v) => (v.nodes[0].on = "moon")))).toContain('no event "moon"');
    expect(drawnFlow(more((v) => (v.nodes[4].do = "delete")))).toContain('no action "delete"');
    expect(drawnFlow(more((v) => (v.nodes[0].every = { every: "minutes" })))).toContain("its times can't be read");
    const g = ok(drawnFlow(more((v) => Object.assign(v.nodes[1], { tree: true, writes: "../x", bypass: true })))).graph;
    expect(Object.keys(g.nodes[1]!).sort()).toEqual(["agent", "id", "instructions", "kind", "label", "x", "y"]);
  });

  test("the built-in steps keep their own names, a step inside a group is read only", () => {
    const g = ok(
      drawnFlow(
        JSON.stringify({ name: "r", start: "w", nodes: [{ id: "w", kind: "event", on: "push", label: "Whenever" }, { id: "p", kind: "parallel", join: "any", label: "Both" }, { id: "a", kind: "agent", group: "p", label: "A" }, { id: "b", kind: "agent", group: "p", label: "B" }], edges: [{ from: "w", to: "p" }] }),
      ),
    ).graph;
    expect(g.nodes[0]!.label).toBe("Push");
    expect(g.nodes.filter((n) => n.kind === "agent").every((n) => n.kind === "agent" && n.readOnly)).toBe(true);
    expect(validateLoop(g).filter((p) => p.level === "error")).toEqual([]);
  });

  test("broken connections are said", () => {
    expect(drawnFlow(more((v) => (v.edges[0].to = "nowhere")))).toContain("isn't there");
    expect(drawnFlow(more((v) => (v.edges[3].when = "pass")))).toContain("taken at the same time");
  });

  test("a changed flow keeps its places and what an assistant can't set", () => {
    const base: LoopGraph = { ...flow(), handoff: ".handoff/x", layout: "TB" };
    base.nodes = base.nodes.map((n, i) => ({ ...n, x: i * 7, y: i * 300, ...(n.kind === "agent" && n.id === "update" ? { writes: "plan.md", verdict: { pass: "YES", fail: "NO" } } : {}) }));
    const g = ok(drawnFlow(JSON.stringify(fakeFlow("update", base)), { base })).graph;
    expect(g.handoff).toBe(".handoff/x");
    expect(g.layout).toBe("TB");
    for (const n of g.nodes.filter((x) => x.id !== "look" && x.id !== "when")) expect(n).toEqual(base.nodes.find((b) => b.id === n.id)!);
    const look = g.nodes.find((n) => n.id === "look")!;
    expect(base.nodes.some((b) => Math.abs(b.x - look.x) < 156 && Math.abs(b.y - look.y) < 72)).toBe(false);
  });
});

test("flowChanges says what changed, in words; places don't count", () => {
  const a = flow();
  const b = ok(drawnFlow(JSON.stringify(fakeFlow("update", a)), { base: a })).graph;
  expect(flowChanges(a, b).map((c) => [c.kind, c.title, c.text])).toEqual([
    ["changed", "Schedule", ["Weekdays at 07:00 → Every Monday at 07:00"]],
    ["added", "Look at it", ["After Push branch"]],
    ["removed", "Open PR / MR", ["No longer in the flow"]],
  ]);
  expect(sameFlow(a, { ...a, nodes: a.nodes.map((n) => ({ ...n, x: n.x + 50 })) })).toBe(true);
  const c = { ...a, edges: a.edges.map((e) => (e.max ? { ...e, max: 3 } : e)) };
  expect(flowChanges(a, c)).toHaveLength(1);
});

describe("in the editor", () => {
  const ed = () => useLoopEditor.getState();
  const files = useLoopFiles.getState();
  const agent = useAgent.getState();
  const hooks = { ...threadHooks };
  const loads = (loops: LoopGraph[]) => useLoopFiles.setState({ root: "/p", loops: loops.map((graph) => ({ name: graph.name, scope: "project" as const, steps: 1, graph })), load: async () => {} });
  let sent: string[] = [];
  const realFetch = globalThis.fetch;
  beforeEach(() => {
    sent = [];
    globalThis.fetch = (async (u: string) => (sent.push(String(u)), new Response("{}"))) as unknown as typeof fetch;
    useLoopEditor.setState({ drafts: {}, open: undefined, current: undefined, notice: undefined });
    loads([]);
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    useLoopFiles.setState(files, true);
    useAgent.setState(agent, true);
    Object.assign(threadHooks, hooks);
  });

  test("IDE-22 a drawn flow opens as an unsaved draft, and nothing is written", async () => {
    await openDrawn("/p", text(), "Claude", "make it");
    expect(ed().open).toBe("/p");
    expect(currentGraph(ed())).toEqual(flow());
    const d = ed().drafts[draftKey("/p", "update")]!;
    expect(d.saved).toBeUndefined();
    expect(d.before).toBeUndefined();
    expect(isUnsaved(d)).toBe(true);
    expect(d.drawn).toMatchObject({ by: "Claude", asked: "make it" });
    expect(d.drawn!.notes).toHaveLength(2);
    expect(sent).toEqual([]);
  });

  test("IDE-22 changes to a flow that has steps wait for Keep: until then nothing saves or edits it, and Undo brings it back", async () => {
    const was = flow();
    ed().openLoop("/p", was, was);
    const next = ok(drawnFlow(JSON.stringify(fakeFlow("update", was)), { base: was }));
    expect(ed().putDrawn(next.graph, { by: "Claude", asked: "Mondays", notes: [] })).toBe(true);
    let saves = 0;
    expect(await ed().saveDraft(async () => void saves++)).toBe("Keep or undo the changes first.");
    ed().patchStep("fix", { label: "Repair" });
    expect(ed().removeStep("fix")).toBe(false);
    expect(currentGraph(ed())).toEqual(next.graph);
    expect(saves).toBe(0);
    ed().undoChanges();
    expect(currentGraph(ed())).toEqual(was);
    expect(isUnsaved(ed().drafts[ed().current!])).toBe(false);
    ed().putDrawn(next.graph, { by: "Claude", asked: "Mondays", notes: [] });
    ed().keepChanges();
    expect(await ed().saveDraft(async () => void saves++)).toBe("Saved");
    expect(saves).toBe(1);
  });

  test("a second change before the first is kept is undone with it; one that changes nothing leaves nothing to keep", () => {
    const was = flow();
    ed().openLoop("/p", was, was);
    ed().putDrawn({ ...was, max: 3 }, { by: "Claude", asked: "a", notes: [] });
    ed().putDrawn({ ...was, max: 3, description: "b" }, { by: "Claude", asked: "b", notes: [] });
    ed().undoChanges();
    expect(currentGraph(ed())).toEqual(was);
    expect(ed().putDrawn(was, { by: "Claude", asked: "c", notes: [] })).toBe(false);
    expect(ed().drafts[ed().current!]!.before).toBeUndefined();
  });

  test("a flow of that name is saved: the chat's one comes as changes to it, and opened again it is as you left it", async () => {
    const saved = { ...flow(), max: 9 };
    loads([saved]);
    const drawn = ok(drawnFlow(text()));
    expect(drawnState(drawn, placeOf("/p", "update"), text())).toBe("differs");
    await openDrawn("/p", text(), "Claude", "");
    expect(ed().drafts[ed().current!]!.before).toEqual(saved);
    ed().keepChanges();
    ed().patchStep("fix", { label: "Repair" });
    ed().close();
    await openDrawn("/p", text(), "Claude", "");
    expect(currentGraph(ed())!.nodes.find((n) => n.id === "fix")!.label).toBe("Repair");
    expect(ed().drafts[ed().current!]!.before).toBeUndefined();
  });

  const answered = (item: object, end: object = { kind: "end", ok: true }) => {
    threadHooks.key = () => ({ root: "/p", thread: "main" });
    threadHooks.get = () => useAgent.getState();
    useAgent.setState({ items: [{ kind: "user", text: "make it" }, item, end] as never });
  };
  const said = () => ({ kind: "text", text: `Here.\n\n${flowBlock(fakeFlow("update"))}` });

  test("a turn that drew a flow opens it; a stopped one, or another conversation's, doesn't", async () => {
    answered(said(), { kind: "end", ok: false, stopped: true });
    await turnDrew("/p", "main");
    expect(ed().open).toBeUndefined();
    answered(said());
    await turnDrew("/p", "other");
    expect(ed().open).toBeUndefined();
    await turnDrew("/p", "main");
    expect(currentGraph(ed())!.name).toBe("update");
    expect(ed().drafts[ed().current!]!.drawn!.asked).toBe("make it");
  });

  test("a flow you haven't saved stays open: the new one waits in the chat", async () => {
    ed().openLoop("/p", { ...flow(), name: "mine" });
    answered(said());
    await turnDrew("/p", "main");
    expect(currentGraph(ed())!.name).toBe("mine");
    expect(ed().notice).toContain('drew "update"');
  });

  test("the menus: the card, a change, a note, an empty flow", () => {
    const f = ok(drawnFlow(text()));
    ed().openLoop("/p", newLoop("x"));
    expect(values(flowCardEntries(f, { label: "Open flow", go: () => {} }, () => {}))).toEqual(["open", "save", "copy-name", "copy-json"]);
    expect(values(flowCardEntries(f, { label: "Open flow", go: () => {} }))).toEqual(["open", "copy-name", "copy-json"]);
    const change = { kind: "added" as const, step: "a", title: "A", text: ["After B"] };
    expect(values(changeEntries([change], change))).toEqual(["show", "keep", "undo", "copy"]);
    expect(values(changeEntries([change], { ...change, kind: "removed" }))).toEqual(["keep", "undo", "copy"]);
    expect(values(noteEntries(f.notes[0]!))).toEqual(["show", "copy"]);
    expect(values(startEntries(() => {}))).toEqual(["empty"]);
  });
});
