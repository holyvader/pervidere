import type { MenuEntry } from "@pervidere/design-system";
import { IconClose, IconDetailsOpen, IconNewChat, IconStop } from "@pervidere/design-system/icons";
import { type AgentItem, MODE_LABEL, modesOffered, useAgent } from "../../lib/agent.ts";
import { stopLoop } from "../../lib/agentLoop.ts";
import { openClassic } from "../../lib/claudeLite.ts";
import { groups, I } from "../menus/elementMenu.tsx";
import { itemEntries } from "./conversationMenu.tsx";

/* The right-click menus of Claude's lite mode: the floating box (and its step chip), a bubble. */

const full: MenuEntry = { type: "item", value: "classic", label: "Open the full conversation", icon: <IconDetailsOpen size={I} />, onSelect: openClassic };

/** The floating box, its chips: the full conversation · Mode ▸, New conversation · Stop. */
export function liteMenu({ busy, looping }: { busy: boolean; looping: boolean }): MenuEntry[] {
  const a = useAgent.getState();
  return groups(
    [full],
    [
      { type: "submenu", value: "mode", label: "Mode", entries: modesOffered(a.allowBypass, a.mode).map((m): MenuEntry => ({ type: "item", value: `mode-${m}`, label: m === a.mode ? `${MODE_LABEL[m]} ✓` : MODE_LABEL[m], disabled: busy, onSelect: () => a.setMode(m) })) },
      { type: "item", value: "new", label: "New conversation", icon: <IconNewChat size={I} />, disabled: busy || !a.items.length, onSelect: a.reset },
    ],
    busy ? [{ type: "item", value: "stop", label: looping ? "Stop flow" : "Stop", icon: <IconStop size={I} />, onSelect: () => void (looping ? stopLoop() : a.stop()) }] : [],
  );
}

/** A bubble: the full conversation · the message's own (copy, quote, allow…) · Close. */
export function liteBubbleMenu(item: AgentItem, close: () => void): MenuEntry[] {
  return groups([full], itemEntries(item, false), [{ type: "item", value: "close", label: "Close", icon: <IconClose size={I} />, onSelect: close }]);
}
