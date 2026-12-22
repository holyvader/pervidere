import { describe, expect, test } from "bun:test";
import type { AgentConversationRecord, LoopEdge, LoopGraph, LoopNode } from "@pervidere/schema";
import { fromRecord, keptHistory, keptLanes, type Lane, LANE_BUDGET, LANE_ITEMS_KEPT, LANE_TEXT_KEPT, PAST_LANE_BUDGET, sendLane, threadHooks, toRecord, turnRunning, useAgent } from "../src/lib/agent.ts";
import { BUSY, groupClosing, laneActivity, lanePool, laneStatus, outsideText, runGraph, useLoop } from "../src/lib/agentLoop.ts";
import { threadState } from "../src/lib/threads.ts";

/** F3 / F4: the branches' pool, the closing words, lanes as kept, statuses. */
const lane = (extra: Partial<Lane> = {}): Lane => ({ items: [], draft: "", state: "working", label: "r1", ...extra });

describe("lanePool (F3.9)", () => {
  test("limit 2, 3 jobs: never more than 2 at once, the third starts when one ends, results in job order", async () => {
    let active = 0;
    let most = 0;
    const started: number[] = [];
    const delays = [60, 10, 20];
    const out = await lanePool(
      3,
      async (i) => {
        started.push(i);
        active++;
        most = Math.max(most, active);
        await new Promise((r) => setTimeout(r, delays[i]));
        active--;
        return `job ${i}`;
      },
      { limit: 2, stopped: () => false, cancelled: (i) => `cancelled ${i}` },
    );
    expect(most).toBe(2);
    expect(started).toEqual([0, 1, 2]);
    expect(out).toEqual(["job 0", "job 1", "job 2"]);
  });
  test("a busy job is retried; a stop cancels what's queued", async () => {
    let tries = 0;
    const queued: number[] = [];
    const out = await lanePool(2, async (i) => (i === 1 && tries++ < 2 ? BUSY : i), { limit: 3, retryMs: 5, stopped: () => false, cancelled: () => -1, onQueued: (i) => queued.push(i) });
    expect(out).toEqual([0, 1]);
    expect(queued).toEqual([1, 1]);
    let stop = false;
    const out2 = await lanePool(
      3,
      async (i) => {
        await new Promise((r) => setTimeout(r, 10));
        stop = true;
        return i;
      },
      { limit: 1, stopped: () => stop, cancelled: () => -1 },
    );
    expect(out2).toEqual([0, -1, -1]);
    expect(await lanePool(0, async () => 1, { limit: 1, stopped: () => false, cancelled: () => 0 })).toEqual([]);
  });
});

describe("words", () => {
  test("the closing divider (design §4)", () => {
    const r = (verdict?: "pass" | "fail", extra = {}) => ({ ok: true, label: "x", ...(verdict ? { verdict } : {}), ...extra });
    expect(groupClosing("reviews", "all", false, [r(), r()])).toBe("reviews · done");
    expect(groupClosing("reviews", "all", true, [r("pass"), r("pass")])).toBe("reviews · all approved");
    expect(groupClosing("reviews", "all", true, [r("fail"), r("pass")])).toBe("reviews · 1 of 2 asked for changes");
    expect(groupClosing("reviews", "any", true, [r("fail"), r("pass"), r()])).toBe("reviews · 1 of 3 approved");
    expect(groupClosing("reviews", "any", true, [r("fail"), r()])).toBe("reviews · none approved");
    expect(groupClosing("reviews", "all", true, [r(), r()], "r2")).toBe('reviews · "r2" didn\'t finish');
    expect(groupClosing("reviews", "all", true, [r(), r(undefined, { stopped: true })])).toBe("reviews · stopped");
    expect(outsideText(["a", "b", "c", "d", "e", "f", "g"])).toBe("Changed outside the handoff folder: a, b, c, d, e and 2 more");
  });
  test("row statuses and activity (D10)", () => {
    expect(laneStatus(lane({ state: "queued" })).word).toBe("Waiting for a free slot");
    expect(laneStatus(lane({ state: "changes" })).word).toBe("Asked for changes");
    const asking = lane({ items: [{ kind: "permission", id: "p", tool: "Bash", summary: "ls", input: "ls", state: "waiting" }] });
    expect(laneStatus(asking)).toMatchObject({ word: "Needs you", needsYou: true });
    expect(laneActivity(asking)).toBe("wants to use Bash");
    expect(laneActivity(lane({ items: [{ kind: "tool", id: "t", name: "Bash", summary: "bun run typecheck", status: "running" }] }))).toBe("Bash: bun run typecheck");
    expect(laneActivity(lane({ items: [{ kind: "text", text: "\nFirst line\nsecond" }] }))).toBe("First line");
    expect(laneActivity(lane({ state: "failed", error: "fake failure" }))).toBe("fake failure");
  });
});

describe("lanes as kept (A12, F3.10, D12)", () => {
  test("each lane keeps its last 200 items, texts clipped; a reload stops working lanes and denies their questions", () => {
    const many = lane({ items: Array.from({ length: 250 }, (_, i) => ({ kind: "text" as const, text: i === 249 ? "x".repeat(9000) : `t${i}` })), draft: "" });
    const kept = keptLanes({ "b/r1": many })["b/r1"]!;
    expect(kept.items.length).toBe(LANE_ITEMS_KEPT);
    expect((kept.items.at(-1) as { text: string }).text.length).toBe(LANE_TEXT_KEPT);
    const rec = toRecord({ items: [{ kind: "parallel", id: "b", step: "reviews", round: 1, max: 5, lanes: ["r1", "r2"], state: "running" }], draft: "", changed: [], conversationId: "c", lanes: { "b/r1": lane({ draft: "streaming", items: [{ kind: "permission", id: "p", tool: "Bash", summary: "", input: "", state: "waiting" }] }), "b/r2": lane({ state: "queued", label: "r2" }) } });
    const back = fromRecord(JSON.parse(JSON.stringify(rec)) as AgentConversationRecord);
    expect(back.items[0]).toMatchObject({ kind: "parallel", state: "done" });
    expect(back.lanes!["b/r1"]).toMatchObject({ state: "stopped", draft: "" });
    expect(back.lanes!["b/r1"]!.items).toEqual([{ kind: "permission", id: "p", tool: "Bash", summary: "", input: "", state: "denied" }, { kind: "text", text: "streaming" }]);
    expect(back.lanes!["b/r2"]!.state).toBe("stopped");
  });
  test("a lane's waiting question makes its thread need input", () => {
    expect(threadState({ items: [], lanes: { "b/r1": lane({ items: [{ kind: "permission", id: "p", tool: "Bash", summary: "", input: "", state: "waiting" }] }) } }, true)).toBe("needs-input");
    expect(threadState({ items: [], lanes: { "b/r1": lane() } }, true)).toBe("working");
    expect(turnRunning("/nope", "main")).toBe(false);
  });
});

describe("code-review fixes (runner)", () => {
  test("S1 Stop aborts a lane whose POST is still in flight, though the server stopped others", async () => {
    const realFetch = globalThis.fetch;
    let releaseB!: () => void;
    const gateB = new Promise<void>((r) => (releaseB = r));
    let signalB: AbortSignal | undefined;
    const enc = new TextEncoder();
    const ndjson = (signal: AbortSignal | undefined, events: object[], keepOpen: boolean) =>
      new Response(
        new ReadableStream({
          start(c) {
            for (const e of events) c.enqueue(enc.encode(`${JSON.stringify(e)}\n`));
            if (!keepOpen) return c.close();
            signal?.addEventListener("abort", () => c.error(new DOMException("Aborted", "AbortError")));
          },
        }),
      );
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      if (url === "/api/agent/stop") return new Response(JSON.stringify({ stopped: true }));
      const body = JSON.parse(String(init.body)) as { lane?: string };
      if (body.lane === "a") return ndjson(init.signal ?? undefined, [{ type: "text", text: "a working" }], true);
      signalB = init.signal ?? undefined;
      // the server hasn't seen B yet: its answer comes only once released (a real fetch rejects on abort)
      await Promise.race([gateB, new Promise((_, no) => signalB?.addEventListener("abort", () => no(new DOMException("Aborted", "AbortError"))))]);
      return ndjson(undefined, [{ type: "text", text: "b ran" }, { type: "result", ok: true, text: "ok", costUsd: 0 }, { type: "done" }], false);
    }) as unknown as typeof fetch;
    const key = { root: "/s1", thread: "main" };
    try {
      const a = sendLane(key, "x", { block: "blk", lane: "a", mode: "ask" });
      const b = sendLane(key, "x", { block: "blk", lane: "b", mode: "ask" });
      await new Promise((r) => setTimeout(r, 10));
      await useAgent.getState().stop(key);
      releaseB();
      expect(signalB?.aborted).toBe(true);
      expect(await b).toMatchObject({ ok: false, stopped: true });
      expect(await a).toMatchObject({ ok: false, stopped: true });
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe("N2 a duplicate lane start", () => {
  test("reads as failed (\"This step is already running\"), not as stopped", async () => {
    const realFetch = globalThis.fetch;
    let signalA: AbortSignal | undefined;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      if (url === "/api/agent/stop") return new Response(JSON.stringify({ stopped: true }));
      signalA = init.signal ?? undefined;
      return new Response(
        new ReadableStream({
          start(c) {
            signalA?.addEventListener("abort", () => c.error(new DOMException("Aborted", "AbortError")));
          },
        }),
      );
    }) as unknown as typeof fetch;
    const key = { root: "/n2", thread: "main" };
    threadHooks.update(key.root, key.thread, () => ({ items: [], lanes: { "blk2/a": lane({ label: "a" }) } }));
    try {
      const first = sendLane(key, "x", { block: "blk", lane: "a", mode: "ask" });
      const dup = await sendLane(key, "x", { block: "blk2", lane: "a", mode: "ask" });
      expect(dup).toEqual({ ok: false, stopped: false });
      expect(threadHooks.get(key.root, key.thread).lanes?.["blk2/a"]).toMatchObject({ state: "failed", error: "This step is already running" });
      await useAgent.getState().stop(key);
      await first;
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

/** runGraph on a group of two branches, lanes answered by `lanes` (by lane name), the dev step faked. */
async function runGroupWith(lanes: Record<string, (init: RequestInit) => Promise<Response>>, hooks: { update?: typeof threadHooks.update } = {}) {
  const realFetch = globalThis.fetch;
  const real = { key: threadHooks.key, update: threadHooks.update, send: useAgent.getState().send };
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    if (url === "/api/agent/stop") return new Response(JSON.stringify({ stopped: true }));
    if (url === "/api/agent") {
      const body = JSON.parse(String(init.body)) as { lane?: string };
      const f = body.lane ? lanes[body.lane] : undefined;
      if (f) return f(init);
    }
    return new Response("{}", { status: 404 });
  }) as unknown as typeof fetch;
  threadHooks.key = () => ({ root: "/pr", thread: "main" });
  if (hooks.update) threadHooks.update = hooks.update;
  real.update("/pr", "main", () => ({ items: [], lanes: {}, running: false }));
  useAgent.setState({ send: async () => ({ ok: true, stopped: false, lastText: "done" }) });
  useLoop.setState({ running: false, stopRequested: false });
  const node = (id: string, extra: object): LoopNode => ({ id, label: id, x: 0, y: 0, ...extra }) as LoopNode;
  const edge = (id: string, from: string, to: string): LoopEdge => ({ id, from, to, when: "always" });
  const g: LoopGraph = {
    version: 2,
    name: "t",
    max: 5,
    layout: "LR",
    start: "dev",
    nodes: [node("dev", { kind: "agent", agent: "", instructions: "" }), node("g", { kind: "parallel", join: "all" }), node("r1", { kind: "agent", agent: "", instructions: "", group: "g", readOnly: true }), node("r2", { kind: "agent", agent: "", instructions: "", group: "g", readOnly: true }), node("end", { kind: "end" })],
    edges: [edge("e1", "dev", "g"), edge("e2", "g", "end")],
  };
  try {
    let error: unknown;
    await runGraph(g, "task").catch((e) => (error = e));
    const st = threadHooks.get("/pr", "main");
    const lane = (id: string) => Object.entries(st.lanes ?? {}).find(([k]) => k.endsWith(`/${id}`))?.[1];
    const ends = st.items.filter((it) => it.kind === "loop");
    return { st, lane, last: ends.at(-1) as { detail?: string; phase?: string } | undefined, error };
  } finally {
    globalThis.fetch = realFetch;
    threadHooks.key = real.key;
    threadHooks.update = real.update;
    useAgent.setState({ send: real.send });
  }
}
const stream = (events: object[]) => new Response(events.map((e) => `${JSON.stringify(e)}\n`).join(""));
const broke = async () => stream([{ type: "result", ok: false, text: "broke", costUsd: 0 }, { type: "done" }]);
const fine = async () => stream([{ type: "text", text: "ok" }, { type: "result", ok: true, text: "ok", costUsd: 0 }, { type: "done" }]);

describe("code-review fixes (the group)", () => {
  test("S2 a sibling refused (429) after fail-fast is stopped, and the end names the real culprit", async () => {
    const { lane, last } = await runGroupWith({
      r1: async () => {
        await new Promise((r) => setTimeout(r, 30));
        return new Response(JSON.stringify({ error: "busy" }), { status: 429 });
      },
      r2: broke,
    });
    expect(lane("r1")?.state).toBe("stopped");
    expect(lane("r2")?.state).toBe("failed");
    expect(last?.detail).toContain('"r2"');
  });

  test("nit 2 an error before a branch's turn starts reads as failed, with its message", async () => {
    const real = threadHooks.update;
    let thrown = false;
    const { lane, last } = await runGroupWith(
      { r1: fine, r2: fine },
      {
        update: (root, thread, fn) =>
          real(root, thread, (s) => {
            const patch = fn(s);
            const r1 = Object.entries(patch.lanes ?? {}).find(([k]) => k.endsWith("/r1"))?.[1];
            if (!thrown && r1?.state === "working") {
              thrown = true;
              throw new Error("no prompt");
            }
            return patch;
          }),
      },
    );
    expect(lane("r1")).toMatchObject({ state: "failed", error: "no prompt" });
    expect(last?.detail).toContain('"r1"');
  });

  test("nit 1 a throw after the group started still ends it: not running, the block done", async () => {
    const real = threadHooks.update;
    const { st, error } = await runGroupWith(
      { r1: fine, r2: fine },
      {
        update: (root, thread, fn) =>
          real(root, thread, (s) => {
            const patch = fn(s);
            if (patch.items?.some((it) => it.kind === "loop" && it.close)) throw new Error("store broke");
            return patch;
          }),
      },
    );
    expect((error as Error | undefined)?.message).toBe("store broke");
    expect(st.running).toBe(false);
    expect(st.items.find((it) => it.kind === "parallel")).toMatchObject({ state: "done" });
  });
});

describe("code-review fixes (history)", () => {
  test("nit 4 lanes have a total budget per record: the newest lanes keep their transcripts, older ones their rows", () => {
    const big = (n: number) => lane({ items: Array.from({ length: 200 }, (_, i) => ({ kind: "text" as const, text: `${n}:${i}:`.padEnd(3999, "x") })) });
    const lanes: Record<string, Lane> = {};
    for (let i = 0; i < 6; i++) lanes[`b${i}/r`] = big(i); // 6 × 800 KB
    const kept = keptLanes(lanes);
    expect(JSON.stringify(kept).length).toBeLessThan(LANE_BUDGET + 10_000);
    expect(kept["b5/r"]!.items.length).toBe(200);
    expect(kept["b0/r"]).toMatchObject({ label: "r1", state: "working", items: [] });
    // past records are trimmed harder when saved; the current one keeps the larger budget
    const rec = (id: string): AgentConversationRecord => ({ id, startedAt: "", title: id, items: [], lanes: keptLanes({ "b/r": big(9) }) });
    const h = keptHistory(rec("now"), [rec("p1"), rec("p2"), { id: "p3", startedAt: "", title: "p3", items: [] }]);
    expect(JSON.stringify(h.current!.lanes).length).toBeGreaterThan(PAST_LANE_BUDGET);
    for (const p of h.past.slice(0, 2)) expect(JSON.stringify(p.lanes).length).toBeLessThan(PAST_LANE_BUDGET + 5_000);
    expect(h.past[2]).toEqual({ id: "p3", startedAt: "", title: "p3", items: [] });
  });

  test("SF1 a malformed saved lane or lane item is skipped: the history loads and saves", () => {
    const ok = lane({ items: [{ kind: "text" as const, text: "kept" }, null as never, "junk" as never] });
    const bad = { id: "p", startedAt: "", title: "p", items: [], lanes: { "b/x": null, "b/s": "junk", "b/y": ok } } as unknown as AgentConversationRecord;
    const h = keptHistory(undefined, [bad]);
    expect(Object.keys(h.past[0]!.lanes as object)).toEqual(["b/y"]);
    expect((h.past[0]!.lanes as Record<string, Lane>)["b/y"]!.items).toEqual([{ kind: "text", text: "kept" }]);
    const back = fromRecord(bad);
    expect(Object.keys(back.lanes!)).toEqual(["b/y"]);
    expect(back.lanes!["b/y"]!.items).toEqual([{ kind: "text", text: "kept" }]);
  });
});
