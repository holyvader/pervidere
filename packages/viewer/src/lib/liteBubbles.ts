import { MOTION } from "@pervidere/design-system";
import type { AgentItem, Lane } from "./agent.ts";
import { answerBubbles } from "./conversationGroups.ts";
import { WORKTREE_FENCE } from "@pervidere/schema";
import { FLOW_FENCE } from "./flowDraft.ts";
import { type Block, parseBlocks } from "./markdown.ts";

/*
 * Claude's lite mode (Bart, 2026-12-22): which bubbles float over the editor. What is said appears as it
 * is added to the conversation and goes by itself after a moment; Claude's last message stays until it's
 * closed or the conversation goes on (you write, or Claude says something new); at most three at once. Keyed by the conversation and the item's place in it, so a bubble is
 * never drawn again as another one. Pure; tested in test/liteBubbles.test.ts.
 */

export interface LiteBubble {
  /** `<conversation>:<item index>`. */
  key: string;
  index: number;
  side: "you" | "claude";
  /** Stays until it's closed or the conversation goes on (Claude's last message, an error, a plan). */
  sticky: boolean;
  /** Fading out: still drawn, no longer counted. */
  leaving?: boolean;
}

export interface LiteFeed {
  conv: string;
  /** Items already looked at. */
  seen: number;
  bubbles: LiteBubble[];
}

export const LITE_MAX = 3;
/** How long a row takes to fade and give its place away (claudeLite.css). */
export const LITE_FADE_MS = MOTION.relayout;

/** How long a bubble stays, by how much there is to read. */
export const bubbleLife = (chars: number) => Math.min(12_000, 4000 + 35 * chars);

/** Fades the oldest until at most `max` are left; ones that stay go only when nothing else can. */
export function trimBubbles(bubbles: LiteBubble[], max = LITE_MAX): LiteBubble[] {
  let out = bubbles;
  for (;;) {
    const shown = out.filter((b) => !b.leaving);
    if (shown.length <= max) return out;
    // (never the newest: it's what was just said)
    const drop = shown.slice(0, -1).find((b) => !b.sticky) ?? shown[0]!;
    out = out.map((b) => (b === drop ? { ...b, leaving: true } : b));
  }
}

/** The bubbles after the conversation went on. Another conversation starts with none: nothing old pops up. */
export function feedBubbles(state: LiteFeed, conv: string, items: readonly AgentItem[], max = LITE_MAX): LiteFeed {
  if (state.conv !== conv || items.length < state.seen) return { conv, seen: items.length, bubbles: [] };
  if (items.length === state.seen) {
    const bubbles = trimBubbles(state.bubbles, max);
    return bubbles === state.bubbles ? state : { ...state, bubbles };
  }
  let bubbles = state.bubbles;
  const put = (index: number, side: LiteBubble["side"], sticky: boolean) => {
    // the conversation goes on (you wrote, or Claude says something new): what stayed is no longer the last word
    // (but "Contracts not checked" comes before the reply it warns about: it stays until you write)
    const warns = (b: LiteBubble) => {
      const it = items[b.index];
      return side !== "you" && it?.kind === "contracts" && !!it.failed;
    };
    bubbles = bubbles.map((b) => (b.sticky && b.index !== index && !warns(b) ? { ...b, sticky: false } : b));
    const key = `${conv}:${index}`;
    const next: LiteBubble = { key, index, side, sticky };
    bubbles = bubbles.some((b) => b.key === key) ? bubbles.map((b) => (b.key === key ? next : b)) : [...bubbles, next].sort((a, b) => a.index - b.index);
  };
  for (let i = state.seen; i < items.length; i++) {
    const it = items[i]!;
    if (it.kind === "user") put(i, "you", false);
    else if (it.kind === "text" || it.kind === "note") put(i, "claude", false);
    // what waits for you: a line still broken, a contract to accept
    else if (it.kind === "contracts") {
      if (!it.sent && (it.failed || it.broken.length || it.edits?.length)) put(i, "claude", true);
    } else if (it.kind === "error" || it.kind === "plan") put(i, "claude", true);
    else if (it.kind === "end" && !it.plan) {
      const last = lastSaid(items, i);
      if (!it.ok || last === undefined) put(i, "claude", !it.stopped);
      else put(last, "claude", true);
    }
  }
  return { conv, seen: items.length, bubbles: trimBubbles(bubbles, max) };
}

/** Claude's last message in the turn that ends at `end` (undefined: it said nothing). */
function lastSaid(items: readonly AgentItem[], end: number): number | undefined {
  for (let i = end - 1; i >= 0; i--) {
    const k = items[i]!.kind;
    if (k === "text") return i;
    if (k === "user" || k === "end") return undefined;
  }
  return undefined;
}

/** What waits for your answer: a permission question (a parallel step's too, `who`), or a flow's checkpoint. */
export type LiteQuestion = { item: Extract<AgentItem, { kind: "permission" | "checkpoint" }>; who?: string };

export function openQuestion(items: readonly AgentItem[], lanes?: Record<string, Lane>): LiteQuestion | undefined {
  const waits = (it: AgentItem): it is LiteQuestion["item"] => (it.kind === "permission" || it.kind === "checkpoint") && it.state === "waiting";
  const own = items.find(waits);
  if (own) return { item: own };
  for (const lane of Object.values(lanes ?? {})) {
    const it = lane.items.find(waits);
    if (it) return { item: it, who: lane.label };
  }
  return undefined;
}

/** An answer this long is cut to its start in a bubble; the rest is in the full conversation. */
const SHORT = 360;
const SHORT_ITEMS = 4;

/** The start of an answer: its first section, cut after about `SHORT` characters. `cut`: there's more. */
export function shortAnswer(text: string): { blocks: Block[]; cut: boolean } {
  const sections = answerBubbles(parseBlocks(text));
  const first = sections[0] ?? [];
  const blocks: Block[] = [];
  let left = SHORT;
  let cut = sections.length > 1;
  for (const b of first) {
    if (blocks.length && (left <= 0 || (b.kind === "code" && b.lang !== FLOW_FENCE && b.lang !== WORKTREE_FENCE) || b.kind === "table")) {
      cut = true;
      break;
    }
    if (b.kind === "list" && b.items.length > SHORT_ITEMS) {
      blocks.push({ ...b, items: b.items.slice(0, SHORT_ITEMS) });
      cut = true;
      break;
    }
    blocks.push(b);
    left -= b.kind === "list" ? b.items.join("").length : "text" in b ? b.text.length : SHORT;
  }
  return { blocks, cut };
}
