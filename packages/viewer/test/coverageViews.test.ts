import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { MenuEntry } from "@pervidere/design-system";
import type { Snapshot } from "@pervidere/schema";
import { type CoverageFileData, type CoverageSummary, type CoverageSummaryRow, type FileCoverage, fromIstanbul, missingCounts, missingOf, summaryOf } from "@pervidere/schema/coverage";
import { scan } from "../../scanner/src/scan.ts";
import { buildTree, visibleRows } from "../src/graph/tree.ts";
import { EditorState } from "@codemirror/state";
import { coverageLens, coverageShown, setCoverage, uncoveredStops } from "../src/lib/coverageGutter.ts";
import { coverageModel } from "../src/lib/coverageModel.ts";
import { countsText, DEFAULT_SORT, LEGEND_NOTES, missingItems, runLabel, sortRows } from "../src/lib/coverageView.ts";
import { explorerCoverage } from "../src/components/coverage/explorerCoverage.ts";
import { coverageBarMenu, coverageHeaderMenu, coverageRowMenu, detailsCoverageMenu, detailsRowMenu, elementCoverageGroup, lensSubmenu, lensToggleItem, missingItemMenu, pillMenu, runPickerRowMenu } from "../src/components/coverage/coverageMenus.tsx";
import { elementMenu } from "../src/components/menus/elementMenu.tsx";
import { paneMenuEntries } from "../src/components/nodeMenu.tsx";
import { elementCoverage } from "../src/lib/coverageLens.ts";
import { setCoverageMode, useCoverage } from "../src/lib/coverage.ts";
import { keyHint } from "../src/lib/keymap.ts";
import { lensKeyOf } from "../src/lib/testsView.ts";
import { RECOVERY } from "../src/components/errors/recovery.ts";
import { useExplorer } from "../src/store.ts";
import { renameRunMenu } from "../src/components/coverage/runNameMenu.ts";
import { runNameOk, useRenameRun } from "../src/lib/runName.ts";
import { withCoverage } from "../src/components/canvas/nodes.ts";
import { buildIndex } from "../src/graph/relations.ts";

/*
 * The lens's views (F9, F11, F12, F15): Code's line marks and F7 stops on price.ts (Appendix C run A),
 * the What's missing items, the Coverage table's order, the Explorer's numbers, and the entries of
 * every new menu (CLAUDE.md: every surface has a right-click menu).
 */
const APP = join(import.meta.dir, "../../fixtures/tests-app");
const SHOP = join(APP, "packages/shop");
const fake = JSON.parse(readFileSync(join(SHOP, "coverage.fake.json"), "utf8"));
const P = (f: string) => `packages/shop/${f}`;
const data = (f: string): CoverageFileData => fromIstanbul({ ...fake.files[f], meta: {} }, P(f));
const fc = (f: string): FileCoverage => ({ snapshot: "a", data: data(f), stale: false });
const rowOf = (f: string): CoverageSummaryRow => {
  const d = data(f);
  return { file: d.file, ...summaryOf(d), missing: missingCounts(missingOf(d)) };
};
const MEASURED = ["src/price.ts", "src/Badge.tsx", "src/checkout.ts", "src/fees.ts"];
const src = (f: string) => readFileSync(join(SHOP, f), "utf8");
const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
const summary = (): CoverageSummary =>
  ({
    snapshot: { id: "a", package: "packages/shop", runner: "fake", at: Date.now() - 120_000, scope: { label: "all tests in shop" }, files: MEASURED.length, texts: true, pinned: false },
    files: MEASURED.map(rowOf),
  }) as unknown as CoverageSummary;

let s: Snapshot;
beforeAll(async () => {
  s = await scan(APP, { cache: false, types: false });
});

describe("Code (F9 AC 2, 6)", () => {
  test("price.ts: missed 3, 9, 10, 13, 14, 17, 18, 19; partial 2, 5; covered 1, 4, 6, 7, 8, 11, 12, 15, 16", () => {
    const m = coverageModel(fc("src/price.ts"), src("src/price.ts"));
    const by = (st: string) => [...m.lines].filter(([, x]) => x.state === st).map(([l]) => l).sort((a, b) => a - b);
    expect(by("missed")).toEqual([3, 9, 10, 13, 14, 17, 18, 19]);
    expect(by("partial")).toEqual([2, 5]);
    expect(by("covered")).toEqual([1, 4, 6, 7, 8, 11, 12, 15, 16]);
  });
  test("F7 stops: 2, 3, 5, 9, 13, 17 (each partial line, the first line of each missed run)", () => {
    expect(uncoveredStops(coverageModel(fc("src/price.ts"), src("src/price.ts")).lines)).toEqual([2, 3, 5, 9, 13, 17]);
  });
  test("stale without kept text: every code line is 'not measured', no underline", () => {
    const m = coverageModel({ ...fc("src/price.ts"), stale: true }, src("src/price.ts"));
    expect([...m.lines.values()].every((x) => x.state === "stale")).toBe(true);
    expect(m.unders).toEqual([]);
  });
  test("stale with the run's text: an added line is stale, the rest keep their marks", () => {
    const text = src("src/price.ts");
    const edited = text.replace("\n", "\nconst added = 1;\n");
    const m = coverageModel({ ...fc("src/price.ts"), stale: true, text }, edited);
    expect(m.lines.get(2)?.state).toBe("stale");
    expect(m.lines.get(3)?.state).toBe("partial");
    expect(m.lines.get(4)?.state).toBe("missed");
  });
  test("coverage that arrives while the buffer has unsaved edits is laid through them (code review S1)", () => {
    const text = src("src/price.ts");
    const dirty = text.replace("\n", "\nconst typed = 1;\n");
    // the disk is unchanged: not stale, `text` is the disk's
    const m = coverageModel({ ...fc("src/price.ts"), text }, dirty);
    expect(m.lines.get(2)?.state).toBe("stale");
    expect(m.lines.get(3)?.state).toBe("partial");
    expect(m.lines.get(4)?.state).toBe("missed");
    expect(m.unders.every((u) => u.line !== 2)).toBe(true);
  });
  test("the server's stale lines (a file saved since the run) follow the buffer's own edits (B1 + S1)", () => {
    const disk = src("src/price.ts");
    const m = coverageModel({ ...fc("src/price.ts"), stale: true, text: disk, staleLines: [4] }, `// top\n${disk}`);
    expect(m.lines.get(1)?.state).toBe("stale");
    expect(m.lines.get(5)?.state).toBe("stale");
    expect(m.lines.get(3)?.state).toBe("partial");
  });
});

describe("Code: marks follow edits without re-diffing the file (code review S3)", () => {
  const FILE = P("src/big.ts");
  const bigText = (n: number) => Array.from({ length: n }, (_, i) => `const x${i} = ${i};`).join("\n");
  const bigData = (n: number): CoverageFileData => ({ file: FILE, hash: "", provider: "v8", s: Array.from({ length: n }, (_, i) => ({ at: [i + 1, 0, i + 1, 10] as [number, number, number, number], n: i % 2 })), f: [], b: [] });
  const start = (n: number) => {
    const text = bigText(n);
    let st = EditorState.create({ doc: text, extensions: coverageLens(FILE) });
    st = st.update({ effects: setCoverage.of(coverageModel({ data: bigData(n), stale: false, text }, text)) }).state;
    return st;
  };
  const marked = (st: EditorState) => coverageShown(st)!.now;
  test("2100 lines, edits on the first and the last line: every other line keeps its mark", () => {
    let st = start(2100);
    expect(marked(st).size).toBe(2100);
    st = st.update({ changes: { from: 0, insert: "// " } }).state;
    st = st.update({ changes: { from: st.doc.length, insert: " // end" } }).state;
    const now = marked(st);
    expect(now.size).toBe(2098);
    expect(now.has(1)).toBe(false);
    expect(now.has(2100)).toBe(false);
    expect(now.get(1000)?.state).toBe("covered");
    expect(now.get(1001)?.state).toBe("missed");
  });
  test("a keystroke in a 2000-line file stays cheap", () => {
    let st = start(2000);
    st = st.update({ changes: { from: 0, insert: "// " } }).state;
    const t = performance.now();
    for (let i = 0; i < 50; i++) st = st.update({ changes: { from: st.doc.line(1000).from, insert: "x" } }).state;
    const per = (performance.now() - t) / 50;
    expect(per).toBeLessThan(5);
    expect(marked(st).size).toBe(1998);
  });
  test("a new line typed above moves the marks down; the typed line has none; going back restores them", () => {
    const st0 = start(20);
    const at = st0.doc.line(5).from;
    let st = st0.update({ changes: { from: at, insert: "\n" } }).state;
    expect(marked(st).has(5)).toBe(false);
    expect(marked(st).get(6)?.state).toBe(marked(st0).get(5)?.state);
    expect(marked(st).get(21)?.state).toBe(marked(st0).get(20)?.state);
    st = st.update({ changes: { from: at, to: at + 1 } }).state;
    expect(marked(st).size).toBe(20);
    // a character typed on line 6 removes that line's mark only
    st = st.update({ changes: { from: st.doc.line(6).from + 2, insert: "z" } }).state;
    expect(marked(st).has(6)).toBe(false);
    expect(marked(st).size).toBe(19);
  });
});

describe("What's missing (F9 AC 4)", () => {
  test("price.ts: lines 3, 10, 14, 18; four branches in line order; unused · line 17", () => {
    const items = missingItems(missingOf(data("src/price.ts"), src("src/price.ts")));
    expect(items.filter((i) => i.group === "lines").map((i) => i.text)).toEqual(["3", "10", "14", "18"]);
    expect(items.filter((i) => i.group === "branches")).toHaveLength(4);
    const lines = items.filter((i) => i.group === "branches").map((i) => Number(i.text.split(" ")[1]));
    expect(lines).toEqual([...lines].sort((a, b) => a - b));
    expect(items.filter((i) => i.group === "functions").map((i) => i.text)).toEqual(["unused · line 17"]);
  });
});

describe("Coverage table, bar and Details text (F8, F12, F15 AC 5)", () => {
  test("default sort: Branches ascending, files with nothing missing sink", () => {
    const rows = MEASURED.map(rowOf);
    const order = sortRows(rows, DEFAULT_SORT).map((r) => r.file.replace("packages/shop/", ""));
    expect(order).toHaveLength(4);
    const nothing = (f: string) => {
      const r = rows.find((x) => x.file === P(f))!;
      return r.missing!.lines + r.missing!.branches + r.missing!.functions === 0;
    };
    const firstNothing = order.findIndex(nothing);
    if (firstNothing >= 0) expect(order.slice(firstNothing).every(nothing)).toBe(true);
    expect(sortRows(rows, { key: "file", desc: true }).map((r) => r.file)).toEqual([...rows.map((r) => r.file)].sort().reverse());
  });
  test("the legend's notes, verbatim; the run label; Details' counts", () => {
    expect(LEGEND_NOTES[0]).toBe("The tint follows the code that ran, the numbers count lines the runner counts.");
    expect(LEGEND_NOTES).toHaveLength(4);
    expect(runLabel([], 0)).toBe("No run yet");
    expect(runLabel([summary()], Date.now())).toStartWith("all tests in shop · ");
    expect(countsText({ covered: 3, total: 5 })).toBe("3 / 5 · 60%");
    expect(countsText({ covered: 7, total: 11 })).toBe("7 / 11 · 63.6%");
  });
});

describe("Explorer (F15 AC 4)", () => {
  test("Badge.tsx 50%, fees.ts 50%, the src folder 59% (13 / 22); main.tsx and lonely.ts none", () => {
    const roots = buildTree(s, { excluded: new Set(), hideAll: false });
    const open = new Set<string>();
    const walk = (ns: typeof roots) => ns.forEach((n) => (open.add(n.key), walk(n.children)));
    walk(roots);
    const { rows } = visibleRows(roots, open, "", undefined, undefined, undefined);
    const nodes = rows.map((r) => r.node);
    const all = MEASURED.map(rowOf);
    const out = explorerCoverage(s, nodes, all, (f) => all.find((r) => r.file === f), (f) => (MEASURED.includes(f.replace("packages/shop/", "")) ? fc(f.replace("packages/shop/", "")) : undefined));
    const by = (path: string, kind = "file") => {
      const n = nodes.find((x) => x.path === path && (x.kind === kind || (kind === "file" && x.file)));
      return n ? out.get(n.key)?.chip : "no row";
    };
    expect(by(P("src/Badge.tsx"))).toBe("50%");
    expect(by(P("src/fees.ts"))).toBe("50%");
    expect(by(P("src"), "folder")).toBe("59%");
    expect(by(P("src/main.tsx"))).toBeUndefined();
    expect(by(P("src/lonely.ts"))).toBeUndefined();
  });
});

describe("Diagram (F15 AC 2)", () => {
  test("lens off: the same array and node objects; on: cov in the data of the nodes it holds only", () => {
    const nodes = [{ id: "a", data: { x: 1 } }, { id: "b", data: { x: 2 } }] as unknown as Parameters<typeof withCoverage>[0];
    expect(withCoverage(nodes, undefined)).toBe(nodes);
    expect(withCoverage(nodes, new Map())).toBe(nodes);
    const c = { state: "partial", totals: rowOf("src/price.ts"), chip: "60%" } as const;
    const out = withCoverage(nodes, new Map([["a", c]]));
    expect((out[0]!.data as { cov?: unknown }).cov).toBe(c);
    expect(out[1]).toBe(nodes[1]!);
  });
});

describe("menus (CLAUDE.md: every surface)", () => {
  beforeAll(() => {
    useExplorer.setState({ snapshot: s, index: buildIndex(s) });
    useCoverage.setState({ summaries: { "packages/shop": summary() }, files: {} });
  });
  test("the lens toggle and its submenu carry the key (⌃⇧L / Ctrl+Shift+F8)", () => {
    const t = lensToggleItem();
    expect(t.type === "item" ? t.hint : undefined).toBe(keyHint("coverageLens"));
    expect(["⌃⇧L", "Ctrl+Shift+F8"]).toContain(keyHint("coverageLens"));
    const sub = lensSubmenu();
    expect(sub.type === "submenu" && labels(sub.entries)).toEqual(["Off", "All code", "Changed lines (no changes to show coverage for)"]);
    expect(lensKeyOf({ key: "F8", code: "F8", ctrlKey: true, shiftKey: true, metaKey: false, altKey: false }, false)).toBe(true);
    expect(lensKeyOf({ key: "L", code: "KeyL", ctrlKey: true, shiftKey: true, metaKey: false, altKey: false }, true)).toBe(true);
    expect(lensKeyOf({ key: "L", code: "KeyL", ctrlKey: true, shiftKey: true, metaKey: true, altKey: false }, true)).toBe(false);
  });
  test("the element menu's Coverage group: after Tests, before Copy ▸; none for an element without data", () => {
    const id = P("src/Badge.tsx#Badge");
    const cov = elementCoverage(s.nodes[id], rowOf("src/Badge.tsx"), fc("src/Badge.tsx"));
    expect(labels(elementCoverageGroup(id, cov))).toEqual(["Show what's missing", "Open in Code with the lens", "Run its tests with coverage", "Copy coverage"]);
    const l = labels(elementMenu(id));
    expect(l.indexOf("Show what's missing")).toBeGreaterThan(-1);
    expect(l.indexOf("Show what's missing")).toBeLessThan(l.indexOf("Copy"));
    expect(elementCoverageGroup(P("src/main.tsx"))).toEqual([]);
    expect(elementCoverageGroup(P("src/lonely.ts"))).toEqual([]);
  });
  // something on the diagram (an empty one has a short menu of its own: addElements.test.ts)
  const withCard = () => useExplorer.setState({ graph: { elements: [{ id: "x" }], edges: [] } as never });
  test("the diagram's menu: Coverage lens ▸ beside the minimap", () => {
    withCard();
    const l = labels(paneMenuEntries({ add: () => {}, fit: () => {}, minimap: false, setMinimap: () => {} }));
    expect(l.indexOf("Coverage lens")).toBe(l.indexOf("Show minimap") + 1);
  });
  test("the diagram's menu: the diff in tooltips, only with changes marked", () => {
    withCard();
    const menu = () => labels(paneMenuEntries({ add: () => {}, fit: () => {}, minimap: false, setMinimap: () => {} }));
    const before = useExplorer.getState();
    expect(menu().some((x) => /diff in tooltips/.test(x))).toBe(false);
    useExplorer.setState({ snapshot: { ...before.snapshot!, diff: { nodes: {}, files: [] } as never }, diffCode: false });
    expect(menu()).toContain("Show diff in tooltips");
    useExplorer.setState({ diffCode: true });
    expect(menu()).toContain("Hide diff in tooltips");
    useExplorer.setState({ snapshot: before.snapshot, diffCode: before.diffCode });
  });
  test("bar, table header and rows, run picker rows, pills, missing items, Details", () => {
    setCoverageMode("all");
    const bar = labels(coverageBarMenu());
    expect(bar.length).toBeGreaterThan(2);
    expect(bar.at(-1)).not.toBe("|");
    expect(labels(coverageHeaderMenu({ key: "branches", desc: false }, () => {}))[0]).toMatch(/Sort/);
    const row = labels(coverageRowMenu(rowOf("src/price.ts"), [3, 10], () => {}));
    expect(row[0]).toMatch(/Open/);
    expect(row).toContain("Copy");
    const pick = labels(runPickerRowMenu(summary().snapshot, false));
    expect(pick[0]).toBe("Show this run");
    expect(pick.at(-1)).toBe("Delete");
    expect(labels(pillMenu(P("src/Badge.tsx"), 5, "when open: never true (0 of 1)")).length).toBeGreaterThan(1);
    const miss = labels(missingItemMenu(P("src/price.ts"), 3, "3", { go: () => {} }));
    expect(miss[0]).toMatch(/Go to line|Open at line/);
    expect(labels(detailsCoverageMenu(P("src/price.ts")))).toEqual(["Open in Code with the lens", "|", "Run its tests", "Debug its tests", "Run its tests with coverage", "|", "Coverage lens"]);
    expect(labels(detailsRowMenu("Statements 3 / 5 · 60%", P("src/Badge.tsx")))).toEqual(["Copy", "|", "Ask Claude to write a test for this"]);
    setCoverageMode("off");
  });
  test("Reset Tests also forgets the lens and the table's sort", () => {
    expect(RECOVERY.tests.reset!.keys("pervidere.coverageMode")).toBe(true);
    expect(RECOVERY.tests.reset!.keys("pervidere.coverageSort")).toBe(true);
  });
});

describe("fix round 1 (stage 2 test report m4, m6, rename)", () => {
  const select = (es: MenuEntry[], label: string) => {
    const e = es.find((x) => x.type === "item" && x.label === label);
    if (e?.type !== "item") throw new Error(`no entry ${label}: ${labels(es).join(" · ")}`);
    e.onSelect?.();
  };
  test("m4: the Coverage bar's menu keeps the shown run as a baseline (asks for its name in the app)", async () => {
    const sum = summary();
    useCoverage.setState({ summaries: { "packages/shop": sum } });
    const bar = labels(coverageBarMenu());
    expect(bar).toContain("Keep this run as a baseline…");
    // after Run again, before Copy summary
    expect(bar.indexOf("Keep this run as a baseline…")).toBe(bar.indexOf("Run again with coverage") + 1);
    // never window.prompt: the name is asked in the app's own dialog
    const g = globalThis as { prompt?: unknown };
    const prompt = g.prompt;
    let prompted = false;
    g.prompt = () => ((prompted = true), null);
    try {
      select(coverageBarMenu(), "Keep this run as a baseline…");
      // (after the menu has closed)
      await Bun.sleep(5);
    } finally {
      g.prompt = prompt;
    }
    expect(prompted).toBe(false);
    expect(useRenameRun.getState().run?.id).toBe(sum.snapshot.id);
    useRenameRun.setState({ run: undefined });
    // a kept run: Rename… and Unpin in its place
    useCoverage.setState({ summaries: { "packages/shop": { ...sum, snapshot: { ...sum.snapshot, pinned: "master" } } } });
    expect(labels(coverageBarMenu())).toEqual(expect.arrayContaining(["Rename the kept run…", "Unpin"]));
    useCoverage.setState({ summaries: {} });
  });
  test("rename: a kept run's picker row has Rename…, asked in the app; the name rules match the server's", async () => {
    const info = { ...summary().snapshot, pinned: "master" };
    const row = labels(runPickerRowMenu(info, true));
    expect(row).toEqual(["Show this run", "Compare with the shown one", "|", "Rename the kept run…", "Unpin", "|", "Copy summary", "|", "Delete"]);
    select(runPickerRowMenu(info, true), "Rename the kept run…");
    await Bun.sleep(5);
    expect(useRenameRun.getState().run?.pinned).toBe("master");
    useRenameRun.setState({ run: undefined });
    expect(labels(runPickerRowMenu(summary().snapshot, false))).toContain("Keep as a baseline…");
    expect(runNameOk("  release 1.2  ")).toBe("release 1.2");
    expect(runNameOk("")).toBeUndefined();
    expect(runNameOk("x".repeat(41))).toBeUndefined();
    expect(runNameOk("a\u0007b")).toBeUndefined();
    expect(labels(renameRunMenu("master", () => {}, true))).toEqual(["Rename", "Cancel", "|", "Copy the name"]);
  });
  test("m6: Badge's uncalled .map callback reads \"the function at line 13\" (F15 AC 5)", () => {
    const items = missingItems(missingOf(data("src/Badge.tsx"), src("src/Badge.tsx")));
    const fns = items.filter((i) => i.group === "functions");
    // (Row, never entered in run A, is the file's other one; Details cuts the list to Badge's lines)
    expect(fns.map((i) => i.text)).toEqual(["Row · line 1", "the function at line 13"]);
    expect(fns[1]!.line).toBe(13);
  });
});

describe("the diagram's marks store (N2, fix round 2)", () => {
  test("a node reads its own mark; setting the same map wakes no one", async () => {
    const { createCovStore } = await import("../src/components/coverage/diagramCovContext.ts");
    const st = createCovStore();
    let woke = 0;
    st.subscribe(() => woke++);
    const c = { state: "covered" } as unknown as ReturnType<typeof elementCoverage> & object;
    const m = new Map([["a", c]]);
    st.set(m);
    st.set(m);
    expect(woke).toBe(1);
    expect(st.get("a")).toBe(c);
    expect(st.get("b")).toBeUndefined();
    st.set(undefined);
    expect(st.get("a")).toBeUndefined();
  });
});

describe("the Coverage bar's legend (T2)", () => {
  test("every line background under the code, in order, each with its word and meaning", async () => {
    const { LEGEND_KEYS, LEGEND_UNMARKED } = await import("../src/lib/coverageView.ts");
    expect(LEGEND_KEYS.map((k) => k.state)).toEqual(["covered", "partial", "missed", "stale"]);
    expect(LEGEND_KEYS.map((k) => k.word)).toEqual(["Covered", "Partly", "Not covered", "Not measured"]);
    for (const k of LEGEND_KEYS) {
      expect(k.meaning.startsWith(`${k.word === "Partly" ? "Partly covered" : k.word}:`)).toBe(true);
      expect(k.meaning).toMatch(/background|tint/);
    }
    expect(LEGEND_UNMARKED).toContain("No background");
  });
  test("a legend key's menu: Copy what it means │ Coverage lens ▸", async () => {
    const { legendKeyMenu } = await import("../src/components/coverage/coverageMenus.tsx");
    const es = legendKeyMenu("Covered: ran");
    expect(es.map((e) => (e.type === "separator" ? "|" : String((e as { label: unknown }).label)))).toEqual(["Copy what it means", "|", "Coverage lens"]);
  });
});
