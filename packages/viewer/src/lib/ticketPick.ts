import type { BranchIssue, PluginIcon } from "@pervidere/schema/plugins";
import { create } from "zustand";
import { useExplorer } from "../store.ts";
import { bridgeIo, linkBranch, peekDoc, type SideViewItem, sideViewItem, sideViewItems, splitKey } from "./pluginBridge.ts";
import { LIMITS } from "./pluginHost.ts";
import { usePluginUi } from "./pluginUi.ts";
import { type Tone, usePluginViews, type ViewMessage, type ViewRow, type ViewState, type ViewTabs } from "./pluginViews.ts";
import { useOpenProjects } from "./openProjects.ts";
import { refreshProjects, useProjectsPanel } from "./projectsPanel.ts";

/*
 * Attaching a Jira or Linear ticket to a branch (Bart 2026-12-23): the picker's state, what it lists
 * and its search, and the link's writes. The tickets are the plugins' own view rows; the search is
 * their search too, sent without touching the view's search box, and put back when the picker closes.
 * What it lists is pure (`pickSections`): tested in test/ticketPick.test.ts.
 */

export interface PickAsk {
  /** The branch it goes to; left out for a branch that doesn't exist yet (New worktree, New branch). */
  target?: { branch: string; where: string };
  /** The ticket it has now. */
  current?: BranchIssue;
  /** Done with the ticket; an error keeps the picker open and is shown. */
  onPick: (issue: BranchIssue) => Promise<{ error?: string }> | void;
}
interface PickState {
  ask?: PickAsk;
  query: string;
  /** A tracker's view key, or all of them. */
  only: string;
}
export const useTicketPick = create<PickState>(() => ({ query: "", only: "all" }));

/** A view that lists tickets and can search them, of a plugin that is on. */
export interface Tracker {
  key: string;
  name: string;
  icon?: PluginIcon;
  running: boolean;
  reason?: string;
}
const trackerOf = (i: SideViewItem): Tracker => ({ key: i.key, name: i.plugin.manifest?.name ?? i.plugin.id, icon: i.decl.icon, running: i.running, reason: i.reason });
export const trackers = (): Tracker[] => sideViewItems().filter((i) => i.decl.tabs && i.decl.search).map(trackerOf);

export interface PickRow {
  /** Unique in the picker: the view and the row. */
  id: string;
  issue: BranchIssue;
  /** `In progress · Jira` */
  sub: string;
  tone?: Tone;
}
export interface PickSection {
  title: string;
  rows: PickRow[];
  /** What the tracker says instead of rows ("Connect Jira", "No tickets match"). */
  message?: ViewMessage & { key: string };
  busy?: boolean;
}

/** A row's key and title: two-line rows have them apart, a one-line row starts its label with the key. */
function keyAndTitle(r: Pick<ViewRow, "id" | "label" | "kicker">) {
  const kicker = (r.kicker ?? r.id).slice(0, 40);
  const title = r.label.startsWith(`${kicker} `) ? r.label.slice(kicker.length + 1) : r.label;
  return { kicker, title: title.slice(0, 300) || kicker };
}
function rowOf(t: Tracker, r: Pick<ViewRow, "id" | "label" | "kicker" | "url" | "tone">, status?: string): PickRow {
  const { plugin, view } = splitKey(t.key);
  return { id: `${t.key}|${r.id}`, issue: { plugin, view, row: r.id, ...keyAndTitle(r), ...(r.url ? { url: r.url } : {}) }, sub: status ? `${status} · ${t.name}` : t.name, ...(r.tone ? { tone: r.tone } : {}) };
}

/** The tickets among a view's rows (the ones with a page). A one-line row's status is its group's name ("In Progress · 3"). */
export function ticketRows(t: Tracker, rows: readonly ViewRow[], group?: string): PickRow[] {
  return rows.flatMap((r) => [
    ...(r.url ? [rowOf(t, r, r.kicker ? r.description : group)] : []),
    ...(r.children ? ticketRows(t, r.children, r.url ? group : r.label.replace(/ · \d+$/, "")) : []),
  ]);
}

/** A pasted ticket link is one tracker's: only that one is searched. */
export function trackersFor(query: string, all: readonly Tracker[], states: Record<string, ViewState>): Tracker[] {
  const own = all.filter((t) => {
    const url = states[t.key]?.tickets?.url;
    return !!url && query.startsWith(url);
  });
  return own.length ? own : [...all];
}

export interface PickInput {
  trackers: readonly Tracker[];
  states: Record<string, ViewState>;
  tabs: Record<string, ViewTabs>;
  query: string;
  only: string;
}

/** What the picker lists: without a search the views' own lists and the tickets looked at; with one, each tracker's answer. */
export function pickSections({ trackers: all, states, tabs, query, only }: PickInput): PickSection[] {
  const shown = all.filter((t) => only === "all" || t.key === only);
  const q = query.trim();
  const seen = new Set<string>();
  const fresh = (rows: PickRow[]) => rows.filter((r) => !seen.has(r.id) && seen.add(r.id));
  if (q)
    return trackersFor(q, shown, states).map((t) => {
      if (!t.running) return stopped(t);
      const st = states[t.key];
      if (!st || st.busy || st.search !== q) return { title: t.name, rows: [], busy: true };
      return { title: t.name, rows: fresh(ticketRows(t, st.rows)), ...(st.message ? { message: { ...st.message, key: t.key } } : {}) };
    });
  const listed: PickSection = { title: "In your lists", rows: [] };
  const mine: PickSection = { title: "Assigned to you", rows: [] };
  const other: PickSection[] = [];
  for (const t of shown) {
    const st = states[t.key];
    if (!t.running) other.push(stopped(t));
    else if (!st || st.search || (st.busy && !st.rows.length)) other.push({ title: t.name, rows: [], busy: true });
    else if (st.message) other.push({ title: t.name, rows: [], message: { ...st.message, key: t.key } });
    else (st.filters?.some((f) => f.id === "assignee" && f.value === "me") ? mine : listed).rows.push(...fresh(ticketRows(t, st.rows)));
  }
  const looked = shown.filter((t) => t.running).flatMap((t) => (tabs[t.key]?.tabs ?? []).map((x) => rowOf(t, { ...x, id: x.row, label: x.title })));
  return [mine, listed, { title: "Looked at recently", rows: fresh(looked) }].filter((s) => s.rows.length).concat(other);
}
const stopped = (t: Tracker): PickSection => ({ title: t.name, rows: [], message: { title: `${t.name} isn't running`, description: t.reason, key: t.key } });

/** Every branch a ticket is on, by the ticket (`jira/issues|ACME-12`): "on hotfix" in the rows. */
export function attachedBranches(issues: Iterable<readonly [branch: string, issue: BranchIssue]>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [branch, i] of issues) {
    const list = (out[issueId(i)] ??= []);
    if (!list.includes(branch)) list.push(branch);
  }
  return out;
}
export const issueId = (i: BranchIssue) => `${i.plugin}/${i.view}|${i.row}`;
/** …from what the app has read: the Projects panel's worktrees and the open project's branches. */
export function knownAttached(): [string, BranchIssue][] {
  const trees = (useProjectsPanel.getState().list?.repos ?? []).flatMap((r) => r.worktrees).flatMap((w): [string, BranchIssue][] => (w.issue && w.branch ? [[w.branch, w.issue]] : []));
  return [...trees, ...Object.entries(usePluginUi.getState().git?.overview.issues ?? {})];
}

// ── The search ───────────────────────────────────────────────────────────────────────────────────

/** Views the picker searched, with what it sent last: their workers hold that, not their own box's text. */
const borrowed = new Map<string, string>();
let timer: ReturnType<typeof setTimeout> | undefined;
function send(key: string, text: string) {
  const { plugin, view } = splitKey(key);
  borrowed.set(key, text);
  bridgeIo.sendSearch(plugin, view, text);
}

/** Types in the picker's search: sent when the typing pauses (`now`: Enter, or cleared). */
export function searchTickets(text: string, now = false) {
  const query = text.slice(0, LIMITS.searchChars);
  useTicketPick.setState({ query });
  clearTimeout(timer);
  const q = query.trim();
  const go = () => {
    const states = usePluginViews.getState().states;
    const all = trackers().filter((t) => t.running);
    const to = new Set((q ? trackersFor(q, all, states) : all).map((t) => t.key));
    for (const t of all) {
      // what was sent counts, not what is answered: a search still on the way would come after a cleared box
      if (to.has(t.key) && (borrowed.get(t.key) ?? states[t.key]?.search ?? "") !== q) send(t.key, q);
    }
  };
  if (now || !q) go();
  else timer = setTimeout(go, LIMITS.searchMs);
}

export function openTicketPick(ask: PickAsk) {
  useTicketPick.setState({ ask, query: "", only: "all" });
  // a view left on a search shows its own list here
  searchTickets("", true);
}
/** Closes it; each view gets back the search its own box holds. */
export function closeTicketPick() {
  clearTimeout(timer);
  const own = usePluginViews.getState().search;
  for (const [key, sent] of [...borrowed]) if (sent !== (own[key] ?? "").trim()) send(key, (own[key] ?? "").trim());
  borrowed.clear();
  useTicketPick.setState({ ask: undefined, query: "", only: "all" });
}

// ── The link ─────────────────────────────────────────────────────────────────────────────────────

/** A branch and the project folder its writes go through. */
export interface BranchAt {
  via: string;
  branch: string;
  /** The checkout's folder, for the picker's line (default: `via`). */
  tree?: string;
  issue?: BranchIssue;
}
const reread = () => void refreshProjects(useOpenProjects.getState().order);

/** "Attach a ticket…" / "Change ticket…". */
export function askAttach(b: BranchAt) {
  openTicketPick({
    target: { branch: b.branch, where: (b.tree ?? b.via).split(/[\\/]/).pop()! },
    current: b.issue,
    onPick: async (issue) => {
      const r = await linkBranch(b.via, b.branch, issue);
      if (r.error) return r;
      reread();
      useExplorer.getState().notify(`Attached \`${issue.kicker}\` to \`${b.branch}\``, "done");
      return {};
    },
  });
}

/** "Detach ticket": at once, with Undo in the notice. */
export async function detachTicket(b: BranchAt & { issue: BranchIssue }) {
  const { notify } = useExplorer.getState();
  const r = await linkBranch(b.via, b.branch);
  if (r.error) return notify(`Couldn't detach ${b.issue.kicker}: ${r.error}`, "failed");
  reread();
  notify(`Detached \`${b.issue.kicker}\` from \`${b.branch}\``, "done", {
    label: "Undo",
    run: () =>
      void linkBranch(b.via, b.branch, b.issue).then((u) => {
        if (u.error) notify(`Couldn't attach ${b.issue.kicker} again: ${u.error}`, "failed");
        reread();
      }),
  });
}

// ── A ticket's text (the Welcome tab) ────────────────────────────────────────────────────────────

/** The start of a ticket's text as plain words: no headings, markup, images or code; cut at a word. */
export function excerpt(body: string | undefined, max = 260): string {
  const text = (body ?? "")
    .replace(/```[^]*?(```|$)/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*#{1,6}\s.*$/gm, "")
    .replace(/\\$/gm, "")
    .replace(/^\s*(>|[-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/gm, "")
    .replace(/^\s*([-*_]\s*){3,}$/gm, " ")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/(^|[^\w*])\*([^*\n]+)\*(?!\w)/g, "$1$2")
    .replace(/(^|[^\w])_([^_\n]+)_(?!\w)/g, "$1$2")
    .replace(/\\([\\`*_{}[\]()#+.!|>~-])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), max - 40)).replace(/[\s,;:.]+$/, "")}…`;
}

/** Tickets' texts read since the app started, by `issueId`; "" while on the way or without any. */
export const useTicketText = create<Record<string, string>>(() => ({}));
/** Reads a ticket's text once, when its plugin runs. */
export async function readTicketText(issue: BranchIssue) {
  const id = issueId(issue);
  const key = `${issue.plugin}/${issue.view}`;
  if (useTicketText.getState()[id] !== undefined || !sideViewItem(key)?.running) return;
  useTicketText.setState({ [id]: "" });
  const doc = await peekDoc(key, issue.row);
  if (doc) return useTicketText.setState({ [id]: excerpt(doc.body) });
  // no answer: asked again the next time the page shows
  useTicketText.setState((s) => Object.fromEntries(Object.entries(s).filter(([k]) => k !== id)), true);
}
