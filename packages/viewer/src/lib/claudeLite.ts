import { create } from "zustand";
import { useExplorer } from "../store.ts";
import { agentHooks, useAgent } from "./agent.ts";
import { useAssistants } from "./assistants.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { useThreads } from "./threads.ts";
import { usePanel } from "./panel.ts";
import { isSplit, isViewShown, useViewLayout, whereIs } from "./viewContainers.ts";

/*
 * Claude's lite mode: the panel is put away and only the message box floats over the main area
 * (components/agent/ClaudeLite.tsx). What would open the panel focuses that box instead (Ask Claude,
 * ⌃⌘I…); what only the panel has (History, New thread) goes back to it.
 * Never both: the panel brought out by its container (its tab, the rail, a split, a move) ends lite mode.
 */

const LITE_KEY = "pervidere.claudeLite";

interface LiteState {
  on: boolean;
}

export const useLite = create<LiteState>(() => ({ on: readSetting(LITE_KEY, false) }));

/** Marks the floating box (focus in it is "Claude is open" in lite mode). */
export const LITE_ATTR = "data-claude-lite";
const inBox = () => !!document.activeElement?.closest(`[${LITE_ATTR}]`);

const panelHooks = { ...agentHooks };

/** Lite mode on: the panel goes (the right sidebar folds when it showed only Claude) and the box takes the focus. */
export function openLite() {
  if (useLite.getState().on || !useAssistants.getState().on.length) return;
  const alone = whereIs("claude") === "right" && panelHooks.shown() && !isSplit();
  // the panel first: one still on screen would end lite mode again
  panelHooks.hide();
  if (alone) useExplorer.getState().setDetailsOpen(false);
  writeSetting(LITE_KEY, true);
  useLite.setState({ on: true });
  const a = useAgent.getState();
  a.showHistory(false);
  useAgent.setState((s) => ({ focusToken: s.focusToken + 1 }));
}

function leaveLite() {
  if (!useLite.getState().on) return;
  writeSetting(LITE_KEY, undefined);
  useLite.setState({ on: false });
}

/** Back to the panel, with the whole conversation. */
export function openClassic() {
  leaveLite();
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

agentHooks.classic = leaveLite;

// the panel on screen: that's where the conversation is (lite mode with it left the Lite button and Esc doing nothing)
const panelIsBack = () => void (useLite.getState().on && isViewShown("claude") && leaveLite());
// lite mode kept from the last time: the panel's own "open" is its default, not something you asked for
if (useLite.getState().on) useAgent.setState({ open: false });
panelIsBack();
useViewLayout.subscribe(panelIsBack);
usePanel.subscribe(panelIsBack);
useAgent.subscribe((s, prev) => s.open !== prev.open && panelIsBack());
useExplorer.subscribe((s, prev) => (s.detailsOpen !== prev.detailsOpen || s.room !== prev.room || s.treeOpen !== prev.treeOpen || s.treeView !== prev.treeView || s.pluginSpace !== prev.pluginSpace) && panelIsBack());

// what only the panel has
useAgent.subscribe((s, prev) => {
  if (useLite.getState().on && s.historyOpen && !prev.historyOpen) openClassic();
});
useThreads.subscribe((s, prev) => {
  if (useLite.getState().on && s.creating && !prev.creating) openClassic();
});
