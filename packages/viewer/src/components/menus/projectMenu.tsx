import type { MenuEntry } from "@rae/design-system";
import { IconCode, IconCopy } from "@rae/design-system/icons";
import { openCode } from "../../lib/codeEditor.ts";
import { switchTo } from "../../lib/openProjects.ts";
import { projectName } from "../../lib/paths.ts";
import { packageLabel, useProjectLabels } from "../../lib/projectLabels.ts";
import { useExplorer } from "../../store.ts";
import { copyText, groups, I } from "./elementMenu.tsx";
import { revealEntries } from "./fileMenu.tsx";

/*
 * The menu of a project wherever it is named (a project tab, the folder switcher, a recent folder,
 * Manage projects): navigate · the place's own · Open package.json · Copy ▸ / Reveal · destructive.
 */

/** Opens the project's package.json in the Code view (switching to the project first). */
export async function openPackageJson(root: string) {
  if (useExplorer.getState().snapshot?.rootDir !== root) await switchTo(root);
  if (useExplorer.getState().snapshot?.rootDir !== root) return;
  const st = useExplorer.getState();
  if (st.viewMode !== "code" && st.beside !== "code") st.setViewMode("code");
  openCode({ file: "package.json", line: 1 });
}

/** Copy ▸ Name (as shown) · Package name · Folder name · Absolute path. */
export function projectCopySubmenu(root: string): MenuEntry {
  const pkg = useProjectLabels.getState().pkgs[root];
  const label = packageLabel(root, pkg);
  const folder = projectName(root);
  const entries: MenuEntry[] = [
    { type: "item", value: "copy:label", label: "Name", onSelect: () => copyText(label, "name") },
    ...(pkg?.name && pkg.name !== label ? [{ type: "item" as const, value: "copy:pkg", label: "Package name", onSelect: () => copyText(pkg.name!, "package name") }] : []),
    ...(folder !== label ? [{ type: "item" as const, value: "copy:folder", label: "Folder name", onSelect: () => copyText(folder, "folder name") }] : []),
    { type: "item", value: "copy:abs", label: "Absolute path", onSelect: () => copyText(root, "path") },
  ];
  return { type: "submenu", value: "copy", label: "Copy", icon: <IconCopy size={I} />, entries };
}

export interface ProjectMenuParts {
  /** First group: Switch to it / Open… */
  navigate?: MenuEntry[];
  /** The place's own actions (Close, Close others…, Select). */
  own?: MenuEntry[];
  destructive?: MenuEntry[];
}

/** The project menu's entries for `root`. */
export function projectMenuEntries(root: string, parts: ProjectMenuParts = {}): MenuEntry[] {
  const pkg = useProjectLabels.getState().pkgs[root];
  return groups(
    parts.navigate ?? [],
    parts.own ?? [],
    // null: read, and the folder has no package.json (undefined: not read yet: offered, it may have one)
    pkg === null ? [] : [{ type: "item", value: "open-package", label: "Open package.json", icon: <IconCode size={I} />, onSelect: () => void openPackageJson(root) }],
    [projectCopySubmenu(root), ...revealEntries(root, root)],
    parts.destructive ?? [],
  );
}

/** Which tabs a Close others / to the right / all closes. */
export function tabsToClose(order: string[], root: string, which: "others" | "right" | "all"): string[] {
  if (which === "all") return [...order];
  if (which === "others") return order.filter((r) => r !== root);
  return order.slice(order.indexOf(root) + 1);
}

/** A project tab's menu: Switch to it · Close… · Open package.json · Copy ▸ / Reveal. */
export function tabMenuEntries(root: string, t: { selected: boolean; last: boolean; count: number; switchTo: () => void; close: (root: string) => void; closeMany: (which: "others" | "right" | "all") => void }) {
  return projectMenuEntries(root, {
    navigate: t.selected ? [] : [{ type: "item", value: "open", label: "Switch to it", onSelect: t.switchTo }],
    own: [
      { type: "item", value: "close", label: "Close", onSelect: () => t.close(root) },
      { type: "item", value: "close-others", label: "Close others", disabled: t.count < 2, onSelect: () => t.closeMany("others") },
      { type: "item", value: "close-right", label: "Close to the right", disabled: t.last, onSelect: () => t.closeMany("right") },
      { type: "item", value: "close-all", label: "Close all", onSelect: () => t.closeMany("all") },
    ],
  });
}

/** A Manage projects row's menu: Select · Open package.json · Copy ▸ / Reveal · Remove…. */
export function manageRowEntries(dir: string, r: { selected: boolean; toggle: (on: boolean) => void; remove: () => void }) {
  return projectMenuEntries(dir, {
    own: [{ type: "item", value: "select", label: r.selected ? "Deselect" : "Select", onSelect: () => r.toggle(!r.selected) }],
    destructive: [{ type: "item", value: "remove", label: "Remove…", onSelect: r.remove }],
  });
}
