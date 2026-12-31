import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconCopy, IconOpen, IconSearch } from "@pervidere/design-system/icons";
import { useAgent } from "../../lib/agent.ts";
import { openSearch } from "../../lib/codeEditor.ts";
import { openInBrowser } from "../../lib/pluginLinks.ts";
import { copyText, groups, I } from "./menuParts.ts";

/** Text fields keep the browser's (or the desktop app's native) Cut / Copy / Paste menu. */
export const isEditable = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable=''], [contenteditable=true], .cm-editor");

/** The selected text, when the right-click was on it (not on a field). */
export function selectedTextAt(target: EventTarget | null): string {
  const sel = typeof window !== "undefined" ? window.getSelection() : null;
  const text = sel?.toString().trim() ?? "";
  if (!text || !sel?.rangeCount) return "";
  const node = target as Node | null;
  return node && sel.containsNode(node, true) ? text : "";
}

const webLink = (t: EventTarget | null): string | undefined => {
  const a = (t as HTMLElement | null)?.closest?.<HTMLAnchorElement>("a[href]");
  const href = a?.href;
  return href && /^https?:\/\//.test(href) ? href : undefined;
};

/** Text as a quote, with room to write under it. */
export const quoted = (text: string) => `${text.split("\n").map((l) => `> ${l}`).join("\n")}\n\n`;
/** Quotes text into the message box. */
export function askClaudeAbout(text: string) {
  const st = useAgent.getState();
  if (!st.open) st.setOpen(true);
  st.insertText(quoted(text));
}

/** Selected-text items: Copy · Ask Claude about selection. */
export function selectionGroup(text: string): MenuEntry[] {
  if (!text) return [];
  const short = text.length > 24 ? `${text.slice(0, 24)}…` : text;
  return [
    { type: "item", value: "copy-sel", label: "Copy", icon: <IconCopy size={I} />, hint: "⌘C", onSelect: () => copyText(text, "the selection") },
    { type: "item", value: "find-sel", label: `Find "${short}" in files`, icon: <IconSearch size={I} />, onSelect: () => openSearch(text.split("\n")[0]!) },
    { type: "item", value: "ask-sel", label: "Ask Claude about selection", icon: <IconAgent size={I} />, onSelect: () => askClaudeAbout(text) },
  ];
}

/** A web link's items: Open link · Copy link. */
export function linkGroup(href: string): MenuEntry[] {
  return [
    { type: "item", value: "open-link", label: "Open link", icon: <IconOpen size={I} />, onSelect: () => openInBrowser(href) },
    { type: "item", value: "copy-link", label: "Copy link", icon: <IconCopy size={I} />, onSelect: () => copyText(href, "the link") },
  ];
}

/** The fallback for a right-click no place took: selected text, a link (fields keep the native menu). */
export function textMenu(target: EventTarget | null): MenuEntry[] {
  if (isEditable(target)) return [];
  const link = webLink(target);
  return groups(link ? linkGroup(link) : [], selectionGroup(selectedTextAt(target)));
}
