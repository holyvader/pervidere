import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Condition, JsxNode, Snapshot } from "@pervidere/schema";
import { scan } from "../src/scan.ts";

/*
 * Spec F12 AC 8 + review A29 / A32: render-tree conditions say where they are decided (`at`, `side`),
 * call edges say the call's column (`col`); edge conditions, variants and value uses stay as they were.
 */
const SHOP = join(import.meta.dir, "../../fixtures/tests-app/packages/shop/src");
let dir: string;
let snap: Snapshot;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pv-jsxcond-"));
  writeFileSync(join(dir, "package.json"), `{ "name": "jsxcond" }`);
  mkdirSync(join(dir, "src"));
  for (const f of ["Badge.tsx", "checkout.ts", "fees.ts", "main.tsx"]) cpSync(join(SHOP, f), join(dir, "src", f));
  // a value use (`items.map(format)`) and a second render of Row (variants)
  writeFileSync(
    join(dir, "src/List.tsx"),
    `import { Row } from "./Badge";\nimport { fee } from "./fees";\nexport function List({ xs }: { xs: number[] }) {\n  const ys = xs.map(fee);\n  return <div>{xs.length > 1 && <Row label="a" />}{ys[0] ? <Row label="b" /> : null}</div>;\n}\n`,
  );
  snap = await scan(dir, { types: false, cache: false, mergeSingleExport: false });
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const flat = (nodes: JsxNode[] = []): JsxNode[] => nodes.flatMap((n) => [n, ...flat(n.children)]);
const el = (id: string, tag: string) => flat(snap.nodes[id]?.renderTree).find((n) => n.tag === tag)!;
const plain = (c: Condition) => ({ kind: c.kind, expr: c.expr, at: c.at, side: c.side });

describe("Condition.at / side on render trees (F12 AC 8)", () => {
  test("Badge's early return, if, &&, ?:, .map and ||", () => {
    const badge = "src/Badge.tsx#Badge";
    expect(plain(el(badge, "span").conditions[0]!)).toEqual({ kind: "if", expr: "!user", at: { line: 5, col: 3 }, side: 0 });
    expect(plain(el(badge, "div").conditions[0]!)).toEqual({ kind: "early-return", expr: "!user", at: { line: 5, col: 3 }, side: 1 });
    expect(el(badge, "b").conditions[0]).toMatchObject({ kind: "and", at: { line: 9, col: 8 } });
    expect(el(badge, "b").loc).toEqual({ line: 9, col: 22 });
    expect(el(badge, "ul").conditions[0]).toMatchObject({ kind: "ternary-true", at: { line: 10, col: 8 } });
    expect(el(badge, "i").conditions[0]).toMatchObject({ kind: "ternary-false", at: { line: 10, col: 8 } });
    expect(el(badge, "Row").conditions[0]).toMatchObject({ kind: "map", at: { line: 12, col: 22 } });
    expect(el(badge, "em").conditions[0]).toMatchObject({ kind: "or", at: { line: 19, col: 8 } });
  });

  test("edge conditions and variants carry no at / side (A29)", () => {
    const renders = snap.edges.filter((e) => e.kind === "renders");
    expect(renders.length).toBeGreaterThan(0);
    for (const e of renders) {
      for (const c of [...(e.conditions ?? []), ...(e.variants ?? []).flat()]) {
        expect(Object.keys(c).sort()).toEqual(["expr", "kind"]);
      }
    }
    const toRow = snap.edges.find((e) => e.kind === "renders" && e.from === "src/Badge.tsx#Badge" && e.to === "src/Badge.tsx#Row")!;
    expect(toRow.conditions?.map((c) => c.kind)).toEqual(["early-return", "ternary-true", "map"]);
    const list = snap.edges.find((e) => e.kind === "renders" && e.from === "src/List.tsx#List" && e.to === "src/Badge.tsx#Row")!;
    expect(list.variants?.length).toBe(2);
    // the render tree still has them after the edges were built
    expect(el("src/Badge.tsx#Badge", "Row").conditions[0]!.at).toEqual({ line: 12, col: 22 });
  });
});

describe("Edge.col on calls (A32)", () => {
  test("checkout's two calls on line 3: audit at 29, fee at 57", () => {
    const inv = (to: string) => snap.edges.find((e) => e.kind === "invokes" && e.from === "src/checkout.ts#checkout" && e.to === to)!;
    expect([inv("src/fees.ts#audit").line, inv("src/fees.ts#audit").col]).toEqual([3, 29]);
    expect([inv("src/fees.ts#fee").line, inv("src/fees.ts#fee").col]).toEqual([3, 57]);
  });

  test("a value use has a line and no col", () => {
    const e = snap.edges.find((x) => x.kind === "invokes" && x.from === "src/List.tsx#List" && x.to === "src/fees.ts#fee")!;
    expect(e.line).toBe(4);
    expect(e.col).toBeUndefined();
  });
});
