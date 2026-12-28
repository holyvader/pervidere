import { describe, expect, test } from "bun:test";
import { javascript } from "@codemirror/lang-javascript";
import { HighlightStyle } from "@codemirror/language";
import { Text } from "@codemirror/state";
import { highlightCode, tags as t } from "@lezer/highlight";
import { highlightClasses, highlightClassesCss, STRUCTURE_CLASSES, structureCss } from "../src/lib/codeHighlight.ts";
import { semanticDecorations } from "../src/lib/codeMirror.ts";
import { structureMarks } from "../src/lib/codeStructure.ts";

const SRC = `export type Person<T> = { first: string; age: number };
const MAX = 2;
const Utils = {
  initials(first: string, { last }: Person<string>): string {
    if (!first || last === null) return "";
    return first.slice(0, 1) + this.x;
  },
  key: true,
};
export const make = <U,>(unpack: (v: U) => U) => ({});
class C { run(p = 1, ...rest: number[]) {} }`;

const tree = javascript({ typescript: true }).language.parser.parse(SRC);
const marks = () => structureMarks(tree).map((m) => `${m.kind}:${SRC.slice(m.from, m.to)}`);

/** Each run of the source with its `pv-hl-*` class. */
function classes(): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  let pos = 0;
  highlightCode(
    SRC,
    tree,
    highlightClasses,
    (text, cls) => {
      if (cls && text.trim()) for (const c of cls.split(" ")) (out.get(c) ?? out.set(c, new Set()).get(c)!).add(text.trim());
      pos += text.length;
    },
    () => pos++,
  );
  return out;
}

describe("richer code colours", () => {
  test("the parser's own groups: true / null / this apart from keywords, operators apart from punctuation, numbers and functions their own", () => {
    const c = classes();
    expect([...c.get("pv-hl-constant")!]).toEqual(expect.arrayContaining(["null", "this", "true"]));
    expect(c.get("pv-hl-keyword")!.has("null")).toBe(false);
    expect([...c.get("pv-hl-operator")!]).toEqual(expect.arrayContaining(["=", "!", "||", "===", "+", "=>"]));
    expect(c.get("pv-hl-operator")!.has(".")).toBe(false);
    expect(c.get("pv-hl-punct")!.has(".")).toBe(true);
    expect([...c.get("pv-hl-number")!]).toEqual(expect.arrayContaining(["2", "0", "1"]));
    expect(c.get("pv-hl-function")!.has("slice")).toBe(true);
    // each group reads its own theme token
    for (const k of ["function", "property", "number", "constant", "operator"]) expect(highlightClassesCss).toContain(`--chakra-colors-syntax-${k}`);
    // HighlightStyle accepts the groups (tags are valid)
    expect(() => HighlightStyle.define([{ tag: t.operator, color: "red" }])).not.toThrow();
  });

  test("what the tags can't tell: method and arrow-function definitions, parameters (patterns too), type parameters", () => {
    expect(marks()).toEqual(
      expect.arrayContaining(["tparam:T", "def:initials", "param:first", "param:last", "def:make", "tparam:U", "param:unpack", "param:v", "def:run", "param:p", "param:rest"]),
    );
    // a key with a value is a property, a module constant isn't a definition, a call isn't either
    expect(marks()).not.toContain("def:key");
    expect(marks()).not.toContain("def:Utils");
    expect(marks()).not.toContain("def:MAX");
    expect(marks().filter((m) => m === "param:first")).toHaveLength(1);
    // a range: only what touches it
    const from = SRC.indexOf("export const make");
    expect(structureMarks(tree, from, SRC.length).every((m) => m.to > from)).toBe(true);
  });

  test("a member's name in quotes is a key, as in JSON; its value and any other string stay strings", () => {
    const src = `const w = { 'a.b': 'S', "c": 1, ['d']: 2, 'm'() {}, e: 'x' };
const { 'q': r } = w;
type T = { 'k': 'v'; 'z'?: 1; 'i'(): void };
class A { 'f' = 'g'; 'n'() {} }
const y = w ? 'yes' : 'no';`;
    const got = structureMarks(javascript({ typescript: true }).language.parser.parse(src)).map((m) => `${m.kind}:${src.slice(m.from, m.to)}`);
    expect(got.filter((m) => m.startsWith("key"))).toEqual(["key:'a.b'", 'key:"c"', "key:'q'", "key:'k'", "key:'z'", "key:'i'", "key:'f'"]);
    expect(got.filter((m) => m.startsWith("def"))).toEqual(["def:'m'", "def:'n'"]);
    expect(structureCss).toContain("var(--pv-ed-property, var(--chakra-colors-syntax-property");
  });

  test("their CSS: colour and face from the language's pick, else the theme's token, over any tag span inside", () => {
    expect(Object.keys(STRUCTURE_CLASSES).sort()).toEqual(["def", "global", "key", "param", "tparam"]);
    expect(structureCss).toContain(".pv-sx-param, .pv-sx-param span {");
    expect(structureCss).toContain("var(--pv-ed-parameter, var(--chakra-colors-syntax-parameter");
    expect(structureCss).toContain("var(--pv-ed-global, var(--chakra-colors-syntax-global");
    expect(STRUCTURE_CLASSES.def).toContain("var(--pv-ed-function-weight, 700)");
    expect(highlightClassesCss).toContain(structureCss);
  });

  test("the checker's tokens become marks on the text; ones past a line's end or the text's are left out", () => {
    const doc = Text.of(["const a = 1;", "f(a, b);"]);
    const set = semanticDecorations(doc, [
      { line: 1, col: 6, len: 1, kind: "global" },
      { line: 2, col: 2, len: 1, kind: "param" },
      { line: 2, col: 20, len: 3, kind: "param" },
      { line: 9, col: 0, len: 1, kind: "tparam" },
    ]);
    const got: string[] = [];
    set.between(0, doc.length, (from, to, d) => {
      got.push(`${d.spec.class}:${doc.sliceString(from, to)}`);
    });
    expect(got).toEqual(["pv-sx-global:a", "pv-sx-param:a"]);
  });
});
