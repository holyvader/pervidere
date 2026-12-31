import { flowStarts, type FlowEventKind, INSTALL_SCRIPT, type LibraryScope, type LoopGraph, type SetupInfo } from "@pervidere/schema";
import { create } from "zustand";
import { useExplorer, type NoticeKind } from "../store.ts";
import { type AgentItem, ensureHistory, threadHooks, useAgent } from "./agent.ts";
import { canRun, runGraph, runScriptIn, stopLoop, useLoop } from "./agentLoop.ts";
import { runView, tellApart } from "./attention.ts";
import type { FlowEvent } from "./flowEvents.ts";
import { PUBLISHES, publishesWork } from "./flowFiles.ts";
import { planOf, runOutcome } from "./flowRunView.ts";
import { usePlace } from "./libraryPlace.ts";
import { useLoopEditor } from "./loopEditor.ts";
import { switchTo } from "./openProjects.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { shownName } from "./shownName.ts";
import { convOf, createFlowThread, finishThread, loadThreads, selectThread, threadState, useThreads } from "./threads.ts";

/*
 * Flows that run outside the chat (the Flows view): by hand with nothing to type, or by themselves
 * (lib/flowTriggers.ts). Each run has a conversation of its own (a thread the panel's strip leaves
 * out), in its own copy of the project or in the project's folder, as you chose for that flow on this
 * computer. This file keeps the list of runs, starts and stops them, and holds them to their time.
 * What a run is doing is its conversation (lib/flowRunView.ts reads it).
 */

export type FlowPlace = "copy" | "project";
export type RunState = "running" | "passed" | "failed" | "stopped";
export interface FlowRun {
  /** Its thread. */
  id: string;
  flow: string;
  /** What the flow was called when it ran, if not by its `flow`. */
  title?: string;
  scope: LibraryScope;
  /** What started it, in a few words. */
  why: string;
  /** Its steps by name, as they were when it began. */
  plan?: string[];
  /** You started it. */
  byHand?: true;
  at: number;
  endedAt?: number;
  state: RunState;
  /** How it ended, in a line. */
  detail?: string;
  where: FlowPlace;
  /** What became of its own copy's changes; absent while it runs, and with none. */
  changes?: "waiting" | "applied" | "kept" | "discarded";
  branch?: string;
}

export const runName = (r: Pick<FlowRun, "flow" | "title">): string => r.title || r.flow;

const RUNS_KEY = "pervidere.flowRuns";
const PLACE_KEY = "pervidere.flowsPlace";
const RUNS_KEPT = 50;
/** Minutes of work a run may take when its flow doesn't say. */
export const LIMIT_DEFAULT = 30;
/** A flow that failed this many times in a row, started by itself, is turned off. */
export const STRIKES = 3;

/** What a flow is called in the settings: its project, and the project's or the user's file. */
export const flowId = (root: string, scope: LibraryScope | undefined, name: string) => `${root}\n${scope ?? "project"}:${name}`;

interface FlowRunsState {
  runs: Record<string, FlowRun[]>;
  /** Where each flow works (`flowId`). */
  place: Record<string, FlowPlace>;
  /** The run on screen in the Flows view. */
  shown?: string;
  /** Whose runs the Runs column lists (`flowId`); none: every flow's. */
  of?: string;
  /** A question before a flow runs: where it works, and with `on` whether it may run by itself. */
  asking?: { root: string; graph: LoopGraph; scope: LibraryScope; on?: true };
}
/** A run the app was closed during isn't going on. */
const settled = (all: Record<string, FlowRun[]>) => Object.fromEntries(Object.entries(all).map(([root, runs]) => [root, runs.map((r) => (r.state === "running" ? { ...r, state: "stopped" as const, detail: "Pervidere was closed while it ran", ...(r.where === "copy" ? { changes: "waiting" as const } : {}) } : r))]));
export const useFlowRuns = create<FlowRunsState>(() => ({ runs: settled(readSetting<Record<string, FlowRun[]>>(RUNS_KEY, {})), place: readSetting<Record<string, FlowPlace>>(PLACE_KEY, {}) }));

const NONE: FlowRun[] = [];
/** A project's runs, the newest first. */
export const runsOf = (root: string | undefined, s = useFlowRuns.getState()): FlowRun[] => (root && s.runs[root]) || NONE;
export const runOf = (root: string | undefined, id: string | undefined, s = useFlowRuns.getState()) => runsOf(root, s).find((r) => r.id === id);
/** Which runs the Runs column lists: one flow's (`flowId`), else every flow's. */
export const columnRuns = (runs: FlowRun[], of: string | undefined, root: string): FlowRun[] => (of?.startsWith(`${root}\n`) ? runs.filter((r) => flowId(root, r.scope, r.flow) === of) : runs);
/** The Runs column on a flow (`flowId`; none: on every one's), its newest run beside it. The flow editor lies over them, so it closes; what's unsaved there is kept. */
export function showRunsOf(of: string | undefined): void {
  useLoopEditor.getState().close();
  useFlowRuns.setState({ of, shown: undefined });
  usePlace.setState({ tab: "flow", page: undefined });
  showFlows();
}
function putRuns(root: string, fn: (runs: FlowRun[]) => FlowRun[]) {
  const runs = { ...useFlowRuns.getState().runs, [root]: fn(runsOf(root)) };
  // a copy that waits for you is never dropped from the list
  let n = 0;
  runs[root] = runs[root]!.filter((r) => ++n <= RUNS_KEPT || r.changes === "waiting");
  writeSetting(RUNS_KEY, runs);
  useFlowRuns.setState({ runs });
}
const patchRun = (root: string, id: string, patch: Partial<FlowRun>) => putRuns(root, (runs) => runs.map((r) => (r.id === id ? { ...r, ...patch } : r)));
export function setPlace(id: string, place: FlowPlace | undefined) {
  const { [id]: _, ...rest } = useFlowRuns.getState().place;
  const all = place ? { ...rest, [id]: place } : rest;
  writeSetting(PLACE_KEY, Object.keys(all).length ? all : undefined);
  useFlowRuns.setState({ place: all });
}

/** The run going on now in a project, if one does. */
export const runningIn = (root: string | undefined, s = useFlowRuns.getState()) => runsOf(root, s).find((r) => r.state === "running");
/** Whether a run waits for an answer of yours. */
export function needsYou(root: string, r: FlowRun): boolean {
  const c = r.state === "running" ? convOf(root, r.id) : undefined;
  return !!c && threadState(c, c.running) === "needs-input";
}

// ── The Flows view ───────────────────────────────────────────────────────────────────────────────

export function showFlows(run?: string) {
  const ex = useExplorer.getState();
  if (!ex.snapshot) return;
  if (run) {
    const root = ex.snapshot.rootDir;
    const r = runOf(root, run);
    // the column lists it: every flow's runs, unless they are its flow's
    useFlowRuns.setState((s) => ({ shown: run, of: r && s.of === flowId(root, r.scope, r.flow) ? s.of : undefined }));
    usePlace.setState({ tab: "flow", query: "", page: undefined });
  }
  const { of, shown } = useFlowRuns.getState();
  const id = run ?? shown ?? columnRuns(runsOf(ex.snapshot.rootDir), of, ex.snapshot.rootDir)[0]?.id;
  if (id) void ensureHistory(ex.snapshot.rootDir, id);
  if (ex.pluginSpace?.view !== "flows") ex.enterPluginSpace("flows");
}
runView.show = showFlows;
/** A run of any project: its project first, then the Flows view on it. */
export async function showRun(root: string, run: string): Promise<void> {
  const here = () => useExplorer.getState().snapshot?.rootDir === root;
  if (!here()) await switchTo(root);
  if (!here()) return;
  // the flow editor lies over the view
  useLoopEditor.getState().close();
  showFlows(run);
}
runView.open = async (root, run) => {
  if (useExplorer.getState().snapshot?.rootDir !== root) await switchTo(root);
  // only so many runs are kept, and a notification may be older
  if (runOf(root, run)) return showRun(root, run);
  if (useExplorer.getState().snapshot?.rootDir === root) useExplorer.getState().notify("That run is no longer kept", "info");
};
/** The run's conversation in the Claude panel, to go on talking about it. */
export function talkAbout(root: string, r: FlowRun) {
  useAgent.getState().setOpen(true);
  const t = useThreads.getState().byProject[root]?.list.find((x) => x.id === r.id);
  if (t && !t.archived) return selectThread(r.id);
  // its copy is gone, and its session with it: Main is told what it said
  selectThread("main");
  const said = convOf(root, r.id)?.items.findLast((it) => it.kind === "text");
  useAgent.getState().insertText(`About the run of the flow "${runName(r)}" (${r.why}; ${r.detail ?? r.state}):\n\n${said?.kind === "text" ? `${said.text.trim().slice(-3000).split("\n").map((l) => `> ${l}`).join("\n")}\n\n` : ""}`);
}

// ── A run ────────────────────────────────────────────────────────────────────────────────────────

/** What a copy needs before a script runs in it: its packages, which git doesn't have. */
async function packagesIn(dir: string, say: (text: string) => void, signal: AbortSignal): Promise<string | undefined> {
  const res = await fetch("/api/git/setup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: dir }) });
  const info = (await res.json()) as SetupInfo & { error?: string };
  if (!res.ok || !info.install || info.install.done) return undefined;
  say(`Installing the packages in its copy (${info.install.command})…`);
  const r = await runScriptIn(dir, INSTALL_SCRIPT, signal);
  return r.code === 0 || r.stopped ? undefined : `the packages couldn't be installed in its copy:\n${r.log.trimEnd().split("\n").slice(-15).join("\n")}`;
}

const TICK = 5000;
/** Stops the run once it has worked `minutes`; waiting (for you, for an event) doesn't count. */
function timeLimit(root: string, thread: string, minutes: number, ms = runTiming.tick): { over: () => boolean; stop: () => void } {
  let worked = 0;
  let over = false;
  const timer = setInterval(() => {
    const s = useLoop.getState();
    const c = convOf(root, thread);
    if (s.checkpoint || s.idle || (c && threadState(c, c.running) === "needs-input")) return;
    worked += ms;
    if (worked < minutes * 60_000 || over) return;
    over = true;
    void stopLoop();
  }, ms);
  return { over: () => over, stop: () => clearInterval(timer) };
}
/** Tests look more often. */
export const runTiming = { tick: TICK };

/** Whether a run in the project's folder has to wait: an assistant works in it. */
export function folderBusy(root: string): boolean {
  const p = useThreads.getState().byProject[root];
  if (threadHooks.get(root, "main").running) return true;
  return !!p?.list.some((t) => !t.isolated && !t.archived && convOf(root, t.id)?.running);
}

/**
 * Runs a flow outside the chat, to its end. `event`: what started it; without one, you did. Undefined: it
 * couldn't start (the app says why).
 */
export async function startRun(root: string, graph: LoopGraph, scope: LibraryScope, where: FlowPlace, event?: FlowEvent): Promise<FlowRun | undefined> {
  const notify = (text: string, kind: NoticeKind) => useExplorer.getState().notify(text, kind);
  if (useLoop.getState().running) return void notify("Another flow is running. One flow runs at a time: stop it or wait for it to end.", "warning");
  if (event?.dirty && where === "copy" && publishesWork(graph, flowStarts(graph))) return void notify(`${shownName(graph)} didn't start. ${PUBLISHES}`, "warning");
  let rec: Awaited<ReturnType<typeof createFlowThread>>;
  try {
    rec = await createFlowThread(root, graph.name, where === "copy", event?.dirty);
  } catch (e) {
    return void notify(`${shownName(graph)} didn't start: ${(e as Error).message}`, "failed");
  }
  const run: FlowRun = { id: rec.id, flow: graph.name, ...(graph.title ? { title: graph.title } : {}), scope, why: event?.title ?? "You ran it", plan: planOf(graph), ...(event ? {} : { byHand: true as const }), at: Date.now(), state: "running", where, ...(rec.branch ? { branch: rec.branch } : {}) };
  putRuns(root, (runs) => [run, ...runs]);
  await ensureHistory(root, rec.id);
  threadHooks.update(root, rec.id, () => ({ startedAt: new Date(run.at).toISOString() }));
  if (!event) showFlows(run.id);
  else tellApart(root, `${runName(run)} started`, `${run.why}. It works in ${where === "copy" ? "its own copy" : "the project folder"}.`, () => void showRun(root, run.id), true);
  const note = (text: string) => threadHooks.update(root, rec.id, (s) => ({ items: [...s.items, { kind: "note", text } as AgentItem] }));
  const limit = graph.limit ?? LIMIT_DEFAULT;
  const clock = timeLimit(root, rec.id, limit);
  const runsScripts = graph.nodes.some((n) => n.kind === "script" || n.kind === "contracts");
  const task = event ? `This flow started by itself. ${event.text}` : graph.description?.trim() || `Do what the steps of the flow "${shownName(graph)}" say.`;
  let broke: string | undefined;
  try {
    await runGraph(graph, task, { key: { root, thread: rec.id }, ...(event ? { event } : {}), ...(where === "copy" && runsScripts ? { prepare: (signal) => packagesIn(rec.dir!, note, signal) } : {}) });
  } catch (e) {
    broke = (e as Error).message;
    note(`The flow broke off: ${broke}`);
  } finally {
    clock.stop();
  }
  const out = broke ? { state: "failed" as const, detail: broke } : runOutcome(convOf(root, rec.id)?.items ?? []);
  const end: Partial<FlowRun> = clock.over() ? { state: "failed", detail: `Stopped after ${limit} minutes of work` } : out;
  // a copy nothing was changed in goes; one with changes waits for you
  let changes: FlowRun["changes"];
  if (where === "copy") changes = (await tidy(root, rec.id)) ? undefined : "waiting";
  patchRun(root, rec.id, { ...end, endedAt: Date.now(), ...(changes ? { changes } : {}) });
  void loadThreads(root);
  const done = runOf(root, rec.id)!;
  if (done.state === "failed" && !done.byHand) tellApart(root, `${runName(done)} failed`, done.detail ?? "", () => void showRun(root, done.id));
  return done;
}
async function tidy(root: string, id: string): Promise<boolean> {
  try {
    const res = await fetch("/api/threads/finish", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: root, id, action: "tidy" }) });
    return res.ok && !((await res.json()) as { kept?: true }).kept;
  } catch {
    return false;
  }
}

/** Takes a run's changes into the working tree, keeps them as a branch, or lets them go. */
export async function finishRun(root: string, r: FlowRun, action: "apply" | "keep" | "discard"): Promise<void> {
  if (await finishThread(root, r.id, action)) patchRun(root, r.id, { changes: action === "apply" ? "applied" : action === "keep" ? "kept" : "discarded" });
}

/** Opens the question where a flow works. From a menu: once that has gone, or its closing takes the question along. */
export function askPlace(asking: NonNullable<FlowRunsState["asking"]>): void {
  setTimeout(() => useFlowRuns.setState({ asking }), typeof document !== "undefined" && document.activeElement?.closest("[role=menu]") ? 200 : 0);
}

/** Run now: nothing to type. Asks where it works the first time; the editor opens on what's wrong, if anything. */
export async function runNow(root: string, graph: LoopGraph, scope: LibraryScope, saved?: LoopGraph): Promise<void> {
  if (!graph.nodes.length || !(await canRun(root, graph, saved, scope))) return;
  const where = useFlowRuns.getState().place[flowId(root, scope, graph.name)];
  useLoopEditor.getState().close();
  if (!where) return askPlace({ root, graph, scope });
  if (where === "project" && folderBusy(root)) return useExplorer.getState().notify(`${shownName(graph)} works in the project folder, and an assistant is working there now: run it when it's done.`, "warning");
  await startRun(root, graph, scope, where);
}

/** How many times in a row a flow failed, started by itself, since `since`. */
export function strikesOf(runs: readonly FlowRun[], flow: string, scope: LibraryScope, since: number): number {
  let n = 0;
  for (const r of runs) {
    if (r.flow !== flow || r.scope !== scope || r.byHand || r.state === "running") continue;
    if (r.at < since || r.state !== "failed") break;
    n++;
  }
  return n;
}
/** The events a flow starts by itself on, in order: a manual start is yours, nothing to turn on or watch for. */
export const startKinds = (g: LoopGraph): FlowEventKind[] => [...new Set(flowStarts(g).map((n) => n.on))].filter((k) => k !== "manual");
