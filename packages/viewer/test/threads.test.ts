import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { Snapshot } from "@pervidere/schema";
import { cleanAi, effectiveAi, readAi, writeAi } from "../src/lib/aiSettings.ts";
import { type AgentItem, threadHooks, useAgent } from "../src/lib/agent.ts";
import { scannedFolders } from "../src/lib/folders.ts";
import { convOf, longestWaiting, selectThread, summarySegments, syncShown, threadState, threadSummary, updateConv, useThreads } from "../src/lib/threads.ts";
import { useExplorer } from "../src/store.ts";

// a minimal localStorage (bun has none)
const store = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k), clear: () => store.clear() };
// no server here: every request answers an empty object (put back after: other files share the process)
const realFetch = globalThis.fetch;
afterAll(() => void (globalThis.fetch = realFetch));
globalThis.fetch = (async () => new Response("{}", { headers: { "content-type": "application/json" } })) as unknown as typeof fetch;

const snap = (rootDir: string) => ({ schemaVersion: 3, createdAt: "2026-12-10T00:00:00.000Z", rootDir, framework: "react", stats: { files: 0, durationMs: 1, phases: {}, cacheHits: 0, types: false }, nodes: {}, edges: [] }) as unknown as Snapshot;
const items = (...it: AgentItem[]) => ({ items: it });
const user: AgentItem = { kind: "user", text: "go" };

describe("thread state (F2.2.a)", () => {
  test("each of the five states", () => {
    expect(threadState(items(), false)).toBe("idle");
    expect(threadState(items(user), true)).toBe("working");
    expect(threadState(items(user, { kind: "end", ok: true }), false)).toBe("done");
    expect(threadState(items(user, { kind: "end", ok: false }), false)).toBe("failed");
    expect(threadState(items(user, { kind: "error", text: "x" }), false)).toBe("failed");
    expect(threadState(items(user, { kind: "end", ok: false, stopped: true }), false)).toBe("idle");
    const waiting = { kind: "permission", id: "p1", tool: "Bash", input: {}, state: "waiting" } as unknown as AgentItem;
    expect(threadState(items(user, waiting), true)).toBe("needs-input");
    // the matching permission_done: back to working
    expect(threadState(items(user, { ...waiting, state: "allowed" } as AgentItem), true)).toBe("working");
    // a plan waiting for approval needs the user too
    expect(threadState(items(user, { kind: "plan", id: "x", text: "plan" } as AgentItem, { kind: "end", ok: true }), false)).toBe("needs-input");
  });

  test("the summary counts each state, needs input first, seen done as idle", () => {
    expect(threadSummary([{ state: "working", seen: false }, { state: "idle", seen: false }, { state: "idle", seen: false }, { state: "done", seen: true }])).toBe("Claude · 1 working · 3 idle");
    expect(threadSummary([{ state: "needs-input", seen: false }, { state: "done", seen: false }])).toBe("Claude · 1 needs you · 1 done");
  });

  test("D11 Main alone and idle: \"Claude · idle\"; Main working alone: its count; the working segment is the one that spins", () => {
    expect(threadSummary([{ state: "idle", seen: false }])).toBe("Claude · idle");
    expect(threadSummary([{ state: "done", seen: true }])).toBe("Claude · idle");
    expect(threadSummary([{ state: "working", seen: false }])).toBe("Claude · 1 working");
    expect(threadSummary([{ state: "needs-input", seen: false }, { state: "needs-input", seen: false }, { state: "idle", seen: false }])).toBe("Claude · 2 need you · 1 idle");
    expect(summarySegments([{ state: "working", seen: false }, { state: "idle", seen: false }]).map((x) => x.state)).toEqual(["working", "idle"]);
  });

  test("D11 the summary's click picks the needs-you thread waiting longest", () => {
    const t = (id: string, state: "needs-input" | "working" | "idle") => ({ rec: { id }, state });
    const since: Record<string, number> = { a: 300, b: 100, c: 200 };
    expect(longestWaiting([t("a", "needs-input"), t("b", "working"), t("c", "needs-input")], (id) => since[id])).toBe("c");
    expect(longestWaiting([t("a", "needs-input"), t("b", "needs-input")], (id) => since[id])).toBe("b");
    expect(longestWaiting([t("a", "needs-input"), t("x", "needs-input")], (id) => since[id])).toBe("a");
    expect(longestWaiting([t("a", "idle"), t("b", "working")], (id) => since[id])).toBeUndefined();
  });
});

describe("conversations per thread (F2.2.b)", () => {
  beforeEach(() => {
    useThreads.setState({ byProject: {}, self: {}, shown: undefined, creating: false });
    useExplorer.getState().setSnapshot(snap("/p"), "p.json");
    syncShown();
  });

  test("events for a thread not on screen change only its conversation; showing it shows them", () => {
    useAgent.setState({ items: [{ kind: "user", text: "main's" }] });
    const before = useAgent.getState().items;
    updateConv("/p", "t1", (c) => ({ items: [...c.items, user, { kind: "text", text: "done in t1" }], running: false }));
    expect(useAgent.getState().items).toBe(before);
    expect(convOf("/p", "t1")?.items.map((i) => i.kind)).toEqual(["user", "text"]);
    selectThread("t1");
    expect(useThreads.getState().shown).toEqual({ root: "/p", thread: "t1" });
    expect(useAgent.getState().items.at(-1)).toEqual({ kind: "text", text: "done in t1" });
    // main's conversation was stashed, and comes back
    selectThread("main");
    expect(useAgent.getState().items).toEqual([{ kind: "user", text: "main's" }]);
  });

  test("the turn's hooks route to the thread they started in", () => {
    threadHooks.update("/p", "t2", (c) => ({ items: [...c.items, user] }));
    expect(threadHooks.get("/p", "t2").items).toEqual([user]);
    expect(useAgent.getState().items).not.toContain(user);
  });
});

describe("AI settings (F3.1.a)", () => {
  test("the project's fields win over mine, field by field; empty fields fall through", () => {
    expect(effectiveAi({ model: "sonnet", effort: "low", instructions: "be brief" }, { effort: "high", instructions: "  " })).toEqual({ isolated: true, model: "sonnet", effort: "high", instructions: "be brief" });
    expect(effectiveAi({}, { isolated: false }).isolated).toBe(false);
    expect(cleanAi({ effort: "huge" as never, instructions: "x".repeat(5000) })).toEqual({ instructions: "x".repeat(4000) });
  });

  test("stored per scope, and the old composer keys read as mine until saved", () => {
    localStorage.clear();
    localStorage.setItem("pervidere.agentModel", JSON.stringify("opus"));
    expect(readAi("/p").model).toBe("opus");
    writeAi("user", undefined, { model: "sonnet" });
    writeAi("project", "/p", { effort: "max", instructions: "use tabs" });
    expect(readAi("/p")).toEqual({ isolated: true, model: "sonnet", effort: "max", instructions: "use tabs" });
    expect(readAi("/q")).toEqual({ isolated: true, model: "sonnet" });
    expect(threadHooks.settings("/p")).toEqual({ model: "sonnet", effort: "max", instructions: "use tabs" });
    writeAi("project", "/p", {});
    expect(localStorage.getItem("pervidere.ai.project:/p")).toBeNull();
  });
});

test("F2.5.b thread worktrees are left out of Recent", () => {
  const folders = scannedFolders({
    dir: "/d",
    threadsRoot: "/data/threads",
    snapshots: [
      { file: "a.json", createdAt: "2026-12-01T00:00:00Z", rootDir: "/me/app" },
      { file: "t.json", createdAt: "2026-12-02T00:00:00Z", rootDir: "/data/threads/ab12/t1/tree" },
    ],
  });
  expect(folders.map((f) => f.dir)).toEqual(["/me/app"]);
});

test("the strip's order: needs you first, then working, failed, done unseen, done seen, idle", async () => {
  const { stripOrder } = await import("../src/lib/threads.ts");
  const t = (id: string, state: "idle" | "working" | "needs-input" | "done" | "failed", seen = false) => ({ rec: { id }, state, seen });
  expect(stripOrder([t("main", "idle"), t("a", "done", true), t("b", "working"), t("c", "done"), t("d", "needs-input"), t("e", "failed"), t("f", "idle")])).toEqual(["d", "b", "e", "c", "a", "main", "f"]);
});
