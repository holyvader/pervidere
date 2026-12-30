import type { MenuEntry } from "@pervidere/design-system";
import { IconCheck, IconClose, IconCopy, IconFlows, IconOpen, IconPlay, IconTrash } from "@pervidere/design-system/icons";
import { goToFlow } from "../../lib/flowPill.ts";
import type { FlowAsk } from "../../lib/flowAsk.ts";
import type { LoopGraph } from "@pervidere/schema";
import { type Effort, useAgent } from "../../lib/agent.ts";
import { armLoop, useLoop } from "../../lib/agentLoop.ts";
import type { EffortChoice } from "../../lib/effort.ts";
import { useLoopEditor } from "../../lib/loopEditor.ts";
import { removeRepeat, type SavedRepeat } from "../../lib/savedRepeats.ts";
import { shownName } from "../../lib/shownName.ts";
import { useExplorer } from "../../store.ts";
import { itemEntries } from "./conversationMenu.tsx";
import { copyText, groups, I } from "../menus/menuParts.ts";

/** The right-click menus of the row under the message box (effort, flows) and of a flow's question over it. */

export const effortMenu = (choices: EffortChoice[], now: Effort | undefined, pick: (e: Effort | undefined) => void): MenuEntry[] =>
  groups(
    choices.map((c) => ({ type: "item" as const, value: c.value ?? "default", label: c.name, ...(c.value === now ? { icon: <IconCheck size={I} /> } : {}), onSelect: () => pick(c.value) })),
    [{ type: "item", value: "settings", label: "Open AI settings", onSelect: () => useExplorer.getState().setSettingsOpen(true, "Assistants") }],
  );

/** What you may write next, in the empty box: write it there, copy it, let it go, or have none from now on. */
export const suggestionMenu = (text: string, use: () => void, dismiss: () => void): MenuEntry[] =>
  groups(
    [{ type: "item", value: "use", label: "Use the suggestion", icon: <IconCheck size={I} />, onSelect: use }],
    [{ type: "item", value: "copy", label: "Copy", icon: <IconCopy size={I} />, onSelect: () => copyText(text, "the suggestion") }],
    [
      { type: "item", value: "dismiss", label: "Dismiss", icon: <IconClose size={I} />, onSelect: dismiss },
      { type: "item", value: "off", label: "Stop suggesting messages", onSelect: () => useAgent.getState().setSuggestNext(false) },
    ],
  );

export const flowsButtonMenu = (armed: LoopGraph | undefined, edit: () => void): MenuEntry[] =>
  groups(
    [{ type: "item", value: "edit", label: "Show in Agents & flows", icon: <IconFlows size={I} />, onSelect: edit }],
    armed && [
      { type: "item", value: "disarm", label: "Don't run the flow", icon: <IconClose size={I} />, onSelect: () => useLoop.getState().armGraph(undefined) },
      { type: "item", value: "copy", label: "Copy its name", icon: <IconCopy size={I} />, onSelect: () => copyText(shownName(armed), "the name") },
    ],
  );

/** A repeat saved before flows replaced it: run it, keep it as a flow, or let it go. `later`: once the flows menu is gone. */
export const repeatMenu = (root: string, r: SavedRepeat, later: (act: () => void) => void, removed: () => void): MenuEntry[] =>
  groups(
    [
      { type: "item", value: "save", label: "Save as a flow…", icon: <IconOpen size={I} />, onSelect: () => later(() => useLoopEditor.getState().openLoop(root, r.graph)) },
      { type: "item", value: "run-with", label: "Run with a message…", icon: <IconPlay size={I} />, onSelect: () => later(() => void armLoop(root, r.graph)) },
    ],
    [{ type: "item", value: "copy", label: "Copy name", icon: <IconCopy size={I} />, onSelect: () => copyText(r.name, "the name") }],
    [{ type: "item", value: "remove", label: "Remove", icon: <IconTrash size={I} />, onSelect: () => (removeRepeat(root, r.name), removed()) }],
  );

/** A flow's question over the message box: answer it, see where it runs, copy it, or put it aside. */
export const flowAskMenu = (ask: FlowAsk, later: () => void): MenuEntry[] =>
  groups(
    ask.here ? [] : [{ type: "item", value: "show", label: "Show the run", icon: <IconFlows size={I} />, onSelect: () => goToFlow(ask.flow) }],
    itemEntries(ask.item, false),
    [{ type: "item", value: "later", label: "Answer later", icon: <IconClose size={I} />, onSelect: later }],
  );
