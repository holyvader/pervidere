import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@rae/design-system";
import type { CoverageSummary } from "@rae/schema/coverage";
import {
  calloutMenu,
  callPillMenu,
  codeStripMenu,
  coverageAreaMenu,
  coverageStatusMenu,
  detailsCoverageMenu,
  jsxRowCoverageEntries,
  legendHelpMenu,
  metersMenu,
} from "../src/components/coverage/coverageMenus.tsx";
import { setCoverageMode, useCoverage } from "../src/lib/coverage.ts";

/*
 * The entries of every coverage menu (CLAUDE.md: a unit test for each menu's entries; impl review
 * R3): the seven the coverage lens added without one, the Details "Tests & coverage" section's
 * (its Run, Debug and "Open in Code with the lens" buttons) and the Details render tree row's
 * coverage entries.
 */
const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
const sum = {
  snapshot: { id: "a", package: "packages/shop", runner: "fake", at: Date.now() - 60_000, scope: { label: "all tests in shop" }, files: 1, texts: true, pinned: false },
  files: [{ file: "packages/shop/src/price.ts", statements: { covered: 3, total: 5 }, branches: { covered: 1, total: 2 }, functions: { covered: 1, total: 1 }, lines: { covered: 3, total: 5 }, missing: { lines: 2, branches: 1, functions: 0 } }],
} as unknown as CoverageSummary;

beforeAll(() => useCoverage.setState({ summaries: { "packages/shop": sum } }));
afterAll(() => {
  setCoverageMode("off");
  useCoverage.setState({ summaries: {} });
});

describe("coverage menus (R3)", () => {
  test("Code's strip: navigate · run · copy · the lens · Ask Claude", () => {
    setCoverageMode("all");
    const l = labels(codeStripMenu("packages/shop/src/price.ts", 3, { text: "x", hits: 0 }, { missing: () => {}, next: () => {}, prev: () => {} }));
    expect(l).toEqual([
      "Show what's missing",
      "Next uncovered",
      "Previous uncovered",
      "|",
      "Run this file's tests with coverage",
      "Coverage lens: off",
      "|",
      'Copy "line 3: never ran"',
      "Copy hit count",
      "|",
      "Ask Claude to write a test for this line",
    ]);
  });
  test("the provider callout: Copy command · Run again with coverage", () => {
    expect(labels(calloutMenu({ provider: "v8", package: "packages/x", install: "bun add -d @vitest/coverage-v8" }))).toEqual(["Copy command", "|", "Run again with coverage"]);
  });
  test("the meters: Copy summary", () => {
    expect(labels(metersMenu(sum))).toEqual(["Copy summary"]);
  });
  test("the Call tree's branch pill: Go to the branch · Copy · Ask Claude", () => {
    expect(labels(callPillMenu("packages/shop/src/fees.ts", 4, "if · never true"))).toEqual(["Go to the branch in Code", "|", "Copy", "|", "Ask Claude to write a test for this branch"]);
  });
  test("the legend's ?: Copy this note · Coverage lens ▸", () => {
    expect(labels(legendHelpMenu("note"))).toEqual(["Copy this note", "|", "Coverage lens"]);
  });
  test("the status item: Coverage lens ▸ · Run all with coverage · Show in Tests", () => {
    expect(labels(coverageStatusMenu())).toEqual(["Coverage lens", "|", "Run all with coverage", "|", "Show in Tests"]);
  });
  test("the Coverage tab's empty area: Run all with coverage · Clear coverage", () => {
    expect(labels(coverageAreaMenu())).toEqual(["Run all with coverage", "|", "Clear coverage"]);
  });
  test("Details › Tests & coverage: Open in Code with the lens · Run · Debug · with coverage · Coverage lens ▸", () => {
    expect(labels(detailsCoverageMenu("packages/shop/src/price.ts", "packages/shop/src/price.ts#price"))).toEqual([
      "Open in Code with the lens",
      "|",
      "Run its tests",
      "Debug its tests",
      "Run its tests with coverage",
      "|",
      "Coverage lens",
    ]);
  });
  test("Details' render tree row with the lens on: Go to it in Code · Copy coverage · Ask Claude", () => {
    expect(labels(jsxRowCoverageEntries("packages/shop/src/Badge.tsx", 9, "b", "never ran"))).toEqual(["Go to it in Code", "Copy coverage", "Ask Claude to write a test for this"]);
  });
});
