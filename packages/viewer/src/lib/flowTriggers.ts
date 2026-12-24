import type { FlowEventKind, LibraryScope, LoopGraph } from "@pervidere/schema";
import { create } from "zustand";
import { useExplorer } from "../store.ts";
import { threadHooks } from "./agent.ts";
import { runGraph, useLoop } from "./agentLoop.ts";
import { useAssistants } from "./assistants.ts";
import { type EventWatch, type FlowEvent, watchEvents } from "./flowEvents.ts";
import { type LoopEntry, useLoopFiles } from "./loopFiles.ts";
import { graphKey } from "./loopEditor.ts";
import { readSetting, writeSetting } from "./settings.ts";

/*
 * Flows that start by themselves: one whose start is an event step, turned on by you on this computer, in
 * this project (never by the file: a flow that came with the repository stays off). What was turned on is
 * the flow as it was: changed outside the app, it doesn't run until it's turned on again. It runs in the
 * project's Main conversation once nothing else works there. What a flow does itself (its own commit) never
 * starts a flow, so none can start itself over and over.
 */

const KEY = "pervidere.flowsOn";
/** Flow → the digest of its graph when it was turned on. */
export const useFlowTriggers = create<{ on: Record<string, string> }>(() => ({ on: readSetting<Record<string, string>>(KEY, {}) }));
export const flowId = (root: string, scope: LibraryScope | undefined, name: string) => `${root}\n${scope ?? "project"}:${name}`;
/** The event a flow starts on, if it does. */
export const startEvent = (g: LoopGraph): FlowEventKind | undefined => {
  const n = g.nodes.find((x) => x.id === g.start);
  return n?.kind === "event" ? n.on : undefined;
};
export async function flowDigest(g: LoopGraph): Promise<string> {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(graphKey(g)));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function put(id: string, digest: string | undefined) {
  const { [id]: _, ...rest } = useFlowTriggers.getState().on;
  const on = digest ? { ...rest, [id]: digest } : rest;
  writeSetting(KEY, Object.keys(on).length ? on : undefined);
  useFlowTriggers.setState({ on });
}
export const turnFlowOn = async (root: string, scope: LibraryScope | undefined, g: LoopGraph) => put(flowId(root, scope, g.name), await flowDigest(g));
export const turnFlowOff = (root: string, scope: LibraryScope | undefined, name: string) => put(flowId(root, scope, name), undefined);
/** You saved a flow in the editor: it stays on as you made it (off when it no longer starts on an event), also in its new place. */
export async function flowSaved(root: string, g: LoopGraph, scope: LibraryScope, from: LibraryScope = scope) {
  if (!useFlowTriggers.getState().on[flowId(root, from, g.name)]) return;
  if (from !== scope) turnFlowOff(root, from, g.name);
  if (startEvent(g)) await turnFlowOn(root, scope, g);
  else turnFlowOff(root, scope, g.name);
}

const pending = new Map<string, { entry: Extract<LoopEntry, { graph: LoopGraph }>; event: FlowEvent }>();
let root: string | undefined;
let watch: EventWatch | undefined;
let watched = "";
let draining = false;
/** Reads under way that take what an ended flow did as known: what is told meanwhile is its doing. */
let settling = 0;

const flowsOn = () => {
  const { loops, root: of } = useLoopFiles.getState();
  const { on } = useFlowTriggers.getState();
  return root && of === root ? (loops ?? []).flatMap((l) => ("graph" in l && on[flowId(root!, l.scope, l.name)] && startEvent(l.graph) ? [l] : [])) : [];
};
/** Follows the open project and what is on in it. */
function follow() {
  const now = useExplorer.getState().snapshot?.rootDir;
  if (now !== root) {
    root = now;
    pending.clear();
    if (root && Object.keys(useFlowTriggers.getState().on).some((k) => k.startsWith(`${root}\n`))) void useLoopFiles.getState().load(root);
  }
  const kinds = useAssistants.getState().on.includes("claude") ? [...new Set(flowsOn().map((l) => startEvent(l.graph)!))].sort() : [];
  const key = root && kinds.length ? `${root}\n${kinds.join()}` : "";
  if (key === watched) return;
  watch?.stop();
  watched = key;
  watch = key ? watchEvents(root!, kinds, happened) : undefined;
}
function happened(event: FlowEvent) {
  // what happens while a flow runs is most likely its own doing
  if (useLoop.getState().running || settling) return;
  for (const l of flowsOn()) if (startEvent(l.graph) === event.on) pending.set(flowId(root!, l.scope, l.name), { entry: l, event });
  void drain();
}
/** Runs what waits, one flow at a time, once the Main conversation is free. */
async function drain() {
  if (draining) return;
  draining = true;
  try {
    while (pending.size && root) {
      if (settling || useLoop.getState().running || threadHooks.get(root, "main").running) return;
      const [id, { event }] = pending.entries().next().value!;
      pending.delete(id);
      const at = root;
      // as the file is now, and only as it was turned on
      await useLoopFiles.getState().load(at, true);
      const l = flowsOn().find((x) => flowId(at, x.scope, x.name) === id);
      if (root !== at || !l) continue;
      if ((await flowDigest(l.graph)) !== useFlowTriggers.getState().on[id]) {
        turnFlowOff(at, l.scope, l.name);
        useExplorer.getState().notify(`The flow ${l.name} changed since you turned it on, so it didn't run. Look at it and turn it on again.`);
        continue;
      }
      useExplorer.getState().notify(`${event.title}: the flow ${l.name} started`);
      await runGraph(l.graph, `This flow started by itself. ${event.text}`, { event, key: { root: at, thread: "main" } });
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
    useFlowTriggers.subscribe(follow),
    useAssistants.subscribe((s, p) => s.on !== p.on && follow()),
    // a flow ended: what it did is known from here on
    useLoop.subscribe((s, p) => {
      if (!p.running || s.running || !watch) return;
      settling++;
      void watch.resync().finally(() => settling--);
    }),
  ];
  // a turn that ended frees the conversation
  const timer = setInterval(() => pending.size && void drain(), 1000);
  return () => {
    for (const off of offs) off();
    clearInterval(timer);
    watch?.stop();
    watch = undefined;
    watched = "";
    root = undefined;
    pending.clear();
  };
}
