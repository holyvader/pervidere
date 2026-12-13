import type { LoopEdge, LoopGraph, LoopNode, LoopWhen } from "@rae/schema";
import { plural } from "./text.ts";

/*
 * Loop graphs, pure (no React, no stores; test/loopGraph.test.ts): the engine that walks a graph one
 * step at a time (`graphStart` / `graphNext`), the verdict words, what each agent step is told
 * (`stepPrompt`), the checks run before a loop may start (`validateLoop`), the layered layout
 * (`arrangeLoop`) and the words the editor and the conversation use for steps and connections.
 */

/** A run ends after this many steps whatever the limits say (A4b). */
export const LOOP_STEPS_MAX = 50;
/** Rounds per step and a connection's limit: 1–10. */
export const LOOP_MAX = 10;
export const NODES_MAX = 30;
export const EDGES_MAX = 60;
export const LABEL_MAX = 60;
export const INSTRUCTIONS_MAX = 8000;
/** The previous agent's text a step gets (its end). */
export const PREV_TEXT_MAX = 8000;
export const LOG_LINES = 150;
export const ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const LOOP_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const VERDICT_WORD_RE = /^[A-Z][A-Z ]{0,23}$/;
// oxlint-disable-next-line no-control-regex -- deliberately matching control characters
const CONTROL = /[\0-\x1f\x7f]/;
// oxlint-disable-next-line no-control-regex -- control characters other than tab, newline and carriage return (the server's rule)
const INSTRUCTIONS_CONTROL = /[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/;
const AGENT_RE = /^[a-z0-9][a-z0-9:_-]{0,63}$/;

export type StepResult =
  | { kind: "agent"; ok: boolean; stopped?: boolean; verdict?: "pass" | "fail" }
  | { kind: "script"; code: number | null; stopped?: boolean }
  | { kind: "human"; approved: boolean; stopped?: boolean }
  | { kind: "stop" };
export interface RunState {
  at: string;
  visits: Record<string, number>;
  /** By edge id. */
  taken: Record<string, number>;
}
export type EndReason = "turn" | "no-route" | "failed-end" | "steps" | "limit";
export type RunAction =
  | { kind: "run"; node: string; visit: number; via?: string }
  /** `at`: the step that would have run (or the end reached); `from`: the step that just ran; `via`: the connection. */
  | { kind: "end"; phase: "passed" | "max" | "stopped"; at: string; from?: string; via?: string; reason?: EndReason };

const nodeOf = (g: LoopGraph, id: string) => g.nodes.find((n) => n.id === id);
const outOf = (g: LoopGraph, id: string) => g.edges.filter((e) => e.from === id);
const total = (s: RunState) => Object.values(s.visits).reduce((a, b) => a + b, 0);
/** Whether a step's connections depend on its verdict (and so its prompt asks for one). */
export const asksVerdict = (g: LoopGraph, id: string) => outOf(g, id).some((e) => e.when !== "always");
const isOpen = (e: LoopEdge, s: RunState) => e.max === undefined || (s.taken[e.id] ?? 0) < e.max;

/** The first step of a run. */
export function graphStart(g: LoopGraph): RunAction {
  const n = nodeOf(g, g.start);
  if (!n || n.kind === "end" || n.kind === "human") return { kind: "end", phase: "stopped", at: g.start, reason: "no-route" };
  return { kind: "run", node: n.id, visit: 1 };
}

/** The state after an action was taken (visits and the connection's count go up). */
export function advance(s: RunState, a: RunAction): RunState {
  if (a.kind !== "run") return s;
  return { at: a.node, visits: { ...s.visits, [a.node]: (s.visits[a.node] ?? 0) + 1 }, taken: a.via ? { ...s.taken, [a.via]: (s.taken[a.via] ?? 0) + 1 } : s.taken };
}

/** A step's outcome: what its connections are chosen by. "none" = an agent that finished without a verdict it needed none of. */
export function outcomeOf(g: LoopGraph, at: string, r: StepResult): "pass" | "fail" | "none" {
  if (r.kind === "script") return r.code === 0 ? "pass" : "fail";
  if (r.kind === "human") return r.approved ? "pass" : "fail";
  if (r.kind === "agent") {
    // a verdict counts only where one was asked for (a pass / fail connection): S2
    if (!asksVerdict(g, at)) return "none";
    return r.verdict ?? "fail";
  }
  return "none";
}

/** What the run does after the step at `s.at` ended with `r` (spec §7, rules 1–9). */
export function graphNext(g: LoopGraph, s: RunState, r: StepResult): RunAction {
  const from = s.at;
  if (r.kind === "stop" || r.stopped) return { kind: "end", phase: "stopped", at: from, from };
  if (r.kind === "agent" && !r.ok) return { kind: "end", phase: "stopped", at: from, from, reason: "turn" };
  const outcome = outcomeOf(g, from, r);
  const out = outOf(g, from);
  const matching = outcome === "none" ? undefined : out.find((e) => e.when === outcome);
  const always = out.find((e) => e.when === "always");
  const edge = [matching, always].find((e) => e && isOpen(e, s));
  if (!edge) {
    const used = matching ?? always;
    if (used) return { kind: "end", phase: "max", at: used.to, from, via: used.id, reason: "limit" };
    return outcome === "fail" ? { kind: "end", phase: "stopped", at: from, from, reason: "no-route" } : { kind: "end", phase: "passed", at: from, from };
  }
  const target = nodeOf(g, edge.to);
  if (target?.kind === "end") return outcome === "fail" ? { kind: "end", phase: "stopped", at: target.id, from, via: edge.id, reason: "failed-end" } : { kind: "end", phase: "passed", at: target.id, from, via: edge.id };
  if (total(s) >= LOOP_STEPS_MAX) return { kind: "end", phase: "max", at: edge.to, from, via: edge.id, reason: "steps" };
  if ((s.visits[edge.to] ?? 0) >= g.max) return { kind: "end", phase: "max", at: edge.to, from, via: edge.id };
  return { kind: "run", node: edge.to, visit: (s.visits[edge.to] ?? 0) + 1, via: edge.id };
}

/** How a run's end is said (the end divider). */
export function endText(g: LoopGraph, s: RunState, a: Extract<RunAction, { kind: "end" }>): string {
  const label = (id: string | undefined) => (id && nodeOf(g, id)?.label) || id || "";
  if (a.phase === "passed") return `Passed after ${total(s)} ${total(s) === 1 ? "step" : "steps"}`;
  if (a.reason === "steps") return `Stopped after ${LOOP_STEPS_MAX} steps`;
  if (a.reason === "limit") {
    const e = g.edges.find((x) => x.id === a.via);
    return `Stopped: "${label(e?.from)}" → "${label(e?.to)}" reached its limit of ${e?.max ?? 0}`;
  }
  if (a.phase === "max") return `Stopped at the maximum of ${plural(g.max, "round")} at "${label(a.at)}"`;
  if (a.reason === "failed-end") return `Loop ended at "${label(a.at)}" after "${label(a.from)}" failed`;
  if (a.reason === "no-route") return `Loop ended at "${label(a.at)}": it failed and no connection says what comes next`;
  if (a.reason === "turn") return "Loop stopped: Claude's turn didn't finish";
  return "Loop stopped";
}

// ── Verdicts ─────────────────────────────────────────────────────────────────────────────────────

export const DEFAULT_VERDICT = { pass: "DONE", fail: "CHANGES" };

/** The sentence that asks for a verdict; `verdictLine("DONE", "CHANGES")` is the Library's VERDICT_PROTOCOL byte for byte. */
export const verdictLine = (pass: string, fail: string) =>
  `End your reply with a verdict on its own line: \`VERDICT: ${pass}\` when the work is complete and correct, or \`VERDICT: ${fail}\` followed by a short list of what must change.`;
export const LOOP_VERDICT = verdictLine(DEFAULT_VERDICT.pass, DEFAULT_VERDICT.fail);

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The verdict in a reply: the last `VERDICT: <word>` of the step's two words wins (the longer tried first: NOT DONE is not DONE). */
export function verdictIn(text: string | undefined, words = DEFAULT_VERDICT): "pass" | "fail" | undefined {
  const alts = [words.pass, words.fail].sort((a, b) => b.length - a.length).map(escapeRe);
  const last = [...(text ?? "").matchAll(new RegExp(`(?:\\*\\*|__)?VERDICT:(?:\\*\\*|__)?\\s*(${alts.join("|")})(?![A-Za-z0-9_])`, "g"))].at(-1)?.[1];
  return last === words.pass ? "pass" : last === words.fail ? "fail" : undefined;
}

/** An agent step's verdict: read only when its prompt asked for one (S2), in its own words. */
export const stepVerdict = (g: LoopGraph, node: Extract<LoopNode, { kind: "agent" }>, text: string | undefined) => (asksVerdict(g, node.id) ? verdictIn(text, node.verdict) : undefined);

// ── What each agent step is sent ─────────────────────────────────────────────────────────────────

export type PrevOutcome = "passed" | "failed" | "finished" | "approved" | "asked for changes";
export interface PromptCtx {
  visit: number;
  task: string;
  /** Times each connection was taken so far. */
  taken: Record<string, number>;
  /** Answered checkpoints, in order. */
  notes: { at: string; approved: boolean; text: string }[];
  /** Files declared by the steps that ran (A29: one per file, first-written order, latest writer). */
  written: { file: string; by: string; round: number }[];
  /** The thread's changed files. */
  changed: string[];
  prev?: { label: string; kind: LoopNode["kind"]; outcome: PrevOutcome; text?: string; file?: string };
}

/** The file a step writes in a round. */
export const writesIn = (writes: string, round: number) => writes.replaceAll("{round}", String(round));
/** A29: the written-files list after `by` declared `file`. */
export function noteWritten(list: PromptCtx["written"], file: string, by: string, round: number): PromptCtx["written"] {
  return list.some((w) => w.file === file) ? list.map((w) => (w.file === file ? { file, by, round } : w)) : [...list, { file, by, round }];
}
/** Whether every limited connection out of a step is used up (its last allowed round). */
export function lastRound(g: LoopGraph, id: string, taken: Record<string, number>): boolean {
  const limited = outOf(g, id).filter((e) => e.max !== undefined);
  return limited.length > 0 && limited.every((e) => (taken[e.id] ?? 0) >= e.max!);
}
const tailLines = (log: string, n: number) => log.replace(/\n$/, "").split("\n").slice(-n).join("\n");

/** The prompt of an agent step (spec §7): blocks only when they have content. */
export function stepPrompt(g: LoopGraph, node: Extract<LoopNode, { kind: "agent" }>, ctx: PromptCtx): string {
  const blocks: string[] = [];
  blocks.push(`Round ${ctx.visit} of ${g.max} · step "${node.label}" of the loop "${g.name}".${lastRound(g, node.id, ctx.taken) ? "\nThis is the last allowed round for this step." : ""}`);
  if (node.instructions.trim()) blocks.push(node.instructions.trim());
  blocks.push(`The task:\n${ctx.task}`);
  const notes = ctx.notes.filter((n) => n.text.trim());
  if (notes.length) blocks.push(`Owner feedback (highest precedence):\n${notes.map((n) => `- At "${n.at}" (${n.approved ? "approved" : "asked for changes"}): ${n.text}`).join("\n")}`);
  if (g.handoff) {
    const lines = [`Handoff folder: ${g.handoff}`];
    if (ctx.written.length) lines.push(`Files written there so far:\n${ctx.written.map((w) => `- ${w.file} (by "${w.by}", round ${w.round})`).join("\n")}`);
    if (node.writes) lines.push(`Write your result to ${g.handoff}/${writesIn(node.writes, ctx.visit)}.`);
    blocks.push(lines.join("\n"));
  }
  const handoff = g.handoff?.replace(/\/+$/, "");
  const changed = ctx.changed.filter((f) => !f.startsWith(".git/") && !(handoff && (f === handoff || f.startsWith(`${handoff}/`)))).slice(0, 50);
  if (ctx.prev && changed.length) blocks.push(`Files changed so far:\n${changed.map((f) => `- ${f}`).join("\n")}`);
  const p = ctx.prev;
  if (p) {
    const body = p.file && g.handoff ? `Its result is in ${g.handoff}/${p.file}.` : p.kind === "script" ? tailLines(p.text ?? "", LOG_LINES) : p.kind === "human" ? p.text?.trim() || "(no comment)" : (p.text ?? "").slice(-PREV_TEXT_MAX);
    blocks.push(`From the previous step, "${p.label}" (${p.outcome}):\n${body}`);
  }
  if (asksVerdict(g, node.id)) blocks.push(verdictLine((node.verdict ?? DEFAULT_VERDICT).pass, (node.verdict ?? DEFAULT_VERDICT).fail));
  return blocks.join("\n\n");
}

// ── Validation ───────────────────────────────────────────────────────────────────────────────────

export interface LoopProblem {
  level: "error" | "warning";
  node?: string;
  edge?: string;
  message: string;
}
/** What `validateLoop` checks roles and scripts against (undefined: not known yet, not checked). */
export interface LoopContext {
  agents?: readonly string[];
  scripts?: readonly string[];
}

/** The words a condition is said in, by the kind of step it leaves. */
export function whenWords(kind: LoopNode["kind"] | undefined, when: LoopWhen): string {
  if (when === "always") return "always";
  if (kind === "script") return when === "pass" ? "on pass" : "on fail";
  return when === "pass" ? "approves" : "asks for changes";
}

/** The handoff folder's own rule (A32, also the server's). */
export function handoffProblem(h: string): string | undefined {
  const segs = h.split("/");
  if (h.length > 200 || CONTROL.test(h) || h.startsWith("/") || segs.some((s) => !/^[A-Za-z0-9._-]+$/.test(s) || s === "." || s === "..")) return "handoff: a project-relative folder (letters, digits, . _ -, joined by /)";
  // Lower-cased: on a case-insensitive file system (macOS) .GIT is .git.
  const low = segs.map((s) => s.toLowerCase());
  if ([".git", ".claude", "node_modules"].includes(low[0]!) || low.includes(".git")) return "handoff: not inside .git, .claude or node_modules";
  return undefined;
}
export function verdictProblem(v: { pass: string; fail: string }): string | undefined {
  if (!v.pass || !v.fail) return "Verdict words: fill in both, or leave both empty.";
  if (![v.pass, v.fail].every((w) => VERDICT_WORD_RE.test(w) && !/ {2}| $/.test(w))) return "Verdict words: capital letters and spaces only.";
  if (v.pass === v.fail) return "Verdict words must differ.";
  return undefined;
}
const writesOk = (w: string) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(writesIn(w, 1));

/** Everything that keeps a loop from running (errors) and the one warning (a step the start never reaches). */
export function validateLoop(g: LoopGraph, ctx: LoopContext = {}): LoopProblem[] {
  const out: LoopProblem[] = [];
  const err = (message: string, node?: string, edge?: string) => out.push({ level: "error", message, ...(node ? { node } : {}), ...(edge ? { edge } : {}) });
  const start = nodeOf(g, g.start);
  if (!start) err("No start step. Pick one with Start here.");
  else if (start.kind === "end" || start.kind === "human") err("The start can't be an end or a checkpoint.", start.id);
  const seen = new Set<string>();
  for (const n of g.nodes) {
    if (seen.has(n.id)) err(`Two steps have the id "${n.id}".`, n.id);
    seen.add(n.id);
    if (!ID_RE.test(n.id)) err(`Step id "${n.id}": lowercase letters, digits and dashes.`, n.id);
    if (!n.label || n.label.length > LABEL_MAX || CONTROL.test(n.label)) err(`Name: one line, up to ${LABEL_MAX} characters.`, n.id);
    if (n.kind === "agent" || n.kind === "human") {
      if (n.instructions.length > INSTRUCTIONS_MAX) err("Instructions: up to 8,000 characters.", n.id);
      if (INSTRUCTIONS_CONTROL.test(n.instructions)) err("Instructions: no control characters other than tab and newline.", n.id);
    }
    if (n.kind === "agent") {
      if (n.agent && (!AGENT_RE.test(n.agent) || (ctx.agents && !ctx.agents.includes(n.agent)))) err(`Missing role "${n.agent}": it isn't in the Library.`, n.id);
      if (n.writes !== undefined) {
        if (!g.handoff) err("Writes file needs a handoff folder (set it on the loop).", n.id);
        else if (!writesOk(n.writes)) err("Writes file: a file name (letters, digits, . _ -), {round} allowed.", n.id);
        if (n.readOnly) err("A step that can't edit files can't write one.", n.id);
      }
      const vp = n.verdict && verdictProblem(n.verdict);
      if (vp) err(vp, n.id);
    }
    if (n.kind === "script") {
      if (!n.script || n.script.length > 200 || CONTROL.test(n.script)) err("Script: one line, up to 200 characters.", n.id);
      else if (ctx.scripts && !ctx.scripts.includes(n.script)) err(`Script "${n.script}" isn't in package.json.`, n.id);
    }
  }
  const pairs = new Set<string>();
  const edgeIds = new Set<string>();
  for (const e of g.edges) {
    if (edgeIds.has(e.id)) err(`Two connections have the id "${e.id}".`, e.from, e.id);
    edgeIds.add(e.id);
    const a = nodeOf(g, e.from);
    if (!a || !nodeOf(g, e.to)) err("A connection leads to a step that doesn't exist.", a?.id, e.id);
    else if (a.kind === "end") err("An end step can't lead anywhere.", a.id, e.id);
    if (e.from === e.to) err("A step can't connect to itself.", e.from, e.id);
    const key = `${e.from}\n${e.when}`;
    if (pairs.has(key)) err(`Two connections from "${a?.label ?? e.from}" are both "${whenWords(a?.kind, e.when)}".`, e.from, e.id);
    pairs.add(key);
    if (e.max !== undefined && (!Number.isInteger(e.max) || e.max < 1 || e.max > LOOP_MAX)) err("A connection's limit is 1 to 10.", e.from, e.id);
  }
  if (g.handoff !== undefined) {
    const hp = handoffProblem(g.handoff);
    if (hp) err(hp);
  }
  if (!Number.isInteger(g.max) || g.max < 1 || g.max > LOOP_MAX) err("Rounds per step: 1 to 10.");
  if (g.nodes.length > NODES_MAX) err(`At most ${NODES_MAX} steps.`);
  if (g.edges.length > EDGES_MAX) err(`At most ${EDGES_MAX} connections.`);
  if (start) {
    const reached = new Set([start.id]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const e of g.edges)
        if (reached.has(e.from) && !reached.has(e.to)) {
          reached.add(e.to);
          grew = true;
        }
    }
    for (const n of g.nodes) if (!reached.has(n.id)) out.push({ level: "warning", node: n.id, message: "Can't be reached from the start." });
  }
  return out;
}

// ── Layout and words ─────────────────────────────────────────────────────────────────────────────

export const CELL = { w: 220, h: 96 };

/** Layers from the start along the connections (columns for LR, rows for TB); steps the start never reaches go last. */
export function arrangeLoop(g: LoopGraph): LoopGraph {
  const layer = new Map<string, number>();
  const order: string[] = [];
  const queue = nodeOf(g, g.start) ? [g.start] : [];
  if (queue.length) layer.set(g.start, 0);
  while (queue.length) {
    const id = queue.shift()!;
    order.push(id);
    for (const e of outOf(g, id))
      if (!layer.has(e.to) && nodeOf(g, e.to)) {
        layer.set(e.to, layer.get(id)! + 1);
        queue.push(e.to);
      }
  }
  let next = layer.size ? Math.max(...layer.values()) + 1 : 0;
  for (const n of g.nodes)
    if (!layer.has(n.id)) {
      layer.set(n.id, next++);
      order.push(n.id);
    }
  const row = new Map<number, number>();
  const pos = new Map<string, { x: number; y: number }>();
  for (const id of order) {
    const l = layer.get(id)!;
    const i = row.get(l) ?? 0;
    row.set(l, i + 1);
    pos.set(id, g.layout === "LR" ? { x: l * CELL.w, y: i * CELL.h } : { x: i * CELL.w, y: l * CELL.h });
  }
  return { ...g, nodes: g.nodes.map((n) => ({ ...n, ...pos.get(n.id)! })) };
}

export const newLoop = (name: string): LoopGraph => ({ version: 1, name, max: 5, layout: "LR", start: "", nodes: [], edges: [] });
/** Steps = the nodes that are not end steps. */
export const stepsOf = (g: LoopGraph) => g.nodes.filter((n) => n.kind !== "end").length;

/** A step's second line on its card and in the step list. */
export function secondLine(n: LoopNode, model?: string): string {
  if (n.kind === "agent") return n.agent ? (model ? `${n.agent} · ${model}` : n.agent) : "Default";
  if (n.kind === "script") return n.script;
  if (n.kind === "human") return "Waits for you";
  return "End";
}

/** A connection's accessible name: `idea-review to inventor, asks for changes, at most 2 times`. */
export function edgeAria(g: LoopGraph, e: LoopEdge): string {
  const a = nodeOf(g, e.from);
  return `${a?.label ?? e.from} to ${nodeOf(g, e.to)?.label ?? e.to}, ${whenWords(a?.kind, e.when)}${e.max ? `, at most ${e.max} ${e.max === 1 ? "time" : "times"}` : ""}`;
}
/** A step's accessible name: `Step developer, role developer, start. Goes to reviewer always.` */
export function nodeAria(g: LoopGraph, n: LoopNode): string {
  const goes = outOf(g, n.id).map((e) => `${nodeOf(g, e.to)?.label ?? e.to} ${n.kind === "human" ? (e.when === "pass" ? "when approved" : e.when === "fail" ? "when changes are asked" : "always") : whenWords(n.kind, e.when)}`);
  const start = g.start === n.id ? ", start" : "";
  const head = n.kind === "agent" ? `Step ${n.label}, role ${n.agent || "Default"}${start}.` : n.kind === "script" ? `Check ${n.label}, script ${n.script}${start}.` : n.kind === "human" ? `Checkpoint ${n.label}, waits for you.` : `End ${n.label}.`;
  return goes.length ? `${head} Goes to ${goes.join(", ")}.` : head;
}

/** The armed loop graph's chip: what will run, with which mode, scripts, pauses and files (A19, A32). */
export function armedChip(g: LoopGraph, mode: string): string {
  const scripts = [...new Set(g.nodes.flatMap((n) => (n.kind === "script" ? [n.script] : [])))];
  const pauses = g.nodes.filter((n) => n.kind === "human").length;
  return [`Loop: ${g.name}`, plural(stepsOf(g), "step"), `max ${g.max}`, ...(mode === "ask" || mode === "plan" ? ["edits accepted"] : []), ...(scripts.length ? [`runs ${scripts.join(", ")}`] : []), ...(pauses ? [`pauses for you ×${pauses}`] : []), ...(g.handoff ? [`files in ${g.handoff}`] : [])].join(" · ");
}

/** The Library's Loops row chips: steps (the server's count) and checkpoints, when any. */
export function loopRowChips(g: LoopGraph, steps: number): string[] {
  const checks = g.nodes.filter((n) => n.kind === "human").length;
  return [plural(steps, "step"), ...(checks ? [plural(checks, "checkpoint")] : [])];
}
