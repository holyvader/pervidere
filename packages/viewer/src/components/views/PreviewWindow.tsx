import { DesignSystemWindow } from "@pervidere/design-system";
import { useEffect } from "react";
import { createPortal } from "react-dom";
import { openMenu } from "../../lib/menuHost.ts";
import { bringPreviewBack, previewWindow, titlePreviewWindow } from "../../lib/previewWindow.ts";
import { previewOutEntries } from "../../lib/previewWindowMenu.tsx";
import { useExplorer } from "../../store.ts";
import { ErrorBoundary } from "../errors/ErrorBoundary.tsx";
import { RECOVERY } from "../errors/recovery.ts";
import { ElementMenuHost } from "../menus/ElementMenuHost.tsx";
import { MenuHost } from "../menus/MenuHost.tsx";
import { PreviewView } from "./PreviewView.tsx";

/** The live preview drawn in its own window (lib/previewWindow.ts), with that window's menus. */
export function PreviewWindowHost() {
  const out = useExplorer((s) => s.previewOut);
  const root = useExplorer((s) => s.snapshot?.rootDir);
  const name = root?.split(/[\\/]/).filter(Boolean).at(-1);
  const win = out ? previewWindow() : undefined;
  const title = name ? `Live preview · ${name}` : "Live preview";
  useEffect(() => {
    if (out) titlePreviewWindow(title);
  }, [out, title]);
  // the project was closed: nothing to show in it
  const empty = out && !root;
  useEffect(() => {
    if (empty) bringPreviewBack();
  }, [empty]);
  if (!win) return null;
  return createPortal(
    <DesignSystemWindow win={win}>
      <div className="pv-preview-window" onContextMenu={(e) => !e.defaultPrevented && openMenu(e, previewOutEntries, "Live preview")}>
        {/* on a Mac, in place of the system's title bar (titleBar.css) */}
        <div className="pv-window-title" aria-hidden>
          {title}
        </div>
        <ErrorBoundary area="Live preview" kind="view" resetKeys={[root]} recovery={RECOVERY.preview}>
          <PreviewView detached />
        </ErrorBoundary>
      </div>
      <ElementMenuHost />
      <MenuHost />
    </DesignSystemWindow>,
    win.document.body,
  );
}
