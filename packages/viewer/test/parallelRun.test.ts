import { describe, expect, test } from "bun:test";
import type { AgentConversationRecord } from "@rae/schema";
import { fromRecord, keptLanes, type Lane, LANE_ITEMS_KEPT, LANE_TEXT_KEPT, sendLane, toRecord, turnRunning, useAgent } from "../src/lib/agent.ts";
import { BUSY, groupClosing, laneActivity, lanePool, laneStatus, outsideText } from "../src/lib/agentLoop.ts";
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
