import { afterAll, expect, test } from "bun:test";
import { PANE, readPane, savePane } from "../src/lib/loopPane.ts";

/* The flow editor's right panel (the drag itself: e2e/messageRow.ts). */

const store = new Map<string, string>();
const g = globalThis as Record<string, unknown>;
const saved = { localStorage: g.localStorage };
afterAll(() => Object.assign(g, saved));
g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };

test("IDE-126 the width it was dragged to is there the next time; its first width isn't kept", () => {
  expect(readPane()).toBe(PANE.defaultWidth);
  savePane(470);
  expect(readPane()).toBe(470);
  savePane(PANE.defaultWidth);
  expect(readPane()).toBe(PANE.defaultWidth);
  expect(store.size).toBe(0);
});
