import { describe, expect, test } from "bun:test";
import * as preview from "../previewWindow.cjs";
import { PREVIEW_NAME, PREVIEW_PAGE } from "../../viewer/src/lib/previewWindow.ts";

/* The live preview's own window: which window may open, and where. */

const APP = "http://127.0.0.1:4100";
const asked = (over: object = {}) => ({ url: APP + preview.PAGE, frameName: preview.NAME, referrer: { url: `${APP}/` }, ...over });

test("the page and the shell mean the same window", () => {
  expect([preview.PAGE, preview.NAME]).toEqual([PREVIEW_PAGE, PREVIEW_NAME]);
});

test("DESK-3 only the live preview's window opens, only for the app itself, and only once", () => {
  expect(preview.isPreviewWindow(asked(), APP, false)).toBe(true);
  expect(preview.isPreviewWindow(asked(), APP, true)).toBe(false);
  // a previewed app, from its own origin or hiding it
  expect(preview.isPreviewWindow(asked({ referrer: { url: "http://127.0.0.1:4200/" } }), APP, false)).toBe(false);
  expect(preview.isPreviewWindow(asked({ referrer: { url: "" } }), APP, false)).toBe(false);
  expect(preview.isPreviewWindow(asked({ referrer: undefined }), APP, false)).toBe(false);
  // another page, another name, before the server is known
  for (const url of [`${APP}/`, `${APP}${preview.PAGE}?x`, "about:blank", `http://evil.test${preview.PAGE}`]) expect(preview.isPreviewWindow(asked({ url }), APP, false)).toBe(false);
  expect(preview.isPreviewWindow(asked({ frameName: "other" }), APP, false)).toBe(false);
  expect(preview.isPreviewWindow(asked(), null, false)).toBe(false);
});

describe("where it opens", () => {
  const laptop = { x: 0, y: 25, width: 1440, height: 850 };
  const monitor = { x: 1440, y: 0, width: 2560, height: 1400 };
  const on = (s: preview.Place | undefined, areas = [laptop, monitor]) => preview.placeOf(s, areas, laptop);

  test("DESK-4 where it was, on the other screen too", () => {
    const was = { x: 1700, y: 100, width: 1200, height: 900 };
    expect(on(was)).toEqual(was);
  });
  test("DESK-4 that screen is gone: in the middle of the main window's, no bigger than it", () => {
    expect(on({ x: 1700, y: 100, width: 1200, height: 900 }, [laptop])).toEqual({ x: 120, y: 25, width: 1200, height: 850 });
  });
  test("a part of it off the screen: moved wholly onto it", () => {
    expect(on({ x: -300, y: 700, width: 800, height: 600 }, [laptop])).toEqual({ x: 0, y: 275, width: 800, height: 600 });
  });
  test("the first time: in the middle; what can't be read back is the first time", () => {
    expect(on(undefined)).toEqual({ x: 170, y: 50, width: 1100, height: 800 });
    expect(preview.savedPlace("{")).toBeUndefined();
    expect(preview.savedPlace('{"x":1,"y":2,"width":"3","height":4}')).toBeUndefined();
    expect(preview.savedPlace('{"x":1.4,"y":2,"width":300,"height":400}')).toEqual({ x: 1, y: 2, width: 300, height: 400 });
  });
});

test("⌘W closes it (Ctrl+W off the Mac), nothing else", () => {
  const key = (over: object) => ({ type: "keyDown", key: "w", ...over });
  expect(preview.isCloseKey(key({ meta: true }), "darwin")).toBe(true);
  expect(preview.isCloseKey(key({ control: true }), "darwin")).toBe(false);
  expect(preview.isCloseKey(key({ control: true }), "linux")).toBe(true);
  expect(preview.isCloseKey(key({ meta: true, shift: true }), "darwin")).toBe(false);
});
