import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isTestFile, type TestFile, type TestNode, testId } from "@pervidere/schema/tests";
import { discoverTests, linkTests, mergeResults, parseTestFile, resolveImport, templateRe } from "../src/testsDiscover.ts";

/* F2 discovery (oxc, never executed) and F5 source ↔ test links. */
const flat = (nodes: readonly TestNode[], depth = 0): string[] => nodes.flatMap((n) => [`${"  ".repeat(depth)}${n.kind} ${n.title}${n.line ? ` @${n.line}` : ""}${n.mode ? ` ${n.mode}` : ""}${n.template ? " template" : ""}`, ...flat(n.children ?? [], depth + 1)]);

describe("F2 the static tree", () => {
  test("each test and suite knows its last line (F6 keys: the test around the caret)", () => {
    const src = ['describe("a", () => {', '  it("one", () => {', "    x();", "  });", '  it.todo("t");', "});", 'test("top", () => {});'].join("\n");
    const span = (n: TestNode): string[] => [`${n.title} ${n.line}-${n.endLine}`, ...(n.children ?? []).flatMap(span)];
    expect(parseTestFile("e.test.ts", src).nodes.flatMap(span)).toEqual(["a 1-6", "one 2-4", "t 5-5", "top 7-7"]);
  });
  test("describe / it / test with modifiers, each, nesting and 1-based lines", () => {
    const src = [
      'import { a } from "./a";',
      'describe("outer", () => {',
      '  it("one", () => {});',
      '  it.skip("two", () => {});',
      '  test.todo("three");',
      '  describe.only("inner", () => {',
      '    it.each([1, 2])("case %i", (n) => {});',
      '    xit("x", () => {});',
      "  });",
      "});",
      "test(`tpl ${1}`, () => {});",
      "it(name, () => {});",
      'it.concurrent("c", async () => {});',
      'test.each([1])',
    ].join("\n");
    const { nodes, specifiers, parseError } = parseTestFile("a.test.ts", src);
    expect(parseError).toBeUndefined();
    expect(specifiers).toEqual(["./a"]);
    expect(flat(nodes)).toEqual([
      "suite outer @2",
      "  test one @3",
      "  test two @4 skip",
      "  test three @5 todo",
      "  suite inner @6 only",
      "    test case %i @7 template",
      "    test x @8 skip",
      "test tpl ${1} @11 template",
      "test name @12 template",
      "test c @13",
    ]);
  });
  test("ids are file::titles joined by \\u0000, never ' > ' (A26); repeated titles get #2", () => {
    const { nodes } = parseTestFile("b.test.ts", 'describe("a > b", () => { it("c", () => {}); it("c", () => {}); });');
    expect(nodes[0]!.id).toBe(testId("b.test.ts", ["a > b"]));
    expect(nodes[0]!.children!.map((c) => c.id)).toEqual(["b.test.ts::a > b\u0000c", "b.test.ts::a > b\u0000c\u0000#2"]);
  });
  test("an unparsable file keeps its first error", () => {
    expect(parseTestFile("bad.test.ts", "it('x', () => { (").parseError).toBeTruthy();
  });
  test("require, import() and export-from are imports too", () => {
    expect(parseTestFile("c.test.js", 'const a = require("./a"); export { b } from "../b"; it("x", async () => { await import("./c"); }); import "pkg";').specifiers.sort()).toEqual(["../b", "./a", "./c"]);
  });
  test("test file names", () => {
    for (const f of ["a.test.ts", "src/a.spec.tsx", "x/__tests__/a.ts", "x/__tests__/deep/a.jsx", "a.test.mjs"]) expect(isTestFile(f)).toBe(true);
    for (const f of ["a.ts", "testing.ts", "a.test.css", "__tests__.ts", "x/test/a.ts"]) expect(isTestFile(f)).toBe(false);
  });
  test("resolveImport tries extensions and index files", () => {
    const files = new Set(["src/a.ts", "src/b/index.tsx", "src/c.js"]);
    expect(resolveImport("src/x.test.ts", "./a", files)).toBe("src/a.ts");
    expect(resolveImport("src/x.test.ts", "./b", files)).toBe("src/b/index.tsx");
    expect(resolveImport("src/x.test.ts", "./c.js", files)).toBe("src/c.js");
    expect(resolveImport("src/x.test.ts", "../../out", files)).toBeUndefined();
  });
  test("templateRe: placeholders become .*", () => {
    expect(new RegExp(`^${templateRe("adds %i + %d = $sum")}$`).test("adds 1 + 2 = 3")).toBe(true);
    expect(new RegExp(`^${templateRe("a.b (c)")}$`).test("a.b (c)")).toBe(true);
    expect(new RegExp(`^${templateRe("tpl ${n}")}$`).test("tpl 7")).toBe(true);
  });
});

describe("F2 discovery over a folder", () => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-discover-")));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  const write = (f: string, t: string) => {
    mkdirSync(dirname(join(tmp, f)), { recursive: true });
    writeFileSync(join(tmp, f), t);
  };
  test("finds test files by name, skips node_modules, reparses only what changed", () => {
    write("src/a.ts", "export const a = 1;");
    write("src/a.test.ts", 'import { a } from "./a"; it("x", () => {});');
    write("node_modules/p/x.test.ts", 'it("no", () => {});');
    const files = ["src/a.ts", "src/a.test.ts", "node_modules/p/x.test.ts"];
    const one = discoverTests(tmp, files, () => "");
    expect(one.files.map((f) => [f.file, f.tests, f.sources])).toEqual([["src/a.test.ts", 1, ["src/a.ts"]]]);
    write("src/a.test.ts", 'import { a } from "./a"; it("x", () => {}); it("y", () => {});');
    utimesSync(join(tmp, "src/a.test.ts"), new Date(), new Date(Date.now() + 5000));
    expect(discoverTests(tmp, files, () => "").files[0]!.tests).toBe(2);
    expect(discoverTests(tmp, files, () => undefined).files).toEqual([]);
  });
  test("perf: 300 test files in well under a second", () => {
    const files: string[] = [];
    for (let i = 0; i < 300; i++) {
      write(`perf/t${i}.test.ts`, `describe("s${i}", () => {${Array.from({ length: 10 }, (_, j) => ` it("t${j}", () => {});`).join("")} });`);
      files.push(`perf/t${i}.test.ts`);
    }
    const t0 = performance.now();
    expect(discoverTests(tmp, files, () => "").files.length).toBe(300);
    expect(performance.now() - t0).toBeLessThan(1500);
  });
});

describe("F5 links", () => {
  const tf = (file: string, sources: string[] = []): TestFile => ({ file, package: "", tests: 1, nodes: [], sources });
  test("the name rules: same folder, __tests__, mirror folder, index; imports after", () => {
    const all = ["src/price.ts", "src/tax.ts", "src/Cart.tsx", "src/format.ts", "src/Button/index.tsx", "src/lonely.ts", "lib/util.ts"];
    const links = linkTests([tf("src/price.test.ts", ["src/price.ts", "src/tax.ts"]), tf("src/__tests__/Cart.spec.tsx"), tf("tests/format.test.ts"), tf("src/Button/Button.test.tsx"), tf("test/unit/util.test.ts")], all);
    expect(links["src/price.ts"]).toEqual([{ test: "src/price.test.ts", by: "name" }]);
    expect(links["src/tax.ts"]).toEqual([{ test: "src/price.test.ts", by: "import" }]);
    expect(links["src/Cart.tsx"]).toEqual([{ test: "src/__tests__/Cart.spec.tsx", by: "name" }]);
    expect(links["src/format.ts"]).toEqual([{ test: "tests/format.test.ts", by: "name" }]);
    expect(links["src/Button/index.tsx"]).toEqual([{ test: "src/Button/Button.test.tsx", by: "name" }]);
    expect(links["lib/util.ts"]).toEqual([{ test: "test/unit/util.test.ts", by: "name" }]);
    expect(links["src/lonely.ts"]).toBeUndefined();
  });
  test("a mirror folder is the package's own", () => {
    const links = linkTests([tf("packages/shop/tests/format.test.ts")], ["packages/shop/src/format.ts"], ["", "packages/shop"]);
    expect(links["packages/shop/src/format.ts"]).toEqual([{ test: "packages/shop/tests/format.test.ts", by: "name" }]);
  });
  test("by name first; a file 11 test files import is a shared helper (no import links); 10 still link", () => {
    const many = (n: number, src: string) => Array.from({ length: n }, (_, i) => tf(`t/x${i}.test.ts`, [src]));
    expect(linkTests(many(11, "src/helper.ts"), ["src/helper.ts"])["src/helper.ts"]).toBeUndefined();
    expect(linkTests(many(10, "src/helper.ts"), ["src/helper.ts"])["src/helper.ts"]?.length).toBe(10);
    const both = linkTests([tf("src/b.test.ts", ["src/a.ts"]), tf("src/a.test.ts")], ["src/a.ts", "src/b.ts"]);
    expect(both["src/a.ts"]!.map((l) => l.by)).toEqual(["name", "import"]);
  });
});

describe("F2 results merged into the tree", () => {
  test("a template's run-time cases become its children; unknown results go under their suite", () => {
    const { nodes } = parseTestFile("m.test.ts", 'describe("s", () => { it.each([1,2])("n %i", () => {}); it("a", () => {}); });');
    const tree = mergeResults("m.test.ts", nodes, [
      { id: testId("m.test.ts", ["s", "n 1"]), titles: ["s", "n 1"] },
      { id: testId("m.test.ts", ["s", "a"]), titles: ["s", "a"] },
      { id: testId("m.test.ts", ["s", "dyn"]), titles: ["s", "dyn"] },
    ]);
    expect(flat(tree)).toEqual(["suite s @1", "  test n %i @1 template", "    test n 1", "  test a @1", "  test dyn"]);
    expect(tree[0]!.children![0]!.children![0]!.found).toBe("run");
    expect(flat(nodes)).toEqual(["suite s @1", "  test n %i @1 template", "  test a @1"]);
  });
  test("describe.each: each case's tests go under the static test they expand, not the top of the file (code review B2)", () => {
    const { nodes } = parseTestFile("m.test.ts", 'describe.each([1,2])("case %i", () => { it("works", () => {}); it.each([3])("n %i", () => {}); });');
    const r = (titles: string[]) => ({ id: testId("m.test.ts", titles), titles });
    const tree = mergeResults("m.test.ts", nodes, [r(["case 1", "works"]), r(["case 2", "works"]), r(["case 1", "n 3"])]);
    expect(flat(tree)).toEqual(["suite case %i @1 template", "  test works @1", "    test case 1 › works", "    test case 2 › works", "  test n %i @1 template", "    test case 1 › n 3"]);
    expect(tree[0]!.children![0]!.children![0]!).toMatchObject({ id: testId("m.test.ts", ["case 1", "works"]), titles: ["case 1", "works"], found: "run" });
  });
});

describe("discovery stays inside the project (code review N10)", () => {
  test("a test file that is a symlink to outside the root is left out", () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "pv-disc-link-")));
    const out = realpathSync(mkdtempSync(join(tmpdir(), "pv-disc-out-")));
    try {
      writeFileSync(join(out, "x.test.ts"), 'it("outside", () => {});');
      writeFileSync(join(root, "in.test.ts"), 'it("inside", () => {});');
      symlinkSync(join(out, "x.test.ts"), join(root, "link.test.ts"));
      expect(discoverTests(root, ["in.test.ts", "link.test.ts"], () => "").files.map((f) => f.file)).toEqual(["in.test.ts"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(out, { recursive: true, force: true });
    }
  });
});

describe("Playwright's test.describe (F2)", () => {
  test("test.describe / .serial / .skip are suites; their tests nest", () => {
    const src = "import { test } from '@playwright/test';\ntest.describe('cart', () => {\n  test('adds', async () => {});\n  test.describe.serial('pay', () => { test('card', async () => {}); });\n  test.describe.skip('old', () => {});\n});\n";
    const { nodes } = parseTestFile("e2e/cart.spec.ts", src);
    const cart = nodes[0]!;
    expect([cart.kind, cart.title]).toEqual(["suite", "cart"]);
    expect(cart.children!.map((c) => `${c.kind}:${c.title}${c.mode ? `:${c.mode}` : ""}`)).toEqual(["test:adds", "suite:pay", "suite:old:skip"]);
    expect(cart.children![1]!.children![0]!.titles).toEqual(["cart", "pay", "card"]);
  });
});
