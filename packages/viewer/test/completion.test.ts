import { describe, expect, test } from "bun:test";
import { EditorState, Text } from "@codemirror/state";
import { javascript } from "@codemirror/lang-javascript";
import { ensureSyntaxTree } from "@codemirror/language";
import { matchName, rankCompletions } from "@pervidere/schema/match";
import { attributeValue, importChange, shortSource, toOptions } from "../src/lib/completion.ts";
import { stringAt, toDiagnostics } from "../src/lib/codeMirror.ts";

const apply = (src: string, name: string, mod: string, typeOnly = false, asDefault = false) => {
  const doc = Text.of(src.split("\n"));
  const c = importChange(doc, name, mod, typeOnly, asDefault) as { from: number; insert: string } | undefined;
  return c ? src.slice(0, c.from) + c.insert + src.slice(c.from) : undefined;
};

describe("completion matching", () => {
  test("prefix, camel humps, a hump inside, the word inside; never scattered letters", () => {
    expect(matchName("use", "useState")).toEqual({ tier: 0, ranges: [0, 3] });
    expect(matchName("uSH", "useSelectionHistory")).toEqual({ tier: 1, ranges: [0, 1, 3, 4, 12, 13] });
    expect(matchName("useSH", "useSelectionHistory")?.tier).toBe(1);
    expect(matchName("History", "useSelectionHistory")).toEqual({ tier: 2, ranges: [12, 19] });
    expect(matchName("lection", "useSelectionHistory")?.tier).toBe(3);
    expect(matchName("test", "DOMTokenList")).toBeUndefined();
    expect(matchName("test", "AuthenticatorAttestationResponse")?.tier).toBe(3);
    expect(matchName("", "anything")).toEqual({ tier: 0, ranges: [] });
  });

  test("ranked: in scope (yours, then libraries), then imports (yours, then libraries), then globals; out of scope only prefix or humps unless more", () => {
    const items = [
      { label: "DOMTokenList", group: "global" as const, scope: false, sort: "15" },
      { label: "AuthenticatorAttestationResponse", group: "global" as const, scope: false, sort: "15" },
      { label: "testIds", group: "project" as const, scope: false, sort: "16" },
      { label: "latestRun", group: "project" as const, scope: true, sort: "11" },
      { label: "test", group: "library" as const, scope: false, sort: "16" },
      { label: "testUtil", group: "project" as const, scope: true, sort: "11" },
    ];
    expect(rankCompletions(items, "test", false).map((r) => r.item.label)).toEqual(["testUtil", "latestRun", "testIds", "test"]);
    // ⌃Space again: the word inside a global too
    expect(rankCompletions(items, "test", true).map((r) => r.item.label)).toContain("AuthenticatorAttestationResponse");
  });
});

test("an object's own members first; use (picks, the file) lifts any; the match still comes first", () => {
  const m = (label: string, extra: object = {}) => ({ label, group: "project" as const, scope: true, sort: "11", ...extra });
  const items = [m("id"), m("scrollTo"), m("title", { own: true }), m("dir", { own: true })];
  const order = (xs: typeof items, word = "") => rankCompletions(xs, word, false).map((r) => r.item.label);
  expect(order(items)).toEqual(["dir", "title", "id", "scrollTo"]);
  // picked twice (4 each) passes the own ones; written once only orders among equals
  expect(order(items.map((i) => (i.label === "scrollTo" ? { ...i, uses: 8 } : i.label === "id" ? { ...i, uses: 1 } : i)))).toEqual(["scrollTo", "dir", "title", "id"]);
  // a prefix beats a much-used name matched inside
  expect(order([m("tabIndex"), m("getAttribute", { uses: 40 })], "t")).toEqual(["tabIndex", "getAttribute"]);
});

describe("auto-import", () => {
  test("into the module's import, after the last import, in the file's quotes; not twice", () => {
    expect(apply(`import { a } from "react";\n\nx`, "useState", "react")).toBe(`import { a, useState } from "react";\n\nx`);
    expect(apply(`import { a, } from 'react'\nx`, "b", "react")).toBe(`import { a, b } from 'react'\nx`);
    expect(apply(`import {\n  a,\n} from "m";\nx`, "b", "m")).toBe(`import {\n  a, b\n} from "m";\nx`);
    expect(apply(`import { a } from "react";`, "a", "react")).toBeUndefined();
    expect(apply(`import x from 'y'\nimport { z } from 'w'\n\ncode`, "useLod", "./lod.ts")).toBe(`import x from 'y'\nimport { z } from 'w'\nimport { useLod } from './lod.ts'\n\ncode`);
    expect(apply(`"use client";\nconst x = 1;`, "a", "m")).toBe(`"use client";\nimport { a } from "m";\nconst x = 1;`);
  });
  test("a type: `import type`, or `type` inside a value import; a value never into `import type`", () => {
    expect(apply(`const x = 1;`, "User", "./user.ts", true)).toBe(`import type { User } from "./user.ts";\nconst x = 1;`);
    expect(apply(`import { a } from "m";\n`, "User", "m", true)).toBe(`import { a, type User } from "m";\n`);
    expect(apply(`import type { A } from "m";\n`, "b", "m")).toBe(`import type { A } from "m";\nimport { b } from "m";\n`);
  });
});

test("a long source keeps its end, in whole folders", () => {
  expect(shortSource("react")).toBe("react");
  expect(shortSource("#/features/design-docs/ui/model-tree/tree-store.ts")).toBe("…/ui/model-tree/tree-store.ts");
  expect(shortSource("#backend/app/information-sources/list-documents-in-change.ts")).toBe("…/list-documents-in-change.ts");
});

describe("string values (inside quotes)", () => {
  test("a message key matches by prefix, by its parts' humps, by parts typed with their dots", () => {
    const key = "reservationDetails.future.services.seatManager.title";
    expect(matchName("reservationDetails.fu", key)?.tier).toBe(0);
    expect(matchName("rdfs", key)?.tier).toBe(1);
    expect(matchName("res.fut.ser", key)?.tier).toBe(1);
    expect(matchName("seatManager.t", key)?.tier).toBe(2);
    expect(matchName("aria-l", "aria-label")?.tier).toBe(0);
    expect(matchName("al", "aria-label")?.tier).toBe(1);
    // a very long key: a prefix or the text inside only
    const long = `${"a".repeat(130)}.tail`;
    expect(matchName("a".repeat(10), long)?.tier).toBe(0);
    expect(matchName("tail", long)?.tier).toBe(3);
  });

  test("the caret in a string, a JSX attribute or a template: the text from the quote; never past ${ or the closing quote", () => {
    const at = (src: string) => {
      const pos = src.indexOf("|");
      const doc = src.replace("|", "");
      const state = EditorState.create({ doc, extensions: [javascript({ jsx: true, typescript: true })] });
      const node = ensureSyntaxTree(state, state.doc.length, 5000)!.resolveInner(pos, -1);
      return stringAt(state, node, pos)?.text;
    };
    expect(at('t("home.ti|tle");')).toBe("home.ti");
    expect(at('t("|");')).toBe("");
    expect(at("t('a.|');")).toBe("a.");
    expect(at("const x = <B size=\"s|\" />;")).toBe("s");
    expect(at("t(`ho|`);")).toBe("ho");
    expect(at("t(`${a}.b|`);")).toBeUndefined();
    expect(at('t("x")|;')).toBeUndefined();
    expect(at("t(a|);")).toBeUndefined();
  });

  test("values are one section, picked whole (⇥ up to the closing quote)", () => {
    const rows = toOptions([{ label: "home.title", kind: "string", group: "project", scope: true }], "home", false, "values");
    expect(rows.map((r) => [r.label, r.section && (r.section as { name: string }).name, r.value])).toEqual([["home.title", "Values", true]]);
  });
});

describe("iteration 2: paths, escaping, default imports, the matcher's worst case", () => {
  const at = (src: string) => {
    const pos = src.indexOf("|");
    const doc = src.replace("|", "");
    const state = EditorState.create({ doc, extensions: [javascript({ jsx: true, typescript: true })] });
    const r = stringAt(state, ensureSyntaxTree(state, state.doc.length, 5000)!.resolveInner(pos, -1), pos);
    return r && { text: r.text, path: r.path, from: r.from - doc.indexOf(r.quote) - 1 };
  };
  test("a module path's word is its last part", () => {
    expect(at('import { B } from "./components/Bu|";')).toEqual({ text: "Bu", path: true, from: 13 });
    expect(at('export * from "@/li|";')).toEqual({ text: "li", path: true, from: 2 });
    expect(at('const m = import("./x/|");')).toEqual({ text: "", path: true, from: 4 });
    expect(at('const m = require("re|");')).toEqual({ text: "re", path: true, from: 0 });
    expect(at('t("a/b|");')).toEqual({ text: "a/b", path: false, from: 0 });
  });
  test("a picked prop gets its value's start by its type", () => {
    expect(attributeValue('"sm" | "md"')).toBe('=""');
    expect(attributeValue("string | undefined")).toBe('=""');
    expect(attributeValue("`/${string}`")).toBe('=""');
    expect(attributeValue("boolean | undefined")).toBe("");
    expect(attributeValue("() => void")).toBe("={}");
    expect(attributeValue("number")).toBe("={}");
    expect(attributeValue(undefined)).toBe("");
    expect(attributeValue('"primary" | "ghost" | "outl…')).toBe('=""');
  });
  test("a default export imports as `import Name from`, beside named ones, not twice", () => {
    expect(apply('import { a } from "./btn";\nx', "Fancy", "./btn", false, true)).toBe('import Fancy, { a } from "./btn";\nx');
    expect(apply('import { a } from "./other";\nx', "Fancy", "./btn", false, true)).toBe('import { a } from "./other";\nimport Fancy from "./btn";\nx');
    expect(apply('import Fancy from "./btn";\nx', "Fancy", "./btn", false, true)).toBeUndefined();
  });
  test("pathological names don't blow up (memoised dead ends)", () => {
    const t0 = performance.now();
    expect(matchName("......z", ".".repeat(120))).toBeUndefined();
    expect(matchName("../../q", "../".repeat(34))).toBeUndefined();
    expect(matchName("aaaaaaaaz", "aA".repeat(31))).toBeUndefined();
    expect(performance.now() - t0).toBeLessThan(500);
  });
});

describe("round 2: JSX tags, repeated sources", () => {
  test("at a tag: components, components to import, then HTML elements", () => {
    const rows = toOptions(
      [
        { label: "div", kind: "tag", group: "library", scope: true },
        { label: "TodoList", kind: "function", group: "project", scope: true },
        { label: "Chart", kind: "function", group: "project", scope: false, import: "./Chart" },
      ],
      "",
      false,
      "tags",
    );
    expect(rows.map((r) => [r.label, (r.section as { name: string }).name])).toEqual([
      ["TodoList", "Components"],
      ["Chart", "Import a component"],
      ["div", "HTML elements"],
    ]);
  });
  test("a source the same as the row above's is marked (shown on the selected row only)", () => {
    const rows = toOptions(
      [
        { label: "a", kind: "property", group: "project", scope: true, source: "../lib/data.ts" },
        { label: "b", kind: "property", group: "project", scope: true, source: "../lib/data.ts" },
        { label: "c", kind: "property", group: "project", scope: true, source: "./x.ts" },
      ],
      "",
      false,
      "members",
    );
    expect(rows.map((r) => !!r.sameSource)).toEqual([false, true, false]);
  });
});

test("hints draw as faded / struck through; a missing name's problem offers the import", () => {
  const doc = Text.of(["import { a } from 'x';", "b;"]);
  const ds = toDiagnostics(
    doc,
    [
      { line: 1, col: 9, endLine: 1, endCol: 10, message: "'a' is declared but its value is never read.", code: 6133, tag: "unused" },
      { line: 2, col: 0, endLine: 2, endCol: 1, message: "Cannot find name 'b'.", code: 2304, severity: "error" },
    ],
    () => {},
  );
  expect(ds[0]).toMatchObject({ severity: "hint", markClass: "cm-pvUnused" });
  expect(ds[0]!.actions).toBeUndefined();
  expect(ds[1]).toMatchObject({ severity: "error" });
  expect(ds[1]!.actions?.[0]?.name).toContain("Import");
});
