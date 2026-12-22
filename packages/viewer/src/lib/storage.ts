/**
 * Keeps the viewer's localStorage (settings, the last snapshot, each project's diagram) across
 * desktop-app launches. The app's server listens on a new port each launch, a new origin for the
 * web view, so localStorage starts empty every time: the server keeps a copy (`/api/storage`).
 *
 * In the browser (the Vite dev server has no such endpoint) this does nothing: localStorage persists.
 */
import { LEGACY_SETTING_PREFIX, renameSettings, SETTING_PREFIX } from "@pervidere/schema/legacy";

const PREFIX = SETTING_PREFIX;
const SAVE_DELAY = 250;
/** The server keeps a copy (the desktop app): set once `syncStorage` found its endpoint. */
let mirrored = false;
/** Sends what's pending now (the desktop app), set by `syncStorage`. */
let flush: (() => void) | undefined;
const leaveHooks = new Set<() => void>();

/**
 * Runs `fn` when the page is left (reload, quit, navigation), before the desktop app is sent its
 * copy, so what `fn` writes is kept. (One listener: pagehide listeners run in the order added.)
 */
export const onLeave = (fn: () => void) => void leaveHooks.add(fn);
if (typeof addEventListener === "function")
  addEventListener("pagehide", () => {
    for (const f of leaveHooks) f();
    flush?.();
  });

function entries(): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k?.startsWith(PREFIX)) out[k] = localStorage.getItem(k)!;
  }
  return out;
}

/** This browser's settings from before the app was called Pervidere, under their new names. */
export function renameStored(): void {
  try {
    const all = Object.keys(localStorage).filter((k) => k.startsWith(LEGACY_SETTING_PREFIX));
    const renamed = renameSettings(Object.fromEntries(all.map((k) => [k, localStorage.getItem(k)!])));
    // the old key first: together they may not fit
    for (const k of all) localStorage.removeItem(k);
    for (const [k, v] of Object.entries(renamed)) if (localStorage.getItem(k) === null) localStorage.setItem(k, v);
  } catch {
    // storage unavailable: nothing to carry over
  }
}

/** Restores the server's copy into localStorage, then mirrors every change back. Call before rendering. */
export async function syncStorage(): Promise<void> {
  renameStored();
  let saved: Record<string, string>;
  try {
    const res = await fetch("/api/storage");
    if (!res.ok || !(res.headers.get("content-type") ?? "").includes("application/json")) return;
    const body = (await res.json()) as { entries?: unknown };
    if (!body.entries || typeof body.entries !== "object") return;
    saved = body.entries as Record<string, string>;
  } catch {
    return;
  }
  for (const [k, v] of Object.entries(saved)) if (k.startsWith(PREFIX) && typeof v === "string") localStorage.setItem(k, v);
  mirrored = true;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const save = (keepalive = false) => {
    clearTimeout(timer);
    timer = undefined;
    void fetch("/api/storage", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ entries: entries() }), keepalive }).catch(() => {});
  };
  const changed = () => {
    clearTimeout(timer);
    timer = setTimeout(save, SAVE_DELAY);
  };
  // every write to localStorage, from anywhere in the viewer
  const proto = Storage.prototype;
  const { setItem, removeItem, clear } = proto;
  proto.setItem = function (this: Storage, k: string, v: string) {
    setItem.call(this, k, v);
    if (this === localStorage && k.startsWith(PREFIX)) changed();
  };
  proto.removeItem = function (this: Storage, k: string) {
    removeItem.call(this, k);
    if (this === localStorage && k.startsWith(PREFIX)) changed();
  };
  proto.clear = function (this: Storage) {
    clear.call(this);
    if (this === localStorage) changed();
  };
  // closing the window: send what's pending now
  flush = () => timer !== undefined && save(true);
}

/**
 * Forgets the viewer's own data on this device (settings, open tabs, each project's diagram, the
 * last project): every `pervidere.*` key, or those `match` picks. Snapshots and the project's files stay.
 * The server's copy is written now, not later, so a reload right after doesn't bring them back.
 */
export async function clearUserData(match: (key: string) => boolean = () => true): Promise<string[]> {
  const gone = Object.keys(entries()).filter(match);
  for (const k of gone) localStorage.removeItem(k);
  if (mirrored) {
    await fetch("/api/storage", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ entries: entries() }) }).catch(() => {});
  }
  return gone;
}
