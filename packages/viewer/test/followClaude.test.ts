import { describe, expect, test } from "bun:test";
import type { AgentEvent, Snapshot } from "@pervidere/schema";
import { followEnd, freshIds, freshOnScreen, INPUT_PAUSE_MS, isBurst, markPanelInput, mergeTick, nextActiveFile, panelBusy, PREVIEW_MAX, projectPath, TICK_MS, totalCost, userBusy } from "../src/lib/followClaude.ts";

const tool = (name: string, summary: string): AgentEvent => ({ type: "tool", id: "t", name, summary });

describe("projectPath", () => {
  test("project-relative with /; nothing outside the project", () => {
    expect(projectPath("src/a.tsx")).toBe("src/a.tsx");
    expect(projectPath("./src/a.tsx")).toBe("src/a.tsx");
    expect(projectPath("src\\a.tsx")).toBe("src/a.tsx");
    expect(projectPath("/etc/passwd")).toBeUndefined();
    expect(projectPath("C:\\x\\a.ts")).toBeUndefined();
    expect(projectPath("../other/a.ts")).toBeUndefined();
    expect(projectPath(undefined)).toBeUndefined();
  });
});

describe("nextActiveFile (the file Claude is editing, F1.6)", () => {
  test("an edit tool sets it, another edit replaces it, its result keeps it", () => {
    let f = nextActiveFile(undefined, tool("Edit", "src/a.tsx"));
    expect(f).toBe("src/a.tsx");
    f = nextActiveFile(f, { type: "tool_result", id: "t", error: false });
    expect(f).toBe("src/a.tsx");
    f = nextActiveFile(f, tool("Write", "src/b.tsx"));
    expect(f).toBe("src/b.tsx");
    expect(nextActiveFile(f, tool("MultiEdit", "src/c.tsx"))).toBe("src/c.tsx");
  });
  test("any other tool clears it, and so does the turn's end", () => {
    expect(nextActiveFile("src/a.tsx", tool("Bash", "npm test"))).toBeUndefined();
    expect(nextActiveFile("src/a.tsx", tool("Read", "src/a.tsx"))).toBeUndefined();
    for (const e of [{ type: "result", ok: true, text: "", sessionId: "s", turns: 1, costUsd: 0, ms: 0 }, { type: "cancelled" }, { type: "error", message: "x" }, { type: "done" }] as AgentEvent[])
      expect(nextActiveFile("src/a.tsx", e)).toBeUndefined();
  });
  test("text and deltas keep it; an edit outside the project sets none", () => {
    expect(nextActiveFile("src/a.tsx", { type: "delta", text: "x" })).toBe("src/a.tsx");
    expect(nextActiveFile("src/a.tsx", tool("Edit", "/tmp/elsewhere.ts"))).toBeUndefined();
  });
});

describe("ticks (the calm budget)", () => {
  test("a burst is more than 5 files or more than 12 nodes", () => {
    expect(isBurst(5, 12)).toBe(false);
    expect(isBurst(6, 1)).toBe(true);
    expect(isBurst(1, 13)).toBe(true);
  });
  test("refreshes within TICK_MS merge into one tick (the union); later ones start a new one", () => {
    const a = mergeTick(undefined, ["x"], ["a.ts"], 1000);
    expect(a.merged).toBe(false);
    expect(a.tick.n).toBe(1);
    const b = mergeTick(a.tick, ["x", "y"], ["b.ts"], 1000 + TICK_MS - 1);
    expect(b.merged).toBe(true);
    expect(b.tick.n).toBe(1);
    expect(b.tick.ids).toEqual(["x", "y"]);
    expect(b.tick.files).toEqual(["a.ts", "b.ts"]);
    const c = mergeTick(b.tick, ["z"], ["c.ts"], 1000 + TICK_MS);
    expect(c.merged).toBe(false);
    expect(c.tick.n).toBe(2);
    expect(c.tick.ids).toEqual(["z"]);
  });
  test("a merged tick turns into a burst once the union is big", () => {
    let t = mergeTick(undefined, [], ["1", "2", "3"], 0).tick;
    expect(t.burst).toBe(false);
    t = mergeTick(t, [], ["4", "5", "6"], 10).tick;
    expect(t.burst).toBe(true);
  });
});

const snap = (nodes: Record<string, { filePath: string; kind?: string }>, diff: Record<string, "added" | "changed" | "removed"> = {}) =>
  ({ nodes: Object.fromEntries(Object.entries(nodes).map(([id, n]) => [id, { id, kind: n.kind ?? "component", name: id, filePath: n.filePath }])), diff: { nodes: diff } }) as unknown as Snapshot;

describe("fresh nodes", () => {
  test("freshIds: the nodes in the files named, no externals", () => {
    const s = snap({ "a.tsx": { filePath: "a.tsx", kind: "module" }, "a.tsx#A": { filePath: "a.tsx" }, "b.tsx#B": { filePath: "b.tsx" }, react: { filePath: "a.tsx", kind: "external" } });
    expect(freshIds(s, ["a.tsx"]).sort()).toEqual(["a.tsx", "a.tsx#A"]);
    expect(freshIds(s, [])).toEqual([]);
  });
  test("freshOnScreen: instances of fresh, added or changed nodes, at most PREVIEW_MAX", () => {
    const s = snap({ A: { filePath: "a" }, B: { filePath: "b" }, C: { filePath: "c" } }, { A: "changed", B: "added" });
    const matched = new Map<number, string>([
      [1, "A"],
      [2, "B"],
      [3, "C"], // fresh, but not in the diff
      [4, "A"],
    ]);
    expect(freshOnScreen(matched, ["A", "C"], s)).toEqual([1, 4]);
    expect(freshOnScreen(matched, ["A", "B", "C"], s)).toEqual([1, 2, 4]);
    const many = new Map(Array.from({ length: 20 }, (_, i) => [i, "A"] as [number, string]));
    expect(freshOnScreen(many, ["A"], s)).toHaveLength(PREVIEW_MAX);
  });
});

test("totalCost adds up the turns' costs", () => {
  expect(totalCost([{ kind: "end", costUsd: 0.01 }, { kind: "text" }, { kind: "end", costUsd: 0.015 }, { kind: "end" }])).toBeCloseTo(0.025);
  expect(totalCost([])).toBe(0);
});

describe("D16 the conversation's own scrolling (code review nit 8)", () => {
  const box = () => ({ scrollTop: 0, scrollHeight: 900, clientHeight: 300 });
  test("follows the end only when at the bottom, and not for 3 s after input in the panel", () => {
    const now = 1_000_000;
    const el = box();
    markPanelInput(now - INPUT_PAUSE_MS - 1);
    expect(panelBusy(now)).toBe(false);
    followEnd(el, true, now);
    expect(el.scrollTop).toBe(900);
    const up = box();
    followEnd(up, false, now);
    expect(up.scrollTop).toBe(0);
    markPanelInput(now - 1000);
    expect(panelBusy(now)).toBe(true);
    const paused = box();
    followEnd(paused, true, now);
    expect(paused.scrollTop).toBe(0);
    expect(userBusy(now)).toBe(false); // the views' pause is separate
  });
});
