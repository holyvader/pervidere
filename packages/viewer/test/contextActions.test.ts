import { describe, expect, test } from "bun:test";
import { javascript } from "@codemirror/lang-javascript";
import { ensureSyntaxTree } from "@codemirror/language";
import { type Diagnostic, setDiagnostics } from "@codemirror/lint";
import { EditorState } from "@codemirror/state";
import { localActions, removeImports, scriptIntentions, styleIntentions, unusedSpans } from "../src/lib/contextActions.ts";

const lang = javascript({ typescript: true, jsx: true });
function make(doc: string, unused: [number, number][] = []) {
  let state = EditorState.create({ doc, extensions: lang });
  ensureSyntaxTree(state, doc.length, 5000);
  const diags: Diagnostic[] = unused.map(([from, to]) => ({ from, to, severity: "hint", markClass: "cm-pvUnused", message: "unused" }));
  state = state.update(setDiagnostics(state, diags)).state;
  return state;
}
const span = (doc: string, text: string, nth = 0): [number, number] => {
  let at = -1;
  for (let i = 0; i <= nth; i++) at = doc.indexOf(text, at + 1);
  return [at, at + text.length];
};
const apply = (state: EditorState, changes: ReturnType<typeof removeImports>) => state.update({ changes }).state.doc.toString();

describe("removing unused imports", () => {
  const doc = 'import React, { useState, useEffect as uE, useMemo } from "react";\nimport { a } from "./a";\nconst x = 1;\n';
  test("one name, from the middle and the end", () => {
    let s = make(doc, [span(doc, "uE")]);
    expect(apply(s, removeImports(s, unusedSpans(s)))).toBe('import React, { useState, useMemo } from "react";\nimport { a } from "./a";\nconst x = 1;\n');
    s = make(doc, [span(doc, "useMemo")]);
    expect(apply(s, removeImports(s, unusedSpans(s)))).toBe('import React, { useState, useEffect as uE } from "react";\nimport { a } from "./a";\nconst x = 1;\n');
  });
  test("the default, all the names, the whole declaration", () => {
    let s = make(doc, [span(doc, "React")]);
    expect(apply(s, removeImports(s, unusedSpans(s)))).toBe('import { useState, useEffect as uE, useMemo } from "react";\nimport { a } from "./a";\nconst x = 1;\n');
    s = make(doc, [span(doc, "useState"), span(doc, "uE"), span(doc, "useMemo")]);
    expect(apply(s, removeImports(s, unusedSpans(s)))).toBe('import React from "react";\nimport { a } from "./a";\nconst x = 1;\n');
    s = make(doc, [span(doc, 'import { a } from "./a";')]);
    expect(apply(s, removeImports(s, unusedSpans(s)))).toBe('import React, { useState, useEffect as uE, useMemo } from "react";\nconst x = 1;\n');
  });
  test("⌥↵ on an unused import offers removing it and optimizing all", () => {
    const s = make(doc, [span(doc, "useMemo"), span(doc, "a", 3)]);
    const labels = localActions(s, span(doc, "useMemo")[0] + 2).map((a) => a.label);
    expect(labels).toContain("Remove unused import 'useMemo'");
    expect(labels).toContain("Optimize imports (remove unused)");
  });
  test("an unused variable: its statement", () => {
    const s = make(doc, [span(doc, "x")]);
    const a = localActions(s, span(doc, "x")[0]).find((x) => x.label === "Remove unused variable 'x'");
    expect(a).toBeDefined();
  });
});

describe("intentions", () => {
  const labels = (doc: string, at: string, off = 1) => scriptIntentions(make(doc), doc.indexOf(at) + off).map((i) => i.label);
  const run = (doc: string, at: string, label: string, off = 1) => {
    const s = make(doc);
    const i = scriptIntentions(s, doc.indexOf(at) + off).find((x) => x.label === label)!;
    return s.update({ changes: i.changes }).state.doc.toString();
  };
  test("quotes", () => {
    expect(run(`const s = 'it"s';`, "'it", "Replace with double-quoted string")).toBe(`const s = "it\\"s";`);
    expect(run(`const s = "a'b";`, '"a', "Replace with single-quoted string")).toBe(`const s = 'a\\'b';`);
    expect(run("const s = 'a`b';", "'a", "Convert to template literal")).toBe("const s = `a\\`b`;");
    expect(run("const s = `ab`;", "`ab", "Convert to string literal")).toBe('const s = "ab";');
    expect(labels("const s = `a${b}`;", "`a")).not.toContain("Convert to string literal");
    expect(labels('import x from "./x";', '"./')).not.toContain("Convert to template literal");
  });
  test("arrow bodies", () => {
    expect(run("const f = (a) => a + 1;", "(a)", "Add braces to arrow function body")).toBe("const f = (a) => { return a + 1; };");
    expect(run("const f = () => { return { a: 1 }; };", "()", "Remove braces from arrow function body")).toBe("const f = () => ({ a: 1 });");
    expect(run("const f = () => ({ a: 1 });", "()", "Add braces to arrow function body")).toBe("const f = () => { return { a: 1 }; };");
  });
  test("arrow braces with the caret at the body's end", () => {
    expect(labels("const f = (n) => n * 2 + 1;", "1;", 1)).toContain("Add braces to arrow function body");
  });
  test("wrap a JSX element in a fragment", () => {
    expect(run("const e = <div>hi</div>;", "<div", "Wrap with <>…</> (fragment)")).toBe("const e = <><div>hi</div></>;");
  });
  test("px ⇄ rem in a stylesheet", () => {
    const s = EditorState.create({ doc: ".a { width: 24px; }" });
    const i = styleIntentions(s, ".a { width: 2".length);
    expect(i.map((x) => x.label)).toEqual(["Convert to 1.5rem"]);
    const c = EditorState.create({ doc: ".a { color: #3b82f6; background: rgb(59, 130, 246); }" });
    expect(styleIntentions(c, ".a { color: #3".length).map((x) => x.label)).toEqual(["Convert to rgb(59 130 246)"]);
    expect(styleIntentions(c, c.doc.toString().indexOf("rgb(") + 2).map((x) => x.label)).toEqual(["Convert to #3b82f6"]);
  });
});
