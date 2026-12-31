import { beforeEach, describe, expect, test } from "bun:test";
import type { LoopEdge, LoopGraph, LoopNode, LoopWhen } from "@pervidere/schema";
import { severalEntries, stepEntries } from "../src/components/loops/loopMenu.tsx";
import { groupCheck, groupSteps, lineUp, rectsOf, removeSteps, runOrder, ungroupSteps } from "../src/lib/loopEdits.ts";
import { currentGraph, pickedIds, useLoopEditor } from "../src/lib/loopEditor.ts";
import { arrangeLoop, CELL, newLoop, validateLoop } from "../src/lib/loopGraph.ts";

const agent = (id: string, extra: object = {}): LoopNode => ({ id, kind: "agent", label: id, agent: "", instructions: "", x: 0, y: 0, ...extra });
const end: LoopNode = { id: "end", kind: "end", label: "end", x: 0, y: 0 };
const edges = (list: [string, string, LoopWhen?, number?][]): LoopEdge[] => list.map(([from, to, when = "always", max], i) => ({ id: `e${i}`, from, to, when, ...(max ? { max } : {}) }));
const flow = (nodes: LoopNode[], list: [string, string, LoopWhen?, number?][]): LoopGraph => arrangeLoop({ ...newLoop("t"), start: nodes[0]!.id, nodes, edges: edges(list) });
/** dev → review → security → end; review sends back to dev, at most 3 times. */
const chain = () => flow([agent("dev"), agent("review", { readOnly: true }), agent("security"), end], [["dev", "review"], ["review", "security", "pass"], ["review", "dev", "fail", 3], ["security", "end"]]);

const st = () => useLoopEditor.getState();
const g = () => currentGraph(st())!;
const openWith = (graph: LoopGraph) => {
  useLoopEditor.setState({ drafts: {}, history: {}, open: undefined, current: undefined, selected: undefined, several: [], edge: undefined });
  st().openLoop("/p", graph);
};
const values = (es: ReturnType<typeof severalEntries>) => es.map((e) => (e.type === "separator" ? "|" : "value" in e ? e.value : ""));
const entry = (es: ReturnType<typeof severalEntries>, value: string) => es.find((e) => "value" in e && e.value === value) as unknown as { label: string; disabled?: boolean; note?: string; onSelect: () => void };

describe("IDE-202 several steps of a flow", () => {
  beforeEach(() => openWith(chain()));
  test("IDE-202 a step is added to the selection and taken out of it again; one left is the selected one", () => {
    st().select("dev");
    st().toggle("review");
    expect(pickedIds(st())).toEqual(["dev", "review"]);
    expect(st().selected).toBeUndefined();
    st().toggle("dev");
    expect([st().selected, st().several]).toEqual(["review", []]);
  });
  test("IDE-202 they move together, in one step back", () => {
    const at = (id: string) => g().nodes.find((n) => n.id === id)!;
    const was = [at("review").y, at("security").y];
    st().moveAll([{ id: "review", x: at("review").x, y: 300 }, { id: "security", x: at("security").x, y: 300 }]);
    expect([at("review").y, at("security").y]).toEqual([300, 300]);
    st().undo();
    expect([at("review").y, at("security").y]).toEqual(was);
  });
  test("IDE-202 in a row their middles are on one line, in a column under each other", () => {
    const loose = { ...chain(), nodes: chain().nodes.map((n, i) => ({ ...n, x: i * 300, y: i * 37 })) };
    const row = lineUp(loose, ["dev", "review", "end"], true)!;
    const r = rectsOf(row);
    expect(new Set(["dev", "review", "end"].map((id) => r.get(id)!.y + r.get(id)!.h / 2)).size).toBe(1);
    expect(r.get("review")!.x - r.get("dev")!.x).toBe(CELL.w);
    const c = rectsOf(lineUp(loose, ["dev", "review"], false)!);
    expect(c.get("dev")!.x).toBe(c.get("review")!.x);
    expect(c.get("review")!.y).toBeGreaterThan(c.get("dev")!.y + c.get("dev")!.h);
  });
  test("IDE-202 the right-click menu on one of them is about all of them, on another step about that one", () => {
    st().pick(["review", "security"]);
    expect(values(stepEntries("review"))).toEqual(["group", "|", "row", "column", "|", "copy", "|", "ask", "|", "remove"]);
    expect(entry(stepEntries("review"), "remove").label).toBe("Remove 2 steps");
    expect(entry(stepEntries("dev"), "remove").label).toBe("Remove step");
  });
});

describe("IDE-203 what can run in parallel", () => {
  test("IDE-203 two steps become a group that has their connections, without the one between them", () => {
    const before = chain();
    const check = groupCheck(before, ["review", "security"]);
    expect(check).toMatchObject({ ok: true, label: "Group in parallel", why: "Removes the connection between them; the step that edits gets its own copy of the project" });
    const { graph, id } = groupSteps(before, ["review", "security"])!;
    expect(graph.edges.map((e) => [e.from, e.to, e.when, e.max])).toEqual([["dev", id, "always", undefined], [id, "dev", "fail", 3], [id, "end", "always", undefined]]);
    expect(graph.nodes.filter((n) => n.kind === "agent" && n.group === id)).toMatchObject([{ id: "review", readOnly: true }, { id: "security", tree: true }]);
    expect(graph.nodes.find((n) => n.id === "review")).not.toHaveProperty("tree");
    expect(validateLoop(graph, {}).filter((p) => p.node === id)).toEqual([]);
  });
  test("IDE-203 no card is under the new group's frame", () => {
    const f = { ...chain(), nodes: [...chain().nodes, agent("other", { x: CELL.w, y: 110 })] };
    const { graph, id } = groupSteps(f, ["review", "security"])!;
    const r = rectsOf(graph);
    const frame = r.get(id)!;
    for (const [k, c] of r) if (k !== id) expect([k, c.x < frame.x + frame.w && frame.x < c.x + c.w && c.y < frame.y + frame.h && frame.y < c.y + c.h]).toEqual([k, false]);
  });
  test("IDE-203 what can't says why, in the menu too, and nothing changes", () => {
    const wide = flow([agent("s"), ...["a", "b", "c", "d", "e"].map((x) => agent(x)), agent("x"), end], [["a", "x"], ["b", "end"]]);
    const why = (ids: string[], f = wide) => (groupCheck(f, ids).ok ? "ok" : groupCheck(f, ids).why);
    expect(why(["a"])).toBe("Select two or more steps");
    expect(why(["a", "end"])).toBe('Only agent steps run in parallel, and "end" is an end');
    expect(why(["s", "a"])).toBe('"s" is the start, and a group can\'t be: add a Start before it first');
    expect(why(["a", "b", "c", "d", "e"])).toBe("At most 4 steps run in parallel");
    expect(why(["a", "b"])).toBe("They lead to different steps in the same case");
    const grouped = groupSteps(wide, ["c", "d"])!;
    expect(why(["c", "a"], grouped.graph)).toBe('"c" is already in parallel-1');
    expect(groupCheck(grouped.graph, ["e", grouped.id])).toMatchObject({ ok: true, label: "Add to parallel-1" });
    openWith(wide);
    st().pick(["a", "b"]);
    expect(entry(severalEntries(["a", "b"]), "group")).toMatchObject({ disabled: true, note: "They lead to different steps in the same case" });
    expect(st().group(["a", "b"])).toBe(false);
    expect(g()).toEqual(wide);
  });
  test("IDE-203 a group taken apart: its steps one after another, where the group was", () => {
    const { graph, id } = groupSteps(chain(), ["review", "security"])!;
    const { graph: apart, ids } = ungroupSteps(graph, id)!;
    expect(ids).toEqual(["review", "security"]);
    expect(apart.edges.map((e) => [e.from, e.to, e.when])).toEqual([["dev", "review", "always"], ["security", "dev", "fail"], ["security", "end", "always"], ["review", "security", "always"]]);
    expect(apart.nodes.some((n) => n.kind === "parallel" || (n.kind === "agent" && (n.group || n.tree)))).toBe(false);
  });
});

describe("IDE-204 undo in the flow editor", () => {
  beforeEach(() => openWith(chain()));
  test("IDE-204 removing several says what went, and Undo brings it all back", () => {
    const was = g();
    expect(st().removeSteps(["review", "security"])).toBe(true);
    expect(g().nodes.map((n) => n.id)).toEqual(["dev", "end"]);
    expect(st()).toMatchObject({ notice: "Removed 2 steps and 4 connections", noticeUndo: true });
    st().undo();
    expect(g()).toEqual(was);
    expect(st().notice).toBeUndefined();
    st().redo();
    expect(g().nodes).toHaveLength(2);
  });
  test("IDE-204 the start stays while something needs it; a whole flow may go", () => {
    expect(removeSteps(chain(), ["dev"])).toBeUndefined();
    expect(removeSteps(chain(), ["dev", "review", "security", "end"])!.graph).toMatchObject({ start: "", nodes: [], edges: [] });
  });
  test("IDE-204 typing in a field is one step back, and a new change ends Redo", () => {
    for (const t of ["B", "Bu", "Build"]) st().patchStep("dev", { instructions: t });
    st().undo();
    expect(g().nodes[0]).toMatchObject({ instructions: "" });
    st().setLayout("TB");
    st().redo();
    expect(g().nodes[0]).toMatchObject({ instructions: "" });
  });
  test("IDE-204 each flow has its own", () => {
    st().removeConnection("e0");
    st().openLoop("/p", { ...chain(), name: "second" });
    st().undo();
    expect(g().edges).toHaveLength(4);
    st().openLoop("/p", { ...chain(), name: "t" });
    expect(g().edges).toHaveLength(3);
    st().undo();
    expect(g().edges).toHaveLength(4);
  });
});

test("the list goes the way a run does, a group's steps after it, the ends last", () => {
  const { graph } = groupSteps(flow([agent("dev"), end, agent("b"), agent("a")], [["dev", "a"], ["a", "b"], ["b", "end"]]), ["a", "b"])!;
  expect(runOrder(graph).map((n) => n.id)).toEqual(["dev", "parallel-1", "b", "a", "end"]);
});
