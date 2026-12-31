import type { ThreadState } from "@pervidere/schema";
import { create } from "zustand";
import type { AgentItem } from "./agent.ts";
import { base, stepText } from "./conversationGroups.ts";
import { type Activity, type PanelGroup, type PanelModel, type PanelRow, type TicketGroup, ticketGroups } from "./projectsPanel.ts";
import { readSetting, writeSetting } from "./settings.ts";

/*
 * The Overview's map (Bart 2026-12-31): everything the Projects list knows, drawn as cards. A ticket is a
 * frame round the projects it is checked out in; a checkout with no ticket is a card of its own, in no group.
 * Pure (test/overview.test.ts) but for the store at the end; the rows are the Projects list's (lib/projectsPanel.ts).
 */

export interface OverviewCard {
  /** Its folder: what is picked, moved and read by. */
  key: string;
  row: PanelRow;
  group?: PanelGroup;
  /** The project's name; which one, when two have the same. */
  name: string;
  hint?: string;
}
/** One thing on the map: a ticket with its projects, or a checkout that has none. */
export interface OverviewUnit {
  key: string;
  ticket?: TicketGroup;
  cards: OverviewCard[];
}
export type Show = "all" | "needs" | "working" | "running";
export const SHOW_NAME: Record<Show, string> = { all: "Everything", needs: "Needs you", working: "Working", running: "Running" };

const cardOf = (row: PanelRow, group?: PanelGroup): OverviewCard => ({ key: row.dir, row, ...(group ? { group } : {}), name: group?.title ?? row.title, ...((group?.hint ?? row.hint) ? { hint: group?.hint ?? row.hint } : {}) });

/** The map's units: tickets first, then the checkouts without one, each repository's main one first. What is gone from the disk isn't drawn. */
export function overviewUnits(m: PanelModel): OverviewUnit[] {
  const there = (r: PanelRow) => r.state !== "missing";
  const tickets = ticketGroups(m).flatMap((ticket): OverviewUnit[] => {
    const cards = ticket.rows.filter((x) => there(x.row)).map((x) => cardOf(x.row, x.group));
    return cards.length ? [{ key: ticket.key, ticket, cards }] : [];
  });
  const alone = [...m.groups.flatMap((g) => g.rows.filter((r) => !r.issue && there(r)).map((r) => cardOf(r, g))), ...m.folders.filter(there).map((r) => cardOf(r))];
  return [...tickets, ...alone.map((c) => ({ key: c.key, cards: [c] }))];
}

const passes = (c: OverviewCard, show: Show) => show === "all" || (show === "needs" && c.row.activity === "needs-input") || (show === "working" && c.row.activity === "working") || (show === "running" && !!c.row.runs);

/** What the search and the Show filter leave: a ticket keeps the projects that pass, all of them when its own name is what was searched. */
export function filterUnits(units: readonly OverviewUnit[], text: string, show: Show): OverviewUnit[] {
  const q = text.trim().toLowerCase();
  return units.flatMap((u) => {
    const cards = u.cards.filter((c) => passes(c, show) && (!q || c.name.toLowerCase().includes(q) || c.row.haystack.includes(q)));
    return cards.length ? [{ ...u, cards }] : [];
  });
}

export interface OverviewTotals {
  needs: number;
  working: number;
  running: number;
}
export function overviewTotals(units: readonly OverviewUnit[]): OverviewTotals {
  const rows = units.flatMap((u) => u.cards.map((c) => c.row));
  return { needs: rows.filter((r) => r.activity === "needs-input").length, working: rows.filter((r) => r.activity === "working").length, running: rows.filter((r) => r.runs).length };
}

export const findCard = (units: readonly OverviewUnit[], key: string | undefined) => units.flatMap((u) => u.cards).find((c) => c.key === key);

// ── where things go ───────────────────────────────────────────────────────────────────────────────

export const UNIT_W = 430;
export const GAP = 20;
export interface Point {
  x: number;
  y: number;
}

/** How tall a unit is taken to be when columns are chosen: what its cards do isn't counted, so nothing changes column when an assistant starts. */
export const weightOf = (u: OverviewUnit, folded = false) => (u.ticket ? (folded ? 62 : 72 + u.cards.length * 74) : 66) + GAP;

/**
 * Columns, in the units' order: each goes under the shortest one. As many columns as make the whole about
 * as wide as a window. `heights`: as drawn, for what stands under what.
 */
export function layoutUnits(units: readonly OverviewUnit[], folded: Readonly<Record<string, boolean>>, heights: Readonly<Record<string, number>> = {}): Record<string, Point> {
  const total = units.reduce((n, u) => n + weightOf(u, folded[u.key]), 0);
  const columns = Math.max(1, Math.min(units.length, Math.ceil(Math.sqrt((total * 1.7) / (UNIT_W + GAP)))));
  const weight = Array.from({ length: columns }, () => 0);
  const bottom = Array.from({ length: columns }, () => 0);
  const out: Record<string, Point> = {};
  for (const u of units) {
    const c = weight.indexOf(Math.min(...weight));
    out[u.key] = { x: c * (UNIT_W + GAP), y: bottom[c]! };
    const w = weightOf(u, folded[u.key]);
    weight[c]! += w;
    bottom[c]! += heights[u.key] === undefined ? w : heights[u.key]! + GAP;
  }
  return out;
}

// ── what a chat says ──────────────────────────────────────────────────────────────────────────────

const oneLine = (s: string) => s.trim().split("\n")[0]!;
/** What an assistant asks, or what it is doing: beside "Claude asks" and "Claude is working". */
export function chatDetail(items: readonly AgentItem[], activity: Activity): string {
  if (activity === "needs-input") {
    const asked = items.findLast((it) => (it.kind === "permission" || it.kind === "checkpoint") && it.state === "waiting");
    if (asked?.kind === "permission") return oneLine(asked.questions?.[0]?.question ?? asked.form?.message ?? (asked.local ? asked.summary : `${asked.tool}: ${base(asked.summary)}`));
    if (asked?.kind === "checkpoint") return oneLine(asked.text);
    return items.some((it) => it.kind === "plan") ? "Its plan is ready" : "";
  }
  if (activity !== "working") return "";
  const step = items.findLast((it) => it.kind === "tool" && it.status === "running") ?? items.findLast((it) => it.kind === "tool" || it.kind === "user");
  return step?.kind === "tool" ? oneLine(stepText(step, true)) : "";
}

/** The last thing said in a chat, in one line: a ticket's list of chats. */
export function lastWords(items: readonly AgentItem[]): string {
  const it = items.findLast((x) => x.kind === "text" || x.kind === "user" || x.kind === "error");
  return it && "text" in it ? oneLine(it.text ?? "") : "";
}

/** Which of a folder's chats is its card's: the one that asks, else one that works, else one that finished unseen, else the one it shows. */
export function chatFor(threads: readonly { rec: { id: string }; state: ThreadState; seen: boolean }[], active: string): string {
  const of = (f: (t: (typeof threads)[number]) => boolean) => threads.find(f)?.rec.id;
  return of((t) => t.state === "needs-input") ?? of((t) => t.state === "working") ?? of((t) => t.state === "done" && !t.seen) ?? (threads.some((t) => t.rec.id === active) ? active : "main");
}

// ── the store ─────────────────────────────────────────────────────────────────────────────────────

const MOVED_KEY = "pervidere.overview.moved";
const FOLDED_KEY = "pervidere.overview.folded";
export const SIDE_W = 480;

export type OverviewTab = "changes" | "chat";
interface OverviewState {
  filter: string;
  show: Show;
  /** The card (its folder) or the ticket (its key) the side panel is about. */
  picked?: string;
  tab: OverviewTab;
  /** The file whose lines show, in which project. */
  file?: { dir: string; path: string };
  /** The chat shown for a folder, once one was picked there. */
  chat: Record<string, string>;
  /** Written and not sent, by folder and chat, or by ticket. */
  draft: Record<string, string>;
  /** Which projects a ticket's message goes to, once that was changed. */
  only: Record<string, string[]>;
  folded: Record<string, boolean>;
  moved: Record<string, Point>;
  /** Where the map was left. */
  view?: { x: number; y: number; zoom: number };
}
const record = <T,>(key: string) => {
  const v = readSetting<Record<string, T>>(key, {});
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
};
export const useOverview = create<OverviewState>(() => ({ filter: "", show: "all", tab: "changes", chat: {}, draft: {}, only: {}, folded: record<boolean>(FOLDED_KEY), moved: record<Point>(MOVED_KEY) }));
useOverview.subscribe((s, p) => {
  if (s.folded !== p.folded) writeSetting(FOLDED_KEY, Object.keys(s.folded).length ? s.folded : undefined);
  if (s.moved !== p.moved) writeSetting(MOVED_KEY, Object.keys(s.moved).length ? s.moved : undefined);
});

/** Every repository of the Projects list, as the map last read it: what a ticket can still be added to. */
export const useOverviewProjects = create<{ list: PanelGroup[] }>(() => ({ list: [] }));

/** A click: the side panel shows it, on the tab that is open there, on Changes when it was closed. */
export const pickUnit = (key: string, tab?: OverviewTab) => useOverview.setState((s) => ({ picked: key, tab: tab ?? (s.picked ? s.tab : "changes"), ...(s.picked === key ? {} : { file: undefined }) }));
export const unpick = () => useOverview.setState({ picked: undefined, file: undefined });
export const foldTicket = (key: string, folded: boolean) =>
  useOverview.setState((s) => {
    const { [key]: _, ...rest } = s.folded;
    return { folded: folded ? { ...rest, [key]: true } : rest };
  });
export const moveUnit = (key: string, to: Point) => useOverview.setState((s) => ({ moved: { ...s.moved, [key]: { x: Math.round(to.x), y: Math.round(to.y) } } }));
export const arrangeAgain = () => useOverview.setState({ moved: {} });
export const setDraft = (key: string, text: string) => useOverview.setState((s) => ({ draft: { ...s.draft, [key]: text } }));
