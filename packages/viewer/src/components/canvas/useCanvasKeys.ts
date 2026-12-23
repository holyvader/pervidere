import { type RefObject, useEffect } from "react";
import { isFolder } from "../../graph/drawn.ts";
import { diagramOpen, diagramShown, useExplorer } from "../../store.ts";

/*
 * The diagram's keyboard: Space adds, ⌘A selects all, ⌘Z / ⇧⌘Z undo / redo, Delete removes, Esc
 * closes what's open or clears the selection; and the held modifiers, for the cursor (⌘ / Ctrl /
 * Shift: a click adds to the selection; Shift: a drag draws a selection box).
 */

const OWN_KEYS = "input, textarea, select, [contenteditable=true], [role=dialog], [role=menu], [data-own-keys]";
/** An open modal dialog (the design system's Modal: Chakra sets aria-modal): the diagram behind it is inert. */
const MODAL = "[role=dialog][aria-modal=true]:not([data-state=closed]), [role=alertdialog][aria-modal=true]:not([data-state=closed])";

/** The last key event that started while a modal dialog was open (set by a window capture listener, first in the dispatch). */
let pressedInModal: Event | undefined;
const noteModal = (e: KeyboardEvent) => {
  if (document.querySelector(MODAL)) pressedInModal = e;
};

/**
 * The key is someone else's: typed into a field, pressed inside a dialog or menu, or pressed while a
 * modal dialog was open. Judged as the event was dispatched, not by `e.target` now: by the time it
 * bubbles to window, a dialog's own handler may have removed the focused element (Delete on a loop
 * step: a detached node has no dialog ancestor) or closed the dialog (Esc), and focus may be on
 * <body> inside an open modal.
 */
const notOurs = (e: KeyboardEvent) =>
  pressedInModal === e || !!document.querySelector(MODAL) || e.composedPath().some((n) => n instanceof Element && n.matches(OWN_KEYS));

/** Space presses these: the key is theirs, not "Add elements". */
const PRESSABLE = "button, a[href], summary, [role=button], [role=tab], [role=treeitem], [role=switch], [role=option], [role=separator]";

export function useCanvasKeys(canvasRef: RefObject<HTMLElement | null>) {
  const setMenu = useExplorer.getState().openMenu;
  /*
   * On the canvas element, written directly (N2, fix round 2: as state, every ⌘ / Ctrl / Shift press
   * re-rendered the whole diagram, ~100 ms on 600 files, before any shortcut such as ⌃⇧F8 ran):
   * `data-adding` ⌘ / Ctrl / Shift held: a click adds to the selection (the cursor says so);
   * `data-boxing` Shift held: a drag on empty space draws a selection box (crosshair).
   */

  // Keyboard shortcuts on the diagram.
  useEffect(() => {
    const flag = (name: string, on: boolean) => {
      const el = canvasRef.current;
      if (el && el.hasAttribute(name) !== on) el.toggleAttribute(name, on);
    };
    const setAdding = (on: boolean) => flag("data-adding", on);
    const setBoxing = (on: boolean) => flag("data-boxing", on);
    const onKey = (e: KeyboardEvent) => {
      const s = useExplorer.getState();
      // Esc closes what's open (picker, quick add, menu) — even from inside it — else clears the selection.
      if (e.key === "Escape") {
        if (s.searchOpen || s.menu) {
          // (inside Add elements its own Escape decides: an open menu there closes first)
          if (s.searchOpen && !e.composedPath().some((n) => n instanceof Element && n.matches(".pv-add"))) s.setSearchOpen(false);
          if (s.menu) setMenu(null);
        } else if (!notOurs(e)) s.select(undefined);
        return;
      }
      // closed, the diagram takes no keys (an Undo there would go unseen)
      if (!diagramOpen(s) || notOurs(e)) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      if (e.key === " " && !mod && !e.altKey && !e.repeat && s.snapshot) {
        if (!diagramShown(s) || e.composedPath().some((n) => n instanceof Element && n.matches(PRESSABLE))) return;
        e.preventDefault();
        s.setSearchOpen(true);
      } else if (mod && key === "a" && !e.altKey) {
        // Every element on the diagram — folders included.
        e.preventDefault();
        s.selectMany(s.placed.map((p) => p.element.id).filter((id) => isFolder(id) || !!s.snapshot?.nodes[id]));
      } else if (mod && !e.altKey && (key === "z" || key === "y")) {
        e.preventDefault();
        if (key === "z" && !e.shiftKey) s.undo();
        else s.redo();
      } else if ((e.key === "Delete" || e.key === "Backspace") && !mod && s.selection.length) {
        e.preventDefault();
        s.hideNodes(s.selection);
      }
    };
    const onModifier = (e: KeyboardEvent) => {
      setAdding(e.metaKey || e.ctrlKey || e.shiftKey);
      setBoxing(e.shiftKey);
    };
    const onBlur = () => {
      setAdding(false);
      setBoxing(false);
    };
    window.addEventListener("keydown", noteModal, true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("keydown", onModifier);
    window.addEventListener("keyup", onModifier);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", noteModal, true);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keydown", onModifier);
      window.removeEventListener("keyup", onModifier);
      window.removeEventListener("blur", onBlur);
    };
  }, [setMenu, canvasRef]);
}
