import { expect, test } from "bun:test";
import type { GraphNode } from "@pervidere/schema";
import type { CallRow } from "../src/graph/callTree.ts";
import { type Bit, declaredLine, gutterDigits, isClass, ownerKind, paramBits, rowLine, urlBits } from "../src/lib/callCode.ts";
import { callToolsMenuEntries } from "../src/lib/fileViewMenus.ts";

const text = (bits: Bit[]) => bits.map((b) => b.t).join("");
const kinds = (bits: Bit[]) => bits.filter((b) => b.t.trim() && b.k !== "punct").map((b) => `${b.k} ${b.t}`);
const node = (over: Partial<GraphNode>) => ({ id: "a.ts#x", kind: "function", name: "x", filePath: "a.ts", loc: { line: 7, col: 1 }, ...over }) as GraphNode;
const el = (line?: number): CallRow => ({ kind: "el", id: "a.ts#x", via: "call", kids: [], ...(line ? { site: { from: "a.ts#y", line } } : {}) });

test("a parameter: its name, or a pattern with its defaults, each piece in its colour", () => {
  expect(kinds(paramBits("id"))).toEqual(["param id"]);
  const pattern = paramBits("{\n  token,\n  withoutAuthorization = false,\n}");
  expect(text(pattern)).toBe("{ token, withoutAuthorization = false }");
  expect(kinds(pattern)).toEqual(["param token", "param withoutAuthorization", "op =", "const false"]);
  expect(kinds(paramBits("{ size: s = 10, name = 'a, b', at = now(), ...rest }"))).toEqual(["prop size", "param s", "op =", "num 10", "param name", "op =", "str 'a, b'", "param at", "op =", "fn now", "op ...", "param rest"]);
  // an object as a default is a value, to its end
  expect(kinds(paramBits("{ a = { b: c, d }, e }"))).toEqual(["param a", "op =", "prop b", "var c", "var d", "param e"]);
});

test("a request's address: its filled in parts apart from the text", () => {
  expect(urlBits("/users/{id}/posts").map((b) => `${b.k} ${b.t}`)).toEqual(["str /users/", "op {", "param id", "op }", "str /posts"]);
  expect(text(urlBits("{API_URL}/a{b}"))).toBe("{API_URL}/a{b}");
});

test("what's before the dot, and what is a class", () => {
  expect(["UserService", "logger", "API", "A"].map(ownerKind)).toEqual(["type", "global", "global", "type"]);
  expect(isClass(node({ extends: ["Error"] }))).toBe(true);
  expect(isClass(node({ functions: [{ name: "constructor", isAsync: false, params: [], loc: { line: 8, col: 3 } }] }))).toBe(true);
  expect(isClass(node({ functions: [{ name: "inner", isAsync: false, params: [], loc: { line: 8, col: 3 } }] }))).toBe(false);
});

test("IDE-80 the gutter has the call's own line, the comment the line where what's called is written", () => {
  expect(rowLine(el(1789))).toBe(1789);
  const service = node({ functions: [{ name: "find", isAsync: false, params: [], loc: { line: 31, col: 3 } }] });
  expect([declaredLine(service, "find"), declaredLine(service), declaredLine(service, "gone")]).toEqual([31, 7, 7]);
});

test("LOOK-R12 the call tree's line numbers are as wide as the longest one, whatever is folded", () => {
  expect(gutterDigits([])).toBe(2);
  expect(gutterDigits([el(7), el(42), el(175)])).toBe(3);
  expect(gutterDigits([el(7), el(1789), el()])).toBe(4);
  // a request may go on into a backend, whose lines come when it's opened
  expect(gutterDigits([el(7), { kind: "api", owner: "a.ts#y", call: { method: "GET", path: "/a", line: 3, via: "fetch" } } as CallRow])).toBe(4);
});

test("IDE-81 the call tree starts again at a row or a caller, and leads back to the file", async () => {
  // (in the browser: e2e/callTree.ts, e2e/coverageLens.ts)
  const view = await Bun.file(new URL("../src/components/views/CallTreeView.tsx", import.meta.url)).text();
  // `setRoot` moves only a tree without a file: whatever the user presses goes through `startAt`
  expect(view.match(/on(?:Click|DoubleClick|Select)[=:] ?\{?\(\) => setRoot\(/g)).toBeNull();
  expect(view.match(/\bstartAt\((?:id|c|row\.id)\)/g)).toHaveLength(4);
  let back = 0;
  const [first] = callToolsMenuEntries({ back: { file: "src/a.ts", go: () => back++ }, dir: "callers", onExpand: () => {}, onCollapse: () => {}, onFilter: () => {} });
  if (first?.type === "item") first.onSelect?.();
  expect([first?.type === "item" && first.label, back]).toEqual(["Back to a.ts", 1]);
});

test("the switch's right-click menu: both directions, then the folds and the filter", () => {
  const picked: string[] = [];
  const entries = (dir: "callees" | "callers", file = false) => callToolsMenuEntries({ dir, onDirection: file ? undefined : (d) => picked.push(d), onExpand: () => picked.push("expand"), onCollapse: () => picked.push("collapse"), onFilter: () => picked.push("filter") });
  const seen = (es: ReturnType<typeof entries>) => es.map((e) => (e.type === "item" ? `${e.label}${e.disabled ? " (off)" : ""}` : "|"));
  expect(seen(entries("callees"))).toEqual(["Callees ✓", "Callers", "|", "Expand all", "Collapse all", "|", "Filter…"]);
  expect(seen(entries("callers"))).toEqual(["Callees", "Callers ✓", "|", "Expand all (off)", "Collapse all (off)", "|", "Filter…"]);
  const away = callToolsMenuEntries({ back: { file: "src/a.ts", go: () => picked.push("back") }, dir: "callers", onExpand: () => {}, onCollapse: () => {}, onFilter: () => {} });
  expect(seen(away).slice(0, 3)).toEqual(["Back to a.ts", "|", "Callees (off)"]);
  for (const e of entries("callees")) if (e.type === "item") e.onSelect?.();
  expect(picked).toEqual(["callees", "callers", "expand", "collapse", "filter"]);
});
