import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as bar from "../titleBar.cjs";

/* The Mac's window buttons in the app's own bar: how the windows are made, and what the page is told. */

const css = readFileSync(join(import.meta.dir, "../../viewer/src/components/titleBar.css"), "utf8");
const toolbar = readFileSync(join(import.meta.dir, "../../viewer/src/components/Toolbar.tsx"), "utf8");

test("DESK-7 on a Mac the windows have no title bar of the system's, and the buttons are in the middle of the app's", () => {
  expect(bar.titleBarOptions("app", "darwin")).toEqual({ titleBarStyle: "hidden", trafficLightPosition: { x: 12, y: 12 } });
  expect(bar.titleBarOptions("preview", "darwin")).toEqual({ titleBarStyle: "hidden", trafficLightPosition: { x: 12, y: 9 } });
  for (const os of ["linux", "win32"]) expect(bar.titleBarOptions("app", os)).toEqual({});
});

test("DESK-7 the page's bars are as high as the shell thinks", () => {
  expect(toolbar).toContain(`h="${bar.BAR.app}px" data-topbar=""`);
  expect(css).toContain(`height: ${bar.BAR.app}px; pointer-events: none`);
  expect(css).toContain(`body[${bar.MARK}="preview"]::before { height: ${bar.BAR.preview}px; }`);
  expect(css).toContain(`.pv-preview-window { top: ${bar.BAR.preview}px; }`);
});

/** A window that keeps what its page was told. */
function fake(url: string) {
  const told: string[] = [];
  const on = new Map<string, () => void>();
  const state = { url, full: false };
  const win = {
    isDestroyed: () => false,
    isFullScreen: () => state.full,
    on: (e: string, f: () => void) => on.set(e, f),
    webContents: { getURL: () => state.url, on: (e: string, f: () => void) => on.set(e, f), executeJavaScript: (s: string) => (told.push(s), Promise.resolve()) },
  };
  return { win, told, state, fire: (e: string) => on.get(e)?.() };
}
const ours = (url: string) => url.startsWith("http://127.0.0.1:4100/");

test("DESK-7 the bar gives the buttons their room, and takes it back in full screen", () => {
  const w = fake("http://127.0.0.1:4100/");
  bar.followTitleBar(w.win, "app", "darwin", ours);
  w.fire("dom-ready");
  w.state.full = true;
  w.fire("enter-full-screen");
  w.state.full = false;
  w.fire("leave-full-screen");
  expect(w.told).toEqual([bar.markScript("app", true), bar.markScript("app", false), bar.markScript("app", true)]);
});

test("only the app's own pages are told, and only on a Mac", () => {
  const other = fake("https://claude.ai/");
  bar.followTitleBar(other.win, "app", "darwin", ours);
  other.fire("dom-ready");
  const linux = fake("http://127.0.0.1:4100/");
  bar.followTitleBar(linux.win, "app", "linux", ours);
  linux.fire("dom-ready");
  expect([...other.told, ...linux.told]).toEqual([]);
});
