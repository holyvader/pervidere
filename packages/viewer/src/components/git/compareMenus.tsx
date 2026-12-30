import type { MenuEntry } from "@pervidere/design-system";
import { IconHistory } from "@pervidere/design-system/icons";
import { showRefHistory } from "../../lib/gitLog.ts";
import { openInBrowser } from "../../lib/pluginLinks.ts";
import { useExplorer } from "../../store.ts";
import { copyText } from "../menus/menuParts.ts";

/** A link in Compare's field: Compare with the latest main · Open in browser │ Copy link. */
export function compareLinkMenu(url: string, base: string | undefined, compare?: () => void): MenuEntry[] {
  return [
    ...(compare ? [{ type: "item" as const, value: "compare", label: `Compare with the latest ${base}`, onSelect: compare }] : []),
    { type: "item", value: "open-browser", label: "Open in browser", onSelect: () => openInBrowser(url) },
    { type: "separator" },
    { type: "item", value: "copy-link", label: "Copy link", onSelect: () => copyText(url, "the link") },
  ];
}

/** A branch row of the Compare list: Compare · Show history in the Git log │ Copy branch name. */
export function compareBranchMenu({ name, title, gitRef, onPick }: { name: string; title?: string; gitRef: string; onPick: () => void }): MenuEntry[] {
  return [
    { type: "item", value: "compare", label: "Compare", onSelect: onPick },
    { type: "item", value: "git-history", label: "Show history in the Git log", icon: <IconHistory size={14} />, onSelect: () => showRefHistory(gitRef, useExplorer.getState().snapshot?.rootDir) },
    { type: "separator" },
    { type: "item", value: "copy", label: "Copy branch name", onSelect: () => copyText(title ?? name, "the branch") },
  ];
}
