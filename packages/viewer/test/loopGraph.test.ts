import { describe, expect, test } from "bun:test";
import type { LoopEdge, LoopGraph, LoopNode } from "@pervidere/schema";
import { VERDICT_PROTOCOL } from "../../scanner/src/agentLibrary.ts";
import { echoPrompt } from "../../scanner/src/fakeAgent.ts";
import {
  advance,
  armedChip,
  arrangeLoop,
  changesTo,
  edgeAria,
  endText,
  graphNext,
  graphStart,
  LOOP_VERDICT,
  loopRowChips,
  nodeAria,
  noteWritten,
  type PromptCtx,
  type RunAction,
  type RunState,
  type StepResult,
  stepPrompt,
  stepVerdict,
  validateLoop,
  verdictIn,
  verdictLine,
} from "../src/lib/loopGraph.ts";

// ── builders ─────────────────────────────────────────────────────────────────────────────────────
const agent = (id: string, extra: Partial<Extract<LoopNode, { kind: "agent" }>> = {}): LoopNode => ({ id, kind: "agent", label: id, agent: "", instructions: "", x: 0, y: 0, ...extra });
const script = (id: string, s = "test"): LoopNode => ({ id, kind: "script", label: id, script: s, x: 0, y: 0 });
const human = (id: string): LoopNode => ({ id, kind: "human", label: id, instructions: "Ok?", x: 0, y: 0 });
const end = (id = "end"): LoopNode => ({ id, kind: "end", label: id, x: 0, y: 0 });
let n = 0;
const edge = (from: string, to: string, when: LoopEdge["when"] = "always", max?: number): LoopEdge => ({ id: `e${n++}`, from, to, when, ...(max ? { max } : {}) });
const graph = (nodes: LoopNode[], edges: LoopEdge[], extra: Partial<LoopGraph> = {}): LoopGraph => ({ version: 1, name: "t", max: 3, layout: "LR", start: nodes[0]!.id, nodes, edges, ...extra });

/** Runs a graph with scripted results per step (the i-th visit takes the i-th result; the last repeats). */
export function drive(g: LoopGraph, results: Record<string, StepResult[]>) {
  const order: string[] = [];
  let s: RunState = { at: "", visits: {}, taken: {} };
  let a: RunAction = graphStart(g);
  while (a.kind === "run") {
    s = advance(s, a, g);
    order.push(a.node);
    const list = results[a.node] ?? [{ kind: "agent", ok: true }];
    a = graphNext(g, s, list[Math.min(a.visit, list.length) - 1]!);
  }
  return { order, end: a, state: s, text: endText(g, s, a) };
}
const pass: StepResult = { kind: "script", code: 0 };
const fails: StepResult = { kind: "script", code: 1 };
const approve: StepResult = { kind: "agent", ok: true, verdict: "pass" };
const reject: StepResult = { kind: "agent", ok: true, verdict: "fail" };

describe("verdicts", () => {
  test("F0.6 / A28: the default verdict sentence is the Library's VERDICT_PROTOCOL", () => {
    expect(LOOP_VERDICT).toBe(VERDICT_PROTOCOL);
    expect(verdictLine("DONE", "CHANGES")).toBe(VERDICT_PROTOCOL);
  });
  test("F0.5: an echoed prompt carrying the verdict sentence has no verdict", () => {
    expect(verdictIn(echoPrompt(`x ${LOOP_VERDICT}`))).toBeUndefined();
    const words = { pass: "APPROVED", fail: "NEEDS CHANGES" };
    expect(verdictIn(echoPrompt(`x ${verdictLine(words.pass, words.fail)}`), words)).toBeUndefined();
  });
  test("F8.4: default and custom words, the last match wins, whole words only", () => {
    expect(verdictIn("VERDICT: DONE")).toBe("pass");
    expect(verdictIn("VERDICT: CHANGES\n- x")).toBe("fail");
    const nd = { pass: "DONE", fail: "NOT DONE" };
    expect(verdictIn("VERDICT: NOT DONE", nd)).toBe("fail");
    expect(verdictIn("VERDICT: DONE", nd)).toBe("pass");
    expect(verdictIn("VERDICT: DONE", { pass: "APPROVED", fail: "NEEDS CHANGES" })).toBeUndefined();
    expect(verdictIn("VERDICT: CHANGES then VERDICT: DONE")).toBe("pass");
    expect(verdictIn("VERDICT: DONENESS")).toBeUndefined();
    expect(verdictIn("VERDICT: NOT DONE")).toBeUndefined();
    expect(verdictIn("VERDICT: APPROVED VERDICT: DONE", { pass: "APPROVED", fail: "NEEDS CHANGES" })).toBe("pass");
  });
});

describe("graphNext (the engine)", () => {
  const workCheck = () => graph([agent("work"), script("check"), end()], [edge("work", "check"), edge("check", "end", "pass"), edge("check", "work", "fail")]);
  test("F1.1: check fails twice then passes", () => {
    const r = drive(workCheck(), { check: [fails, fails, pass] });
    expect(r.order).toEqual(["work", "check", "work", "check", "work", "check"]);
    expect(r.end).toMatchObject({ phase: "passed", at: "end" });
    expect(r.text).toBe("Passed after 6 steps");
  });
  test("F1.2: check always fails → max at work", () => {
    const r = drive(workCheck(), { check: [fails] });
    expect(r.end).toMatchObject({ phase: "max", at: "work" });
    expect(r.text).toBe('Stopped at the maximum of 3 rounds at "work"');
  });
  test("F1.3: developer → reviewer → tester", () => {
    const g = graph([agent("developer"), agent("reviewer"), script("tester"), end()], [edge("developer", "reviewer"), edge("reviewer", "tester", "pass"), edge("reviewer", "developer", "fail"), edge("tester", "developer", "fail"), edge("tester", "end", "pass")], { max: 5 });
    const r = drive(g, { reviewer: [reject, approve, approve], tester: [fails, pass] });
    expect(r.order).toEqual(["developer", "reviewer", "developer", "reviewer", "tester", "developer", "reviewer", "tester"]);
    expect(r.end.phase).toBe("passed");
  });
  test("F1.4: a failed turn, a stop anywhere", () => {
    const g = workCheck();
    expect(drive(g, { work: [{ kind: "agent", ok: false }] }).end).toMatchObject({ phase: "stopped", reason: "turn" });
    expect(drive(g, { work: [{ kind: "agent", ok: false }] }).text).toBe("Flow stopped: the assistant's turn didn't finish");
    const stop = drive(g, { check: [{ kind: "stop" }] });
    expect(stop.end).toMatchObject({ phase: "stopped" });
    expect(stop.end.kind === "end" && stop.end.reason).toBeUndefined();
    expect(stop.text).toBe("Flow stopped");
    const gate = graph([agent("a"), human("ok"), end()], [edge("a", "ok"), edge("ok", "end", "pass"), edge("ok", "a", "fail")]);
    expect(drive(gate, { ok: [{ kind: "human", approved: true, stopped: true }] }).end).toMatchObject({ phase: "stopped", at: "ok" });
  });
  test("F1.5: no verdict takes the fail connection; with only always, always", () => {
    const g = graph([agent("a"), agent("b"), agent("c")], [edge("a", "b", "fail"), edge("a", "c", "pass")]);
    expect(drive(g, {}).order).toEqual(["a", "b"]);
    expect(drive(graph([agent("a"), agent("b")], [edge("a", "b")]), {}).order).toEqual(["a", "b"]);
  });
  test("F1.6: no matching connection ends the loop", () => {
    expect(drive(graph([agent("a")], []), {}).end).toMatchObject({ phase: "passed", at: "a" });
    expect(drive(graph([agent("a"), agent("b")], [edge("a", "b", "fail")]), { a: [approve] }).end).toMatchObject({ phase: "passed" });
    const r = drive(graph([agent("a"), agent("b")], [edge("a", "b", "pass")]), { a: [reject] });
    expect(r.end).toMatchObject({ phase: "stopped", reason: "no-route" });
    expect(r.text).toBe('Flow ended at "a": it failed and no connection says what comes next');
  });
  test("F1.9: an end reached after a fail", () => {
    const r = drive(graph([agent("a"), end("stop")], [edge("a", "stop", "fail")]), { a: [reject] });
    expect(r.end).toMatchObject({ phase: "stopped", reason: "failed-end", at: "stop" });
    expect(r.text).toBe('Flow ended at "stop" after "a" failed');
  });
  test("F1.11: 50 steps", () => {
    const g = graph([agent("a"), agent("b")], [edge("a", "b"), edge("b", "a")], { max: 10 });
    expect(graphNext(g, { at: "a", visits: { a: 25, b: 25 }, taken: {} }, approve)).toMatchObject({ kind: "end", phase: "max", reason: "steps" });
    expect(endText(g, { at: "a", visits: {}, taken: {} }, { kind: "end", phase: "max", at: "b", reason: "steps" })).toBe("Stopped after 50 steps");
  });
  test("F8.1–F8.3: limits on connections", () => {
    const nodes = [agent("work"), agent("review"), agent("ship")];
    const back = edge("review", "work", "fail", 2);
    const r = drive(graph(nodes, [back, edge("review", "ship"), edge("work", "review")], { max: 5 }), { review: [reject] });
    expect(r.order).toEqual(["work", "review", "work", "review", "work", "review", "ship"]);
    expect(r.state.taken[back.id]).toBe(2);
    const noAlways = drive(graph(nodes, [edge("review", "work", "fail", 2), edge("work", "review")], { max: 5 }), { review: [reject] });
    expect(noAlways.end).toMatchObject({ phase: "max", reason: "limit", at: "work" });
    expect(noAlways.text).toBe('Stopped: "review" → "work" reached its limit of 2');
    const used = drive(graph([agent("a"), agent("b")], [edge("a", "b", "always", 1), edge("b", "a")], { max: 5 }), {});
    expect(used.end).toMatchObject({ phase: "max", reason: "limit" });
  });
  test("F9.1: a checkpoint's answer picks pass or fail", () => {
    const g = graph([agent("a"), human("ok"), agent("ship"), end()], [edge("a", "ok"), edge("ok", "ship", "pass"), edge("ok", "a", "fail"), edge("ship", "end")], { max: 5 });
    expect(drive(g, { ok: [{ kind: "human", approved: false }, { kind: "human", approved: true }] }).order).toEqual(["a", "ok", "a", "ok", "ship"]);
    expect(validateLoop({ ...g, start: "ok" }).map((p) => p.message)).toContain("The start can't be an end or a checkpoint.");
  });
});

describe("stepPrompt", () => {
  const g = graph([agent("dev"), agent("tester", { instructions: "Test it." }), script("check"), end()], [edge("dev", "tester"), edge("tester", "end", "pass"), edge("tester", "dev", "fail", 1)], { name: "pipe", max: 5 });
  const tester = g.nodes[1] as Extract<LoopNode, { kind: "agent" }>;
  const ctx = (extra: Partial<PromptCtx> = {}): PromptCtx => ({ visit: 2, task: "Make it pass", taken: {}, notes: [], written: [], changed: [], ...extra });
  test("F1.7: header, instructions, task, previous step, verdict only with pass / fail connections; cuts", () => {
    const p = stepPrompt(g, tester, ctx({ prev: { label: "dev", kind: "agent", outcome: "finished", text: "dev-out" } }));
    expect(p.startsWith('Round 2 of 5 · step "tester" of the flow "pipe".')).toBe(true);
    expect(p).toContain("Test it.");
    expect(p).toContain("The task:\nMake it pass");
    expect(p).toContain('From the previous step, "dev" (finished):\ndev-out');
    expect(p.endsWith(LOOP_VERDICT)).toBe(true);
    const first = stepPrompt(g, g.nodes[0] as Extract<LoopNode, { kind: "agent" }>, ctx({ visit: 1 }));
    expect(first).not.toContain("From the previous step");
    expect(first).not.toContain("VERDICT");
    const long = stepPrompt(g, tester, ctx({ prev: { label: "dev", kind: "agent", outcome: "finished", text: "x".repeat(9000) + "END" } }));
    expect(long).toContain("x".repeat(7997) + "END");
    expect(long).not.toContain("x".repeat(7998) + "END");
    const log = Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\n");
    const logged = stepPrompt(g, tester, ctx({ prev: { label: "check", kind: "script", outcome: "failed", text: log } }));
    expect(logged).toContain("line 50\n");
    expect(logged).not.toContain("line 49\n");
  });
  test("F8.5: custom verdict words; the last-round line only when every limited connection is used up", () => {
    const custom = { ...tester, verdict: { pass: "APPROVED", fail: "NEEDS CHANGES" } };
    expect(stepPrompt(g, custom, ctx()).endsWith(verdictLine("APPROVED", "NEEDS CHANGES"))).toBe(true);
    expect(stepPrompt(g, tester, ctx())).not.toContain("This is the last allowed round for this step.");
    expect(stepPrompt(g, tester, ctx({ taken: { [g.edges[2]!.id]: 1 } }))).toContain("\nThis is the last allowed round for this step.");
  });
  test("F9.2: owner feedback to the next step and every later one", () => {
    const after = stepPrompt(g, tester, ctx({ notes: [{ at: "Owner checkpoint", approved: false, text: "Shorter" }], prev: { label: "Owner checkpoint", kind: "human", outcome: "asked for changes", text: "Shorter" } }));
    expect(after).toContain('From the previous step, "Owner checkpoint" (asked for changes):\nShorter');
    const later = stepPrompt(g, tester, ctx({ notes: [{ at: "Owner checkpoint", approved: false, text: "Shorter" }] }));
    expect(later).toContain('Owner feedback (highest precedence):\n- At "Owner checkpoint" (asked for changes): Shorter');
    const silent = stepPrompt(g, tester, ctx({ notes: [{ at: "cp", approved: true, text: "" }], prev: { label: "cp", kind: "human", outcome: "approved", text: "" } }));
    expect(silent).not.toContain("Owner feedback");
    expect(silent).toContain('"cp" (approved):\n(no comment)');
  });
  test("F10.1 / A29 / A31: handoff folder, written files once each, handoff paths out of the changed files", () => {
    const h = { ...g, handoff: ".handoff/t" };
    const spec = { ...tester, writes: "spec-v{round}.md" };
    expect(stepPrompt(h, spec, ctx())).toContain("Handoff folder: .handoff/t\nWrite your result to .handoff/t/spec-v2.md.");
    let written = noteWritten([], "a.md", "a", 1);
    written = noteWritten(written, "dev-report.md", "developer", 1);
    written = noteWritten(written, "dev-report.md", "fix", 2);
    const next = stepPrompt(h, tester, ctx({ written, changed: [".handoff/t/a.md", "src/x.ts", ".git/info/exclude"], prev: { label: "fix", kind: "agent", outcome: "finished", text: "SECRET", file: "dev-report.md" } }));
    expect(next).toContain('Files written there so far:\n- a.md (by "a", round 1)\n- dev-report.md (by "fix", round 2)');
    expect(next).toContain("Its result is in .handoff/t/dev-report.md.");
    expect(next).not.toContain("SECRET");
    expect(next).toContain("Files changed so far:\n- src/x.ts\n\n");
  });
  test("F10.2: without a handoff folder, no handoff line and the text is passed", () => {
    const p = stepPrompt(g, tester, ctx({ prev: { label: "dev", kind: "agent", outcome: "finished", text: "dev-out", file: "x.md" } }));
    expect(p).not.toContain("Handoff");
    expect(p).toContain("dev-out");
  });
});

describe("validateLoop", () => {
  const msgs = (g: LoopGraph, ctx = {}) => validateLoop(g, ctx).map((p) => p.message);
  test("F1.8 / F10.3: each error and the warning", () => {
    expect(msgs({ ...graph([agent("a")], []), start: "" })).toContain("No start step. Pick one with Start here.");
    expect(msgs(graph([end("e")], []))).toContain("The start can't be an end or a checkpoint.");
    expect(msgs(graph([agent("a"), agent("a")], []))).toContain('Two steps have the id "a".');
    expect(msgs(graph([agent("a")], [edge("a", "zz")]))).toContain("A connection leads to a step that doesn't exist.");
    expect(msgs(graph([agent("a"), end("e")], [edge("a", "e"), edge("e", "a")]))).toContain("An end step can't lead anywhere.");
    expect(msgs(graph([agent("a")], [edge("a", "a")]))).toContain("A step can't connect to itself.");
    expect(msgs(graph([agent("a"), agent("b"), agent("c")], [edge("a", "b", "fail"), edge("a", "c", "fail")]))).toContain('Two connections from "a" are both "asks for changes".');
    expect(msgs(graph([agent("a", { agent: "ghost" })], []), { agents: ["reviewer"] })).toContain('Missing role "ghost": it isn\'t in the Library.');
    expect(msgs(graph([script("s", "nope")], []), { scripts: ["test"] })).toContain('Script "nope" isn\'t in package.json.');
    expect(msgs(graph([agent("a", { writes: "a.md" })], []))).toContain("Writes file needs a handoff folder (set it on the flow).");
    expect(msgs(graph([agent("a", { writes: "a.md", readOnly: true })], [], { handoff: ".handoff/t" }))).toContain("A step that can't edit files can't write one.");
    expect(msgs(graph([agent("a", { writes: "a/b.md" })], [], { handoff: ".handoff/t" }))[0]).toMatch(/^Writes file/);
    expect(msgs(graph([agent("a", { verdict: { pass: "OK", fail: "" } })], []))).toContain("Verdict words: fill in both, or leave both empty.");
    expect(msgs(graph([agent("a", { verdict: { pass: "ok", fail: "NO" } })], []))).toContain("Verdict words: capital letters and spaces only.");
    expect(msgs(graph([agent("a", { verdict: { pass: "OK", fail: "OK" } })], []))).toContain("Verdict words must differ.");
    expect(msgs(graph([agent("a")], [], { handoff: ".claude" }))).toContain("The handoff folder can't be inside .git, .claude or node_modules. Pick another folder for it in the flow's editor.");
    for (const handoff of [".Git", ".GIT/hooks", ".CLAUDE", ".Claude/agents", "Node_Modules", "a/.GiT"]) expect(msgs(graph([agent("a")], [], { handoff }))).toContain("The handoff folder can't be inside .git, .claude or node_modules. Pick another folder for it in the flow's editor.");
    expect(msgs(graph([agent("a", { label: "a\u0001" })], []))).toContain("Name: one line, up to 60 characters.");
    const warn = validateLoop(graph([agent("a"), agent("b")], []));
    expect(warn).toEqual([{ level: "warning", node: "b", message: "Can't be reached from the start." }]);
    expect(validateLoop(graph([agent("a", { agent: "reviewer" }), script("s")], [edge("a", "s")]), { agents: ["reviewer"], scripts: ["test"] })).toEqual([]);
  });
});

describe("arrangeLoop and words", () => {
  test("F1.10: distinct positions, the start first along the axis", () => {
    const g = graph([agent("b"), agent("a"), agent("c"), end()], [edge("a", "b"), edge("b", "c"), edge("b", "end", "pass"), edge("c", "a", "fail")], { start: "a" });
    for (const layout of ["LR", "TB"] as const) {
      const out = arrangeLoop({ ...g, layout });
      const keys = new Set(out.nodes.map((n) => `${n.x},${n.y}`));
      expect(keys.size).toBe(4);
      const start = out.nodes.find((n) => n.id === "a")!;
      const axis = (n: LoopNode) => (layout === "LR" ? n.x : n.y);
      expect(out.nodes.every((n) => n.id === "a" || axis(n) > axis(start))).toBe(true);
    }
  });
  test("F5.3 wording: step and connection labels", () => {
    const g = graph([agent("developer", { agent: "developer" }), agent("reviewer"), human("Owner checkpoint 1"), agent("designer")], [edge("developer", "reviewer"), edge("Owner checkpoint 1", "designer", "pass")]);
    expect(nodeAria(g, g.nodes[0]!)).toBe("Step developer, role developer, start. Goes to reviewer always.");
    expect(nodeAria(g, g.nodes[2]!)).toBe("Checkpoint Owner checkpoint 1, waits for you. Goes to designer when approved.");
    expect(edgeAria(g, g.edges[0]!)).toBe("developer to reviewer, always");
    expect(edgeAria(g, edge("draft-review", "writer", "fail", 2))).toBe("draft-review to writer, asks for changes, at most 2 times");
  });
});

describe("code-review fixes", () => {
  test("S2: a step never asked for a verdict has none; an always → end step with a fail verdict passes", () => {
    const g = graph([agent("open-pr"), end("done")], [edge("open-pr", "done")]);
    const n0 = g.nodes[0] as Extract<LoopNode, { kind: "agent" }>;
    expect(stepVerdict(g, n0, "quoting a reviewer: VERDICT: CHANGES")).toBeUndefined();
    expect(drive(g, { "open-pr": [{ kind: "agent", ok: true, verdict: "fail" }] }).end).toMatchObject({ phase: "passed", at: "done" });
    const asked = graph([agent("r"), end("done"), agent("fix")], [edge("r", "done", "pass"), edge("r", "fix", "fail")]);
    expect(stepVerdict(asked, asked.nodes[0] as never, "VERDICT: CHANGES")).toBe("fail");
  });
  test("N10: a bold VERDICT: is read", () => {
    expect(verdictIn("**VERDICT:** DONE")).toBe("pass");
    expect(verdictIn("**VERDICT: CHANGES**\n- fix")).toBe("fail");
  });
  test("N1: duplicate connection ids are a problem", () => {
    const g = graph([agent("a"), agent("b"), end()], [{ id: "c1", from: "a", to: "b", when: "always" }, { id: "c1", from: "b", to: "end", when: "always" }]);
    expect(validateLoop(g).map((p) => p.message)).toContain('Two connections have the id "c1".');
  });
  test("N3: control characters in instructions are a problem", () => {
    expect(validateLoop(graph([agent("a", { instructions: "a\x1bb" })], [])).map((p) => p.message)).toContain("Instructions: no control characters other than tab and newline.");
    expect(validateLoop(graph([agent("a", { instructions: "a\tb\nc" })], []))).toEqual([]);
  });
});

describe("counts are pluralised", () => {
  test("the Library row's chips and the armed chip say 1 step, 1 checkpoint", () => {
    expect(loopRowChips(graph([agent("a"), human("h")], []), 1)).toEqual(["1 step", "1 checkpoint"]);
    expect(loopRowChips(graph([agent("a"), human("h"), human("i")], []), 3)).toEqual(["3 steps", "2 checkpoints"]);
    expect(loopRowChips(graph([agent("a")], []), 1)).toEqual(["1 step"]);
    expect(armedChip(graph([agent("a"), end()], []), "edit")).toContain(" · 1 step · ");
  });
});

describe("IDE-124 changes asked for at a checkpoint with no connection for them", () => {
  const yes: StepResult = { kind: "human", approved: true };
  const no: StepResult = { kind: "human", approved: false };
  const commit: LoopNode = { id: "commit", kind: "action", do: "commit", label: "commit", x: 0, y: 0 };
  const done: StepResult = { kind: "action", ok: true };
  const event: LoopNode = { id: "start", kind: "event", on: "commit", label: "start", x: 0, y: 0 };
  /** Bart's flow (2026-12-31): two read-only reviews, "Fix the findings?" with only Approve, the fix, a commit, round again. */
  const reviews = () =>
    graph(
      [event, { id: "both", kind: "parallel", label: "both", join: "all", x: 0, y: 0 }, agent("code", { group: "both", readOnly: true }), agent("security", { group: "both", readOnly: true }), end("ok"), human("ask"), agent("fix"), commit],
      [edge("start", "both"), edge("both", "ok", "pass"), edge("both", "ask", "fail"), edge("ask", "fix", "pass"), edge("fix", "commit"), edge("commit", "both", "pass", 3)],
    );
  const both = (security: "pass" | "fail"): StepResult => ({ kind: "parallel", branches: [{ id: "code", ok: true, verdict: "pass" }, { id: "security", ok: true, verdict: security }] });

  test("after a review's findings they go on to the fix, and the flow goes on from there", () => {
    const r = drive(reviews(), { start: [{ kind: "event" }], both: [both("fail"), both("pass")], ask: [no], commit: [done] });
    expect(r.order).toEqual(["start", "both", "ask", "fix", "commit", "both"]);
    expect(r.end).toMatchObject({ phase: "passed", at: "ok" });
  });
  test("after work they go back to it, never past the checkpoint", () => {
    const toCommit = graph([agent("work"), human("ask"), commit], [edge("work", "ask"), edge("ask", "commit", "pass")]);
    expect(drive(toCommit, { ask: [no, yes], commit: [done] }).order).toEqual(["work", "ask", "work", "ask", "commit"]);
    // an approved review in between isn't findings, and a step that releases isn't a fix
    const release = graph([agent("work"), agent("review", { readOnly: true }), human("ask"), agent("release")], [edge("work", "review"), edge("review", "ask", "pass"), edge("ask", "release", "pass")]);
    expect(drive(release, { review: [approve], ask: [no, yes] }).order).toEqual(["work", "review", "ask", "work", "review", "ask", "release"]);
  });
  test("the rounds still end it", () => {
    const g = graph([agent("work"), human("ask"), commit], [edge("work", "ask"), edge("ask", "commit", "pass")]);
    expect(drive(g, { ask: [no] }).end).toMatchObject({ phase: "max", at: "work" });
    const limited = graph([agent("review", { readOnly: true }), human("ask"), agent("fix")], [edge("review", "ask", "fail"), edge("ask", "fix", "pass", 1), edge("fix", "review")], { max: 5 });
    expect(drive(limited, { review: [reject], ask: [no] }).end).toMatchObject({ phase: "max", reason: "limit", at: "fix" });
  });
  test("nobody to make them: it ends and says why, and never commits", () => {
    const r = drive(graph([agent("review", { readOnly: true }), human("ask"), commit], [edge("review", "ask"), edge("ask", "commit", "pass")]), { ask: [no] });
    expect(r.order).toEqual(["review", "ask"]);
    expect(r.text).toBe('Flow ended at "ask": you asked for changes and no step before or after it can make them');
  });
  test("a connection of its own is followed as drawn", () => {
    const g = graph([agent("plan"), agent("work"), human("ask"), end()], [edge("plan", "work"), edge("work", "ask"), edge("ask", "end", "pass"), edge("ask", "plan", "fail")]);
    expect(drive(g, { ask: [no, yes] }).order).toEqual(["plan", "work", "ask", "plan", "work", "ask"]);
    expect(changesTo(g, { at: "ask", visits: {}, taken: {} })).toBeUndefined();
  });
  test("the step gets the findings with the answer", () => {
    const g = reviews();
    const fix = g.nodes.find((x) => x.id === "fix") as Extract<LoopNode, { kind: "agent" }>;
    const text = "skip the merged code";
    const p = stepPrompt(g, fix, {
      visit: 1, task: "t", taken: {}, written: [], changed: [], notes: [{ at: "ask", approved: false, text }],
      prev: { label: "ask", kind: "human", outcome: "asked for changes", text, about: { label: "both", kind: "parallel", outcome: "failed", branches: [{ label: "security", outcome: "failed", text: "cookie.ts:252 has no origin check" }] } },
    });
    expect(p).toContain('What "ask" was about, "both" (parallel: failed):\n- "security" (failed): cookie.ts:252 has no origin check');
    expect(p).toContain('From the previous step, "ask" (asked for changes):\nskip the merged code');
    expect(p).toContain(`- At "ask" (asked for changes): ${text}`);
  });
});
