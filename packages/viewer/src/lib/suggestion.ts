import type { AgentEngine } from "@pervidere/schema";
import type { Conversation } from "./agent.ts";

/*
 * What you may write next, as the assistant guesses after its answer (scanner/src/suggestion.ts): it stands
 * in the empty message box, and Tab writes it there (IDE-94). It is only ever text in the box: nothing is
 * sent until you send it.
 */

/** The box as it is now: what else it may be asking for. */
export interface BoxNow {
  text: string;
  /** Who gets the message. */
  engine: AgentEngine;
  /** Something works, or the box answers something else (a question, a flow's decision, a plan's changes). */
  taken: boolean;
  /** Files or elements are attached: the message is about those. */
  attached: boolean;
  /** Lite mode's box at rest. */
  small: boolean;
}

/** The suggestion the box shows, if any: another assistant hasn't seen what it goes on from. */
export function suggestionShown(c: Pick<Conversation, "suggestion" | "engine">, box: BoxNow): string | undefined {
  return !box.text && !box.taken && !box.attached && !box.small && (c.engine ?? "claude") === box.engine ? c.suggestion : undefined;
}

/** Asks the server for what may come next in a thread that has just answered (it waits while that's on its way). */
export async function fetchSuggestion(root: string, thread: string): Promise<string | undefined> {
  try {
    const res = await fetch("/api/agent/suggestion", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: root, thread }) });
    const text = res.ok ? ((await res.json()) as { text?: unknown }).text : undefined;
    return typeof text === "string" && text ? text : undefined;
  } catch {
    return undefined;
  }
}
