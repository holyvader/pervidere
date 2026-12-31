import { describe, expect, test } from "bun:test";
import type { LoopEdge, LoopGraph, LoopNode } from "@pervidere/schema";
import { advance, armedChip, arrangeLoop, asksVerdict, CARD, CELL, endText, graphNext, graphStart, groupSize, joinChip, LOOP_STEPS_MAX, loopVersion, nodeAria, type PromptCtx, type RunAction, type RunState, type StepResult, stepPrompt, stepsOf, validateLoop } from "../src/lib/loopGraph.ts";

/** F1: parallel groups in the pure engine, prompts, validation and layout. */
type Agent = Extract<LoopNode, { kind: "agent" }>;
const agent = (id: string, extra: Partial<Agent> = {}): Agent => ({ id, kind: "agent", label: id, agent: "", instructions: "", x: 0, y: 0, ...extra });
const branch = (id: string, group: string, extra: Partial<Agent> = {}) => agent(id, { group, readOnly: true, ...extra });
const group = (id: string, join: "all" | "any" = "all"): LoopNode => ({ id, kind: "parallel", label: id, join, x: 0, y: 0 });
const end = (id = "end"): LoopNode => ({ id, kind: "end", label: id, x: 0, y: 0 });
let k = 0;
const edge = (from: string, to: string, when: LoopEdge["when"] = "always", max?: number): LoopEdge => ({ id: `e${k++}`, from, to, when, ...(max ? { max } : {}) });
const graph = (nodes: LoopNode[], edges: LoopEdge[], extra: Partial<LoopGraph> = {}): LoopGraph => ({ version: 2, name: "t", max: 5, layout: "LR", start: nodes[0]!.id, nodes, edges, ...extra });

/** Drives a graph; a group's result is built from per-branch results (the i-th visit takes the i-th). */
function drive(g: LoopGraph, results: Record<string, StepResult[]>, branchRes: Record<string, { ok: boolean; stopped?: boolean; verdict?: "pass" | "fail" }[]> = {}) {
  const order: string[] = [];
  let s: RunState = { at: "", visits: {}, taken: {} };
  let a: RunAction = graphStart(g);
  while (a.kind === "run") {
    s = advance(s, a, g);
    order.push(a.node);
    const at = a.node;
    const node = g.nodes.find((n) => n.id === at)!;
    let r: StepResult;
    if (node.kind === "parallel") {
      const visit = a.visit;
      r = { kind: "parallel", branches: g.nodes.filter((n) => n.kind === "agent" && n.group === node.id).map((b) => ({ id: b.id, ...(branchRes[b.id]?.[Math.min(visit, branchRes[b.id]!.length) - 1] ?? { ok: true }) })) };
    } else {
      const list = results[a.node] ?? [{ kind: "agent", ok: true }];
      r = list[Math.min(a.visit, list.length) - 1]!;
    }
    a = graphNext(g, s, r);
  }
  return { order, end: a, state: s, text: endText(g, s, a) };
}

const reviewsNoVerdict = () => graph([agent("dev"), group("reviews"), branch("r1", "reviews"), branch("r2", "reviews"), branch("r3", "reviews"), end()], [edge("dev", "reviews"), edge("reviews", "end")]);
const reviewsDeciding = (join: "all" | "any" = "all", max?: number) =>
  graph([agent("dev"), group("reviews", join), branch("r1", "reviews"), branch("r2", "reviews"), branch("r3", "reviews"), end()], [edge("dev", "reviews"), edge("reviews", "end", "pass"), edge("reviews", "dev", "fail", max)]);
const ctx = (extra: Partial<PromptCtx> = {}): PromptCtx => ({ visit: 1, task: "Do it", taken: {}, notes: [], written: [], changed: [], ...extra });

describe("the engine (F1)", () => {
  test("F1.1 a group with only an always connection runs its target; no branch is asked for a verdict", () => {
    const g = reviewsNoVerdict();
    const r = drive(g, {});
    expect(r.order).toEqual(["dev", "reviews"]);
    expect(r.end).toMatchObject({ kind: "end", phase: "passed", at: "end" });
    for (const id of ["r1", "r2", "r3"]) expect(stepPrompt(g, g.nodes.find((n) => n.id === id) as Agent, ctx())).not.toContain("VERDICT:");
    expect(asksVerdict(g, "r1")).toBe(false);
  });

  test("F1.2 join all: one fail → the fail connection; all pass → pass; a missing verdict → fail", () => {
    const g = reviewsDeciding("all");
    const s: RunState = advance({ at: "", visits: {}, taken: {} }, { kind: "run", node: "reviews", visit: 1 }, g);
    const res = (v: ("pass" | "fail" | undefined)[]): StepResult => ({ kind: "parallel", branches: v.map((verdict, i) => ({ id: `r${i + 1}`, ok: true, ...(verdict ? { verdict } : {}) })) });
    expect(graphNext(g, s, res(["pass", "fail", "pass"]))).toMatchObject({ kind: "run", node: "dev" });
    expect(graphNext(g, s, res(["pass", "pass", "pass"]))).toMatchObject({ kind: "end", phase: "passed" });
    expect(graphNext(g, s, res(["pass", undefined, "pass"]))).toMatchObject({ kind: "run", node: "dev" });
    expect(stepPrompt(g, g.nodes[2] as Agent, ctx())).toContain("VERDICT: DONE");
  });

  test("F1.3 join any: fail / pass → pass; fail / fail → fail", () => {
    const g = graph([agent("dev"), group("reviews", "any"), branch("r1", "reviews"), branch("r2", "reviews"), end()], [edge("dev", "reviews"), edge("reviews", "end", "pass"), edge("reviews", "dev", "fail")]);
    const s = advance({ at: "", visits: {}, taken: {} }, { kind: "run", node: "reviews", visit: 1 }, g);
    const res = (a: "pass" | "fail", b: "pass" | "fail"): StepResult => ({ kind: "parallel", branches: [{ id: "r1", ok: true, verdict: a }, { id: "r2", ok: true, verdict: b }] });
    expect(graphNext(g, s, res("fail", "pass"))).toMatchObject({ kind: "end", phase: "passed" });
    expect(graphNext(g, s, res("fail", "fail"))).toMatchObject({ kind: "run", node: "dev" });
  });

  test("F1.4 / F1.4b / F1.5 a failed branch, fail fast's stopped siblings, a stop", () => {
    const g = reviewsNoVerdict();
    const r = drive(g, {}, { r2: [{ ok: false }] });
    expect(r.end).toEqual({ kind: "end", phase: "stopped", at: "reviews", from: "reviews", reason: "turn", branch: "r2" });
    expect(r.text).toBe('Flow stopped: "r2" didn\'t finish');
    // A5: the failed branch wins over the siblings fail fast stopped, in branch order
    const s = advance({ at: "", visits: {}, taken: {} }, { kind: "run", node: "reviews", visit: 1 }, g);
    expect(graphNext(g, s, { kind: "parallel", branches: [{ id: "r1", ok: false }, { id: "r2", ok: false, stopped: true }, { id: "r3", ok: true }] })).toMatchObject({ reason: "turn", branch: "r1" });
    expect(graphNext(g, s, { kind: "parallel", branches: [{ id: "r1", ok: false, stopped: true }, { id: "r2", ok: false }, { id: "r3", ok: true }] })).toMatchObject({ reason: "turn", branch: "r2" });
    const stopped = drive(g, {}, { r1: [{ ok: false, stopped: true }] });
    expect(stopped.text).toBe("Flow stopped");
    expect(graphNext(g, s, { kind: "stop" })).toMatchObject({ phase: "stopped" });
  });

  test("F1.6 a fail connection with limit 2 out of a group ends at its third fail with the limit text", () => {
    const g = reviewsDeciding("all", 2);
    const r = drive(g, {}, { r1: [{ ok: true, verdict: "fail" }] });
    expect(r.order).toEqual(["dev", "reviews", "dev", "reviews", "dev", "reviews"]);
    expect(r.text).toBe('Stopped: "reviews" → "dev" reached its limit of 2');
  });

  test("F1.7 steps count branches, not groups: a 3-branch group and 4 other steps = 7", () => {
    const g = graph([agent("a"), agent("b"), group("reviews"), branch("r1", "reviews"), branch("r2", "reviews"), branch("r3", "reviews"), agent("c"), agent("d"), end()], [edge("a", "b"), edge("b", "reviews"), edge("reviews", "c"), edge("c", "d"), edge("d", "end")]);
    expect(drive(g, {}).text).toBe("Passed after 7 steps");
    expect(stepsOf(g)).toBe(7);
  });

  test("the 50-step cap counts a group's branches before it starts", () => {
    const g = graph([agent("dev"), group("reviews"), branch("r1", "reviews"), branch("r2", "reviews"), branch("r3", "reviews")], [edge("dev", "reviews"), edge("reviews", "dev")], { max: 10 });
    const s: RunState = { at: "dev", visits: { dev: 10, reviews: 9, r1: 9, r2: 9, r3: 9 }, taken: {} }; // 37 taken
    expect(graphNext(g, s, { kind: "agent", ok: true })).toMatchObject({ kind: "run", node: "reviews" });
    const full: RunState = { at: "dev", visits: { dev: LOOP_STEPS_MAX - 2 }, taken: {} };
    expect(graphNext({ ...g, max: 99 }, full, { kind: "agent", ok: true })).toMatchObject({ kind: "end", reason: "steps" });
  });
});

describe("prompts (F1.8, F1.9)", () => {
  const g = graph(
    [agent("dev", { writes: "dev.md" }), group("reviews"), branch("pm", "reviews", { readOnly: false, writes: "pm-{round}.md" }), branch("biz", "reviews", { readOnly: false, writes: "biz-{round}.md" }), branch("perf", "reviews"), agent("fix"), end()],
    [edge("dev", "reviews"), edge("reviews", "fix"), edge("fix", "end")],
    { handoff: ".handoff/t" },
  );
  test("F1.8 a branch in round 2: its round, its two siblings, its own file for round 2, no sibling's file", () => {
    const pm = g.nodes[2] as Agent;
    const p = stepPrompt(g, pm, ctx({ visit: 2, written: [{ file: "dev.md", by: "dev", round: 2 }] }));
    expect(p.startsWith('Round 2 of 5 · step "pm"')).toBe(true);
    expect(p).toContain('You run in parallel with: "biz", "perf". Don\'t wait for or read their results.');
    expect(p).toContain("Change no project file; write only in .handoff/t/pm-2.md.");
    expect(p).toContain("Write your result to .handoff/t/pm-2.md.");
    expect(p).toContain("- dev.md (by \"dev\", round 2)");
    expect(p).not.toContain("biz-");
    // a read-only branch isn't told about a file
    expect(stepPrompt(g, g.nodes[4] as Agent, ctx())).not.toContain("Change no project file");
  });
  test("F1.9 the step after a group gets each branch's file in branch order, or the end of its reply", () => {
    const p = stepPrompt(g, g.nodes[5] as Agent, ctx({ prev: { label: "reviews", kind: "parallel", outcome: "failed", branches: [{ label: "pm", outcome: "finished", file: "pm-1.md" }, { label: "biz", outcome: "finished", file: "biz-1.md" }, { label: "perf", outcome: "finished", text: "All fine" }] } }));
    expect(p).toContain('From the previous step, "reviews" (parallel: failed):\n- "pm" (finished): Its result is in .handoff/t/pm-1.md.\n- "biz" (finished): Its result is in .handoff/t/biz-1.md.\n- "perf" (finished): All fine');
  });
});

describe("validation (F1.10)", () => {
  const ok = () => graph([agent("dev"), group("g"), branch("a", "g"), branch("b", "g", { readOnly: false, writes: "b.md" }), end()], [edge("dev", "g"), edge("g", "end")], { handoff: ".h" });
  const msgs = (g: LoopGraph) => validateLoop(g).filter((p) => p.level === "error").map((p) => [p.node, p.message]);
  test("a valid group has no problem, its branches aren't 'unreached'", () => {
    expect(validateLoop(ok())).toEqual([]);
  });
  test("P1 at least 2, at most 4 branches", () => {
    const g = ok();
    expect(msgs({ ...g, nodes: g.nodes.filter((n) => n.id !== "b") })).toEqual([["g", "A parallel group needs at least 2 steps."]]);
    expect(msgs({ ...g, nodes: [...g.nodes, branch("c", "g"), branch("d", "g"), branch("e", "g")] })).toEqual([["g", "At most 4 steps run in parallel."]]);
  });
  test("P2 a branch that would edit project files", () => {
    const g = ok();
    expect(msgs({ ...g, nodes: g.nodes.map((n) => (n.id === "a" ? { ...n, readOnly: false } : n)) })).toEqual([["a", "A parallel step can't edit project files: make it read only, give it a file to write, or let it edit its own copy."]]);
  });
  test("P3 two branches writing one file: both marked", () => {
    const g = ok();
    expect(msgs({ ...g, nodes: g.nodes.map((n) => (n.id === "a" ? { ...n, readOnly: false, writes: "b.md" } : n)) })).toEqual([["a", 'Two parallel steps write "b.md".'], ["b", 'Two parallel steps write "b.md".']]);
  });
  test("S5 P3 compares the files the templates resolve to: a round and a letter case", () => {
    const g = ok();
    const writes = (a: string, b: string) => msgs({ ...g, nodes: g.nodes.map((n) => (n.id === "a" ? { ...n, readOnly: false, writes: a } : n.id === "b" ? { ...n, writes: b } : n)) });
    expect(writes("r-{round}.md", "r-1.md")).toEqual([["a", 'Two parallel steps write "r-{round}.md".'], ["b", 'Two parallel steps write "r-1.md".']]);
    expect(writes("A.md", "a.md")).toEqual([["a", 'Two parallel steps write "A.md".'], ["b", 'Two parallel steps write "a.md".']]);
    expect(writes("a{round}.md", "a1{round}.md")).toEqual([]); // same round for both: a1.md vs a11.md never meet
    expect(writes("r-{round}.md", "s-{round}.md")).toEqual([]);
  });
  test("P4 the start can't be a group or a branch", () => {
    expect(msgs({ ...ok(), start: "g" })[0]).toEqual(["g", "The start can't be a parallel group or one of its steps."]);
    expect(msgs({ ...ok(), start: "a" })[0]).toEqual(["a", "The start can't be a parallel group or one of its steps."]);
  });
  test("P5 a connection at a branch; P6 a branch naming no group", () => {
    const g = ok();
    expect(msgs({ ...g, edges: [...g.edges, edge("a", "end")] })).toEqual([["a", "Connect the group, not a step inside it."]]);
    expect(msgs({ ...g, nodes: [...g.nodes, agent("x", { group: "nope", readOnly: true })] })).toEqual([["x", "This step names a group that doesn't exist."]]);
  });
});

describe("layout and words (F1.11)", () => {
  const overlap = (g: LoopGraph) => {
    // absolute boxes (branches relative to their group)
    const box = (n: LoopNode) => {
      const parent = n.kind === "agent" && n.group ? g.nodes.find((x) => x.id === n.group)! : undefined;
      const size = n.kind === "parallel" ? groupSize(g.nodes.filter((x) => x.kind === "agent" && x.group === n.id).length, g.layout) : CARD;
      return { x: n.x + (parent?.x ?? 0), y: n.y + (parent?.y ?? 0), w: size.w, h: size.h, parent: parent?.id };
    };
    const tops = g.nodes.filter((n) => !(n.kind === "agent" && n.group)).map(box);
    const hits = (a: ReturnType<typeof box>, b: ReturnType<typeof box>) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    const branches = g.nodes.filter((n) => n.kind === "agent" && n.group).map(box);
    const inside = branches.every((b) => {
      const p = box(g.nodes.find((x) => x.id === b.parent)!);
      return b.x >= p.x && b.y >= p.y && b.x + b.w <= p.x + p.w && b.y + b.h <= p.y + p.h;
    });
    return { tops: tops.some((a, i) => tops.some((b, j) => i < j && hits(a, b))), branches: branches.some((a, i) => branches.some((b, j) => i < j && hits(a, b))), inside };
  };
  for (const layout of ["LR", "TB"] as const)
    test(`F1.11 ${layout}: no two cards on one place, branches inside their frame, the chain straight`, () => {
      const g = arrangeLoop(graph([agent("dev"), group("reviews"), branch("r1", "reviews"), branch("r2", "reviews"), branch("r3", "reviews"), agent("fix"), end()], [edge("dev", "reviews"), edge("reviews", "fix"), edge("fix", "end"), edge("fix", "dev", "fail")], { layout }));
      expect(overlap(g)).toEqual({ tops: false, branches: false, inside: true });
      const dev = g.nodes[0]!;
      const reviews = g.nodes[1]!;
      const size = groupSize(3, layout);
      if (layout === "LR") expect(dev.y + CARD.h / 2).toBe(reviews.y + size.h / 2);
      else expect(dev.x + CARD.w / 2).toBe(reviews.x + size.w / 2);
    });
  test("a graph without groups is a straight row", () => {
    const g = arrangeLoop(graph([agent("a"), agent("b"), end()], [edge("a", "b"), edge("b", "end")], { version: 1 }));
    expect(g.nodes.map((n) => [n.x, n.y])).toEqual([[0, 0], [CELL.w, 0], [2 * CELL.w, 0]]);
  });
  test("chips, aria, version", () => {
    const g = reviewsDeciding("any");
    expect(joinChip(g, g.nodes[1] as Extract<LoopNode, { kind: "parallel" }>)).toBe("3 in parallel · any approves");
    expect(joinChip(reviewsNoVerdict(), reviewsNoVerdict().nodes[1] as Extract<LoopNode, { kind: "parallel" }>)).toBe("3 in parallel · waits for all");
    expect(nodeAria(reviewsNoVerdict(), reviewsNoVerdict().nodes[1]!)).toBe("Parallel group reviews, 3 steps: r1, r2, r3. Waits for all. Goes to end always.");
    expect(nodeAria(g, g.nodes[2]!)).toBe("Step r1, role Default, in parallel group reviews, read only.");
    expect(armedChip(g, "edit")).toBe("Flow: t · 4 steps · max 5 · 3 in parallel");
    expect(loopVersion(g)).toBe(2);
    expect(loopVersion({ nodes: [agent("a")], edges: [], start: "a" })).toBe(1);
  });
});
