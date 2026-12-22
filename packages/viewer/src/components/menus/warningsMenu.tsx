import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconClose, IconCopy, IconFile, IconSettings, IconTrash, IconWarning } from "@pervidere/design-system/icons";
import { openPlainFile } from "../../lib/codeEditor.ts";
import { type AppWarning, clearWarnings, dropWarnings, warningText } from "../../lib/warnings.ts";
import { useExplorer } from "../../store.ts";
import { I, copyText } from "./elementMenu.tsx";
import { pathCopySubmenu } from "./fileMenu.tsx";
import { askClaudeAbout } from "./textMenu.tsx";

/*
 * The status bar's warnings (WarningsChip): the chip's menu, a row's and the dropdown's empty
 * area's, in the standing order: navigate · the place's own · copy · Ask Claude · destructive last.
 */

const openEditorSettings = () => useExplorer.getState().setSettingsOpen(true, "Editor");
const subEntries = (e: MenuEntry): MenuEntry[] => (e.type === "submenu" ? e.entries : []);
const allText = (list: AppWarning[]) => list.map(warningText).join("\n\n");

/** One warning: Open its file · Formatter settings · Copy ▸ · Ask Claude · Dismiss. */
export function warningEntries(w: AppWarning): MenuEntry[] {
  return [
    ...(w.file ? [{ type: "item" as const, value: "open", label: `Open ${w.file.split("/").pop()}`, icon: <IconFile size={I} />, onSelect: () => openPlainFile(w.file!) }] : []),
    { type: "item", value: "settings", label: "Formatter settings…", icon: <IconSettings size={I} />, onSelect: openEditorSettings },
    { type: "separator" },
    {
      type: "submenu",
      value: "copy",
      label: "Copy",
      icon: <IconCopy size={I} />,
      entries: [
        { type: "item", value: "copy-all", label: "Message and details", onSelect: () => copyText(warningText(w), "the warning") },
        ...(w.detail ? [{ type: "item" as const, value: "copy-detail", label: "Details only", onSelect: () => copyText(w.detail!, "the details") }] : []),
        ...(w.file ? [{ type: "separator" as const }, ...subEntries(pathCopySubmenu(w.file))] : []),
      ],
    },
    { type: "separator" },
    { type: "item", value: "ask", label: "Ask Claude about this warning", icon: <IconAgent size={I} />, onSelect: () => askClaudeAbout(warningText(w)) },
    { type: "separator" },
    { type: "item", value: "dismiss", label: "Dismiss", icon: <IconClose size={I} />, onSelect: () => dropWarnings(w.key) },
  ];
}

/** The chip, and the dropdown's empty area: Show warnings (chip only) · Copy all · Clear all. */
export function warningsAreaEntries(list: AppWarning[], show?: () => void): MenuEntry[] {
  return [
    ...(show ? [{ type: "item" as const, value: "show", label: "Show warnings", icon: <IconWarning size={I} />, onSelect: show }, { type: "separator" as const }] : []),
    { type: "item", value: "settings", label: "Formatter settings…", icon: <IconSettings size={I} />, onSelect: openEditorSettings },
    { type: "separator" },
    { type: "item", value: "copy-all", label: "Copy all warnings", icon: <IconCopy size={I} />, disabled: !list.length, onSelect: () => copyText(allText(list), list.length === 1 ? "the warning" : `${list.length} warnings`) },
    { type: "separator" },
    { type: "item", value: "ask", label: "Ask Claude about these warnings", icon: <IconAgent size={I} />, disabled: !list.length, onSelect: () => askClaudeAbout(allText(list)) },
    { type: "separator" },
    { type: "item", value: "clear", label: "Clear all warnings", icon: <IconTrash size={I} />, disabled: !list.length, onSelect: clearWarnings },
  ];
}
