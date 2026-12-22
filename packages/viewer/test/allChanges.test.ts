import { describe, expect, test } from "bun:test";
import type { GitStatusFile } from "@pervidere/schema";
import type { StackNode } from "../src/graph/renderStack.ts";
import { type ChangesHistory, goBackIn, goForwardIn, groupSharedLayouts, pickOrder, pushPlace, stepPick, wasRenderedIn, wasUsedIn } from "../src/lib/allChanges.ts";
import type { ChangedElement } from "../src/lib/changedElements.ts";

const file = (path: string): GitStatusFile => ({ path, status: "modified", additions: 1, deletions: 0 }) as GitStatusFile;

describe("the All changes window's history", () => {
  const start: ChangesHistory = { stack: [{ scope: { kind: "all" }, view: "diagram" }], i: 0 };
  test("a pick is a step; Back and Forward walk them; a new pick drops what Forward had", () => {
    let h = pushPlace(start, { scope: { kind: "file", path: "a.ts" }, view: "diagram" });
    h = pushPlace(h, { scope: { kind: "file", path: "b.ts" }, view: "code" });
    expect(h.i).toBe(2);
    h = goBackIn(goBackIn(h));
    expect(h.stack[h.i]!.scope).toEqual({ kind: "all" });
    expect(goBackIn(h)).toBe(h);
    h = goForwardIn(h);
    expect(h.stack[h.i]!.scope).toEqual({ kind: "file", path: "a.ts" });
    h = pushPlace(h, { scope: { kind: "file", path: "c.ts" }, view: "diagram" });
    expect(h.stack.map((p) => (p.scope.kind === "file" ? p.scope.path : "all"))).toEqual(["all", "a.ts", "c.ts"]);
    expect(goForwardIn(h)).toBe(h);
  });
  test("the same place again is no step", () => {
    expect(pushPlace(start, { scope: { kind: "all" }, view: "diagram" })).toBe(start);
  });
});

describe("next / previous change", () => {
  const files = [file("src/b.ts"), file("src/a.ts")];
  const byFile = new Map<string, ChangedElement[]>([["src/a.ts", [{ node: { id: "a#x" }, change: "changed", line: 1 } as unknown as ChangedElement]]]);
  const removed = new Map([["src/b.ts", [{ name: "gone", kind: "function" as const, line: 3 }]]]);
  const order = pickOrder(files, byFile, removed);
  test("in the list's order: each file, its declarations, what it removed", () => {
    expect(order).toEqual([
      { kind: "file", path: "src/a.ts" },
      { kind: "el", id: "a#x", path: "src/a.ts" },
      { kind: "file", path: "src/b.ts" },
      { kind: "gone", path: "src/b.ts", name: "gone", line: 3 },
    ]);
  });
  test("from all changes: the first (or the last); past the end: nothing", () => {
    expect(stepPick(order, { kind: "all" }, 1)).toEqual(order[0]);
    expect(stepPick(order, { kind: "all" }, -1)).toEqual(order[3]);
    expect(stepPick(order, order[1]!, 1)).toEqual(order[2]);
    expect(stepPick(order, order[3]!, 1)).toBeUndefined();
  });
});

describe("render tree: a layout shared by routes is drawn once", () => {
  const leaf = (id: string): StackNode => ({ id, via: "renders", kids: [], leaves: 1 });
  const route = (id: string, page: string): StackNode => ({ id, via: "root", kids: [{ id: "RootLayout", via: "children", kids: [leaf(page)], leaves: 1 }], leaves: 1 });
  test("routes under the same layout become the layout's children", () => {
    const out = groupSharedLayouts([route("/", "Home"), route("/a", "A")]);
    expect(out).toHaveLength(1);
    expect(out[0]!.id).toBe("RootLayout");
    expect(out[0]!.kids.map((k) => [k.id, k.kids.map((x) => x.id)])).toEqual([
      ["/", ["Home"]],
      ["/a", ["A"]],
    ]);
  });
  test("a route with a layout of its own stays as it is", () => {
    const solo = route("/b", "B");
    expect(groupSharedLayouts([solo])).toEqual([solo]);
  });
});

test("where a removed declaration was used: changed files that named it then and don't now", () => {
  const before = new Map([
    ["page.tsx", "import Chart from './Chart'; <Chart />"],
    ["other.tsx", "const ChartLike = 1;"],
    ["still.tsx", "<Chart />"],
  ]);
  const now = new Map([
    ["page.tsx", "<Stats />"],
    ["other.tsx", "const ChartLike = 2;"],
    ["still.tsx", "<Chart />"],
  ]);
  expect(wasUsedIn("Chart", "Chart.tsx", before, now)).toEqual(["page.tsx"]);
});

test("where a removed component was rendered: files that had `<Name` and no longer do, its own file included", () => {
  const before = new Map([
    ["page.tsx", "const Chart = dynamic(() => import('./Chart')); <Chart points={[1]} />"],
    ["Chart.tsx", "export default function Chart() {}"],
    ["other.tsx", "<ChartLegend />"],
  ]);
  const now = new Map([["page.tsx", "<Stats />"], ["other.tsx", "<ChartLegend />"]]);
  expect(wasRenderedIn("Chart", before, now)).toEqual(["page.tsx"]);
});
