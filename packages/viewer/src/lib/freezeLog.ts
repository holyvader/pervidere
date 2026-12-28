import { serverLogFile } from "./api.ts";
import { useExplorer } from "../store.ts";

/*
 * The window standing still for a second or more is written to the app's log (desktop only, it never
 * leaves the computer): how long, in which of the app's functions, and whether the project was being
 * read. "It freezes now and then" can't be reproduced without it.
 */
export const FREEZE_MS = 1000;
/** At most one line in this time: a slow machine doesn't fill the log. */
const EVERY_MS = 10_000;

/** Chromium's long animation frame, the parts used here (TypeScript's DOM types don't have it). */
export interface LongFrame {
  duration: number;
  blockingDuration?: number;
  scripts?: readonly { duration: number; invoker?: string; sourceFunctionName?: string }[];
}

/** One line on a frame that took too long, or undefined when it wasn't a freeze. */
export function freezeLine(f: LongFrame, doing: string): string | undefined {
  // (a long frame that only waited, as in a hidden window, blocks nothing)
  if ((f.blockingDuration ?? f.duration) < FREEZE_MS) return undefined;
  const scripts = [...(f.scripts ?? [])].sort((a, b) => b.duration - a.duration).slice(0, 4);
  const spent = scripts.map((s) => `${s.sourceFunctionName || s.invoker || "?"} ${Math.round(s.duration)} ms`).join(", ");
  return `${Math.round(f.duration)} ms, ${doing}${spent ? `: ${spent}` : ""}`;
}

const doingNow = () => {
  const { scan, snapshot } = useExplorer.getState();
  const read = scan && (scan.phase === "structure" || scan.phase === "types") ? `reading the project (${scan.stage ?? scan.phase})` : "not reading";
  return `${read}, ${snapshot?.stats?.files ?? 0} files`;
};

export function startFreezeLog(): void {
  if (typeof PerformanceObserver === "undefined" || !PerformanceObserver.supportedEntryTypes?.includes("long-animation-frame")) return;
  let last = -EVERY_MS;
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      const line = freezeLine(e as unknown as LongFrame, doingNow());
      if (!line || !serverLogFile || performance.now() - last < EVERY_MS) continue;
      last = performance.now();
      void fetch("/api/log/freeze", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ line }) }).catch(() => {});
    }
  }).observe({ type: "long-animation-frame", buffered: true });
}
