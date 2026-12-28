import type { MenuEntry } from "@pervidere/design-system";
import { IconCopy, IconEdit } from "@pervidere/design-system/icons";
import type { FlowChange, FlowNote } from "../../lib/flowDraft.ts";
import { type DrawnFlow } from "../../lib/flowDraft.ts";
import { useLoopEditor } from "../../lib/loopEditor.ts";
import { shownName } from "../../lib/shownName.ts";
import { copyText, groups, I } from "../menus/menuParts.ts";

/* The right-click menus of what an assistant drew (CLAUDE.md: every surface has one): its changes, its notes, its card in the chat. */

const show = (step: string | undefined): MenuEntry[] => (step ? [{ type: "item", value: "show", label: "Show step", onSelect: () => useLoopEditor.getState().select(step) }] : []);
const reviewEntries = (): MenuEntry[] => {
  const ed = useLoopEditor.getState();
  return [
    { type: "item", value: "keep", label: "Keep changes", onSelect: ed.keepChanges },
    { type: "item", value: "undo", label: "Undo changes", onSelect: ed.undoChanges },
  ];
};

export const changesText = (changes: readonly FlowChange[]) => changes.map((c) => `${c.title} (${c.kind}): ${c.text.join("; ")}`).join("\n");
/** A change's row, or all of them (the bar, the panel's empty space). */
export function changeEntries(changes: readonly FlowChange[], one?: FlowChange): MenuEntry[] {
  return groups(one && one.kind !== "removed" ? show(one.step) : [], reviewEntries(), [{ type: "item", value: "copy", label: one ? "Copy change" : "Copy changes", icon: <IconCopy size={I} />, onSelect: () => copyText(changesText(one ? [one] : changes), one ? "the change" : "the changes") }]);
}
/** Something the assistant decided by itself. */
export const noteEntries = (n: FlowNote): MenuEntry[] => groups(show(n.step), [{ type: "item", value: "copy", label: "Copy note", icon: <IconCopy size={I} />, onSelect: () => copyText([n.about, n.text].filter(Boolean).join(": "), "the note") }]);
/** What you asked for. */
export const askedEntries = (asked: string): MenuEntry[] => [{ type: "item", value: "copy", label: "Copy request", icon: <IconCopy size={I} />, onSelect: () => copyText(asked, "the request") }];
/** An empty flow's "What should this flow do?". */
export const startEntries = (byHand: () => void): MenuEntry[] => [{ type: "item", value: "empty", label: "Start with an empty flow", icon: <IconEdit size={I} />, onSelect: byHand }];

/** The card in the chat: open, save (a new one) │ copy its name, its JSON. */
export function flowCardEntries(flow: DrawnFlow, open: { label: string; go: () => void }, save?: () => void): MenuEntry[] {
  return groups(
    [
      { type: "item", value: "open", label: open.label, onSelect: open.go },
      ...(save ? [{ type: "item" as const, value: "save", label: "Save flow", onSelect: save }] : []),
    ],
    [
      { type: "item", value: "copy-name", label: "Copy name", icon: <IconCopy size={I} />, onSelect: () => copyText(shownName(flow.graph), "the name") },
      { type: "item", value: "copy-json", label: "Copy as JSON", onSelect: () => copyText(JSON.stringify(flow.graph, null, 2), "the flow") },
    ],
  );
}
