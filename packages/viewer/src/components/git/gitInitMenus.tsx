import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconBranch, IconRescan } from "@pervidere/design-system/icons";
import { canInitRepository, initRepository } from "../../lib/gitInit.ts";
import { groups, I } from "../menus/elementMenu.tsx";
import { pathCopySubmenu, revealEntries } from "../menus/fileMenu.tsx";
import { askClaudeAbout } from "../menus/textMenu.tsx";

/*
 * The "not a git repository" places (the Changes view's note, the Git panel's empty state; owner
 * feedback OF2): their right-click menu, in the shared group order: the place's own actions
 * (Initialize Git Repository, Refresh) · Copy ▸ / Reveal · Ask Claude. Nothing destructive.
 * Tested in test/gitInit.test.ts; right-clicked in e2e/gitInit.ts.
 */

/** The menu of a "not a git repository" place for the project folder `dir`. */
export function noRepoMenu(dir: string, refresh: () => void): MenuEntry[] {
  return groups(
    [
      { type: "item", value: "git-init", label: "Initialize Git Repository", icon: <IconBranch size={I} />, disabled: !canInitRepository(), onSelect: () => void initRepository() },
      { type: "item", value: "refresh", label: "Refresh", icon: <IconRescan size={I} />, onSelect: refresh },
    ],
    [pathCopySubmenu(dir, { root: dir }), ...revealEntries(dir, dir)],
    [{ type: "item", value: "ask", label: "Ask Claude about setting up git here", icon: <IconAgent size={I} />, onSelect: () => askClaudeAbout(`setting up a git repository for the project in ${dir}`) }],
  );
}
