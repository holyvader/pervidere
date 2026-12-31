import { create } from "zustand";
import { useExplorer } from "../store.ts";
import { type AgentItem, type Conversation, useAgent } from "./agent.ts";
import { type StartedFlow, useLoop } from "./agentLoop.ts";
import { showThread } from "./attention.ts";
import { type FlowRun, type RunState, runName, showRun, useFlowRuns } from "./flowRuns.ts";
import { runOutcome, type RunStep, runSteps } from "./flowRunView.ts";
import { usePlace } from "./libraryPlace.ts";
import { useLoopEditor } from "./loopEditor.ts";
import { plural } from "./text.ts";
import { convOf, screenKey, threadState, useThreads } from "./threads.ts";

/*
 * The flow in the top bar (Bart, 2026-12-29: "if a flow starts, I should see it wherever I am"): one pill
 * in every view for the one flow that runs, in any project, in the chat or outside it; then for what it
 * left you to look at. What the pill and its card say is `pillView` (pure; test/flowPill.test.ts); this
 * file also decides when the card opens by itself. It never takes the focus.
 */

/** What the pill is about: a run outside the chat, or a flow in a conversation. */
export interface PillFlow {
  root: string;
  /** Its conversation; the run's id. */
  id: string;
  name: string;
  why: string;
  state: RunState;
  detail?: string;
  plan: readonly string[];
  /** The conversation's length when it began. */
  from: number;
  at: number;
  endedAt?: number;
  /** Undefined: it runs in the chat. */
  run?: FlowRun;
}

/** How long the card stays by itself once a flow started, and the pill of one that left nothing to look at. */
export const CARD_MS = 6000;
export const GONE_MS = 10_000;

interface FlowPillState {
  /** The flow of the chat that runs, or just ended. */
  chat?: PillFlow;
  /** Those that ended since the app was opened and that you haven't seen or put away (`root\nid`), with when each began. */
  news: Record<string, number>;
  /** The card is open for this flow: it just started, it asks, or you pressed the pill. */
  card?: { key: string; by: "start" | "asks" | "you" };
}
export const useFlowPill = create<FlowPillState>(() => ({ news: {} }));

export const pillKey = (f: Pick<PillFlow, "root" | "id">) => `${f.root}\n${f.id}`;
const ofRun = (root: string, r: FlowRun): PillFlow => ({ root, id: r.id, name: runName(r), why: r.why, state: r.state, ...(r.detail ? { detail: r.detail } : {}), plan: r.plan ?? [], from: 0, at: r.at, ...(r.endedAt ? { endedAt: r.endedAt } : {}), run: r });

/** Which flow the pill shows: the one running; else the last that ended of those with something for you. `rest`: how many more of this project's have changes to take. */
export function pillFlow(s: { runs: Record<string, FlowRun[]>; chat?: PillFlow; news: Record<string, number>; root?: string }): { flow: PillFlow; rest: number } | undefined {
  const all = Object.entries(s.runs).flatMap(([root, runs]) => runs.map((r) => ofRun(root, r)));
  if (s.chat) all.push(s.chat);
  const live = all.find((f) => f.state === "running");
  const undecided = (f: PillFlow) => f.root === s.root && f.state !== "running" && f.run?.changes === "waiting";
  // decided: nothing is left to look at
  const left = all.filter((f) => undecided(f) || (s.news[pillKey(f)] && (!f.run?.changes || f.run.changes === "waiting")));
  const flow = live ?? left.sort((a, b) => (b.endedAt ?? b.at) - (a.endedAt ?? a.at))[0];
  return flow && { flow, rest: all.filter((f) => undecided(f) && f !== flow).length };
}

/** The folders among `dirs` that wait for an answer to something else than the flow in the pill, which says so itself. `of`: a folder's project; `waiting`: a project's conversations that wait. */
export function besidesPill(dirs: string[], flow: Pick<PillFlow, "root" | "id"> | undefined, of: (dir: string) => string, waiting: (root: string) => string[]): string[] {
  return dirs.filter((d) => of(d) !== flow?.root || waiting(flow.root).some((id) => id !== flow.id));
}

export type PillLook = "started" | "running" | "asks" | "done" | "failed" | "quiet";
export interface PillStep {
  name: string;
  state?: RunStep["state"];
}
export interface PillView {
  look: PillLook;
  /** Beside the flow's name: "step 2 of 4 · Run the tests". */
  detail: string;
  headline: string;
  /** Why it started and where it works, or how it ended. */
  says: string;
  steps: PillStep[];
}

const STEP_WORDS: Record<RunStep["state"], string> = { working: "Working", waiting: "Waiting for you", done: "Done", failed: "Failed" };
export const stepWords = (s: PillStep) => (s.state ? STEP_WORDS[s.state] : "");

/** What the pill and its card say. `asks`: it waits for an answer; `away`: its project's name, when another one is open; `fresh`: how it ended is news. */
export function pillView(f: PillFlow, c: Pick<Conversation, "items" | "changed"> | undefined, o: { asks: boolean; fresh: boolean; away?: string }): PillView {
  const live = f.state === "running";
  const { steps: taken } = runSteps((c?.items ?? []).slice(f.from), live);
  const last = taken.at(-1);
  // what the plan doesn't name (a run from before it was kept) comes after it; what started the flow is no step of it
  const names = [...f.plan, ...taken.map((s) => s.name).filter((n, i, all) => all.indexOf(n) === i && !f.plan.includes(n) && (i > 0 || !f.plan.length))];
  const steps = names.map((name): PillStep => {
    const s = taken.findLast((x) => x.name === name);
    return { name, ...(s ? { state: live && s === last && o.asks ? ("waiting" as const) : s.state } : {}) };
  });
  const at = last ? names.indexOf(last.name) : -1;
  const place = !f.run ? "It runs in the chat." : f.run.where === "copy" ? "It works in its own copy." : "It works in the project folder.";
  const why = `${f.why}. ${place}`;
  const waiting = f.run?.changes === "waiting";
  const files = c?.changed?.length ? plural(c.changed.length, "file") : "files";
  const say = (look: PillLook, detail: string, headline: string, says: string): PillView => ({ look, detail: o.away ? `in ${o.away} · ${detail}` : detail, headline, says, steps });
  if (live) {
    if (o.asks) return say("asks", "needs you", `${f.name} needs you`, why);
    if (at < 0) return say("started", "started", `${f.name} started`, why);
    return say("running", `step ${at + 1} of ${names.length} · ${last!.name}`, `${f.name} is running`, why);
  }
  const took = `It changed ${files} in its own copy. Your files are as they were.`;
  if (f.state === "failed" && o.fresh) return say("failed", last ? `failed at ${last.name}` : "didn't start", `${f.name} failed`, [f.detail && ended(f.detail), waiting && took].filter(Boolean).join(" "));
  if (waiting) return say(f.state === "passed" ? "done" : "quiet", `${f.state === "passed" ? "finished" : f.state} · changes to take`, `${f.name} ${f.state === "passed" ? "finished" : f.state === "failed" ? "failed" : "stopped"}`, took);
  if (f.state === "stopped") return say("quiet", "stopped", `${f.name} stopped`, f.detail && f.detail !== "Flow stopped" ? ended(f.detail) : "You stopped it.");
  return say("done", "finished", `${f.name} finished`, f.run?.where === "copy" ? "It changed nothing." : f.detail ? ended(f.detail) : "");
}
const ended = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);

/** Which steps the pill draws: a long flow's bars get thinner, never more than its place. */
export const barWidth = (n: number) => Math.max(2, Math.min(12, Math.floor((72 - 2 * (n - 1)) / Math.max(1, n))));

const waits = (it: AgentItem): it is Extract<AgentItem, { kind: "permission" | "checkpoint" }> => (it.kind === "permission" || it.kind === "checkpoint") && it.state === "waiting";
/** What the flow asks you now, a parallel step's too. */
export function pillAsks(f: PillFlow, c: Conversation | undefined): { item: ReturnType<typeof asWaiting>; who?: string }[] {
  if (f.state !== "running" || !c) return [];
  return [
    ...c.items.slice(f.from).filter(waits).map((item) => ({ item })),
    ...Object.values(c.lanes ?? {}).flatMap((l) => l.items.filter(waits).map((item) => ({ item, who: l.label }))),
  ];
}
const asWaiting = (it: Extract<AgentItem, { kind: "permission" | "checkpoint" }>) => it;

// ── What's on screen, and when the card opens ────────────────────────────────────────────────────

/** Whether the flow itself is on screen, with what it asks: its run in Agents & flows, or its conversation. */
export function onScreen(f: PillFlow): boolean {
  return runInView({ root: f.root, run: f.id, ...(f.run ? {} : { chat: true }) });
}
export function runInView(f: { root: string; run: string; chat?: boolean }): boolean {
  if (useExplorer.getState().snapshot?.rootDir !== f.root) return false;
  if (f.chat) {
    const a = useAgent.getState();
    const k = screenKey();
    return a.open && !a.historyOpen && k?.root === f.root && k.thread === f.run;
  }
  return listsShown(f.root) && useFlowRuns.getState().shown === f.run;
}
/** Whether the lists of Agents & flows are on screen, which say that it runs or needs you: the card would only cover them. */
export const listed = (f: PillFlow): boolean => !!f.run && listsShown(f.root);
function listsShown(root: string): boolean {
  const ex = useExplorer.getState();
  const place = usePlace.getState();
  return ex.snapshot?.rootDir === root && ex.pluginSpace?.view === "flows" && !useLoopEditor.getState().open && place.tab === "flow" && !place.page;
}

const without = (news: Record<string, number>, key: string) => Object.fromEntries(Object.entries(news).filter(([k]) => k !== key));
/** The flow itself: its run in its project's Flows view, or its conversation. */
export function goToFlow(f: PillFlow): void {
  putAway(f);
  void (f.run ? showRun(f.root, f.id) : showThread(f.root, f.id));
}
/** The card closes; how it ended has been seen. */
export function putAway(f: PillFlow): void {
  useFlowPill.setState((s) => ({ card: undefined, news: f.state === "running" ? s.news : without(s.news, pillKey(f)) }));
}
export const closeCard = () => useFlowPill.setState({ card: undefined });

export const nowFlow = () => {
  const { chat, news } = useFlowPill.getState();
  return pillFlow({ runs: useFlowRuns.getState().runs, chat, news, root: useExplorer.getState().snapshot?.rootDir });
};
const chatFlow = (f: StartedFlow): PillFlow => ({ root: f.root, id: f.thread, name: f.name, why: "You started it", state: "running", plan: f.plan, from: f.from, at: f.at });
const askIds = (f: PillFlow) => {
  const c = convOf(f.root, f.id);
  const ids = pillAsks(f, c).map((a) => a.item.id).join();
  return ids || (f.state === "running" && c && threadState(c, c.running) === "needs-input" ? "plan" : "");
};

/** Follows the flows (main.tsx): the chat's, what ended, and the card that opens by itself. */
export function startFlowPill(): () => void {
  let was: { key: string; at: number; asks: string } | undefined;
  let queued = false;
  const look = () => {
    queued = false;
    const flow = nowFlow()?.flow;
    const live = flow?.state === "running" ? flow : undefined;
    const now = live && { key: pillKey(live), at: live.at, asks: askIds(live) };
    const card = useFlowPill.getState().card;
    if (live && now) {
      const begun = was?.key !== now.key || was.at !== now.at;
      // one you started shows itself where you started it
      if (now.asks && (begun || was!.asks !== now.asks)) useFlowPill.setState({ card: { key: now.key, by: "asks" } });
      else if (begun && live.run && !live.run.byHand) useFlowPill.setState({ card: { key: now.key, by: "start" } });
      else if (!now.asks && was?.asks && card?.by === "asks") closeCard();
    } else if (was && card?.by === "asks") closeCard();
    // seen where it is: no news any more (one that left nothing goes by itself)
    if (flow?.state === "failed" && useFlowPill.getState().news[pillKey(flow)] && onScreen(flow)) putAway(flow);
    was = now;
  };
  const later = () => {
    if (queued) return;
    queued = true;
    queueMicrotask(look);
  };
  const ended = (f: PillFlow) => {
    useFlowPill.setState((s) => ({ news: { ...s.news, [pillKey(f)]: f.at } }));
    if (f.state !== "failed") setTimeout(() => useFlowPill.setState(({ news }) => (news[pillKey(f)] === f.at ? { news: without(news, pillKey(f)) } : {})), GONE_MS);
  };
  const offs = [
    useLoop.subscribe((s, p) => {
      if (s.running && !p.running && s.flow && !s.flow.own) {
        const chat = chatFlow(s.flow);
        useFlowPill.setState((x) => ({ chat, news: without(x.news, pillKey(chat)) }));
      } else if (!s.running && p.running) {
        const chat = useFlowPill.getState().chat;
        if (chat?.state === "running") {
          const over: PillFlow = { ...chat, ...runOutcome((convOf(chat.root, chat.id)?.items ?? []).slice(chat.from)), endedAt: Date.now() };
          useFlowPill.setState({ chat: over });
          ended(over);
        }
      }
      later();
    }),
    useFlowRuns.subscribe((s, p) => {
      if (s.runs !== p.runs)
        for (const [root, runs] of Object.entries(s.runs)) {
          if (runs === p.runs[root]) continue;
          for (const r of runs) if (r.state !== "running" && p.runs[root]?.find((x) => x.id === r.id)?.state === "running") ended(ofRun(root, r));
        }
      later();
    }),
    useThreads.subscribe(later),
    useAgent.subscribe((s, p) => (s.items !== p.items || s.lanes !== p.lanes || s.open !== p.open || s.running !== p.running) && later()),
    useExplorer.subscribe((s, p) => (s.pluginSpace !== p.pluginSpace || s.snapshot !== p.snapshot) && later()),
  ];
  later();
  return () => offs.forEach((f) => f());
}
