import { describe, expect, test } from "bun:test";
import { sectionSashMenu } from "../src/components/explorer/SectionSash.tsx";
import { resizeSections, weightsOf } from "../src/lib/sectionSizes.ts";

describe("the side view's section heights", () => {
  test("the edge moves between its neighbours", () => {
    expect(resizeSections([300, 100, 100], 1, -50, 70)).toEqual([250, 150, 100]);
    expect(resizeSections([300, 100, 100], 2, 20, 70)).toEqual([300, 120, 80]);
  });
  test("a section at its smallest passes the push on, and it stops when all are", () => {
    expect(resizeSections([300, 100, 100], 2, -100, 70)).toEqual([230, 70, 200]);
    expect(resizeSections([300, 100, 100], 1, 500, 70)).toEqual([360, 70, 70]);
    expect(resizeSections([300, 100], 0, 50, 70)).toEqual([300, 100]);
  });
  test("weights keep their total", () => {
    expect(weightsOf([250, 150, 100], 5)).toEqual([2.5, 1.5, 1]);
  });
  test("the sash's menu resets the heights", () => {
    let reset = 0;
    const menu = sectionSashMenu(() => reset++);
    expect(menu.map((e) => "label" in e && e.label)).toEqual(["Reset the heights"]);
    (menu[0] as { onSelect: () => void }).onSelect();
    expect(reset).toBe(1);
  });
});
