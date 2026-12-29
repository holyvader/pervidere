import { asksText } from "./questions.ts";
import { type AgentEngine, type AgentLibrary, flowStarts, type LibraryScope, type LoopGraph, type LoopNode, type RunEvent, type RunSummary } from "@pervidere/schema";
import { readSetting, writeSetting } from "./settings.ts";
import { shownName } from "./shownName.ts";
import { nameOf, sayAs } from "./assistants.ts";
import { type AgentItem, drainHeld, drainQueue, engineOf, type Lane, laneKey, type LaneState, loopHere, type LoopPhase, pageUnloading, patchLane, refreshClaudeChanges, type SendOverrides, sendLane, sessionOf, threadHooks, TurnRefused, useAgent } from "./agent.ts";
import { createFork, finishFork, type ForkRecord, mergeClause, useForks } from "./forks.ts";
import { readLibrary, useLibrary } from "./agentLibrary.ts";
import { currentGraph, useLoopEditor } from "./loopEditor.ts";
import { useThreads } from "./threads.ts";
import { advance, asksVerdict, branchesOf, endText, graphNext, graphStart, noteWritten, type PrevMerge, type PrevOutcome, type PromptCtx, type RunAction, type RunState, type StepResult, stepPrompt, stepsTaken, stepVerdict, validateLoop, writesIn } from "./loopGraph.ts";
import { planOf } from "./flowRunView.ts";
import { useScripts } from "./scripts.ts";
import { loadContracts } from "./contracts.ts";
import { ACTIONS } from "./flowActionWords.ts";
import { startActions } from "./flowActions.ts";
import { EVENTS, type EventWatch, type FlowEvent, watchEvents } from "./flowEvents.ts";
import { type FlowCheck, flowContracts } from "./contractsGuard.ts";
import { create } from "zustand";

/*
 * Loops (the Claude panel's "Loop", in the page): repeat turns until a check passes, at most N times.
 * The check is a package.json script (passes when it exits 0) or a reviewer agent's turn (passes when
 * its last text gives `VERDICT: DONE`). `loopNext` is the pure step (test/agentLoop.test.ts); `runLoop`
 * drives it with the panel's `send` and the scripts store. One session at a time: steps are sequential.
 * Closing the tab ends the loop.
 */

/**
 * What a fork's merge landed is the thread's change now (A9: `changed` is exactly that), and on Main
 * the diagram catches up once (spec 3.8, D12). Both ways a merge happens call it: the loop runner after its
 * group, and the finish card's "Apply to my working tree" (code review S4).
 */
export function landMerged(key: { root: string; thread: string }, fork: ForkRecord): void {
  const landed = fork.lanes.filter((l) => l.outcome === "merged").flatMap((l) => l.files ?? []);
  if (!landed.length) return;
  threadHooks.update(key.root, key.thread, (s) => ({ changed: [...s.changed.filter((f) => !landed.includes(f)), ...landed] }));
  if (key.thread === "main") void refreshClaudeChanges();
}

export type LoopUntil = { kind: "script"; script: string } | { kind: "review"; agent: string };

export interface LoopConfig {
  until: LoopUntil;
  /** 1–10. */
  max: number;
}

export interface Scenario extends LoopConfig {
  name: string;
}

export const MAX_ITERATIONS = 10;
export const DEFAULT_MAX = 5;
/** Lines of a failed script's output the next worker turn gets. */
export const LOG_LINES = 150;

export interface LoopState {
  iteration: number;
  max: number;
}

export type LoopOutcome =
  /** A worker turn ended. */
  | { kind: "worked"; ok: boolean; stopped?: boolean }
  /** The check ran. */
  | { kind: "checked"; pass: boolean; stopped?: boolean }
  /** Stop loop was pressed. */
  | { kind: "stop" };

export type LoopAction = { kind: "check" } | { kind: "work"; iteration: number } | { kind: "end"; phase: Extract<LoopPhase, "passed" | "max" | "stopped">; iteration: number; reason?: "turn" };

/** What the loop does next. */
export function loopNext(s: LoopState, o: LoopOutcome): LoopAction {
  if (o.kind === "stop") return { kind: "end", phase: "stopped", iteration: s.iteration };
  if (o.kind === "worked") {
    if (o.stopped) return { kind: "end", phase: "stopped", iteration: s.iteration };
    if (!o.ok) return { kind: "end", phase: "stopped", iteration: s.iteration, reason: "turn" };
    return { kind: "check" };
  }
  if (o.stopped) return { kind: "end", phase: "stopped", iteration: s.iteration };
  if (o.pass) return { kind: "end", phase: "passed", iteration: s.iteration };
  if (s.iteration >= s.max) return { kind: "end", phase: "max", iteration: s.iteration };
  return { kind: "work", iteration: s.iteration + 1 };
}

/** A reviewer's verdict in its last text: the last `VERDICT:` line wins. */
export function verdictOf(text: string | undefined): "done" | "changes" | undefined {
  const all = [...(text ?? "").matchAll(/(?:\*\*|__)?VERDICT:(?:\*\*|__)?\s*(DONE|CHANGES)\b/g)];
  const last = all.at(-1)?.[1];
  return last === "DONE" ? "done" : last === "CHANGES" ? "changes" : undefined;
}

/** The last `n` lines of a log. */
export const tail = (log: string, n = LOG_LINES) => log.replace(/\n$/, "").split("\n").slice(-n).join("\n");

/** What the next worker turn is told after a failed check. */
export function fixPrompt(k: number, max: number, failure: string, detail: string, task: string): string {
  return `Iteration ${k} of ${max}. The check failed: ${failure}.\n\n${detail}\n\nFix it. Original task: ${task}`;
}

/** What a reviewer turn is asked. */
export function reviewPrompt(round: number, task: string, files: string[]): string {
  return `Review round ${round}\n\nThe task:\n${task}\n\nFiles changed so far:\n${files.length ? files.map((f) => `- ${f}`).join("\n") : "- (none)"}\n\nReview these changes. End with \`VERDICT: DONE\` or \`VERDICT: CHANGES\` and what must change.`;
}

/** How the loop is described on its chip and dividers. */
export const untilText = (u: LoopUntil) => (u.kind === "script" ? `\`${u.script}\` passes` : `${u.agent} approves`);

// ── Saved scenarios (per project, `pervidere.agentLoops`) ───────────────────────────────────────────────

const LOOPS_KEY = "pervidere.agentLoops";
export const savedScenarios = (root: string | undefined): Scenario[] => (root ? (readSetting<Record<string, Scenario[]>>(LOOPS_KEY, {})[root] ?? []) : []);
export function saveScenario(root: string, s: Scenario) {
  const all = readSetting<Record<string, Scenario[]>>(LOOPS_KEY, {});
  const list = [...(all[root] ?? []).filter((x) => x.name !== s.name), s].slice(-20);
  writeSetting(LOOPS_KEY, { ...all, [root]: list });
}

// ── The runner ───────────────────────────────────────────────────────────────────────────────────

/** `own`: it runs outside the chat (lib/flowRuns.ts keeps that one's run). */
export interface StartedFlow {
  root: string;
  thread: string;
  name: string;
  plan: string[];
  at: number;
  /** The conversation's length when it began. */
  from: number;
  own: boolean;
}
interface LoopStore {
  /** Armed for the next Send (the chip); one-shot. */
  armed?: LoopConfig;
  arm: (c: LoopConfig | undefined) => void;
  /** A loop graph armed instead (A7): arming one clears the other. */
  armedGraph?: LoopGraph;
  armGraph: (g: LoopGraph | undefined) => void;
  /** The checkpoint card waiting for the owner, if one does. */
  checkpoint?: string;
  /** A loop runs. */
  running: boolean;
  /** The last one that began: what it's called, its steps, and where its conversation was then (the top bar's pill, lib/flowPill.ts). */
  flow?: StartedFlow;
  /** It waits for something to happen: no work goes on. */
  idle?: boolean;
  stopRequested: boolean;
}

export const useLoop = create<LoopStore>((set) => ({
  running: false,
  stopRequested: false,
  arm: (armed) => set({ armed, armedGraph: undefined }),
  armGraph: (armedGraph) => set({ armedGraph, armed: undefined }),
}));

/** The script the loop is running now, to stop it. */
let checking: string | undefined;
/** The thread the loop runs in: bound when it starts, whatever is shown later (S6). */
let bound: { root: string; thread: string } | undefined;

/** Stop loop: the turn or the script going on stops, and the loop with it. */
export async function stopLoop() {
  useLoop.setState({ stopRequested: true });
  if (bound && threadHooks.get(bound.root, bound.thread).running) await useAgent.getState().stop(bound);
  if (checking) await useScripts.getState().stop(checking);
  waiting?.({ stopped: true });
}

/** Runs a script and waits for it to end: its exit code and output. */
export async function runCheckScript(script: string): Promise<{ code: number | null; log: string; stopped: boolean }> {
  const before = useScripts.getState().runs[script]?.summary.id;
  checking = script;
  try {
    await useScripts.getState().run(script, { noAsk: true });
    for (;;) {
      const run = useScripts.getState().runs[script];
      if (run && run.summary.id !== before && run.summary.status !== "running") return { code: run.summary.exitCode, log: run.log, stopped: run.summary.status === "stopped" };
      if (!useLoop.getState().running) return { code: null, log: "", stopped: true };
      await new Promise((r) => setTimeout(r, 150));
    }
  } finally {
    checking = undefined;
  }
}

/** Runs a script in a folder of its own (a flow's run outside the chat), apart from the Scripts panel: its exit code and output. */
export async function runScriptIn(dir: string, script: string, signal: AbortSignal): Promise<{ code: number | null; log: string; stopped: boolean }> {
  const post = async (sub: string, body: unknown) => (await (await fetch(`/api/scripts/${sub}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json()) as RunSummary | { error: string };
  const run = await post("run", { path: dir, script });
  if ("error" in run) return { code: null, log: `${run.error}\n`, stopped: false };
  const stop = () => void post("stop", { id: run.id }).catch(() => {});
  if (signal.aborted) stop();
  signal.addEventListener("abort", stop, { once: true });
  let log = "";
  let end: RunSummary | undefined;
  try {
    const res = await fetch(`/api/scripts/log?id=${encodeURIComponent(run.id)}&from=0`);
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    let rest = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const lines = (rest + value).split("\n");
      rest = lines.pop()!;
      for (const l of lines) {
        if (!l) continue;
        const e = JSON.parse(l) as RunEvent | { type: "missing" };
        if (e.type === "out") log = (log + e.text).slice(-400_000);
        else if (e.type === "exit") end = e.run;
      }
    }
  } finally {
    signal.removeEventListener("abort", stop);
  }
  return { code: end?.exitCode ?? null, log, stopped: signal.aborted || end?.status === "stopped" };
}

/** One loop at a time, app-wide (S1): a loop started while another runs is refused with a note in this thread. */
function refuseSecond(key: { root: string; thread: string }): boolean {
  if (!useLoop.getState().running) return false;
  threadHooks.update(key.root, key.thread, (s) => ({ items: [...s.items, { kind: "note", text: secondLoopNote(useAgent.getState().loopAt, key) }] }));
  return true;
}
/** Who a flow runs with, to its end: the conversation's assistant. With every one off, the thread says so instead of starting it. */
function engineFor(key: { root: string; thread: string }): AgentEngine | undefined {
  const engine = engineOf(threadHooks.get(key.root, key.thread));
  if (!engine) threadHooks.update(key.root, key.thread, (s) => ({ items: [...s.items, { kind: "note", text: "Flows run with an assistant, and every one is off: turn one on in Settings › Plugins." }] }));
  return engine;
}
/** The note for a loop refused because another one runs (pure: tested). */
export function secondLoopNote(at: { root: string; thread: string } | undefined, here: { root: string; thread: string }): string {
  const where = !at ? "" : at.root !== here.root ? ` in ${at.root.split(/[\\/]/).filter(Boolean).at(-1)}` : at.thread === here.thread ? " in this thread" : " in another thread";
  return `Another flow is running${where}. One flow runs at a time: stop it there or wait for it to end, then send again.`;
}
/** Whether the loop running is this thread's (the thread on screen): its composer, Stop and pill are the loop's (S1). */
export function useLoopHere(): boolean {
  useThreads((s) => s.shown); // a thread switch re-renders
  return useAgent((s) => loopHere(s));
}

/** Runs a loop: the user's prompt, then check → fix turns until it passes, the maximum, a stop or a failed turn. */
export async function runLoop(config: LoopConfig, prompt: string, workerAgent?: string) {
  const key = threadHooks.key();
  if (!key) return;
  // the loop's thread, on screen or not: every turn, item and session goes to it (S6)
  const a = () => threadHooks.get(key.root, key.thread);
  const engine = engineFor(key);
  if (!engine || refuseSecond(key) || a().running) return;
  const send = (text: string, over: SendOverrides) => useAgent.getState().send(text, { ...over, engine, target: key });
  bound = key;
  const max = Math.min(MAX_ITERATIONS, Math.max(1, Math.round(config.max)));
  const flow: StartedFlow = { ...key, name: config.until.kind === "script" ? `Repeat until ${config.until.script} passes` : `Repeat until ${config.until.agent} approves`, plan: [], at: Date.now(), from: a().items.length, own: false };
  useLoop.setState({ running: true, stopRequested: false, armed: undefined, flow });
  useAgent.setState({ loopAt: key });
  let state: LoopState = { iteration: 1, max };
  const show = (phase: LoopPhase, detail?: string) => {
    useAgent.setState({ loopRun: { iteration: state.iteration, max, phase } });
    threadHooks.update(key.root, key.thread, (s) => ({ items: [...s.items, { kind: "loop", iteration: state.iteration, max, phase, ...(detail ? { detail } : {}) }] }));
  };
  const stopped = () => useLoop.getState().stopRequested;
  // the worker changes things in the mode picked (Ask before edits, Auto…); from Read only or Plan, in Accept edits
  const workMode = a().mode === "ask" || a().mode === "plan" ? "edit" : a().mode;
  const work = (text: string) => send(text, { mode: workMode, ...(workerAgent ? { agent: workerAgent } : {}) });
  try {
    show("work");
    const r = await work(prompt);
    let action = loopNext(state, stopped() ? { kind: "stop" } : { kind: "worked", ok: r.ok, stopped: r.stopped });
    /** Why the last check failed, for the next worker turn. */
    let failure = "";
    let detail = "";
    while (action.kind !== "end") {
      if (action.kind === "check") {
        show("check", config.until.kind === "script" ? `checking \`${config.until.script}\`…` : `${config.until.agent} is reviewing…`);
        let pass = false;
        let halted = false;
        if (config.until.kind === "script") {
          const res = await runCheckScript(config.until.script);
          halted = res.stopped || stopped();
          pass = res.code === 0;
          failure = `\`${config.until.script}\` exited ${res.code ?? "without a code"}`;
          detail = tail(res.log);
          if (!pass && !halted) show("failed", `\`${config.until.script}\` failed (exit ${res.code ?? "?"})`);
        } else {
          // a separate session (the reviewer's), then the worker's goes on where it was
          const worker = sessionOf(a(), engine);
          const review = await send(reviewPrompt(state.iteration, prompt, a().changed), { resume: null, agent: config.until.agent, mode: "ask" });
          threadHooks.update(key.root, key.thread, () => ({ sessionId: worker }));
          halted = review.stopped || stopped() || !review.ok;
          pass = verdictOf(review.lastText) === "done";
          failure = "the reviewer asked for changes";
          detail = review.lastText ?? "";
          if (!pass && !halted) show("failed", "reviewer asked for changes");
        }
        action = loopNext(state, { kind: "checked", pass, stopped: halted });
      } else {
        state = { ...state, iteration: action.iteration };
        show("work");
        const next = await work(fixPrompt(state.iteration, max, failure, detail, prompt));
        action = loopNext(state, stopped() ? { kind: "stop" } : { kind: "worked", ok: next.ok, stopped: next.stopped });
      }
    }
    const end = action;
    show(
      end.phase,
      end.phase === "passed" ? `Passed after ${end.iteration} ${end.iteration === 1 ? "iteration" : "iterations"}` : end.phase === "max" ? `Stopped at the maximum of ${max} iterations` : end.reason === "turn" ? `Flow stopped: ${nameOf(engine)}'s turn didn't finish` : "Flow stopped",
    );
  } finally {
    const at = useAgent.getState().loopAt;
    const stopped = useLoop.getState().stopRequested;
    useAgent.setState({ loopRun: undefined, loopAt: undefined });
    useLoop.setState({ running: false, stopRequested: false });
    bound = undefined;
    // messages queued while the flow ran: the first goes now (not after Stop flow)
    if (at) setTimeout(() => (drainQueue(at, stopped), drainHeld()), 0);
  }
}

// ── Loop graphs (lib/loopGraph.ts, the loop editor): one step at a time in the thread ────────────

/** The checkpoint wait: resolved by `answerCheckpoint` or Stop loop. */
let waiting: ((a: { approved?: boolean; text?: string; stopped?: boolean }) => void) | undefined;

/** The owner answers a checkpoint card: Approve (pass) or Request changes (fail) with a comment. */
export function answerCheckpoint(id: string, approved: boolean, text: string) {
  if (useLoop.getState().checkpoint !== id) return;
  waiting?.({ approved, text: text.slice(0, 4000) });
}

// ── Parallel groups: the branches' pool (pure enough to test: test/agentLoop.test.ts) ────────────

/** A job's answer that means "no free slot now" (the server's 429): it goes back to the queue. */
export const BUSY = Symbol("busy");
/** A branch refused for want of a slot is tried again after this. */
export const RETRY_MS = 1500;

/**
 * Runs `n` jobs with at most `limit` at once, in job order; a job that answers BUSY is queued again
 * after `retryMs`. Once `stopped()` is true, jobs still queued are not started (`cancelled(i)`).
 * Resolves with the results in job order, whatever the finish order.
 */
export function lanePool<T>(n: number, run: (i: number) => Promise<T | typeof BUSY>, o: { limit: number; retryMs?: number; stopped: () => boolean; cancelled: (i: number) => T; onStart?: (i: number) => void; onQueued?: (i: number) => void }): Promise<T[]> {
  const results = new Array<T>(n);
  const queue = [...Array(n).keys()];
  let active = 0;
  let left = n;
  return new Promise((resolve) => {
    if (!n) return resolve(results);
    const done = (i: number, r: T) => {
      results[i] = r;
      if (--left === 0) resolve(results);
    };
    const pump = () => {
      if (o.stopped()) {
        for (const i of queue.splice(0)) done(i, o.cancelled(i));
        return;
      }
      while (active < Math.max(1, o.limit) && queue.length) {
        const i = queue.shift()!;
        active++;
        o.onStart?.(i);
        run(i).then(
          (r) => {
            active--;
            if (r === BUSY) {
              o.onQueued?.(i);
              setTimeout(() => {
                queue.unshift(i);
                pump();
              }, o.retryMs ?? RETRY_MS);
            } else done(i, r);
            pump();
          },
          () => {
            active--;
            done(i, o.cancelled(i));
            pump();
          },
        );
      }
    };
    pump();
  });
}

/** A group's closing divider (design §4): how it went, counts only here (D13). */
export function groupClosing(label: string, join: "all" | "any", decides: boolean, rows: { ok: boolean; stopped?: boolean; verdict?: "pass" | "fail"; label: string }[], broken?: string): string {
  if (broken) return `${label} · "${broken}" didn't finish`;
  if (rows.some((r) => r.stopped)) return `${label} · stopped`;
  if (!decides) return `${label} · done`;
  const n = rows.length;
  const passed = rows.filter((r) => r.verdict === "pass").length;
  if (join === "any") return passed ? `${label} · ${passed} of ${n} approved` : `${label} · none approved`;
  return passed === n ? `${label} · all approved` : `${label} · ${n - passed} of ${n} asked for changes`;
}
/** A parallel step's row status (design §3, §4): its word and colour token; every status is an icon and a word. */
export function laneStatus(l: Lane): { key: LaneState | "needs-you"; word: string; color: string; needsYou: boolean } {
  if (l.preparing && l.state === "queued") return { key: "queued", word: "Getting ready", color: "fg.subtle", needsYou: false };
  if (l.items.some((it) => it.kind === "permission" && it.state === "waiting")) return { key: "needs-you", word: "Needs you", color: "diff.changed.fg", needsYou: true };
  const [word, color] = LANE_WORDS[l.state];
  return { key: l.state, word, color, needsYou: false };
}
const LANE_WORDS: Record<LaneState, [string, string]> = {
  queued: ["Waiting for a free slot", "fg.subtle"],
  working: ["Working", "fg"],
  approved: ["Approved", "diff.added.fg"],
  changes: ["Asked for changes", "diff.changed.fg"],
  finished: ["Finished", "fg.muted"],
  failed: ["Failed", "diff.removed.fg"],
  stopped: ["Stopped", "fg.subtle"],
};
/** What a row says after its status word: the question's tool, the running tool, the latest text's first line, or why it failed. */
export function laneActivity(l: Lane): string {
  const q = l.items.find((it): it is Extract<AgentItem, { kind: "permission" }> => it.kind === "permission" && it.state === "waiting");
  if (q) return asksText(q);
  if (l.preparing && l.state === "queued") return "making its own copy";
  if (l.state === "failed") return l.error ?? "";
  if (l.state !== "working") return "";
  for (let i = l.items.length - 1; i >= 0; i--) {
    const it = l.items[i]!;
    if (it.kind === "tool" && it.status === "running") return it.name === "Bash" ? `Bash: ${it.summary}` : `${it.name} ${it.summary}`;
    if (it.kind === "text") return it.text.split("\n").find((x) => x.trim())?.trim() ?? "";
  }
  return l.draft.split("\n").find((x) => x.trim())?.trim() ?? "";
}
/** The A8 line: up to 5 paths, then how many more. */
export const outsideText = (paths: string[]) => `Changed outside the handoff folder: ${paths.slice(0, 5).join(", ")}${paths.length > 5 ? ` and ${paths.length - 5} more` : ""}`;

const skillNames = (lib: AgentLibrary | undefined) => (lib?.skills ?? []).filter((s) => !s.invalid).map((s) => s.name);
/** A model the servers accept (scanner/src/agent.ts). */
const MODEL_RE = /^\w[\w.[\]-]{0,99}$/;

/** A run outside the chat (lib/flowRuns.ts): its own conversation, what started it (none: you did), and what its folder needs first (why not, if it can't). */
export interface OwnRun {
  key: { root: string; thread: string };
  event?: FlowEvent;
  prepare?: (signal: AbortSignal) => Promise<string | undefined>;
}
/** Runs a loop graph (A6 sessions, A14 validation first, a frozen copy of the graph and the roles' models). `by`: outside the chat. */
export async function runGraph(graph: LoopGraph, task: string, by?: OwnRun) {
  const key = by?.key ?? threadHooks.key();
  if (!key) return;
  const a = () => threadHooks.get(key.root, key.thread);
  const add = (item: AgentItem) => threadHooks.update(key.root, key.thread, (s) => ({ items: [...s.items, item] }));
  const engine = engineFor(key);
  if (!engine || refuseSecond(key) || a().running) return;
  // running from here (N4): a second Send, or a Stop, during the loads below finds the loop started
  const flow: StartedFlow = { ...key, name: shownName(graph), plan: planOf(graph), at: Date.now(), from: a().items.length, own: !!by };
  useLoop.setState({ running: true, stopRequested: false, armed: undefined, armedGraph: undefined, checkpoint: undefined, flow });
  useAgent.setState({ loopAt: key });
  // A14: the Library and the scripts as they are now
  let lib: AgentLibrary | undefined;
  try {
    lib = await readLibrary(key.root, engine);
    await useScripts.getState().load(key.root);
  } catch {
    // validated against what is known (an unknown Library refuses the roles below)
  }
  const agents = (lib?.agents ?? []).filter((x) => !x.invalid);
  const problems = validateLoop(graph, { agents: agents.map((x) => x.name), skills: skillNames(lib), scripts: Object.keys(useScripts.getState().info?.scripts ?? {}) }).filter((p) => p.level === "error");
  if (problems.length) {
    const p = problems[0]!;
    const step = graph.nodes.find((n) => n.id === p.node);
    add({ kind: "note", text: `Can't run the flow "${shownName(graph)}": ${step ? `step "${step.label}": ` : ""}${p.message}` });
    useLoop.setState({ running: false, stopRequested: false });
    useAgent.setState({ loopAt: undefined });
    return false;
  }
  if (useLoop.getState().stopRequested) {
    // Stop loop pressed while the Library and scripts were read: nothing ran
    add({ kind: "loop", iteration: 0, max: graph.max, phase: "stopped", detail: "Flow stopped" });
    useLoop.setState({ running: false, stopRequested: false });
    useAgent.setState({ loopAt: undefined });
    return false;
  }
  // the contracts as they are before anything runs, when a step checks them
  let contracts: Awaited<ReturnType<typeof flowContracts>>;
  // Stop flow reaches the check too, until the run ends
  const halt = new AbortController();
  const offHalt = useLoop.subscribe((s) => s.stopRequested && halt.abort());
  const unready = await by?.prepare?.(halt.signal).catch((e: Error) => e.message);
  if (unready || halt.signal.aborted) {
    offHalt();
    add(halt.signal.aborted ? { kind: "loop", iteration: 0, max: graph.max, phase: "stopped", detail: "Flow stopped" } : { kind: "note", text: `Can't run the flow "${shownName(graph)}": ${unready}` });
    useLoop.setState({ running: false, stopRequested: false });
    useAgent.setState({ loopAt: undefined });
    return false;
  }
  if (graph.nodes.some((n) => n.kind === "contracts")) {
    let why = "this project has no contracts";
    try {
      contracts = await flowContracts({ key, text: task, refs: [], onScreen: false, signal: halt.signal, cur: a, apply: (fn) => threadHooks.update(key.root, key.thread, fn) });
    } catch (e) {
      why = `the contracts couldn't be read: ${(e as Error).message}`;
    }
    if (!contracts || halt.signal.aborted) {
      offHalt();
      add(halt.signal.aborted ? { kind: "loop", iteration: 0, max: graph.max, phase: "stopped", detail: "Flow stopped" } : { kind: "note", text: `Can't run the flow "${shownName(graph)}": ${why}` });
      useLoop.setState({ running: false, stopRequested: false });
      useAgent.setState({ loopAt: undefined });
      return false;
    }
  }
  const g: LoopGraph = structuredClone(graph);
  // of its starts, the one that happened
  const from = by?.event && flowStarts(g).find((n) => (by.event!.node ? n.id === by.event!.node : n.on === by.event!.on));
  if (from) g.start = from.id;
  const entered = (id: string) => g.edges.some((e) => e.to === id);
  // what later steps wait for counts from here: a step before them may already have done it
  const awaited = g.nodes.flatMap((n) => (n.kind === "event" && entered(n.id) ? [n.on] : []));
  const seen: FlowEvent[] = [];
  let heard: (() => void) | undefined;
  let events: EventWatch | undefined;
  if (awaited.length) {
    events = watchEvents(threadHooks.cwdOf(key.root, key.thread), awaited, (e) => (seen.push(e), heard?.()));
    await events.ready;
  }
  // what was changed before the flow is yours: its Commit asks before taking any of it
  const actions = g.nodes.some((n) => n.kind === "action") ? await startActions(threadHooks.cwdOf(key.root, key.thread), () => a().changed, engine) : undefined;
  const models: Record<string, string> = {};
  for (const x of agents) if (x.model && MODEL_RE.test(x.model)) models[x.name] = x.model;
  const send = (text: string, over: SendOverrides) => useAgent.getState().send(text, { ...over, engine, target: key });
  bound = key;
  const workMode = a().mode === "ask" || a().mode === "plan" ? "edit" : a().mode;
  const stopped = () => useLoop.getState().stopRequested;
  const sessions: Record<string, string> = {};
  let home = sessionOf(a(), engine);
  let homeSet = false;
  const notes: PromptCtx["notes"] = [];
  let written: PromptCtx["written"] = [];
  let prev: PromptCtx["prev"];
  let state: RunState = { at: "", visits: {}, taken: {} };
  const divider = (n: LoopNode, visit: number, phase: LoopPhase, detail?: string) => {
    useAgent.setState({ loopRun: { iteration: visit, max: g.max, phase, step: n.label } });
    add({ kind: "loop", iteration: visit, max: g.max, phase, step: n.label, ...(detail ? { detail } : {}) });
  };
  /** A card with a question for the owner; resolves with the answer (Stop flow answers too). `yes`: an action's own button. */
  const askOwner = async (n: LoopNode, visit: number, words: string, yes?: string) => {
    const id = `cp-${Date.now().toString(36)}-${visit}`;
    add({ kind: "checkpoint", id, step: n.label, text: words, state: "waiting", ...(yes ? { yes } : {}) });
    const answer = await new Promise<{ approved?: boolean; text?: string; stopped?: boolean }>((ok) => {
      waiting = ok;
      useLoop.setState({ checkpoint: id });
      if (stopped()) ok({ stopped: true });
    });
    waiting = undefined;
    useLoop.setState({ checkpoint: undefined });
    const text = answer.text ?? "";
    threadHooks.update(key.root, key.thread, (s) => ({ items: s.items.map((it) => (it.kind === "checkpoint" && it.id === id ? { ...it, state: answer.stopped ? "skipped" : answer.approved ? "approved" : "changes", ...(text ? { reply: text } : {}) } : it)) }));
    return answer;
  };
  /** A parallel group: its branches start together (a pool as big as the app's limit), each its own lane. */
  const runGroup = async (grp: Extract<LoopNode, { kind: "parallel" }>, visit: number, at: { written: PromptCtx["written"]; prev: PromptCtx["prev"]; notes: PromptCtx["notes"]; taken: Record<string, number> }) => {
    const branches = branchesOf(g, grp.id);
    const block = `par-${Date.now().toString(36)}-${visit}`;
    const decides = asksVerdict(g, grp.id);
    divider(grp, visit, "work", `${branches.length} in parallel`);
    const handoff = g.handoff?.replace(/\/+$/, "");
    const lanes: Record<string, Lane> = {};
    const writers = branches.filter((b) => b.tree);
    for (const b of branches) lanes[laneKey(block, b.id)] = { items: [], draft: "", state: "queued", label: b.label, ...(b.agent ? { agent: b.agent } : {}), ...(b.agent && models[b.agent] ? { model: models[b.agent] } : {}), ...(b.writes && g.handoff ? { file: writesIn(b.writes, visit) } : {}), ...(b.tree ? { tree: true, preparing: true } : {}) };
    threadHooks.update(key.root, key.thread, (s) => ({ running: true, lanes: { ...s.lanes, ...lanes }, items: [...s.items, { kind: "parallel", id: block, step: grp.label, round: visit, max: g.max, lanes: branches.map((b) => b.id), state: "running" }] }));
    // A8: project files changed outside the handoff folder meanwhile (any branch, any tool), shown at most once a second
    const outside = new Set<string>();
    let outsideTimer: ReturnType<typeof setTimeout> | undefined;
    const showOutside = () => {
      outsideTimer = undefined;
      const list = [...outside];
      threadHooks.update(key.root, key.thread, (s) => ({ items: s.items.map((it) => (it.kind === "parallel" && it.id === block ? { ...it, outside: list } : it)) }));
    };
    const onFile = (path: string) => {
      threadHooks.update(key.root, key.thread, (s) => ({ changed: [...s.changed.filter((f) => f !== path), path] }));
      if (handoff && (path === handoff || path.startsWith(`${handoff}/`))) return;
      if (outside.has(path)) return;
      outside.add(path);
      outsideTimer ??= setTimeout(showOutside, 1000);
    };
    let failFast = false;
    let closed = false;
    const changed = a().changed;
    const setBlock = (patch: Partial<Extract<AgentItem, { kind: "parallel" }>>) => threadHooks.update(key.root, key.thread, (s) => ({ items: s.items.map((it) => (it.kind === "parallel" && it.id === block ? { ...it, ...patch } : it)) }));
    /** A writer's edits: a count in its row only, never the thread's changes or the A8 line (A9). */
    const copyFiles = new Map<string, Set<string>>();
    const onCopyFile = (lane: string) => (path: string) => {
      const set = copyFiles.get(lane) ?? new Set<string>();
      copyFiles.set(lane, set);
      if (set.has(path)) return;
      set.add(path);
      patchLane(key.root, key.thread, laneKey(block, lane), () => ({ copyFiles: set.size }));
    };
    let fork: ForkRecord | undefined;
    try {
      // the writers' copies, all from one snapshot of the project, before any branch starts (F3)
      if (writers.length) {
        try {
          fork = await createFork({ path: key.root, ...(key.thread !== "main" ? { thread: key.thread } : {}), group: grp.id, loop: g.name, ...(handoff ? { handoff } : {}), lanes: writers.map((b) => ({ lane: b.id, label: b.label, ...(b.writes && g.handoff ? { writes: writesIn(b.writes, visit) } : {}) })) });
          useForks.getState().put(key.root, fork);
          setBlock({ fork: fork.id });
          for (const b of writers) patchLane(key.root, key.thread, laneKey(block, b.id), () => ({ preparing: undefined }));
        } catch (e) {
          // nothing ran: every row stops, the run ends with the server's reason (F3.9)
          for (const b of branches) patchLane(key.root, key.thread, laneKey(block, b.id), () => ({ state: "stopped", preparing: undefined }));
          closed = true;
          threadHooks.update(key.root, key.thread, (s) => ({ running: false, items: s.items.map((it) => (it.kind === "parallel" && it.id === block ? { ...it, state: "done" as const } : it)) }));
          return { result: { kind: "parallel" as const, branches: branches.map((b) => ({ id: b.id, ok: false, stopped: true })) }, written: at.written, prev: at.prev, end: `Flow stopped: ${(e as Error).message}` };
        }
      }
      const outs = await lanePool<{ ok: boolean; stopped: boolean; lastText?: string; sessionId?: string }>(
        branches.length,
        async (i) => {
          const b = branches[i]!;
          const k = laneKey(block, b.id);
          const file = b.writes && g.handoff ? writesIn(b.writes, visit) : undefined;
          const model = b.agent ? models[b.agent] : undefined;
          try {
            // inside the try (nit 2): an error here fails the branch, with its message, never reads as a stop
            // the files written before the group started, never a sibling's (F1.9)
            const prompt = stepPrompt(g, b, { visit, task, taken: at.taken, notes: at.notes, written: at.written, changed, ...(at.prev ? { prev: at.prev } : {}) });
            patchLane(key.root, key.thread, k, () => ({ state: "working", startedAt: Date.now() }));
            const out = await sendLane(key, prompt, {
              engine,
              block,
              lane: b.id,
              mode: b.readOnly ? "ask" : workMode,
              agent: b.agent,
              ...(b.skill ? { skill: b.skill } : {}),
              ...(model ? { model } : {}),
              // a writer's copy is new at every visit, and Claude Code keeps a session under the folder it ran in:
              // a writer always starts fresh, its last round's result reaching it through `prev` (code review S7)
              resume: b.fresh || b.tree ? null : (sessions[b.id] ?? null),
              ...(b.tree && fork ? { fork: fork.id } : !b.readOnly && file && g.handoff ? { scope: `${handoff}/${file}` } : {}),
              onFile: b.tree ? onCopyFile(b.id) : onFile,
            });
            const res = { ...out, stopped: out.stopped || stopped() };
            // fail fast: a branch that broke stops its siblings and the queue (a verdict never does)
            if (!res.ok && !res.stopped && !failFast) {
              failFast = true;
              void useAgent.getState().stop(key);
            }
            const verdict = stepVerdict(g, b, out.lastText);
            patchLane(key.root, key.thread, k, () => ({ endedAt: Date.now(), state: res.stopped ? "stopped" : !res.ok ? "failed" : !decides ? "finished" : verdict === "pass" ? "approved" : "changes" }));
            return res;
          } catch (e) {
            // the group was already stopping (Stop, or a sibling broke): a refusal or a broken request now is
            // part of that stop, never a second culprit (S2)
            if (stopped() || failFast) {
              patchLane(key.root, key.thread, k, () => ({ state: "stopped", endedAt: Date.now() }));
              return { ok: false, stopped: true };
            }
            if (e instanceof TurnRefused && e.status === 429) {
              patchLane(key.root, key.thread, k, () => ({ state: "queued", startedAt: undefined }));
              return BUSY;
            }
            failFast = true;
            void useAgent.getState().stop(key);
            patchLane(key.root, key.thread, k, () => ({ state: "failed", endedAt: Date.now(), error: (e as Error).message }));
            return { ok: false, stopped: false };
          }
        },
        {
          limit: useAgent.getState().status?.limit ?? 3,
          stopped: () => stopped() || failFast,
          cancelled: (i) => {
            patchLane(key.root, key.thread, laneKey(block, branches[i]!.id), () => ({ state: "stopped" }));
            return { ok: false, stopped: true };
          },
        },
      );
      clearTimeout(outsideTimer);
      const rows = branches.map((b, i) => {
        const o = outs[i]!;
        const verdict = stepVerdict(g, b, o.lastText);
        if (o.sessionId) sessions[b.id] = o.sessionId;
        return { id: b.id, label: b.label, ok: o.ok, stopped: o.stopped, ...(verdict ? { verdict } : {}), text: o.lastText };
      });
      const result: StepResult = { kind: "parallel", branches: rows.map(({ id, ok, stopped: st, verdict }) => ({ id, ok, ...(st ? { stopped: true } : {}), ...(verdict ? { verdict } : {}) })) };
      const broken = rows.find((x) => !x.ok && !x.stopped)?.label;
      // the merge: only when every branch ended on its own; a stop or a broken step leaves the copies for the card (F4)
      let merged: ForkRecord | undefined;
      let mergeRefused: string | undefined;
      const merges: Record<string, PrevMerge> = {};
      if (fork && !broken && !rows.some((x) => x.stopped)) {
        setBlock({ merging: true });
        useAgent.setState((st) => (st.loopRun ? { loopRun: { ...st.loopRun, step: `${grp.label} · merging` } } : {}));
        try {
          const r = await finishFork(key.root, fork.id, "merge");
          merged = r.fork;
          if (r.note) setBlock({ forkNote: r.note });
        } catch (e) {
          mergeRefused = (e as Error).message;
        }
        setBlock({ merging: false });
      }
      if (fork && !merged) setBlock({ forkReason: mergeRefused ?? (broken ? `"${broken}" didn't finish, so nothing was merged.` : pageUnloading() ? "The page was reloaded while they ran." : "The flow stopped before they were merged.") });
      if (merged) {
        for (const l of merged.lanes) {
          patchLane(key.root, key.thread, laneKey(block, l.lane), () => ({ merge: { outcome: l.outcome ?? "unchanged", ...(l.files ? { files: l.files } : {}), ...(l.conflicts ? { conflicts: l.conflicts } : {}), ...(l.with ? { with: l.with } : {}), branch: l.branch, base: merged!.base } }));
          merges[l.lane] = { outcome: l.outcome ?? "unchanged", files: l.files?.length ?? 0, ...(l.conflicts ? { conflicts: l.conflicts } : {}), ...(l.with ? { with: l.with } : {}), branch: l.branch, base: merged.base.slice(0, 12) };
        }
        const conflicted = merged.lanes.find((l) => l.outcome === "conflict");
        if (conflicted) result.conflict = { id: conflicted.lane, with: conflicted.with ?? "another step", files: conflicted.conflicts?.length ?? 1 };
      }
      const passed = decides ? (grp.join === "any" ? rows.some((x) => x.verdict === "pass") : rows.every((x) => x.verdict === "pass")) : undefined;
      const outcome: PrevOutcome = passed === undefined ? "finished" : passed ? "passed" : "failed";
      // one commit: the block done, its A8 list, the closing divider (D16)
      const closing = groupClosing(grp.label, grp.join, decides, rows, broken) + (merged ? ` · ${mergeClause(merged.lanes.filter((l) => writers.some((b) => b.id === l.lane)))}` : "");
      const out8 = [...outside];
      closed = true;
      threadHooks.update(key.root, key.thread, (s) => ({
        running: false,
        items: [
          ...s.items.map((it) => (it.kind === "parallel" && it.id === block ? { ...it, state: "done" as const, ...(out8.length ? { outside: out8 } : {}) } : it)),
          { kind: "loop", iteration: visit, max: g.max, phase: broken ? "failed" : rows.some((x) => x.stopped) || mergeRefused ? "stopped" : passed === false || result.conflict ? "failed" : passed ? "passed" : "approved", step: grp.label, detail: closing.slice(grp.label.length + 3), close: true, ...(out8.length ? { outside: out8 } : {}) },
        ],
      }));
      let written2 = at.written;
      for (const x of rows) {
        const b = branches.find((y) => y.id === x.id)!;
        if (b.writes && g.handoff) written2 = noteWritten(written2, writesIn(b.writes, visit), b.label, visit);
      }
      const prev2: PromptCtx["prev"] = {
        label: grp.label,
        kind: "parallel",
        outcome,
        branches: rows.map((x) => {
          const b = branches.find((y) => y.id === x.id)!;
          return { label: x.label, outcome: x.verdict === "pass" ? "passed" : decides ? "failed" : "finished", ...(x.text ? { text: x.text } : {}), ...(b.writes && g.handoff ? { file: writesIn(b.writes, visit) } : {}), ...(merges[b.id] ? { merge: merges[b.id] } : {}) };
        }),
      };
      if (merged) landMerged(key, merged);
      return { result, written: written2, prev: prev2, ...(mergeRefused ? { end: `Flow stopped: ${mergeRefused}` } : {}) };
    } finally {
      clearTimeout(outsideTimer);
      // a throw on the way (nit 1): the thread isn't left working, nor the block running
      if (!closed || threadHooks.get(key.root, key.thread).running)
        threadHooks.update(key.root, key.thread, (s) => ({ running: false, items: s.items.map((it) => (it.kind === "parallel" && it.id === block && it.state !== "done" ? { ...it, state: "done" as const } : it)) }));
    }
  };
  let action: RunAction = graphStart(g);
  try {
    while (action.kind === "run") {
      state = advance(state, action, g);
      const visit = action.visit;
      const n = g.nodes.find((x) => x.id === state.at)!;
      let r: StepResult;
      if (n.kind === "agent") {
        divider(n, visit, "work");
        const ctx: PromptCtx = { visit, task, taken: state.taken, notes, written, changed: a().changed, ...(prev ? { prev } : {}) };
        const first = visit === 1;
        const resume = n.fresh ? null : n.id === g.start && first ? undefined : (sessions[n.id] ?? null);
        const model = n.agent ? models[n.agent] : undefined;
        const out = await send(stepPrompt(g, n, ctx), { mode: n.readOnly ? "ask" : workMode, agent: n.agent, ...(n.skill ? { skill: n.skill } : {}), ...(resume !== undefined ? { resume } : {}), ...(model ? { model } : {}) });
        if (out.sessionId) {
          sessions[n.id] = out.sessionId;
          // a flow that started by itself leaves your conversation's session as it was
          if (n.id === g.start || (!homeSet && !(by && home) && g.nodes.find((x) => x.id === g.start)?.kind !== "agent")) {
            home = out.sessionId;
            homeSet = true;
          }
        }
        threadHooks.update(key.root, key.thread, () => ({ sessionId: home }));
        // only a step asked for a verdict has one (S2): a quoted `VERDICT: CHANGES` elsewhere is just text
        const verdict = stepVerdict(g, n, out.lastText);
        r = { kind: "agent", ok: out.ok, stopped: out.stopped || stopped(), ...(verdict ? { verdict } : {}) };
        const fails = !r.stopped && out.ok && asksVerdict(g, n.id) && verdict !== "pass";
        if (fails) divider(n, visit, "failed", "asked for changes");
        const file = n.writes && g.handoff ? writesIn(n.writes, visit) : undefined;
        if (file) written = noteWritten(written, file, n.label, visit);
        prev = { label: n.label, kind: "agent", outcome: verdict === "pass" ? "passed" : fails ? "failed" : "finished", text: out.lastText ?? "", ...(file ? { file } : {}) };
      } else if (n.kind === "script") {
        divider(n, visit, "check", `checking ${n.script}…`);
        const res = by ? await runScriptIn(threadHooks.cwdOf(key.root, key.thread), n.script, halt.signal) : await runCheckScript(n.script);
        r = { kind: "script", code: res.code, stopped: res.stopped || stopped() };
        if (res.code !== 0 && !r.stopped) divider(n, visit, "failed", `failed (exit ${res.code ?? "?"})`);
        prev = { label: n.label, kind: "script", outcome: res.code === 0 ? "passed" : "failed", text: res.log };
      } else if (n.kind === "contracts") {
        divider(n, visit, "check", "checking the contracts…");
        const c = await contracts!.check().catch((e: Error): FlowCheck => ({ state: "unknown", why: e.message }));
        r = { kind: "contracts", held: c.state === "held", stopped: stopped() };
        if (c.state === "unknown" && !r.stopped) {
          add({ kind: "loop", iteration: stepsTaken(g, state), max: g.max, phase: "stopped", detail: `Flow stopped: the contracts couldn't be checked. ${c.why}` });
          return true;
        }
        if (c.state === "broken" && !r.stopped) divider(n, visit, "failed", `${c.ids.join(", ")} broken`);
        prev = { label: n.label, kind: "contracts", outcome: c.state === "held" ? "passed" : "failed", text: c.state === "broken" ? c.text : "The project's contracts hold." };
      } else if (n.kind === "event") {
        let e: FlowEvent | undefined;
        if (n.id === g.start && visit === 1) {
          e = by?.event;
          divider(n, visit, "approved", e ? e.title : "started by hand");
        } else {
          divider(n, visit, "check", EVENTS[n.on].waiting);
          for (;;) {
            const i = seen.findIndex((x) => x.on === n.on);
            if (i >= 0) e = seen.splice(i, 1)[0];
            if (e || halt.signal.aborted) break;
            useLoop.setState({ idle: true });
            await new Promise<void>((ok) => {
              heard = ok;
              halt.signal.addEventListener("abort", () => ok(), { once: true });
            });
          }
          useLoop.setState({ idle: false });
          if (e) divider(n, visit, "approved", e.title);
        }
        r = { kind: "event", stopped: stopped() };
        prev = e ? { label: n.label, kind: "event", outcome: "finished", text: e.text } : undefined;
      } else if (n.kind === "action") {
        divider(n, visit, "check", ACTIONS[n.do].doing);
        const done = await actions!.run(n.do, async (words, yes) => {
          useAgent.setState({ loopRun: { iteration: visit, max: g.max, phase: "wait", step: n.label } });
          const answer = await askOwner(n, visit, words, yes);
          return answer.stopped ? undefined : { yes: !!answer.approved, text: answer.text ?? "" };
        }, halt.signal);
        r = { kind: "action", ok: done.ok, stopped: stopped() };
        if (!r.stopped) divider(n, visit, done.ok ? "approved" : "failed", done.title);
        prev = { label: n.label, kind: "action", outcome: done.ok ? "passed" : "failed", text: done.text };
      } else if (n.kind === "human") {
        divider(n, visit, "wait", "waiting for you");
        const answer = await askOwner(n, visit, n.instructions);
        const text = answer.text ?? "";
        r = { kind: "human", approved: !!answer.approved, stopped: !!answer.stopped || stopped() };
        if (!r.stopped) {
          divider(n, visit, answer.approved ? "approved" : "failed", answer.approved ? "approved" : "asked for changes");
          notes.push({ at: n.label, approved: !!answer.approved, text });
          prev = { label: n.label, kind: "human", outcome: answer.approved ? "approved" : "asked for changes", text };
        }
      } else if (n.kind === "parallel") {
        const out = await runGroup(n, visit, { written, prev, notes, taken: state.taken });
        r = out.result;
        written = out.written;
        prev = out.prev;
        if (out.end) {
          add({ kind: "loop", iteration: stepsTaken(g, state), max: g.max, phase: "stopped", detail: out.end });
          return true;
        }
      } else r = { kind: "stop" };
      action = graphNext(g, state, stopped() ? { kind: "stop" } : r);
    }
    add({ kind: "loop", iteration: stepsTaken(g, state), max: g.max, phase: action.phase, detail: sayAs(endText(g, state, action), engine) });
    // a conflict with no step to resolve it: where the work is (D9)
    const kept = action.reason === "conflict" ? prev?.branches?.find((b) => b.merge?.outcome === "conflict")?.merge?.branch : undefined;
    if (kept) add({ kind: "note", text: `Its work is kept on branch ${kept}. The other steps' changes are in the project.` });
    return true;
  } finally {
    offHalt();
    events?.stop();
    threadHooks.update(key.root, key.thread, () => ({ sessionId: home }));
    const stopped = useLoop.getState().stopRequested;
    useAgent.setState({ loopRun: undefined, loopAt: undefined });
    useLoop.setState({ running: false, stopRequested: false, checkpoint: undefined, idle: false });
    setTimeout(() => (drainQueue(key, stopped), drainHeld()), 0);
    waiting = undefined;
    bound = undefined;
  }
}

/** Whether a flow can run now: with problems, the editor opens on the first one. */
export async function canRun(root: string, graph: LoopGraph, saved?: LoopGraph, scope?: LibraryScope, chat = false) {
  // the assistant it will run with: the conversation's, or for a run of its own the one a new conversation starts with
  const engine = engineOf(chat ? useAgent.getState() : {});
  const [lib, , info] = await Promise.all([engine && readLibrary(root, engine).catch(() => undefined), useScripts.getState().load(root), graph.nodes.some((n) => n.kind === "contracts") ? loadContracts() : undefined]);
  const problems = validateLoop(graph, { agents: (lib?.agents ?? []).filter((x) => !x.invalid).map((x) => x.name), skills: skillNames(lib), scripts: Object.keys(useScripts.getState().info?.scripts ?? {}), contracts: info && info.folders.length > 0 }).filter((p) => p.level === "error");
  void useLibrary.getState().load(root, true);
  const ed = useLoopEditor.getState();
  if (problems.length) {
    if (ed.open !== root || currentGraph(ed)?.name !== graph.name) ed.openLoop(root, graph, saved, scope);
    useLoopEditor.setState({ selected: problems.find((p) => p.node)?.node, pane: "step", notice: `Can't run: ${problems.length} ${problems.length === 1 ? "problem" : "problems"}. Fix the marked steps.` });
    const p = problems[0]!;
    const step = graph.nodes.find((n) => n.id === p.node);
    if (chat) useAgent.setState((st) => ({ items: [...st.items, { kind: "note", text: `Can't run the flow "${shownName(graph)}": ${step ? `step "${step.label}": ` : ""}${p.message}` }] }));
    return false;
  }
  return true;
}
/** Run with a message: the flow is armed and the composer focused. */
export async function armLoop(root: string, graph: LoopGraph, saved?: LoopGraph, scope?: LibraryScope) {
  if (!(await canRun(root, graph, saved, scope, true))) return false;
  const ed = useLoopEditor.getState();
  useLoop.getState().armGraph(graph);
  ed.close();
  const a = useAgent.getState();
  a.setOpen(true);
  useAgent.setState((s) => ({ focusToken: s.focusToken + 1, historyOpen: false }));
  return true;
}
