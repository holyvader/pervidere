import type { MenuEntry } from "@pervidere/design-system";
import type { AgentEngine } from "@pervidere/schema";
import { nameOf, sayAs } from "./assistants.ts";

/*
 * Every right-click menu goes through this (design-system `setMenuEntriesFilter`, set in
 * lib/assistantWiring.ts), so a menu only ever says "Ask Claude …": the entry names the assistant in
 * use, the others that are on are one step away under "Ask another assistant", and with every
 * assistant off it isn't there.
 */

/** What can be asked of any of them, and what is only named after the one in use. */
const ASKS = /^Ask Claude\b|\bwith Claude$/;
const ABOUT_AI = /^Start (?:Claude|Assistant) Thread$|^Follow Claude$/;

/** Entries that start something of their own: the conversation on screen isn't part of it, busy or not. */
const APART = new Set(["ask-review", "generate", "ask-connect", "ask-connect-all", "theme-ai", "theme-change"]);

/** What only Claude can do, with whichever assistant in use: it reads a claude.ai design with your claude.ai sign-in, and Codex and Gemini have no way in (AI-1's list, test/assistantParity.test.ts). */
const CLAUDE_ALONE = new Set(["build-design"]);

/** The assistants that are on besides the one in use, whether that one is at work, and how to ask one of them. */
export interface Others {
  on: readonly AgentEngine[];
  busy: boolean;
  askAs: (e: AgentEngine, run: () => void, apart: boolean) => void;
}
type Item = Extract<MenuEntry, { type: "item" }>;
const isAsk = (e: MenuEntry | undefined): e is Item & { label: string } => e?.type === "item" && typeof e.label === "string" && ASKS.test(e.label) && !CLAUDE_ALONE.has(e.value);

/** The same asks, for each of the others: a message box at work goes on with whoever it has. */
function othersEntry(asks: (Item & { label: string })[], engine: AgentEngine, o: Others): MenuEntry {
  return {
    type: "submenu",
    value: `others:${asks[0]!.value}`,
    label: "Ask another assistant",
    icon: asks[0]!.icon,
    entries: o.on
      .filter((e) => e !== engine)
      .flatMap((e) =>
        asks.map((a): MenuEntry => {
          const apart = APART.has(a.value);
          const waits = o.busy && !apart;
          return { ...a, value: `${e}:${a.value}`, label: sayAs(a.label, e), disabled: a.disabled || waits, hint: waits ? `${nameOf(engine)} is working` : undefined, onSelect: () => o.askAs(e, a.onSelect, apart) };
        }),
      ),
  };
}

export function menuFor(entries: MenuEntry[], engine: AgentEngine | undefined, others?: Others): MenuEntry[] {
  const more = !!engine && !!others?.on.some((e) => e !== engine);
  if (engine === "claude" && !more) return entries;
  const out: MenuEntry[] = [];
  let asks: (Item & { label: string })[] = [];
  for (const [i, e] of entries.entries()) {
    if (e.type === "separator") {
      // no line first, last or twice, where what it set apart went
      if (out.length && out.at(-1)!.type !== "separator") out.push(e);
    } else if (e.type === "submenu") {
      const inner = menuFor(e.entries, engine, others);
      if (inner.length || !e.entries.length) out.push({ ...e, entries: inner });
    } else if (e.type === "item" && CLAUDE_ALONE.has(e.value)) {
      if (engine === "claude") out.push(e);
      else if (engine && others?.on.includes("claude")) out.push({ ...e, disabled: e.disabled || others.busy, hint: others.busy ? `${nameOf(engine)} is working` : undefined, onSelect: () => others.askAs("claude", e.onSelect, false) });
    } else if (isAsk(e)) {
      if (!engine) continue;
      out.push({ ...e, label: sayAs(e.label, engine) });
      if (!more) continue;
      asks.push(e);
      // asks that stand together share one entry for the others
      if (isAsk(entries[i + 1])) continue;
      out.push(othersEntry(asks, engine, others!));
      asks = [];
    } else if (e.type === "item" && typeof e.label === "string" && ABOUT_AI.test(e.label)) {
      if (engine) out.push({ ...e, label: sayAs(e.label, engine) });
    } else out.push(e);
  }
  while (out.at(-1)?.type === "separator") out.pop();
  return out;
}
