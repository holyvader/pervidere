import type { MenuEntry } from "@pervidere/design-system";
import { IconCopy, IconRescan } from "@pervidere/design-system/icons";
import { checkServer } from "../../lib/serverLink.ts";
import { copyText } from "./elementMenu.tsx";

/** The notice's right-click menu: what its buttons do. */
export function serverDownEntries(log: string): MenuEntry[] {
  return [
    { type: "item", value: "retry", label: "Try again", icon: <IconRescan size={14} />, onSelect: () => void checkServer() },
    ...(log ? [{ type: "separator" as const }, { type: "item" as const, value: "copy-log", label: "Copy the log's path", icon: <IconCopy size={14} />, onSelect: () => copyText(log, "the log's path") }] : []),
  ];
}
