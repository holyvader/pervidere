import { FLOW_TONES, type FlowFiles, flowFilesProblem, type FlowSchedule, isNotify, type LoopEdge, type LoopGraph, type LoopNode, type LoopWhen, NOTIFY_MAX, TITLE_MAX } from "@pervidere/schema";
import { ACTION_KINDS, ACTIONS, TONE_WORDS } from "./flowActionWords.ts";
import { EVENT_KINDS, EVENTS } from "./flowEvents.ts";
import { filesLine, isAboutRules, isFileKind } from "./flowFiles.ts";
import { SCHEDULE_HOURS, scheduleWords } from "./flowSchedule.ts";
import { shownName } from "./shownName.ts";
import { arrangeLoop, branchesOf, branchPos, CARD, CELL, EDGES_MAX, groupOf, groupSize, ID_RE, INSTRUCTIONS_MAX, LABEL_MAX, LOOP_MAX, LOOP_NAME_RE, loopVersion, NODES_MAX, whenWords } from "./loopGraph.ts";

/*
 * A flow as an assistant writes it (scanner/src/flowDraft.ts tells it the format), made into the editor's
 * graph: known kinds and fields only, checked one by one, and what it can't set (places, a handoff folder,
 * a step's file, verdict words, its own copy) kept from the flow it changes. And what changed between two
 * graphs, in words. Pure: test/flowDraft.test.ts.
 */

/** The language of the block an assistant's answer holds a flow in (scanner/src/flowDraft.ts). */
export const FLOW_FENCE = "pervidere-flow";

/** Something the assistant decided because nobody said. */
export interface FlowNote {
  about: string;
  text: string;
  /** The step it is about. */
  step?: string;
}
export interface DrawnFlow {
  graph: LoopGraph;
  notes: FlowNote[];
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
// oxlint-disable-next-line no-control-regex -- deliberately matching control characters
const oneLine = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\0-\x1f\x7f]+/g, " ").trim().slice(0, max) : "");
// oxlint-disable-next-line no-control-regex -- control characters other than tab and newline
const words = (v: unknown) => (typeof v === "string" ? v.replace(/\r\n?/g, "\n").replace(/[\0-\x08\x0b-\x1f\x7f]/g, "") : "");
const whole = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;

function scheduleOf(v: unknown): FlowSchedule | undefined {
  if (!isObj(v)) return undefined;
  const missed = v.missed === "skip" ? { missed: "skip" as const } : {};
  if (v.every === "hours") {
    const hours = SCHEDULE_HOURS.find((h) => h === v.hours);
    return hours ? { every: "hours", hours, ...missed } : undefined;
  }
  if (typeof v.at !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v.at)) return undefined;
  if (v.every === "day" || v.every === "weekdays") return { every: v.every, at: v.at, ...missed };
  return v.every === "week" && whole(v.day, 0, 6) ? { every: "week", day: v.day, at: v.at, ...missed } : undefined;
}

/** One step, or what's wrong with it. */
function stepOf(v: unknown, i: number, was: (id: string) => LoopNode | undefined): LoopNode | string {
  const at = `Step ${i + 1}`;
  if (!isObj(v) || typeof v.id !== "string" || !ID_RE.test(v.id)) return `${at} has no usable id (lowercase letters, digits and dashes, up to 32).`;
  const { id } = v;
  const old = was(id);
  const base = { id, label: oneLine(v.label, LABEL_MAX) || id, x: old?.x ?? 0, y: old?.y ?? 0 };
  const who = `Step "${base.label}"`;
  switch (v.kind) {
    case "event": {
      const on = EVENT_KINDS.find((k) => k === v.on);
      if (!on) return `${who}: there is no event "${String(v.on)}".`;
      if (isFileKind(on)) {
        const f = (isObj(v.files) ? v.files : {}) as Partial<FlowFiles>;
        const bad = flowFilesProblem(on, f);
        return bad ? `${who}: ${bad}` : { ...base, kind: "event", on, label: EVENTS[on].label, files: { where: f.where!, after: f.after!, ...(on === "folderAdded" && f.uncovered === true ? { uncovered: true as const } : {}), ...(on === "fileOver" ? { measure: f.measure!, limit: f.limit! } : {}), ...(isAboutRules(on) && f.rules ? { rules: f.rules } : {}), ...(on === "importCycle" && f.folders === true ? { folders: true as const } : {}), ...(on === "packageAdded" && f.dev === true ? { dev: true as const } : {}) } };
      }
      if (on !== "schedule") return { ...base, kind: "event", on, label: EVENTS[on].label };
      const every = scheduleOf(v.every);
      return every ? { ...base, kind: "event", on, label: EVENTS.schedule.label, every } : `${who}: its times can't be read.`;
    }
    case "action": {
      const act = ACTION_KINDS.find((k) => k === v.do);
      if (act === "notify") return { ...base, kind: "action", do: act, text: oneLine(v.text, NOTIFY_MAX), tone: FLOW_TONES.find((t) => t === v.tone) ?? "info" };
      return act ? { ...base, kind: "action", do: act, label: ACTIONS[act].label } : `${who}: there is no action "${String(v.do)}".`;
    }
    case "contracts":
      return { ...base, kind: "contracts", label: "Contracts" };
    case "script":
      return { ...base, kind: "script", script: oneLine(v.script, 200) };
    case "human":
      return { ...base, kind: "human", instructions: words(v.instructions).slice(0, INSTRUCTIONS_MAX) };
    case "end":
      return { ...base, kind: "end" };
    case "parallel":
      return { ...base, kind: "parallel", join: v.join === "any" ? "any" : "all" };
    case "agent": {
      const instructions = words(v.instructions);
      if (instructions.length > INSTRUCTIONS_MAX) return `${who}: its instructions are over ${INSTRUCTIONS_MAX} characters.`;
      const kept = old?.kind === "agent" ? old : undefined;
      const group = typeof v.group === "string" ? v.group : undefined;
      // a branch that wrote a file or edited its own copy still does; any other is read only, as the app adds them
      const special = group !== undefined && kept?.group === group && (kept.writes !== undefined || kept.tree);
      return {
        ...base,
        kind: "agent",
        agent: oneLine(v.agent, 64),
        ...(oneLine(v.skill, 64) ? { skill: oneLine(v.skill, 64).replace(/^\//, "") } : {}),
        instructions,
        ...(group !== undefined ? (special ? {} : { readOnly: true }) : v.readOnly === true ? { readOnly: true } : {}),
        ...(v.fresh === true ? { fresh: true } : {}),
        ...(kept?.verdict ? { verdict: kept.verdict } : {}),
        ...(kept?.writes !== undefined && (special || (group === undefined && v.readOnly !== true)) ? { writes: kept.writes } : {}),
        ...(group !== undefined ? { group } : {}),
        ...(special && kept?.tree ? { tree: true as const } : {}),
      };
    }
    default:
      return `${who}: there is no kind of step "${String(v.kind)}".`;
  }
}

/** The JSON in an answer: all of it, or what is between its first and last brace (a fence, a sentence around it). */
export function flowJson(text: string): unknown {
  const a = text.indexOf("{");
  const b = text.lastIndexOf("}");
  if (a < 0 || b < a) return undefined;
  try {
    return JSON.parse(text.slice(a, b + 1));
  } catch {
    return undefined;
  }
}

/**
 * The flow an answer holds, or why it can't be used. `base`: the flow it changes; `name`: what it is called
 * whatever the answer says (the editor's open flow).
 */
export function drawnFlow(text: string, { base, name }: { base?: LoopGraph; name?: string } = {}): DrawnFlow | string {
  const v = flowJson(text);
  if (!isObj(v)) return "The answer holds no flow.";
  const called = name ?? (typeof v.name === "string" ? v.name : "");
  if (!LOOP_NAME_RE.test(called)) return "The flow has no usable name (lowercase letters, digits and dashes).";
  if (!Array.isArray(v.nodes) || !v.nodes.length) return "The flow has no steps.";
  if (v.nodes.length > NODES_MAX) return `The flow has more than ${NODES_MAX} steps.`;
  if (!Array.isArray(v.edges)) return "The flow has no list of connections.";
  if (v.edges.length > EDGES_MAX) return `The flow has more than ${EDGES_MAX} connections.`;
  const nodes: LoopNode[] = [];
  for (const [i, raw] of v.nodes.entries()) {
    const n = stepOf(raw, i, (id) => base?.nodes.find((x) => x.id === id));
    if (typeof n === "string") return n;
    if (nodes.some((x) => x.id === n.id)) return `Two steps have the id "${n.id}".`;
    nodes.push(n);
  }
  const ids = new Set(nodes.map((n) => n.id));
  for (const n of nodes) if (n.kind === "agent" && n.group !== undefined && nodes.find((x) => x.id === n.group)?.kind !== "parallel") return `Step "${n.label}" is in a group that isn't there.`;
  const branch = (id: string) => nodes.some((n) => n.id === id && n.kind === "agent" && n.group !== undefined);
  const edges: LoopEdge[] = [];
  const used = new Set([...ids, ...(base?.edges ?? []).map((e) => e.id)]);
  for (const [i, e] of v.edges.entries()) {
    if (!isObj(e) || typeof e.from !== "string" || typeof e.to !== "string" || !ids.has(e.from) || !ids.has(e.to)) return `Connection ${i + 1} leads from or to a step that isn't there.`;
    if (branch(e.from) || branch(e.to)) return `Connection ${i + 1} leads to a step inside a parallel group: connect the group.`;
    const { from, to } = e;
    const when: LoopWhen = isNotify(nodes.find((n) => n.id === from)) ? "always" : e.when === "pass" || e.when === "fail" ? e.when : "always";
    if (edges.some((x) => x.from === from && x.when === when)) return `Two connections from "${nodes.find((n) => n.id === from)!.label}" are taken at the same time.`;
    let id = base?.edges.find((x) => x.from === from && x.to === to && x.when === when)?.id;
    for (let k = 1; !id; k++) if (!used.has(`c-${k}`)) id = `c-${k}`;
    used.add(id);
    edges.push({ id, from, to, when, ...(whole(e.max, 1, LOOP_MAX) ? { max: e.max } : {}) });
  }
  const start = typeof v.start === "string" && ids.has(v.start) && !branch(v.start) ? v.start : (nodes.find((n) => n.kind === "event")?.id ?? nodes[0]!.id);
  const description = "description" in v ? oneLine(v.description, 200) : (base?.description ?? "");
  // the editor's open flow keeps the name the user gave it
  const title = name === undefined && "title" in v ? oneLine(v.title, TITLE_MAX) : base?.title;
  const graph: LoopGraph = {
    version: 1,
    name: called,
    ...(title && title !== called ? { title } : {}),
    ...(description ? { description } : {}),
    max: whole(v.max, 1, LOOP_MAX) ? v.max : (base?.max ?? 5),
    layout: base?.layout ?? "LR",
    start,
    ...(base?.handoff ? { handoff: base.handoff } : {}),
    ...(whole(v.limit, 5, 480) ? { limit: v.limit } : {}),
    nodes,
    edges,
  };
  const notes = (Array.isArray(v.notes) ? v.notes : [])
    .flatMap((n): FlowNote[] => {
      if (!isObj(n)) return [];
      const note = { about: oneLine(n.about, 80), text: oneLine(n.text, 300) };
      return note.text ? [{ ...note, ...(typeof n.step === "string" && ids.has(n.step) ? { step: n.step } : {}) }] : [];
    })
    .slice(0, 5);
  return { graph: placed({ ...graph, version: loopVersion(graph) }, base), notes };
}

/** Where the steps go: all laid out in a new flow; in a changed one the old stay where they are, and each new one goes after the step that leads to it, in the first free place. */
export function placed(g: LoopGraph, base?: LoopGraph): LoopGraph {
  const known = new Set(base?.nodes.map((n) => n.id));
  if (!g.nodes.some((n) => known.has(n.id))) return arrangeLoop(g);
  const lr = g.layout === "LR";
  const size = (n: LoopNode, of: LoopGraph) => (n.kind === "parallel" ? groupSize(branchesOf(of, n.id).length, g.layout) : CARD);
  const at = new Map(g.nodes.filter((n) => known.has(n.id)).map((n) => [n.id, { x: n.x, y: n.y }]));
  // what goes away still shows where it was until the change is kept
  const boxes = [...(base?.nodes ?? []).filter((n) => !groupOf(base!, n.id)).map((n) => ({ x: n.x, y: n.y, ...size(n, base!) }))];
  const gap = 16;
  const free = (p: { x: number; y: number }, s: { w: number; h: number }) => !boxes.some((b) => p.x < b.x + b.w + gap && b.x < p.x + s.w + gap && p.y < b.y + b.h + gap && b.y < p.y + s.h + gap);
  const put = (n: LoopNode, from?: LoopNode) => {
    const s = size(n, g);
    const a = from && at.get(from.id);
    const f = from ? size(from, g) : CARD;
    const p = a ? (lr ? { x: a.x + f.w + CELL.w - CARD.w, y: a.y } : { x: a.x, y: a.y + f.h + CELL.h - CARD.h }) : { x: 0, y: 0 };
    while (!free(p, s)) if (lr) p.y += CELL.h;
      else p.x += CELL.w;
    at.set(n.id, p);
    boxes.push({ ...p, ...s });
  };
  const todo = new Set(g.nodes.filter((n) => !at.has(n.id) && !groupOf(g, n.id)));
  while (todo.size) {
    const led = [...todo].flatMap((n) => g.edges.filter((e) => e.to === n.id && at.has(e.from)).map((e) => ({ n, from: g.nodes.find((x) => x.id === e.from)! })))[0];
    const n = led?.n ?? [...todo][0]!;
    put(n, led?.from);
    todo.delete(n);
  }
  const inside = new Map(g.nodes.filter((n) => n.kind === "parallel").flatMap((p) => branchesOf(g, p.id).map((b, i) => [b.id, branchPos(i, g.layout)] as const)));
  return { ...g, nodes: g.nodes.map((n) => ({ ...n, ...(inside.get(n.id) ?? at.get(n.id)) })) };
}

export type StepChange = "added" | "changed" | "removed";
export const CHANGE_WORD: Record<StepChange, string> = { added: "New", changed: "Changed", removed: "Removed" };
export interface FlowChange {
  kind: StepChange;
  /** The step; none: the flow itself, or a connection. */
  step?: string;
  title: string;
  /** What changed, a line each. */
  text: string[];
}

const bare = (n: LoopNode) => JSON.stringify(Object.entries(n).filter(([k]) => k !== "x" && k !== "y").sort(([a], [b]) => (a < b ? -1 : 1)));
const flag = (on: boolean | undefined, yes: string, no: string) => (on ? yes : no);

/** What a step's change is, in words. */
function stepWords(a: LoopNode, b: LoopNode): string[] {
  const out: string[] = [];
  if (a.kind !== b.kind) return ["Another kind of step"];
  if (a.label !== b.label) out.push(`${a.label} → ${b.label}`);
  if (a.kind === "event" && b.kind === "event") {
    if (a.on !== b.on) out.push(`${EVENTS[a.on].when} → ${EVENTS[b.on].when}`);
    else if (a.files && b.files) {
      if (filesLine(a.files, a.on) !== filesLine(b.files, b.on)) out.push(`${filesLine(a.files, a.on)} → ${filesLine(b.files, b.on)}`);
    } else if (a.every && b.every) {
      if (scheduleWords(a.every) !== scheduleWords(b.every)) out.push(`${scheduleWords(a.every)} → ${scheduleWords(b.every)}`);
      if (a.every.missed !== b.every.missed) out.push(flag(!!b.every.missed, "A missed time is skipped", "A missed time runs once"));
    }
  }
  if (a.kind === "script" && b.kind === "script" && a.script !== b.script) out.push(`${a.script || "no script"} → ${b.script || "no script"}`);
  if (a.kind === "human" && b.kind === "human" && a.instructions !== b.instructions) out.push("Another question");
  if (isNotify(a) && isNotify(b)) {
    if (a.text !== b.text) out.push("Another message");
    if (a.tone !== b.tone) out.push(`${TONE_WORDS[a.tone]} → ${TONE_WORDS[b.tone]}`);
  } else if (a.kind === "action" && b.kind === "action" && a.do !== b.do) out.push(`${ACTIONS[a.do].label} → ${ACTIONS[b.do].label}`);
  if (a.kind === "parallel" && b.kind === "parallel" && a.join !== b.join) out.push(b.join === "any" ? "Any approves" : "All approve");
  if (a.kind === "agent" && b.kind === "agent") {
    if (a.agent !== b.agent) out.push(`Role: ${a.agent || "Default"} → ${b.agent || "Default"}`);
    if (a.skill !== b.skill) out.push(`Skill: ${a.skill ?? "none"} → ${b.skill ?? "none"}`);
    if (a.instructions !== b.instructions) out.push(b.instructions ? "New instructions" : "No instructions");
    if (!!a.readOnly !== !!b.readOnly) out.push(flag(b.readOnly, "Read only", "Can edit files"));
    if (!!a.fresh !== !!b.fresh) out.push(flag(b.fresh, "Starts fresh each round", "Remembers its rounds"));
    if (a.group !== b.group) out.push(b.group ? "In a parallel group" : "Out of its group");
  }
  return out.length ? out : ["Its settings changed"];
}

/** What `b` changes in `a`: steps in the order of the flow, then connections between steps both have, then the flow's own settings. Places don't count. */
export function flowChanges(a: LoopGraph, b: LoopGraph): FlowChange[] {
  const out: FlowChange[] = [];
  const label = (g: LoopGraph, id: string) => g.nodes.find((n) => n.id === id)?.label ?? id;
  for (const n of b.nodes) {
    const old = a.nodes.find((x) => x.id === n.id);
    if (!old) {
      const lead = b.edges.find((e) => e.to === n.id);
      const grp = groupOf(b, n.id);
      out.push({ kind: "added", step: n.id, title: n.label, text: [grp ? `In ${grp.label}` : lead ? `After ${label(b, lead.from)}` : "At the start"] });
    } else if (bare(old) !== bare(n)) out.push({ kind: "changed", step: n.id, title: n.label, text: stepWords(old, n) });
  }
  for (const n of a.nodes) if (!b.nodes.some((x) => x.id === n.id)) out.push({ kind: "removed", step: n.id, title: n.label, text: ["No longer in the flow"] });
  // a new or a removed step says its connections itself
  const both = (id: string) => a.nodes.some((n) => n.id === id) && b.nodes.some((n) => n.id === id);
  const link = (g: LoopGraph, e: LoopEdge) => `${label(g, e.from)} → ${label(g, e.to)}, ${whenWords(g.nodes.find((n) => n.id === e.from)?.kind, e.when)}${e.max ? `, at most ${e.max}×` : ""}`;
  const same = (x: LoopEdge, y: LoopEdge) => x.from === y.from && x.to === y.to && x.when === y.when;
  const shown = (e: LoopEdge) => both(e.from) && both(e.to);
  const now = b.edges.filter((e) => shown(e) && !a.edges.some((x) => same(x, e))).map((e) => `New: ${link(b, e)}`);
  const limits = b.edges.filter((e) => shown(e) && a.edges.some((x) => same(x, e) && x.max !== e.max)).map((e) => link(b, e));
  const gone = a.edges.filter((e) => shown(e) && !b.edges.some((x) => same(x, e))).map((e) => `Gone: ${link(a, e)}`);
  if (now.length + limits.length + gone.length) out.push({ kind: "changed", title: "Connections", text: [...now, ...limits, ...gone] });
  const own: string[] = [];
  if (shownName(a) !== shownName(b)) own.push(`Name: ${shownName(a)} → ${shownName(b)}`);
  if (a.start !== b.start && both(a.start) && both(b.start)) own.push(`Starts at ${label(b, b.start)}`);
  if ((a.description ?? "") !== (b.description ?? "")) own.push("Another description");
  if (a.max !== b.max) own.push(`Rounds per step: ${a.max} → ${b.max}`);
  if (a.limit !== b.limit) own.push(b.limit ? `Stops after ${b.limit} minutes of work` : "The usual time limit");
  if (own.length) out.push({ kind: "changed", title: "The flow", text: own });
  return out;
}

/** Whether two graphs are the same flow, wherever its steps are drawn. */
export const sameFlow = (a: LoopGraph, b: LoopGraph) => flowChanges(a, b).length === 0;

/** The flow blocks in an answer (a ``` fence of `FLOW_FENCE`), as written. */
export function flowBlocks(text: string): string[] {
  return [...text.matchAll(/^[ \t]*```pervidere-flow[^\n]*\n([\s\S]*?)^[ \t]*```/gm)].map((m) => m[1]!);
}
