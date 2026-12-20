import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { MenuEntry } from "@rae/design-system";
import type { Snapshot } from "@rae/schema";
import { type CoverageFileData, type CoverageSummary, type FileCoverage, fromIstanbul, lineStates, firstColsOf } from "@rae/schema/coverage";
import { armAround, closeCoverageSplit, focusRows, type FocusRow, inFocus, openCoverageSplit, pickSite, siteExtent, siteToOpen, writeFocus } from "../src/lib/coverageSplit.ts";
import { addedLinesOf, diffSourceOf, elementPatch, marksFor, NO_CHANGES, NOT_WORKTREE, patchCov } from "../src/lib/coverageChanged.ts";
import { coverageModel, restrictToChanged, riskWords } from "../src/lib/coverageGutter.ts";
import { changesElementCov, coverageUnavailable, fileLineMarks, lineWords, riskCount } from "../src/components/git/changesCoverage.ts";
import { codeStripMenu, coverageBarMenu, coverageHeaderMenu, lensSubmenu, sideBySideEntries } from "../src/components/coverage/coverageMenus.tsx";
import { alsoChangedMenu, unlinkedMenu } from "../src/components/tests/testsMenu.tsx";
import { type ChangesMenuContext, lineCoverageEntries, windowEntries } from "../src/components/git/changesMenu.tsx";
import { useCodeEditor } from "../src/lib/codeEditor.ts";
import { setCoverageMode, setCoverageSync, useCoverage } from "../src/lib/coverage.ts";
import { useExplorer } from "../src/store.ts";

/*
 * Side by side (F16) and Changed lines (F17): the pure parts over the fixture's real files and run A
 * (Appendix C), the one-shot site pick (A33), and the entries of every menu these stages added.
 */
const SHOP = join(import.meta.dir, "../../fixtures/tests-app/packages/shop");
const fake = JSON.parse(readFileSync(join(SHOP, "coverage.fake.json"), "utf8"));
const text = (f: string) => readFileSync(join(SHOP, f), "utf8");
const runA = (f: string): CoverageFileData => fromIstanbul({ ...fake.files[f], meta: {} }, f);
const fcOf = (f: string): FileCoverage => ({ data: runA(f), text: text(f) }) as unknown as FileCoverage;
const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
const sub = (es: MenuEntry[], value: string) => {
  const e = es.find((x) => x.type === "submenu" && x.value === value);
  return e && e.type === "submenu" ? e.entries : [];
};

describe("inFocus / focusRows (F16 AC 8)", () => {
  const badge = text("src/Badge.tsx").split("\n");
  const rowCol = badge[12]!.indexOf("<Row") + 1; // 1-based, as the scan's sites
  // Badge's render tree: Badge (rendered in main.tsx), Row under it (site: Badge.tsx 13, under `items.length > 0` at 10)
  const tree: FocusRow[] = [
    { key: "0", id: "Badge", sites: [{ file: "src/main.tsx", line: 3, col: 5 }] },
    { key: "0.0", id: "Row", sites: [{ file: "src/Badge.tsx", line: 13, col: rowCol }], conds: [{ at: { line: 10, col: 7 } }], file: "src/Badge.tsx" },
  ];
  test("a line without a column holds every column; a range holds only its columns", () => {
    expect(inFocus({ line: 13 }, 13, 40)).toBe(true);
    expect(inFocus({ line: 13 }, 12)).toBe(false);
    expect(inFocus({ line: 3, col: 28, endLine: 3, endCol: 47 }, 3, 30)).toBe(true);
    expect(inFocus({ line: 3, col: 28, endLine: 3, endCol: 47 }, 3, 55)).toBe(false);
    expect(inFocus({ line: 3, col: 28, endLine: 4, endCol: null }, 4, 99)).toBe(true);
  });
  test("AC 3 (A31): the strip at line 13 lands on the Row row; line 10 on it by its condition; line 9 falls back to Badge", () => {
    expect(focusRows(tree, { file: "src/Badge.tsx", line: 13 })).toEqual(["0.0"]);
    expect(focusRows(tree, { file: "src/Badge.tsx", line: 10 })).toEqual(["0.0"]);
    expect(focusRows(tree, { file: "src/Badge.tsx", line: 9 }, "Badge")).toEqual(["0"]);
    expect(focusRows(tree, { file: "src/Badge.tsx", line: 9 })).toEqual([]);
    // another file's line 13: nothing
    expect(focusRows(tree, { file: "src/fees.ts", line: 13 }, "fee")).toEqual([]);
  });
  test("AC 4: the underlined arm on checkout.ts line 3 lands on audit, not fee", () => {
    const line = text("src/checkout.ts").split("\n")[2]!;
    const auditCol = line.indexOf("audit(");
    const feeCol = line.indexOf("fee(");
    const arm = armAround(runA("src/checkout.ts"), 3, auditCol)!;
    expect(arm).toBeDefined();
    expect(line.slice(arm[1], arm[3] ?? undefined)).toBe('audit("bulk") + net');
    const calls: FocusRow[] = [
      { key: "a", id: "audit", sites: [{ file: "src/checkout.ts", line: 3, col: auditCol + 1 }] },
      { key: "f", id: "fee", sites: [{ file: "src/checkout.ts", line: 3, col: feeCol + 1 }] },
    ];
    expect(focusRows(calls, { file: "src/checkout.ts", line: 3, col: arm[1], endLine: arm[2], endCol: arm[3] })).toEqual(["a"]);
    // the strip (a whole line): both
    expect(focusRows(calls, { file: "src/checkout.ts", line: 3 })).toEqual(["a", "f"]);
  });
  test("armAround skips if / default-arg and lines where no arm starts", () => {
    expect(armAround(runA("src/checkout.ts"), 4, 4)).toBeUndefined();
    expect(armAround(undefined, 3, 30)).toBeUndefined();
  });
});

describe("siteToOpen / siteExtent", () => {
  test("the first site that never ran, else the first", () => {
    expect(siteToOpen(["a", "b", "c"], [3, 0, 0])).toBe("b");
    expect(siteToOpen(["a", "b"], [1, 2])).toBe("a");
    expect(siteToOpen(["a"])).toBe("a");
    expect(siteToOpen([], [0])).toBeUndefined();
  });
  test("a JSX element to its />, an opening tag to its >, a call to its closing parenthesis", () => {
    const l13 = text("src/Badge.tsx").split("\n")[12]!;
    const [a, b] = siteExtent(l13, l13.indexOf("<Row"), "jsx");
    expect(l13.slice(a, b)).toBe("<Row label={i} />");
    const l8 = "    <div>";
    expect(l8.slice(...siteExtent(l8, 4, "jsx"))).toBe("<div>");
    const l3 = text("src/checkout.ts").split("\n")[2]!;
    expect(l3.slice(...siteExtent(l3, l3.indexOf("fee("), "call"))).toBe("fee(net)");
    expect(siteExtent("x = f(g(1), 2", 4, "call")).toEqual([4, 13]);
    expect(siteExtent("abc", 1, "call")).toEqual([1, 3]);
  });
});

describe("the site pick opens Code once (A33)", () => {
  let before: Record<string, unknown>;
  const ROOT = "/p";
  const snap = {
    rootDir: ROOT,
    nodes: {
      Badge: { id: "Badge", kind: "component", name: "Badge", filePath: "src/Badge.tsx", loc: { line: 4, col: 1 }, endLine: 23 },
      Row: { id: "Row", kind: "component", name: "Row", filePath: "src/Badge.tsx", loc: { line: 1, col: 1 }, endLine: 3 },
    },
    edges: [],
  } as unknown as Snapshot;
  beforeAll(() => {
    const s = useExplorer.getState();
    before = { snapshot: s.snapshot, viewMode: s.viewMode, beside: s.beside, graph: s.graph, selectedId: s.selectedId };
    // the editor split (design: per-file views): the Render tree in the left group, Code in the right
    useExplorer.setState({ snapshot: snap, viewMode: "tree", beside: undefined, focusedSide: "left", groupViews: { left: "tree", right: "code" }, selectedId: "Badge", graph: { ...s.graph, elements: [{ id: "Badge" }, { id: "Row" }] } as never });
    useCodeEditor.setState({ root: ROOT, tabs: ["src/Badge.tsx"], active: "src/Badge.tsx", other: { tabs: ["src/Badge.tsx"], active: "src/Badge.tsx" }, side: "left" });
  });
  afterAll(() => {
    setCoverageMode("off");
    useExplorer.setState(before as never);
  });
  test("lens on, Code beside: one openCode at the site line, the row selected, the site flashed; lens off: not handled", () => {
    setCoverageMode("all");
    const r0 = useCodeEditor.getState().reveal;
    expect(pickSite("Row", { file: "src/Badge.tsx", line: 13, col: 13 }, "missed", "jsx", "tree")).toBe(true);
    expect(useCodeEditor.getState().reveal).toBe(r0 + 1);
    expect(useCodeEditor.getState().caret["src/Badge.tsx"]?.line).toBe(13);
    expect(useExplorer.getState().selectedId).toBe("Row");
    expect(useCoverage.getState().flash).toMatchObject({ file: "src/Badge.tsx", line: 13, col: 12, kind: "jsx", state: "missed" });
    expect(useCoverage.getState().focus).toMatchObject({ file: "src/Badge.tsx", line: 13, from: "tree" });
    // an ordinary select still follows into Code (the flag is one-shot)
    useExplorer.getState().select(undefined);
    const r1 = useCodeEditor.getState().reveal;
    useExplorer.getState().select("Row");
    expect(useCodeEditor.getState().reveal).toBe(r1 + 1);
    setCoverageMode("off");
    expect(useCoverage.getState().focus).toBeUndefined();
    expect(pickSite("Row", { file: "src/Badge.tsx", line: 13, col: 13 }, "missed", "jsx", "tree")).toBe(false);
  });
  test("Follow off: no focus written; lens off clears it", () => {
    setCoverageMode("all");
    setCoverageSync(false);
    writeFocus({ file: "src/Badge.tsx", line: 9, from: "code" });
    expect(useCoverage.getState().focus).toBeUndefined();
    setCoverageSync(true);
    writeFocus({ file: "src/Badge.tsx", line: 9, from: "code" });
    expect(useCoverage.getState().focus).toMatchObject({ line: 9, from: "code" });
  });
  test("openCoverageSplit from Code keeps the view's file (A34); Close the split keeps the lens", () => {
    setCoverageMode("off");
    useCodeEditor.setState({ tabs: ["src/Badge.tsx"], active: "src/Badge.tsx", other: undefined, side: "left" });
    useExplorer.setState({ viewMode: "code", beside: undefined, focusedSide: "left", groupViews: { left: "code", right: "code" } });
    openCoverageSplit("calls");
    const st = useExplorer.getState();
    const ce = useCodeEditor.getState();
    // the file in two groups: the Call tree focused, Code in the other
    expect([st.viewMode, st.beside]).toEqual(["calls", undefined]);
    expect(ce.other?.active).toBe("src/Badge.tsx");
    expect(ce.active).toBe("src/Badge.tsx");
    expect(st.groupViews[ce.side]).toBe("calls");
    expect(st.groupViews[ce.side === "left" ? "right" : "left"]).toBe("code");
    expect(useCoverage.getState().mode).not.toBe("off");
    closeCoverageSplit();
    expect(useCodeEditor.getState().other).toBeUndefined();
    expect(useExplorer.getState().groupViews.left).toBe("calls");
    expect(useCoverage.getState().mode).not.toBe("off");
  });
});

describe("the lens's diff source (F17)", () => {
  const st = (path: string, status: string) => ({ path, status, additions: 1, deletions: 0 }) as never;
  test("rule 1: a session diff or a working-tree comparison; a branch not checked out is disabled", () => {
    const diff = (extra: object) => ({ rootDir: "/p", diff: { compared: "abc", head: { worktree: false }, files: [{ path: "a.ts", status: "modified", additions: 1, deletions: 0 }, { path: "gone.ts", status: "deleted", additions: 0, deletions: 3 }], ...extra } }) as never;
    expect(diffSourceOf(diff({}), {})).toEqual({ disabled: NOT_WORKTREE });
    const s = diffSourceOf(diff({ session: true }), {});
    expect("rule" in s && [s.rule, s.base, s.files.map((f) => f.path)]).toEqual([1, "abc", ["a.ts"]]);
    expect(diffSourceOf(diff({ head: { worktree: true }, files: [] }), {})).toEqual({ disabled: NO_CHANGES });
  });
  test("rule 2: git status of this project against what the Changes view compares with; rule 3: no change", () => {
    const snap = { rootDir: "/p" } as never;
    const s = diffSourceOf(snap, { dir: "/p", compared: "head", files: [st("a.ts", "modified"), st("b.ts", "deleted")] });
    expect("rule" in s && [s.rule, s.base, s.files.map((f) => f.path)]).toEqual([2, "head", ["a.ts"]]);
    expect(diffSourceOf(snap, { dir: "/other", compared: "head", files: [st("a.ts", "modified")] })).toEqual({ disabled: NO_CHANGES });
    expect(diffSourceOf(snap, { dir: "/p", compared: "head", files: [] })).toEqual({ disabled: NO_CHANGES });
    expect(diffSourceOf(snap, { dir: "/p" })).toEqual({ disabled: NO_CHANGES });
    expect(diffSourceOf(undefined, {})).toEqual({ disabled: NO_CHANGES });
  });
  test("changed lines: added only (sorted); a new file: every line with code", () => {
    expect(addedLinesOf({ added: new Set([4, 2]) } as never)).toEqual([2, 4]);
    expect(addedLinesOf({ added: new Set(), all: true } as never, "a\n\nb\r\n")).toEqual([1, 3]);
    expect(addedLinesOf({ added: new Set(), all: true } as never)).toEqual([]);
  });
});

describe("patch marks (F17 AC 2, 4)", () => {
  const changed = { "src/fees.ts": { added: [2, 4, 5, 6], text: text("src/fees.ts") }, "src/Badge.tsx": { added: [20], text: text("src/Badge.tsx") } };
  const node = (id: string, file: string, line: number, end: number) => ({ id, kind: "function", name: id, filePath: file, loc: { line, col: 1 }, endLine: end }) as never;
  test("audit: ⚠ 3 of 3 never ran (missed); fee: ⚠ 1 of 1 partly; Row (unchanged): none; Badge: 1 of 1 ran", () => {
    expect(patchCov(elementPatch(node("audit", "src/fees.ts", 4, 6), changed, fcOf("src/fees.ts")))).toMatchObject({ state: "missed", chip: "⚠ 3 of 3 never ran", risk: true });
    expect(patchCov(elementPatch(node("fee", "src/fees.ts", 1, 3), changed, fcOf("src/fees.ts")))).toMatchObject({ state: "partial", chip: "⚠ 1 of 1 partly", risk: true });
    expect(patchCov(elementPatch(node("Row", "src/Badge.tsx", 1, 3), changed, fcOf("src/Badge.tsx")))).toBeUndefined();
    expect(patchCov(elementPatch(node("Badge", "src/Badge.tsx", 4, 23), changed, fcOf("src/Badge.tsx")))).toMatchObject({ state: "covered", chip: "1 of 1 ran", risk: false });
    // not measured at all: no mark
    expect(patchCov(elementPatch(node("x", "src/fees.ts", 4, 6), changed, null))).toBeUndefined();
  });
  test("Code in Changed lines: marks only on changed lines, ⚠ on those that didn't fully run (fees.ts 2, 4, 5, 6; Badge.tsx 20 without)", () => {
    const fees = restrictToChanged(coverageModel(fcOf("src/fees.ts"), text("src/fees.ts")), new Set([2, 4, 5, 6]));
    expect([...fees.lines.keys()].sort()).toEqual([2, 4, 5, 6]);
    expect([...fees.lines.values()].every((m) => m.risk)).toBe(true);
    const badge = restrictToChanged(coverageModel(fcOf("src/Badge.tsx"), text("src/Badge.tsx")), new Set([20]));
    expect([...badge.lines.keys()]).toEqual([20]);
    expect(badge.lines.get(20)!.risk).toBeFalsy();
    expect(badge.unders.every((u) => u.line === 20)).toBe(true);
    expect(riskWords({ state: "missed" }, 5).title).toBe("⚠ Changed and never ran");
    expect(riskWords({ state: "partial" }, 2).sub).toContain("Line 2");
  });
});

describe("the diff and the lens together (F17 AC 9: one case per row of the table)", () => {
  test("Code: the merge view's background wins the fill; strip / underline / ⚠ still draw; deleted chunks get nothing", () => {
    expect(marksFor({ place: "code", cov: "missed", mergeColoured: true })).toEqual({ diff: true, diffFill: true, cov: true, covFill: false });
    expect(marksFor({ place: "code", cov: "covered" })).toEqual({ diff: false, diffFill: false, cov: true, covFill: true });
    expect(marksFor({ place: "code", cov: "missed", deleted: true })).toMatchObject({ cov: false, covFill: false });
  });
  test("tree rows: an added / removed row keeps the diff's colour and drops the tint (glyph stays); a changed row has both", () => {
    expect(marksFor({ place: "row", change: "added", cov: "partial" })).toEqual({ diff: true, diffFill: true, cov: true, covFill: false });
    expect(marksFor({ place: "row", change: "changed", cov: "partial" })).toEqual({ diff: true, diffFill: false, cov: true, covFill: true });
  });
  test("diagram cards: added keeps the diff fill with coverage's bar and chip (F15 AC 3); modified gets coverage's fill", () => {
    expect(marksFor({ place: "card", change: "added", cov: "missed" })).toEqual({ diff: true, diffFill: true, cov: true, covFill: false });
    expect(marksFor({ place: "card", change: "changed", cov: "missed" })).toEqual({ diff: true, diffFill: false, cov: true, covFill: true });
  });
  test("Explorer rows and Details: both show, nothing fills", () => {
    expect(marksFor({ place: "explorer", change: "changed", cov: "covered" })).toEqual({ diff: true, diffFill: false, cov: true, covFill: false });
    expect(marksFor({ place: "details", change: "added", cov: "missed" })).toEqual({ diff: true, diffFill: false, cov: true, covFill: false });
    expect(marksFor({ place: "row", cov: "none" })).toMatchObject({ cov: false });
  });
});

describe("the All changes window's Coverage switch (F17 AC 5)", () => {
  test("disabled: not the working tree, or no run holds a file", () => {
    expect(coverageUnavailable("abc123", ["a.ts"], () => true)).toBe(NOT_WORKTREE);
    expect(coverageUnavailable("worktree", ["a.ts"], () => false)).toBe("Run coverage first");
    expect(coverageUnavailable("worktree", ["a.ts", "b.ts"], (f) => f === "b.ts")).toBeUndefined();
  });
  test("row marks: every line with a state, ⚠ only on changed lines that didn't fully run; the file's ⚠ count", () => {
    const fees = text("src/fees.ts");
    const m = fileLineMarks(lineStates(runA("src/fees.ts"), firstColsOf(fees)), [2, 4, 5, 6]);
    expect(m.get(5)).toEqual({ state: "missed", risk: true });
    expect(m.get(1)?.risk).toBe(false);
    expect(lineWords("packages/shop/src/fees.ts", 5, m.get(5)!)).toBe("fees.ts:5 never ran");
    expect(riskCount({ never: 3, partly: 1 } as never)).toBe(4);
    expect(riskCount(undefined)).toBe(0);
    const cov = { changed: { "src/fees.ts": { added: [4, 5, 6], text: fees } }, files: new Map([["src/fees.ts", fcOf("src/fees.ts")]]) } as never;
    expect(changesElementCov(cov, { id: "audit", kind: "function", filePath: "src/fees.ts", loc: { line: 4, col: 1 }, endLine: 6 } as never)?.chip).toBe("⚠ 3 of 3 never ran");
    expect(changesElementCov(undefined, { id: "audit" } as never)).toBeUndefined();
  });
});

describe("menus (CLAUDE.md: a unit test for each new menu's entries)", () => {
  const sum = {
    snapshot: { id: "a", package: "packages/shop", runner: "fake", at: Date.now() - 60_000, scope: { label: "all tests in shop" }, files: 1, texts: true, pinned: false },
    files: [{ file: "packages/shop/src/price.ts", statements: { covered: 3, total: 5 }, branches: null, functions: { covered: 1, total: 1 }, lines: { covered: 3, total: 5 } }],
  } as unknown as CoverageSummary;
  beforeAll(() => useCoverage.setState({ summaries: { "packages/shop": sum } }));
  afterAll(() => {
    setCoverageMode("off");
    useCoverage.setState({ summaries: {} });
  });
  test("the Coverage bar: lens ▸ │ Side by side with ▸ · Follow │ Run again · Keep · Run tests for my changes │ Copy · Show in Tests │ Clear", () => {
    expect(labels(coverageBarMenu())).toEqual(["Coverage", "|", "Side by side with", "Follow between the panes", "|", "Run again with coverage", "Keep this run as a baseline…", "Compare with", "Run tests for my changes", "|", "Copy summary", "Show in Tests", "|", "Clear coverage"]);
  });
  test("Side by side ▾: the three views (✓ on the open one) and Close the split", () => {
    useCodeEditor.setState({ tabs: ["a.ts"], active: "a.ts", other: { tabs: ["a.ts"], active: "a.ts" }, side: "left" });
    useExplorer.setState({ viewMode: "calls", beside: undefined, area: "editor", focusedSide: "left", groupViews: { left: "calls", right: "code" } });
    const es = sideBySideEntries();
    expect(labels(es)).toEqual(["Render tree", "Call tree", "Diagram", "|", "Close the split"]);
    expect(es.map((e) => (e.type === "item" ? e.hint : undefined))).toEqual([undefined, "✓", undefined, undefined, undefined]);
    useCodeEditor.setState({ other: undefined });
    useExplorer.setState({ viewMode: "code", beside: undefined });
    const closed = sideBySideEntries().find((e) => e.type === "item" && e.value === "split:close");
    expect(closed?.type === "item" && closed.disabled).toBe(true);
  });
  test("the lens submenu offers Changed lines, disabled with the reason when there's no change", () => {
    const s = lensSubmenu("Coverage");
    const changed = s.type === "submenu" ? s.entries.find((e) => e.type === "item" && e.value === "mode:changed") : undefined;
    expect(changed?.type === "item" && changed.disabled).toBe(true);
    expect(changed?.type === "item" && changed.label).toBe("Changed lines (no changes to show coverage for)");
  });
  test("Code's strip: Show this in ▸ the three views; a ⚠ line adds Run the tests for this change", () => {
    setCoverageMode("all");
    const es = codeStripMenu("packages/shop/src/fees.ts", 5, { text: "x", hits: 0, risk: true }, { missing: () => {}, next: () => {}, prev: () => {} });
    expect(labels(sub(es, "show-this-in"))).toEqual(["Render tree", "Call tree", "Diagram"]);
    expect(labels(es)).toContain("Run the tests for this change");
    expect(labels(codeStripMenu("f.ts", 1, { text: "x", hits: 1 }, { missing: () => {}, next: () => {}, prev: () => {} }))).not.toContain("Run the tests for this change");
  });
  test("the Tests workspace's notes: Also changed (Run │ Copy) and no linked test (Open │ Ask Claude │ Copy)", () => {
    expect(labels(alsoChangedMenu("packages/lcov"))).toEqual(["Run", "|", "Copy package path"]);
    expect(labels(unlinkedMenu(["packages/shop/src/fees.ts"]))).toEqual(["Open fees.ts in Code", "|", "Ask Claude to write tests for fees.ts", "|", "Copy"]);
  });
  test("the Coverage tab's header: Changed files only (✓) above Sort by in Changed lines mode", () => {
    const es = coverageHeaderMenu({ key: "branches", desc: false }, () => {}, { on: true, toggle: () => {} });
    expect(labels(es)).toEqual(["Changed files only", "|", "Sort by", "Reset sort"]);
    expect(es[0]?.type === "item" && es[0].hint).toBe("✓");
    expect(labels(coverageHeaderMenu({ key: "branches", desc: false }, () => {}))).toEqual(["Sort by", "Reset sort"]);
  });
  const ctx = (extra: Partial<ChangesMenuContext> = {}): ChangesMenuContext =>
    ({ snapshot: { rootDir: "/p", nodes: {} }, scope: { kind: "all" }, view: "code", views: [], pick: () => {}, showIn: () => {}, go: () => {}, allFiles: false, setAllFiles: () => {}, worktree: true, changed: new Set(), ...extra }) as ChangesMenuContext;
  test("the All changes window: Coverage (✓) and Run tests for my changes in its own menu", () => {
    const es = windowEntries(ctx({ coverage: { on: true, toggle: () => {} }, runChanged: () => {} }));
    expect(labels(es)).toEqual(["Show all changes", "Back", "Forward", "|", "View", "List all files", "Coverage", "Run tests for my changes"]);
    expect(labels(windowEntries(ctx({ coverage: { on: false, reason: NOT_WORKTREE, toggle: () => {} } })))).not.toContain("Run tests for my changes");
  });
  test("a marked diff row: Coverage ▸ Show what's missing · Run its tests · Copy \"fees.ts:5 never ran\" · Ask Claude; none on an unmarked row", () => {
    const riskRows = [{ dataset: { b: "4" } }, { dataset: { b: "5" } }];
    const section = { querySelectorAll: () => riskRows };
    const row = (cov?: string) => ({ dataset: { b: "5", ...(cov ? { cov } : {}) }, title: "", querySelector: () => ({ title: "⚠ fees.ts:5 never ran: changed and not fully run" }), closest: () => section }) as unknown as HTMLElement;
    const es = lineCoverageEntries(ctx(), row("missed"), "packages/shop/src/fees.ts");
    expect(labels(es)).toEqual(["Coverage"]);
    expect(labels(sub(es, "coverage"))).toEqual(["Show what's missing in this file", "Run its tests with coverage", 'Copy "fees.ts:5 never ran"', "Ask Claude to write a test for the changed lines that never ran"]);
    // a comparison (not the working tree): copy and Ask Claude only
    expect(labels(sub(lineCoverageEntries(ctx({ worktree: false }), row("missed"), "x/fees.ts"), "coverage"))).toEqual(['Copy "fees.ts:5 never ran"', "Ask Claude to write a test for the changed lines that never ran"]);
    expect(lineCoverageEntries(ctx(), row(), "x/fees.ts")).toEqual([]);
  });
});
