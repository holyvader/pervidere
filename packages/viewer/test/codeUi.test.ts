import { expect, test } from "bun:test";
import type { TestFile, TestNode } from "@pervidere/schema/tests";
import { debugHover } from "../src/components/debug/valueTreeDom.ts";
import { codeUi } from "../src/lib/codeUi.ts";

/* The editor's gutters get their menus through lib/codeUi.ts: App's import of components/menus/codeUi.ts fills it in. */

test("the components fill in every menu the editor's gutters open", async () => {
  await import("../src/components/menus/codeUi.ts");
  const labels = (list: { type: string; label?: unknown }[]) => list.flatMap((e) => (typeof e.label === "string" ? [e.label] : []));
  const at = { x: 0, y: 0 };
  const file = { file: "a.test.ts", package: "", nodes: [] } as unknown as TestFile;
  const node = { id: "a", kind: "test", title: "a", titles: ["a"], line: 1 } as unknown as TestNode;
  expect(labels(codeUi.coverageStrip("a.ts", 3, { text: "x()", hits: 0 }, { missing() {}, next() {}, prev() {} }))).toContain("Next uncovered");
  expect(codeUi.testMarker(file, node).length).toBeGreaterThan(0);
  expect(labels(await codeUi.lineNumber({ file: "a.ts", line: 3, writable: true, at })).length).toBeGreaterThan(0);
  expect(labels(await codeUi.blameBlock({ file: "a.ts", line: 3, commit: undefined, at })).length).toBeGreaterThan(0);
  expect(codeUi.debugHover).toBe(debugHover);
});

test("App fills it in", async () => {
  expect(await Bun.file(new URL("../src/App.tsx", import.meta.url)).text()).toContain('import "./components/menus/codeUi.ts";');
});
