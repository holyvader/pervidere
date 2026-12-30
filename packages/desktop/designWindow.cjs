/*
 * A claude.ai design in a window of its own (viewer lib/designs.ts asks for it): the real page, signed in
 * apart from the app. Pure, no `require("electron")`: which window may open, and where it may go.
 * Tested in test/designWindow.test.ts.
 */

/** The name the app asks with. */
const NAME = "pervidere-design";
/** Its own cookies and storage: nothing of the app's, kept so you sign in once. */
const PARTITION = "persist:claude-ai";
const HOME = "claude.ai";
/** The same links as packages/schema/src/designs.ts (the test holds them together). */
const DESIGN = /^https:\/\/claude\.ai\/(?:code\/)?artifact\/([\w-]{8,64})\/?(?:[?#]\S*)?$/;

const parse = (url) => {
  try {
    return new URL(url);
  } catch {
    return null;
  }
};
const designId = (url) => DESIGN.exec(url)?.[1];

/** Whether a window asked for is one: a design's link, by that name, asked for by the app itself (a previewed app asks from another origin, or says nothing). */
const isDesignWindow = ({ url, frameName, referrer }, sidecarOrigin) =>
  !!sidecarOrigin && frameName === NAME && !!designId(url) && parse(referrer?.url)?.origin === sidecarOrigin;

/** Claude's sign-in, or another site's it sent you to (Google, a company's own). */
function isSignIn(url) {
  const u = parse(url);
  if (u?.protocol !== "https:") return false;
  return u.hostname !== HOME || /^\/(?:login|sso|magic-link|oauth)(?:\/|$)/.test(u.pathname);
}

/** Where a page of it may go: `stay` in the window (claude.ai, and wherever its sign-in leads), the `browser`, or nowhere. */
function goes(url, from) {
  const u = parse(url);
  if (u?.protocol === "https:" && (u.hostname === HOME || isSignIn(from))) return "stay";
  return u?.protocol === "https:" || u?.protocol === "http:" ? "browser" : "no";
}

/** What its page is granted: copying, and filling the screen. */
const grants = (permission) => permission === "clipboard-sanitized-write" || permission === "fullscreen";

module.exports = { NAME, PARTITION, designId, isDesignWindow, isSignIn, goes, grants };
