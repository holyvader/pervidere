import type { MenuEntry } from "@pervidere/design-system";
import { IconDebug, IconEdit } from "@pervidere/design-system/icons";
import { useAgent } from "../../lib/agent.ts";
import { usePreviewDebug } from "../../lib/previewDebug.ts";
import { useExplorer } from "../../store.ts";
import { showDetails } from "../views/showDetails.ts";

/*
 * Edit props, wherever a component on the live preview's page is (Bart: "I didn't see any option to
 * change props"): its right-click menu on the page and in every view, the details' button, the
 * palette. Debug is turned on if it was off (a one-line note says so), the details show the
 * component, and the Edit modal (EditPropsHost) opens once the page has sent its values. A server
 * component's props can't be set: its entry shows them read only instead.
 */

const NOTE = "Debug turned on in the Live preview: the details show the live props, hooks and renders of the component you select";

/** Turns Debug on (with the note) if it's off. */
export function turnDebugOn() {
  const d = usePreviewDebug.getState();
  if (d.on) return;
  d.setOn(true);
  useExplorer.getState().notify(NOTE);
}

/** Shows the component in the details (the Details tab, not Claude's), Debug on. */
export function showLiveValues(id: string) {
  turnDebugOn();
  if (useAgent.getState().open) useAgent.getState().setOpen(false);
  useExplorer.getState().setDetailsOpen(true);
  const st = useExplorer.getState();
  if ((st.inspectedId ?? st.selectedId) !== id) showDetails(id);
}

/** Edit props of a component on the page (`inst`: that instance, else the first). */
export function editLiveProps(id: string, inst?: number) {
  showLiveValues(id);
  usePreviewDebug.setState({ editFor: { id, inst, at: Date.now() } });
}

/** The element's Edit props entry, when it's a component on the live preview's page (else none). */
export function editPropsEntries(id: string, inst?: number): MenuEntry[] {
  const node = useExplorer.getState().snapshot?.nodes[id];
  const where = usePreviewDebug.getState().pageNodes[id];
  if (node?.kind !== "component" || !where) return [];
  if (where === "server")
    return [{ type: "item", value: "live-props", label: "Show live props", icon: <IconDebug size={14} />, note: "A server component: its props are read only here", onSelect: () => showLiveValues(id) }];
  return [{ type: "item", value: "edit-props", label: "Edit props…", icon: <IconEdit size={14} />, ...(usePreviewDebug.getState().on ? {} : { note: "Turns on Debug in the Live preview" }), onSelect: () => editLiveProps(id, inst) }];
}

/** The palette's Debug commands: Edit props of the element shown, when it's on the page; Debug on / off while the preview is open. */
export function debugCommands(): { id: string; label: string; detail?: string; run: () => void }[] {
  const st = useExplorer.getState();
  const d = usePreviewDebug.getState();
  const shown = st.inspectedId ?? st.selectedId;
  const node = shown ? st.snapshot?.nodes[shown] : undefined;
  const where = shown ? d.pageNodes[shown] : undefined;
  const out: { id: string; label: string; detail?: string; run: () => void }[] = [];
  if (shown && node?.kind === "component" && where)
    out.push(where === "server" ? { id: "debug.liveProps", label: `Debug: Show Live Props of ${node.name}`, detail: "server component: read only", run: () => showLiveValues(shown) } : { id: "debug.editProps", label: `Debug: Edit Props of ${node.name}…`, run: () => editLiveProps(shown) });
  if (d.bridge) out.push({ id: "debug.previewToggle", label: d.on ? "Debug: Turn Off Debug in the Live Preview" : "Debug: Turn On Debug in the Live Preview", run: () => (d.on ? d.setOn(false) : turnDebugOn()) });
  return out;
}
