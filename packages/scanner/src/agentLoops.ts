import { NOT_JSON, appSent, flowNeeds, inFlow, youGave } from "@pervidere/schema/say";
import { closeSync, constants as fsc, fstatSync, lstatSync, openSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { FILE_EVENT_KINDS, FLOW_TONES, type FlowActionKind, type FlowEventKind, type FlowGitAction, type FlowSchedule, flowStarts, type FlowTone, isNotify, type LoopEdge, type LoopGraph, type LoopList, type LoopNode, needsVersion10, NOTIFY_MAX, onlyStarts, TITLE_MAX } from "@pervidere/schema";
import { type Answer, claudeDir, ENTRY_NAME, folders, isScope, kindAt, NAME_RE, projectRoot, publish, type Scope, scopeLabel } from "./agentLibrary.ts";
import { parseFlowFiles } from "./flowFileRules.ts";

/*
 * Loop graphs saved in the project (`.claude/loops/<name>.json`) or for the user in every project
 * (`~/.claude/loops/<name>.json`, `scope: "user"`): the viewer's loop editor lists, saves
 * and deletes them through /api/agent/loops*, which both servers route here (`loopsRequest`). The
 * server checks every field (`parseLoop`), writes its own canonical JSON (never the request's bytes)
 * through the Library's temp-file + link / rename (`publish`), and walks `.claude/loops` one level at
 * a time refusing links. Reading opens each file with O_NOFOLLOW and checks it is a regular file.
 */

/** A save or delete body is read up to this (413 above it, on both servers). */
export const LOOPS_BODY_MAX = 128 * 1024;
/** Loop files bigger than this (in bytes) are listed as invalid (and never written). */
export const LOOP_FILE_MAX = 64 * 1024;
export const LOOPS_LIST_MAX = 100;
const PARTS = ["loops"];

export interface LoopsContext {
  /** Whether a real path is an indexed project root: writes elsewhere are refused (400). Unset: not checked. */
  knownRoot?: (root: string) => boolean;
  /** The user's home (tests): user loops are in its `.claude/loops`. */
  home?: string;
}

/** A scope's loops folder (created with `make`), or why not. */
function loopsDir(root: string, scope: Scope, home: string, make: boolean): string | Answer {
  const base = claudeDir(root, scope, home, make);
  return typeof base === "string" ? folders(base, PARTS, make) : base;
}

const fail = (status: number, error: string): Answer => ({ status, body: { error } });
// oxlint-disable-next-line no-control-regex -- deliberately matching control characters
const CONTROL = /[\0-\x1f\x7f]/;
// oxlint-disable-next-line no-control-regex -- control characters other than tab, newline and carriage return
const INSTRUCTIONS_CONTROL = /[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/;
/** The events a version 5 file can hold; the others came with 6. */
const EVENTS_V5: readonly FlowEventKind[] = ["commit", "push", "request", "merged"];
const EVENT_KINDS: readonly FlowEventKind[] = [...EVENTS_V5, "ciFailed", "feedback", "reviewAsked", "mainMoved", "testsFailed", "contractBroken", "appError", "ticket", "schedule", "manual", ...FILE_EVENT_KINDS];
const ACTION_KINDS: readonly FlowActionKind[] = ["commit", "push", "request", "notify"];
const ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const WORD_RE = /^[A-Z][A-Z ]{0,23}$/;
const WRITES_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const line = (v: unknown, max: number, empty = false): v is string => typeof v === "string" && v.length <= max && (empty || v.length > 0) && !CONTROL.test(v);
const coord = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 100000;
const count = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Hours that divide the day, so the times are the same every day. */
const HOURS: readonly unknown[] = [1, 2, 3, 4, 6, 8, 12];
function parseSchedule(v: unknown): FlowSchedule | undefined {
  if (!isObj(v) || (v.missed !== undefined && v.missed !== "skip")) return undefined;
  const missed = v.missed === "skip" ? { missed: "skip" as const } : {};
  if (v.every === "hours") return HOURS.includes(v.hours) ? { every: "hours", hours: v.hours as 1, ...missed } : undefined;
  if (typeof v.at !== "string" || !TIME_RE.test(v.at)) return undefined;
  if (v.every === "day" || v.every === "weekdays") return { every: v.every, at: v.at, ...missed };
  return v.every === "week" && count(v.day, 0, 6) ? { every: "week", day: v.day, at: v.at, ...missed } : undefined;
}

/** A handoff folder's problem (also the viewer's, lib/loopGraph.ts `handoffProblem`). */
export function handoffProblem(h: string): string | undefined {
  const segs = h.split("/");
  if (h.length > 200 || CONTROL.test(h) || h.startsWith("/") || segs.some((s) => !/^[A-Za-z0-9._-]+$/.test(s) || s === "." || s === "..")) return inFlow("the handoff folder", "a folder inside the project (letters, digits, . _ -, joined by /)");
  // Lower-cased: on a case-insensitive file system (macOS) .GIT is .git.
  const low = segs.map((s) => s.toLowerCase());
  if ([".git", ".claude", "node_modules"].includes(low[0]!) || low.includes(".git")) return "The handoff folder can't be inside .git, .claude or node_modules. Pick another folder for it in the flow's editor.";
  return undefined;
}

function parseNode(v: unknown, i: number): LoopNode | string {
  const at = `nodes[${i}]`;
  if (!isObj(v)) return inFlow(`${at}`, `an object`);
  if (typeof v.id !== "string" || !ID_RE.test(v.id)) return inFlow(`${at}.id`, `lowercase letters, digits and dashes, up to 32`);
  if (!line(v.label, 60)) return inFlow(`${at}.label`, `one line, up to 60 characters`);
  if (!coord(v.x) || !coord(v.y)) return inFlow(`${at}.x / y`, `numbers up to 100000`);
  const { id, label } = v;
  const pos = { x: v.x, y: v.y };
  if (v.kind === "end" || v.kind === "contracts") return { id, kind: v.kind, label, ...pos };
  if (v.kind === "event" && v.on === "schedule") {
    const every = parseSchedule(v.every);
    return every ? { id, kind: "event", label, on: "schedule", every, ...pos } : `${at}.every: hours (1, 2, 3, 4, 6, 8 or 12), or day, weekdays or week (day 0 to 6) with at "HH:MM"`;
  }
  const fileKind = v.kind === "event" && FILE_EVENT_KINDS.find((k) => k === v.on);
  if (fileKind) {
    const files = parseFlowFiles(fileKind, v.files);
    return typeof files === "string" ? `${at}.files: ${files}` : { id, kind: "event", label, on: fileKind, files, ...pos };
  }
  if (v.kind === "event") return EVENT_KINDS.includes(v.on as FlowEventKind) ? { id, kind: "event", label, on: v.on as FlowEventKind, ...pos } : `${at}.on: ${EVENT_KINDS.join(", ")}`;
  if (v.kind === "action" && v.do === "notify") {
    // an empty text can be saved, like empty instructions: the editor says it's missing, and the flow won't run
    if (!line(v.text, NOTIFY_MAX, true)) return inFlow(`${at}.text`, `one line, up to ${NOTIFY_MAX} characters`);
    if (!FLOW_TONES.includes(v.tone as FlowTone)) return inFlow(`${at}.tone`, FLOW_TONES.join(", "));
    return { id, kind: "action", label, do: "notify", text: v.text, tone: v.tone as FlowTone, ...pos };
  }
  if (v.kind === "action") return ACTION_KINDS.includes(v.do as FlowActionKind) ? { id, kind: "action", label, do: v.do as FlowGitAction, ...pos } : `${at}.do: ${ACTION_KINDS.join(", ")}`;
  if (v.kind === "parallel") return v.join === "all" || v.join === "any" ? { id, kind: "parallel", label, join: v.join, ...pos } : `${at}.join: all or any`;
  if (v.kind === "script") return line(v.script, 200) ? { id, kind: "script", label, script: v.script, ...pos } : `${at}.script: one line, up to 200 characters`;
  if (typeof v.instructions !== "string" || v.instructions.length > 8000) return inFlow(`${at}.instructions`, `up to 8000 characters`);
  if (INSTRUCTIONS_CONTROL.test(v.instructions)) return inFlow(`${at}.instructions`, `free of control characters other than tab and newline`);
  if (v.kind === "human") return { id, kind: "human", label, instructions: v.instructions, ...pos };
  if (v.kind !== "agent") return inFlow(`${at}.kind`, `agent, script, human, contracts, event, action, parallel or end`);
  if (typeof v.agent !== "string" || (v.agent !== "" && !ENTRY_NAME.test(v.agent))) return inFlow(`${at}.agent`, `an agent's name or ""`);
  if (v.skill !== undefined && (typeof v.skill !== "string" || !ENTRY_NAME.test(v.skill))) return inFlow(`${at}.skill`, `a skill's name`);
  if (v.readOnly !== undefined && typeof v.readOnly !== "boolean") return inFlow(`${at}.readOnly`, `true or false`);
  if (v.fresh !== undefined && typeof v.fresh !== "boolean") return inFlow(`${at}.fresh`, `true or false`);
  let verdict: { pass: string; fail: string } | undefined;
  if (v.verdict !== undefined) {
    const w = v.verdict;
    const ok = (x: unknown): x is string => typeof x === "string" && WORD_RE.test(x) && !/ {2}| $/.test(x);
    if (!isObj(w) || !ok(w.pass) || !ok(w.fail) || w.pass === w.fail) return inFlow(`${at}.verdict`, `two different words in capital letters`);
    verdict = { pass: w.pass, fail: w.fail };
  }
  if (v.writes !== undefined && (typeof v.writes !== "string" || CONTROL.test(v.writes) || !WRITES_RE.test(v.writes.replaceAll("{round}", "1")))) return inFlow(`${at}.writes`, `a file name ({round} allowed)`);
  if (v.group !== undefined && (typeof v.group !== "string" || !ID_RE.test(v.group))) return inFlow(`${at}.group`, `a step id`);
  // a branch that edits its own copy: only `true`, only on a branch, never read only
  if (v.tree !== undefined && v.tree !== true) return inFlow(`${at}.tree`, `true`);
  if (v.tree && v.group === undefined) return inFlow(`${at}.tree`, `only a step inside a parallel group edits its own copy`);
  if (v.tree && v.readOnly) return inFlow(`${at}.tree`, `a read-only step can't edit its own copy`);
  return {
    id,
    kind: "agent",
    label,
    agent: v.agent,
    ...(typeof v.skill === "string" ? { skill: v.skill } : {}),
    instructions: v.instructions,
    ...(v.readOnly ? { readOnly: true } : {}),
    ...(v.fresh ? { fresh: true } : {}),
    ...(verdict ? { verdict } : {}),
    ...(typeof v.writes === "string" ? { writes: v.writes } : {}),
    ...(typeof v.group === "string" ? { group: v.group } : {}),
    ...(v.tree === true ? { tree: true as const } : {}),
    ...pos,
  };
}

function parseEdge(v: unknown, i: number, ids: Set<string>): LoopEdge | string {
  const at = `edges[${i}]`;
  if (!isObj(v)) return inFlow(`${at}`, `an object`);
  if (typeof v.id !== "string" || !ID_RE.test(v.id)) return inFlow(`${at}.id`, `lowercase letters, digits and dashes, up to 32`);
  if (typeof v.from !== "string" || !ids.has(v.from) || typeof v.to !== "string" || !ids.has(v.to)) return inFlow(`${at}: from and to`, "steps of the flow");
  if (v.when !== "always" && v.when !== "pass" && v.when !== "fail") return inFlow(`${at}.when`, `always, pass or fail`);
  if (v.max !== undefined && !count(v.max, 1, 10)) return inFlow(`${at}.max`, `a whole number from 1 to 10`);
  return { id: v.id, from: v.from, to: v.to, when: v.when, ...(v.max !== undefined ? { max: v.max as number } : {}) };
}

/** Checks a loop graph field by field (spec §6) and rebuilds it from the known fields only, or says what's wrong. */
export function parseLoop(v: unknown): LoopGraph | string {
  if (!isObj(v)) return inFlow("the flow", "an object");
  // an older build lists a version 2 file as invalid ("version: 1"), so a graph without a group stays version 1 (A9)
  if (v.version !== 1 && v.version !== 2 && v.version !== 3 && v.version !== 4 && v.version !== 5 && v.version !== 6 && v.version !== 7 && v.version !== 8 && v.version !== 9 && v.version !== 10 && v.version !== 11 && v.version !== 12) return typeof v.version === "number" && v.version > 12 ? "made by a newer version of the app" : "version: 1 to 12";
  if (typeof v.name !== "string" || !NAME_RE.test(v.name)) return inFlow("name", "lowercase letters, digits and dashes, starting with a letter or digit");
  if (v.title !== undefined && !line(v.title, TITLE_MAX, true)) return inFlow(`title`, `one line, up to ${TITLE_MAX} characters`);
  if (v.description !== undefined && !line(v.description, 200, true)) return inFlow("description", "one line, up to 200 characters");
  if (!count(v.max, 1, 10)) return inFlow("max", "a whole number from 1 to 10");
  if (v.layout !== "LR" && v.layout !== "TB") return inFlow("layout", "LR or TB");
  if (v.handoff !== undefined) {
    if (typeof v.handoff !== "string") return inFlow("handoff", "a folder");
    const hp = handoffProblem(v.handoff);
    if (hp) return hp;
  }
  if (v.limit !== undefined && !count(v.limit, 5, 480)) return inFlow("limit", "minutes, a whole number from 5 to 480");
  if (!Array.isArray(v.nodes) || v.nodes.length > 30) return "A flow can have up to 30 steps. Remove some steps, or split it into two flows.";
  if (!Array.isArray(v.edges) || v.edges.length > 60) return "A flow can have up to 60 lines between its steps. Remove some lines, or split it into two flows.";
  const nodes: LoopNode[] = [];
  for (const [i, raw] of v.nodes.entries()) {
    const n = parseNode(raw, i);
    if (typeof n === "string") return n;
    if (nodes.some((x) => x.id === n.id)) return `nodes[${i}].id: "${n.id}" is used twice`;
    nodes.push(n);
  }
  const ids = new Set(nodes.map((n) => n.id));
  const edges: LoopEdge[] = [];
  for (const [i, raw] of v.edges.entries()) {
    const e = parseEdge(raw, i, ids);
    if (typeof e === "string") return e;
    if (edges.some((x) => x.id === e.id)) return `edges[${i}].id: "${e.id}" is used twice`;
    edges.push(e);
  }
  if (typeof v.start !== "string" || (v.start !== "" && !ids.has(v.start))) return inFlow("the start", "one of the flow's steps");
  const grouped = groupProblem(nodes, edges, v.start);
  if (grouped) return grouped;
  if (v.version === 1 && nodes.some((n) => n.kind === "parallel" || (n.kind === "agent" && n.group))) return flowNeeds(2, "parallel groups");
  if (v.version < 3 && nodes.some((n) => n.kind === "agent" && n.tree)) return flowNeeds(3, "parallel steps that edit");
  if (v.version < 4 && nodes.some((n) => n.kind === "contracts")) return flowNeeds(4, "a contracts step");
  if (v.version < 5 && nodes.some((n) => n.kind === "event")) return flowNeeds(5, "an event step");
  if (v.version < 6 && nodes.some((n) => n.kind === "event" && !EVENTS_V5.includes(n.on))) return flowNeeds(6, "this event step");
  if (v.version < 7 && (v.limit !== undefined || nodes.some((n) => n.kind === "event" && n.on === "schedule"))) return flowNeeds(7, "a schedule or a time limit");
  if (v.version < 8 && nodes.some((n) => n.kind === "agent" && n.skill)) return flowNeeds(8, "a step with a skill");
  if (v.version < 9 && nodes.some((n) => n.kind === "event" && n.files)) return flowNeeds(9, "an event about files");
  if (v.version < 10 && nodes.some(needsVersion10)) return flowNeeds(10, "an event about the architecture");
  if (v.version < 11 && nodes.some((n) => n.kind === "event" && n.on === "manual")) return flowNeeds(11, "a manual start");
  if (v.version < 12 && nodes.some(isNotify)) return flowNeeds(12, "a notification");
  if (v.version < 5 && nodes.some((n) => n.kind === "action")) return flowNeeds(5, "an action step");
  if (nodes.some((n) => n.kind === "event" && onlyStarts(n.on) && edges.some((e) => e.to === n.id))) return "A schedule, a manual start or an event about files only starts a flow, so no line can lead to it. Remove the line that goes to it in the flow's editor.";
  if (nodes.some((n) => n.kind === "contracts" && n.id === v.start)) return "A flow can't start at its contracts step. Pick another step to start from in the flow's editor.";
  return {
    version: v.version,
    name: v.name,
    ...(typeof v.title === "string" && v.title.trim() && v.title.trim() !== v.name ? { title: v.title.trim() } : {}),
    ...(v.description ? { description: v.description as string } : {}),
    max: v.max,
    layout: v.layout,
    start: v.start,
    ...(v.handoff ? { handoff: v.handoff as string } : {}),
    ...(v.limit !== undefined ? { limit: v.limit as number } : {}),
    nodes,
    edges,
  };
}

/** Parallel groups' structure (the server's part of the rules; the viewer's validateLoop has the rest). */
function groupProblem(nodes: LoopNode[], edges: LoopEdge[], start: string): string | undefined {
  const branches = new Map<string, number>();
  for (const n of nodes) {
    if (n.kind !== "agent" || !n.group) continue;
    if (nodes.find((x) => x.id === n.group)?.kind !== "parallel") return `${n.id}.group: "${n.group}" isn't a parallel group`;
    branches.set(n.group, (branches.get(n.group) ?? 0) + 1);
  }
  if ([...branches.values()].some((c) => c > 4)) return "At most 4 steps run in parallel";
  const isBranch = (id: string) => nodes.some((n) => n.id === id && n.kind === "agent" && !!n.group);
  if (edges.some((e) => isBranch(e.from) || isBranch(e.to))) return "A line goes to a step inside a parallel group. Connect it to the group instead, in the flow's editor.";
  if (isBranch(start)) return "A flow can't start at a step inside a parallel group. Start it at the group instead, in the flow's editor.";
  return undefined;
}

/** The version a graph is saved as: 12 for a notification, 11 for a manual start, 10 for an event about the architecture, 9 for one about files, 8 when a step names a skill, 7 for a schedule, more than one start or a time limit, 6 for the newer events, 5 when it has an event or an action, 4 when it checks the contracts, 3 when a branch edits its own copy, 2 when it has a parallel group (A9). */
export const loopVersion = (g: Pick<LoopGraph, "nodes" | "edges" | "start" | "limit">): LoopGraph["version"] => (g.nodes.some(isNotify) ? 12 : g.nodes.some((n) => n.kind === "event" && n.on === "manual") ? 11 : g.nodes.some(needsVersion10) ? 10 : g.nodes.some((n) => n.kind === "event" && n.files) ? 9 : g.nodes.some((n) => n.kind === "agent" && n.skill) ? 8 : g.limit !== undefined || g.nodes.some((n) => n.kind === "event" && n.on === "schedule") || flowStarts(g).some((n) => n.id !== g.start) ? 7 : g.nodes.some((n) => n.kind === "event" && !EVENTS_V5.includes(n.on)) ? 6 : g.nodes.some((n) => n.kind === "event" || n.kind === "action") ? 5 : g.nodes.some((n) => n.kind === "contracts") ? 4 : g.nodes.some((n) => n.kind === "agent" && n.tree) ? 3 : g.nodes.some((n) => n.kind === "parallel") ? 2 : 1);

/** The file's text: canonical JSON (2-space, the fixed key order `parseLoop` builds), a final newline. */
export const loopText = (g: LoopGraph) => `${JSON.stringify(g, null, 2)}\n`;
/** Steps: branches count, groups and ends don't (A14). */
const stepsOf = (g: LoopGraph) => g.nodes.filter((n) => n.kind !== "end" && n.kind !== "parallel").length;

/** The project's loop files, then the user's (rule 8): links and names the app can't write are skipped; big files are listed as invalid. */
export function listLoops(path: string, home: string = homedir()): Answer {
  const root = projectRoot(path);
  if (typeof root !== "string") return root;
  const loops: LoopList["loops"] = [];
  const project = loopsDir(root, "project", home, false);
  if (typeof project !== "string" && project.status !== 404) return project;
  const user = loopsDir(root, "user", home, false);
  if (typeof project === "string" && readLoops(project, "project", loops)) return { status: 200, body: { loops, truncated: true } satisfies LoopList };
  // the project's own folder when the project is the home folder: listed once
  if (typeof user === "string" && user !== project && readLoops(user, "user", loops)) return { status: 200, body: { loops, truncated: true } satisfies LoopList };
  return { status: 200, body: { loops } satisfies LoopList };
}

/** Adds a folder's loops to `loops`; true when the list is full. */
function readLoops(dir: string, scope: Scope, loops: LoopList["loops"]): boolean {
  let all: string[];
  try {
    all = readdirSync(dir);
  } catch {
    return false;
  }
  const names = all
    .filter((f) => f.endsWith(".json") && NAME_RE.test(f.slice(0, -5)))
    .sort();
  for (const f of names) {
    if (loops.length >= LOOPS_LIST_MAX) return true;
    const name = f.slice(0, -5);
    const file = join(dir, f);
    let text: string;
    try {
      if (!lstatSync(file).isFile()) continue;
      const fd = openSync(file, fsc.O_RDONLY | fsc.O_NOFOLLOW);
      try {
        const st = fstatSync(fd);
        if (!st.isFile()) continue;
        // listed, never skipped: a file the user can't see would still refuse New loop with its name (409)
        if (st.size > LOOP_FILE_MAX) {
          loops.push({ name, scope, invalid: "larger than 64 KB" });
          continue;
        }
        text = readFileSync(fd, "utf8");
      } finally {
        closeSync(fd);
      }
    } catch {
      continue;
    }
    let graph: LoopGraph | string;
    try {
      graph = parseLoop(JSON.parse(text));
    } catch {
      graph = "not valid JSON";
    }
    if (typeof graph !== "string" && graph.name !== name) graph = `its name "${graph.name}" isn't the file's`;
    loops.push(typeof graph === "string" ? { name, scope, invalid: graph } : { name, scope, steps: stepsOf(graph), graph });
  }
  return false;
}

/** The project root a write goes to (rules 3, 4), or why not. */
function writeRoot(b: Record<string, unknown>, ctx: LoopsContext): string | Answer {
  if (typeof b.path !== "string" || !b.path) return fail(400, "path is required");
  const root = projectRoot(b.path);
  if (typeof root !== "string") return root;
  if (ctx.knownRoot && !ctx.knownRoot(root)) return fail(400, "Not an open project");
  return root;
}

/**
 * Saves a loop in its scope (rules 3–7): `create` never over an existing file (409); an edit of a
 * missing one is 404. An edit whose `from` differs from `scope` moves it: written in the new place as
 * a new file (409 when one is there), then the old file is removed.
 */
export function saveLoop(body: unknown, ctx: LoopsContext = {}): Answer {
  const b = isObj(body) ? body : {};
  const name = isObj(b.graph) ? b.graph.name : undefined;
  // the name first: nothing builds a path from anything else
  if (typeof name !== "string" || !NAME_RE.test(name)) return fail(400, youGave("The flow's name", "lowercase letters, digits and dashes, starting with a letter or digit"));
  if (typeof b.create !== "boolean") return fail(400, appSent("create", "true or false"));
  if (b.scope !== undefined && !isScope(b.scope)) return fail(400, appSent("scope", "project or user"));
  if (b.from !== undefined && !isScope(b.from)) return fail(400, appSent("from", "project or user"));
  if (b.create && b.from !== undefined) return fail(400, "from is only for an edit");
  const scope: Scope = isScope(b.scope) ? b.scope : "project";
  const from: Scope = isScope(b.from) ? b.from : scope;
  const moving = !b.create && from !== scope;
  const home = ctx.home ?? homedir();
  const parsed = parseLoop(b.graph);
  if (typeof parsed === "string") return fail(400, parsed);
  const graph: LoopGraph = { ...parsed, version: loopVersion(parsed) };
  const text = loopText(graph);
  // bytes, as the list measures it (not UTF-16 units)
  if (Buffer.byteLength(text, "utf8") > LOOP_FILE_MAX) return fail(400, "The flow is larger than 64 KB");
  const root = writeRoot(b, ctx);
  if (typeof root !== "string") return root;
  let old: string | undefined;
  if (moving) {
    const od = loopsDir(root, from, home, false);
    if (typeof od !== "string") return od.status === 404 ? fail(404, "This flow no longer exists") : od;
    old = join(od, `${name}.json`);
    const ok = kindAt(old);
    if (ok === "missing") return fail(404, "This flow no longer exists");
    if (ok !== "file") return fail(400, "The file is a link or not a regular file: refused");
  }
  const fresh = b.create || moving;
  const dir = loopsDir(root, scope, home, fresh);
  if (typeof dir !== "string") return dir.status === 404 ? fail(404, "This flow no longer exists") : dir;
  const target = join(dir, `${name}.json`);
  const k = kindAt(target);
  const exists = `A flow named ${name} already exists${moving || scope === "user" ? ` in ${scopeLabel(scope)}` : ""}`;
  if (k === "other" || k === "dir") return fail(400, "The file is a link or not a regular file: refused");
  if (fresh && k !== "missing") return fail(409, exists);
  if (!fresh && k === "missing") return fail(404, "This flow no longer exists");
  try {
    const refused = publish(dir, target, text, fresh);
    if (refused) return refused.status === 409 ? fail(409, exists) : refused;
  } catch (e) {
    return fail(400, `Couldn't write ${name}.json: ${(e as Error).message}`);
  }
  if (old) {
    try {
      unlinkSync(old);
    } catch (e) {
      return { status: 200, body: { ok: true, file: target, warning: `Saved in ${scopeLabel(scope)}, but the old file stayed: ${(e as Error).message}` } };
    }
  }
  return { status: 200, body: { ok: true, file: target } };
}

/** Deletes one loop file (rule 9): a regular file only; the folder stays. */
export function deleteLoop(body: unknown, ctx: LoopsContext = {}): Answer {
  const b = isObj(body) ? body : {};
  if (typeof b.name !== "string" || !NAME_RE.test(b.name)) return fail(400, youGave("The flow's name", "lowercase letters, digits and dashes, starting with a letter or digit"));
  if (b.scope !== undefined && !isScope(b.scope)) return fail(400, appSent("scope", "project or user"));
  const root = writeRoot(b, ctx);
  if (typeof root !== "string") return root;
  const dir = loopsDir(root, isScope(b.scope) ? b.scope : "project", ctx.home ?? homedir(), false);
  if (typeof dir !== "string") return dir;
  const target = join(dir, `${b.name}.json`);
  const k = kindAt(target);
  if (k === "missing") return fail(404, "Not found");
  if (k !== "file") return fail(400, "The file is a link or not a regular file: refused");
  try {
    unlinkSync(target);
  } catch (e) {
    return fail(400, `Couldn't delete ${b.name}.json: ${(e as Error).message}`);
  }
  return { status: 200, body: { ok: true } };
}

/**
 * /api/agent/loops (GET ?path=), /loops/save and /loops/delete (POST, JSON): what both servers answer.
 * `sub` is the part after /loops; `body` the parsed JSON (undefined when it didn't parse).
 */
export function loopsRequest(sub: string, method: string | undefined, params: URLSearchParams, contentType: string, body: unknown, ctx: LoopsContext = {}): Answer {
  if (sub === "" || sub === "/") {
    if (method !== "GET") return fail(405, "GET only");
    const path = params.get("path");
    return path ? listLoops(path, ctx.home) : fail(400, "path is required");
  }
  if (sub !== "/save" && sub !== "/delete") return fail(404, "not found");
  if (method !== "POST") return fail(405, "POST only");
  if (!contentType.startsWith("application/json")) return fail(415, NOT_JSON);
  if (body === undefined) return fail(400, "Invalid JSON body");
  return sub === "/save" ? saveLoop(body, ctx) : deleteLoop(body, ctx);
}
