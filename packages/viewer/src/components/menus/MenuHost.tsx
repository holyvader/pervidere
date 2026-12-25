import { ContextMenu, setContextMenuFallback, useOwnWindow } from "@pervidere/design-system";
import { useEffect, useMemo } from "react";
import { closeMenu, openMenu, useMenuHost } from "../../lib/menuHost.ts";
import { textMenu } from "./textMenu.tsx";

/** Selected text or a link that nothing else took a right-click on: Copy, Open link… */
function fallback(e: MouseEvent) {
  if (e.defaultPrevented) return;
  const entries = textMenu(e.target);
  if (entries.length) openMenu(e, entries);
}

/** The menu `openMenu` opens (menuHost.ts), and the fallback for selected text and links. */
export function MenuHost() {
  const { at, entries, title, container, doc } = useMenuHost();
  // one host in each window: a menu opens in the one it was asked for in
  const own = useOwnWindow().document;
  const mine = !doc || doc === own;
  const ref = useMemo(() => ({ current: container ?? null }), [container]);
  useEffect(() => {
    if (own !== document) return;
    // last in line outside dialogs (a dialog stops right-clicks at its edge and calls it itself)
    setContextMenuFallback(fallback);
    window.addEventListener("contextmenu", fallback);
    return () => {
      setContextMenuFallback(undefined);
      window.removeEventListener("contextmenu", fallback);
    };
  }, [own]);
  return <ContextMenu at={mine ? (at ?? null) : null} onClose={closeMenu} entries={entries} title={title} container={container ? ref : undefined} />;
}
