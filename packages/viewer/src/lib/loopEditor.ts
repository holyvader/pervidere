import { type FlowActionKind, type FlowEventKind, flowStarts, type LibraryScope, type LoopEdge, type LoopGraph, type LoopNode, type LoopWhen, onlyStarts } from "@pervidere/schema";
import { ACTIONS } from "./flowActionWords.ts";
import { EVENTS } from "./flowEvents.ts";
import { defaultFiles, isFileKind } from "./flowFiles.ts";
import { DEFAULT_SCHEDULE } from "./flowSchedule.ts";
import { create } from "zustand";
import { type FlowNote, sameFlow } from "./flowDraft.ts";
import { LoopFileError } from "./loopFiles.ts";
import { arrangeLoop, branchesOf, branchPos, CARD, CELL, GROUP_MAX, groupOf, groupSize, whenWords } from "./loopGraph.ts";

/*
 * The loop editor's state (components/loops/*): the open loop, one unsaved draft per loop and project
 * (closing the dialog or opening another loop keeps it, A2 / S4), the selected step (the only source of selection on the canvas,
 * A13), and the edits. Pure enough to test without React (test/loopEditor.test.ts).
 */

export interface Draft {
  graph: LoopGraph;
  /** The saved file's graph as JSON (undefined: never saved). */
  saved?: string;
  /** Where Save writes it: the project's .claude/loops or the user's ~/.claude/loops (absent: the project). */
  scope?: LibraryScope;
  /** Where the saved file is (absent: the project, or never saved): Save moves it when `scope` differs. */
  savedScope?: LibraryScope;
  /** An assistant drew it: who, what it was asked, and what it decided by itself. */
  drawn?: { by: string; asked: string; notes: FlowNote[]; /** The block in a conversation it came from, as written. */ from?: string };
  /** An assistant works on it now, on these words: nothing else changes it meanwhile. */
  drawing?: string;
  /** Its changes wait for Keep or Undo: the graph from before them. */
  before?: LoopGraph;
}
/** Why the open flow can't be edited, saved or run right now. */
export const heldWords = (d: Draft | undefined): string | undefined => (d?.drawing !== undefined ? "The flow is being drawn: stop that first." : d?.before ? "Keep or undo the changes first." : undefined);
/** What the toolbar and the canvas add: a kind of step, or an event or an action by its own name. */
export type AddKind = Exclude<LoopNode["kind"], "event" | "action"> | `event:${FlowEventKind}` | `do:${FlowActionKind}`;

interface LoopEditorState {
  /** The dialog is open on this project's draft. */
  open?: string;
  /** The open draft's key (`draftKey`). */
  current?: string;
  /** By `draftKey(root, name)`. */
  drafts: Record<string, Draft>;
  /** A save is in flight: another is ignored (S5). */
  saving: boolean;
  selected?: string;
  pane: "step" | "role";
  /** A one-line notice in the toolbar's status slot. */
  notice?: string;
  /** A group waiting for Remove to be confirmed (D8). */
  confirmRemove?: string;
  /** `scope`: where the loop's file is (or, new, where it will be saved). */
  openLoop: (root: string, graph: LoopGraph, saved?: LoopGraph, scope?: LibraryScope) => void;
  /** Where the open loop is saved: the next Save writes (or moves) it there. */
  setScope: (scope: LibraryScope) => void;
  close: () => void;
  select: (id: string | undefined) => void;
  setPane: (pane: "step" | "role") => void;
  setNotice: (notice: string | undefined) => void;
  addStep: (kind: AddKind) => string | undefined;
  /** Adds a read-only branch to a parallel group (at most 4); its id. */
  addBranch: (group: string) => string | undefined;
  connect: (from: string, to: string, when?: LoopWhen) => boolean;
  setWhen: (edge: string, when: LoopWhen) => void;
  setLimit: (edge: string, max: number | undefined) => void;
  reverse: (edge: string) => boolean;
  removeConnection: (edge: string) => void;
  removeStep: (id: string) => boolean;
  setStart: (id: string) => void;
  patchStep: (id: string, patch: Partial<LoopNode>) => void;
  patchLoop: (patch: Partial<Pick<LoopGraph, "title" | "description" | "max" | "handoff" | "limit">>) => void;
  move: (id: string, x: number, y: number) => void;
  arrange: () => void;
  setLayout: (layout: "LR" | "TB") => void;
  markSaved: (graph: LoopGraph) => void;
  /** Saves the open draft through `save` (useLoopFiles' save): "Saved", why not, or undefined when nothing was sent. */
  saveDraft: (save: (graph: LoopGraph, create: boolean, scope: LibraryScope, from?: LibraryScope) => Promise<void>) => Promise<string | undefined>;
  /** An assistant's flow into a draft (the open one, or `key`): an empty flow just gets it, any other waits for Keep or Undo. False: nothing changes in it. */
  putDrawn: (graph: LoopGraph, drawn: NonNullable<Draft["drawn"]>, key?: string) => boolean;
  /** `asked`: an assistant starts on this draft; undefined: it's done or stopped. */
  setDrawing: (key: string, asked: string | undefined) => void;
  keepChanges: () => void;
  undoChanges: () => void;
  /** Drops a loop's draft (its file was deleted from the Library). */
  forget: (root: string, name: string, scope?: LibraryScope) => void;
}

const WHENS: LoopWhen[] = ["always", "pass", "fail"];
/** The ways out a step can have: an event has no result, so just one. */
export const whensOf = (n: LoopNode | undefined): LoopWhen[] => (n?.kind === "event" ? ["always"] : WHENS);
/** The contracts step has nothing to edit, its name neither. */
export const CONTRACTS_LABEL = "Contracts";
const PREFIX: Record<Exclude<LoopNode["kind"], "event" | "action">, string> = { agent: "step", script: "check", human: "checkpoint", end: "end", parallel: "parallel", contracts: "contracts" };
/** A group's branches put back in their places inside the frame, by branch order (D4). */
const placeBranches = (g: LoopGraph): LoopGraph => {
  const at = new Map<string, { x: number; y: number }>();
  for (const n of g.nodes) if (n.kind === "parallel") branchesOf(g, n.id).forEach((b, i) => at.set(b.id, branchPos(i, g.layout)));
  return { ...g, nodes: g.nodes.map((n) => (at.has(n.id) ? { ...n, ...at.get(n.id)! } : n)) };
};
const isBranch = (g: LoopGraph, id: string) => !!groupOf(g, id);

/** The step list's order: along the layout's direction (left to right, or top to bottom); a group's steps right after it, in branch order. */
export const stepRows = (g: LoopGraph): LoopNode[] =>
  g.nodes
    .filter((n) => !groupOf(g, n.id))
    .sort((a, b) => (g.layout === "LR" ? a.x - b.x || a.y - b.y : a.y - b.y || a.x - b.x))
    .flatMap((n): LoopNode[] => (n.kind === "parallel" ? [n, ...branchesOf(g, n.id)] : [n]));
/** Where focus goes after a step is removed (spec: the previous row, else the next one; undefined: the list itself). */
export function focusAfterRemove(rows: string[], removed: string): string | undefined {
  const i = rows.indexOf(removed);
  const rest = rows.filter((id) => id !== removed);
  if (i < 0) return rest[0];
  return rest[i - 1] ?? rest[i] ?? rest[0];
}

/** A draft's key: one per loop in each project (a user loop's apart from a project loop of the same name). */
export const draftKey = (root: string, name: string, scope: LibraryScope = "project") => `${root}\n${scope === "user" ? "~/" : ""}${name}`;
/** The current draft's graph. */
export const currentGraph = (s: Pick<LoopEditorState, "current" | "drafts">): LoopGraph | undefined => (s.current ? s.drafts[s.current]?.graph : undefined);
/** Whether the open draft differs from its file. */
/** JSON with sorted keys: the saved file and the editor's copy compare equal whatever their key order. */
/** The version is left out: a v1 file opened and saved as v2 isn't a change (A9). */
export const graphKey = (g: LoopGraph) => JSON.stringify({ ...g, version: undefined }, (_k, v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));
export const isUnsaved = (d: Draft | undefined) => !!d && (d.saved !== graphKey(d.graph) || (d.saved !== undefined && (d.scope ?? "project") !== (d.savedScope ?? "project")));

/** Why a connection can't be turned around, if it can't. */
export function reverseProblem(g: LoopGraph, edgeId: string): string | undefined {
  const e = g.edges.find((x) => x.id === edgeId);
  if (!e) return "Gone";
  const to = g.nodes.find((n) => n.id === e.to);
  if (to?.kind === "end") return "An end step can't lead anywhere";
  const from = g.nodes.find((n) => n.id === e.from);
  if (g.edges.some((x) => x.id !== e.id && x.from === e.to && x.when === e.when)) return `${to?.label ?? e.to} already has an "${whenWords(to?.kind, e.when)}" connection`;
  // one connection per pair of steps, as Connect and the canvas keep it
  if (g.edges.some((x) => x.id !== e.id && x.from === e.to && x.to === e.from)) return `${to?.label ?? e.to} already leads to ${from?.label ?? e.from}`;
  return undefined;
}
/** A free id with this prefix. */
const freeId = (g: LoopGraph, prefix: string, used = new Set([...g.nodes.map((n) => n.id), ...g.edges.map((e) => e.id)])) => {
  for (let i = 1; ; i++) if (!used.has(`${prefix}-${i}`)) return `${prefix}-${i}`;
};

export const useLoopEditor = create<LoopEditorState>((set, get) => {
  /** Changes the open draft's graph. */
  const edit = (fn: (g: LoopGraph) => LoopGraph | undefined) => {
    const { current, drafts } = get();
    const d = current ? drafts[current] : undefined;
    if (!current || !d) return false;
    const held = heldWords(d);
    if (held) {
      set({ notice: held });
      return false;
    }
    const next = fn(d.graph);
    if (!next) return false;
    set({ drafts: { ...drafts, [current]: { ...d, graph: next } } });
    return true;
  };
  return {
    drafts: {},
    pane: "step",
    saving: false,
    openLoop: (root, graph, saved, scope = "project") => {
      const key = draftKey(root, graph.name, scope);
      const d = get().drafts[key];
      // the loop's unsaved draft comes back as it was (A2), whatever other loop was opened since (S4)
      const keep = d && (saved ? d.saved === graphKey(saved) : d.saved === undefined);
      const fresh: Draft = { graph, ...(saved ? { saved: graphKey(saved), savedScope: scope } : {}), scope };
      set({ open: root, current: key, selected: undefined, pane: "step", notice: undefined, drafts: keep ? get().drafts : { ...get().drafts, [key]: fresh } });
    },
    setScope: (scope) => {
      const { current, drafts } = get();
      const d = current ? drafts[current] : undefined;
      if (current && d) set({ drafts: { ...drafts, [current]: { ...d, scope } } });
    },
    close: () => set({ open: undefined, current: undefined, pane: "step", notice: undefined }),
    select: (selected) => set({ selected, pane: "step" }),
    setPane: (pane) => set({ pane }),
    setNotice: (notice) => set({ notice }),
    addStep: (kind) => {
      let id: string | undefined;
      edit((g) => {
        const on = kind.startsWith("event:") ? (kind.slice(6) as FlowEventKind) : undefined;
        const act = kind.startsWith("do:") ? (kind.slice(3) as FlowActionKind) : undefined;
        id = kind === "end" && !g.nodes.some((n) => n.id === "end") ? "end" : freeId(g, on ? `on-${on.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}` : act ? `do-${act}` : PREFIX[kind as keyof typeof PREFIX]);
        const last = [...g.nodes].reverse().find((n) => !isBranch(g, n.id));
        // past a group's frame, which can be bigger than a cell (a TB frame is taller), with a card's gap (N5)
        const size = last?.kind === "parallel" ? groupSize(branchesOf(g, last.id).length, g.layout) : undefined;
        const gap = CELL.h - CARD.h;
        const step = { w: Math.max(CELL.w, (size?.w ?? 0) + gap), h: Math.max(CELL.h, (size?.h ?? 0) + gap) };
        const at = last ? (g.layout === "LR" ? { x: last.x + step.w, y: last.y } : { x: last.x, y: last.y + step.h }) : { x: 0, y: 0 };
        const base = { id, label: id, ...at };
        if (kind === "parallel") {
          // a group is valid at once: two read-only Default steps (D2)
          const used = new Set([...g.nodes.map((n) => n.id), ...g.edges.map((e) => e.id), id]);
          const a = freeId(g, "step", used);
          used.add(a);
          const b = freeId(g, "step", used);
          const branch = (bid: string): LoopNode => ({ id: bid, kind: "agent", label: bid, agent: "", instructions: "", readOnly: true, group: id!, x: 0, y: 0 });
          return placeBranches({ ...g, nodes: [...g.nodes, { ...base, kind, join: "all" }, branch(a), branch(b)] });
        }
        const node: LoopNode = on ? { ...base, kind: "event", on, label: EVENTS[on].label, ...(on === "schedule" ? { every: DEFAULT_SCHEDULE } : {}), ...(isFileKind(on) ? { files: defaultFiles(on) } : {}) } : act ? { ...base, kind: "action", do: act, label: ACTIONS[act].label } : kind === "contracts" ? { ...base, kind, label: CONTRACTS_LABEL } : kind === "agent" ? { ...base, kind, agent: "", instructions: "" } : kind === "script" ? { ...base, kind, script: "" } : kind === "human" ? { ...base, kind, instructions: "" } : { ...base, kind: "end" };
        const start = !g.nodes.some((n) => n.id === g.start) && (kind === "agent" || kind === "script" || on || act) ? id : g.start;
        const first = g.nodes.find((n) => n.id === g.start);
        if (on && onlyStarts(on) && first) {
          // it can only start the flow: beside the start, leading where that one leads (or to it)
          const goes = first.kind === "event" ? g.edges.find((e) => e.from === first.id)?.to : first.id;
          const taken = new Set(flowStarts(g).map((n) => (g.layout === "LR" ? n.y : n.x)));
          let off = g.layout === "LR" ? first.y : first.x;
          while (taken.has(off) || off === (g.layout === "LR" ? first.y : first.x)) off += g.layout === "LR" ? CELL.h : CELL.w;
          const back = first.kind === "event" ? 0 : g.layout === "LR" ? CELL.w : CELL.h;
          const placed = { ...node, ...(g.layout === "LR" ? { x: first.x - back, y: back ? first.y : off } : { x: back ? first.x : off, y: first.y - back }) };
          return { ...g, start: first.kind === "event" ? g.start : node.id, nodes: [...g.nodes, placed], edges: goes && !isBranch(g, goes) ? [...g.edges, { id: freeId(g, "c"), from: node.id, to: goes, when: "always" as const }] : g.edges };
        }
        return { ...g, start, nodes: [...g.nodes, node] };
      });
      if (id) set({ selected: id, pane: "step" });
      return id;
    },
    addBranch: (group) => {
      let id: string | undefined;
      edit((g) => {
        if (g.nodes.find((n) => n.id === group)?.kind !== "parallel" || branchesOf(g, group).length >= GROUP_MAX) return undefined;
        id = freeId(g, "step");
        return placeBranches({ ...g, nodes: [...g.nodes, { id, kind: "agent", label: id, agent: "", instructions: "", readOnly: true, group, x: 0, y: 0 }] });
      });
      return id;
    },
    connect: (from, to, when) =>
      edit((g) => {
        const a = g.nodes.find((n) => n.id === from);
        // a group is connected, never a step inside it (P5)
        if (!a || a.kind === "end" || isBranch(g, from) || isBranch(g, to) || from === to || !g.nodes.some((n) => n.id === to) || g.edges.some((e) => e.from === from && e.to === to)) return undefined;
        const free = whensOf(a).filter((w) => !g.edges.some((e) => e.from === from && e.when === w));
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
      const { current, drafts } = get();
      if (g && !heldWords(current ? drafts[current] : undefined) && g.start === id && g.nodes.length > 1) {
        set({ notice: "Pick another start first (Start here), then remove this step." });
        return false;
      }
      // a group goes with its steps; a step leaves its group (which may then show P1)
      const gone = new Set([id, ...(g ? branchesOf(g, id).map((b) => b.id) : [])]);
      const ok = edit((x) => placeBranches({ ...x, start: gone.has(x.start) ? "" : x.start, nodes: x.nodes.filter((n) => !gone.has(n.id)), edges: x.edges.filter((e) => !gone.has(e.from) && !gone.has(e.to)) }));
      if (ok && gone.has(get().selected ?? "")) set({ selected: undefined });
      return ok;
    },
    setStart: (id) => edit((g) => (g.nodes.some((n) => n.id === id && (n.kind === "agent" || n.kind === "script" || n.kind === "event" || n.kind === "action")) && !isBranch(g, id) ? { ...g, start: id } : undefined)),
    patchStep: (id, patch) => edit((g) => ({ ...g, nodes: g.nodes.map((n) => (n.id === id ? (Object.fromEntries(Object.entries({ ...n, ...patch }).filter(([, v]) => v !== undefined)) as LoopNode) : n)) })),
    patchLoop: (patch) => edit((g) => Object.fromEntries(Object.entries({ ...g, ...patch }).filter(([, v]) => v !== undefined)) as unknown as LoopGraph),
    move: (id, x, y) => edit((g) => ({ ...g, nodes: g.nodes.map((n) => (n.id === id ? { ...n, x: Math.round(x), y: Math.round(y) } : n)) })),
    arrange: () => edit((g) => arrangeLoop(g)),
    setLayout: (layout) => edit((g) => arrangeLoop({ ...g, layout })),
    markSaved: (graph) => {
      const { current, drafts } = get();
      if (current && drafts[current]) set({ drafts: { ...drafts, [current]: { ...drafts[current]!, saved: graphKey(graph) } } });
    },
    saveDraft: async (save) => {
      const { current, drafts, saving } = get();
      const d = current ? drafts[current] : undefined;
      if (saving || !current || !d || !isUnsaved(d)) return undefined;
      const held = heldWords(d);
      if (held) return held;
      const graph = d.graph;
      set({ saving: true });
      try {
        const scope = d.scope ?? "project";
        const from = d.saved === undefined ? undefined : (d.savedScope ?? "project");
        try {
          await save(graph, d.saved === undefined, scope, from);
        } catch (e) {
          // saved once, but the file is gone (deleted outside the app): write it again as a new file
          if (!(e instanceof LoopFileError && e.status === 404 && d.saved !== undefined)) throw e;
          await save(graph, true, scope);
        }
        const now = get().drafts[current];
        if (now) {
          // a moved loop's draft is filed under its new place
          const root = get().open ?? current.slice(0, current.indexOf("\n"));
          const key = draftKey(root, graph.name, scope);
          const { [current]: _old, ...rest } = get().drafts;
          set({ drafts: { ...rest, [key]: { graph: now.graph, saved: graphKey(graph), scope: now.scope ?? scope, savedScope: scope, ...(now.drawn ? { drawn: { ...now.drawn, notes: [] } } : {}), ...(now.drawing !== undefined ? { drawing: now.drawing } : {}), ...(now.before ? { before: now.before } : {}) } }, ...(get().current === current ? { current: key } : {}) });
        }
        return scope !== (from ?? scope) ? `Saved in ${scope === "user" ? "~/.claude/loops" : ".claude/loops"}` : "Saved";
      } catch (e) {
        return e instanceof LoopFileError && e.status === 409 ? (/already exists/.test(e.message) ? e.message : `A flow named ${graph.name} already exists`) : `Couldn't save: ${(e as Error).message}`;
      } finally {
        set({ saving: false });
      }
    },
    putDrawn: (graph, drawn, at) => {
      const { drafts, current } = get();
      const key = at ?? current;
      const d = key ? drafts[key] : undefined;
      if (!key || !d) return false;
      const { drawing: _done, ...rest } = d;
      // a second change before the first was kept: both are undone together
      const from = d.before ?? d.graph;
      const fresh = !from.nodes.length;
      const same = !fresh && sameFlow(from, graph);
      const { before: _was, ...clean } = rest;
      set({ drafts: { ...drafts, [key]: same ? { ...clean, graph: from } : { ...clean, graph, drawn, ...(fresh ? {} : { before: from }) } }, ...(key === current ? { selected: undefined, pane: "step" as const, notice: undefined } : {}) });
      return !same;
    },
    setDrawing: (key, asked) => {
      const d = get().drafts[key];
      if (!d) return;
      const { drawing: _was, ...rest } = d;
      set({ drafts: { ...get().drafts, [key]: asked === undefined ? rest : { ...rest, drawing: asked } } });
    },
    keepChanges: () => {
      const { current, drafts } = get();
      const d = current ? drafts[current] : undefined;
      if (!current || !d?.before) return;
      const { before: _was, ...rest } = d;
      set({ drafts: { ...drafts, [current]: rest }, notice: undefined });
    },
    undoChanges: () => {
      const { current, drafts } = get();
      const d = current ? drafts[current] : undefined;
      if (!current || !d?.before) return;
      const { before, drawn: _drawn, ...rest } = d;
      set({ drafts: { ...drafts, [current]: { ...rest, graph: before } }, selected: undefined, notice: undefined });
    },
    forget: (root, name, scope) => {
      const key = draftKey(root, name, scope);
      if (!get().drafts[key]) return;
      const { [key]: _drop, ...rest } = get().drafts;
      set({ drafts: rest, ...(get().current === key ? { open: undefined, current: undefined } : {}) });
    },
  };
});
