import type { MenuEntry } from "@pervidere/design-system";
import { IconCheck, IconClose, IconPlus } from "@pervidere/design-system/icons";
import type { TreeNode } from "../../graph/tree.ts";
import { copySubmenu } from "../menus/elementMenu.tsx";
import { groups, I } from "../menus/menuParts.ts";

/** Add elements' right-click menu: on a row (tick it, copy) and anywhere else in it. */
export function addElementsMenu(o: { node?: TreeNode; ticked?: boolean; count: number; onToggle?: () => void; onAdd: () => void; onClear: () => void; onCancel: () => void }): MenuEntry[] {
  const id = o.node?.id ?? (o.node?.kind === "folder" ? o.node.key : undefined);
  return groups(
    o.onToggle && [{ type: "item", value: "tick", label: o.ticked ? "Untick" : o.node?.children.length ? "Tick with everything in it" : "Tick", icon: <IconCheck size={I} />, hint: "Space", onSelect: o.onToggle }],
    [
      { type: "item", value: "add", label: o.count ? `Add ${o.count} to the diagram` : "Add to the diagram", icon: <IconPlus size={I} />, disabled: !o.count, onSelect: o.onAdd },
      { type: "item", value: "untick-all", label: "Untick all", disabled: !o.count, onSelect: o.onClear },
    ],
    id ? [copySubmenu([id])].filter((e): e is MenuEntry => !!e) : [],
    [{ type: "item", value: "cancel", label: "Cancel", icon: <IconClose size={I} />, hint: "Esc", onSelect: o.onCancel }],
  );
}
