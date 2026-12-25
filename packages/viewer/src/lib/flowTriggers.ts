import { type FlowEventKind, flowStarts, type LibraryScope, type LoopGraph } from "@pervidere/schema";
import { create } from "zustand";
import { useExplorer } from "../store.ts";
import { useLoop } from "./agentLoop.ts";
import { useAssistants } from "./assistants.ts";
import { type EventWatch, type FlowEvent, watchEvents } from "./flowEvents.ts";
import { flowId, type FlowPlace, folderBusy, runningIn, runsOf, setPlace, startKinds, startRun, STRIKES, strikesOf, useFlowRuns } from "./flowRuns.ts";
import { nextRun, scheduleWords, timeWords } from "./flowSchedule.ts";
import { type LoopEntry, useLoopFiles } from "./loopFiles.ts";
import { graphKey } from "./loopEditor.ts";
import { readSetting, writeSetting } from "./settings.ts";

/*
 * Flows that start by themselves: one with an event or a schedule as a start, turned on by you on this
 * computer, in this project (never by the file: a flow that came with the repository stays off). What was
 * turned on is the flow as it was: changed outside the app, it doesn't run until it's turned on again. Each
 * run is on its own (lib/flowRuns.ts), one at a time; what comes meanwhile waits. What a flow does itself
 * (its own commit) never starts a flow, so none can start itself over and over; one that keeps failing is
 * turned off.
 */

export { flowId };
const KEY = "pervidere.flowsOn";
/** When each flow was turned on, and its schedule was last looked at (ms). */
const TIMES_KEY = "pervidere.flowsTimes";
interface Times {
  on: number;
  seen: number;
}
/** Flow → the digest of its graph when it was turned on. `waiting`: flows whose turn hasn't come yet. */
export const useFlowTriggers = create<{ on: Record<string, string>; times: Record<string, Times>; waiting: string[] }>(() => ({ on: readSetting<Record<string, string>>(KEY, {}), times: readSetting<Record<string, Times>>(TIMES_KEY, {}), waiting: [] }));
/** The first event a flow starts on, if it does. */
export const startEvent = (g: LoopGraph): FlowEventKind | undefined => startKinds(g)[0];
export async function flowDigest(g: LoopGraph): Promise<string> {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(graphKey(g)));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function putTimes(id: string, t: Times | undefined) {
  const { [id]: _, ...rest } = useFlowTriggers.getState().times;
  const times = t ? { ...rest, [id]: t } : rest;
  writeSetting(TIMES_KEY, Object.keys(times).length ? times : undefined);
  useFlowTriggers.setState({ times });
}
function put(id: string, digest: string | undefined) {
  const { [id]: _, ...rest } = useFlowTriggers.getState().on;
  const on = digest ? { ...rest, [id]: digest } : rest;
  writeSetting(KEY, Object.keys(on).length ? on : undefined);
  useFlowTriggers.setState({ on });
}
/** `place`: where you chose that it works. */
export async function turnFlowOn(root: string, scope: LibraryScope | undefined, g: LoopGraph, place?: FlowPlace) {
  const id = flowId(root, scope, g.name);
  const digest = await flowDigest(g);
  if (place) setPlace(id, place);
  // a schedule counts from now on
  putTimes(id, { on: Date.now(), seen: Date.now() });
  put(id, digest);
}
export function turnFlowOff(root: string, scope: LibraryScope | undefined, name: string) {
  const id = flowId(root, scope, name);
  if (pending.delete(id)) told();
  putTimes(id, undefined);
  put(id, undefined);
}
/** You saved a flow in the editor: it stays on as you made it (off when it no longer starts by itself), also in its new place. */
export async function flowSaved(root: string, g: LoopGraph, scope: LibraryScope, from: LibraryScope = scope) {
  const was = flowId(root, from, g.name);
  const place = useFlowRuns.getState().place[was];
  if (from !== scope && place) {
    setPlace(was, undefined);
    setPlace(flowId(root, scope, g.name), place);
  }
  if (!useFlowTriggers.getState().on[was]) return;
  if (from !== scope) turnFlowOff(root, from, g.name);
  if (startEvent(g)) await turnFlowOn(root, scope, g);
  else turnFlowOff(root, scope, g.name);
}
/** When a flow that is on runs next by its schedule. */
export function nextOf(g: LoopGraph, now = new Date()): Date | undefined {
  const times = flowStarts(g).flatMap((n) => (n.every ? [nextRun(n.every, now).getTime()] : []));
  return times.length ? new Date(Math.min(...times)) : undefined;
}

const pending = new Map<string, FlowEvent>();
const told = () => useFlowTriggers.setState({ waiting: [...pending.keys()] });
let root: string | undefined;
let watch: EventWatch | undefined;
let watched = "";
let draining = false;
/** Reads under way that take what an ended flow did as known: what is told meanwhile is its doing. */
let settling = 0;

type Entry = Extract<LoopEntry, { graph: LoopGraph }>;
const flowsOn = (): Entry[] => {
  const { loops, root: of } = useLoopFiles.getState();
  const { on } = useFlowTriggers.getState();
  return root && of === root ? (loops ?? []).flatMap((l) => ("graph" in l && on[flowId(root!, l.scope, l.name)] && startEvent(l.graph) ? [l] : [])) : [];
};
/** The flows that start by themselves in a project, while it is the one open. */
export const flowsOnIn = (at: string): Entry[] => (at === root && claudeOn() ? flowsOn() : []);
const claudeOn = () => useAssistants.getState().on.includes("claude");
/** Follows the open project and what is on in it. */
function follow() {
  const now = useExplorer.getState().snapshot?.rootDir;
  if (now !== root) {
    root = now;
    pending.clear();
    told();
    if (root && Object.keys(useFlowTriggers.getState().on).some((k) => k.startsWith(`${root}\n`))) void useLoopFiles.getState().load(root);
  }
  const kinds = claudeOn() ? [...new Set(flowsOn().flatMap((l) => startKinds(l.graph)))].filter((k) => k !== "schedule").sort() : [];
  const key = root && kinds.length ? `${root}\n${kinds.join()}` : "";
  if (key === watched) return;
  watch?.stop();
  watched = key;
  watch = key ? watchEvents(root!, kinds, happened) : undefined;
}
/** What a run in its own copy can't have done itself: it neither commits here nor runs the project's tests. */
const NOT_ITS: readonly FlowEventKind[] = ["commit", "testsFailed", "contractBroken", "appError", "ticket", "feedback", "reviewAsked"];
function happened(event: FlowEvent) {
  // what happens while a flow runs in the project's folder is most likely its own doing
  const run = runningIn(root);
  const apart = run?.where === "copy" && NOT_ITS.includes(event.on);
  if ((useLoop.getState().running || settling) && !apart) return;
  for (const l of flowsOn()) if (startKinds(l.graph).includes(event.on)) pending.set(flowId(root!, l.scope, l.name), event);
  told();
  void drain();
}

/** Later than this, the app was closed or asleep at its time. */
const LATE_MS = 90_000;
/** The schedules whose time has come since they were last looked at: once, however many times went by. */
export function lookAtClock(now = new Date()) {
  if (!root || !claudeOn()) return;
  let any = false;
  for (const l of flowsOn()) {
    const id = flowId(root, l.scope, l.name);
    const t = useFlowTriggers.getState().times[id];
    if (!t) {
      putTimes(id, { on: now.getTime(), seen: now.getTime() });
      continue;
    }
    const due = flowStarts(l.graph).flatMap((n) => {
      if (!n.every) return [];
      const at = nextRun(n.every, new Date(t.seen));
      if (at > now) return [];
      // the last of the times that went by is the one that counts
      let last = at;
      for (let next = nextRun(n.every, last); next <= now; next = nextRun(n.every, next)) last = next;
      return n.every.missed === "skip" && now.getTime() - last.getTime() > LATE_MS ? [] : [{ n, at: last }];
    });
    // written only when there is something to say: this is asked every few seconds
    if (due.length || now.getTime() - t.seen > 3_600_000) putTimes(id, { ...t, seen: now.getTime() });
    const d = due[0];
    if (!d) continue;
    const late = now.getTime() - d.at.getTime() > LATE_MS;
    pending.set(id, { on: "schedule", node: d.n.id, title: late ? `Its time was ${timeWords(d.at, now)}` : "On schedule", text: `It runs on a schedule: ${scheduleWords(d.n.every!)}. Now is ${now.toLocaleString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" })}.${late ? ` Its time was ${timeWords(d.at, now)}, when the app was closed or busy.` : ""}` });
    any = true;
  }
  if (!any) return;
  told();
  void drain();
}

/** Runs what waits, one flow at a time. */
async function drain() {
  if (draining) return;
  draining = true;
  try {
    while (pending.size && root) {
      if (settling || useLoop.getState().running) return;
      const at = root;
      const { place } = useFlowRuns.getState();
      // one that works in the project's folder waits until nothing else does; a copy needn't
      const id = [...pending.keys()].find((k) => place[k] === "copy" || !folderBusy(at));
      if (!id) return;
      const event = pending.get(id)!;
      pending.delete(id);
      told();
      // as the file is now, and only as it was turned on
      await useLoopFiles.getState().load(at, true);
      const l = flowsOn().find((x) => flowId(at, x.scope, x.name) === id);
      if (root !== at || !l) continue;
      const scope = l.scope ?? "project";
      if ((await flowDigest(l.graph)) !== useFlowTriggers.getState().on[id]) {
        turnFlowOff(at, scope, l.name);
        useExplorer.getState().notify(`The flow ${l.name} changed since you turned it on, so it didn't run. Look at it and turn it on again.`);
        continue;
      }
      useExplorer.getState().notify(`${event.title}: the flow ${l.name} started`);
      // turned on before there was a choice: in the project's folder, as it was then
      await startRun(at, l.graph, scope, useFlowRuns.getState().place[id] ?? "project", event);
      if (strikesOf(runsOf(at), l.name, scope, useFlowTriggers.getState().times[id]?.on ?? 0) >= STRIKES) {
        turnFlowOff(at, scope, l.name);
        useExplorer.getState().notify(`The flow ${l.name} failed ${STRIKES} times in a row, so it's off now. Its runs are in Flows.`);
      }
    }
  } finally {
    draining = false;
  }
}

/** App.tsx, once. Returns the cleanup. */
export function startFlowTriggers(): () => void {
  follow();
  const offs = [
    useExplorer.subscribe((s, p) => s.snapshot?.rootDir !== p.snapshot?.rootDir && follow()),
    useLoopFiles.subscribe((s, p) => s.loops !== p.loops && follow()),
    useFlowTriggers.subscribe((s, p) => s.on !== p.on && follow()),
    useAssistants.subscribe((s, p) => s.on !== p.on && follow()),
    // a flow ended: what it did is known from here on
    useLoop.subscribe((s, p) => {
      if (!p.running || s.running || !watch) return;
      settling++;
      void watch.resync().finally(() => settling--);
    }),
  ];
  // a turn that ended frees the folder
  const timer = setInterval(() => pending.size && void drain(), 1000);
  const clock = setInterval(() => lookAtClock(), 5000);
  return () => {
    for (const off of offs) off();
    clearInterval(timer);
    clearInterval(clock);
    watch?.stop();
    watch = undefined;
    watched = "";
    root = undefined;
    pending.clear();
    told();
  };
}
