import type { MenuEntry } from "@pervidere/design-system";
import { IconCheck, IconKeyboard } from "@pervidere/design-system/icons";
import { openPalette } from "../lib/codeEditor.ts";
import { openViewKeys, STATUS_ITEMS, type StatusItemId, statusItemShown, toggleStatusItem, useViewKeys } from "../lib/statusItems.ts";
import { groups, I, later } from "./menus/menuParts.ts";

/** A ticked or empty place before a label, so the names line up. */
const tick = (on: boolean) => <IconCheck size={I} style={on ? undefined : { visibility: "hidden" }} aria-hidden />;
const toggle = (id: StatusItemId, label: string): MenuEntry => {
  const on = statusItemShown(id);
  return { type: "item", value: `show:${id}`, label, icon: tick(on), hint: on ? "shown" : undefined, onSelect: () => toggleStatusItem(id) };
};

/** Right-click on the status bar: what it shows, and the keys of the view. */
export function statusBarMenu(): MenuEntry[] {
  return groups(
    [{ type: "label", label: "Show in the status bar" }, ...STATUS_ITEMS.map((i) => toggle(i.id, i.label))],
    useViewKeys.getState().parts.length ? [{ type: "item", value: "keys", label: "Keys for this view", icon: <IconKeyboard size={I} />, onSelect: later(openViewKeys) }] : [],
  );
}

/** A click on “Ln 14, Col 1”: go to a line, and how the file is written. */
export function lineMenu({ eol, indent }: { eol?: string; indent?: string }): MenuEntry[] {
  return groups(
    [{ type: "item", value: "line", label: "Go to line…", onSelect: later(() => openPalette("line")) }],
    [
      ...(eol ? [{ type: "item" as const, value: "eol", label: "Line endings", hint: eol, disabled: true, onSelect: () => {} }] : []),
      ...(indent ? [{ type: "item" as const, value: "indent", label: "Indentation", hint: indent, disabled: true, onSelect: () => {} }] : []),
    ],
    [toggle("format", "Show line endings and spaces")],
  );
}
