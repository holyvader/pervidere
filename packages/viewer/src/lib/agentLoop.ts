import type { LoopGraph, LoopNode } from "@rae/schema";
import { readSetting, writeSetting } from "./settings.ts";
import { type AgentItem, loopHere, type LoopPhase, type SendOverrides, threadHooks, useAgent } from "./agent.ts";
import { useLibrary } from "./agentLibrary.ts";
import { currentGraph, useLoopEditor } from "./loopEditor.ts";
import { anyRunning, useThreads } from "./threads.ts";
import { advance, asksVerdict, endText, graphNext, graphStart, noteWritten, type PromptCtx, type RunAction, type RunState, type StepResult, stepPrompt, stepVerdict, validateLoop, writesIn } from "./loopGraph.ts";
import { useScripts } from "./scripts.ts";
import { create } from "zustand";

/*
 * Loops (the Claude panel's "Loop", in the page): repeat turns until a check passes, at most N times.
 * The check is a package.json script (passes when it exits 0) or a reviewer agent's turn (passes when
 * its last text gives `VERDICT: DONE`). `loopNext` is the pure step (test/agentLoop.test.ts); `runLoop`
 * drives it with the panel's `send` and the scripts store. One session at a time: steps are sequential.
 * Closing the tab ends the loop.
 */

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

// ── Saved scenarios (per project, `rae.agentLoops`) ───────────────────────────────────────────────

const LOOPS_KEY = "rae.agentLoops";
export const savedScenarios = (root: string | undefined): Scenario[] => (root ? (readSetting<Record<string, Scenario[]>>(LOOPS_KEY, {})[root] ?? []) : []);
export function saveScenario(root: string, s: Scenario) {
  const all = readSetting<Record<string, Scenario[]>>(LOOPS_KEY, {});
  const list = [...(all[root] ?? []).filter((x) => x.name !== s.name), s].slice(-20);
  writeSetting(LOOPS_KEY, { ...all, [root]: list });
}

// ── The runner ───────────────────────────────────────────────────────────────────────────────────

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
    await useScripts.getState().run(script);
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

/** One loop at a time, app-wide (S1): a loop started while another runs is refused with a note in this thread. */
function refuseSecond(key: { root: string; thread: string }): boolean {
  if (!useLoop.getState().running) return false;
  threadHooks.update(key.root, key.thread, (s) => ({ items: [...s.items, { kind: "note", text: secondLoopNote(useAgent.getState().loopAt, key) }] }));
  return true;
}
/** The note for a loop refused because another one runs (pure: tested). */
export function secondLoopNote(at: { root: string; thread: string } | undefined, here: { root: string; thread: string }): string {
  const where = !at ? "" : at.root !== here.root ? ` in ${at.root.split(/[\\/]/).filter(Boolean).at(-1)}` : at.thread === here.thread ? " in this thread" : " in another thread";
  return `Another loop is running${where}. One loop runs at a time: stop it there or wait for it to end, then send again.`;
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
  const send = (text: string, over: SendOverrides) => useAgent.getState().send(text, { ...over, target: key });
  if (refuseSecond(key) || a().running) return;
  bound = key;
  const max = Math.min(MAX_ITERATIONS, Math.max(1, Math.round(config.max)));
  useLoop.setState({ running: true, stopRequested: false, armed: undefined });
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
          const worker = a().sessionId;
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
      end.phase === "passed" ? `Passed after ${end.iteration} ${end.iteration === 1 ? "iteration" : "iterations"}` : end.phase === "max" ? `Stopped at the maximum of ${max} iterations` : end.reason === "turn" ? "Loop stopped: Claude's turn didn't finish" : "Loop stopped",
    );
  } finally {
    useAgent.setState({ loopRun: undefined, loopAt: undefined });
    useLoop.setState({ running: false, stopRequested: false });
    bound = undefined;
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

/** A model the servers accept (scanner/src/agent.ts). */
const MODEL_RE = /^\w[\w.[\]-]{0,99}$/;

/** Runs a loop graph (A6 sessions, A14 validation first, a frozen copy of the graph and the roles' models). */
export async function runGraph(graph: LoopGraph, task: string) {
  const key = threadHooks.key();
  if (!key) return;
  const a = () => threadHooks.get(key.root, key.thread);
  const add = (item: AgentItem) => threadHooks.update(key.root, key.thread, (s) => ({ items: [...s.items, item] }));
  if (refuseSecond(key) || a().running) return;
  // running from here (N4): a second Send, or a Stop, during the loads below finds the loop started
  useLoop.setState({ running: true, stopRequested: false, armed: undefined, armedGraph: undefined, checkpoint: undefined });
  useAgent.setState({ loopAt: key });
  // A14: the Library and the scripts as they are now
  try {
    await useLibrary.getState().load(key.root, true);
    await useScripts.getState().load(key.root);
  } catch {
    // validated against what is known (an unknown Library refuses the roles below)
  }
  const lib = useLibrary.getState().lib;
  const agents = (lib?.agents ?? []).filter((x) => !x.invalid);
  const problems = validateLoop(graph, { agents: agents.map((x) => x.name), scripts: Object.keys(useScripts.getState().info?.scripts ?? {}) }).filter((p) => p.level === "error");
  if (problems.length) {
    const p = problems[0]!;
    const step = graph.nodes.find((n) => n.id === p.node);
    add({ kind: "note", text: `Can't run the loop "${graph.name}": ${step ? `step "${step.label}": ` : ""}${p.message}` });
    useLoop.setState({ running: false, stopRequested: false });
    useAgent.setState({ loopAt: undefined });
    return false;
  }
  if (useLoop.getState().stopRequested) {
    // Stop loop pressed while the Library and scripts were read: nothing ran
    add({ kind: "loop", iteration: 0, max: graph.max, phase: "stopped", detail: "Loop stopped" });
    useLoop.setState({ running: false, stopRequested: false });
    useAgent.setState({ loopAt: undefined });
    return false;
  }
  const g: LoopGraph = structuredClone(graph);
  const models: Record<string, string> = {};
  for (const x of agents) if (x.model && MODEL_RE.test(x.model)) models[x.name] = x.model;
  const send = (text: string, over: SendOverrides) => useAgent.getState().send(text, { ...over, target: key });
  bound = key;
  const workMode = a().mode === "ask" || a().mode === "plan" ? "edit" : a().mode;
  const stopped = () => useLoop.getState().stopRequested;
  const sessions: Record<string, string> = {};
  let home = a().sessionId;
  let homeSet = false;
  const notes: PromptCtx["notes"] = [];
  let written: PromptCtx["written"] = [];
  let prev: PromptCtx["prev"];
  let state: RunState = { at: "", visits: {}, taken: {} };
  const divider = (n: LoopNode, visit: number, phase: LoopPhase, detail?: string) => {
    useAgent.setState({ loopRun: { iteration: visit, max: g.max, phase, step: n.label } });
    add({ kind: "loop", iteration: visit, max: g.max, phase, step: n.label, ...(detail ? { detail } : {}) });
  };
  let action: RunAction = graphStart(g);
  try {
    while (action.kind === "run") {
      state = advance(state, action);
      const visit = action.visit;
      const n = g.nodes.find((x) => x.id === state.at)!;
      let r: StepResult;
      if (n.kind === "agent") {
        divider(n, visit, "work");
        const ctx: PromptCtx = { visit, task, taken: state.taken, notes, written, changed: a().changed, ...(prev ? { prev } : {}) };
        const first = visit === 1;
        const resume = n.fresh ? null : n.id === g.start && first ? undefined : (sessions[n.id] ?? null);
        const model = n.agent ? models[n.agent] : undefined;
        const out = await send(stepPrompt(g, n, ctx), { mode: n.readOnly ? "ask" : workMode, agent: n.agent, ...(resume !== undefined ? { resume } : {}), ...(model ? { model } : {}) });
        if (out.sessionId) {
          sessions[n.id] = out.sessionId;
          if (n.id === g.start || (!homeSet && g.nodes.find((x) => x.id === g.start)?.kind !== "agent")) {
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
        const res = await runCheckScript(n.script);
        r = { kind: "script", code: res.code, stopped: res.stopped || stopped() };
        if (res.code !== 0 && !r.stopped) divider(n, visit, "failed", `failed (exit ${res.code ?? "?"})`);
        prev = { label: n.label, kind: "script", outcome: res.code === 0 ? "passed" : "failed", text: res.log };
      } else if (n.kind === "human") {
        const id = `cp-${Date.now().toString(36)}-${visit}`;
        divider(n, visit, "wait", "waiting for you");
        add({ kind: "checkpoint", id, step: n.label, text: n.instructions, state: "waiting" });
        const answer = await new Promise<{ approved?: boolean; text?: string; stopped?: boolean }>((ok) => {
          waiting = ok;
          useLoop.setState({ checkpoint: id });
          if (stopped()) ok({ stopped: true });
        });
        waiting = undefined;
        useLoop.setState({ checkpoint: undefined });
        const text = answer.text ?? "";
        threadHooks.update(key.root, key.thread, (s) => ({ items: s.items.map((it) => (it.kind === "checkpoint" && it.id === id ? { ...it, state: answer.stopped ? "skipped" : answer.approved ? "approved" : "changes", ...(text ? { reply: text } : {}) } : it)) }));
        r = { kind: "human", approved: !!answer.approved, stopped: !!answer.stopped || stopped() };
        if (!r.stopped) {
          divider(n, visit, answer.approved ? "approved" : "failed", answer.approved ? "approved" : "asked for changes");
          notes.push({ at: n.label, approved: !!answer.approved, text });
          prev = { label: n.label, kind: "human", outcome: answer.approved ? "approved" : "asked for changes", text };
        }
      } else r = { kind: "stop" };
      action = graphNext(g, state, stopped() ? { kind: "stop" } : r);
    }
    add({ kind: "loop", iteration: Object.values(state.visits).reduce((x, y) => x + y, 0), max: g.max, phase: action.phase, detail: endText(g, state, action) });
    return true;
  } finally {
    threadHooks.update(key.root, key.thread, () => ({ sessionId: home }));
    useAgent.setState({ loopRun: undefined, loopAt: undefined });
    useLoop.setState({ running: false, stopRequested: false, checkpoint: undefined });
    waiting = undefined;
    bound = undefined;
  }
}

/** The usable Library agents' names (what a step's role must be). */
export const usableAgents = () => (useLibrary.getState().lib?.agents ?? []).filter((a) => !a.invalid).map((a) => a.name);
/** Claude works somewhere in the project: roles can't be written now (the server would answer 409). */
export const busyForRoles = () => useAgent.getState().running || useLoop.getState().running || anyRunning();
/** `busyForRoles` for a component: it re-renders when a turn or a loop starts or ends in any thread (N5). */
export function useBusyForRoles(): boolean {
  const turn = useAgent((s) => s.running);
  const loop = useLoop((s) => s.running);
  const thread = useThreads((s) => Object.values(s.byProject).some((p) => Object.values(p.conv).some((c) => c.running)));
  return turn || loop || thread;
}

/** Run (dialog or Library row): with problems, the editor opens on the first one; else the loop is armed and the composer focused. */
export async function armLoop(root: string, graph: LoopGraph, saved?: LoopGraph) {
  await Promise.all([useLibrary.getState().load(root, true), useScripts.getState().load(root)]);
  const problems = validateLoop(graph, { agents: usableAgents(), scripts: Object.keys(useScripts.getState().info?.scripts ?? {}) }).filter((p) => p.level === "error");
  const ed = useLoopEditor.getState();
  if (problems.length) {
    if (ed.open !== root || currentGraph(ed)?.name !== graph.name) ed.openLoop(root, graph, saved);
    useLoopEditor.setState({ selected: problems.find((p) => p.node)?.node, pane: "step", notice: `Can't run: ${problems.length} ${problems.length === 1 ? "problem" : "problems"}. Fix the marked steps.` });
    const p = problems[0]!;
    const step = graph.nodes.find((n) => n.id === p.node);
    useAgent.setState((st) => ({ items: [...st.items, { kind: "note", text: `Can't run the loop "${graph.name}": ${step ? `step "${step.label}": ` : ""}${p.message}` }] }));
    return false;
  }
  useLoop.getState().armGraph(graph);
  ed.close();
  const a = useAgent.getState();
  a.setOpen(true);
  a.showLibrary(false);
  useAgent.setState((s) => ({ focusToken: s.focusToken + 1, historyOpen: false }));
  return true;
}
