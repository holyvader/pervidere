import type { LoopEdge, LoopGraph, LoopNode, LoopWhen } from "@rae/schema";
import { create } from "zustand";
import { arrangeLoop, CELL, whenWords } from "./loopGraph.ts";

/*
 * The loop editor's state (components/loops/*): the open loop, one unsaved draft per project root
 * (closing the dialog keeps it, A2), the selected step (the only source of selection on the canvas,
 * A13), and the edits. Pure enough to test without React (test/loopEditor.test.ts).
 */

export interface Draft {
  graph: LoopGraph;
  /** The saved file's graph as JSON (undefined: never saved). */
  saved?: string;
}
export type AddKind = LoopNode["kind"];

interface LoopEditorState {
  /** The dialog is open on this project's draft. */
  open?: string;
  drafts: Record<string, Draft>;
  selected?: string;
  pane: "step" | "role";
  /** A one-line notice in the toolbar's status slot. */
  notice?: string;
  /** Template roles that couldn't be created (A27), shown in the dialog. */
  roleErrors?: { name: string; message: string }[];
  /** The Library opens on its Loops tab (the popover's "Edit loops…"). */
  libraryTab?: "loops";
  openLoop: (root: string, graph: LoopGraph, saved?: LoopGraph) => void;
  close: () => void;
  select: (id: string | undefined) => void;
  setPane: (pane: "step" | "role") => void;
  setNotice: (notice: string | undefined) => void;
  addStep: (kind: AddKind) => string | undefined;
  connect: (from: string, to: string, when?: LoopWhen) => boolean;
  setWhen: (edge: string, when: LoopWhen) => void;
  setLimit: (edge: string, max: number | undefined) => void;
  reverse: (edge: string) => boolean;
  removeConnection: (edge: string) => void;
  removeStep: (id: string) => boolean;
  setStart: (id: string) => void;
  patchStep: (id: string, patch: Partial<LoopNode>) => void;
  patchLoop: (patch: Partial<Pick<LoopGraph, "description" | "max" | "handoff">>) => void;
  move: (id: string, x: number, y: number) => void;
  arrange: () => void;
  setLayout: (layout: "LR" | "TB") => void;
  markSaved: (graph: LoopGraph) => void;
}

const WHENS: LoopWhen[] = ["always", "pass", "fail"];
const PREFIX: Record<AddKind, string> = { agent: "step", script: "check", human: "checkpoint", end: "end" };

/** The current draft's graph. */
export const currentGraph = (s: Pick<LoopEditorState, "open" | "drafts">): LoopGraph | undefined => (s.open ? s.drafts[s.open]?.graph : undefined);
/** Whether the open draft differs from its file. */
/** JSON with sorted keys: the saved file and the editor's copy compare equal whatever their key order. */
export const graphKey = (g: LoopGraph) => JSON.stringify(g, (_k, v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));
export const isUnsaved = (d: Draft | undefined) => !!d && d.saved !== graphKey(d.graph);

/** Why a connection can't be turned around, if it can't. */
export function reverseProblem(g: LoopGraph, edgeId: string): string | undefined {
  const e = g.edges.find((x) => x.id === edgeId);
  if (!e) return "Gone";
  const to = g.nodes.find((n) => n.id === e.to);
  if (to?.kind === "end") return "An end step can't lead anywhere";
  if (g.edges.some((x) => x.id !== e.id && x.from === e.to && x.when === e.when)) return `${to?.label ?? e.to} already has an "${whenWords(to?.kind, e.when)}" connection`;
  return undefined;
}
/** A free id with this prefix. */
const freeId = (g: LoopGraph, prefix: string, used = new Set([...g.nodes.map((n) => n.id), ...g.edges.map((e) => e.id)])) => {
  for (let i = 1; ; i++) if (!used.has(`${prefix}-${i}`)) return `${prefix}-${i}`;
};

export const useLoopEditor = create<LoopEditorState>((set, get) => {
  /** Changes the open draft's graph. */
  const edit = (fn: (g: LoopGraph) => LoopGraph | undefined) => {
    const { open, drafts } = get();
    const d = open ? drafts[open] : undefined;
    if (!open || !d) return false;
    const next = fn(d.graph);
    if (!next) return false;
    set({ drafts: { ...drafts, [open]: { ...d, graph: next } } });
    return true;
  };
  return {
    drafts: {},
    pane: "step",
    openLoop: (root, graph, saved) => {
      const d = get().drafts[root];
      // the same loop's unsaved draft comes back as it was (A2)
      const keep = d && d.graph.name === graph.name && (saved ? d.saved === graphKey(saved) : d.saved === undefined);
      set({ open: root, selected: undefined, pane: "step", notice: undefined, roleErrors: undefined, drafts: keep ? get().drafts : { ...get().drafts, [root]: { graph, ...(saved ? { saved: graphKey(saved) } : {}) } } });
    },
    close: () => set({ open: undefined, pane: "step", notice: undefined }),
    select: (selected) => set({ selected, pane: "step" }),
    setPane: (pane) => set({ pane }),
    setNotice: (notice) => set({ notice }),
    addStep: (kind) => {
      let id: string | undefined;
      edit((g) => {
        id = kind === "end" && !g.nodes.some((n) => n.id === "end") ? "end" : freeId(g, PREFIX[kind]);
        const last = g.nodes.at(-1);
        const at = last ? (g.layout === "LR" ? { x: last.x + CELL.w, y: last.y } : { x: last.x, y: last.y + CELL.h }) : { x: 0, y: 0 };
        const base = { id, label: id, ...at };
        const node: LoopNode = kind === "agent" ? { ...base, kind, agent: "", instructions: "" } : kind === "script" ? { ...base, kind, script: "" } : kind === "human" ? { ...base, kind, instructions: "" } : { ...base, kind };
        const start = !g.nodes.some((n) => n.id === g.start) && (kind === "agent" || kind === "script") ? id : g.start;
        return { ...g, start, nodes: [...g.nodes, node] };
      });
      if (id) set({ selected: id, pane: "step" });
      return id;
    },
    connect: (from, to, when) =>
      edit((g) => {
        const a = g.nodes.find((n) => n.id === from);
        if (!a || a.kind === "end" || from === to || !g.nodes.some((n) => n.id === to) || g.edges.some((e) => e.from === from && e.to === to)) return undefined;
        const free = WHENS.filter((w) => !g.edges.some((e) => e.from === from && e.when === w));
        const w = when ?? free[0];
        if (!w || !free.includes(w)) return undefined;
        return { ...g, edges: [...g.edges, { id: freeId(g, "c"), from, to, when: w }] };
      }),
    setWhen: (id, when) => edit((g) => (g.edges.some((e) => e.id !== id && e.from === g.edges.find((x) => x.id === id)?.from && e.when === when) ? undefined : { ...g, edges: g.edges.map((e) => (e.id === id ? { ...e, when } : e)) })),
    setLimit: (id, max) =>
      edit((g) => ({
        ...g,
        edges: g.edges.map((e): LoopEdge => {
          if (e.id !== id) return e;
          const { max: _drop, ...rest } = e;
          return max ? { ...rest, max } : rest;
        }),
      })),
    reverse: (id) => edit((g) => (reverseProblem(g, id) ? undefined : { ...g, edges: g.edges.map((e) => (e.id === id ? { ...e, from: e.to, to: e.from } : e)) })),
    removeConnection: (id) => edit((g) => ({ ...g, edges: g.edges.filter((e) => e.id !== id) })),
    removeStep: (id) => {
      const g = currentGraph(get());
      if (g && g.start === id && g.nodes.length > 1) {
        set({ notice: "Pick another start first (Start here), then remove this step." });
        return false;
      }
      const ok = edit((x) => ({ ...x, start: x.start === id ? "" : x.start, nodes: x.nodes.filter((n) => n.id !== id), edges: x.edges.filter((e) => e.from !== id && e.to !== id) }));
      if (ok && get().selected === id) set({ selected: undefined });
      return ok;
    },
    setStart: (id) => edit((g) => (g.nodes.some((n) => n.id === id && (n.kind === "agent" || n.kind === "script")) ? { ...g, start: id } : undefined)),
    patchStep: (id, patch) => edit((g) => ({ ...g, nodes: g.nodes.map((n) => (n.id === id ? (Object.fromEntries(Object.entries({ ...n, ...patch }).filter(([, v]) => v !== undefined)) as LoopNode) : n)) })),
    patchLoop: (patch) => edit((g) => Object.fromEntries(Object.entries({ ...g, ...patch }).filter(([, v]) => v !== undefined)) as unknown as LoopGraph),
    move: (id, x, y) => edit((g) => ({ ...g, nodes: g.nodes.map((n) => (n.id === id ? { ...n, x: Math.round(x), y: Math.round(y) } : n)) })),
    arrange: () => edit((g) => arrangeLoop(g)),
    setLayout: (layout) => edit((g) => arrangeLoop({ ...g, layout })),
    markSaved: (graph) => {
      const { open, drafts } = get();
      if (open && drafts[open]) set({ drafts: { ...drafts, [open]: { graph: drafts[open]!.graph, saved: graphKey(graph) } } });
    },
  };
});
