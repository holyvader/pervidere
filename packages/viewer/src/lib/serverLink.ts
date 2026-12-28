import { create } from "zustand";
import { readSetting, writeSetting } from "./settings.ts";

/*
 * Whether the app's own server answers. It's asked now and then while the window is looked at, and at
 * once when a request fails to get through; gone, it's asked every couple of seconds and whoever waits
 * (`onServerBack`) goes on by itself. "Failed to fetch" on top of the window told nobody what to do.
 */
export const useServerLink = create<{ down: boolean; checking: boolean; /** The strip was hidden: the status bar says it instead, until the server is back. */ hidden: boolean }>(() => ({ down: false, checking: false, hidden: false }));
export const hideServerNotice = (hidden = true) => useServerLink.setState({ hidden });

const EVERY_MS = 15_000;
const RETRY_MS = 2_000;
const LAST_PROJECT_KEY = "pervidere.lastProject";
const LOG_KEY = "pervidere.serverLog";

const backWatchers = new Set<() => void>();
export function onServerBack(fn: () => void): () => void {
  backWatchers.add(fn);
  return () => void backWatchers.delete(fn);
}

/** A request that never reached the server (not an answer that says no). */
export const isUnreachable = (e: unknown) => e instanceof TypeError && /fetch|network|load failed/i.test(e.message);

async function answers(): Promise<boolean> {
  try {
    await fetch("/", { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(5000) });
    return true;
  } catch {
    return false;
  }
}

let timer: ReturnType<typeof setTimeout> | undefined;
/** The app follows its server (App.tsx): a check made without it, as tests do, plans no other. */
let following = false;
const plan = () => {
  clearTimeout(timer);
  if (!following) return;
  timer = setTimeout(() => (document.visibilityState === "visible" || useServerLink.getState().down ? void checkServer() : plan()), useServerLink.getState().down ? RETRY_MS : EVERY_MS);
};

/** Asks now. One miss while it was fine is asked again before it counts (a server restarting, a laptop waking up). */
export async function checkServer(): Promise<boolean> {
  useServerLink.setState({ checking: true });
  const was = useServerLink.getState().down;
  const up = (await answers()) || (!was && (await new Promise((r) => setTimeout(r, 400)), await answers()));
  useServerLink.setState({ down: !up, checking: false, ...(up ? { hidden: false } : {}) });
  if (up && was) for (const fn of backWatchers) fn();
  plan();
  return up;
}

export function startServerLink(): () => void {
  following = true;
  plan();
  return () => {
    following = false;
    clearTimeout(timer);
  };
}

/** The project open last and the server's log, to name them while the server can't say. */
export const rememberProject = (name: string) => writeSetting(LAST_PROJECT_KEY, name);
export const lastProjectName = () => readSetting(LAST_PROJECT_KEY, "");
export const rememberServerLog = (path: string | undefined) => path && writeSetting(LOG_KEY, path);
export const lastServerLog = () => readSetting(LOG_KEY, "");
