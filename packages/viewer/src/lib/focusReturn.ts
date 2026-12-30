/*
 * Where the keyboard focus goes back to after a right-click menu or a dialog opened from one (test
 * report m3, m4). The design system's menu has no trigger element, so on close its focus would fall
 * to <body> (and ↓ in the Git log would do nothing). The menu hosts remember where the menu was
 * opened from (`rememberMenuOrigin`) and give the focus back there when it closes onto <body>
 * (`restoreMenuOrigin`); a dialog opened from a menu entry returns to the same place (`focusOrigin`).
 */

let menuOrigin: HTMLElement | null = null;
/** Bumped by each menu opened: a restore planned for a menu that's gone never touches a newer one. */
let menuGen = 0;

const FOCUSABLE = "[data-menu], [tabindex], a[href], button, input, textarea, select, [contenteditable=true]";

/** What the right-click / ⇧F10 came from: the focusable element around its target, else what had the focus. */
export function rememberMenuOrigin(target: EventTarget | null) {
  if (typeof document === "undefined") return;
  menuGen++;
  const t = target as HTMLElement | null;
  const around = t?.closest?.<HTMLElement>(FOCUSABLE) ?? null;
  const active = document.activeElement as HTMLElement | null;
  const usable = (el: HTMLElement | null) => !!el && el !== document.body && !el.closest("[role=menu]");
  // the focused element when the menu is about it (⇧F10 on the grid, a right-click on a row of the focused grid)
  menuOrigin = usable(active) && (!around || active!.contains(around) || around.contains(active!)) ? active : usable(around) ? around : usable(active) ? active : null;
}

/** After the menu closed: the focus back where the menu came from, if it fell to <body> (Esc, an entry that opened nothing). */
export function restoreMenuOrigin() {
  if (typeof document === "undefined") return;
  const el = menuOrigin;
  const gen = menuGen;
  if (!el) return;
  // after the menu's own focus handling has run; the menu may still be on screen, fading out with
  // the focus in it (then it falls to <body> as it unmounts): either way the focus is lost
  setTimeout(() => {
    // another menu opened meanwhile (a right-click right after Esc): it has the focus, leave it
    if (gen !== menuGen) return;
    const a = document.activeElement;
    if ((!a || a === document.body || a.closest("[role=menu]")) && el.isConnected) el.focus({ preventScroll: true });
  }, 0);
}

/**
 * Where a dialog opened now should give the focus back when it closes: what has the focus, or, when
 * that's an entry of a menu (it's about to go), where the menu was opened from.
 */
export function focusOrigin(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const a = document.activeElement as HTMLElement | null;
  if (a && a !== document.body && !a.closest("[role=menu]")) return a;
  return menuOrigin?.isConnected ? menuOrigin : null;
}

/** The menu or list open on screen (not one fading out): the focus taken from it closes it. */
export const openPopup = (): Element | null => document.querySelector('[role=menu][data-state="open"], [role=listbox][data-state="open"]');

/**
 * Runs `focus` unless a menu is open: something that takes the focus once it has loaded must not
 * close a menu opened meanwhile. The entry just picked in a menu may be what asked for the focus, and
 * its menu closes a moment later: looked at again then (`focus` checks that it still applies).
 */
export function focusUnlessMenu(focus: () => void) {
  if (!openPopup()) return focus();
  setTimeout(() => openPopup() || focus(), 60);
}
