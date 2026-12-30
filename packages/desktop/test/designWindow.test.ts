import { expect, test } from "bun:test";
import { designId } from "../../schema/src/designs.ts";
import * as design from "../designWindow.cjs";
import { DESIGN_WINDOW } from "../../viewer/src/lib/designs.ts";

/* A claude.ai design's own window: which one may open, and where it may go. */

const APP = "http://127.0.0.1:4100";
const LINK = "https://claude.ai/artifact/W811Jbk5oEZNTxXqzwkcnN";
const asked = (over: object = {}) => ({ url: LINK, frameName: design.NAME, referrer: { url: `${APP}/` }, ...over });

test("the page and the shell mean the same window and the same links", () => {
  expect(design.NAME).toBe(DESIGN_WINDOW);
  for (const url of [LINK, `${LINK}#artboard-Main`, "https://claude.ai/code/artifact/bcd2878f-a88d-4094-a616-8e39d8a5fd8a", `${LINK}/edit`, "https://claude.ai/chat/123456789", "http://claude.ai/artifact/W811Jbk5oEZN", "https://claude.ai.evil.test/artifact/W811Jbk5oEZN", "https://evil.test/https://claude.ai/artifact/W811Jbk5oEZN"])
    expect([url, design.designId(url)]).toEqual([url, designId(url)]);
});

test("DESK-3 a design's window opens only for a design's link the app itself asks for", () => {
  expect(design.isDesignWindow(asked(), APP)).toBe(true);
  for (const over of [{ url: "https://claude.ai/settings" }, { url: "https://evil.test/" }, { frameName: "_blank" }, { referrer: { url: "http://127.0.0.1:4200/" } }, { referrer: { url: "" } }, { referrer: undefined }]) expect(design.isDesignWindow(asked(over), APP)).toBe(false);
  expect(design.isDesignWindow(asked(), null)).toBe(false);
});

test("DESK-6 it stays on claude.ai and where its sign-in leads; other links go to the browser", () => {
  expect(design.goes("https://claude.ai/login", LINK)).toBe("stay");
  expect(design.goes("https://github.com/a/b", LINK)).toBe("browser");
  expect(design.goes("http://claude.ai/x", LINK)).toBe("browser");
  expect(design.goes("https://accounts.google.com/x", "https://claude.ai/login?returnTo=/artifact/x")).toBe("stay");
  expect(design.goes("https://sso.acme.test/next", "https://sso.acme.test/start")).toBe("stay");
  expect(design.goes("http://sso.acme.test/", "https://claude.ai/login")).toBe("browser");
  for (const url of ["file:///etc/passwd", "javascript:alert(1)", "vscode://x", "about:blank"]) expect(design.goes(url, "https://claude.ai/login")).toBe("no");
  expect(["clipboard-read", "media", "geolocation", "notifications", "fullscreen", "clipboard-sanitized-write"].filter(design.grants)).toEqual(["fullscreen", "clipboard-sanitized-write"]);
});
