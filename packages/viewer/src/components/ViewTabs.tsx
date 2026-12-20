import { ContextMenu, type MenuEntry, SegmentedControl } from "@rae/design-system";
import { useState } from "react";
import { MOD, VIEWS } from "../lib/views.tsx";
import { isBesideView, useExplorer, type ViewMode } from "../store.ts";
import { isFileView } from "../lib/viewModel.ts";
import "./viewTabs.css";

/*
 * The main views as a switch (the app's one SegmentedControl, never tabs) at the start of every
 * view's editor tab strip: the current one named, the others an icon (name and key in the tooltip),
 * the view open beside outlined. ⌘1 – ⌘5 switch from anywhere (App.tsx, `viewByKey` in lib/views.tsx).
 */

export function ViewTabs() {
  const mode = useExplorer((s) => s.viewMode);
  const beside = useExplorer((s) => s.beside);
  // right-click Code or Live preview: open it beside the view (VS Code's "Open to the Side")
  const [menu, setMenu] = useState<{ view: ViewMode; at: { x: number; y: number } }>();
  const menuEntries = (v: ViewMode): MenuEntry[] => {
    const st = useExplorer.getState();
    if (!isBesideView(v)) return [];
    return v === beside
      ? [
          { type: "item", value: "main", label: "Make it the main view", onSelect: () => st.setViewMode(v) },
          { type: "item", value: "close", label: "Close it beside", onSelect: () => st.setBeside(undefined) },
        ]
      : [{ type: "item", value: "side", label: "Open to the side", hint: v === "code" ? `${MOD}\\` : undefined, onSelect: () => st.setBeside(v) }];
  };
  return (
    <>
      <SegmentedControl
        label="View"
        className="rae-viewswitch"
        compact
        labelClassName="rae-narrow-hide"
        value={mode}
        onValueChange={(v) => {
          // a file view: the focused group's view too, and the main view
          if (isFileView(v)) useExplorer.getState().setFileView(v);
          useExplorer.getState().setViewMode(v as ViewMode);
        }}
        onSegmentContextMenu={(v, e) => {
          if (!isBesideView(v as ViewMode)) return;
          e.preventDefault();
          setMenu({ view: v as ViewMode, at: { x: e.clientX, y: e.clientY } });
        }}
        options={VIEWS.map((v, i) => ({
          value: v.value,
          label: v.label,
          icon: v.icon,
          marked: v.value === beside,
          tooltip: (
            <span>
              <b>{v.label}</b> · {MOD}
              {i + 1}
              <br />
              {v.hint}
            </span>
          ),
        }))}
      />
      <ContextMenu at={menu?.at ?? null} onClose={() => setMenu(undefined)} entries={menu ? menuEntries(menu.view) : []} />
    </>
  );
}
