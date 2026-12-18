/*
 * The window never scrolls: the app fills it, and each panel scrolls inside itself. A box with
 * `overflow: hidden` can still be scrolled by code (focus() or scrollIntoView() on something past
 * its edge, a find-in-page jump, the browser keeping a caret in view), which slid the whole app up
 * and left an empty band under the status bar. So the page, #root and the app's shell
 * (`data-shell`) are put back at the top whenever anything scrolls them.
 */

/** The boxes that must stay at scroll 0. */
export function isShellScroller(el: EventTarget | null): el is Element | Document {
  if (!el) return false;
  if (el === document || el === document.documentElement || el === document.body) return true;
  return el instanceof Element && (el.id === "root" || el.hasAttribute("data-shell"));
}

/** Puts a shell box back at the top (and left); true when it had moved. */
export function resetShellScroll(el: Element | Document): boolean {
  const box = el instanceof Document ? (document.scrollingElement ?? document.documentElement) : el;
  if (box.scrollTop === 0 && box.scrollLeft === 0) return false;
  box.scrollTop = 0;
  box.scrollLeft = 0;
  return true;
}

/** Keeps the shell pinned for the page's life (main.tsx). */
export function pinShell(): void {
  // scroll doesn't bubble: caught on the way down
  document.addEventListener(
    "scroll",
    (e) => {
      if (isShellScroller(e.target)) resetShellScroll(e.target);
    },
    { capture: true, passive: true },
  );
  window.addEventListener("scroll", () => resetShellScroll(document), { passive: true });
}
