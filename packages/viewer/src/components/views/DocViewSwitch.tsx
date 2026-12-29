import { ContextMenu, SegmentedControl } from "@pervidere/design-system";
import { IconCode, IconImage, IconRead, IconSplit } from "@pervidere/design-system/icons";
import { useState } from "react";
import { focusGroup, setTabDiff, useCodeEditor } from "../../lib/codeEditor.ts";
import { isMarkdownFile, isSvgFile } from "../../lib/codeFiles.ts";
import { DOC_MODES, docModeHint, docModeName, docViewMenuEntries } from "../../lib/docViewMenus.ts";
import { keyOf } from "../../lib/fileViewMenus.ts";
import { type MarkdownMode, markdownModeOf, setMarkdownMode, useMarkdownMode } from "../../lib/markdownPreview.ts";
import type { GroupSide } from "../../lib/viewModel.ts";
import { useExplorer } from "../../store.ts";
import "./fileViewSwitch.css";

/** How a Markdown or SVG file is shown; undefined for any other. Its diff is in the code, so Read gives way to Code while it's on. */
export function useDocMode(file: string | undefined): MarkdownMode | undefined {
  const picked = useMarkdownMode((s) => s.byFile);
  const diff = useCodeEditor((s) => !!file && !!s.diff[file]);
  if (!file || !(isMarkdownFile(file) || isSvgFile(file))) return undefined;
  const mode = markdownModeOf(picked, file);
  return diff && mode === "preview" ? "code" : mode;
}

/**
 * A Markdown or SVG file's switch: Read (Picture) · Split · Code, where other files have Code · Render
 * tree · Call tree, which mean nothing here (Bart, 2026-12-29; contract IDE-77).
 */
export function DocViewSwitch({ side, file, mode }: { side: GroupSide; file: string; mode: MarkdownMode }) {
  const panels = useExplorer((s) => s.panels);
  const [menu, setMenu] = useState<{ x: number; y: number }>();
  const svg = isSvgFile(file);
  const pick = (m: MarkdownMode) => {
    focusGroup(side);
    if (m === "preview" && useCodeEditor.getState().diff[file]) setTabDiff(file, false);
    setMarkdownMode(file, m);
  };
  const open = (e: { preventDefault: () => void; stopPropagation: () => void; clientX: number; clientY: number }) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY });
  };
  const icons = { preview: svg ? <IconImage size={13} /> : <IconRead size={13} />, split: <IconSplit size={13} />, code: <IconCode size={13} /> };
  return (
    <span className="pv-fileview-switch" data-menu="" onContextMenu={open}>
      <SegmentedControl
        label="View of this file"
        className="pv-viewswitch"
        look="line"
        value={mode}
        onValueChange={(v) => pick(v as MarkdownMode)}
        onSegmentContextMenu={(_v, e) => open(e)}
        options={DOC_MODES.map((m) => ({
          value: m,
          label: docModeName(m, svg),
          icon: icons[m],
          tooltip: (
            <span>
              <b>{docModeName(m, svg)}</b>
              {m === "code" && ` · ${keyOf("code")}`}
              <br />
              {docModeHint(m, svg)}
            </span>
          ),
        }))}
      />
      <ContextMenu at={menu ?? null} onClose={() => setMenu(undefined)} title="View" entries={menu ? docViewMenuEntries({ svg, shown: mode, onMode: pick, panels, onPanel: (p) => useExplorer.getState().setPanel(p) }) : []} />
    </span>
  );
}
