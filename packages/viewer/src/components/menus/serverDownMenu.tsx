import type { MenuEntry } from "@pervidere/design-system";
import { IconClose, IconCopy, IconRescan, IconWarning } from "@pervidere/design-system/icons";
import { checkServer, hideServerNotice } from "../../lib/serverLink.ts";
import { copyText } from "./menuParts.ts";

/** The notice's right-click menu: what its buttons do (`at`: the strip can be hidden, the status bar's item brings it back). */
export function serverDownEntries(log: string, at?: "strip" | "status"): MenuEntry[] {
  return [
    { type: "item", value: "retry", label: "Try again", icon: <IconRescan size={14} />, onSelect: () => void checkServer() },
    ...(at === "strip" ? [{ type: "item" as const, value: "hide", label: "Hide", icon: <IconClose size={14} />, onSelect: () => hideServerNotice() }] : []),
    ...(at === "status" ? [{ type: "item" as const, value: "show", label: "Show the notice", icon: <IconWarning size={14} />, onSelect: () => hideServerNotice(false) }] : []),
    ...(log ? [{ type: "separator" as const }, { type: "item" as const, value: "copy-log", label: "Copy the log's path", icon: <IconCopy size={14} />, onSelect: () => copyText(log, "the log's path") }] : []),
  ];
}
