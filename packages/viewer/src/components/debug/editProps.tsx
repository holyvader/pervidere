import type { MenuEntry } from "@pervidere/design-system";
import { IconDebug, IconEdit } from "@pervidere/design-system/icons";
import { editLiveProps, showLiveValues } from "../../lib/liveProps.ts";
import { usePreviewDebug } from "../../lib/previewDebug.ts";
import { useExplorer } from "../../store.ts";

/** The element's Edit props entry, when it's a component on the live preview's page (else none). */
export function editPropsEntries(id: string, inst?: number): MenuEntry[] {
  const node = useExplorer.getState().snapshot?.nodes[id];
  const where = usePreviewDebug.getState().pageNodes[id];
  if (node?.kind !== "component" || !where) return [];
  if (where === "server")
    return [{ type: "item", value: "live-props", label: "Show live props", icon: <IconDebug size={14} />, note: "A server component: its props are read only here", onSelect: () => showLiveValues(id) }];
  return [{ type: "item", value: "edit-props", label: "Edit props…", icon: <IconEdit size={14} />, ...(usePreviewDebug.getState().on ? {} : { note: "Turns on Debug in the Live preview" }), onSelect: () => editLiveProps(id, inst) }];
}
