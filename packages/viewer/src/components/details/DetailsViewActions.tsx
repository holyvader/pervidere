import { ActionIconButton } from "@pervidere/design-system";
import { IconViewOptions } from "@pervidere/design-system/icons";
import { openMenuBelow } from "../../lib/menuHost.ts";
import { useExplorer } from "../../store.ts";
import { showInSubmenu } from "../menus/elementMenu.tsx";

/**
 * "Show in", beside the details' path: one icon with the views this element can be opened in, the same
 * menu as Show in ▸ on a right-click (the view on screen left out).
 */
export function DetailsViewActions({ id }: { id: string }) {
  const node = useExplorer((s) => s.snapshot?.nodes[id]);
  if (!node || node.kind === "external") return null;
  return (
    <ActionIconButton
      label="Show in"
      icon={<IconViewOptions />}
      size="2xs"
      color="fg.subtle"
      aria-haspopup="menu"
      onClick={(e) => {
        const menu = showInSubmenu(id);
        if (menu?.type === "submenu") openMenuBelow(e.currentTarget, menu.entries, "Show in");
      }}
    />
  );
}
