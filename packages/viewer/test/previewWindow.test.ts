import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import { moveOutEntries, previewOutEntries } from "../src/lib/previewWindowMenu.tsx";
import { bringPreviewBack, canMovePreview, movePreviewOut, PREVIEW_NAME, PREVIEW_PAGE, previewWindow } from "../src/lib/previewWindow.ts";
import { previewShown, useExplorer } from "../src/store.ts";

/* The live preview's own window: the state on both sides of a move (the real windows: desktop e2e/previewWindow.ts). */

const values = (es: MenuEntry[]) => es.map((e) => ("value" in e ? e.value : undefined));

test("only the desktop app has it, and its menus say so", () => {
  expect(canMovePreview("Mozilla/5.0 Chrome/150.0 Electron/45.7.0 Safari/537.36")).toBe(true);
  expect(canMovePreview("Mozilla/5.0 Chrome/150.0 Safari/537.36")).toBe(false);
  expect(values(moveOutEntries(true))).toEqual(["move-out"]);
  expect(moveOutEntries(false)).toEqual([]);
  expect(values(previewOutEntries())).toEqual(["show-window", "bring-back"]);
});

describe("moving out and back", () => {
  const g = globalThis as Record<string, unknown>;
  const kept = ["window", "document", "navigator", "MutationObserver"].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);
  const state = useExplorer.getState();
  let opened: string[][] = [];
  let heard: Record<string, () => void> = {};
  let closed = 0;
  const el = () => ({ attributes: [], hasAttribute: () => false, getAttribute: () => null, setAttribute: () => {}, removeAttribute: () => {} });
  const child = () => ({
    closed: false,
    location: { pathname: PREVIEW_PAGE },
    document: { readyState: "complete", documentElement: el(), head: { prepend: () => {} }, hasFocus: () => true },
    addEventListener: (k: string, f: () => void) => (heard[k] = f),
    close: () => closed++,
  });
  const put = (k: string, value: unknown) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  beforeEach(() => {
    opened = [];
    heard = {};
    closed = 0;
    put("navigator", { userAgent: "x Electron/45" });
    put("document", { documentElement: el(), head: { querySelectorAll: () => [] } });
    put("MutationObserver", class { observe() {} disconnect() {} });
    put("window", { open: (...a: string[]) => (opened.push(a), child()) });
    useExplorer.setState({ snapshot: { rootDir: "/p", nodes: {} } as never, previewOut: false, panels: { diagram: false, preview: true }, area: "preview" });
  });
  afterEach(() => {
    bringPreviewBack();
    for (const [k, d] of kept) if (d) Object.defineProperty(globalThis, k, d); else delete g[k];
    useExplorer.setState(state, true);
  });
  const at = () => useExplorer.getState();

  test("IDE-23 out: the dock is free and the preview still counts as shown; closing its window brings it back", async () => {
    await movePreviewOut();
    expect(opened[0]!.slice(0, 2)).toEqual([PREVIEW_PAGE, PREVIEW_NAME]);
    expect([at().previewOut, at().panels.preview, at().area, previewShown(at())]).toEqual([true, false, "editor", true]);
    expect(previewWindow()).toBeDefined();
    heard.pagehide!();
    expect([at().previewOut, at().panels.preview]).toEqual([false, true]);
    expect(previewWindow()).toBeUndefined();
  });

  test("showing it again raises its window, never opens a second", async () => {
    const was = at().previewRaise;
    await movePreviewOut();
    await movePreviewOut();
    at().setPanel("preview");
    at().setPanel("preview", true);
    at().setPanel("preview", false);
    expect(opened).toHaveLength(1);
    expect(at().previewRaise - was).toBe(3);
    expect(at().previewOut).toBe(true);
  });

  test("IDE-23 Bring back closes the window and docks it", async () => {
    await movePreviewOut();
    bringPreviewBack();
    expect(closed).toBe(1);
    expect([at().previewOut, at().panels.preview]).toEqual([false, true]);
  });
});
