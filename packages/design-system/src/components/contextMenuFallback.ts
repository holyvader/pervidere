/*
 * The app's last-in-line right-click menu (selected text, links: the viewer registers it). A dialog
 * stops a right-click at its edge, so the panel behind it never opens its own menu (React bubbles
 * a portal's events to the component that rendered it); it calls this first, so text inside still
 * gets the fallback.
 */
let fallback: ((e: MouseEvent) => void) | undefined;

export function setContextMenuFallback(f: ((e: MouseEvent) => void) | undefined) {
  fallback = f;
}

/** Runs the fallback for a right-click nothing took yet. */
export function runContextMenuFallback(e: MouseEvent) {
  if (!e.defaultPrevented) fallback?.(e);
}
