import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Snapshot } from "@pervidere/schema";
import { type CoverageFileData, type CoverageSummaryRow, type FileCoverage, fromIstanbul, missingCounts, missingOf, placeCoverage, summaryOf } from "@pervidere/schema/coverage";
import { scan } from "../../scanner/src/scan.ts";
import { callTree, type CallRow } from "../src/graph/callTree.ts";
import { renderStack, type StackNode } from "../src/graph/renderStack.ts";
import { buildIndex } from "../src/graph/relations.ts";
import { callLine, callRowCoverage, coverageLine, declCov, elementCoverage, entryCountText, folderCov, jsxNodeCoverage, pillChip, pillText, renderRowCoverage, rowRightText } from "../src/lib/coverageLens.ts";
import { pillCoverage } from "../src/components/coverage/treeCoverage.ts";

/*
 * The lens's facts over the tests fixture and Appendix C's real coverage (run A; run B adds the
 * "admin" fragment): F13 AC 1–4, F14 AC 1–3, F15 AC 1 and 4.
 */
const APP = join(import.meta.dir, "../../fixtures/tests-app");
const SHOP = join(APP, "packages/shop");
const fake = JSON.parse(readFileSync(join(SHOP, "coverage.fake.json"), "utf8"));
const P = (f: string) => `packages/shop/${f}`;
function data(f: string, b = false): CoverageFileData {
  const o = JSON.parse(JSON.stringify(fake.files[f]));
  const fr = b ? fake.fragments.admin[f] : undefined;
  if (fr) {
    for (const [k, n] of Object.entries<number>(fr.s ?? {})) o.s[k] += n;
    for (const [k, n] of Object.entries<number>(fr.f ?? {})) o.f[k] += n;
    for (const [k, arr] of Object.entries<number[]>(fr.b ?? {})) arr.forEach((n, i) => (o.b[k][i] += n));
  }
  return fromIstanbul({ ...o, meta: {} }, P(f));
}
const FILES = ["src/price.ts", "src/Badge.tsx", "src/checkout.ts", "src/fees.ts"];
const fc = (f: string, b = false): FileCoverage => ({ snapshot: "a", data: data(f, b), stale: false });
const rowOf = (f: string, b = false): CoverageSummaryRow => {
  const d = data(f, b);
  return { file: d.file, ...summaryOf(d), missing: missingCounts(missingOf(d)) };
};

let s: Snapshot;
beforeAll(async () => {
  s = await scan(APP, { cache: false, types: false });
});
const node = (id: string) => s.nodes[id]!;
const cov = (id: string, b = false) => {
  const n = node(id);
  const f = n.filePath.replace("packages/shop/", "");
  return FILES.includes(f) ? elementCoverage(n, rowOf(f, b), fc(f, b)) : elementCoverage(n, undefined, undefined);
};

describe("elements (F15 AC 1, 4)", () => {
  test("cards: Badge ◐ 60%, Row ○ 0×, checkout.ts ◐ 75%, fee ◐ 100%, audit ○ 0×, price ◐ 66.6%, unused ○ 0×; main.tsx none", () => {
    const at = (id: string) => {
      const c = cov(id);
      return c ? `${c.state} ${c.chip}` : "none";
    };
    expect(at(P("src/Badge.tsx#Badge"))).toBe("partial 60%");
    expect(at(P("src/Badge.tsx#Row"))).toBe("missed 0×");
    // checkout.ts declares only checkout: the merged scan's file node
    expect(at(P("src/checkout.ts"))).toBe("partial 75%");
    expect(at(P("src/fees.ts#fee"))).toBe("partial 100%");
    expect(at(P("src/fees.ts#audit"))).toBe("missed 0×");
    expect(at(P("src/price.ts#price"))).toBe("partial 66.6%");
    expect(at(P("src/price.ts#unused"))).toBe("missed 0×");
    expect(at(P("src/main.tsx"))).toBe("none");
  });
  test("the tooltip line and a folder's sum (13 / 22 → 59%)", () => {
    expect(coverageLine(cov(P("src/Badge.tsx#Badge"))!)).toBe("3 of 5 statements · 7 of 11 branches · entered 1×");
    expect(folderCov(FILES.map((f) => rowOf(f)))!.chip).toBe("59%");
    expect(cov(P("src/Badge.tsx"))?.chip).toBe("50%");
  });
});

const kidsOf = (n: StackNode, id: string) => n.kids.find((k) => k.id === id)!;

describe("the Render tree (F13)", () => {
  const rows = (b = false) => {
    const { tree } = renderStack(s, buildIndex(s), P("src/Badge.tsx#Badge"), { excluded: new Set(), hideAll: false });
    const badge = tree;
    const row = kidsOf(badge, P("src/Badge.tsx#Row"));
    return { tree, badge, row, b };
  };
  test("Badge's row is not measured (main.tsx is in no run); Row under it never rendered, 0× (AC 1)", () => {
    const { badge, row } = rows();
    expect(renderRowCoverage(badge, "Badge", undefined, cov(P("src/Badge.tsx#Badge"))).state).toBe("none");
    expect(row.sites).toEqual([{ file: P("src/Badge.tsx"), line: 13, col: 13, conds: expect.any(Array) }]);
    const rc = renderRowCoverage(row, "Row", data("src/Badge.tsx"), cov(P("src/Badge.tsx#Row")));
    expect(rc.state).toBe("missed");
    expect(rc.own?.chip).toBe("0×");
  });
  test("a not measured row keeps its own numbers: Badge reads 60% at its right, not \"not measured\" (F13 AC 1, fix round m5)", () => {
    const { badge } = rows();
    const rc = renderRowCoverage(badge, "Badge", undefined, cov(P("src/Badge.tsx#Badge")));
    expect(rc.state).toBe("none");
    expect(rowRightText(rc)).toBe("60%");
    expect(rc.tip.join(" / ")).toContain("Own code: 3 of 5 statements");
    // nothing known about it at all: then it says so
    expect(rowRightText(renderRowCoverage(badge, "Badge", undefined, undefined))).toBe("not measured");
    const row = renderRowCoverage(rows().row, "Row", data("src/Badge.tsx"), cov(P("src/Badge.tsx#Row")));
    expect(rowRightText(row)).toBe("0×");
  });
  test("the entry row counts the component rows under it: run A reads 1 never (F13 AC 5, fix round m5)", () => {
    // main.tsx's tree in run A: Badge not measured, Row never rendered
    expect(entryCountText(["none", "missed"])).toBe("1 never");
    expect(entryCountText(["covered", "partial", "missed", "none"])).toBe("2 ran · 1 never");
    expect(entryCountText(["none"])).toBeUndefined();
  });
  test("Row's pills: the early return 1 of 1 partial, the ternary 0 of 1 missed, the map never reached (AC 2)", () => {
    const { row } = rows();
    const rc = renderRowCoverage(row, "Row", data("src/Badge.tsx"), cov(P("src/Badge.tsx#Row")));
    const by = Object.fromEntries((row.conditions ?? []).map((c, i) => [c.kind, rc.conds[i]]));
    expect([by["early-return"]?.chip, by["early-return"]?.state, by["early-return"]?.hint]).toEqual(["1 of 1", "partial", "never returned early"]);
    expect([by["ternary-true"]?.chip, by["ternary-true"]?.state]).toEqual(["0 of 1", "missed"]);
    expect([by.map?.chip, by.map?.state]).toEqual(["never reached", "missed"]);
    expect(pillChip(rc.conds)?.state).toBe("missed");
    expect(pillText("items.length > 0", by["ternary-true"]!)).toBe("when items.length > 0: never true in the tests (0 of 1)");
  });
  test("run B: Row created but never entered → partial; its ternary 1 of 2, map ran 1× (AC 4)", () => {
    const { row } = rows(true);
    const rc = renderRowCoverage(row, "Row", data("src/Badge.tsx", true), cov(P("src/Badge.tsx#Row"), true));
    expect(rc.state).toBe("partial");
    expect(rc.tip.join(" / ")).toContain("Rendered here 1×");
    expect(rc.tip.join(" / ")).toContain("`Row` entered 0×");
    const by = Object.fromEntries((row.conditions ?? []).map((c, i) => [c.kind, rc.conds[i]]));
    expect([by["ternary-true"]?.chip, by["ternary-true"]?.state]).toEqual(["1 of 2", "covered"]);
    expect(by.map?.chip).toBe("ran 1×");
  });
});

describe("the Call tree (F14)", () => {
  const rowsOf = () => callTree(s, buildIndex(s), P("src/checkout.ts")).rows.filter((r): r is Extract<CallRow, { kind: "el" }> => r.kind === "el");
  test("audit: the call never ran, never entered, ?: when true · 0 of 1; fee: ran, entered, ?: when false · 1 of 1, ◐ 100% (AC 1)", () => {
    const [audit, fee] = [rowsOf().find((r) => r.id.endsWith("#audit"))!, rowsOf().find((r) => r.id.endsWith("#fee"))!];
    expect(audit.site).toEqual({ from: P("src/checkout.ts"), line: 3, col: 29 });
    const a = callRowCoverage(audit.site, data("src/checkout.ts"), undefined, cov(audit.id));
    expect([a.state, a.ran, a.entered, a.pills.map((p) => p.label)]).toEqual(["missed", 0, 0, ["?: when true · 0 of 1"]]);
    expect(callLine("audit", audit.site, a, P("src/checkout.ts"))).toBe("audit: call never ran (checkout.ts:3) · never entered");
    const f = callRowCoverage(fee.site, data("src/checkout.ts"), undefined, cov(fee.id));
    expect([f.state, f.ran, f.pills.map((p) => p.label), f.own?.state, f.own?.chip]).toEqual(["covered", 1, ["?: when false · 1 of 1"], "partial", "100%"]);
  });
  test("no column (a value use, an older snapshot): no call-ran mark, the row follows whether the callee was entered (A32 c, code review N2)", () => {
    const site = { from: P("src/checkout.ts"), line: 3 };
    const audit = callRowCoverage(site, data("src/checkout.ts"), undefined, cov(P("src/fees.ts#audit")));
    expect([audit.state, audit.ran, audit.entered, audit.sentence]).toEqual(["missed", undefined, 0, "Never entered (the call's column is unknown)"]);
    const fee = callRowCoverage(site, data("src/checkout.ts"), undefined, cov(P("src/fees.ts#fee")));
    expect([fee.state, fee.ran, fee.entered]).toEqual(["covered", undefined, 1]);
    expect(callRowCoverage(site, data("src/checkout.ts"), undefined, undefined).state).toBe("none");
    expect(callRowCoverage(site, undefined, undefined, undefined).state).toBe("none");
  });
});

describe("a file saved since the run (code review B1)", () => {
  // Badge.tsx with one line added on top, as the server now sends it: placed on the new text, line 1 stale
  const text = readFileSync(join(SHOP, "src/Badge.tsx"), "utf8");
  const placed = placeCoverage(data("src/Badge.tsx"), text, `// a note\n${text}`);
  const shifted: FileCoverage = { snapshot: "a", data: placed.data, stale: true, staleLines: placed.stale, text: `// a note\n${text}` };
  const down = (id: string) => {
    const n = node(id);
    return { ...n, loc: { ...n.loc!, line: n.loc!.line + 1 }, endLine: n.endLine! + 1 };
  };
  test("declarations keep their numbers at their new lines, marked from before your edits", () => {
    const row = rowOf("src/Badge.tsx");
    const badge = elementCoverage(down(P("src/Badge.tsx#Badge")), row, shifted)!;
    expect([badge.state, badge.chip, badge.entered, badge.stale]).toEqual(["partial", "60%", 1, true]);
    expect(elementCoverage(down(P("src/Badge.tsx#Row")), row, shifted)!.chip).toBe("0×");
  });
  test("a Render tree row keeps its state at its new site; a site on a changed line is not measured yet", () => {
    const { tree } = renderStack(s, buildIndex(s), P("src/Badge.tsx#Badge"), { excluded: new Set(), hideAll: false });
    const row = kidsOf(tree, P("src/Badge.tsx#Row"));
    const moved = { ...row, sites: row.sites!.map((x) => ({ ...x, line: x.line + 1, conds: x.conds.map((c) => (c.at ? { ...c, at: { ...c.at, line: c.at.line + 1 } } : c)) })) };
    const rc = renderRowCoverage(moved, "Row", shifted.data, undefined, shifted.staleLines);
    expect(rc.state).toBe("missed");
    const onNew = { ...row, sites: [{ ...row.sites![0]!, line: 1, col: 1 }] };
    const st = renderRowCoverage(onNew, "Row", shifted.data, undefined, shifted.staleLines);
    expect(st.state).toBe("none");
    expect(st.tip[0]).toBe("Row: changed since the last coverage run: not measured yet");
  });
  test("a call on a changed line is not measured yet", () => {
    const d = placeCoverage(data("src/checkout.ts"), readFileSync(join(SHOP, "src/checkout.ts"), "utf8"), `// x\n${readFileSync(join(SHOP, "src/checkout.ts"), "utf8")}`);
    const c = callRowCoverage({ from: P("src/checkout.ts"), line: 1, col: 3 }, d.data, undefined, undefined, d.stale);
    expect([c.state, c.sentence]).toEqual(["none", "Changed since the last coverage run: not measured yet"]);
    const moved = callRowCoverage({ from: P("src/checkout.ts"), line: 4, col: 29 }, d.data, undefined, undefined, d.stale);
    expect([moved.state, moved.ran]).toEqual(["missed", 0]);
  });
  test("a declaration wholly on new lines is not measured", () => {
    const d: CoverageFileData = { file: "a.ts", hash: "", provider: "v8", s: [{ at: [1, 0, 1, 9], n: 1 }], f: [], b: [] };
    expect(declCov({ loc: { line: 3, col: 1 }, endLine: 4 }, d, true, [2, 3, 4])).toBeUndefined();
  });
});

describe("a class whose first method never ran (code review S9)", () => {
  // class Repo { find() {} save() {} }: find never called, save called once (real vitest data, /tmp/cr2/t5.ts)
  const d: CoverageFileData = {
    file: "e/cols.ts",
    hash: "",
    provider: "v8",
    s: [
      { at: [4, 0, 7, 1], n: 1 },
      { at: [5, 9, 5, 18], n: 0 },
      { at: [6, 9, 6, 18], n: 1 },
    ],
    f: [
      { name: "find", decl: [5, 2, 5, 6], body: [5, 2, 5, 20], n: 0 },
      { name: "save", decl: [6, 2, 6, 6], body: [6, 2, 6, 20], n: 1 },
    ],
    b: [],
  };
  test("the class reads by its totals (partial), not 0× from its first method", () => {
    const c = declCov({ loc: { line: 4, col: 14 }, endLine: 7, functions: [{ name: "find" }, { name: "save" }] } as never, d)!;
    expect([c.state, c.chip, c.entered]).toEqual(["partial", "66.6%", undefined]);
  });
  test("an element's own function only when it starts on the element's line", () => {
    const lateFn: CoverageFileData = { ...d, f: [{ name: "cb", decl: [6, 2, 6, 6], body: [6, 2, 6, 20], n: 0 }] };
    const c = declCov({ loc: { line: 4, col: 14 }, endLine: 7 }, lateFn)!;
    expect(c.entered).toBeUndefined();
    const own: CoverageFileData = { ...d, f: [{ name: "Repo", decl: [4, 13, 4, 17], body: [4, 0, 7, 1], n: 2 }] };
    expect(declCov({ loc: { line: 4, col: 14 }, endLine: 7 }, own)!.entered).toBe(2);
  });
});

describe("a when pill over sites with different `at` (A30, code review S10)", () => {
  const cond = (line: number) => ({ kind: "and" as const, expr: "open", at: { line, col: 8 } });
  const rowAt = (line: number) => ({ id: `x${line}`, kids: [], conditions: [cond(line)] }) as unknown as StackNode;
  const cc = (state: "missed" | "covered") => ({ shown: state === "missed" ? 0 : 1, reached: 1, state, hint: "h", chip: state === "missed" ? "0 of 1" : "1 of 1" });
  test("two `{open && …}` sites share the words but not the branch: no chip, per-line tooltip kept", () => {
    const a = rowAt(3);
    const b = rowAt(9);
    const m = new Map([
      [a, { state: "covered", ran: [1], conds: [cc("covered")], tip: [] }],
      [b, { state: "missed", ran: [0], conds: [cc("missed")], tip: [] }],
    ]) as never;
    const p = pillCoverage(m, [a, b], ["open"]);
    expect(p.chip).toBeUndefined();
    expect(p.lines.length).toBe(2);
    expect(pillCoverage(m, [a], ["open"]).chip?.state).toBe("covered");
  });
});

describe("Details' render tree: each JSX element is its own site (A31, F13 AC 3)", () => {
  test("Badge: span missed, div covered, b missed 0 of 1, ul missed, i covered with a partial pill, em covered (never hidden), p covered", () => {
    const d = data("src/Badge.tsx");
    const out: string[] = [];
    const walk = (ns: readonly import("@pervidere/schema").JsxNode[]) => {
      for (const n of ns) {
        const c = jsxNodeCoverage(n, d);
        if (n.native) out.push(`${n.tag} ${c.state}${c.conds.length ? ` ${c.conds.map((x) => `${x.chip} ${x.state}${x.derived ? ` (${x.hint})` : ""}`).join(",")}` : ""}`);
        walk(n.children);
      }
    };
    walk(node(P("src/Badge.tsx#Badge")).renderTree ?? []);
    // (span and div carry the early return's pill too: span is its never-taken side, div the side that always ran)
    expect(out).toEqual(["span missed 0 of 1 missed", "div covered 1 of 1 partial", "b missed 0 of 1 missed (never shown in the tests)", "ul missed 0 of 1 missed", "i covered 1 of 1 partial", "em covered 1 of 1 covered (never hidden in the tests)", "p covered"]);
    // nothing for a file not in the run, or a line changed since it
    expect(jsxNodeCoverage(node(P("src/Badge.tsx#Badge")).renderTree![0]!, undefined).state).toBe("none");
    const div = node(P("src/Badge.tsx#Badge")).renderTree!.find((n) => n.tag === "div")!;
    expect(jsxNodeCoverage(div, d, [div.loc.line]).state).toBe("none");
  });
});
