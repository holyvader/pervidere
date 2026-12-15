import type { MenuEntry } from "@rae/design-system";
import { IconCheck, IconClose, IconCode, IconCopy, IconQuote } from "@rae/design-system/icons";
import { type AgentItem, useAgent } from "../../lib/agent.ts";
import { openCode } from "../../lib/codeEditor.ts";
import { useExplorer } from "../../store.ts";
import { copyText, groups, I } from "../menus/elementMenu.tsx";
import { askClaudeAbout, selectedTextAt, selectionGroup } from "../menus/textMenu.tsx";

/*
 * The Claude panel's right-click menu for an entry of the conversation (CLAUDE.md: every surface
 * has one): copy it, quote it into the next message, open the file it names, answer a question.
 * Element mentions and chips keep their own (the element menu).
 */

/** An entry as plain text (what Copy puts on the clipboard). */
export function itemText(it: AgentItem): string | undefined {
  switch (it.kind) {
    case "user":
    case "text":
    case "note":
    case "error":
    case "plan":
    case "checkpoint":
      return it.text;
    case "tool":
      return it.summary;
    case "file":
      return it.path;
    case "permission":
      return it.input || it.summary;
    case "end":
      return it.text;
    default:
      return undefined;
  }
}

/** The whole conversation as Markdown: your messages quoted, Claude's as they are. */
export function conversationText(items: AgentItem[]): string {
  return items
    .map((it) => (it.kind === "user" ? `**You:** ${it.text}` : it.kind === "text" || it.kind === "plan" ? it.text : it.kind === "tool" ? `_${it.name}: ${it.summary}_` : undefined))
    .filter((x): x is string => !!x)
    .join("\n\n");
}

const openFile = (path: string) => {
  const st = useExplorer.getState();
  if (st.viewMode !== "code" && st.beside !== "code") st.setViewMode("code");
  openCode({ file: path, line: 1 });
};

/** The entry's own items. */
export function itemEntries(it: AgentItem, readOnly: boolean): MenuEntry[] {
  const text = itemText(it);
  const out: MenuEntry[] = [];
  const quote = !readOnly && text && (it.kind === "user" || it.kind === "text" || it.kind === "plan" || it.kind === "error");
  if (it.kind === "permission" && it.state === "waiting" && !readOnly) {
    out.push(
      { type: "item", value: "allow", label: "Allow", icon: <IconCheck size={I} />, onSelect: () => void useAgent.getState().answer(it.id, true) },
      { type: "item", value: "deny", label: "Deny", icon: <IconClose size={I} />, onSelect: () => void useAgent.getState().answer(it.id, false) },
      { type: "separator" },
    );
  }
  const path = it.kind === "file" ? it.path : it.kind === "tool" && it.name !== "Bash" && /\.[a-z0-9]+$/i.test(it.summary) && !/\s/.test(it.summary) ? it.summary : undefined;
  if (path) out.push({ type: "item", value: "open-file", label: "Open file", icon: <IconCode size={I} />, onSelect: () => openFile(path) });
  if (text) {
    const label = it.kind === "user" || it.kind === "text" ? "Copy message" : it.kind === "tool" && it.name === "Bash" ? "Copy command" : it.kind === "permission" ? "Copy what it runs" : path ? "Copy path" : it.kind === "plan" ? "Copy plan" : "Copy";
    out.push({ type: "item", value: "copy-item", label, icon: <IconCopy size={I} />, onSelect: () => copyText(text, label.replace(/^Copy /, "the ").replace(/^Copy$/, "the text")) });
  }
  if (quote) out.push({ type: "item", value: "quote", label: "Quote in reply", icon: <IconQuote size={I} />, onSelect: () => askClaudeAbout(text) });
  if (it.kind === "user" && !readOnly) out.push({ type: "item", value: "again", label: "Edit as a new message", onSelect: () => (useAgent.getState().setOpen(true), useAgent.getState().insertText(it.text)) });
  return out;
}

/** The menu for a right-click at `target` in a conversation of `items`. */
export function conversationMenu(target: EventTarget | null, items: AgentItem[], readOnly: boolean): MenuEntry[] {
  const el = (target as HTMLElement | null)?.closest?.<HTMLElement>("[data-item]");
  const it = el ? items[Number(el.dataset.item)] : undefined;
  return groups(
    selectionGroup(selectedTextAt(target)),
    it ? itemEntries(it, readOnly) : [],
    items.length ? [{ type: "item", value: "copy-all", label: "Copy conversation", onSelect: () => copyText(conversationText(items), "the conversation") }] : [],
  );
}
