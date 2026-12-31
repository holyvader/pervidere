import { create } from "zustand";
import { type AgentItem, useAgent } from "./agent.ts";
import { useLoop } from "./agentLoop.ts";
import { useLite } from "./claudeLite.ts";
import { nowFlow, onScreen, pillAsks, type PillFlow, pillKey, useFlowPill } from "./flowPill.ts";
import { useFlowRuns } from "./flowRuns.ts";
import { usePlace } from "./libraryPlace.ts";
import { useLoopEditor } from "./loopEditor.ts";
import { replyable } from "./questions.ts";
import { convOf, screenKey, useThreads } from "./threads.ts";
import { useExplorer } from "../store.ts";

/*
 * What a flow asks, right over the message box until it's answered (components/agent/FlowAsk.tsx,
 * contract IDE-74): the chat's own flow, or a run outside the chats (another chat's flow asks there). A decision takes what's written in
 * the box as what should change; a permission has its own buttons. In dock mode, or with the chat
 * closed, the top bar's card has it (lib/flowPill.ts).
 */

export interface FlowAsk {
  flow: PillFlow;
  item: Extract<AgentItem, { kind: "permission" | "checkpoint" }>;
  /** The parallel step that asks. */
  who?: string;
  /** The flow of the conversation on screen. */
  here: boolean;
}

/** What becomes of changes asked for at a checkpoint with no connection for them; nothing when the flow says it. */
export const changesLine = (it: FlowAsk["item"]): string | undefined => (it.kind !== "checkpoint" || !it.changes ? undefined : it.changes.to ? `it goes to "${it.changes.to}"` : "no step can make it, so the flow ends");

/** The question put aside with "Answer later": the box is the chat's again, and the question stays where its flow is. */
export const useAskLater = create<{ id?: string }>(() => ({}));

/** The question over the message box of the conversation on screen. */
export function flowAsk(): FlowAsk | undefined {
  const flow = nowFlow()?.flow;
  const k = screenKey();
  if (flow?.state !== "running" || !k || k.root !== flow.root) return undefined;
  const here = !flow.run && k.thread === flow.id;
  // another chat's flow asks there; a run's own page in Agents & flows has the question in it
  if (!here && (!flow.run || onScreen(flow))) return undefined;
  // the chat's own permissions are asked in the conversation, at its end
  const ask = pillAsks(flow, convOf(flow.root, flow.id)).find((a) => !here || a.item.kind === "checkpoint");
  if (!ask || ask.item.id === useAskLater.getState().id) return undefined;
  // the chat's assistant asks something itself: that comes first
  const a = useAgent.getState();
  if (!here && a.running && replyable(a.items)) return undefined;
  return { flow, ...ask, here };
}
/** Whether the chat on screen has this flow's question over its message box. */
export function askedInChat(f: PillFlow): boolean {
  const a = useAgent.getState();
  if (!a.open || a.historyOpen || useLite.getState().on) return false;
  const ask = flowAsk();
  return !!ask && pillKey(ask.flow) === pillKey(f);
}

/** Draws again when the question may have come, moved or gone. */
export function useFlowAsk(): FlowAsk | undefined {
  useFlowPill((s) => s.chat);
  useFlowRuns((s) => s.runs);
  useFlowRuns((s) => s.shown);
  useThreads((s) => s.byProject);
  useThreads((s) => s.shown);
  useAgent((s) => s.items);
  useAgent((s) => s.running);
  useExplorer((s) => s.pluginSpace);
  useLoopEditor((s) => s.open);
  usePlace((s) => `${s.tab}${s.page?.kind}`);
  useLoop((s) => s.checkpoint);
  useAskLater((s) => s.id);
  return flowAsk();
}
