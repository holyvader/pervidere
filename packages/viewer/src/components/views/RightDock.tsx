import { ContextMenu } from "@pervidere/design-system";
import { IconClose, IconMoveOut, IconMaximize, IconMinimize } from "@pervidere/design-system/icons";
import { useRef, useState, type ReactNode } from "react";
import { keyOf, viewOf } from "../../lib/fileViewMenus.ts";
import { keyboardFocus, PanelContext, readDockSplit, usePanel, writeDockSplit } from "../../lib/pane.ts";
import { PANEL_WIDTH, type PanelId } from "../../lib/viewModel.ts";
import { columnsIn, useExplorer } from "../../store.ts";
import { canMovePreview, movePreviewOut } from "../../lib/previewWindow.ts";
import { dockPanelMenu } from "../../lib/dockMenu.ts";
import { ToolIcon } from "../StatusBar.tsx";

/*
 * The right dock (design: per-file views and side panels): the Diagram and the Live preview, each a
 * panel opened from the editor's strip (⌘4, ⌘5), independent of the tabs. Both open: stacked, the
 * Diagram on top, a sash between. The dock's left edge resizes it (remembered). Panels stay mounted
 * once opened (hidden while closed), so the diagram keeps its viewport and the page its state.
 */

type At = { x: number; y: number };
const menuOf = dockPanelMenu;

/** A panel's name at the start of its strip (in place of the views): right-click for its menu. */
export function PanelTitle({ id }: { id: PanelId }) {
  const [at, setAt] = useState<At>();
  const v = viewOf(id);
  return (
    <>
      <span
        className="pv-dock__title"
        role="heading"
        aria-level={2}
        data-menu=""
        tabIndex={-1}
        onDoubleClick={() => useExplorer.getState().setDockMax(!useExplorer.getState().dockMax)}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setAt({ x: e.clientX, y: e.clientY });
        }}
      >
        {v.icon}
        {v.label}
      </span>
      <ContextMenu at={at ?? null} onClose={() => setAt(undefined)} title={v.label} entries={at ? menuOf(id) : []} />
    </>
  );
}

/** The panel's last tools: over the whole editor area and back, and close. */
export function PanelClose({ id }: { id: PanelId }) {
  const max = useExplorer((s) => s.dockMax);
  return (
    <>
      <ToolIcon label={max ? "Restore the editor beside" : `Maximize ${viewOf(id).label}`} icon={max ? <IconMinimize /> : <IconMaximize />} onClick={() => useExplorer.getState().setDockMax(!max)} />
      {id === "preview" && canMovePreview() && <ToolIcon label="Move the Live preview to a new window" icon={<IconMoveOut />} onClick={() => void movePreviewOut()} />}
      <ToolIcon label={`Hide ${viewOf(id).label} (${keyOf(id)})`} icon={<IconClose />} onClick={() => useExplorer.getState().setPanel(id, false)} />
    </>
  );
}

/** In a panel, its title (a strip's start: ViewStrip, the diagram's header); elsewhere nothing. */
export function PanelLead() {
  const panel = usePanel();
  return panel ? <PanelTitle id={panel} /> : null;
}

/** In a panel, its close (a strip's end); elsewhere nothing. */
export function PanelEnd({ wrap }: { wrap?: boolean }) {
  const panel = usePanel();
  if (!panel) return null;
  return wrap ? <span className="pv-dock__close"><PanelClose id={panel} /></span> : <PanelClose id={panel} />;
}

export function RightDock({ diagram, preview, previewMounted }: { diagram: ReactNode; preview: ReactNode; previewMounted: boolean }) {
  const panels = useExplorer((s) => s.panels);
  const width = useExplorer((s) => columnsIn(s).dock);
  const max = useExplorer((s) => s.dockMax);
  const area = useExplorer((s) => s.area);
  const [split, setSplit] = useState(readDockSplit);
  const box = useRef<HTMLElement>(null);
  const open = panels.diagram || panels.preview;
  const both = panels.diagram && panels.preview;
  const enter = (area: PanelId) => () => useExplorer.getState().setArea(area);
  return (
    <aside ref={box} className="pv-dock" aria-label="Panels" hidden={!open} style={max ? { flex: "1 1 0" } : { width }}>
      {!max && <WidthSash width={width} />}
      <section className="pv-dock__panel" aria-label="Diagram" data-panel="diagram" data-active={area === "diagram" || undefined} hidden={!panels.diagram} style={both ? { flex: `0 0 ${split * 100}%` } : undefined} onPointerDownCapture={enter("diagram")} onFocusCapture={(e) => keyboardFocus(e.target) && enter("diagram")()}>
        <PanelContext.Provider value="diagram">{diagram}</PanelContext.Provider>
      </section>
      {both && <HeightSash split={split} onSplit={(r) => (setSplit(r), writeDockSplit(r))} box={box} />}
      {previewMounted && (
        <section className="pv-dock__panel" aria-label="Live preview" data-panel="preview" data-active={area === "preview" || undefined} hidden={!panels.preview} onPointerDownCapture={enter("preview")} onFocusCapture={(e) => keyboardFocus(e.target) && enter("preview")()}>
          <PanelContext.Provider value="preview">{preview}</PanelContext.Provider>
        </section>
      )}
    </aside>
  );
}

/** Drags a sash: `onMove` gets each pointer position; the preview's frame doesn't swallow the pointer meanwhile. */
function drag(e: React.PointerEvent<HTMLElement>, onMove: (m: PointerEvent) => void) {
  if (e.button !== 0) return;
  e.preventDefault();
  const el = e.currentTarget;
  el.setPointerCapture(e.pointerId);
  el.dataset.dragging = "";
  document.body.classList.add("pv-sashing");
  const up = () => {
    delete el.dataset.dragging;
    document.body.classList.remove("pv-sashing");
    el.removeEventListener("pointermove", onMove);
    el.removeEventListener("pointerup", up);
    el.removeEventListener("pointercancel", up);
  };
  el.addEventListener("pointermove", onMove);
  el.addEventListener("pointerup", up);
  el.addEventListener("pointercancel", up);
}

/** The dock's left edge: drag to resize, double-click for the default width, ←/→ by 40px. */
function WidthSash({ width }: { width: number }) {
  const [at, setAt] = useState<At>();
  const set = (w: number) => useExplorer.getState().setPanelWidth(w);
  const st = useExplorer.getState();
  return (
    <>
      <div
        className="pv-dock__sash"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the panels"
        aria-valuenow={width}
        tabIndex={0}
        data-menu=""
        onDoubleClick={() => set(PANEL_WIDTH)}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft") set(width + 40);
          else if (e.key === "ArrowRight") set(width - 40);
          else return;
          e.preventDefault();
        }}
        onPointerDown={(e) => {
          const right = e.currentTarget.parentElement!.getBoundingClientRect().right;
          drag(e, (m) => set(right - m.clientX));
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setAt({ x: e.clientX, y: e.clientY });
        }}
      />
      <ContextMenu
        at={at ?? null}
        onClose={() => setAt(undefined)}
        title="Panels"
        entries={
          at
            ? [
                { type: "item", value: "reset-width", label: "Reset the Panel Width", onSelect: () => set(PANEL_WIDTH) },
                { type: "separator" },
                ...(["diagram", "preview"] as PanelId[]).filter((p) => st.panels[p]).map((p) => ({ type: "item" as const, value: `hide:${p}`, label: `Hide ${viewOf(p).label}`, onSelect: () => useExplorer.getState().setPanel(p, false) })),
              ]
            : []
        }
      />
    </>
  );
}

/** Between the Diagram and the Live preview: drag to share the height (20 – 80%), double-click for halves. */
function HeightSash({ split, onSplit, box }: { split: number; onSplit: (r: number) => void; box: React.RefObject<HTMLElement | null> }) {
  const set = (r: number) => onSplit(Math.min(0.8, Math.max(0.2, r)));
  const [at, setAt] = useState<At>();
  return (
    <>
    <ContextMenu
      at={at ?? null}
      onClose={() => setAt(undefined)}
      title="Panels"
      entries={[
        { type: "item", value: "halves", label: "Share the Height Equally", onSelect: () => set(0.5) },
        { type: "separator" },
        ...(["diagram", "preview"] as PanelId[]).map((p) => ({ type: "item" as const, value: `hide:${p}`, label: `Hide ${viewOf(p).label}`, onSelect: () => useExplorer.getState().setPanel(p, false) })),
      ]}
    />
    <div
      data-menu=""
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setAt({ x: e.clientX, y: e.clientY });
      }}
      className="pv-dock__hsash"
      role="separator"
      aria-orientation="horizontal"
      aria-label="Share the height between the Diagram and the Live preview"
      aria-valuenow={Math.round(split * 100)}
      tabIndex={0}
      onDoubleClick={() => set(0.5)}
      onKeyDown={(e) => {
        if (e.key === "ArrowUp") set(split - 0.05);
        else if (e.key === "ArrowDown") set(split + 0.05);
        else return;
        e.preventDefault();
      }}
      onPointerDown={(e) => {
        const r = box.current?.getBoundingClientRect();
        if (r) drag(e, (m) => set((m.clientY - r.top) / r.height));
      }}
    />
    </>
  );
}
