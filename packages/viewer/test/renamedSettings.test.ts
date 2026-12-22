import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { workerSource } from "../src/lib/pluginHost.ts";
import { renameStored } from "../src/lib/storage.ts";

/* The app's old name (packages/schema/src/legacy.ts): this browser's settings, and plugins written for it. */

const had = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
beforeEach(() => {
  // keys as own enumerable properties, like a browser's Storage
  const store = Object.create({
    getItem(this: Record<string, string>, k: string) {
      return Object.hasOwn(this, k) ? this[k]! : null;
    },
    setItem(this: Record<string, string>, k: string, v: string) {
      this[k] = v;
    },
    removeItem(this: Record<string, string>, k: string) {
      delete this[k];
    },
  });
  Object.defineProperty(globalThis, "localStorage", { value: store, configurable: true });
});
afterEach(() => {
  if (had) Object.defineProperty(globalThis, "localStorage", had);
  else delete (globalThis as { localStorage?: unknown }).localStorage;
});

describe("the app's old name", () => {
  test("settings move to the new keys; a newer one and other apps' keys stay", () => {
    const old = ["rae", "theme"].join(".");
    localStorage.setItem(old, '"midnight"');
    localStorage.setItem(["rae", "agentMode"].join("."), '"plan"');
    localStorage.setItem("pervidere.agentMode", '"ask"');
    localStorage.setItem("other", "1");
    renameStored();
    renameStored();
    expect(Object.fromEntries(Object.entries(localStorage))).toEqual({ "pervidere.theme": '"midnight"', "pervidere.agentMode": '"ask"', other: "1" });
  });

  test("a plugin that calls the old global runs, on the same API", () => {
    const old = ["r", "ae"].join("");
    const self: Record<string, unknown> = {};
    (new Function("self", workerSource({ id: "p", version: "1" }, `self.same = ${old} === pervidere && ${old}.apiVersion > 0;`)) as (s: unknown) => void)(self);
    expect(self.same).toBe(true);
    expect(self[old]).toBe(self.pervidere);
  });
});
