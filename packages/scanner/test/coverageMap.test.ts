import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type CoverageFileData,
  conditionCoverage,
  deltaOf,
  firstColsOf,
  fromIstanbul,
  functionOf,
  hitsAt,
  lineMapOf,
  lineRanges,
  lineStates,
  missingIn,
  missingOf,
  missingWords,
  pct,
  pctText,
  placeCoverage,
  remapCoverage,
  branchAt,
  rollup,
  summaryOf,
  worstState,
  addPatches,
  patchLine,
  patchOf,
  patchRuleLine,
} from "@pervidere/schema/coverage";

/*
 * The mapping library (spec F12, F8, F9 AC 1, F13's table) over the real vitest + v8 data of
 * Appendix B and C (the fixture's coverage.fake.json; run B = run A + the "admin" fragment).
 */
const SHOP = join(import.meta.dir, "../../fixtures/tests-app/packages/shop");
const fake = JSON.parse(readFileSync(join(SHOP, "coverage.fake.json"), "utf8"));
const text = (f: string) => readFileSync(join(SHOP, f), "utf8");
/** Run A (as the fake writes it: with v8's `meta`). */
const runA = (f: string): CoverageFileData => fromIstanbul({ ...fake.files[f], meta: {} }, f);
function runB(f: string): CoverageFileData {
  const o = JSON.parse(JSON.stringify(fake.files[f]));
  const fr = fake.fragments.admin[f];
  if (fr) {
    for (const [k, n] of Object.entries<number>(fr.s ?? {})) o.s[k] += n;
    for (const [k, n] of Object.entries<number>(fr.f ?? {})) o.f[k] += n;
    for (const [k, arr] of Object.entries<number[]>(fr.b ?? {})) arr.forEach((n, i) => (o.b[k][i] += n));
  }
  return fromIstanbul({ ...o, meta: {} }, f);
}
const price = runA("src/price.ts");
const badge = runA("src/Badge.tsx");
const checkout = runA("src/checkout.ts");
const fees = runA("src/fees.ts");

function byState(d: CoverageFileData, file: string) {
  const st = lineStates(d, firstColsOf(text(file)));
  const out: Record<string, number[]> = { covered: [], partial: [], missed: [] };
  for (const [l, s] of Object.entries(st)) out[s]!.push(Number(l));
  return out;
}
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

describe("parsing", () => {
  test("null end columns and the empty location of an if parse; provider by meta (F8 AC 2)", () => {
    expect(price.provider).toBe("v8");
    expect(fromIstanbul(fake.files["src/price.ts"], "src/price.ts").provider).toBe("istanbul");
    const ifb = price.b!.find((b) => b.type === "if")!;
    expect(ifb.arms[1]!.at).toBeNull();
    expect(price.s[0]!.at).toEqual([2, 2, 4, null]);
    expect(fromIstanbul({ branchMap: { 0: { type: "weird", loc: { start: { line: 1, column: 0 }, end: { line: 1, column: 3 } }, locations: [{}] } }, b: { 0: [2] } }, "x").b![0]!.type).toBe("other");
  });
});

describe("numbers (F8 AC 1, AC 5)", () => {
  test("price.ts: 6 / 10, 6 / 10, 1 / 2, 9 / 13 → 60, 60, 50, 69.2", () => {
    const s = summaryOf(price);
    expect([s.statements, s.lines, s.functions, s.branches]).toEqual([
      { total: 10, covered: 6 },
      { total: 10, covered: 6 },
      { total: 2, covered: 1 },
      { total: 13, covered: 9 },
    ]);
    expect([pct(s.statements), pct(s.lines), pct(s.functions), pct(s.branches)]).toEqual([60, 60, 50, 69.2]);
  });
  test("Appendix C run A", () => {
    const n = (d: CoverageFileData) => {
      const s = summaryOf(d);
      return [s.statements, s.lines, s.functions, s.branches].map((c) => `${c!.covered}/${c!.total}`);
    };
    expect(n(badge)).toEqual(["3/6", "3/5", "1/3", "7/11"]);
    expect(n(checkout)).toEqual(["3/4", "3/3", "1/1", "2/4"]);
    expect(n(fees)).toEqual(["1/2", "1/2", "1/2", "1/2"]);
    expect(n(runB("src/Badge.tsx"))).toEqual(["4/6", "4/5", "2/3", "10/11"]);
  });
  test("the percentage rule: floor to one decimal, no trailing .0, never 100 by rounding (A28)", () => {
    expect(pct({ covered: 13, total: 22 })).toBe(59);
    expect(pct({ covered: 7, total: 11 })).toBe(63.6);
    expect(pct({ covered: 9996, total: 10000 })).toBe(99.9);
    expect(pctText({ covered: 0, total: 0 })).toBe("–");
    expect(pctText({ covered: 2, total: 3 })).toBe("66.6");
  });
});

describe("hitsAt (F12 AC 4)", () => {
  test("each JSX of Badge.tsx (scanner loc, col − 1), run A and B", () => {
    const at = [
      [5, 20],
      [8, 4],
      [9, 21],
      [11, 8],
      [13, 12],
      [17, 8],
      [19, 23],
      [20, 6],
    ] as const;
    expect(at.map(([l, c]) => hitsAt(badge, l, c))).toEqual([0, 1, 0, 0, 0, 1, 1, 1]);
    const b = runB("src/Badge.tsx");
    expect(at.map(([l, c]) => hitsAt(b, l, c))).toEqual([0, 2, 1, 1, 1, 1, 2, 2]);
  });
  test("two calls on one line of checkout.ts; line 1 is not measured", () => {
    expect(hitsAt(checkout, 3, 28)).toBe(0);
    expect(hitsAt(checkout, 3, 56)).toBe(1);
    expect(hitsAt(checkout, 1, 0)).toBeUndefined();
  });
});

describe("lineStates (F9 AC 2, AC 5, F12 AC 5)", () => {
  test("price.ts", () => {
    expect(byState(price, "src/price.ts")).toEqual({ missed: [3, 9, 10, 13, 14, 17, 18, 19], partial: [2, 5], covered: [1, 4, 6, 7, 8, 11, 12, 15, 16] });
  });
  test("Badge.tsx run A and B", () => {
    expect(byState(badge, "src/Badge.tsx")).toEqual({ missed: [1, 2, 3, ...range(11, 16)], partial: [5, 6, 9], covered: [4, 7, 8, 10, ...range(17, 23)] });
    expect(byState(runB("src/Badge.tsx"), "src/Badge.tsx")).toEqual({ missed: [1, 2, 3], partial: [5], covered: [4, ...range(6, 23)] });
  });
  test("checkout.ts and fees.ts", () => {
    expect(byState(checkout, "src/checkout.ts")).toEqual({ missed: [], partial: [3, 4], covered: [2, 5, 6] });
    expect(byState(fees, "src/fees.ts")).toEqual({ missed: [4, 5, 6], partial: [2], covered: [1, 3] });
  });
  test("lcov: lines only", () => {
    const d: CoverageFileData = { file: "b.ts", hash: "", provider: "lcov", s: [], f: [], b: null, lines: { 1: 2, 3: 0 }, fnTotals: { total: 2, covered: 1 } };
    expect(lineStates(d, { 1: 0, 2: 0, 3: 0 })).toEqual({ 1: "covered", 3: "missed" });
    expect(summaryOf(d).functions).toEqual({ total: 2, covered: 1 });
    expect(summaryOf(d).branches).toBeNull();
  });
});

describe("functionOf and rollup (F12 AC 6, AC 7)", () => {
  test("Row → f[0], Badge → f[1] (not the .map callback inside it)", () => {
    expect(functionOf(badge, 1, 16, 3)!.name).toBe("Row");
    expect(functionOf(badge, 4, 16, 23)!.name).toBe("Badge");
  });
  test("an arrow component: by range, whatever the provider's decl column", () => {
    const jestArrow = fromIstanbul({ fnMap: { 0: { name: "(anonymous_0)", decl: { start: { line: 1, column: 14 }, end: { line: 1, column: 15 } }, loc: { start: { line: 1, column: 20 }, end: { line: 3, column: 1 } } } }, f: { 0: 2 } }, "a.tsx");
    const v8Arrow = fromIstanbul({ meta: {}, fnMap: { 0: { name: "Row", decl: { start: { line: 1, column: 13 }, end: { line: 1, column: 16 } }, loc: { start: { line: 1, column: 20 }, end: { line: 3, column: null } } } }, f: { 0: 2 } }, "a.tsx");
    // the scanner's loc of `export const Row = () =>` is the name at 1:14 (col 13 0-based)
    expect(functionOf(jestArrow, 1, 13, 3)!.n).toBe(2);
    expect(functionOf(v8Arrow, 1, 13, 3)!.n).toBe(2);
  });
  test("element numbers", () => {
    const b = rollup(badge, 4, 23);
    expect([b.statements, b.branches]).toEqual([{ total: 5, covered: 3 }, { total: 11, covered: 7 }]);
    expect(rollup(badge, 1, 3).statements).toEqual({ total: 1, covered: 0 });
    const p = rollup(price, 1, 16);
    expect([p.statements, p.branches]).toEqual([{ total: 9, covered: 6 }, { total: 13, covered: 9 }]);
    expect(rollup(price, 17, 19).statements).toEqual({ total: 1, covered: 0 });
  });
});

describe("what's missing (F9 AC 1, AC 4; F15 AC 5)", () => {
  test("price.ts: lines, the four arms with their sentences, unused()", () => {
    const m = missingOf(price, text("src/price.ts"));
    expect(m.lines).toEqual([3, 10, 14, 18]);
    expect(lineRanges(m.lines)).toBe("3, 10, 14, 18");
    expect(m.branches!.map((b) => [b.line, b.type, b.arm, b.label])).toEqual([
      [2, "if", 0, "if · never true"],
      [5, "cond-expr", 0, "?: · never the value when true"],
      [8, "switch", 0, 'switch · case "half":'],
      [8, "switch", 2, "switch · default:"],
    ]);
    expect(m.branches![1]!.range).toEqual([5, 26, 5, 33]);
    expect(m.branches![1]!.sentence).toBe("Never the value when true (`qty * 9`) (1 of 2 branches taken)");
    expect(m.branches![0]!.sentence).toBe("The `if` was never true here: its body never ran (1 of 2 branches taken)");
    expect(m.branches![2]!.sentence).toBe('`case "half":` never matched (1 of 3 branches taken)');
    expect(m.branches![3]!.sentence).toBe("`default:` never ran (1 of 3 branches taken)");
    expect(m.branches![3]!.go.line).toBe(13);
    expect(m.functions).toEqual([{ name: "unused", line: 17, go: { line: 17, col: 16 }, range: [17, 16, 17, 22] }]);
    expect(missingWords({ lines: 4, branches: 4, functions: 1 })).toBe("4 lines · 4 branches · 1 function");
  });
  test("Badge: no item for v8's default parameter; ?? and && name their operator", () => {
    const m = missingIn(missingOf(badge, text("src/Badge.tsx")), 4, 23);
    expect(m.branches!.map((b) => [b.line, b.label])).toEqual([
      [5, "if · never true"],
      [6, "?? · right side never evaluated"],
      [9, "&& · right side never evaluated"],
      [10, "?: · never the value when true"],
    ]);
    // the .map callback is where its body is (line 13, F15 AC 5), not where `.map(` is written (its decl, line 12)
    expect(m.functions.map((f) => [f.name, f.line])).toEqual([["(anonymous_2)", 13]]);
  });
  test("lineRanges joins consecutive lines", () => {
    expect(lineRanges([20, 21, 22, 24, 3])).toBe("3, 20–22, 24");
  });
});

describe("conditionCoverage (F13's table, A30)", () => {
  const site = (line: number, col: number) => ({ line, col });
  test("run A: early return, &&, ?:, ||, .map", () => {
    const early = conditionCoverage(badge, { kind: "early-return", expr: "!user", at: { line: 5, col: 3 }, side: 1 }, site(8, 5))!;
    expect([early.chip, early.state, early.hint]).toEqual(["1 of 1", "partial", "never returned early"]);
    const ifSpan = conditionCoverage(badge, { kind: "if", expr: "!user", at: { line: 5, col: 3 }, side: 0 }, site(5, 21))!;
    expect([ifSpan.chip, ifSpan.state]).toEqual(["0 of 1", "missed"]);
    const and = conditionCoverage(badge, { kind: "and", expr: "user.admin", at: { line: 9, col: 8 } }, site(9, 22))!;
    expect([and.chip, and.state]).toEqual(["0 of 1", "missed"]);
    const ul = conditionCoverage(badge, { kind: "ternary-true", expr: "items.length > 0", at: { line: 10, col: 8 } }, site(11, 9))!;
    expect([ul.chip, ul.state, ul.hint]).toEqual(["0 of 1", "missed", "never true in the tests"]);
    const i = conditionCoverage(badge, { kind: "ternary-false", expr: "items.length > 0", at: { line: 10, col: 8 } }, site(17, 9))!;
    expect([i.chip, i.state, i.hint]).toEqual(["1 of 1", "partial", "the other side never ran"]);
    const em = conditionCoverage(badge, { kind: "or", expr: '!(mode === "a")', at: { line: 19, col: 8 } }, site(19, 24))!;
    expect([em.chip, em.state, em.hint, em.derived]).toEqual(["1 of 1", "covered", "never hidden in the tests", true]);
    const map = conditionCoverage(badge, { kind: "map", expr: "items.map((i) => …)", at: { line: 12, col: 22 } }, site(13, 13))!;
    expect([map.chip, map.state]).toEqual(["never reached", "missed"]);
  });
  test("run B", () => {
    const b = runB("src/Badge.tsx");
    expect(conditionCoverage(b, { kind: "ternary-true", expr: "x", at: { line: 10, col: 8 } }, site(11, 9))!.chip).toBe("1 of 2");
    expect(conditionCoverage(b, { kind: "ternary-true", expr: "x", at: { line: 10, col: 8 } }, site(11, 9))!.state).toBe("covered");
    expect(conditionCoverage(b, { kind: "map", expr: "x", at: { line: 12, col: 22 } }, site(13, 13))!.chip).toBe("ran 1×");
    expect(conditionCoverage(b, { kind: "and", expr: "x", at: { line: 9, col: 8 } }, site(9, 22))!.chip).toBe("1 of 2");
  });
  test("no at, or a prop condition: nothing to say", () => {
    expect(conditionCoverage(badge, { kind: "and", expr: "x" }, site(9, 22))).toBeUndefined();
    expect(conditionCoverage(badge, { kind: "prop", expr: "x", at: { line: 9, col: 8 } }, site(9, 22))).toBeUndefined();
  });
  test("a pill of several shows its worst", () => {
    expect(worstState([{ state: "covered" }, { state: "missed" }, { state: "partial" }])!.state).toBe("missed");
  });
  test("if / switch / ?: match their `at` exactly: no enclosing branch of the same type stands in (code review N7)", () => {
    // price.ts line 2 holds an `if`; a position inside its body is not an `if` of its own
    const outer = price.b!.find((b) => b.type === "if")!;
    expect(branchAt(price, outer.at[0], outer.at[1], ["if"])).toBe(outer);
    expect(branchAt(price, outer.at[0], outer.at[1] + 4, ["if"])).toBeUndefined();
    // && keeps the holding fallback (v8 starts a chain's branch at its first operand)
    const and = badge.b!.find((b) => b.type === "binary-expr")!;
    expect(branchAt(badge, and.at[0], and.at[1] + 1, ["binary-expr"])).toBe(and);
  });
  test("switch-case: the arm that holds the site", () => {
    const sw = conditionCoverage(price, { kind: "switch-case", expr: 'label === "half"', at: { line: 8, col: 3 } }, site(10, 7))!;
    expect([sw.chip, sw.state, sw.hint]).toEqual(["0 of 5", "missed", "this case never matched"]);
  });
});

describe("edits since the run (F11 AC 3)", () => {
  const src = text("src/price.ts");
  const lines = src.split("\n");
  test("a line inserted above line 5: every mark moves down one, the new line is stale, the if keeps its arms", () => {
    const now = [...lines.slice(0, 4), "  // a note", ...lines.slice(4)].join("\n");
    const map = lineMapOf(src, now);
    const { data, stale } = remapCoverage(price, map, now.split("\n").length);
    expect(stale).toEqual([5]);
    const before = lineStates(price, firstColsOf(src));
    const after = lineStates(data, firstColsOf(now));
    for (const [l, s] of Object.entries(before)) expect(after[Number(l) >= 5 ? Number(l) + 1 : Number(l)]).toBe(s);
    expect(data.b!.find((b) => b.type === "if")!.arms.map((a) => a.n)).toEqual([0, 5]);
  });
  test("line 5 edited: it is stale and its branch is dropped", () => {
    const now = [...lines.slice(0, 4), "  const base = qty > 11 ? qty * 9 : qty * 10;", ...lines.slice(5)].join("\n");
    const { data, stale } = remapCoverage(price, lineMapOf(src, now), now.split("\n").length);
    expect(stale).toEqual([5]);
    expect(data.b!.some((b) => b.at[0] === 5)).toBe(false);
    expect(data.b!.length).toBe(price.b!.length - 1);
  });
  test("CRLF: a run text with \\r\\n maps line for line onto the same text with \\n (code review S2)", () => {
    const lf = Array.from({ length: 10 }, (_, i) => `line${i}`).join("\n");
    const crlf = lf.split("\n").join("\r\n");
    expect(lineMapOf(crlf, lf).size).toBe(10);
    expect(lineMapOf(lf, crlf).size).toBe(10);
  });
  test("big files: two far-apart edits in 2100 lines keep every other line mapped (code review S3: no cap)", () => {
    const big = Array.from({ length: 2100 }, (_, i) => `const x${i} = ${i};`);
    const ed = [...big];
    ed[0] = "// edited";
    ed[2099] = "// edited too";
    ed.splice(1000, 0, "// inserted");
    const t = performance.now();
    const m = lineMapOf(big.join("\n"), ed.join("\n"));
    expect(performance.now() - t).toBeLessThan(500);
    expect(m.size).toBe(2098);
    expect(m.get(2)).toBe(2);
    expect(m.get(1000)).toBe(1000);
    expect(m.get(1001)).toBe(1002);
    expect(m.get(2099)).toBe(2100);
    // repeated lines in a big middle still map (anchored on the unique ones around them)
    const rep = Array.from({ length: 3000 }, (_, i) => (i % 3 === 0 ? `u${i}` : "}"));
    const rep2 = [...rep];
    rep2[0] = "x";
    rep2[2999] = "y";
    expect(lineMapOf(rep.join("\n"), rep2.join("\n")).size).toBe(2998);
  });
  test("placeCoverage (code review B1): the run's data on today's text; without the run's text every line with text is stale", () => {
    const now = ["// new", ...lines].join("\n");
    const p = placeCoverage(price, src, now);
    expect(p.stale).toEqual([1]);
    expect(rollup(p.data, 2, 17).statements).toEqual(rollup(price, 1, 16).statements);
    expect(placeCoverage(price, src, src)).toEqual({ data: price, stale: [] });
    expect(placeCoverage(price, src.split("\n").join("\r\n"), src).stale).toEqual([]);
    const none = placeCoverage(price, undefined, now);
    expect([none.data.s.length, none.data.f.length, none.data.b?.length]).toEqual([0, 0, 0]);
    expect(none.stale).toEqual(Object.keys(firstColsOf(now)).map(Number));
  });
  test("deltaOf (F18's input): run A → B gains the admin lines", () => {
    const t = text("src/Badge.tsx");
    const a = lineStates(badge, firstColsOf(t));
    const b = lineStates(runB("src/Badge.tsx"), firstColsOf(t));
    const d = deltaOf(a, b, lineMapOf(t, t));
    expect(Object.entries(d).filter(([, v]) => v === "gained").map(([l]) => Number(l))).toEqual([6, 9, 11, 12, 13, 14, 15, 16]);
  });
});

describe("patchOf (F17 AC 1): the e2e's 8 changed lines against run A", () => {
  const CHANGED: Record<string, number[]> = { "src/checkout.ts": [1, 3, 4], "src/fees.ts": [2, 4, 5, 6], "src/Badge.tsx": [20] };
  const patch = (f: string) => {
    const d = runA(f);
    const firstCols = firstColsOf(text(f));
    return patchOf(lineStates(d, firstCols), CHANGED[f]!, d, { firstCols });
  };
  test("per file: checkout 3, 4 partly and 1 not measured; fees 2 partly, 4–6 never; Badge 20 ran", () => {
    const c = patch("src/checkout.ts");
    expect([c.ran, c.partly, c.never, c.none, c.risk]).toEqual([0, 2, 0, 1, [3, 4]]);
    const f = patch("src/fees.ts");
    expect([f.ran, f.partly, f.never, f.none, f.risk]).toEqual([0, 1, 3, 0, [2, 4, 5, 6]]);
    const b = patch("src/Badge.tsx");
    expect([b.ran, b.partly, b.never, b.none, b.risk]).toEqual([1, 0, 0, 0, []]);
  });
  test("all of it: 8 changed lines · 3 never ran · 3 partly · 1 ran; runner rule 3 of 4 (75%)", () => {
    const all = addPatches(Object.keys(CHANGED).map(patch));
    expect(all.changed).toBe(8);
    expect(patchLine(all)).toBe("8 changed lines · 3 never ran · 3 partly · 1 ran");
    expect(all.rule).toEqual({ total: 4, covered: 3 });
    expect(patchRuleLine(all)).toBe("By the runner's line rule: 3 of 4 changed lines that hold a statement ran (75%)");
  });
  test("not in the run: every changed line not measured; stale lines counted apart; blank lines left out", () => {
    expect(patchOf({}, [1, 2])).toMatchObject({ changed: 2, none: 2, risk: [] });
    const d = runA("src/fees.ts");
    const firstCols = firstColsOf(text("src/fees.ts"));
    expect(patchOf(lineStates(d, firstCols), [4, 5], d, { firstCols, stale: [5] })).toMatchObject({ changed: 2, never: 1, stale: 1, rule: { total: 0, covered: 0 } });
    expect(patchOf(lineStates(d, firstCols), [5, 99], d, { firstCols }).changed).toBe(1);
  });
});
