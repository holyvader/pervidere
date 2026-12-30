import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconCopy, IconFile, IconNameGroups, IconPlus, IconUngroup } from "@pervidere/design-system/icons";
import { withContents } from "../../graph/folder.ts";
import { groupMembers } from "../../graph/nameGroups.ts";
import type { TreeNode } from "../../graph/tree.ts";
import { useAgent } from "../../lib/agent.ts";
import { insideFiles, setInsideFiles } from "../../lib/insideFiles.ts";
import { groupAllAgain, nameGroups, setNameGroups, ungroup } from "../../lib/nameGroups.ts";
import { diagramOpen, relationFilterOf, useExplorer } from "../../store.ts";
import { apartFromCopy } from "./elementMenu.tsx";
import { copyText, I } from "./menuParts.ts";

/** What's inside files, and Group by shared name, on or off (· the groups taken apart, grouped again): the Files section's menu, and a group's. */
export function nameGroupEntries(): MenuEntry[] {
  const root = useExplorer.getState().snapshot?.rootDir;
  if (!root) return [];
  const { on, except } = nameGroups(root);
  const inside = insideFiles(root);
  return [
    { type: "item", value: "inside-files", label: inside ? "Hide what's inside files" : "Show what's inside files", icon: <IconFile size={I} />, onSelect: () => setInsideFiles(root, !inside) },
    { type: "item", value: "name-groups", label: on ? "Stop grouping by shared name" : "Group by shared name", icon: <IconNameGroups size={I} />, onSelect: () => setNameGroups(root, !on) },
    ...(on && except.length ? [{ type: "item" as const, value: "name-groups-all", label: "Group every shared name again", icon: <IconNameGroups size={I} />, onSelect: () => groupAllAgain(root) }] : []),
  ];
}

/** What a group's rows add to the diagram: their elements, and the folders' contents. */
export const groupKeys = (group: TreeNode) => groupMembers(group).flatMap((n) => n.id ?? (n.kind === "folder" ? [n.key] : []));

/** A group's row (`Holding…`): its members all at once. It's no folder on disk, so it has no file actions. */
export function nameGroupMenu(group: TreeNode): MenuEntry[] {
  const st = useExplorer.getState();
  const s = st.snapshot;
  if (!s) return [];
  const members = groupMembers(group);
  const keys = groupKeys(group);
  const paths = members.map((n) => n.path);
  const add: MenuEntry[] = diagramOpen(st) && keys.length
    ? [{ type: "item", value: "add", label: `Add all ${keys.length} to diagram`, icon: <IconPlus size={I} />, onSelect: () => st.requestAdd(withContents(s, keys, relationFilterOf(st).libraries), `${group.name}…`) }, { type: "separator" }]
    : [];
  return apartFromCopy([
    ...add,
    { type: "item", value: "ungroup", label: `Don't group “${group.name}”`, icon: <IconUngroup size={I} />, onSelect: () => ungroup(s.rootDir, group.key) },
    ...nameGroupEntries(),
    { type: "separator" },
    {
      type: "submenu",
      value: "copy",
      label: "Copy",
      icon: <IconCopy size={I} />,
      entries: [
        { type: "item", value: "copy:names", label: "Names", onSelect: () => copyText(members.map((n) => n.name).join("\n"), "names") },
        { type: "item", value: "copy:rel", label: "Relative paths", onSelect: () => copyText(paths.join("\n"), "relative paths") },
      ],
    },
    { type: "separator" },
    {
      type: "item",
      value: "ask-claude",
      label: `Ask Claude about these ${members.length}`,
      icon: <IconAgent size={I} />,
      onSelect: () => {
        const a = useAgent.getState();
        if (!a.open) a.setOpen(true);
        a.insertText(members.map((n) => `@${n.path}${n.kind === "folder" ? "/" : ""} `).join(""));
      },
    },
  ]);
}
