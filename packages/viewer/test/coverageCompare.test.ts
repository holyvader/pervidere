import { afterAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { MenuEntry } from "@pervidere/design-system";
import type { GraphNode, Snapshot } from "@pervidere/schema";
import { addTotals, type CoverageFileData, type CoverageSnapshotInfo, type CoverageSummary, deltaOf, type FileCoverage, firstColsOf, fromIstanbul, lineMapOf, lineStates, placeCoverage, summaryOf } from "@pervidere/schema/coverage";
import type { StackNode } from "../src/graph/renderStack.ts";
import { beforeClaudeRun, callMark, type CompareData, compareBanners, compareFiles, compareRows, coverageSource, dirOf, elementMark, elementRows, fileSummary, inOrder, keptRuns, otherRuns, previousRun, renderMark, rowChanged, rowWords, totalsDelta, totalsText } from "../src/lib/coverageCompare.ts";
import { baselines } from "../src/lib/coverageCompareOpen.ts";
import { compareBannerMenu, compareElementMenu, compareFileMenu, type CompareMenuContext, compareRowMenu, compareRunMenu, compareTotalsMenu, compareWindowMenu, compareWithEntries, noChangeMenu, runWords } from "../src/components/coverage/compareMenus.tsx";
import { useCoverage } from "../src/lib/coverage.ts";
import { openRunsCompare, useCompareDialog } from "../src/lib/compareDialog.ts";
import { useExplorer } from "../src/store.ts";

/*
 * Comparing two coverage runs (F18): the run diff per line, per file, per element and per tree row,
 * the older run placed on the code now (A36 b), F18 AC 5 as a unit test (A36 a), the source (AC 8),
 * the baselines (F11) and every menu of the compare window. Runs A and B are Appendix C's: B = A plus
 * the `admin` fragment (the `[cov:admin]` test un-skipped), built here the way the fake runner does.
 */
const SHOP = join(import.meta.dir, "../../fixtures/tests-app/packages/shop");
const fake = JSON.parse(readFileSync(join(SHOP, "coverage.fake.json"), "utf8"));
const text = (f: string) => readFileSync(join(SHOP, f), "utf8");
const FILES = ["src/price.ts", "src/Badge.tsx", "src/checkout.ts", "src/fees.ts"];
function istanbul(f: string, admin: boolean) {
  const o = JSON.parse(JSON.stringify(fake.files[f]));
  const fr = admin ? fake.fragments.admin[f] : undefined;
  if (fr) {
    for (const [k, n] of Object.entries(fr.s ?? {})) o.s[k] += n as number;
    for (const [k, n] of Object.entries(fr.f ?? {})) o.f[k] += n as number;
    for (const [k, arr] of Object.entries(fr.b ?? {})) (arr as number[]).forEach((n, i) => (o.b[k][i] += n));
  }
  return { ...o, meta: {} };
}
const runA = (f: string): CoverageFileData => fromIstanbul(istanbul(f, false), f, `h:${f}`);
const runB = (f: string): CoverageFileData => fromIstanbul(istanbul(f, true), f, `h:${f}`);
const fc = (d: CoverageFileData, t?: string, snapshot = "x"): FileCoverage => ({ snapshot, data: d, stale: false, ...(t !== undefined ? { text: t } : {}) });
const info = (id: string, at: number, extra: Partial<CoverageSnapshotInfo> = {}): CoverageSnapshotInfo => ({
  id,
  run: `r-${id}`,
  root: "/p",
  package: "packages/shop",
  at,
  scope: { label: "all tests in shop", key: "all" },
  runner: "fake",
  provider: "v8",
  total: addTotals([]),
  files: 4,
  texts: true,
  git: { branch: "main", sha: "20aaed3", dirty: false },
  ...extra,
});
function summary(id: string, at: number, run: (f: string) => CoverageFileData, files = FILES, extra: Partial<CoverageSnapshotInfo> = {}): CoverageSummary {
  const rows = files.map((f) => ({ file: f, ...summaryOf(run(f)), hash: `h:${f}` }));
  return { snapshot: { ...info(id, at, extra), total: addTotals(rows) }, files: rows };
}
const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
const sub = (es: MenuEntry[], value: string) => {
  const e = es.find((x) => x.type === "submenu" && x.value === value);
  return e && e.type === "submenu" ? labels(e.entries) : [];
};

const A = summary("cov-a", 1000, runA);
const B = summary("cov-b", 2000, runB);
const badge = text("src/Badge.tsx");
const GAINED = [6, 9, 11, 12, 13, 14, 15, 16];

describe("deltaOf (F18 AC 7)", () => {
  const sA = lineStates(runA("src/Badge.tsx"), firstColsOf(badge));
  const sB = lineStates(runB("src/Badge.tsx"), firstColsOf(badge));
  const same = lineMapOf(badge, badge);
  const by = (d: Record<number, string>, k: string) => Object.entries(d).filter(([, v]) => v === k).map(([l]) => Number(l));
  test("A → B gains exactly AC 3's lines; B → A loses the same lines", () => {
    expect(by(deltaOf(sA, sB, same), "gained")).toEqual(GAINED);
    expect(by(deltaOf(sA, sB, same), "lost")).toEqual([]);
    expect(by(deltaOf(sB, sA, same), "lost")).toEqual(GAINED);
    expect(by(deltaOf(sB, sA, same), "gained")).toEqual([]);
  });
  test("a moved line is the same, not gained or lost", () => {
    const moved = `// a note\n${badge}`;
    const sMoved = lineStates(runA("src/Badge.tsx"), firstColsOf(badge));
    const shifted = Object.fromEntries(Object.entries(sMoved).map(([l, v]) => [Number(l) + 1, v]));
    const d = deltaOf(sA, shifted, lineMapOf(badge, moved));
    expect(Object.values(d).every((v) => v === "same")).toBe(true);
    expect(d[2]).toBe("same");
  });
});

describe("compareRows: the Code tab's split table (AC 3, AC 4)", () => {
  test("A → B on Badge.tsx: eight rows gained (6, 9, 11–16), none lost; line 11 missed → covered; 1–3 missed on both sides with ·", () => {
    const r = compareRows(fc(runA("src/Badge.tsx"), badge), fc(runB("src/Badge.tsx"), badge));
    expect(r.byText).toBe(true);
    expect(r.gained).toEqual(GAINED);
    expect(r.lost).toEqual([]);
    expect(r.rows.filter((x) => x.delta === "gained").length).toBe(8);
    const eleven = r.rows.find((x) => x.right?.line === 11)!;
    expect([eleven.left?.state, eleven.right?.state, eleven.left?.hits, eleven.right?.hits]).toEqual(["missed", "covered", 0, 1]);
    for (const l of [1, 2, 3]) {
      const row = r.rows.find((x) => x.right?.line === l)!;
      expect([l, row.left?.state, row.right?.state, row.delta]).toEqual([l, "missed", "missed", "same"]);
    }
    expect(rowWords("packages/shop/src/Badge.tsx", eleven)).toBe("Badge.tsx:11 gained (0× → 1×)");
    expect(r.rows.length).toBe(23);
  });
  test("B → C (the test skipped again): the same eight lines lost, with D10's words", () => {
    const r = compareRows(fc(runB("src/Badge.tsx"), badge), fc(runA("src/Badge.tsx"), badge));
    expect(r.lost).toEqual(GAINED);
    expect(r.gained).toEqual([]);
    expect(rowWords("src/Badge.tsx", r.rows.find((x) => x.right?.line === 11)!)).toBe("Badge.tsx:11 lost (1× → 0×)");
  });
  test("AC 5 (A36 a): fees.ts with a line inserted above line 4 in the newer run: + on the right with its state, the lines below keep ·", () => {
    const fees = text("src/fees.ts");
    const edited = fees.replace("export function audit", "// counts the message\nexport function audit");
    // the newer run's ranges shifted down one line from line 4, on the edited text
    const shift = (d: CoverageFileData): CoverageFileData => {
      const mv = (r: [number, number, number, number | null]) => [r[0] >= 4 ? r[0] + 1 : r[0], r[1], r[2] >= 4 ? r[2] + 1 : r[2], r[3]] as [number, number, number, number | null];
      return { ...d, s: d.s.map((x) => ({ ...x, at: mv(x.at) })), f: d.f.map((x) => ({ ...x, decl: mv(x.decl), body: mv(x.body) })), b: d.b!.map((x) => ({ ...x, at: mv(x.at), arms: x.arms.map((a) => ({ ...a, at: a.at ? mv(a.at) : null })) })) };
    };
    const r = compareRows(fc(runB("src/fees.ts"), fees), fc(shift(runB("src/fees.ts")), edited));
    const added = r.rows.find((x) => x.right?.line === 4)!;
    expect([added.delta, added.type, added.left]).toEqual(["new", "add", undefined]);
    for (const l of [5, 6, 7]) expect([l, r.rows.find((x) => x.right?.line === l)!.delta]).toEqual([l, "same"]);
    expect(r.gained).toEqual([]);
    expect(r.lost).toEqual([]);
    // the fold keeps the inserted line (a text change) and the delta rows, nothing else counts as changed
    expect(r.rows.filter(rowChanged).map((x) => x.right?.line)).toEqual([4]);
  });
  test("a run kept without its sources: lines paired by number (byText false), deltas by number", () => {
    const r = compareRows(fc(runA("src/Badge.tsx")), fc(runB("src/Badge.tsx"), badge));
    expect(r.byText).toBe(false);
    // without the text only statement starts have a state (no partly): still gains, never a loss
    expect(r.lost).toEqual([]);
    expect(r.gained.length).toBeGreaterThan(0);
  });
});

describe("compareFiles, totals (AC 1, AC 2, AC 4, AC 6)", () => {
  test("AC 1 (A28): Statements 59% → 63.6% ▲ · Branches 63.3% → 73.3% ▲ (functions 4 / 8 → 5 / 8)", () => {
    expect([A.snapshot.total.statements, B.snapshot.total.statements]).toEqual([{ total: 22, covered: 13 }, { total: 22, covered: 14 }]);
    expect([A.snapshot.total.branches, B.snapshot.total.branches]).toEqual([{ total: 30, covered: 19 }, { total: 30, covered: 22 }]);
    expect(totalsText(totalsDelta(A.snapshot.total, B.snapshot.total))).toBe("Statements 59% → 63.6% ▲ · Branches 63.3% → 73.3% ▲ · Functions 50% → 62.5% ▲");
    expect(totalsDelta(B.snapshot.total, A.snapshot.total).map((t) => t.dir)).toEqual(["lost", "lost", "lost"]);
  });
  test("AC 2: Badge.tsx the only change (Branches 63.6% → 90.9% ▲); price, checkout, fees no change; a test file never listed", () => {
    const withTest = { ...B, files: [...B.files, { ...B.files[0]!, file: "src/Badge.test.tsx" }] };
    const files = compareFiles(A, withTest);
    expect(files.map((f) => [f.file, f.flag])).toEqual([
      ["src/Badge.tsx", "gained"],
      ["src/checkout.ts", "same"],
      ["src/fees.ts", "same"],
      ["src/price.ts", "same"],
    ]);
    expect([files[0]!.metric, files[0]!.from, files[0]!.to, files[0]!.dir]).toEqual(["branches", "63.6%", "90.9%", "gained"]);
    expect(fileSummary(files[0]!)).toBe("Badge.tsx  Statements 50% → 66.6% ▲ · Branches 63.6% → 90.9% ▲ · Functions 33.3% → 66.6% ▲");
  });
  test("AC 4: B → C lists Badge.tsx as lost, losses first", () => {
    const C = summary("cov-c", 3000, runA);
    const files = compareFiles({ ...B, files: [...B.files.filter((r) => r.file !== "src/price.ts"), { ...B.files.find((r) => r.file === "src/price.ts")!, covered: 0 } as never] }, C);
    expect(files[0]!.file).toBe("src/Badge.tsx");
    expect(files[0]!.flag).toBe("lost");
  });
  test("AC 6: a price.test.ts run against all of shop: the scopes banner; Badge.tsx only in the older run", () => {
    const all = summary("cov-all", 1000, runA);
    const one = summary("cov-one", 2000, runA, ["src/price.ts"], { scope: { label: "from price.test.ts", key: "k123", files: ["src/price.test.ts"] } });
    expect(compareBanners(all.snapshot, one.snapshot).scopes).toBe("Different scopes: 'all tests in shop' and 'from price.test.ts'");
    const files = compareFiles(all, one);
    expect(files.find((f) => f.file === "src/Badge.tsx")!.flag).toBe("only-old");
    expect(files.find((f) => f.file === "src/price.ts")!.flag).toBe("same");
    expect(fileSummary(files.find((f) => f.file === "src/Badge.tsx")!)).toBe("Badge.tsx  only in the older run (Branches 63.6%)");
  });
  test("a text change with equal numbers is `text`; dirOf compares exact ratios", () => {
    const x = { ...A, files: A.files.map((r) => (r.file === "src/fees.ts" ? { ...r, hash: "other" } : r)) };
    expect(compareFiles(x, A).find((f) => f.file === "src/fees.ts")!.flag).toBe("text");
    expect(dirOf({ total: 22, covered: 13 }, { total: 23, covered: 13 })).toBe("lost");
    expect(dirOf(null, { total: 1, covered: 1 })).toBe("same");
  });
});

describe("coverageSource (AC 8)", () => {
  const fetched: [string, string[], boolean][] = [];
  const fetchFiles = async (snap: string, files: string[], raw: boolean) => {
    fetched.push([snap, files, raw]);
    return files.map((f) => fc(snap === "cov-a" ? runA(f) : runB(f), `${snap} text of ${f}`, snap));
  };
  test("files, key, and read: each run's own stored text, asked raw, once per file and side", async () => {
    const src = coverageSource(A, B, fetchFiles);
    expect(src.key).toBe("cov-a|cov-b");
    expect([src.base, src.head]).toEqual(["cov-a", "cov-b"]);
    expect(src.files.map((f) => f.file)).toEqual(["src/Badge.tsx", "src/checkout.ts", "src/fees.ts", "src/price.ts"]);
    expect(await src.read("src/Badge.tsx", "base")).toBe("cov-a text of src/Badge.tsx");
    expect(await src.read("src/Badge.tsx", "head")).toBe("cov-b text of src/Badge.tsx");
    await src.read("src/Badge.tsx", "head");
    expect(fetched).toEqual([
      ["cov-a", ["src/Badge.tsx"], true],
      ["cov-b", ["src/Badge.tsx"], true],
    ]);
    // a file a run doesn't hold is never asked for
    expect(await coverageSource(A, summary("cov-b", 2000, runB, ["src/price.ts"]), fetchFiles).raw("src/Badge.tsx", "head")).toBeNull();
    expect(src.banners).toEqual({});
  });
  test("a run kept without texts: the banner, and the split pairs lines by number", () => {
    const bare = { ...B, snapshot: { ...B.snapshot, texts: false } };
    expect(coverageSource(A, bare, fetchFiles).banners.texts).toBe("The sources of the newer run were not kept: its lines are compared by number");
    expect(compareRows(fc(runA("src/Badge.tsx"), badge), fc(runB("src/Badge.tsx"))).byText).toBe(false);
  });
});

// a snapshot of Badge.tsx as the scanner reads it: Row (1–3) rendered by Badge (4–23) at line 13
const rowCol = badge.split("\n")[12]!.indexOf("<Row") + 1;
const node = (id: string, kind: string, line: number, col: number, endLine: number): GraphNode => ({ id, name: id, kind, filePath: "src/Badge.tsx", loc: { line, col }, endLine }) as unknown as GraphNode;
const snap = { rootDir: "/p", nodes: { Row: node("Row", "component", 1, 17, 3), Badge: node("Badge", "component", 4, 17, 23) } } as unknown as Snapshot;
const rowNode = (line = 13): StackNode => ({ id: "Row", via: "renders", kids: [], leaves: 1, sites: [{ file: "src/Badge.tsx", line, col: rowCol, conds: [] }] }) as unknown as StackNode;
const dataOf = (base: FileCoverage, head: FileCoverage): CompareData => ({ snapshot: snap, base: A, head: B, baseFiles: new Map([["src/Badge.tsx", base]]), headFiles: new Map([["src/Badge.tsx", head]]) });

describe("tree rows and elements (AC 10, A36 b)", () => {
  test("AC 10: the Render tree's Row row is ▲ (missed → partial: rendered there, never entered)", () => {
    const m = renderMark(dataOf(fc(runA("src/Badge.tsx"), badge), fc(runB("src/Badge.tsx"), badge)), rowNode())!;
    expect([m.was, m.state, m.delta, m.chip]).toEqual(["missed", "partial", "gained", "0× → 1×"]);
  });
  test("Row's own element: never entered in either run (no arrow); Badge's numbers rise", () => {
    const d = dataOf(fc(runA("src/Badge.tsx"), badge), fc(runB("src/Badge.tsx"), badge));
    const row = elementMark(d, "Row")!;
    expect([row.was, row.state, row.delta]).toEqual(["missed", "missed", undefined]);
    const b = elementMark(d, "Badge")!;
    expect([b.was, b.state, b.delta]).toEqual(["partial", "partial", "gained"]);
    expect(elementRows(d, ["src/Badge.tsx"]).map((r) => [r.name, r.delta, r.text])).toEqual([["Badge", "gained", "3 / 5 → 4 / 5 statements · 7 / 11 → 10 / 11 branches"]]);
  });
  test("A36 b: the older run placed on the code now (a line inserted above): marks move with it, the delta stays", () => {
    const now = `// a note\n${badge}`;
    const placedA = placeCoverage(runA("src/Badge.tsx"), badge, now);
    const placedB = placeCoverage(runB("src/Badge.tsx"), badge, now);
    const d = dataOf({ ...fc(placedA.data, now), staleLines: placedA.stale }, { ...fc(placedB.data, now), staleLines: placedB.stale });
    const shifted = { ...snap, nodes: { Row: node("Row", "component", 2, 17, 4), Badge: node("Badge", "component", 5, 17, 24) } } as unknown as Snapshot;
    const m = renderMark({ ...d, snapshot: shifted }, rowNode(14))!;
    expect([m.was, m.state, m.delta]).toEqual(["missed", "partial", "gained"]);
  });
  test("A36 b: a site on a line changed since the run is not measured (·), never another line's count", () => {
    const now = badge.replace("<Row label={i} />", "<Row label={i} key={i} />");
    const placedA = placeCoverage(runA("src/Badge.tsx"), badge, now);
    const placedB = placeCoverage(runB("src/Badge.tsx"), badge, now);
    const d = dataOf({ ...fc(placedA.data, now), staleLines: placedA.stale }, { ...fc(placedB.data, now), staleLines: placedB.stale });
    expect(renderMark(d, rowNode())).toBeUndefined();
  });
  test("a call row: the call ran in each run (checkout → audit never ran in A or B: no arrow)", () => {
    const checkout = text("src/checkout.ts");
    const line = checkout.split("\n")[2]!;
    const s = { rootDir: "/p", nodes: { checkout: { id: "checkout", name: "checkout", kind: "function", filePath: "src/checkout.ts", loc: { line: 2, col: 17 }, endLine: 6 }, audit: { id: "audit", name: "audit", kind: "function", filePath: "src/fees.ts", loc: { line: 4, col: 17 }, endLine: 6 } } } as unknown as Snapshot;
    const files = (run: typeof runA) => new Map([["src/checkout.ts", fc(run("src/checkout.ts"), checkout)], ["src/fees.ts", fc(run("src/fees.ts"), text("src/fees.ts"))]]);
    const d: CompareData = { snapshot: s, base: A, head: B, baseFiles: files(runA), headFiles: files(runB) };
    const m = callMark(d, { id: "audit", site: { from: "checkout", line: 3, col: line.indexOf("audit(") + 1 } })!;
    expect([m.was, m.state, m.delta, m.chip]).toEqual(["missed", "missed", undefined, "0× → 0×"]);
  });
});

describe("baselines (F11 (a)–(c))", () => {
  const a = info("a", 1000);
  const b = info("b", 2000);
  const one = info("one", 2500, { scope: { label: "from price.test.ts", key: "k1" } });
  const kept = info("k", 500, { pinned: "main" });
  const c = info("c", 3000);
  const other = info("o", 2600, { package: "packages/lcov" });
  const all = [c, other, one, b, a, kept];
  test("previous run: the newest older one of the same package and scope; none for a one-file run", () => {
    expect(previousRun(all, c)?.id).toBe("b");
    expect(previousRun(all, b)?.id).toBe("a");
    expect(previousRun(all, one)).toBeUndefined();
  });
  test("kept runs, before Claude, the others, the order", () => {
    expect(keptRuns(all, c).map((x) => x.id)).toEqual(["k"]);
    expect(beforeClaudeRun(all, c, 2200)?.id).toBe("b");
    expect(beforeClaudeRun(all, c, undefined)).toBeUndefined();
    expect(otherRuns(all, b, c).map((x) => x.id)).toEqual(["one", "a", "k"]);
    expect(inOrder(c, a)).toEqual({ base: a, head: c });
  });
  test("baselines(): from the shown run; Before Claude only while a session diff is shown", () => {
    const x = baselines(all, c, undefined);
    expect([x.previous?.id, x.beforeClaude, x.claudeShown, x.kept.map((k) => k.id)]).toEqual(["b", undefined, false, ["k"]]);
    expect(baselines(all, c, 1500).beforeClaude?.id).toBe("a");
    expect(baselines(all, undefined, undefined).head).toBeUndefined();
  });
  test("a run's words", () => {
    expect(runWords(kept, 500 + 12 * 60_000)).toBe("★ main · 12 min ago · main @ 20aaed3");
    expect(runWords(c, 3000)).toBe("all tests in shop · just now · main @ 20aaed3");
  });
});

describe("menus (CLAUDE.md: a unit test for each new menu's entries)", () => {
  const go: { scope?: unknown; view?: unknown }[] = [];
  const ctx: CompareMenuContext = {
    base: A.snapshot,
    head: B.snapshot,
    scope: { kind: "all" },
    view: "code",
    views: [
      { value: "diagram", label: "Diagram" },
      { value: "render", label: "Render tree" },
      { value: "calls", label: "Call tree" },
      { value: "code", label: "Code" },
    ],
    go: (p) => go.push(p),
    filter: "all",
    setFilter: () => undefined,
    swap: () => undefined,
    choose: () => undefined,
    summary: "Statements 59% → 63.6% ▲",
  };
  const r = compareRows(fc(runA("src/Badge.tsx"), badge), fc(runB("src/Badge.tsx"), badge));
  const gained = r.rows.find((x) => x.right?.line === 11)!;
  const lost = compareRows(fc(runB("src/Badge.tsx"), badge), fc(runA("src/Badge.tsx"), badge)).rows.find((x) => x.right?.line === 11)!;
  afterAll(() => {
    useCoverage.setState({ summaries: {}, snapshots: [] });
    useExplorer.setState({ snapshot: undefined });
  });
  test("a gained code row (D10): Copy line · Copy \"Badge.tsx:11 gained (0× → 1×)\" · Show in the Render tree tab │ Open in Code with the lens (closes this window); no Ask Claude", () => {
    expect(labels(compareRowMenu("src/Badge.tsx", gained, { showInTree: () => undefined }))).toEqual(["Copy line", 'Copy "Badge.tsx:11 gained (0× → 1×)"', "Show in the Render tree tab", "|", "Open in Code with the lens (closes this window)"]);
  });
  test("a lost code row: … │ Ask Claude why this lost coverage (last)", () => {
    expect(labels(compareRowMenu("src/Badge.tsx", lost, {}))).toEqual(["Copy line", 'Copy "Badge.tsx:11 lost (1× → 0×)"', "Show in the Render tree tab", "|", "Open in Code with the lens (closes this window)", "|", "Ask Claude why this lost coverage"]);
    const off = compareRowMenu("src/Badge.tsx", lost, {}).find((e) => e.type === "item" && e.value === "show-tree");
    expect(off && off.type === "item" && off.disabled).toBe(true);
  });
  test("a file row: Pick · Show the lines │ Show in ▸ · Open in Code with the lens │ Run its tests with coverage │ Copy ▸ · Copy summary", () => {
    const f = compareFiles(A, B)[0]!;
    const m = compareFileMenu(ctx, f);
    expect(labels(m)).toEqual(["Pick", "Show the lines", "|", "Show in", "Open in Code with the lens (closes this window)", "|", "Run its tests with coverage", "|", "Copy", "Copy summary"]);
    expect(sub(m, "show-in")).toEqual(["Diagram", "Render tree", "Call tree"]);
    expect(sub(m, "copy")).toEqual(["Name", "Relative path"]);
    const pick = m[0]!;
    if (pick.type === "item") pick.onSelect?.();
    expect(go.at(-1)).toEqual({ scope: { kind: "file", path: "src/Badge.tsx" } });
  });
  test("an element (By element, tree rows, cards): Pick · Show the lines │ Show in ▸ · Open in Code with the lens │ Copy name · Copy the change", () => {
    useExplorer.setState({ snapshot: snap });
    expect(labels(compareElementMenu(ctx, "Badge", "Badge: 60% → 80%"))).toEqual(["Pick", "Show the lines", "|", "Show in", "Open in Code with the lens (closes this window)", "|", "Copy name", 'Copy "Badge: 60% → 80%"']);
    expect(compareElementMenu(ctx, "nope")).toEqual([]);
  });
  test("a header run: Swap sides · Choose another run… │ Keep as a baseline… (kept: Rename… · Unpin) │ Copy run name", () => {
    expect(labels(compareRunMenu(ctx, "base"))).toEqual(["Swap sides", "Choose another run…", "|", "Keep as a baseline…", "|", "Copy run name"]);
    expect(labels(compareRunMenu({ ...ctx, head: { ...B.snapshot, pinned: "main" } }, "head"))).toEqual(["Swap sides", "Choose another run…", "|", "Rename the kept run…", "Unpin", "|", "Copy run name"]);
  });
  test("totals, banners, the No change group, the window, a fold", () => {
    expect(labels(compareTotalsMenu(ctx))).toEqual(["Copy summary"]);
    expect(labels(compareBannerMenu(ctx, "Different scopes"))).toEqual(["Copy", "|", "Choose another run…"]);
    expect(labels(noChangeMenu(false, () => undefined, []))).toEqual(["Unfold", "|", "Copy file list"]);
    const w = compareWindowMenu(ctx);
    expect(labels(w)).toEqual(["Show every file", "Back", "Forward", "|", "View", "Files listed", "Swap sides", "Choose another run…", "|", "Copy summary"]);
    expect(sub(w, "filter")).toEqual(["All", "Gained", "Lost", "By element"]);
    expect(sub(w, "view")).toEqual(["Diagram", "Render tree", "Call tree", "Code"]);
  });
  test("Compare with ▸: Previous run · (Before Claude's changes, only with a session diff) · kept runs · Choose a run…", () => {
    const prev = info("cov-a", 1000);
    const head = info("cov-b", 2000);
    const keptRun = info("cov-k", 500, { pinned: "main" });
    useCoverage.setState({ summaries: { "packages/shop": { ...B, snapshot: head } }, snapshots: [head, prev, keptRun] });
    useExplorer.setState({ snapshot: { ...snap, diff: undefined } as unknown as Snapshot });
    expect(labels(compareWithEntries())).toEqual(["Previous run", "★ main", "|", "Choose a run…"]);
    useExplorer.setState({ snapshot: { ...snap, diff: { session: { at: new Date(1500).toISOString() } } } as unknown as Snapshot });
    expect(labels(compareWithEntries())).toEqual(["Previous run", "Before the assistant's changes", "★ main", "|", "Choose a run…"]);
    // Previous run opens the window on the two runs, the older left; the app's lens is untouched
    const mode = useCoverage.getState().mode;
    const p = compareWithEntries()[0]!;
    if (p.type === "item") p.onSelect?.();
    expect(useCompareDialog.getState()).toMatchObject({ open: true, source: "coverage", coverage: { base: "cov-a", head: "cov-b" } });
    expect(useCoverage.getState().mode).toBe(mode);
    openRunsCompare("cov-b", "cov-a");
    expect(useCompareDialog.getState().coverage).toEqual({ base: "cov-b", head: "cov-a" });
    useCompareDialog.setState({ open: false, source: "worktree", coverage: undefined });
    // nothing shown: every way in is off
    useCoverage.setState({ summaries: {}, snapshots: [] });
    const none = compareWithEntries();
    expect(none.every((e) => e.type !== "item" || e.disabled)).toBe(true);
  });
  test("the palette: Compare with the previous run · Compare runs… · Keep this run as a baseline… (not for a kept run)", async () => {
    const { coverageCommands } = await import("../src/lib/commands.ts");
    const ids = () => coverageCommands().map((c) => c.label).filter((l) => /Compare|Keep/.test(l));
    const head = info("cov-b", 2000);
    useExplorer.setState({ snapshot: snap });
    useCoverage.setState({ summaries: { "packages/shop": { ...B, snapshot: head } }, snapshots: [head, info("cov-a", 1000)] });
    expect(ids()).toEqual(["Coverage: Compare with the previous run", "Coverage: Compare runs…", "Coverage: Keep this run as a baseline…"]);
    useCoverage.setState({ summaries: { "packages/shop": { ...B, snapshot: { ...head, pinned: "main" } } } });
    expect(ids()).toEqual(["Coverage: Compare with the previous run", "Coverage: Compare runs…"]);
    useCoverage.setState({ summaries: {}, snapshots: [] });
    expect(ids()).toEqual([]);
    useExplorer.setState({ snapshot: undefined });
  });
});
