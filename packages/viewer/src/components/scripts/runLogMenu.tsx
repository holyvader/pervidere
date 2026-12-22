import type { MenuEntry } from "@pervidere/design-system";
import { IconClear } from "@pervidere/design-system/icons";
import { keyHint } from "../../lib/keymap.ts";
import { copyText, groups } from "../menus/elementMenu.tsx";
import { selectionGroup } from "../menus/textMenu.tsx";

/** ⌃L (Ctrl+L elsewhere): clear the output, as in a shell. */
export const isClearKey = (e: Pick<KeyboardEvent, "code" | "ctrlKey" | "shiftKey" | "metaKey" | "altKey">) => e.ctrlKey && !e.shiftKey && !e.metaKey && !e.altKey && e.code === "KeyL";

/** A run output's menu (RunLog): Open at line · Copy path:line on a link, the selection, Copy all / Select all, Clear last. */
export function runLogMenu(o: { at?: { file: string; line: number; col?: number }; onLink?: (file: string, line: number, col?: number) => void; selection: string; log: string; selectAll: () => void; onClear?: () => void }): MenuEntry[] {
  const { at, onLink } = o;
  return groups(
    at && onLink ? [{ type: "item", value: "open-at", label: "Open at line", onSelect: () => onLink(at.file, at.line, at.col) }, { type: "item", value: "copy-line", label: "Copy path:line", onSelect: () => copyText(`${at.file}:${at.line}`, "path and line") }] : [],
    selectionGroup(o.selection),
    [
      { type: "item", value: "copy-all", label: "Copy all output", disabled: !o.log, onSelect: () => copyText(o.log, "the output") },
      { type: "item", value: "select-all", label: "Select all", disabled: !o.log, onSelect: o.selectAll },
    ],
    // destructive last, in a group of its own (CLAUDE.md group order)
    o.onClear ? [{ type: "item", value: "clear", label: "Clear output", icon: <IconClear size={14} />, hint: keyHint("clearOutput"), disabled: !o.log, onSelect: o.onClear } as MenuEntry] : [],
  );
}

