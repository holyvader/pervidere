import type { MenuEntry } from "@rae/design-system";
import { IconAgent, IconClose, IconDetailsClose } from "@rae/design-system/icons";
import { useAgent } from "../../lib/agent.ts";
import { keyHint } from "../../lib/keymap.ts";
import { useExplorer } from "../../store.ts";

/** Shows Details or Claude in the secondary sidebar (Claude unfolds it). */
export const pickSidebarTab = (on: boolean) => {
  if (on) useExplorer.getState().setDetailsOpen(true);
  useAgent.getState().setOpen(on);
};

/**
 * The tabs' right-click menu (R4): either tab, then fold the sidebar whichever is shown (Details or
 * Claude: one fold, ⌘⌥B), then close Claude (back to Details). Pure but for the actions, for the unit test.
 */
export function sidebarTabsMenu(claude: boolean, a: { pick: (claude: boolean) => void; minimize: () => void } = { pick: pickSidebarTab, minimize: () => useExplorer.getState().setDetailsOpen(false) }): MenuEntry[] {
  return [
    { type: "item", value: "details", label: claude ? "Details" : "Details ✓", onSelect: () => a.pick(false) },
    { type: "item", value: "claude", label: claude ? "Claude ✓" : "Claude", icon: <IconAgent size={14} />, hint: keyHint("claude"), onSelect: () => a.pick(true) },
    { type: "separator" },
    { type: "item", value: "minimize", label: "Minimize the sidebar", icon: <IconDetailsClose size={14} />, hint: keyHint("detailsToggle"), onSelect: a.minimize },
    ...(claude ? [{ type: "item" as const, value: "close", label: "Close Claude", icon: <IconClose size={14} />, hint: "Esc", onSelect: () => a.pick(false) }] : []),
  ];
}

