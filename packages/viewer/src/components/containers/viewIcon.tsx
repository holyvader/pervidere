import { IconAgent, IconDetails, IconDiff, IconFiles, IconSearch } from "@pervidere/design-system/icons";
import { isPanelView, keyOfView, panelOf } from "../../lib/panels.ts";
import { sideViewItem } from "../../lib/pluginBridge.ts";
import type { ViewId } from "../../lib/viewLayout.ts";
import { PluginIcon } from "../plugins/pluginIcon.tsx";

/** A view's icon (the rail, the activity bar's moved-in items). */
export function ViewIcon({ id, size = 16 }: { id: ViewId; size?: number }) {
  if (id === "details") return <IconDetails size={size} />;
  if (id === "claude") return <IconAgent size={size} />;
  if (id === "project") return <IconFiles size={size} />;
  if (id === "search") return <IconSearch size={size} />;
  if (id === "diff") return <IconDiff size={size} />;
  if (isPanelView(id)) return <PluginIcon name={panelOf(keyOfView(id))?.icon ?? "list"} tone={null} size={size} />;
  const item = id.startsWith("plugin:") ? sideViewItem(id.slice("plugin:".length)) : undefined;
  return <PluginIcon name={item?.decl.icon} tone={null} size={size} />;
}
