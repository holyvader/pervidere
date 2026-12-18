import { ActionIconButton, SegmentedControl } from "@rae/design-system";
import { IconChevronDown, IconMonitor, IconPhone, IconResponsive, IconRotate } from "@rae/design-system/icons";
import { type KeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import { clampSize, type FrameSize, phoneById } from "../../lib/previewAddress.ts";
import { type FrameMenuContext, phonePickerMenu, responsiveMenu, sizeEntries } from "../menus/previewAddressMenu.tsx";
import { openMenu, openMenuBelow } from "../menus/menuHost.ts";

/*
 * Live preview's frame size (Bart 2026-12-18): the Fit · Phone · Responsive switch, then what the
 * mode needs: the phone picker (the popular phones, lib/previewAddress.ts PHONES) and a turn button;
 * responsive: the W × H fields and a swap button (the frame's edges drag it, ResponsiveHandles);
 * fit: the pane's size. Every part has a right-click menu (menus/previewAddressMenu.tsx).
 */

export function FrameSizeControls({ frame, dims, scale = 1 }: { frame: FrameMenuContext; dims?: { width: number; height: number }; scale?: number }) {
  const phone = phoneById(frame.phone);
  const zoom = scale < 1 && (
    <span className="rae-addr__zoom" title="Drawn smaller to fit the pane: the page still lays out at its full width">
      {Math.round(scale * 100)}%
    </span>
  );
  return (
    <>
      <SegmentedControl
        label="Frame size"
        compact
        value={frame.size}
        onValueChange={(v) => frame.setSize(v as FrameSize)}
        onSegmentContextMenu={(_v, e) => openMenu(e, () => sizeEntries(frame), "Size")}
        options={[
          { value: "fit", label: "", icon: <IconMonitor size={13} />, title: "Fit the pane" },
          { value: "phone", label: "", icon: <IconPhone size={13} />, title: `Phone (${phone.name}, ${phone.width} × ${phone.height})` },
          { value: "responsive", label: "", icon: <IconResponsive size={13} />, title: "Responsive: drag the frame's edges or type a size" },
        ]}
      />
      {frame.size === "phone" && (
        <>
          <button
            type="button"
            className="rae-addr__device"
            data-menu=""
            title={`${phone.name}: ${dims ? `${dims.width} × ${dims.height}` : ""} CSS px, ${phone.dpr}× pixels. Pick another phone`}
            onClick={(e) => openMenuBelow(e.currentTarget, phonePickerMenu(frame), "Phone")}
            onContextMenu={(e) => openMenu(e, () => phonePickerMenu(frame), "Phone")}
          >
            <span className="rae-addr__device-name">{phone.name}</span>
            {dims && (
              <span className="rae-addr__dims">
                {dims.width} × {dims.height}
              </span>
            )}
            <IconChevronDown size={12} aria-hidden />
          </button>
          {zoom}
          <ActionIconButton label={frame.landscape ? "Turn upright" : "Turn to landscape"} icon={<IconRotate />} size="2xs" onClick={frame.rotate} />
        </>
      )}
      {frame.size === "responsive" && (
        <>
          <ResponsiveFields frame={frame} />
          {zoom}
          <ActionIconButton label="Swap width and height" icon={<IconRotate />} size="2xs" onClick={frame.rotate} />
        </>
      )}
      {frame.size === "fit" && dims && (
        <span className="rae-addr__dims" data-menu="" tabIndex={-1} onContextMenu={(e) => openMenu(e, () => sizeEntries(frame), "Size")}>
          {Math.round(dims.width)} × {Math.round(dims.height)}
        </span>
      )}
    </>
  );
}

/** Responsive W × H: typed (Enter or leaving the field applies it, ↑/↓ step 1, ⇧ 10, Esc reverts). */
function ResponsiveFields({ frame }: { frame: FrameMenuContext }) {
  const field = (key: "width" | "height") => {
    const value = frame.responsive[key];
    const apply = (raw: string) => {
      const n = Number(raw);
      if (raw.trim() && Number.isFinite(n) && n !== value) frame.setResponsive(clampSize({ ...frame.responsive, [key]: n }));
    };
    return (
      <input
        key={`${key}${value}`}
        className="rae-addr__num"
        aria-label={key === "width" ? "Width" : "Height"}
        inputMode="numeric"
        defaultValue={value}
        onBlur={(e) => apply(e.currentTarget.value)}
        onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
          if (e.key === "Enter") apply(e.currentTarget.value);
          else if (e.key === "Escape") e.currentTarget.value = String(value);
          else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            apply(String(value + (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 10 : 1)));
          }
        }}
      />
    );
  };
  return (
    <span className="rae-addr__resp" data-menu="" tabIndex={-1} title="The frame's size in CSS px" onContextMenu={(e) => !(e.target instanceof HTMLInputElement) && openMenu(e, () => responsiveMenu(frame), "Responsive")}>
      {field("width")}
      <span aria-hidden>×</span>
      {field("height")}
    </span>
  );
}

/**
 * The responsive frame's drag handles (right edge, bottom edge, corner) around the frame, which is
 * centred, so a drag grows it on both sides: twice the pointer's move. A cover over the page while
 * dragging keeps the pointer from falling into the frame. Drawn smaller (`scale`), a move counts for more. Double-click an edge: fill the pane that way.
 */
export function ResponsiveHandles({ frame, pane, scale = 1 }: { frame: FrameMenuContext; pane?: { width: number; height: number }; scale?: number }) {
  const [drag, setDrag] = useState<{ axis: "x" | "y" | "xy"; x: number; y: number; from: { width: number; height: number }; scale: number }>();
  const live = useRef(frame);
  useEffect(() => {
    live.current = frame;
  });
  useEffect(() => {
    if (!drag) return;
    const move = (e: PointerEvent) => {
      // (drawn smaller: a screen pixel is more than a CSS pixel of the page)
      const dx = drag.axis === "y" ? 0 : ((e.clientX - drag.x) * 2) / drag.scale;
      const dy = drag.axis === "x" ? 0 : (e.clientY - drag.y) / drag.scale;
      live.current.setResponsive(clampSize({ width: drag.from.width + dx, height: drag.from.height + dy }));
    };
    const up = () => setDrag(undefined);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, [drag]);
  const start = (axis: "x" | "y" | "xy") => (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    setDrag({ axis, x: e.clientX, y: e.clientY, from: frame.responsive, scale });
  };
  const fill = (axis: "x" | "y") => () => pane && frame.setResponsive(clampSize(axis === "x" ? { ...frame.responsive, width: pane.width } : { ...frame.responsive, height: pane.height }));
  const menu = (e: ReactMouseEvent) => openMenu(e, () => responsiveMenu(frame), "Responsive");
  return (
    <>
      <div className="rae-resize rae-resize--x" role="separator" aria-orientation="vertical" aria-label="Frame width: drag to resize" onPointerDown={start("x")} onDoubleClick={fill("x")} onContextMenu={menu} />
      <div className="rae-resize rae-resize--y" role="separator" aria-orientation="horizontal" aria-label="Frame height: drag to resize" onPointerDown={start("y")} onDoubleClick={fill("y")} onContextMenu={menu} />
      <div className="rae-resize rae-resize--xy" aria-label="Frame size: drag to resize" onPointerDown={start("xy")} onContextMenu={menu} />
      {drag && <div className="rae-resize__cover" style={{ cursor: drag.axis === "x" ? "ew-resize" : drag.axis === "y" ? "ns-resize" : "nwse-resize" }} />}
    </>
  );
}
