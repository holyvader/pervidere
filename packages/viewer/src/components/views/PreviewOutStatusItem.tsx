import { IconMoveBack, IconViewPreview } from "@pervidere/design-system/icons";
import type { MouseEvent as ReactMouseEvent } from "react";
import { openMenu } from "../../lib/menuHost.ts";
import { bringPreviewBack, showPreviewWindow } from "../../lib/previewWindow.ts";
import { previewOutEntries } from "../../lib/previewWindowMenu.tsx";
import { useExplorer } from "../../store.ts";

/** The status bar while the preview is out: a press raises its window, the button beside it brings it back. */
export function PreviewOutStatusItem() {
  const out = useExplorer((s) => s.previewOut);
  if (!out) return null;
  const menu = (e: ReactMouseEvent) => openMenu(e, previewOutEntries, "Live preview");
  return (
    <>
      <button type="button" className="pv-status__contracts" data-menu="" data-preview-out="" title="Show the live preview's window" onClick={showPreviewWindow} onContextMenu={menu}>
        <IconViewPreview size={12} aria-hidden /> Live preview in its own window
      </button>
      <button type="button" className="pv-status__contracts" data-menu="" aria-label="Bring the live preview back" title="Bring the live preview back into this window" onClick={bringPreviewBack} onContextMenu={menu}>
        <IconMoveBack size={12} aria-hidden /> Bring back
      </button>
    </>
  );
}
