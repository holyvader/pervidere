import { beforeEach, describe, expect, test } from "bun:test";
import { readSetting, writeSetting } from "../src/lib/settings.ts";

// a minimal localStorage (bun has none)
const store = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};

describe("settings", () => {
  beforeEach(() => store.clear());

  test("round-trips JSON values; unset reads the fallback", () => {
    expect(readSetting("pervidere.a", 5)).toBe(5);
    writeSetting("pervidere.a", 7);
    writeSetting("pervidere.b", ["x"]);
    writeSetting("pervidere.c", "split");
    expect(readSetting("pervidere.a", 5)).toBe(7);
    expect(readSetting("pervidere.b", [] as string[])).toEqual(["x"]);
    expect(readSetting("pervidere.c", "inline")).toBe("split");
    expect(store.get("pervidere.c")).toBe('"split"');
  });

  test("undefined removes the setting", () => {
    writeSetting("pervidere.a", 1);
    writeSetting("pervidere.a", undefined);
    expect(store.has("pervidere.a")).toBe(false);
  });

  test("values stored before (raw strings, other formats) still read", () => {
    store.set("pervidere.mode", "inline");
    store.set("pervidere.path", "/Users/me/app");
    store.set("pervidere.num", "123");
    store.set("pervidere.merge", "off");
    store.set("pervidere.flag", "true");
    expect(readSetting("pervidere.mode", "split")).toBe("inline");
    expect(readSetting("pervidere.path", "")).toBe("/Users/me/app");
    // a raw string that happens to parse as another type stays the string
    expect(readSetting("pervidere.num", "")).toBe("123");
    expect(readSetting("pervidere.merge", true, (raw) => raw !== "off")).toBe(false);
    expect(readSetting("pervidere.flag", false)).toBe(true);
  });

  test("a value of another type falls back", () => {
    store.set("pervidere.width", '"wide"');
    store.set("pervidere.bad", "{oops");
    expect(readSetting("pervidere.width", 300)).toBe(300);
    expect(readSetting("pervidere.bad", 1)).toBe(1);
    // null fallback: any stored JSON
    store.set("pervidere.diagram", '{"visible":[]}');
    expect(readSetting<{ visible: string[] } | null>("pervidere.diagram", null)).toEqual({ visible: [] });
  });
});
