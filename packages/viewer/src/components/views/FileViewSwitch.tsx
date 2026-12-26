import { ContextMenu, SegmentedControl } from "@pervidere/design-system";
import { IconViewDiagram, IconViewPreview } from "@pervidere/design-system/icons";
import { useState } from "react";
import { focusGroup } from "../../lib/codeEditor.ts";
import { NO_PAGES, onlyServes } from "../../graph/served.ts";
import { fileCan, noViewWhy } from "../../lib/fileViews.ts";
import { effectiveView, type FileView, type GroupSide } from "../../lib/viewModel.ts";
import { FILE_VIEW_ORDER, fileViewMenuEntries, keyOf, viewOf } from "../../lib/fileViewMenus.ts";
import { useExplorer } from "../../store.ts";
import { openAppRoot } from "../../lib/commands.ts";
import { ToolIcon } from "../StatusBar.tsx";
import "./fileViewSwitch.css";

/**
 * A group's view of its file (design: per-file views): Code, Render tree or Call tree, at the start
 * of the group's tab strip. The group remembers the last one picked; a file without it shows Code
 * and the remembered view is outlined (it comes back on the next file that has it).
 */
export function FileViewSwitch({ side, file }: { side: GroupSide; file?: string }) {
  const snapshot = useExplorer((s) => s.snapshot);
  const index = useExplorer((s) => s.index);
  const remembered = useExplorer((s) => s.groupViews[side]);
  const panels = useExplorer((s) => s.panels);
  const can = fileCan(snapshot, index, file);
  const shown = file ? effectiveView(remembered, can) : remembered;
  const [menu, setMenu] = useState<{ x: number; y: number }>();
  const pick = (v: FileView) => {
    focusGroup(side);
    useExplorer.getState().setFileView(v, side);
  };
  const open = (e: { preventDefault: () => void; stopPropagation: () => void; clientX: number; clientY: number }) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY });
  };
  return (
    <span className="pv-fileview-switch" data-menu="" onContextMenu={open}>
      <SegmentedControl
        label="View of this file"
        className="pv-viewswitch"
        compact
        labelClassName="pv-narrow-hide"
        value={shown}
        onValueChange={(v) => pick(v as FileView)}
        onSegmentContextMenu={(_v, e) => open(e)}
        options={FILE_VIEW_ORDER.map((v) => {
          const lacks = v !== "code" && !!file && !can[v];
          return {
            value: v,
            label: viewOf(v).label,
            icon: viewOf(v).icon,
            disabled: lacks,
            // the remembered view the file lacks: outlined, it comes back on the next file
            marked: lacks && v === remembered,
            tooltip: (
              <span>
                <b>{viewOf(v).label}</b> · {keyOf(v)}
                <br />
                {lacks && file ? noViewWhy(v as "tree" | "calls", file) : viewOf(v).hint}
              </span>
            ),
          };
        })}
      />
      <ContextMenu
        at={menu ?? null}
        onClose={() => setMenu(undefined)}
        title="View"
        entries={menu ? fileViewMenuEntries({ file, shown, can, onView: pick, panels, onPanel: (p) => useExplorer.getState().setPanel(p), onAppRoot: openAppRoot }) : []}
      />
    </span>
  );
}

/** The Diagram and Live preview toggles at the right of the tab strip. */
export function PanelToggles() {
  const panels = useExplorer((s) => s.panels);
  const out = useExplorer((s) => s.previewOut);
  const server = useExplorer((s) => onlyServes(s.snapshot ?? undefined));
  return (
    <>
      <ToolIcon label={`${panels.diagram ? "Hide" : "Show"} the Diagram (${keyOf("diagram")})`} icon={<IconViewDiagram />} pressed={panels.diagram} onClick={() => useExplorer.getState().setPanel("diagram")} />
      <ToolIcon disabled={server && !panels.preview && !out} label={server ? NO_PAGES : out ? `Show the Live preview's window (${keyOf("preview")})` : `${panels.preview ? "Hide" : "Show"} the Live preview (${keyOf("preview")})`} icon={<IconViewPreview />} pressed={panels.preview || out} onClick={() => useExplorer.getState().setPanel("preview")} />
    </>
  );
}
