import { useExplorer } from "../store.ts";
import { panelMenuEntries } from "./fileViewMenus.ts";
import { moveOutEntries } from "./previewWindowMenu.tsx";
import { PANEL_WIDTH, type PanelId } from "./viewModel.ts";

/** A right panel's menu (Hide it, the other panel, Reset the width): its title's, and the Live preview's address bar row. */
export function dockPanelMenu(id: PanelId): ReturnType<typeof panelMenuEntries> {
  const st = useExplorer.getState();
  return [...(id === "preview" ? moveOutEntries() : []), ...panelMenuEntries({ id, panels: st.panels, onPanel: (p) => useExplorer.getState().setPanel(p), onResetWidth: () => useExplorer.getState().setPanelWidth(PANEL_WIDTH), max: st.dockMax, onMax: st.setDockMax })];
}
