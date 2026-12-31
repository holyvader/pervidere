import { describe, expect, test } from "bun:test";
import type { LoopWhen } from "@pervidere/schema";
import type { Rect } from "../src/lib/loopEdits.ts";
import { crosses, type RouteEdge, routeFlow, routePath, WORDS_H } from "../src/lib/loopRoute.ts";
import { caseWords, lineWords } from "../src/lib/loopGraph.ts";

const card = (x: number, y: number): Rect => ({ x, y, w: 156, h: 72 });
const line = (id: string, from: string, to: string, when: LoopWhen = "always", words = 0): RouteEdge => ({ id, from, to, when, words });
/** A row of five steps with two ways back and one that skips a step, and a step under it. */
const row = new Map([["a", card(0, 0)], ["b", card(244, 0)], ["c", card(488, 0)], ["d", card(732, 0)], ["e", card(976, 0)], ["low", card(488, 150)]]);
const lines = [line("ab", "a", "b"), line("bc", "b", "c", "pass", 64), line("ba", "b", "a", "fail", 150), line("cd", "c", "d"), line("de", "d", "e", "pass", 60), line("da", "d", "a", "fail", 50), line("ce", "c", "e", "fail", 50), line("bl", "b", "low", "always", 90), line("le", "low", "e")];

describe("LOOK-R39 a flow's connections", () => {
  const turned = new Map([...row].map(([k, r]) => [k, { x: r.y * 2, y: r.x * 0.6, w: r.w, h: r.h }]));
  for (const [layout, rects] of [["LR", row], ["TB", turned]] as const)
    test(`LOOK-R39 right angles, and none behind a step (${layout})`, () => {
      const routes = routeFlow(lines, rects, layout);
      expect(routes.size).toBe(lines.length);
      for (const [id, r] of routes)
        for (const [i, b] of r.points.slice(1).entries()) {
          const a = r.points[i]!;
          expect([id, a[0] === b[0] || a[1] === b[1]]).toEqual([id, true]);
          for (const [k, c] of rects) expect([id, k, crosses([a, b], c, -1)]).toEqual([id, k, false]);
        }
    });
  test("LOOK-R39 no words over a step or over other words", () => {
    const boxes = lines.filter((l) => l.words).map((l) => ({ id: l.id, at: routeFlow(lines, row, "LR").get(l.id)!.at, w: l.words }));
    const meet = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    const rect = (b: (typeof boxes)[number]): Rect => ({ x: b.at[0] - b.w / 2, y: b.at[1] - WORDS_H / 2, w: b.w, h: WORDS_H });
    for (const b of boxes) {
      for (const [k, c] of row) expect([b.id, k, meet(rect(b), c)]).toEqual([b.id, k, false]);
      for (const o of boxes) if (o !== b) expect([b.id, o.id, meet(rect(b), rect(o))]).toEqual([b.id, o.id, false]);
    }
  });
  test("LOOK-R39 side by side it is a straight line, its words beside it", () => {
    const r = routeFlow(lines, row, "LR").get("bc")!;
    expect(r.points).toEqual([[400, 36], [488, 36]]);
    expect(r.at[1]).toBeLessThan(36 - WORDS_H / 2);
    expect(routePath(r.points).line).toBe("M400 36L488 36");
  });
  test("LOOK-R39 words only for a condition or a limit", () => {
    const e = (when: LoopWhen, max?: number) => ({ id: "x", from: "a", to: "b", when, ...(max ? { max } : {}) });
    expect(lineWords("agent", e("always"))).toBe("");
    expect(lineWords("agent", e("always", 2))).toBe("up to 2×");
    expect(lineWords("agent", e("fail", 3))).toBe("asks for changes · up to 3×");
    expect(lineWords("human", e("pass"))).toBe("you approve");
    expect(caseWords("agent", "always", true)).toBe("Then");
  });
});
