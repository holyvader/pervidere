import { designId } from "@pervidere/schema/designs";
import { useAgent } from "./agent.ts";
import { serverIsDesktop } from "./api.ts";

/*
 * Links to claude.ai designs in the chat (Bart, 2026-12-30): they open in a window of their own, not in a
 * panel, because claude.ai lets no other page frame it. The desktop shell makes that window
 * (packages/desktop/designWindow.cjs, asked for by this name); in a browser it is a popup, signed in there.
 */

/** The name the desktop shell looks for (designWindow.cjs). */
export const DESIGN_WINDOW = "pervidere-design";

export function openDesign(url: string): void {
  if (!designId(url)) return;
  if (!serverIsDesktop) return void window.open(url, "_blank", "noopener,noreferrer,popup,width=1200,height=850");
  // the shell opens it itself, for this page only: it knows by the referrer, which the server's pages
  // don't send (`Referrer-Policy: no-referrer`) but this one link does, as far as the shell
  const a = document.createElement("a");
  a.href = url;
  a.target = DESIGN_WINDOW;
  a.referrerPolicy = "origin";
  a.click();
}

export const buildPrompt = (url: string) => `Build this design in the project: ${url}\nRead its artboards first, and use the project's own components, colours and text styles where they fit.\n\n`;

/** The ask in the message box, to say more or send as it is. */
export function buildDesign(url: string): void {
  const st = useAgent.getState();
  if (!st.open) st.setOpen(true);
  st.insertText(buildPrompt(url));
}
