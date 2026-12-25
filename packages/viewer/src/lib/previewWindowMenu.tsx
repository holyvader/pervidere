import type { MenuEntry } from "@pervidere/design-system";
import { IconMoveBack, IconMoveOut, IconViewPreview } from "@pervidere/design-system/icons";
import { bringPreviewBack, canMovePreview, movePreviewOut, showPreviewWindow } from "./previewWindow.ts";

/** Its status bar item's menu, and the window's own empty places. */
export const previewOutEntries = (): MenuEntry[] => [
  { type: "item", value: "show-window", label: "Show Its Window", icon: <IconViewPreview size={14} />, onSelect: showPreviewWindow },
  { type: "item", value: "bring-back", label: "Bring Live preview Back", icon: <IconMoveBack size={14} />, onSelect: bringPreviewBack },
];
/** In the docked preview's menus: out into a window of its own (the desktop app only). */
export const moveOutEntries = (can = canMovePreview()): MenuEntry[] => (can ? [{ type: "item", value: "move-out", label: "Move to a New Window", icon: <IconMoveOut size={14} />, onSelect: () => void movePreviewOut() }] : []);
