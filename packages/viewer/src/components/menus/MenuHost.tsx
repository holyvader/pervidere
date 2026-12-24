import { ContextMenu, setContextMenuFallback } from "@pervidere/design-system";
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
  const { at, entries, title, container } = useMenuHost();
  const ref = useMemo(() => ({ current: container ?? null }), [container]);
  useEffect(() => {
    // last in line outside dialogs (a dialog stops right-clicks at its edge and calls it itself)
    setContextMenuFallback(fallback);
    window.addEventListener("contextmenu", fallback);
    return () => {
      setContextMenuFallback(undefined);
      window.removeEventListener("contextmenu", fallback);
    };
  }, []);
  return <ContextMenu at={at ?? null} onClose={closeMenu} entries={entries} title={title} container={container ? ref : undefined} />;
}
