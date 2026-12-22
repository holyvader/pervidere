import { describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { AgentLimit } from "@pervidere/schema";
import { usageMenu } from "../src/components/agent/conversationMenu.tsx";
import { noteLimits, reduceAgent, useAgent } from "../src/lib/agent.ts";
import { parseBlocks, tableCells } from "../src/lib/markdown.ts";
import { headlineLimit, limitGroups, limitsText, resetText, shortCount, totalTokens, windowOver } from "../src/lib/planLimits.ts";

/* 2026-12-18: Markdown tables in Claude's replies, tokens per turn, the plan-limits ring. */

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
const L = (kind: string, group: string, percent: number, extra: Partial<AgentLimit> = {}): AgentLimit => ({ kind, label: kind, group, percent, ...extra });

describe("Markdown", () => {
  test("a GitHub table: head, alignment, rows (missing cells empty, escaped pipes kept)", () => {
    const md = "Widths:\n\n| Language | Bar width | Each |\n|---|:-:|--:|\n| PL | 390 px | 97.5 px (390 / 4) |\n| EN | a \\| b |\n\nAfter.";
    expect(parseBlocks(md)).toEqual([
      { kind: "p", text: "Widths:" },
      { kind: "table", head: ["Language", "Bar width", "Each"], align: [undefined, "center", "right"], rows: [["PL", "390 px", "97.5 px (390 / 4)"], ["EN", "a | b", ""]] },
      { kind: "p", text: "After." },
    ]);
  });
  test("a line with a pipe but no delimiter row stays a paragraph", () => {
    expect(parseBlocks("a | b\nc")).toEqual([{ kind: "p", text: "a | b\nc" }]);
  });
  test("quotes and rules", () => {
    expect(parseBlocks("> one\n> two\n\n---\n\ntext")).toEqual([{ kind: "quote", text: "one\ntwo" }, { kind: "hr" }, { kind: "p", text: "text" }]);
  });
  test("tableCells trims the outer pipes", () => {
    expect(tableCells("| a | b |")).toEqual(["a", "b"]);
    expect(tableCells("a|b")).toEqual(["a", "b"]);
  });
});

describe("tokens", () => {
  test("a result's tokens reach the turn's end item", () => {
    const tokens = { input: 1200, output: 340, cacheRead: 8000, cacheWrite: 500 };
    const c = reduceAgent({ items: [], draft: "", changed: [] }, { type: "result", ok: true, text: "", sessionId: "s", turns: 1, costUsd: 0.01, ms: 5, tokens });
    expect(c.items.at(-1)).toMatchObject({ kind: "end", tokens });
    expect(totalTokens(tokens)).toBe(10040);
  });
  test("short counts", () => {
    expect([shortCount(950), shortCount(1250), shortCount(10040), shortCount(2_300_000)]).toEqual(["950", "1.3k", "10k", "2.3M"]);
  });
});

describe("plan limits", () => {
  const rows = [L("weekly_scoped:Opus", "weekly", 25, { label: "Week · Opus" }), L("session", "session", 38, { label: "Session" }), L("weekly_all", "weekly", 12, { label: "Week · all models" })];
  test("the ring shows the session's meter", () => {
    expect(headlineLimit(rows)?.kind).toBe("session");
    expect(headlineLimit([L("a", "x", 10), L("b", "x", 70)])?.kind).toBe("b");
  });
  test("grouped Session first, then Weekly", () => {
    expect(limitGroups(rows).map(([g, rs]) => [g, rs.map((r) => r.kind)])).toEqual([
      ["Session", ["session"]],
      ["Weekly", ["weekly_scoped:Opus", "weekly_all"]],
    ]);
  });
  test("reset times", () => {
    const now = Date.parse("2026-12-18T10:00:00Z");
    expect(resetText("2026-12-18T10:20:00Z", now)).toMatch(/^resets .+, in 20 min$/);
    expect(resetText("2026-12-18T12:30:00Z", now)).toMatch(/^resets .+, in 2 h 30 min$/);
    expect(resetText("2026-12-21T10:00:00Z", now)).toMatch(/^resets .*21.*, in 3 days$/);
    // the window ended since the last turn: said as past, with when, and its number as the old one
    expect(resetText("2026-12-18T09:00:00Z", now)).toMatch(/^reset (at )?.*\d/);
    const over = L("session", "session", 15, { label: "Session", resetsAt: "2026-12-18T09:00:00Z" });
    expect([windowOver(over, now), windowOver({ resetsAt: "2026-12-18T11:00:00Z" }, now), windowOver({}, now)]).toEqual([true, false, false]);
    expect(limitsText([over], now)).toMatch(/^Session: was 15% \(reset /);
  });
  test("copied as text", () => {
    expect(limitsText(rows)).toBe("Session: 38% used\nWeek · Opus: 25% used\nWeek · all models: 12% used");
  });
  test("a notice updates its meter; a full list replaces them", () => {
    noteLimits(rows, true);
    noteLimits([L("session", "session", 50, { label: "Session" })], false);
    expect(useAgent.getState().limits!.rows.map((r) => [r.kind, r.percent])).toEqual([
      ["weekly_scoped:Opus", 25],
      ["weekly_all", 12],
      ["session", 50],
    ]);
    noteLimits([L("session", "session", 5)], true);
    expect(useAgent.getState().limits!.rows.length).toBe(1);
  });
  test("the ring's menu", () => {
    expect(labels(usageMenu(rows, 1.5, () => {}))).toEqual(["Show usage", "|", "Copy limits", "Copy cost"]);
    expect(labels(usageMenu(rows, 0))).toEqual(["Copy limits"]);
    expect(labels(usageMenu([], 1.5))).toEqual(["Copy cost"]);
  });
});
