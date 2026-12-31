import { type FlowActionKind, type FlowEventKind, flowStarts, isNotify, type LibraryScope, type LoopEdge, type LoopGraph, type LoopNode, type LoopWhen, onlyStarts } from "@pervidere/schema";
import { ACTIONS } from "./flowActionWords.ts";
import { EVENTS } from "./flowEvents.ts";
import { defaultFiles, isFileKind } from "./flowFiles.ts";
import { DEFAULT_SCHEDULE } from "./flowSchedule.ts";
import { create } from "zustand";
import { type FlowNote, sameFlow } from "./flowDraft.ts";
import { LoopFileError } from "./loopFiles.ts";
import { freeId, groupSteps, lineUp, placeBranches, removeSteps, ungroupSteps } from "./loopEdits.ts";
import { arrangeLoop, branchesOf, CARD, CELL, GROUP_MAX, groupOf, groupSize, LOOP_MAX, whenWords } from "./loopGraph.ts";
import { plural } from "./text.ts";

/*
 * The loop editor's state (components/loops/*): the open loop, one unsaved draft per loop and project
 * (closing the dialog or opening another loop keeps it, A2 / S4), what is selected (the only source of selection on the canvas,
 * A13), the edits and their undo. Pure enough to test without React (test/loopEditor.test.ts).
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
export type AddKind = Exclude<LoopNode["kind"], "event" | "action"> | /** It starts the flow. */ `start:${FlowEventKind}` | /** The flow waits for it. */ `event:${FlowEventKind}` | `do:${FlowActionKind}`;
/** A flow's edits to undo and redo, oldest first; `tag` and `at`: the last one, so that typing a word is one edit. */
interface History {
  past: LoopGraph[];
  next: LoopGraph[];
  tag?: string;
  at?: number;
}
const HISTORY_MAX = 100;
/** Edits of one thing within this long are one. */
const SAME_MS = 1000;

interface LoopEditorState {
  /** The dialog is open on this project's draft. */
  open?: string;
  /** The open draft's key (`draftKey`). */
  current?: string;
  /** By `draftKey(root, name)`. */
  drafts: Record<string, Draft>;
  /** A save is in flight: another is ignored (S5). */
  saving: boolean;
  /** The one selected step. */
  selected?: string;
  /** Several selected steps (then `selected` is none); one, when it was marked in the list to pick more. */
  several: readonly string[];
  /** The selected connection: open in the panel of the step it leaves. */
  edge?: string;
  /** By draft key. */
  history: Record<string, History>;
  pane: "step" | "role";
  /** A one-line notice in the dialog's title bar; `undo`: it is about an edit that can be undone. */
  notice?: string;
  noticeUndo?: boolean;
  /** Words for the line that asks an assistant for a change; `n` counts them, so the same words can come twice. */
  ask?: { text: string; n: number };
  /** `scope`: where the loop's file is (or, new, where it will be saved). */
  openLoop: (root: string, graph: LoopGraph, saved?: LoopGraph, scope?: LibraryScope) => void;
  /** Where the open loop is saved: the next Save writes (or moves) it there. */
  setScope: (scope: LibraryScope) => void;
  close: () => void;
  select: (id: string | undefined) => void;
  /** Selects these: none, one or several. */
  pick: (ids: readonly string[]) => void;
  /** Adds a step to what is selected, or takes it out; `mark`: a first one is only marked (the list stays). */
  toggle: (id: string, mark?: boolean) => void;
  /** Selects a connection, with the step it leaves. */
  openEdge: (id: string | undefined) => void;
  undo: () => void;
  redo: () => void;
  /** These run in parallel from now on: a new group, or the group among them. */
  group: (ids: readonly string[]) => boolean;
  ungroup: (id: string) => boolean;
  lineUp: (ids: readonly string[], row: boolean) => boolean;
  /** Puts words in the line that asks an assistant for a change. */
  askAbout: (ids: readonly string[]) => void;
  setPane: (pane: "step" | "role") => void;
  setNotice: (notice: string | undefined) => void;
  addStep: (kind: AddKind) => string | undefined;
  /** Adds a read-only branch to a parallel group (at most 4); its id. */
  addBranch: (group: string) => string | undefined;
  connect: (from: string, to: string, when?: LoopWhen) => boolean;
  setWhen: (edge: string, when: LoopWhen) => void;
  setLimit: (edge: string, max: number | undefined) => void;
  /** Leads a connection to another step. */
  setTo: (edge: string, to: string) => boolean;
  reverse: (edge: string) => boolean;
  removeConnection: (edge: string) => void;
  removeStep: (id: string) => boolean;
  removeSteps: (ids: readonly string[]) => boolean;
  setStart: (id: string) => void;
  patchStep: (id: string, patch: Partial<LoopNode>) => void;
  /** Changes several steps in one edit. */
  patchAll: (ids: readonly string[], patch: (n: LoopNode) => Partial<LoopNode>) => void;
  patchLoop: (patch: Partial<Pick<LoopGraph, "title" | "description" | "max" | "handoff" | "limit">>) => void;
  move: (id: string, x: number, y: number) => void;
  /** Several steps moved together: one edit. */
  moveAll: (to: readonly { id: string; x: number; y: number }[]) => void;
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
/** A flow often tells more than one thing: "Send notification 2", so its run and its plan tell them apart. */
const freeLabel = (g: LoopGraph, label: string): string => {
  const used = new Set(g.nodes.map((n) => n.label));
  let i = 1;
  while (used.has(i > 1 ? `${label} ${i}` : label)) i++;
  return i > 1 ? `${label} ${i}` : label;
};
/** The ways out a step can have: an event or a notification has no result, so just one. */
export const whensOf = (n: LoopNode | undefined): LoopWhen[] => (n?.kind === "event" || isNotify(n) ? ["always"] : WHENS);
/** The contracts step has nothing to edit, its name neither. */
export const CONTRACTS_LABEL = "Contracts";
const PREFIX: Record<Exclude<LoopNode["kind"], "event" | "action">, string> = { agent: "step", script: "check", human: "checkpoint", end: "end", parallel: "parallel", contracts: "contracts" };
const isBranch = (g: LoopGraph, id: string) => !!groupOf(g, id);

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
/** Every selected step. */
export const pickedIds = (s: Pick<LoopEditorState, "selected" | "several">): readonly string[] => (s.several.length ? s.several : s.selected ? [s.selected] : NONE);
const NONE: readonly string[] = [];
/** What is selected goes with the connection and the notice about something else. */
const only = (selected: string | undefined) => ({ selected, several: NONE, edge: undefined, pane: "step" as const });
const withoutKey = <T,>(o: Record<string, T>, key: string) => Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));

/** A step with a change in it; a field set to undefined goes. */
const patched = (n: LoopNode, patch: Partial<LoopNode>) => Object.fromEntries(Object.entries({ ...n, ...patch }).filter(([, v]) => v !== undefined)) as LoopNode;

/** Why a connection can't lead to a step, if it can't. */
export function targetProblem(g: LoopGraph, edgeId: string, to: string): string | undefined {
  const e = g.edges.find((x) => x.id === edgeId);
  const n = g.nodes.find((x) => x.id === to);
  if (!e || !n || isBranch(g, to) || e.from === to) return "It can't lead there";
  if (n.kind === "event" && onlyStarts(n.on)) return `${n.label} only starts a flow`;
  if (g.edges.some((x) => x.id !== e.id && x.from === e.from && x.to === to)) return "It leads there in another case";
  return undefined;
}

export const useLoopEditor = create<LoopEditorState>((set, get) => {
  /** The graph from before an edit, kept for Undo; edits with the same `tag` soon after each other are one. */
  const remember = (key: string, g: LoopGraph, tag?: string): Pick<LoopEditorState, "history"> => {
    const { history } = get();
    const h = history[key] ?? { past: [], next: [] };
    const now = Date.now();
    const same = tag !== undefined && h.tag === tag && now - (h.at ?? 0) < SAME_MS;
    return { history: { ...history, [key]: { past: same ? h.past : [...h.past, g].slice(-HISTORY_MAX), next: [], ...(tag === undefined ? {} : { tag, at: now }) } } };
  };
  /** Undo or redo: the graph from there; what was selected stays when it is still there. */
  const step = (back: boolean) => {
    const { current, drafts, history, selected, several } = get();
    const d = current ? drafts[current] : undefined;
    const h = current ? history[current] : undefined;
    if (!current || !d || !h) return;
    const held = heldWords(d);
    if (held) return set({ notice: held, noticeUndo: false });
    const to = back ? h.past.at(-1) : h.next[0];
    if (!to) return;
    const there = pickedIds({ selected, several }).filter((id) => to.nodes.some((n) => n.id === id));
    set({
      ...only(there.length === 1 ? there[0] : undefined),
      ...(there.length > 1 ? { several: there } : {}),
      drafts: { ...drafts, [current]: { ...d, graph: to } },
      history: { ...history, [current]: back ? { past: h.past.slice(0, -1), next: [d.graph, ...h.next] } : { past: [...h.past, d.graph], next: h.next.slice(1) } },
      notice: undefined,
      noticeUndo: false,
    });
  };
  /** Changes the open draft's graph. */
  const edit = (fn: (g: LoopGraph) => LoopGraph | undefined, tag?: string) => {
    const { current, drafts } = get();
    const d = current ? drafts[current] : undefined;
    if (!current || !d) return false;
    const held = heldWords(d);
    if (held) {
      set({ notice: held, noticeUndo: false });
      return false;
    }
    const next = fn(d.graph);
    if (!next) return false;
    // what was said about the edit before this one is over
    set({ ...remember(current, d.graph, tag), drafts: { ...drafts, [current]: { ...d, graph: next } }, ...(get().noticeUndo ? { notice: undefined, noticeUndo: false } : {}) });
    return true;
  };
  return {
    drafts: {},
    history: {},
    several: NONE,
    pane: "step",
    saving: false,
    openLoop: (root, graph, saved, scope = "project") => {
      const key = draftKey(root, graph.name, scope);
      const d = get().drafts[key];
      // the loop's unsaved draft comes back as it was (A2), whatever other loop was opened since (S4)
      const keep = d && (saved ? d.saved === graphKey(saved) : d.saved === undefined);
      const fresh: Draft = { graph, ...(saved ? { saved: graphKey(saved), savedScope: scope } : {}), scope };
      set({ open: root, current: key, ...only(undefined), notice: undefined, ask: undefined, ...(keep ? {} : { history: withoutKey(get().history, key) }), drafts: keep ? get().drafts : { ...get().drafts, [key]: fresh } });
    },
    setScope: (scope) => {
      const { current, drafts } = get();
      const d = current ? drafts[current] : undefined;
      if (current && d) set({ drafts: { ...drafts, [current]: { ...d, scope } } });
    },
    close: () => set({ open: undefined, current: undefined, pane: "step", notice: undefined }),
    select: (selected) => set(only(selected)),
    pick: (ids) => set({ ...only(ids.length === 1 ? ids[0] : undefined), ...(ids.length > 1 ? { several: ids } : {}) }),
    toggle: (id, mark) => {
      const was = pickedIds(get());
      const ids = was.includes(id) ? was.filter((x) => x !== id) : [...was, id];
      if (mark && ids.length === 1) set({ ...only(undefined), several: ids });
      else get().pick(ids);
    },
    openEdge: (id) => {
      const from = id && currentGraph(get())?.edges.find((e) => e.id === id)?.from;
      set(from ? { ...only(from), edge: id } : { edge: undefined });
    },
    undo: () => step(true),
    redo: () => step(false),
    group: (ids) => {
      let id: string | undefined;
      const ok = edit((g) => {
        const r = groupSteps(g, ids);
        id = r?.id;
        return r?.graph;
      });
      if (ok) set({ ...only(id), notice: `${plural(branchesOf(currentGraph(get())!, id!).length, "step")} run in parallel`, noticeUndo: true });
      return ok;
    },
    ungroup: (id) => {
      let ids: string[] = [];
      const ok = edit((g) => {
        const r = ungroupSteps(g, id);
        ids = r?.ids ?? [];
        return r?.graph;
      });
      if (ok) {
        get().pick(ids);
        set({ notice: "Ungrouped: the steps run one after another", noticeUndo: true });
      }
      return ok;
    },
    lineUp: (ids, row) => edit((g) => lineUp(g, ids, row)),
    askAbout: (ids) => {
      const names = ids.map((id) => currentGraph(get())?.nodes.find((n) => n.id === id)?.label).filter((n) => n !== undefined).map((n) => `"${n}"`);
      set({ ask: { text: `${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names.join("")}: `, n: (get().ask?.n ?? 0) + 1 } });
    },
    setPane: (pane) => set({ pane }),
    setNotice: (notice) => set({ notice, noticeUndo: false }),
    addStep: (kind) => {
      let id: string | undefined;
      edit((g) => {
        const starts = kind.startsWith("start:");
        const on = starts || kind.startsWith("event:") ? (kind.slice(6) as FlowEventKind) : undefined;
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
        const node: LoopNode = on ? { ...base, kind: "event", on, label: EVENTS[on].label, ...(on === "schedule" ? { every: DEFAULT_SCHEDULE } : {}), ...(isFileKind(on) ? { files: defaultFiles(on) } : {}) } : act === "notify" ? { ...base, kind: "action", do: act, label: freeLabel(g, ACTIONS[act].label), text: "", tone: "info" } : act ? { ...base, kind: "action", do: act, label: ACTIONS[act].label } : kind === "contracts" ? { ...base, kind, label: CONTRACTS_LABEL } : kind === "agent" ? { ...base, kind, agent: "", instructions: "" } : kind === "script" ? { ...base, kind, script: "" } : kind === "human" ? { ...base, kind, instructions: "" } : { ...base, kind: "end" };
        const start = !g.nodes.some((n) => n.id === g.start) && (kind === "agent" || kind === "script" || on || act) ? id : g.start;
        const first = g.nodes.find((n) => n.id === g.start);
        if (on && (starts || onlyStarts(on)) && first) {
          // it starts the flow: beside the start, leading where that one leads (or to it)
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
      if (id) set(only(id));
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
          return max ? { ...rest, max: Math.min(max, LOOP_MAX) } : rest;
        }),
      })),
    setTo: (id, to) => edit((g) => (targetProblem(g, id, to) ? undefined : { ...g, edges: g.edges.map((e) => (e.id === id ? { ...e, to } : e)) })),
    reverse: (id) => edit((g) => (reverseProblem(g, id) ? undefined : { ...g, edges: g.edges.map((e) => (e.id === id ? { ...e, from: e.to, to: e.from } : e)) })),
    removeConnection: (id) => edit((g) => ({ ...g, edges: g.edges.filter((e) => e.id !== id) })),
    removeStep: (id) => get().removeSteps([id]),
    removeSteps: (ids) => {
      let r: ReturnType<typeof removeSteps>;
      let start = false;
      const ok = edit((g) => {
        r = removeSteps(g, ids);
        start = !r;
        return r?.graph;
      });
      if (start) set({ notice: "Pick another start first (Start here), then remove this step.", noticeUndo: false });
      if (!ok || !r) return false;
      const { gone, said } = r;
      const left = pickedIds(get()).filter((id) => !gone.has(id));
      get().pick(left);
      set({ notice: said, noticeUndo: true });
      return true;
    },
    setStart: (id) => edit((g) => (g.nodes.some((n) => n.id === id && (n.kind === "agent" || n.kind === "script" || n.kind === "event" || n.kind === "action")) && !isBranch(g, id) ? { ...g, start: id } : undefined)),
    patchStep: (id, patch) => edit((g) => ({ ...g, nodes: g.nodes.map((n) => (n.id === id ? patched(n, patch) : n)) }), `step:${id}:${Object.keys(patch).join()}`),
    patchAll: (ids, patch) => edit((g) => ({ ...g, nodes: g.nodes.map((n) => (ids.includes(n.id) ? patched(n, patch(n)) : n)) })),
    patchLoop: (patch) => edit((g) => Object.fromEntries(Object.entries({ ...g, ...patch }).filter(([, v]) => v !== undefined)) as unknown as LoopGraph, `flow:${Object.keys(patch).join()}`),
    move: (id, x, y) => get().moveAll([{ id, x, y }]),
    moveAll: (to) => {
      const at = new Map(to.map((t) => [t.id, { x: Math.round(t.x), y: Math.round(t.y) }]));
      edit((g) => (g.nodes.some((n) => at.has(n.id) && (at.get(n.id)!.x !== n.x || at.get(n.id)!.y !== n.y)) ? { ...g, nodes: g.nodes.map((n) => (at.has(n.id) ? { ...n, ...at.get(n.id)! } : n)) } : undefined), `move:${[...at.keys()].join()}`);
    },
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
          const past = get().history[current];
          set({ ...(past ? { history: { ...withoutKey(get().history, current), [key]: past } } : {}), drafts: { ...rest, [key]: { graph: now.graph, saved: graphKey(graph), scope: now.scope ?? scope, savedScope: scope, ...(now.drawn ? { drawn: { ...now.drawn, notes: [] } } : {}), ...(now.drawing !== undefined ? { drawing: now.drawing } : {}), ...(now.before ? { before: now.before } : {}) } }, ...(get().current === current ? { current: key } : {}) });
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
      set({ drafts: { ...drafts, [key]: same ? { ...clean, graph: from } : { ...clean, graph, drawn, ...(fresh ? {} : { before: from }) } }, ...(key === current ? { ...only(undefined), notice: undefined } : {}), ...(fresh && !same ? remember(key, from) : {}) });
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
      // kept, it is an edit like any other: Undo takes it back
      set({ ...remember(current, d.before), drafts: { ...drafts, [current]: rest }, notice: undefined });
    },
    undoChanges: () => {
      const { current, drafts } = get();
      const d = current ? drafts[current] : undefined;
      if (!current || !d?.before) return;
      const { before, drawn: _drawn, ...rest } = d;
      set({ drafts: { ...drafts, [current]: { ...rest, graph: before } }, ...only(undefined), notice: undefined });
    },
    forget: (root, name, scope) => {
      const key = draftKey(root, name, scope);
      if (!get().drafts[key]) return;
      const { [key]: _drop, ...rest } = get().drafts;
      set({ drafts: rest, history: withoutKey(get().history, key), ...(get().current === key ? { open: undefined, current: undefined } : {}) });
    },
  };
});
