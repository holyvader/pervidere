import { useExplorer } from "../store.ts";

/** Opens Add elements over the diagram (its panel opened when it's closed): the palette, the menu bar. */
export function openAddElements() {
  const st = useExplorer.getState();
  if (!st.snapshot) return;
  st.setPanel("diagram", true);
  st.setSearchOpen(true);
}
