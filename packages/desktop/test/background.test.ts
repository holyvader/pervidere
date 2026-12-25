import { describe, expect, test } from "bun:test";
import * as background from "../background.cjs";
import { sanitizeState, type BackgroundState } from "../menu.cjs";

/* Flows with the window closed: what closing does, the question, the menu bar icon's menu. */

const bg = (over: Partial<BackgroundState> = {}): BackgroundState => ({ on: 2, close: "ask", raise: 0, project: "shop", ...over });

describe("closing the window", () => {
  const close = (over: Partial<BackgroundState> | undefined, o: { leaving?: boolean; updating?: boolean } = {}) => background.onClose({ leaving: false, updating: false, ...o, ...(over ? { bg: bg(over) } : {}) });
  test("DESK-1 it hides only when a flow is on or runs, and you want that; asks until you said", () => {
    expect(close({})).toBe("ask");
    expect(close({ close: "keep" })).toBe("hide");
    expect(close({ close: "quit" })).toBe("close");
    expect(close({ on: 0, close: "keep" })).toBe("close");
    expect(close({ on: 0, running: "fix", close: "keep" })).toBe("hide");
    expect(close(undefined)).toBe("close");
  });
  test("DESK-2 Quit and an update always close it", () => {
    expect(close({ close: "keep" }, { leaving: true })).toBe("close");
    expect(close({ close: "keep" }, { updating: true })).toBe("close");
  });
  test("the question says what goes on", () => {
    expect(background.question(bg()).detail).toStartWith("2 flows are on in shop.");
    expect(background.question(bg({ on: 1, project: undefined })).detail).toStartWith("1 flow is on.");
    expect(background.question(bg({ on: 0, running: "fix" })).detail).toStartWith("The flow fix is running.");
  });
});

test("the icon's menu: what goes on, then Open and Quit", () => {
  const labels = (b?: BackgroundState) => background.trayTemplate(b).map((i) => (i.type === "separator" ? "|" : `${i.label}${i.enabled === false ? "" : ` → ${i.action}`}`));
  expect(labels(bg({ next: "nightly, tomorrow 06:30" }))).toEqual(["2 flows are on in shop", "Next: nightly, tomorrow 06:30", "|", "Open Pervidere → open", "Quit Pervidere → quit"]);
  expect(labels(bg({ running: "fix" }))[0]).toBe("Running: fix");
  expect(labels(bg({ running: "fix", asks: true }))[0]).toBe("fix needs you… → open");
  expect(labels(undefined)).toEqual(["No flow is on", "|", "Open Pervidere → open", "Quit Pervidere → quit"]);
});

test("the page's part is cut to what is used, whatever it sends", () => {
  const of = (background: unknown) => sanitizeState(JSON.stringify({ version: 1, commands: {}, lists: {}, background }))!.background;
  expect(of(undefined)).toBeUndefined();
  expect(of([1])).toBeUndefined();
  expect(of({ on: -3, close: "never", raise: "x", project: 7, asks: "yes" })).toEqual({ on: 0, close: "ask", raise: 0 });
  expect(of({ on: 2, close: "keep", raise: 4, project: `a\nb${"x".repeat(200)}`, running: " ", next: "n", asks: true, more: 1 })).toEqual({ on: 2, close: "keep", raise: 4, project: `a b${"x".repeat(77)}`, next: "n", asks: true });
});
