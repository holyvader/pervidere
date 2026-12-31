import { flowStarts, type LoopEdge, type LoopGraph, type LoopNode } from "@pervidere/schema";
import { branchesOf, branchPos, CARD, CELL, GROUP_MAX, groupOf, groupSize } from "./loopGraph.ts";
import { plural } from "./text.ts";

/*
 * What the flow editor does to several steps at once, pure (test/loopEdits.test.ts): group them so
 * they run in parallel, take a group apart, line them up, remove them. The store (loopEditor.ts)
 * applies these; the menus and the panel ask `groupCheck` whether, and if not why not.
 */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
type Agent = Extract<LoopNode, { kind: "agent" }>;
type Group = Extract<LoopNode, { kind: "parallel" }>;

export const END_CARD = { w: 112, h: 40 };
/** A step's size on the canvas. */
export const sizeOf = (g: LoopGraph, n: LoopNode) => (n.kind === "parallel" ? groupSize(branchesOf(g, n.id).length, g.layout) : n.kind === "end" ? END_CARD : CARD);
/** Where the steps outside groups, and the groups, are. */
export const rectsOf = (g: LoopGraph): Map<string, Rect> => new Map(g.nodes.filter((n) => !groupOf(g, n.id)).map((n) => [n.id, { x: n.x, y: n.y, ...sizeOf(g, n) }]));
/** A group's branches put back in their places inside the frame, by branch order (D4). */
export const placeBranches = (g: LoopGraph): LoopGraph => {
  const at = new Map<string, { x: number; y: number }>();
  for (const n of g.nodes) if (n.kind === "parallel") branchesOf(g, n.id).forEach((b, i) => at.set(b.id, branchPos(i, g.layout)));
  return { ...g, nodes: g.nodes.map((n) => (at.has(n.id) ? { ...n, ...at.get(n.id)! } : n)) };
};
/** A free id with this prefix. */
export const freeId = (g: LoopGraph, prefix: string, used = new Set([...g.nodes.map((n) => n.id), ...g.edges.map((e) => e.id)])) => {
  for (let i = 1; ; i++) if (!used.has(`${prefix}-${i}`)) return `${prefix}-${i}`;
};
const without = <T extends object>(o: T, ...keys: string[]) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k))) as T;

const ROOM = 24;
/** Steps the group's frame now covers move out of its way, further down (left to right) or to the right (top to bottom). */
function makeRoom(g: LoopGraph, id: string): LoopGraph {
  const rects = rectsOf(g);
  const lr = g.layout === "LR";
  const fixed = [rects.get(id)!];
  const at = new Map<string, Rect>();
  for (const [other, r] of [...rects].filter(([k]) => k !== id).sort(([, a], [, b]) => (lr ? a.y - b.y : a.x - b.x))) {
    let now = r;
    for (let hit; (hit = fixed.find((f) => now.x < f.x + f.w && f.x < now.x + now.w && now.y < f.y + f.h && f.y < now.y + now.h)); ) now = lr ? { ...now, y: hit.y + hit.h + ROOM } : { ...now, x: hit.x + hit.w + ROOM };
    // only what the frame pushes, and what that pushes, moves: steps that lay over each other before stay as they were
    if (now !== r) at.set(other, now);
    if (now !== r) fixed.push(now);
  }
  return at.size ? { ...g, nodes: g.nodes.map((n) => (at.has(n.id) ? { ...n, x: at.get(n.id)!.x, y: at.get(n.id)!.y } : n)) } : g;
}

const A_KIND: Record<LoopNode["kind"], string> = { agent: "a step", script: "a check", human: "a checkpoint", end: "an end", parallel: "a group", contracts: "a check", event: "an event", action: "something the app does" };
/** Whether steps can run in parallel together, or join the group among them; `why` says why not, or what changes. */
export interface GroupCheck {
  ok: boolean;
  label: string;
  why: string;
  into?: Group;
}
export function groupCheck(g: LoopGraph, ids: readonly string[]): GroupCheck {
  const ns = g.nodes.filter((n) => ids.includes(n.id));
  const groups = ns.filter((n): n is Group => n.kind === "parallel");
  const steps = ns.filter((n) => n.kind !== "parallel");
  const into = groups.length === 1 ? groups[0] : undefined;
  const label = into ? `Add to ${into.label}` : "Group in parallel";
  const no = (why: string): GroupCheck => ({ ok: false, label, why });
  if (ns.length < 2) return no("Select two or more steps");
  if (groups.length > 1) return no("Two groups can't become one");
  const odd = steps.find((n) => n.kind !== "agent");
  if (odd) return no(`Only agent steps run in parallel, and "${odd.label}" is ${A_KIND[odd.kind]}`);
  const agents = steps as Agent[];
  const inside = agents.find((n) => n.group);
  if (inside) return no(`"${inside.label}" is already in ${groupOf(g, inside.id)?.label ?? "a group"}`);
  const first = agents.find((n) => n.id === g.start);
  if (first) return no(`"${first.label}" is the start, and a group can't be: add a Start before it first`);
  if (agents.length + (into ? branchesOf(g, into.id).length : 0) > GROUP_MAX) return no(`At most ${GROUP_MAX} steps run in parallel`);
  const label2 = (id: string) => g.nodes.find((n) => n.id === id)?.label ?? id;
  const out = new Map<string, string>();
  const pairs = new Map<string, string>();
  for (const e of g.edges) {
    const [a, b] = [ids.includes(e.from), ids.includes(e.to)];
    if (a === b) continue;
    if (a && (out.get(e.when) ?? e.to) !== e.to) return no("They lead to different steps in the same case");
    if (a) out.set(e.when, e.to);
    // the one connection that stays between the group and a step has one case
    const pair = a ? `>${e.to}` : `<${e.from}`;
    if ((pairs.get(pair) ?? e.when) !== e.when) return no(a ? `They lead to "${label2(e.to)}" in different cases` : `"${label2(e.from)}" leads to them in different cases`);
    pairs.set(pair, e.when);
  }
  const between = g.edges.filter((e) => ids.includes(e.from) && ids.includes(e.to)).length;
  const own = agents.filter((n) => !n.readOnly).length;
  const note = [between ? `removes the connection${between > 1 ? "s" : ""} between them` : "", own ? `${own === 1 ? "the step that edits gets its" : "steps that edit get their"} own copy of the project` : ""].filter(Boolean).join("; ");
  return { ok: true, label, why: note ? note[0]!.toUpperCase() + note.slice(1) : "They start together", ...(into ? { into } : {}) };
}

/** The steps as one group (or in the group among them): its connections are theirs, without those between them. */
export function groupSteps(g: LoopGraph, ids: readonly string[]): { graph: LoopGraph; id: string } | undefined {
  const can = groupCheck(g, ids);
  if (!can.ok) return undefined;
  const id = can.into?.id ?? freeId(g, "parallel");
  const steps = g.nodes.filter((n): n is Agent => n.kind === "agent" && ids.includes(n.id));
  const mine = new Set([...steps.map((n) => n.id), id]);
  const edges: LoopEdge[] = [];
  for (const e of g.edges) {
    if (mine.has(e.from) && mine.has(e.to)) continue;
    const next = { ...e, from: mine.has(e.from) ? id : e.from, to: mine.has(e.to) ? id : e.to };
    const same = edges.findIndex((x) => x.from === next.from && x.to === next.to);
    if (same < 0) edges.push(next);
    // two into one: the lower limit holds
    else if (next.max !== undefined) edges[same] = { ...edges[same]!, max: Math.min(edges[same]!.max ?? next.max, next.max) };
  }
  const moved = steps.map((n): Agent => ({ ...n, group: id, ...(n.readOnly ? {} : { tree: true }) }));
  const lr = g.layout === "LR";
  const [x, y] = [Math.min(...steps.map((n) => n.x)), Math.min(...steps.map((n) => n.y))];
  const size = groupSize(steps.length, g.layout);
  // the frame's middle where the first step's was, so the line through it stays straight
  const frame: Group = { id, kind: "parallel", label: id, join: "all", x: lr ? x : Math.round(x + (CARD.w - size.w) / 2), y: lr ? Math.round(y + (CARD.h - size.h) / 2) : y };
  // a new group stands in the list where its first step was
  const nodes = g.nodes.flatMap((n): LoopNode[] => (n.id === steps[0]!.id && !can.into ? [frame, ...moved] : steps.some((s) => s.id === n.id) ? [] : [n]));
  return { graph: makeRoom(placeBranches({ ...g, nodes: can.into ? [...nodes, ...moved] : nodes, edges }), id), id };
}

/** A group taken apart: its steps one after another, the first where the group was led to, the last leading on. */
export function ungroupSteps(g: LoopGraph, id: string): { graph: LoopGraph; ids: string[] } | undefined {
  const group = g.nodes.find((n) => n.id === id);
  const steps = branchesOf(g, id);
  if (group?.kind !== "parallel" || !steps.length) return undefined;
  const lr = g.layout === "LR";
  const [first, last] = [steps[0]!.id, steps.at(-1)!.id];
  const used = new Set([...g.nodes.map((n) => n.id), ...g.edges.map((e) => e.id)]);
  const chain = steps.slice(1).map((n, i): LoopEdge => {
    const c = freeId(g, "c", used);
    used.add(c);
    return { id: c, from: steps[i]!.id, to: n.id, when: "always" };
  });
  return {
    graph: {
      ...g,
      nodes: g.nodes
        .filter((n) => n.id !== id)
        .map((n) => {
          const i = steps.findIndex((s) => s.id === n.id);
          return i < 0 ? n : { ...without(n, "group", "tree"), x: group.x + (lr ? 12 : i * (CARD.w + ROOM)), y: group.y + (lr ? 12 + i * (CARD.h + ROOM) : 12) };
        }),
      edges: [...g.edges.map((e) => ({ ...e, from: e.from === id ? last : e.from, to: e.to === id ? first : e.to })), ...chain],
    },
    ids: steps.map((n) => n.id),
  };
}

/** Steps in one row or column, in the order they are in, from the first one's corner; a step in a group moves with its group. */
export function lineUp(g: LoopGraph, ids: readonly string[], row: boolean): LoopGraph | undefined {
  const tops = [...new Set(ids.map((id) => groupOf(g, id)?.id ?? id))].map((id) => g.nodes.find((n) => n.id === id)).filter((n) => !!n);
  if (tops.length < 2) return undefined;
  const sized = tops.map((n) => ({ n, ...sizeOf(g, n) })).sort((a, b) => (row ? a.n.x - b.n.x || a.n.y - b.n.y : a.n.y - b.n.y || a.n.x - b.n.x));
  // the middles on one line, so the connections between them are straight
  const across = Math.max(...sized.map((s) => (row ? s.h : s.w)));
  const [x0, y0] = [Math.min(...tops.map((n) => n.x)), Math.min(...tops.map((n) => n.y))];
  const at = new Map<string, { x: number; y: number }>();
  let along = row ? x0 : y0;
  for (const s of sized) {
    const off = Math.round((across - (row ? s.h : s.w)) / 2);
    at.set(s.n.id, row ? { x: along, y: y0 + off } : { x: x0 + off, y: along });
    along += row ? s.w + CELL.w - CARD.w : s.h + CELL.h - CARD.h;
  }
  return { ...g, nodes: g.nodes.map((n) => (at.has(n.id) ? { ...n, ...at.get(n.id)! } : n)) };
}

/** The steps gone, a group with its own, and what connected them; `said`: how many of each. Undefined: the start would go and nothing can take its place. */
export function removeSteps(g: LoopGraph, ids: readonly string[]): { graph: LoopGraph; gone: Set<string>; said: string } | undefined {
  const gone = new Set(ids.flatMap((id) => [id, ...branchesOf(g, id).map((b) => b.id)]));
  const nodes = g.nodes.filter((n) => !gone.has(n.id));
  // another event that starts the flow takes the start's place
  const start = gone.has(g.start) ? (flowStarts(g).find((n) => !gone.has(n.id))?.id ?? "") : g.start;
  if (gone.has(g.start) && !start && nodes.length) return undefined;
  const edges = g.edges.filter((e) => !gone.has(e.from) && !gone.has(e.to));
  const steps = g.nodes.filter((n) => gone.has(n.id) && n.kind !== "parallel").length;
  const cut = g.edges.length - edges.length;
  return { graph: placeBranches({ ...g, start, nodes, edges }), gone, said: `Removed ${plural(steps, "step")}${cut ? ` and ${plural(cut, "connection")}` : ""}` };
}

/** The steps in the order a run goes through them: the starts, then along the connections; what nothing leads to by its place, the ends last; a group's steps right after it. */
export function runOrder(g: LoopGraph): LoopNode[] {
  const top = g.nodes.filter((n) => !groupOf(g, n.id));
  const lr = g.layout === "LR";
  const byPlace = [...top].sort((a, b) => (lr ? a.x - b.x || a.y - b.y : a.y - b.y || a.x - b.x));
  const seen = [...new Set([g.start, ...flowStarts(g).map((n) => n.id)])].filter((id) => top.some((n) => n.id === id));
  for (let i = 0; i < seen.length; i++) for (const e of g.edges) if (e.from === seen[i] && !seen.includes(e.to)) seen.push(e.to);
  const rank = (n: LoopNode) => (n.kind === "end" ? 2 : seen.includes(n.id) ? 0 : 1);
  return byPlace
    .map((n, i) => ({ n, i }))
    .sort((a, b) => rank(a.n) - rank(b.n) || (rank(a.n) === 0 ? seen.indexOf(a.n.id) - seen.indexOf(b.n.id) : a.i - b.i))
    .flatMap(({ n }): LoopNode[] => (n.kind === "parallel" ? [n, ...branchesOf(g, n.id)] : [n]));
}

/** What an agent step may do with the project's files. `writes`: only its own file, and only in a group. */
export type Access = "read" | "writes" | "edit";
export const accessOf = (n: Agent): Access => (n.readOnly ? "read" : n.group && !n.tree ? "writes" : "edit");
/** The change that gives a step this access; in a group editing means its own copy. */
export const accessPatch = (n: Agent, v: Access): Partial<Agent> => (v === "read" ? { readOnly: true, writes: undefined, tree: undefined } : v === "writes" ? { readOnly: undefined, tree: undefined, writes: n.writes ?? `review-${n.id}.md` } : { readOnly: undefined, tree: n.group ? true : undefined });
