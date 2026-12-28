import { expect, test } from "bun:test";
import type { LoopGraph } from "@pervidere/schema";
import type { AgentItem, LoopPhase } from "../src/lib/agent.ts";
import { runOutcome, runSteps, startsWords } from "../src/lib/flowRunView.ts";

/* A run's steps and its end, read from its conversation. */

const div = (step: string | undefined, phase: LoopPhase, detail?: string, iteration = 1): AgentItem => ({ kind: "loop", iteration, max: 5, phase, ...(step ? { step } : {}), ...(detail ? { detail } : {}) });
const text = (t: string): AgentItem => ({ kind: "text", text: t });
const shape = (items: AgentItem[], live = false) => runSteps(items, live).steps.map((s) => [s.name, s.round, s.state, s.detail, s.items.length]);

test("steps with their states: an end word, the next step or the run's end closes one", () => {
  const items: AgentItem[] = [
    { kind: "note", text: "Installing…" },
    div("CI failed", "approved", "CI failed on #2"),
    div("Fix", "work"),
    text("fixed"),
    div("Tests", "check", "checking test…"),
    div("Tests", "failed", "failed (exit 1)"),
    div("Fix", "work", undefined, 2),
    text("again"),
    div("Tests", "check", "checking test…", 2),
    div(undefined, "passed", "Passed after 5 steps", 5),
  ];
  expect(shape(items)).toEqual([
    ["CI failed", 1, "done", "CI failed on #2", 0],
    ["Fix", 1, "done", undefined, 1],
    ["Tests", 1, "failed", "failed (exit 1)", 0],
    ["Fix", 2, "done", undefined, 1],
    ["Tests", 2, "done", undefined, 0],
  ]);
  expect(runSteps(items, false).before).toHaveLength(1);
  expect(runOutcome(items)).toEqual({ state: "passed", detail: "Passed after 5 steps" });
});

test("what is said after the end isn't the last step's", () => {
  const s = runSteps([div("Fix", "work"), div(undefined, "passed", "Passed after 1 step"), { kind: "note", text: "Applied 1 file" }], false);
  expect([s.steps[0]!.items.length, s.after.length]).toEqual([0, 1]);
});

test("while it runs the last step works, or waits for you", () => {
  const asked: AgentItem = { kind: "checkpoint", id: "c", step: "Push", text: "Push?", state: "waiting" };
  expect(shape([div("Fix", "work")], true)).toEqual([["Fix", 1, "working", undefined, 0]]);
  expect(shape([div("Push", "check", "pushing…"), asked], true)[0]![2]).toBe("waiting");
  expect(shape([div("Push", "check", "pushing…"), { ...asked, state: "approved" } as AgentItem, div("Push", "approved", "pushed to origin/x")])).toEqual([["Push", 1, "done", "pushed to origin/x", 1]]);
});

test("how it ended: a stop of yours isn't a failure, a turn that broke off is", () => {
  const cut: AgentItem = { kind: "end", ok: false, text: "no credit" } as AgentItem;
  const broke = [div("Fix", "work"), cut, div(undefined, "stopped", "Flow stopped: the assistant's turn didn't finish")];
  expect(shape(broke)[0]![2]).toBe("failed");
  expect(runOutcome(broke).state).toBe("failed");
  expect(runOutcome([div("Fix", "work"), div(undefined, "stopped", "Flow stopped")]).state).toBe("stopped");
  expect(runOutcome([div(undefined, "max", "Stopped at the maximum of 5 rounds")]).state).toBe("failed");
  expect(runOutcome([{ kind: "note", text: 'Can\'t run the flow "x": no such script\nmore' }])).toEqual({ state: "failed", detail: 'Can\'t run the flow "x": no such script' });
  expect(runOutcome([])).toEqual({ state: "failed", detail: "It didn't start" });
});

test("what starts a flow, in a sentence", () => {
  const g = { start: "s", nodes: [{ id: "s", kind: "event", label: "", on: "schedule", every: { every: "weekdays", at: "09:45" }, x: 0, y: 0 }, { id: "m", kind: "event", label: "", on: "mainMoved", x: 0, y: 0 }, { id: "a", kind: "agent", label: "a", agent: "", instructions: "", x: 0, y: 0 }], edges: [{ id: "1", from: "s", to: "a", when: "always" }, { id: "2", from: "m", to: "a", when: "always" }] } as unknown as LoopGraph;
  expect(startsWords(g)).toBe("Weekdays at 09:45, or when main gets new commits");
});
