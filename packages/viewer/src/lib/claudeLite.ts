import { create } from "zustand";
import { useExplorer } from "../store.ts";
import { agentHooks, useAgent } from "./agent.ts";
import { useAssistants } from "./assistants.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { useThreads } from "./threads.ts";
import { isSplit, whereIs } from "./viewContainers.ts";

/*
 * Claude's lite mode: the panel is put away and only the message box floats over the main area
 * (components/agent/ClaudeLite.tsx). What would open the panel focuses that box instead (Ask Claude,
 * ⌃⌘I…); what only the panel has (History, Agents & skills, New thread) goes back to it.
 */

const LITE_KEY = "pervidere.claudeLite";

interface LiteState {
  on: boolean;
  /** The panel is on screen anyway (shown through its container): the floating box steps aside. */
  panel: boolean;
}

export const useLite = create<LiteState>(() => ({ on: readSetting(LITE_KEY, false), panel: false }));

/** Marks the floating box (focus in it is "Claude is open" in lite mode). */
export const LITE_ATTR = "data-claude-lite";
const inBox = () => !!document.activeElement?.closest(`[${LITE_ATTR}]`);

const panelHooks = { ...agentHooks };

/** Lite mode on: the panel goes (the right sidebar folds when it showed only Claude) and the box takes the focus. */
export function openLite() {
  if (useLite.getState().on || !useAssistants.getState().on.length) return;
  const alone = whereIs("claude") === "right" && panelHooks.shown() && !isSplit();
  writeSetting(LITE_KEY, true);
  useLite.setState({ on: true });
  panelHooks.hide();
  if (alone) useExplorer.getState().setDetailsOpen(false);
  const a = useAgent.getState();
  a.showHistory(false);
  a.showLibrary(false);
  useAgent.setState((s) => ({ focusToken: s.focusToken + 1 }));
}

/** Back to the panel, with the whole conversation. */
export function openClassic() {
  if (useLite.getState().on) {
    writeSetting(LITE_KEY, undefined);
    useLite.setState({ on: false });
  }
  useAgent.getState().setOpen(true);
}

agentHooks.shown = () => (useLite.getState().on ? inBox() : panelHooks.shown());
agentHooks.hide = () => {
  if (!useLite.getState().on) panelHooks.hide();
  else if (inBox()) (document.activeElement as HTMLElement).blur();
};
agentHooks.instead = () => {
  if (!useLite.getState().on) return false;
  useAgent.setState((s) => ({ focusToken: s.focusToken + 1 }));
  return true;
};

// what only the panel has
useAgent.subscribe((s, prev) => {
  if (useLite.getState().on && ((s.historyOpen && !prev.historyOpen) || (s.libraryOpen && !prev.libraryOpen))) openClassic();
});
useThreads.subscribe((s, prev) => {
  if (useLite.getState().on && s.creating && !prev.creating) openClassic();
});
