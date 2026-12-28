import { create } from "zustand";
import { useExplorer } from "../store.ts";
import { needsYou, runName, runningIn } from "./flowRuns.ts";
import { timeWords } from "./flowSchedule.ts";
import { flowsOnIn, nextOf } from "./flowTriggers.ts";
import { labelOf } from "./projectLabels.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { shownName } from "./shownName.ts";
import { useAttention } from "./attention.ts";

/*
 * Flows with the window closed, the page's side: what the desktop app (packages/desktop/background.cjs)
 * needs to know when the window is closed, and shows in its menu bar icon. It hides the window while a
 * flow is on, if you want that; this page then goes on as before. In a browser nothing asks for it.
 */

export type CloseChoice = "ask" | "keep" | "quit";
const CLOSE_KEY = "pervidere.closeWithFlows";
/** `desktop`: the desktop app asked for the menu's state, so its settings apply. */
export const useBackground = create<{ close: CloseChoice; desktop: boolean }>(() => {
  const kept = readSetting<string>(CLOSE_KEY, "ask");
  return { close: kept === "keep" || kept === "quit" ? kept : "ask", desktop: false };
});
export function setCloseChoice(close: CloseChoice) {
  writeSetting(CLOSE_KEY, close === "ask" ? undefined : close);
  useBackground.setState({ close });
}

export interface BackgroundState {
  /** Flows that start by themselves in the open project (the only one followed). */
  on: number;
  close: CloseChoice;
  /** Grows when a notification asked for the window. */
  raise: number;
  project?: string;
  /** The flow running now; `asks`: it waits for you. */
  running?: string;
  asks?: true;
  /** "nightly, tomorrow 06:30". */
  next?: string;
}
export function backgroundState(now = new Date()): BackgroundState {
  const root = useExplorer.getState().snapshot?.rootDir;
  const base = { on: 0, close: useBackground.getState().close, raise: useAttention.getState().raise };
  if (!root) return base;
  const on = flowsOnIn(root);
  const run = runningIn(root);
  const next = on.flatMap((l) => {
    const at = nextOf(l.graph, now);
    return at ? [{ name: shownName(l.graph), at }] : [];
  }).sort((a, b) => a.at.getTime() - b.at.getTime())[0];
  return { ...base, on: on.length, project: labelOf(root), ...(run ? { running: runName(run), ...(needsYou(root, run) ? { asks: true as const } : {}) } : {}), ...(next ? { next: `${next.name}, ${timeWords(next.at, now)}` } : {}) };
}
