import { describe, expect, test } from "bun:test";
import { javascript } from "@codemirror/lang-javascript";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { declarationStarts, growRange, moveStatement, statementSwap } from "../src/lib/ideKeys.ts";
import { css } from "@codemirror/lang-css";

const make = (doc: string) => {
  const state = EditorState.create({ doc, extensions: javascript({ typescript: true, jsx: true }) });
  ensureSyntaxTree(state, doc.length, 5000);
  return state;
};

describe("extend selection", () => {
  test("word, then the call's arguments, the call, the statement, the block's inside, the block…", () => {
    const doc = "function f() {\n  const x = useThing(alpha, beta);\n  return x;\n}\n";
    const s = make(doc);
    let r = { from: doc.indexOf("alpha") + 2, to: doc.indexOf("alpha") + 2 };
    const steps: string[] = [];
    for (let i = 0; i < 7; i++) {
      const g = growRange(s, r.from, r.to);
      if (!g) break;
      steps.push(doc.slice(g.from, g.to));
      r = g;
    }
    expect(steps[0]).toBe("alpha");
    expect(steps[1]).toBe("alpha, beta");
    expect(steps[2]).toBe("(alpha, beta)");
    expect(steps[3]).toBe("useThing(alpha, beta)");
    expect(steps).toContain("const x = useThing(alpha, beta);");
    expect(steps).toContain("const x = useThing(alpha, beta);\n  return x;");
  });
  test("a string's inside before its quotes", () => {
    const doc = 'const s = "hello world";';
    const s = make(doc);
    const at = doc.indexOf("world");
    const w = growRange(s, at, at)!;
    expect(doc.slice(w.from, w.to)).toBe("world");
    const inner = growRange(s, w.from, w.to)!;
    expect(doc.slice(inner.from, inner.to)).toBe("hello world");
    const whole = growRange(s, inner.from, inner.to)!;
    expect(doc.slice(whole.from, whole.to)).toBe('"hello world"');
  });
});

describe("move statement", () => {
  test("swaps whole statements, not lines", () => {
    const doc = "if (a) {\n  one();\n}\nconst b = [\n  1,\n];\n";
    const s = make(doc);
    const swap = statementSwap(s, doc.indexOf("const"), -1) as Exclude<ReturnType<typeof statementSwap>, "edge" | undefined>;
    expect(doc.slice(swap.a.from, swap.a.to)).toBe("const b = [\n  1,\n];");
    expect(doc.slice(swap.b.from, swap.b.to)).toBe("if (a) {\n  one();\n}");
  });
  test("object properties on their own lines; on one line, their statement", () => {
    const doc = "const o = {\n  a: 1,\n  b: 2,\n};\nconst p = { c: 1, d: 2 };\n";
    const s = make(doc);
    const swap = statementSwap(s, doc.indexOf("b: 2"), -1) as Exclude<ReturnType<typeof statementSwap>, "edge" | undefined>;
    expect(doc.slice(swap.b.from, swap.b.to)).toBe("  a: 1,");
    // (properties sharing a line: their statement moves)
    const inline = statementSwap(s, doc.indexOf("d: 2"), -1) as { a: { from: number; to: number } };
    expect(doc.slice(inline.a.from, inline.a.to)).toBe("const p = { c: 1, d: 2 };");
  });
});

describe("move statement: JSX children and the ends of a list", () => {
  test("a multi-line JSX child moves whole", () => {
    const doc = "const e = (\n  <main>\n    <h1>Hi</h1>\n    <Suspense fallback={null}>\n      <List />\n    </Suspense>\n  </main>\n);\n";
    const s = make(doc);
    const swap = statementSwap(s, doc.indexOf("<Suspense") + 2, -1) as { a: { from: number; to: number }; b: { from: number; to: number } };
    expect(doc.slice(swap.a.from, swap.a.to)).toBe("    <Suspense fallback={null}>\n      <List />\n    </Suspense>");
    expect(doc.slice(swap.b.from, swap.b.to)).toBe("    <h1>Hi</h1>");
    // the first child up, the last property down: stays put
    expect(statementSwap(s, doc.indexOf("<h1") + 1, -1)).toBe("edge");
  });
  test("the last property down, a CSS declaration up out of its rule: stays put", () => {
    const doc = "const o = {\n  a: 1,\n};\n";
    expect(statementSwap(make(doc), doc.indexOf("a: 1"), 1)).toBe("edge");
    const cssDoc = ".a {\n  color: red;\n  margin: 0;\n}\n";
    const st = EditorState.create({ doc: cssDoc, extensions: css() });
    ensureSyntaxTree(st, cssDoc.length, 5000);
    expect(statementSwap(st, cssDoc.indexOf("color"), -1)).toBe("edge");
    const down = statementSwap(st, cssDoc.indexOf("color"), 1) as { b: { from: number; to: number } };
    expect(cssDoc.slice(down.b.from, down.b.to)).toBe("  margin: 0;");
  });
});

describe("previous / next method", () => {
  test("functions, arrow consts, methods; an export's line", () => {
    const doc = "import x from 'x';\nexport function A() {}\nconst b = () => 1;\nclass C {\n  m() {}\n}\nconst n = 1;\n";
    const starts = declarationStarts(make(doc)).map((p) => doc.slice(p, p + 12));
    expect(starts).toEqual(["export funct", "const b = ()", "class C {\n  ", "m() {}\n}\ncon"]);
  });
});

test("move statement: a one-line object's property moves its statement (here: stays, the first in its block)", () => {
  const doc = "function f() {\n  const o = { a: 1, b: 2 };\n  g();\n}\n";
  const s = make(doc);
  expect(statementSwap(s, doc.indexOf("b: 2"), -1)).toBe("edge");
  const down = statementSwap(s, doc.indexOf("b: 2"), 1) as { b: { from: number; to: number } };
  expect(doc.slice(down.b.from, down.b.to)).toBe("  g();");
});

test("statement moves keep list commas in place and preserve trailing comments in both directions", () => {
  for (const [open, a, b, close] of [["{", "a: 1", "b: 2", "}"], ["[", "one(\n    1\n  )", "two()", "]"]] as const) {
    for (const trailing of ["", ","]) {
      const before = `const value = ${open}\n  ${a}, // first\n  ${b}${trailing} // second\n${close};`;
      const after = `const value = ${open}\n  ${b}, // second\n  ${a}${trailing} // first\n${close};`;
      for (const dir of [-1, 1] as const) {
        let state = make(before);
        state = state.update({ selection: { anchor: before.indexOf(dir === 1 ? a : b) } }).state;
        moveStatement(dir)({ state, dispatch: (spec: Parameters<EditorState["update"]>[0]) => { state = state.update(spec).state; } } as unknown as import("@codemirror/view").EditorView);
        expect(state.doc.toString()).toBe(after);
        ensureSyntaxTree(state, after.length, 5000);
        expect(syntaxTree(state).toString()).not.toContain("⚠");
      }
    }
  }
});
