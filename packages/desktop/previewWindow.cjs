/*
 * The live preview's own window (viewer lib/previewWindow.ts opens it and draws in it): the one other
 * window the app has. Pure, no `require("electron")`: what main.cjs asks before it lets a window open,
 * and where it goes. Tested in test/previewWindow.test.ts.
 */

const PAGE = "/preview-window.html";
const NAME = "pervidere-preview";
const DEFAULT = { width: 1100, height: 800 };
const MIN = { width: 360, height: 320 };

const originOf = (url) => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

/**
 * Whether a window asked for is that one: this page of the app's own server, by its name, asked for by
 * the app itself. A previewed app asks from another origin (its referrer says so, or says nothing), and
 * a second one is never opened.
 */
function isPreviewWindow({ url, frameName, referrer }, sidecarOrigin, already) {
  if (!sidecarOrigin || already || frameName !== NAME) return false;
  return url === sidecarOrigin + PAGE && originOf(referrer?.url) === sidecarOrigin;
}

const whole = (v) => typeof v === "number" && Number.isFinite(v);
/** The saved place read back: numbers only, else nothing. */
function savedPlace(text) {
  try {
    const { x, y, width, height } = JSON.parse(text);
    return [x, y, width, height].every(whole) ? { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) } : undefined;
  } catch {
    return undefined;
  }
}

/** How much of `a` is on the screen `b`, in square pixels. */
const shared = (a, b) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

/**
 * Where it opens: where it was, when that screen is still there (moved wholly onto it, no bigger than
 * it); else, or the first time, in the middle of the main window's screen. `areas`: each screen's room
 * without the menu bar and the Dock; `home`: the main window's.
 */
function placeOf(saved, areas, home) {
  const size = { width: Math.max(MIN.width, saved?.width ?? DEFAULT.width), height: Math.max(MIN.height, saved?.height ?? DEFAULT.height) };
  const on = saved ? areas.map((a) => ({ a, n: shared({ ...saved, ...size }, a) })).sort((p, q) => q.n - p.n)[0] : undefined;
  // a corner of a pixel or two isn't being there
  const area = on && on.n >= 100 * 100 ? on.a : undefined;
  const at = area ?? home;
  const width = Math.min(size.width, at.width);
  const height = Math.min(size.height, at.height);
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
  if (!area) return { x: Math.round(at.x + (at.width - width) / 2), y: Math.round(at.y + (at.height - height) / 2), width, height };
  return { x: clamp(saved.x, at.x, at.x + at.width - width), y: clamp(saved.y, at.y, at.y + at.height - height), width, height };
}

/** The key that closes it (⌘W, Ctrl+W): the menu's would close a tab of the main window. */
const isCloseKey = (input, platform) => !!(input.type === "keyDown" && String(input.key).toLowerCase() === "w" && !input.shift && !input.alt && (platform === "darwin" ? input.meta && !input.control : input.control && !input.meta));

module.exports = { PAGE, NAME, MIN, isPreviewWindow, savedPlace, placeOf, isCloseKey };
