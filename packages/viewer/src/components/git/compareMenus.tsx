import type { MenuEntry } from "@pervidere/design-system";
import { IconHistory } from "@pervidere/design-system/icons";
import { showRefHistory } from "../../lib/gitLog.ts";
import { useExplorer } from "../../store.ts";
import { copyText } from "../menus/elementMenu.tsx";

/** A branch row of the Compare list: Compare · Show history in the Git log │ Copy branch name. */
export function compareBranchMenu({ name, title, gitRef, onPick }: { name: string; title?: string; gitRef: string; onPick: () => void }): MenuEntry[] {
  return [
    { type: "item", value: "compare", label: "Compare", onSelect: onPick },
    { type: "item", value: "git-history", label: "Show history in the Git log", icon: <IconHistory size={14} />, onSelect: () => showRefHistory(gitRef, useExplorer.getState().snapshot?.rootDir) },
    { type: "separator" },
    { type: "item", value: "copy", label: "Copy branch name", onSelect: () => copyText(title ?? name, "the branch") },
  ];
}
