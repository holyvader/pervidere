import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Snapshot } from "@rae/schema";
import { type CoverageFileData, type CoverageSummaryRow, type FileCoverage, fromIstanbul, missingCounts, missingOf, summaryOf } from "@rae/schema/coverage";
import { scan } from "../../scanner/src/scan.ts";
import { callTree, type CallRow } from "../src/graph/callTree.ts";
import { renderStack, type StackNode } from "../src/graph/renderStack.ts";
import { buildIndex } from "../src/graph/relations.ts";
import { callLine, callRowCoverage, coverageLine, elementCoverage, folderCov, pillChip, pillText, renderRowCoverage } from "../src/lib/coverageLens.ts";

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
  test("no column (an older snapshot): a partial line can't say; a covered one can (AC 3)", () => {
    const site = { from: P("src/checkout.ts"), line: 3 };
    const p = callRowCoverage(site, data("src/checkout.ts"), "partial", undefined);
    expect(p.state).toBe("none");
    expect(p.sentence).toContain("the call's column is unknown");
    expect(callRowCoverage(site, data("src/checkout.ts"), "covered", undefined).state).toBe("covered");
    expect(callRowCoverage(site, undefined, undefined, undefined).state).toBe("none");
  });
});
