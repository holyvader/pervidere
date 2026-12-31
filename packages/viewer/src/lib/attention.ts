import { create } from "zustand";
import { type AgentItem, type Conversation, useAgent } from "./agent.ts";
import { nameOf } from "./assistants.ts";
import { switchTo } from "./openProjects.ts";
import { labelOf } from "./projectLabels.ts";
import { asksText, type PermissionItem } from "./questions.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { convOf, screenKey, selectThread, useThreads } from "./threads.ts";

/*
 * Told when an assistant waits and the app isn't in front: a system notification for each new question,
 * approval, checkpoint or plan, in any project and thread; pressing it brings the app and that conversation
 * forward. `calls` goes to the desktop app with the menu's state (lib/appMenu.ts): it also bounces the Dock
 * icon, which needs no permission from macOS. The text never holds a command or a file's content (a
 * notification shows on a locked screen).
 */

const ON_KEY = "pervidere.notifyWaiting";
export type NotifyPermission = NotificationPermission | "unsupported";
const permissionNow = (): NotifyPermission => (typeof Notification === "undefined" ? "unsupported" : Notification.permission);

export const useAttention = create<{ on: boolean; permission: NotifyPermission; calls: number; /** How often a pressed notification asked for the window (the desktop app shows a hidden one). */ raise: number }>(() => ({ on: readSetting(ON_KEY, true), permission: permissionNow(), calls: 0, raise: 0 }));
const bringForward = () => {
  window.focus();
  useAttention.setState((s) => ({ raise: s.raise + 1 }));
};

/** The setting: in a browser, turning it on asks the browser's permission. */
export async function setNotifyWaiting(on: boolean): Promise<void> {
  writeSetting(ON_KEY, on ? undefined : false);
  useAttention.setState({ on });
  if (on && permissionNow() === "default") await Notification.requestPermission().catch(() => {});
  useAttention.setState({ permission: permissionNow() });
}

const waits = (it: AgentItem) => (it.kind === "permission" || it.kind === "checkpoint") && it.state === "waiting";

/** What a conversation waits for: which item, and the notification's words. `ran`: its turn was going on a moment ago (a plan from an earlier day is no news). */
export function waitingOn(c: Pick<Conversation, "items" | "lanes">, running: boolean, ran: boolean): { id: string; text: string } | undefined {
  const it = c.items.find(waits) ?? Object.values(c.lanes ?? {}).flatMap((l) => l.items).find(waits);
  if (it?.kind === "permission") return { id: it.id, text: sentence(it.local ? it.summary : asksText(it as PermissionItem).replace(/^asks: /, "")) };
  if (it?.kind === "checkpoint") return { id: it.id, text: sentence(it.yes ? it.text.split("\n")[0]! : `${it.step}: approve it or ask for changes`) };
  if (running || !ran) return undefined;
  const plan = c.items.findLast((x) => x.kind === "plan" || x.kind === "user");
  return plan?.kind === "plan" ? { id: plan.id, text: "The plan is ready to read" } : undefined;
}
const sentence = (s: string) => {
  const t = s.replace(/\s+/g, " ").trim();
  return `${t.charAt(0).toUpperCase()}${t.length > 160 ? `${t.slice(1, 159)}…` : t.slice(1)}`;
};

/** Whether the app is behind something else (another app, tab or a minimised window). */
export const inBackground = () => typeof document !== "undefined" && (document.hidden || !document.hasFocus());

/** What each thread waited for when last looked at, with its notification if one was shown. */
const seen = new Map<string, { id?: string; note?: Notification; running: boolean }>();

function look() {
  const { byProject, shown } = useThreads.getState();
  const keys = new Map<string, { root: string; thread: string }>();
  for (const [root, p] of Object.entries(byProject)) for (const thread of Object.keys(p.conv)) keys.set(`${root}\n${thread}`, { root, thread });
  if (shown) keys.set(`${shown.root}\n${shown.thread}`, shown);
  for (const [k, { root, thread }] of keys) {
    const c = convOf(root, thread);
    if (!c) continue;
    const before = seen.get(k);
    const now = waitingOn(c, c.running, !!before?.running || (!!before?.id && !c.running));
    if (now?.id !== before?.id) before?.note?.close();
    const note = now && now.id !== before?.id && inBackground() ? tell(root, thread, c.engine, now) : now ? before?.note : undefined;
    seen.set(k, { id: now?.id, note, running: c.running });
  }
}

function tell(root: string, thread: string, engine: Conversation["engine"], what: { id: string; text: string }): Notification | undefined {
  if (!useAttention.getState().on) return undefined;
  useAttention.setState((s) => ({ calls: s.calls + 1 }));
  if (permissionNow() !== "granted") return undefined;
  const title = thread === "main" ? undefined : useThreads.getState().byProject[root]?.list.find((t) => t.id === thread)?.title;
  try {
    // the tag: a question asked again after a reload replaces its own notification
    const note = new Notification(`${nameOf(engine ?? "claude")} is waiting for you`, { body: `${labelOf(root)}${title ? ` · ${title}` : ""}\n${what.text}`, tag: what.id });
    note.onclick = () => {
      note.close();
      bringForward();
      void showThread(root, thread);
    };
    return note;
  } catch {
    return undefined; // a browser that shows them only from a service worker
  }
}

/** Something began or ended while the app isn't in front (a flow's run that started by itself, or failed): the same notification, with its own words. `calm`: news only, so the Dock icon doesn't bounce. */
export function tellApart(root: string, title: string, text: string, show: () => void, calm = false): void {
  if (!inBackground() || !useAttention.getState().on) return;
  if (!calm) useAttention.setState((s) => ({ calls: s.calls + 1 }));
  if (permissionNow() !== "granted") return;
  try {
    const note = new Notification(title, { body: `${labelOf(root)}\n${sentence(text)}` });
    note.onclick = () => {
      note.close();
      bringForward();
      void (async () => {
        if (screenKey()?.root !== root) await switchTo(root);
        show();
      })();
    };
  } catch {
    // a browser that shows them only from a service worker
  }
}

/** Shows a flow's run in the Flows view (lib/flowRuns.ts puts itself here: it tells through this file). */
export const runView: { show?: (run: string) => void; /** Its project first. */ open?: (root: string, run: string) => Promise<void> } = {};
/** Brings a thread's conversation on screen, opening its project if another one is. */
export async function showThread(root: string, thread: string) {
  const here = () => {
    const k = screenKey();
    return k?.root === root && k.thread === thread;
  };
  // a flow's run outside the chat is in the Flows view
  if (useThreads.getState().byProject[root]?.list.find((t) => t.id === thread)?.flow) {
    if (screenKey()?.root !== root) await switchTo(root);
    return runView.show?.(thread);
  }
  if (!here()) {
    if (screenKey()?.root !== root) await switchTo(root);
    if (!here()) selectThread(thread);
  }
  useAgent.getState().setOpen(true);
}

let timer: ReturnType<typeof setTimeout> | undefined;
/** Starts watching every conversation (main.tsx). */
export function startAttention() {
  const later = () => (timer ??= setTimeout(() => ((timer = undefined), look()), 200));
  useThreads.subscribe(later);
  useAgent.subscribe((s, p) => (s.items !== p.items || s.running !== p.running || s.lanes !== p.lanes) && later());
  later();
}
