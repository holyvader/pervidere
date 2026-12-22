import type { MenuEntry } from "@pervidere/design-system";
import type { AgentEngine } from "@pervidere/schema";
import { sayAs } from "./assistants.ts";

/*
 * Every right-click menu goes through this (design-system `setMenuEntriesFilter`, set in
 * lib/assistantWiring.ts), so a menu only ever says "Ask Claude …": with another assistant in use the
 * entry names that one, and with every assistant off it isn't there.
 */

const ABOUT_AI = /^Ask Claude\b|\bwith Claude$|^Show Claude thread$|^Start Claude Thread$|^Follow Claude$/;

export function menuFor(entries: MenuEntry[], engine: AgentEngine | undefined): MenuEntry[] {
  if (engine === "claude") return entries;
  const out: MenuEntry[] = [];
  for (const e of entries) {
    if (e.type === "separator") {
      // no line first, last or twice, where what it set apart went
      if (out.length && out.at(-1)!.type !== "separator") out.push(e);
    } else if (e.type === "submenu") {
      const inner = menuFor(e.entries, engine);
      if (inner.length || !e.entries.length) out.push({ ...e, entries: inner });
    } else if (e.type === "item" && typeof e.label === "string" && ABOUT_AI.test(e.label)) {
      if (engine) out.push({ ...e, label: sayAs(e.label, engine) });
    } else out.push(e);
  }
  while (out.at(-1)?.type === "separator") out.pop();
  return out;
}
