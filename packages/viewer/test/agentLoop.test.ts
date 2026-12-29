import { describe, expect, test } from "bun:test";
import { loopHere, threadHooks, useAgent } from "../src/lib/agent.ts";
import { runGraph, secondLoopNote, useLoop } from "../src/lib/agentLoop.ts";
import { newLoop } from "../src/lib/loopGraph.ts";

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
