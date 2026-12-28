import type { MenuEntry } from "@pervidere/design-system";
import { IconNewTab } from "@pervidere/design-system/icons";
import { nodeIcon } from "../../lib/kinds.tsx";
import { useExplorer } from "../../store.ts";
import { isFileView } from "../../lib/viewModel.ts";
import { openDetails } from "../../lib/openDetails.ts";
import { openNodeInCode, useCodeEditor } from "../../lib/codeEditor.ts";
import { elementMenu } from "../menus/elementMenu.tsx";

const I = 14;

/**
 * An element's right-click menu in the render tree and call tree: the shared element menu
 * (menus/elementMenu.tsx) with the view's own group (opening a branch, a tab…). Nothing about the
 * diagram: there's none to change here.
 */
export function viewMenuEntries(id: string, own: MenuEntry[] = []): MenuEntry[] {
  // (with "Open its file" there, the dialog with the same file's code is one too many)
  const opens = own.some((e) => e.type === "item" && e.value === "open-file");
  return elementMenu(id, { own }).filter((e) => !opens || e.type !== "item" || e.value !== "file-code");
}

/**
 * "Open its file": a tree row's element in its own file's tab, in the same view (design: per-file
 * views: the tabs are files). Only for an element of another file than the one shown.
 */
export function pinEntry(id: string): MenuEntry | undefined {
  const st = useExplorer.getState();
  const n = st.snapshot?.nodes[id];
  if (!isFileView(st.viewMode) || !n || n.kind === "external" || n.kind === "route" || !n.filePath) return undefined;
  if (useCodeEditor.getState().active === n.filePath) return undefined;
  return { type: "item", value: "open-file", label: "Open its file", icon: <IconNewTab size={I} />, hint: n.filePath.split("/").pop(), onSelect: () => openNodeInCode(id) };
}

/** What a ƒ / {} / ⚓ count stands for, as a menu: a click shows one's details. */
export function usesMenuEntries(ids: string[]): MenuEntry[] {
  const s = useExplorer.getState().snapshot;
  return ids.map((id) => {
    const n = s?.nodes[id];
    const Icon = n ? nodeIcon(n) : undefined;
    return { type: "item", value: id, label: n?.name ?? id, icon: Icon ? <Icon size={I} /> : undefined, hint: n?.filePath.split("/").pop(), onSelect: () => openDetails(id) };
  });
}
