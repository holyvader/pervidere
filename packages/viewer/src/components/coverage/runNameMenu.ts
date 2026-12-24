import type { MenuEntry } from "@pervidere/design-system";
import { closeRunName, runNameOk } from "../../lib/runName.ts";
import { copyText } from "../menus/elementMenu.tsx";

/** The dialog's menu: Keep / Rename · Cancel │ Copy the name. */
export function renameRunMenu(name: string, save: () => void, pinned: boolean): MenuEntry[] {
  return [
    { type: "item", value: "save", label: pinned ? "Rename" : "Keep as a baseline", onSelect: save, disabled: !runNameOk(name) },
    { type: "item", value: "cancel", label: "Cancel", onSelect: closeRunName },
    { type: "separator" },
    { type: "item", value: "copy", label: "Copy the name", onSelect: () => copyText(name, "the name"), disabled: !name },
  ];
}
