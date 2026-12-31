import type { FlowTone } from "@pervidere/schema";
import { create } from "zustand";
import { inBackground, runView, showThread, tellApart } from "./attention.ts";
import { readSetting, writeSetting } from "./settings.ts";

/*
 * What flows tell you (a "Send notification" step; contracts IDE-212, IDE-214): each is a card at the
 * bottom of the window (components/Notice.tsx), one at a time in the order they came, and stays in the
 * list behind the status bar's bell (components/NotificationsChip.tsx) until you clear it. The app's own
 * short messages (store `notify`) aren't kept: they are about what you just did.
 */

export interface FlowNotice {
  id: string;
  root: string;
  /** The conversation it runs in; a run's id. */
  run: string;
  /** It ran in the chat, not on its own in Agents & flows. */
  chat?: true;
  step: string;
  /** What the flow is called. */
  flow: string;
  text: string;
  tone: FlowTone;
  at: number;
  /** You opened or closed its card, or had the list open. */
  seen?: true;
}

const KEY = "pervidere.flowNotices";
/** Kept at most: the oldest go first. */
export const NOTICES_KEPT = 100;
/** How long a card stays that isn't about something wrong, counted only while you can see it. */
export const CARD_MS = 7000;

interface FlowNoticesState {
  /** Newest first. */
  list: FlowNotice[];
  /** Whose cards wait to be shown, the one on screen first. */
  line: string[];
  /** The list is open. */
  open: boolean;
}
const kept = () => {
  const list = readSetting<FlowNotice[]>(KEY, []);
  return Array.isArray(list) ? list : [];
};
export const useFlowNotices = create<FlowNoticesState>(() => ({ list: kept(), line: [], open: false }));
useFlowNotices.subscribe((s, p) => s.list !== p.list && writeSetting(KEY, s.list.length ? s.list : undefined));

/** `{step}` and `{branch}` in a notification's text. */
export const fillNotice = (text: string, names: { step: string; branch: string }): string => text.replace(/\{(step|branch)\}/g, (_, k: "step" | "branch") => names[k]);

let made = 0;
/** A flow's notification: its card, its place in the list, and the system's own while the app is behind. */
export function sendNotice(n: Omit<FlowNotice, "id" | "at" | "seen">): void {
  const at = Date.now();
  const id = `${at}-${++made}`;
  useFlowNotices.setState((s) => {
    // the same step again in the same run: the new card in the old one's place
    const old = s.list.find((x) => s.line.includes(x.id) && x.root === n.root && x.run === n.run && x.step === n.step);
    const list = [{ ...n, id, at, ...(s.open ? { seen: true as const } : {}) }, ...s.list].slice(0, NOTICES_KEPT);
    const line = old ? s.line.map((x) => (x === old.id ? id : x)) : [...s.line, id];
    return { list, line: line.filter((x) => list.some((y) => y.id === x)) };
  });
  tellApart(n.root, n.flow, n.text.replaceAll("`", ""), () => openNotice(id), n.tone === "done" || n.tone === "info");
}

const marked = (list: FlowNotice[], of: (n: FlowNotice) => boolean): FlowNotice[] => (list.some((n) => !n.seen && of(n)) ? list.map((n) => (!n.seen && of(n) ? { ...n, seen: true as const } : n)) : list);
/** The card goes. `seen`: you closed or opened it; else its time was up, and the bell still counts it. */
export function passNotice(id: string, seen: boolean): void {
  looked.delete(id);
  useFlowNotices.setState((s) => ({ line: s.line.filter((x) => x !== id), list: seen ? marked(s.list, (n) => n.id === id) : s.list }));
}
export const passAll = () => useFlowNotices.setState((s) => ({ line: [], list: marked(s.list, (n) => s.line.includes(n.id)) }));

const looked = new Map<string, number>();
/** The card was on screen for `ms` more, with the window in front: once that is long enough it goes. One about something wrong waits for you. */
export function lookedAt(id: string, ms: number): void {
  const n = useFlowNotices.getState().list.find((x) => x.id === id);
  if (!n || n.tone === "warning" || n.tone === "failed" || inBackground()) return;
  const all = (looked.get(id) ?? 0) + ms;
  if (all >= CARD_MS) passNotice(id, false);
  else looked.set(id, all);
}

/** The run, or the conversation, it came from; its project first. */
export function openNotice(id: string): void {
  const n = useFlowNotices.getState().list.find((x) => x.id === id);
  if (!n) return;
  passNotice(id, true);
  useFlowNotices.setState({ open: false });
  void (n.chat ? showThread(n.root, n.run) : runView.open?.(n.root, n.run));
}

/** Opens or closes the list. Open, everything in it has been seen, and no card stands over it. */
export const showNotices = (open: boolean) => useFlowNotices.setState((s) => (open ? { open, line: [], list: marked(s.list, () => true) } : { open }));
export const removeNotice = (id: string) => useFlowNotices.setState((s) => ({ list: s.list.filter((n) => n.id !== id), line: s.line.filter((x) => x !== id) }));
export const clearNotices = () => useFlowNotices.setState({ list: [], line: [], open: false });
export const unseen = (list: readonly FlowNotice[]) => list.filter((n) => !n.seen).length;
/** One as plain text (Copy). */
export const noticeText = (n: FlowNotice) => `${n.flow}: ${n.text.replaceAll("`", "")}`;
