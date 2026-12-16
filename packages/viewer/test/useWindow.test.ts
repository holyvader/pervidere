import { describe, expect, test } from "bun:test";
import { scrollToRow, visibleRange } from "../src/lib/useWindow.ts";

describe("visibleRange", () => {
  test("the rows on screen ± the overscan, spacers keep the height", () => {
    expect(visibleRange(0, 240, 24, 1000, 20)).toEqual({ start: 0, end: 30, top: 0, bottom: 970 * 24 });
    const r = visibleRange(2400, 240, 24, 1000, 20);
    expect(r).toEqual({ start: 80, end: 130, top: 80 * 24, bottom: 870 * 24 });
    expect(r.top + (r.end - r.start) * 24 + r.bottom).toBe(1000 * 24);
  });
  test("clamped at the ends; nothing for no rows", () => {
    expect(visibleRange(1e9, 240, 24, 50, 20)).toMatchObject({ start: 50, end: 50, bottom: 0 });
    expect(visibleRange(-50, 240, 24, 5, 20)).toEqual({ start: 0, end: 5, top: 0, bottom: 0 });
    expect(visibleRange(0, 240, 24, 0)).toEqual({ start: 0, end: 0, top: 0, bottom: 0 });
  });
  test("never more than viewport/rowH + 2·overscan + 1 rows (the DOM bound of F4.3)", () => {
    for (let top = 0; top < 100_000; top += 997) {
      const r = visibleRange(top, 900, 24, 20_000, 20);
      expect(r.end - r.start).toBeLessThanOrEqual(Math.ceil(900 / 24) + 41);
    }
  });
});

describe("scrollToRow", () => {
  test("into view only when needed; centred on a jump", () => {
    expect(scrollToRow(5, 0, 240, 24)).toBeUndefined();
    expect(scrollToRow(20, 0, 240, 24)).toBe(21 * 24 - 240);
    expect(scrollToRow(2, 240, 240, 24)).toBe(48);
    expect(scrollToRow(100, 0, 240, 24, true)).toBe(100 * 24 - 120 + 12);
    expect(scrollToRow(0, 0, 240, 24, true)).toBe(0);
  });
});
