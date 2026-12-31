import { type PointerEvent as ReactPointerEvent, type RefObject, useState } from "react";
import { ContextMenu } from "./ContextMenu.tsx";
import "./modalSize.css";

/** A dialog's size as chosen by dragging its edges, in px; what isn't chosen is the dialog's own. */
export interface DialogSize {
  w?: number;
  h?: number;
}
export type DialogEdge = "left" | "right" | "bottom" | "bottom-left" | "bottom-right";

const KEY = "pervidere.dialogSizes";
export const MIN_DIALOG = { w: 420, h: 240 };
/** ← → ↑ ↓ on an edge move it this far. */
const STEP = 24;

function readAll(): Record<string, DialogSize> {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return all && typeof all === "object" && !Array.isArray(all) ? (all as Record<string, DialogSize>) : {};
  } catch {
    return {};
  }
}
const px = (v: unknown, min: number) => (typeof v === "number" && Number.isFinite(v) ? Math.max(min, Math.round(v)) : undefined);

/** The size kept for a dialog. */
export function readDialogSize(id: string): DialogSize {
  const { w, h } = readAll()[id] ?? {};
  return { w: px(w, MIN_DIALOG.w), h: px(h, MIN_DIALOG.h) };
}

/** Keeps a dialog's size across sessions; without a width and a height it's forgotten. */
export function storeDialogSize(id: string, size: DialogSize) {
  const { [id]: _was, ...rest } = readAll();
  localStorage.setItem(KEY, JSON.stringify(size.w || size.h ? { ...rest, [id]: size } : rest));
}

/**
 * The size after an edge moved by (dx, dy) from `from`. A dialog stands in the middle, so its width
 * changes by twice what the edge moves, and the edge stays under the pointer.
 */
export function resizeDialog(chosen: DialogSize, from: { w: number; h: number }, edge: DialogEdge, dx: number, dy: number, max: { w: number; h: number }): DialogSize {
  const clamp = (v: number, min: number, most: number) => Math.round(Math.max(Math.min(min, most), Math.min(most, v)));
  const next = { ...chosen };
  if (edge !== "bottom") next.w = clamp(from.w + (edge.endsWith("left") ? -dx : dx) * 2, MIN_DIALOG.w, max.w);
  if (edge.startsWith("bottom")) next.h = clamp(from.h + dy, MIN_DIALOG.h, max.h);
  return next;
}

/** A dialog's size, kept under `id` (none: it can't be resized). */
export function useDialogSize(id: string | undefined) {
  const [size, setSize] = useState<DialogSize>(() => (id ? readDialogSize(id) : {}));
  const change = (next: DialogSize, keep: boolean) => {
    setSize(next);
    if (id && keep) storeDialogSize(id, next);
  };
  return [size, change] as const;
}

const EDGES: { edge: DialogEdge; label?: string }[] = [
  { edge: "left" },
  { edge: "right", label: "Dialog width (double-click to reset)" },
  { edge: "bottom", label: "Dialog height (double-click to reset)" },
  { edge: "bottom-left" },
  { edge: "bottom-right" },
];

/** The edges to drag. The right one and the bottom one are for the keyboard too (arrow keys). */
export function DialogEdges({ content, size, onSize }: { content: RefObject<HTMLDivElement | null>; size: DialogSize; onSize: (size: DialogSize, keep: boolean) => void }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [now, setNow] = useState<{ w: number; h: number }>();
  const measure = () => {
    const el = content.current!;
    const r = el.getBoundingClientRect();
    const own = el.ownerDocument.defaultView!;
    const side = Number.parseFloat(own.getComputedStyle(el.parentElement!).paddingLeft) || 16;
    // (its layout size: while it opens it's still drawn a little smaller)
    return { from: { w: el.offsetWidth, h: el.offsetHeight }, max: { w: own.innerWidth - side * 2, h: own.innerHeight - r.top - 16 } };
  };
  const reset = (edge: DialogEdge) => onSize(edge === "bottom" ? { w: size.w } : edge.startsWith("bottom") ? {} : { h: size.h }, true);
  const onPointerDown = (edge: DialogEdge) => (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    const at = { x: e.clientX, y: e.clientY };
    const { from, max } = measure();
    let next: DialogSize | undefined;
    el.setPointerCapture(e.pointerId);
    el.dataset.dragging = "";
    const drag = (ev: PointerEvent) => {
      if (!next && ev.clientX === at.x && ev.clientY === at.y) return;
      next = resizeDialog(size, from, edge, ev.clientX - at.x, ev.clientY - at.y, max);
      onSize(next, false);
    };
    const up = () => {
      delete el.dataset.dragging;
      if (next) onSize(next, true);
      el.removeEventListener("pointermove", drag);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", drag);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  return (
    <>
      {EDGES.map(({ edge, label }) => (
        <div
          key={edge}
          className="pv-dialog-edge"
          data-edge={edge}
          onPointerDown={onPointerDown(edge)}
          onDoubleClick={() => reset(edge)}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setMenu({ x: e.clientX, y: e.clientY });
          }}
          {...(label
            ? {
                role: "separator",
                "aria-label": label,
                "aria-orientation": edge === "bottom" ? ("horizontal" as const) : ("vertical" as const),
                "aria-valuenow": edge === "bottom" ? (size.h ?? now?.h) : (size.w ?? now?.w),
                tabIndex: 0,
                "data-menu": "",
                onFocus: () => setNow(measure().from),
                onKeyDown: (e: React.KeyboardEvent) => {
                  const by = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
                  if (!by || (edge === "bottom") !== (e.key === "ArrowUp" || e.key === "ArrowDown")) return;
                  e.preventDefault();
                  const { from, max } = measure();
                  onSize(resizeDialog(size, from, edge, (by * STEP) / 2, by * STEP, max), true);
                },
              }
            : { "aria-hidden": true })}
        />
      ))}
      <ContextMenu at={menu} onClose={() => setMenu(null)} entries={dialogSizeMenu(size, (s) => onSize(s, true))} title="Dialog size" container={content} />
    </>
  );
}

/** An edge's right-click menu. */
export const dialogSizeMenu = (size: DialogSize, set: (size: DialogSize) => void) => [
  { type: "item" as const, value: "reset-width", label: "Reset the width", hint: "double-click", disabled: !size.w, onSelect: () => set({ h: size.h }) },
  { type: "item" as const, value: "reset-height", label: "Reset the height", hint: "double-click", disabled: !size.h, onSelect: () => set({ w: size.w }) },
];
