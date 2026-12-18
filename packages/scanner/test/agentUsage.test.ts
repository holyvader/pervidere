import { describe, expect, test } from "bun:test";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { limitFromNotice, limitsFromUsage, tokensOf, toEvents } from "../src/agent.ts";

/* 2026-12-18: tokens per turn and the claude.ai plan's limits, from Claude Code's messages. */

describe("tokens", () => {
  test("a result's usage as token counts", () => {
    expect(tokensOf({ input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 7 })).toEqual({ input: 10, output: 5, cacheRead: 100, cacheWrite: 7 });
    expect(tokensOf({})).toBeUndefined();
    expect(tokensOf(undefined)).toBeUndefined();
  });
  test("the result event carries them", () => {
    const [e] = toEvents("/p", { type: "result", subtype: "success", result: "ok", is_error: false, session_id: "s", num_turns: 1, total_cost_usd: 0.01, duration_ms: 3, usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } as unknown as SDKMessage);
    expect(e).toMatchObject({ type: "result", tokens: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 } });
  });
});

describe("plan limits", () => {
  test("a rate-limit notice becomes its meter (0–1 share as %, reset time, warning)", () => {
    expect(limitFromNotice({ rateLimitType: "five_hour", utilization: 0.38, resetsAt: 1_800_000_000, status: "allowed_warning" })).toEqual({ kind: "session", label: "Session", group: "session", percent: 38, resetsAt: new Date(1_800_000_000_000).toISOString(), severity: "warning" });
    expect(limitFromNotice({ rateLimitType: "seven_day_opus", utilization: 0.9 })?.label).toBe("Week · Opus");
    expect(limitFromNotice({ rateLimitType: "five_hour", status: "allowed" })).toBeUndefined();
  });
  test("toEvents turns a notice into a partial limits event", () => {
    expect(toEvents("/p", { type: "rate_limit_event", rate_limit_info: { status: "allowed", rateLimitType: "seven_day", utilization: 0.1 }, uuid: "u", session_id: "s" } as unknown as SDKMessage)).toEqual([{ type: "limits", rows: [{ kind: "weekly_all", label: "Week · all models", group: "weekly", percent: 10 }], complete: false }]);
  });
  test("the usage endpoint's rows as meters, scoped ones named by their model", () => {
    const rows = limitsFromUsage({
      rate_limits: {
        limits: [
          { kind: "session", group: "session", percent: 38.4, resets_at: "2026-12-18T12:00:00Z", severity: "normal", is_active: true },
          { kind: "weekly_scoped", group: "weekly", percent: 25, resets_at: null, scope: { model: { display_name: "Opus" } }, severity: "normal", is_active: false },
          { kind: "bad" },
        ],
      },
    });
    expect(rows).toEqual([
      { kind: "session", label: "Session", group: "session", percent: 38, resetsAt: "2026-12-18T12:00:00Z", severity: "normal", active: true },
      { kind: "weekly_scoped:Opus", label: "Week · Opus", group: "weekly", percent: 25, severity: "normal" },
    ]);
    expect(limitsFromUsage({ rate_limits: null })).toBeUndefined();
  });
});
