import type { MenuEntry } from "@pervidere/design-system";
import { IconEdit, IconKey, IconPlus, IconTrash } from "@pervidere/design-system/icons";
import type { PreviewLogin } from "@pervidere/schema";
import { groups } from "./elementMenu.tsx";

/** The key button's menu, also "Logins" in the address bar's menus: fill · save, edit · delete last. */
export interface LoginMenuContext {
  logins: PreviewLogin[];
  /** A page is on screen to fill in. */
  connected: boolean;
  fill: (l: PreviewLogin) => void;
  /** The dialog: a new login, or a saved one. */
  edit: (l?: PreviewLogin) => void;
  remove: (l: PreviewLogin) => void;
}

export function loginMenu(c: LoginMenuContext): MenuEntry[] {
  const each = (what: string, run: (l: PreviewLogin) => void): MenuEntry[] => c.logins.map((l) => ({ type: "item", value: `${what}-${l.id}`, label: l.username, hint: l.project, onSelect: () => run(l) }));
  return groups(
    c.logins.map((l) => ({ type: "item", value: `fill-${l.id}`, label: `Fill in ${l.username}`, hint: l.project, icon: <IconKey size={14} />, disabled: !c.connected, onSelect: () => c.fill(l) })),
    [
      { type: "item", value: "login-new", label: "Save a login…", icon: <IconPlus size={14} />, onSelect: () => c.edit() },
      ...(c.logins.length ? [{ type: "submenu" as const, value: "login-edit", label: "Edit", icon: <IconEdit size={14} />, entries: each("edit", c.edit) }] : []),
    ],
    c.logins.length ? [{ type: "submenu", value: "login-delete", label: "Delete", icon: <IconTrash size={14} />, entries: each("delete", c.remove) }] : [],
  );
}
