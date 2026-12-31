import { useEffect } from "react";
import { useShallow } from "zustand/react/shallow";
import { currentEngine, engineOf, type Conversation, ensureHistory, useAgent } from "../../lib/agent.ts";
import { nameOf, useAssistants } from "../../lib/assistants.ts";
import { chatFor } from "../../lib/overview.ts";
import { type Activity, activityOfThread, type PanelRow } from "../../lib/projectsPanel.ts";
import { convOf, loadThreads, markSeen, threadsWithState, useThreads } from "../../lib/threads.ts";

/* The chats behind the Overview's cards: which one is a folder's, and reading one that may not be on screen in the panel. */

export interface ChatKey {
  root: string;
  thread: string;
}
/** The project a row's chats belong to: a thread's own copy has its project's. */
export const chatRoot = (r: Pick<PanelRow, "dir" | "thread">) => r.thread?.rootDir ?? r.dir;
/** The chat a card stands for. */
export function chatKeyOf(r: Pick<PanelRow, "dir" | "thread">): ChatKey {
  const root = chatRoot(r);
  return { root, thread: r.thread?.id ?? chatFor(threadsWithState(root), useThreads.getState().byProject[root]?.active ?? "main") };
}
/** The assistant's name in a chat; none while every assistant is off. */
export const chatAiName = (k: ChatKey) => (currentEngine() ? nameOf(engineOf(convOf(k.root, k.thread) ?? {})) : undefined);

/** A chat that ended and wasn't looked at, in a folder the Projects list has nothing to say about. */
export function finished(r: { dir: string; thread?: PanelRow["thread"] }): Activity {
  const root = chatRoot(r);
  if (!useThreads.getState().byProject[root]) return undefined;
  const t = threadsWithState(root).find((x) => x.state === "done" && !x.seen && (!r.thread || x.rec.id === r.thread.id));
  return t && activityOfThread(t.state, t.seen);
}

const FIELDS = ["items", "draft", "running", "lanes", "queue", "checking", "answered", "background", "startedAt", "conversationId", "engine", "pick", "sessionId"] as const;
type ChatFields = Pick<Conversation, Exclude<(typeof FIELDS)[number], "running" | "startedAt" | "conversationId">> & { running: boolean; startedAt?: string; conversationId: string };
/** A chat's conversation as it goes on, whichever place holds it now. */
export function useChat(k: ChatKey): ChatFields | undefined {
  const shown = useThreads((s) => s.shown?.root === k.root && s.shown.thread === k.thread);
  const kept = useThreads((s) => s.byProject[k.root]?.conv[k.thread]);
  const here = useAgent(useShallow((s) => (shown ? (Object.fromEntries(FIELDS.map((f) => [f, (s as unknown as Record<string, unknown>)[f]])) as unknown as ChatFields) : undefined)));
  return shown ? here : (kept as ChatFields | undefined);
}

/** Reads a chat that is looked at, and counts what it finished as seen (not in a list of chats: `seen` off). */
export function useReadChat(dir: string, k: ChatKey, on: boolean, seen = true) {
  useEffect(() => {
    if (on) void loadThreads(dir);
  }, [dir, on]);
  useEffect(() => {
    if (on) void ensureHistory(k.root, k.thread).catch(() => undefined);
  }, [k.root, k.thread, on]);
  const unseen = useThreads((s) => !!s.byProject[k.root]?.unseen[k.thread]);
  useEffect(() => {
    if (on && seen && unseen) markSeen(k.root, k.thread);
  }, [k.root, k.thread, unseen, on, seen]);
}

/** The assistant a chat's next message goes to. */
export function useChatEngine(k: ChatKey) {
  const s = useAssistants();
  const c = useChat(k);
  return s.on.length ? engineOf(c ?? {}, s) : undefined;
}
