import type { MenuEntry } from "@pervidere/design-system";
import { windowInUse } from "../../lib/previewWindow.ts";
import { useExplorer } from "../../store.ts";

/* What every right-click menu is made with. */

export const I = 14;

/** After the menu has closed (and given focus back): a dialog opened in the same click would close at once. */
export const later = (f: () => void) => () => void setTimeout(f, 0);

/** Groups joined by separators; empty ones left out. */
export function groups(...gs: (MenuEntry[] | undefined | null | false)[]): MenuEntry[] {
  const out: MenuEntry[] = [];
  for (const g of gs) {
    if (!g || !g.length) continue;
    if (out.length) out.push({ type: "separator" });
    out.push(...g);
  }
  return out;
}

/** Copies text, and says so. */
export function copyText(text: string, what: string) {
  void windowInUse()
    .navigator.clipboard?.writeText(text)
    .then(() => useExplorer.getState().notify(`Copied ${what}`))
    .catch(() => useExplorer.getState().notify(`Couldn't copy ${what}`));
}
