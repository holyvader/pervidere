import type { MenuEntry } from "@pervidere/design-system";
import { IconClose, IconCopy } from "@pervidere/design-system/icons";
import { copyText } from "./menuParts.ts";

/** A message's right-click menu: what it offers to do, its words, Close. */
export function noticeEntries(text: string, close: () => void, action?: { label: string; run: () => void }): MenuEntry[] {
  return [
    ...(action ? [{ type: "item" as const, value: "action", label: action.label, onSelect: action.run }, { type: "separator" as const }] : []),
    { type: "item", value: "copy", label: "Copy message", icon: <IconCopy size={14} />, onSelect: () => copyText(text.replaceAll("`", ""), "the message") },
    { type: "separator" },
    { type: "item", value: "close", label: "Close", icon: <IconClose size={14} />, onSelect: close },
  ];
}
