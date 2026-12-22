import { describe, expect, test } from "bun:test";
import type { HookUsage, LiveHook, LiveValue } from "@pervidere/schema";
import { childrenOf, fieldFor, hiddenCount, initialText, isWhole, labelHooks, parseField, preview, toPlain } from "../src/lib/liveValues.ts";
import { rendersByNode } from "../src/lib/previewDebug.ts";

const s = (v: string): LiveValue => ({ t: "string", v });
const n = (v: number): LiveValue => ({ t: "number", v });
const obj = (entries: [string, LiveValue][], extra: Partial<Extract<LiveValue, { t: "object" }>> = {}): LiveValue => ({ t: "object", entries, ...extra });
const use = (hook: string, assignedTo?: string): HookUsage => ({ hook, args: [], assignedTo, loc: { line: 1, col: 0 } });
const hook = (kind: LiveHook["kind"], index: number, value: LiveValue = n(0)): LiveHook => ({ kind, index, value });

describe("live values: previews", () => {
  test("one line as DevTools writes it", () => {
    expect(preview(s("Ada"))).toBe('"Ada"');
    expect(preview(obj([["id", n(1)], ["name", s("Ada")], ["tags", { t: "array", len: 2, items: [s("a"), s("b")] }], ["x", n(2)]]))).toBe('{id: 1, name: "Ada", tags: Array(2), …}');
    expect(preview({ t: "function", name: "onSelect" })).toBe("ƒ onSelect");
    expect(preview({ t: "element", name: "Badge" })).toBe("<Badge />");
    expect(preview({ t: "more", hint: "Object(3)" })).toBe("Object(3)");
    expect(preview({ t: "string", v: "abc", cut: 900 })).toBe('"abc…"');
    expect(preview(obj([], { name: "User" }))).toBe("User {}");
  });

  test("children with their keys; what the caps left out", () => {
    const arr: LiveValue = { t: "array", len: 150, items: [n(1), n(2)] };
    expect(childrenOf(arr)?.map((c) => c.key)).toEqual([0, 1]);
    expect(hiddenCount(arr)).toBe(148);
    expect(childrenOf(obj([["a", n(1)]]))?.[0]).toMatchObject({ key: "a", label: "a" });
    expect(childrenOf(s("x"))).toBeUndefined();
  });
});

describe("live values: hook names", () => {
  test("built-in hooks named in order from what they're assigned to; useContext takes no slot", () => {
    const hooks = [hook("state", 0), hook("ref", 1), hook("memo", 2), hook("effect", 3)];
    const used = [use("useState", "[count, setCount]"), use("useContext", "theme"), use("useRef", "clicks"), use("React.useMemo", "shown"), use("useEffect")];
    expect(labelHooks(hooks, used).map((h) => [h.label, h.call])).toEqual([
      ["count", "useState"],
      ["clicks", "useRef"],
      ["shown", "useMemo"],
      ["Effect", "useEffect"],
    ]);
  });

  test("after a custom hook (its own hooks come in between) the rest go by shape", () => {
    const hooks = [hook("state", 0), hook("state", 1), hook("effect", 2), hook("ref", 3)];
    const used = [use("useState", "[open, setOpen]"), use("useFetch", "data"), use("useRef", "el")];
    expect(labelHooks(hooks, used).map((h) => h.label)).toEqual(["open", "State", "Effect", "Ref"]);
  });

  test("no scanner list: shapes only", () => {
    expect(labelHooks([hook("other", 0)]).map((h) => h.label)).toEqual(["Hook"]);
  });
});

describe("live values: the Edit props form", () => {
  test("a field per kind: enum from the type's values, readonly for functions and elements", () => {
    expect(fieldFor("tone", { name: "tone", type: "Tone", kind: "enum", values: ["info", "warn"] }, s("info"))).toMatchObject({ edit: "enum", values: ["info", "warn"] });
    expect(fieldFor("on", { name: "on", type: "boolean", kind: "boolean" }, undefined).edit).toBe("boolean");
    expect(fieldFor("onPick", { name: "onPick", type: "() => void", kind: "function" }, { t: "function", name: "x" })).toMatchObject({ edit: "readOnly", why: "Functions are written in code" });
    expect(fieldFor("children", undefined, { t: "element", name: "B" }).edit).toBe("readOnly");
    // unknown to the checker: by its value
    expect(fieldFor("n", undefined, n(3)).edit).toBe("number");
    expect(fieldFor("u", undefined, obj([["id", n(1)]])).edit).toBe("json");
    // cut short by the page: can't be written back
    expect(fieldFor("big", { name: "big", type: "Item[]", kind: "array" }, { t: "array", len: 500, items: [n(1)] })).toMatchObject({ edit: "readOnly", why: "Too big to edit here" });
  });

  test("starting text and parsing back, with checks", () => {
    const user = fieldFor("user", { name: "user", type: "User", kind: "object" }, undefined);
    const v = obj([["id", n(1)], ["tags", { t: "array", len: 1, items: [s("a")] }]]);
    expect(isWhole(v)).toBe(true);
    expect(JSON.parse(initialText(user, v))).toEqual({ id: 1, tags: ["a"] });
    expect(parseField(user, '{"id": 2}')).toEqual({ value: { id: 2 } });
    expect(parseField(user, "[1]")).toEqual({ error: "user: expected an object" });
    expect("error" in parseField(user, "{id: 2}")).toBe(true);
    const num = fieldFor("rank", { name: "rank", type: "number", kind: "number" }, n(10));
    expect(initialText(num, n(10))).toBe("10");
    expect(parseField(num, "abc")).toEqual({ error: "Not a number" });
    expect(parseField(num, "")).toEqual({ error: "Required" });
    const opt = fieldFor("size", { name: "size", type: "number", optional: true, kind: "number" }, undefined);
    expect(parseField(opt, "")).toEqual({ unset: true });
    const tone = fieldFor("tone", { name: "tone", type: "Tone", kind: "enum", values: ["info", "warn"] }, s("info"));
    expect(initialText(tone, s("info"))).toBe('"info"');
    expect(parseField(tone, '"warn"')).toEqual({ value: "warn" });
    expect(parseField(tone, '"nope"')).toEqual({ error: 'One of "info", "warn"' });
    const tags = fieldFor("tags", { name: "tags", type: "string[]", kind: "array" }, undefined);
    expect(parseField(tags, '"a"')).toEqual({ error: "tags: expected an array" });
    expect(toPlain(obj([["a", { t: "null" }]]))).toEqual({ a: null });
  });
});

test("renders add up per element over its instances", () => {
  const counts = new Map([[1, 3], [2, 2], [3, 5]]);
  const matched = new Map([[1, "a"], [2, "a"], [3, "b"]]);
  expect(rendersByNode(counts, matched)).toEqual({ a: 5, b: 5 });
});

describe("live values: iteration 1", () => {
  test("JSON checked against the type's properties: wrong kinds, unknown and missing keys, items", async () => {
    const { checkShape } = await import("../src/lib/liveValues.ts");
    const user = { name: "user", type: "User", kind: "object" as const, fields: [
      { name: "id", type: "number", kind: "number" as const },
      { name: "nick", type: "string", optional: true, kind: "string" as const },
      { name: "tags", type: "string[]", kind: "array" as const, fields: [{ name: "[]", type: "string", kind: "string" as const }] },
    ] };
    expect(checkShape(user, { id: 1, tags: [] }, "user")).toBeUndefined();
    expect(checkShape(user, { id: "x", tags: [] }, "user")).toBe("user.id: expected a number");
    expect(checkShape(user, { id: 1, tags: [], nome: 5 }, "user")).toBe("user.nome: not in User");
    expect(checkShape(user, { tags: [] }, "user")).toBe("user.id: required (number)");
    expect(checkShape(user, { id: 1, tags: ["a", 2] }, "user")).toBe("user.tags[1]: expected a string");
    const f = fieldFor("user", user, undefined);
    expect(parseField(f, '{"id": "x", "tags": []}')).toEqual({ error: "user.id: expected a number" });
  });

  test("why it rendered: props, named state, context, else the parent", async () => {
    const { renderReasons } = await import("../src/lib/liveValues.ts");
    const hooks = [{ hook: hook("state", 0), label: "open" }];
    expect(renderReasons({ id: 1, renders: 1 }, hooks)).toBeUndefined();
    expect(renderReasons({ id: 1, renders: 3, changed: ["rank"], changedHooks: [0] }, hooks)).toBe("prop rank changed; state open changed");
    expect(renderReasons({ id: 1, renders: 3, contextChanged: true }, [])).toBe("a context it reads changed");
    expect(renderReasons({ id: 1, renders: 3 }, [])).toBe("its parent rendered (no prop or state of its own changed)");
  });

  test("copy: JSON for whole values, the text of a string, a path as code", async () => {
    const { copyText, pathText } = await import("../src/lib/liveValues.ts");
    expect(copyText(obj([["a", n(1)]]))).toBe('{\n  "a": 1\n}');
    expect(copyText(s("hi"))).toBe("hi");
    expect(copyText({ t: "function", name: "f" })).toBe("ƒ f");
    expect(pathText({ section: "props", keys: ["user", "tags", 0, "a-b"] })).toBe('props.user.tags[0]["a-b"]');
  });

  test("render tallies compare by value", async () => {
    const { sameCounts } = await import("../src/lib/previewDebug.ts");
    expect(sameCounts({ a: 1 }, { a: 1 })).toBe(true);
    expect(sameCounts({ a: 1 }, { a: 2 })).toBe(false);
    expect(sameCounts({ a: 1 }, { a: 1, b: 1 })).toBe(false);
  });
});
