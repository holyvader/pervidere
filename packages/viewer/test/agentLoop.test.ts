import { describe, expect, test } from "bun:test";
import { loopHere, threadHooks, useAgent } from "../src/lib/agent.ts";
import { fixPrompt, loopNext, reviewPrompt, runGraph, secondLoopNote, tail, untilText, useLoop, verdictOf } from "../src/lib/agentLoop.ts";
import { newLoop } from "../src/lib/loopGraph.ts";

describe("loopNext (the loop's state machine)", () => {
  const s = (iteration: number, max = 3) => ({ iteration, max });
  test("a finished worker turn is checked; a failed or stopped one ends the loop", () => {
    expect(loopNext(s(1), { kind: "worked", ok: true })).toEqual({ kind: "check" });
    expect(loopNext(s(1), { kind: "worked", ok: false })).toEqual({ kind: "end", phase: "stopped", iteration: 1, reason: "turn" });
    expect(loopNext(s(2), { kind: "worked", ok: false, stopped: true })).toEqual({ kind: "end", phase: "stopped", iteration: 2 });
  });
  test("a passing check ends it as passed; a failing one works again, up to max", () => {
    expect(loopNext(s(2), { kind: "checked", pass: true })).toEqual({ kind: "end", phase: "passed", iteration: 2 });
    expect(loopNext(s(1), { kind: "checked", pass: false })).toEqual({ kind: "work", iteration: 2 });
    expect(loopNext(s(3), { kind: "checked", pass: false })).toEqual({ kind: "end", phase: "max", iteration: 3 });
    expect(loopNext(s(1, 1), { kind: "checked", pass: false })).toEqual({ kind: "end", phase: "max", iteration: 1 });
  });
  test("Stop flow ends it wherever it is", () => {
    expect(loopNext(s(2), { kind: "stop" })).toEqual({ kind: "end", phase: "stopped", iteration: 2 });
    expect(loopNext(s(2), { kind: "checked", pass: true, stopped: true })).toEqual({ kind: "end", phase: "stopped", iteration: 2 });
  });
});

describe("verdictOf", () => {
  test("the last VERDICT line wins; none is undefined", () => {
    expect(verdictOf("Looks good.\nVERDICT: DONE")).toBe("done");
    expect(verdictOf("VERDICT: CHANGES\n- fix it")).toBe("changes");
    expect(verdictOf("At first VERDICT: CHANGES, but now VERDICT: DONE")).toBe("done");
    expect(verdictOf("verdict: done")).toBeUndefined();
    expect(verdictOf("VERDICT: DONEISH")).toBeUndefined();
    expect(verdictOf(undefined)).toBeUndefined();
  });
});

describe("prompts", () => {
  test("the fix prompt names the iteration, the failure, its log and the task", () => {
    const p = fixPrompt(2, 5, "`test` exited 1", "FAIL a.test.ts", "Make it pass");
    expect(p.startsWith("Iteration 2 of 5. The check failed: `test` exited 1.")).toBe(true);
    expect(p).toContain("FAIL a.test.ts");
    expect(p.endsWith("Original task: Make it pass")).toBe(true);
  });
  test("the review prompt names the round, the task and the files", () => {
    const p = reviewPrompt(1, "Do X", ["src/a.ts"]);
    expect(p.startsWith("Review round 1")).toBe(true);
    expect(p).toContain("- src/a.ts");
    expect(p).toContain("VERDICT: DONE");
    expect(reviewPrompt(1, "Do X", [])).toContain("- (none)");
  });
  test("tail keeps the last lines", () => {
    expect(tail("a\nb\nc\n", 2)).toBe("b\nc");
    expect(tail("one", 5)).toBe("one");
  });
  test("untilText", () => {
    expect(untilText({ kind: "script", script: "test" })).toBe("`test` passes");
    expect(untilText({ kind: "review", agent: "reviewer" })).toBe("reviewer approves");
  });
});

describe("code-review fixes", () => {
  test("N4: a run is marked running (and the armed loop cleared) before its first await; a second start is refused", async () => {
    const key = threadHooks.key;
    const realFetch = globalThis.fetch;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      await gate;
      return new Response("{}", { status: 500 });
    }) as unknown as typeof fetch;
    threadHooks.key = () => ({ root: "/p", thread: "main" });
    try {
      const g = newLoop("x");
      useLoop.setState({ armedGraph: g, running: false });
      const first = runGraph(g, "task");
      expect(useLoop.getState().running).toBe(true);
      expect(useLoop.getState().armedGraph).toBeUndefined();
      const before = calls;
      expect(await runGraph(g, "again")).toBeUndefined();
      expect(calls).toBe(before);
      release();
      expect(await first).toBe(false);
      expect(useLoop.getState().running).toBe(false);
    } finally {
      globalThis.fetch = realFetch;
      threadHooks.key = key;
    }
  });
  test("S3: New conversation does nothing while a loop runs (a checkpoint may be waiting)", () => {
    const key = threadHooks.key;
    threadHooks.key = () => ({ root: "/p", thread: "main" });
    try {
      useAgent.setState({ items: [{ kind: "note", text: "keep me" }], running: false, loopRun: { iteration: 1, max: 3, phase: "wait", step: "ok" }, loopAt: { root: "/p", thread: "main" } });
      useAgent.getState().reset();
      expect(useAgent.getState().items).toEqual([{ kind: "note", text: "keep me" }]);
    } finally {
      useAgent.setState({ loopRun: undefined, loopAt: undefined });
      threadHooks.key = key;
    }
  });
  test("N10: a bold VERDICT: is read by the simple loop too", () => {
    expect(verdictOf("**VERDICT:** DONE")).toBe("done");
  });
});

describe("S1: a loop's run state belongs to its thread", () => {
  const A = { root: "/p", thread: "main" };
  const B = { root: "/p", thread: "t-2" };
  test("loopHere: only the loop's own thread (another thread or project isn't)", () => {
    expect(loopHere({ loopAt: A }, A)).toBe(true);
    expect(loopHere({ loopAt: A }, B)).toBe(false);
    expect(loopHere({ loopAt: A }, { root: "/q", thread: "main" })).toBe(false);
    expect(loopHere({ loopAt: undefined }, A)).toBe(false);
    expect(loopHere({ loopAt: A }, undefined)).toBe(false);
  });
  test("New conversation works in another thread while a loop waits in thread A", () => {
    const key = threadHooks.key;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response("{}")) as unknown as typeof fetch;
    threadHooks.key = () => B;
    try {
      useAgent.setState({ items: [{ kind: "note", text: "B's" }], running: false, past: [], loopRun: { iteration: 1, max: 3, phase: "wait", step: "ok" }, loopAt: A });
      useAgent.getState().reset();
      expect(useAgent.getState().items).toEqual([]);
      expect(useAgent.getState().loopAt).toEqual(A);
    } finally {
      globalThis.fetch = realFetch;
      useAgent.setState({ loopRun: undefined, loopAt: undefined, past: [] });
      threadHooks.key = key;
    }
  });
  test("a second loop is refused with a note that says where the running one is", async () => {
    expect(secondLoopNote(A, B)).toBe("Another flow is running in another thread. One flow runs at a time: stop it there or wait for it to end, then send again.");
    expect(secondLoopNote(A, { root: "/q", thread: "main" })).toStartWith("Another flow is running in p.");
    expect(secondLoopNote(A, A)).toStartWith("Another flow is running in this thread.");
    const key = threadHooks.key;
    threadHooks.key = () => B;
    try {
      useAgent.setState({ items: [], loopAt: A });
      useLoop.setState({ running: true });
      expect(await runGraph(newLoop("x"), "task")).toBeUndefined();
      expect(threadHooks.get(B.root, B.thread).items.at(-1)).toEqual({ kind: "note", text: secondLoopNote(A, B) });
      expect(useAgent.getState().loopAt).toEqual(A);
    } finally {
      useLoop.setState({ running: false });
      useAgent.setState({ items: [], loopAt: undefined });
      threadHooks.key = key;
    }
  });
});
