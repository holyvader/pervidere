import type { MenuEntry } from "@pervidere/design-system";
import { keyOf, viewOf } from "./fileViewMenus.ts";
import type { MarkdownMode } from "./markdownPreview.ts";
import type { PanelId } from "./viewModel.ts";

/* The Markdown and SVG files' switch (components/views/DocViewSwitch.tsx): its three ways, and its menu. */

export const DOC_MODES: MarkdownMode[] = ["preview", "split", "code"];

export const docModeName = (mode: MarkdownMode, svg: boolean) => (mode === "code" ? "Code" : mode === "split" ? "Split" : svg ? "Picture" : "Read");
export const docModeHint = (mode: MarkdownMode, svg: boolean) => {
  const what = svg ? "picture" : "page";
  return mode === "code" ? "The file as it is written" : mode === "split" ? `The code and the ${what} side by side` : svg ? "The picture alone" : "The page alone, to read";
};

/** The switch's right-click menu: the three ways (the one shown ticked), then the right panels. Pure, for the unit test. */
export function docViewMenuEntries(o: { svg: boolean; shown: MarkdownMode; onMode: (m: MarkdownMode) => void; panels: Record<PanelId, boolean>; onPanel: (p: PanelId) => void }): MenuEntry[] {
  return [
    ...DOC_MODES.map((m): MenuEntry => ({
      type: "item",
      value: m,
      label: `${docModeName(m, o.svg)}${m === o.shown ? " ✓" : ""}`,
      hint: m === "code" ? keyOf("code") : undefined,
      onSelect: () => o.onMode(m),
    })),
    { type: "separator" },
    ...(["diagram", "preview"] as PanelId[]).map((p): MenuEntry => ({
      type: "item",
      value: `panel:${p}`,
      label: `${o.panels[p] ? "Hide" : "Show"} ${viewOf(p).label}`,
      icon: viewOf(p).icon,
      hint: keyOf(p),
      onSelect: () => o.onPanel(p),
    })),
  ];
}
