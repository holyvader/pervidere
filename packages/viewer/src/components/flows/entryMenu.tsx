import type { MenuEntry } from "@pervidere/design-system";
import { IconCopy, IconEdit, IconPin, IconPinOff, IconTrash } from "@pervidere/design-system/icons";
import { type AgentDef, type AgentEngine, ENGINE_NAME, type SkillDef } from "@pervidere/schema";
import { currentEngine, useAgent } from "../../lib/agent.ts";
import { copiedText, entryPath, usePlaceLibrary } from "../../lib/agentLibrary.ts";
import { useAssistants } from "../../lib/assistants.ts";
import { isPinned, type PlaceItem, togglePin, usePlace } from "../../lib/libraryPlace.ts";
import { shownName } from "../../lib/shownName.ts";
import { useExplorer } from "../../store.ts";
import { copyText, groups, I, later } from "../menus/menuParts.ts";

/** Pin to the top / Unpin, of any row. */
export const pinEntry = (root: string, it: PlaceItem): MenuEntry => {
  const on = isPinned(usePlace.getState().pins, root, it);
  return { type: "item", value: "pin", label: on ? "Unpin" : "Pin to the top", icon: on ? <IconPinOff size={I} /> : <IconPin size={I} />, onSelect: () => togglePin(root, it) };
};

/** Whether the chat can take it: it reads this assistant's agents and skills. */
export const canUse = (e: AgentDef | SkillDef, engine: AgentEngine) => !e.invalid && currentEngine() === engine;
/** Picks the agent for the chat, or writes the skill in its message box. */
export function putInChat(kind: "agent" | "skill", e: AgentDef | SkillDef) {
  const a = useAgent.getState();
  a.setOpen(true);
  if (kind === "skill") return a.insertText(`/${e.name} `);
  a.setAgentName(e.name);
  useAgent.setState((s) => ({ focusToken: s.focusToken + 1, historyOpen: false }));
}

/** Your copy of it, to change and save: of a built-in skill, one that takes its place. */
export const copyPage = (it: PlaceItem) => usePlace.setState({ page: { kind: it.kind === "skill" ? "skill" : "agent", at: "copy", key: it.key } });
export const COPY_LABEL = (it: PlaceItem) => (it.kind === "skill" && it.source === "builtin" ? "Replace with your own" : "Duplicate");

/** "Add to Codex": an entry given to another assistant that's on, in that one's own files. */
export function giveEntries(kind: "agent" | "skill", e: AgentDef | SkillDef, disabled: boolean): MenuEntry[] {
  const { engine } = usePlaceLibrary.getState();
  if (e.source === "builtin") return [];
  const { source } = e;
  const give = (to: AgentEngine) => {
    const say = useExplorer.getState().notify;
    void usePlaceLibrary.getState().copyTo(kind, e.id ?? e.name, source, to).then((left) => say(copiedText(shownName(e), to, left), left ? "warning" : "done"), (err: Error) => say(err.message, "failed"));
  };
  return useAssistants.getState().on.filter((x) => x !== engine).map((to) => ({ type: "item", value: `to-${to}`, label: `Add to ${ENGINE_NAME[to]}`, disabled: disabled || !!e.invalid, onSelect: () => give(to) }));
}

/** An agent or a skill, in the list and on its page. */
export function entryEntries(root: string, it: PlaceItem, disabled: boolean, del: () => void): MenuEntry[] {
  const e = it.entry!;
  const kind = it.kind === "skill" ? "skill" : "agent";
  const own = e.source !== "builtin";
  const off = useAgent.getState().skillsOff.includes(e.name);
  return groups(
    [
      { type: "item", value: "open", label: own ? "Edit" : "Open", icon: own ? <IconEdit size={I} /> : undefined, onSelect: () => usePlace.setState({ page: { kind, at: "entry", key: it.key } }) },
      ...(canUse(e, usePlaceLibrary.getState().engine) ? [{ type: "item" as const, value: "use", label: "Use in chat", onSelect: later(() => putInChat(kind, e)) }] : []),
      ...(kind === "skill" ? [{ type: "item" as const, value: "toggle", label: off ? "Turn on" : "Turn off", disabled: !!e.invalid, onSelect: () => useAgent.getState().setSkillOff(e.name, !off) }] : []),
      pinEntry(root, it),
    ],
    [{ type: "item", value: "dup", label: COPY_LABEL(it), icon: <IconCopy size={I} />, disabled, onSelect: () => copyPage(it) }, ...giveEntries(kind, e, disabled)],
    [
      { type: "item", value: "copy-name", label: "Copy name", onSelect: () => copyText(it.name, "the name") },
      ...(e.title ? [{ type: "item" as const, value: "copy-id", label: "Copy ID", onSelect: () => copyText(e.name, "the ID") }] : []),
      ...(own ? [{ type: "item" as const, value: "copy-path", label: "Copy file path", onSelect: () => copyText(entryPath(e), "the path") }] : []),
    ],
    own ? [{ type: "item", value: "delete", label: "Delete…", icon: <IconTrash size={I} />, disabled, onSelect: del }] : [],
  );
}
