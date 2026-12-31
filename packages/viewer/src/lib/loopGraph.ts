import { inFlow } from "@pervidere/schema/say";
import { ACTIONS } from "./flowActionWords.ts";
import { EVENTS, whenWord } from "./flowEvents.ts";
import { filesLine, isFileKind } from "./flowFiles.ts";
import { scheduleWords } from "./flowSchedule.ts";
import { type FlowEventKind, flowFilesProblem, flowStarts, isNotify, NOTIFY_MAX, onlyStarts, type LoopEdge, type LoopGraph, type LoopNode, type LoopWhen, needsVersion10 } from "@pervidere/schema";
import { plural } from "./text.ts";

/*
 * Loop graphs, pure (no React, no stores; test/loopGraph.test.ts): the engine that walks a graph one
 * step at a time (`graphStart` / `graphNext`), the verdict words, what each agent step is told
 * (`stepPrompt`), the checks run before a loop may start (`validateLoop`), the layered layout
 * (`arrangeLoop`) and the words the editor and the conversation use for steps and connections.
 */

/** At most this many steps run in one parallel group. */
export const GROUP_MAX = 4;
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
  | { kind: "contracts"; held: boolean; stopped?: boolean }
  | { kind: "event"; stopped?: boolean }
  | { kind: "action"; ok: boolean; stopped?: boolean }
  | { kind: "notify"; stopped?: boolean }
  | { kind: "human"; approved: boolean; stopped?: boolean }
  /** A parallel group ended: each branch's result, in branch order. */
  | { kind: "parallel"; branches: { id: string; ok: boolean; stopped?: boolean; verdict?: "pass" | "fail" }[]; /** A writer's changes clashed at the merge (the first, in branch order): the group fails. */ conflict?: { id: string; with: string; files: number } }
  | { kind: "stop" };
export interface RunState {
  at: string;
  visits: Record<string, number>;
  /** By edge id. */
  taken: Record<string, number>;
  /** The steps that ran, in order, and the condition each was reached by. */
  trail?: { id: string; when?: LoopWhen; after?: string }[];
}
export type EndReason = "turn" | "no-route" | "failed-end" | "steps" | "limit" | "conflict";
export type RunAction =
  | { kind: "run"; node: string; visit: number; via?: string; /** A notification's: the step that failed before it. */ after?: string }
  /** `at`: the step that would have run (or the end reached); `from`: the step that just ran; `via`: the connection. */
  | { kind: "end"; phase: "passed" | "max" | "stopped"; at: string; from?: string; via?: string; reason?: EndReason; /** The parallel step whose turn didn't finish (reason "turn"), or whose changes clashed (reason "conflict"). */ branch?: string; /** Reason "conflict": with whom, in how many files. */ conflict?: { with: string; files: number } };

const nodeOf = (g: LoopGraph, id: string) => g.nodes.find((n) => n.id === id);
const outOf = (g: LoopGraph, id: string) => g.edges.filter((e) => e.from === id);
/** A parallel group's branches, in branch order (the order of the nodes). */
export const branchesOf = (g: LoopGraph, group: string) => g.nodes.filter((n): n is Extract<LoopNode, { kind: "agent" }> => n.kind === "agent" && n.group === group);
/** The group a step is a branch of. */
export const groupOf = (g: LoopGraph, id: string) => {
  const n = nodeOf(g, id);
  return n?.kind === "agent" && n.group ? nodeOf(g, n.group) : undefined;
};
/** Steps a run took (A14): branches count, groups don't (their visit is their branches'). */
export const stepsTaken = (g: LoopGraph, s: RunState) => Object.entries(s.visits).reduce((a, [id, v]) => a + (nodeOf(g, id)?.kind === "parallel" ? 0 : v), 0);
/** Whether a step's connections depend on its verdict (and so its prompt asks for one); a branch's are its group's. */
export const asksVerdict = (g: LoopGraph, id: string): boolean => {
  const at = groupOf(g, id)?.id ?? id;
  const out = outOf(g, at).filter((e) => e.when !== "always");
  if (!out.length) return false;
  // a group with writers and only a "fails" connection: that one is the merge's (a conflict), not a verdict
  if (nodeOf(g, at)?.kind === "parallel" && branchesOf(g, at).some((b) => b.tree) && out.every((e) => e.when === "fail")) return false;
  return true;
};
const isOpen = (e: LoopEdge, s: RunState) => e.max === undefined || (s.taken[e.id] ?? 0) < e.max;

/** The first step of a run. */
export function graphStart(g: LoopGraph): RunAction {
  const n = nodeOf(g, g.start);
  if (!n || n.kind === "end" || n.kind === "human" || n.kind === "contracts") return { kind: "end", phase: "stopped", at: g.start, reason: "no-route" };
  return { kind: "run", node: n.id, visit: 1 };
}

/** The state after an action was taken (visits and the connection's count go up; a group's branches are visited with it). */
export function advance(s: RunState, a: RunAction, g?: LoopGraph): RunState {
  if (a.kind !== "run") return s;
  const visits = { ...s.visits, [a.node]: (s.visits[a.node] ?? 0) + 1 };
  if (g && nodeOf(g, a.node)?.kind === "parallel") for (const b of branchesOf(g, a.node)) visits[b.id] = (visits[b.id] ?? 0) + 1;
  const when = g?.edges.find((e) => e.id === a.via)?.when;
  return { at: a.node, visits, taken: a.via ? { ...s.taken, [a.via]: (s.taken[a.via] ?? 0) + 1 } : s.taken, trail: [...(s.trail ?? []), { id: a.node, ...(when ? { when } : {}), ...(a.after ? { after: a.after } : {}) }] };
}

/**
 * Where the changes asked for at the checkpoint `s.at` go when it has no connection for them (IDE-124):
 * on to the step after it when findings led here (that step is the fix), else back to the last step that
 * edited, else on. Only ever to an assistant: a commit, a push or an end is never reached by asking for
 * changes. `{}`: nobody can make them. Undefined: the checkpoint's own connection says it.
 */
export function changesTo(g: LoopGraph, s: RunState): { to?: string; via?: string } | undefined {
  const out = outOf(g, s.at);
  if (nodeOf(g, s.at)?.kind !== "human" || out.some((e) => e.when !== "pass")) return undefined;
  const next = out.find((e) => ["agent", "parallel"].includes(nodeOf(g, e.to)?.kind ?? ""));
  const on = next && { to: next.to, via: next.id };
  const trail = s.trail ?? [];
  // a notification on the way here isn't what led here: what led to it is
  let led = trail.length - 1;
  while (led > 0 && isNotify(nodeOf(g, trail[led - 1]!.id))) led--;
  if (on && trail[led]?.when === "fail") return on;
  const edits = (id: string) => {
    const n = nodeOf(g, id);
    return n?.kind === "agent" ? !n.readOnly : n?.kind === "parallel" && branchesOf(g, id).some((b) => b.tree);
  };
  const back = trail.findLast((x) => edits(x.id));
  return back ? { to: back.id } : (on ?? {});
}

/** A step's outcome: what its connections are chosen by. "none" = an agent that finished without a verdict it needed none of. */
export function outcomeOf(g: LoopGraph, at: string, r: StepResult): "pass" | "fail" | "none" {
  if (r.kind === "script") return r.code === 0 ? "pass" : "fail";
  if (r.kind === "human") return r.approved ? "pass" : "fail";
  if (r.kind === "contracts") return r.held ? "pass" : "fail";
  if (r.kind === "action") return r.ok ? "pass" : "fail";
  if (r.kind === "agent") {
    // a verdict counts only where one was asked for (a pass / fail connection): S2
    if (!asksVerdict(g, at)) return "none";
    return r.verdict ?? "fail";
  }
  if (r.kind === "parallel") {
    // a merge conflict fails the group, verdicts or not (F3.7)
    if (r.conflict) return "fail";
    if (!asksVerdict(g, at)) return "none";
    // a missing verdict counts as fail
    const join = nodeOf(g, at)?.kind === "parallel" ? (nodeOf(g, at) as Extract<LoopNode, { kind: "parallel" }>).join : "all";
    const pass = (b: { verdict?: "pass" | "fail" }) => b.verdict === "pass";
    return (join === "any" ? r.branches.some(pass) : r.branches.length > 0 && r.branches.every(pass)) ? "pass" : "fail";
  }
  return "none";
}

/** What the run does after the step at `s.at` ended with `r` (spec §7, rules 1–9). */
export function graphNext(g: LoopGraph, s: RunState, r: StepResult): RunAction {
  const from = s.at;
  if (r.kind === "parallel") {
    // A5: a branch that failed (not one fail fast stopped) says why, before any stop it caused
    const broken = r.branches.find((b) => !b.ok && !b.stopped);
    if (broken) return { kind: "end", phase: "stopped", at: from, from, reason: "turn", branch: broken.id };
    if (r.branches.some((b) => b.stopped)) return { kind: "end", phase: "stopped", at: from, from };
    // a conflict with no step to resolve it: the clean work is in the project, the rest on its branch (Q2)
    if (r.conflict && !outOf(g, from).some((e) => e.when === "fail")) return { kind: "end", phase: "stopped", at: from, from, reason: "conflict", branch: r.conflict.id, conflict: { with: r.conflict.with, files: r.conflict.files } };
  } else if (r.kind === "stop" || r.stopped) return { kind: "end", phase: "stopped", at: from, from };
  if (r.kind === "agent" && !r.ok) return { kind: "end", phase: "stopped", at: from, from, reason: "turn" };
  const outcome = outcomeOf(g, from, r);
  // a notification has no result of its own: the failure it was told of is still how the run stands (IDE-213)
  const broke = outcome === "fail" ? from : r.kind === "notify" ? s.trail?.at(-1)?.after : undefined;
  const out = outOf(g, from);
  const matching = outcome === "none" ? undefined : out.find((e) => e.when === outcome);
  const always = out.find((e) => e.when === "always");
  const changes = r.kind === "human" && !r.approved ? changesTo(g, s) : undefined;
  const edge = [matching, always, out.find((e) => e.id === changes?.via)].find((e) => e && isOpen(e, s));
  const to = edge?.to ?? (changes?.via ? undefined : changes?.to);
  if (!to) {
    const used = matching ?? always ?? out.find((e) => e.id === changes?.via);
    if (used) return { kind: "end", phase: "max", at: used.to, from, via: used.id, reason: "limit" };
    if (broke && broke !== from) return { kind: "end", phase: "stopped", at: from, from: broke, reason: "failed-end" };
    return outcome === "fail" ? { kind: "end", phase: "stopped", at: from, from, reason: "no-route" } : { kind: "end", phase: "passed", at: from, from };
  }
  const target = nodeOf(g, to);
  const via = edge ? { via: edge.id } : {};
  if (target?.kind === "end") return broke ? { kind: "end", phase: "stopped", at: target.id, from: broke, ...via, reason: "failed-end" } : { kind: "end", phase: "passed", at: target.id, from, ...via };
  // the cap counts turns: a group's branches all run
  const cost = target?.kind === "parallel" ? branchesOf(g, target.id).length : 1;
  if (stepsTaken(g, s) + cost > LOOP_STEPS_MAX) return { kind: "end", phase: "max", at: to, from, ...via, reason: "steps" };
  if ((s.visits[to] ?? 0) >= g.max) return { kind: "end", phase: "max", at: to, from, ...via };
  return { kind: "run", node: to, visit: (s.visits[to] ?? 0) + 1, ...via, ...(broke && isNotify(target) ? { after: broke } : {}) };
}

/** How a run's end is said (the end divider). */
export function endText(g: LoopGraph, s: RunState, a: Extract<RunAction, { kind: "end" }>): string {
  const label = (id: string | undefined) => (id && nodeOf(g, id)?.label) || id || "";
  const n = stepsTaken(g, s);
  if (a.phase === "passed") return `Passed after ${n} ${n === 1 ? "step" : "steps"}`;
  if (a.reason === "steps") return `Stopped after ${LOOP_STEPS_MAX} steps`;
  if (a.reason === "limit") {
    const e = g.edges.find((x) => x.id === a.via);
    return `Stopped: "${label(e?.from)}" → "${label(e?.to)}" reached its limit of ${e?.max ?? 0}`;
  }
  if (a.phase === "max") return `Stopped at the maximum of ${plural(g.max, "round")} at "${label(a.at)}"`;
  if (a.reason === "failed-end") return `Flow ended at "${label(a.at)}" after "${label(a.from)}" failed`;
  if (a.reason === "no-route" && nodeOf(g, a.at)?.kind === "human") return `Flow ended at "${label(a.at)}": you asked for changes and no step before or after it can make them`;
  if (a.reason === "no-route" && nodeOf(g, a.at)?.kind === "action") return `Flow ended at "${label(a.at)}": it wasn't done, and no "if not" connection says what comes next`;
  if (a.reason === "no-route") return `Flow ended at "${label(a.at)}": it failed and no connection says what comes next`;
  if (a.reason === "conflict") return `Flow stopped: "${label(a.branch)}" conflicts with ${a.conflict?.with ?? "another step"} in ${plural(a.conflict?.files ?? 1, "file")}`;
  if (a.reason === "turn") return a.branch ? `Flow stopped: "${label(a.branch)}" didn't finish` : "Flow stopped: the assistant's turn didn't finish";
  return "Flow stopped";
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

/** What became of a writer's copy at the merge, as the next step is told (spec 3.8, A4). */
export interface PrevMerge {
  outcome: "merged" | "unchanged" | "conflict" | "kept" | "discarded" | "lost";
  files: number;
  conflicts?: string[];
  with?: string;
  branch?: string;
  /** The fork's base (12 characters): diff against it, never `...HEAD` (A4). */
  base?: string;
}
/** A writer's line for the next step. */
export function mergeLine(m: PrevMerge): string {
  if (m.outcome === "merged") return `merged (${plural(m.files, "file")}).`;
  if (m.outcome === "unchanged") return "no changes.";
  const where = m.branch ? `its work is on branch ${m.branch}: see git diff ${m.base ?? "<base>"} ${m.branch} (not ...HEAD: the branch starts from a snapshot of your uncommitted work), not in the project.` : "its work isn't in the project.";
  if (m.outcome === "conflict") return `conflicted in ${(m.conflicts ?? []).join(", ")} with ${m.with ?? "another step"}: ${where}`;
  return `not merged: ${where}`;
}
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
  prev?: PrevStep;
}
export interface PrevStep {
  label: string;
  kind: LoopNode["kind"];
  outcome: PrevOutcome;
  text?: string;
  file?: string;
  /** A group's branches, in branch order. */
  branches?: { label: string; outcome: PrevOutcome; text?: string; file?: string; /** A writer's merge (A4). */ merge?: PrevMerge }[];
  /** A checkpoint's: the result it asked about, which the next step needs as much as the answer. */
  about?: PrevStep;
}

/** The file a step writes in a round. */
export const writesIn = (writes: string, round: number) => writes.replaceAll("{round}", String(round));
/**
 * Whether two branches' `writes` reach one file in some round (both resolve with the same round; letter
 * case ignored, as macOS and Windows do). A round never passes the step cap, so checking those is exhaustive.
 */
export const writesCollide = (a: string, b: string) => {
  for (let r = 1; r <= LOOP_STEPS_MAX; r++) if (writesIn(a, r).toLowerCase() === writesIn(b, r).toLowerCase()) return true;
  return false;
};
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

/** What a step left for the next one. `title`: how it's called there. */
function resultBlock(g: LoopGraph, p: PrevStep, title: string): string {
  if (p.branches) {
    // a group: one line per branch, its file or the end of its reply (the text budget shared evenly)
    const share = Math.floor(PREV_TEXT_MAX / Math.max(1, p.branches.length));
    const lines = p.branches.map((b) => `- "${b.label}" (${b.outcome}): ${b.merge ? `${mergeLine(b.merge)} ` : ""}${b.file && g.handoff ? `Its result is in ${g.handoff}/${b.file}.` : (b.text ?? "").slice(-share)}`);
    return `${title}, "${p.label}" (parallel: ${p.outcome}):\n${lines.join("\n")}`;
  }
  const body = p.file && g.handoff ? `Its result is in ${g.handoff}/${p.file}.` : p.kind === "script" ? tailLines(p.text ?? "", LOG_LINES) : p.kind === "human" ? p.text?.trim() || "(no comment)" : p.kind === "contracts" ? (p.text ?? "").slice(0, PREV_TEXT_MAX) : (p.text ?? "").slice(-PREV_TEXT_MAX);
  return `${title}, "${p.label}" (${p.outcome}):\n${body}`;
}

/** The prompt of an agent step (spec §7): blocks only when they have content. */
export function stepPrompt(g: LoopGraph, node: Extract<LoopNode, { kind: "agent" }>, ctx: PromptCtx): string {
  const blocks: string[] = [];
  const group = groupOf(g, node.id);
  blocks.push(`Round ${ctx.visit} of ${g.max} · step "${node.label}" of the flow "${g.name}".${lastRound(g, group?.id ?? node.id, ctx.taken) ? "\nThis is the last allowed round for this step." : ""}`);
  if (group) {
    const others = branchesOf(g, group.id).filter((b) => b.id !== node.id).map((b) => `"${b.label}"`);
    const lines = [`You run in parallel with: ${others.join(", ")}. Don't wait for or read their results.`];
    if (node.tree) lines.push("You work in your own copy of the project (a git worktree on its own branch): edit files there with relative paths. When every step here has finished, your changes are merged into the project in step order.");
    else if (!node.readOnly && node.writes && g.handoff) lines.push(`Change no project file; write only in ${g.handoff}/${writesIn(node.writes, ctx.visit)}.`);
    blocks.push(lines.join("\n"));
  }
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
  if (p?.about) blocks.push(resultBlock(g, p.about, `What "${p.label}" was about`));
  if (p) blocks.push(resultBlock(g, p, "From the previous step"));
  if (asksVerdict(g, node.id)) blocks.push(verdictLine((node.verdict ?? DEFAULT_VERDICT).pass, (node.verdict ?? DEFAULT_VERDICT).fail));
  // at the very start: Claude Code reads a skill's name only there
  return `${node.skill ? `/${node.skill} ` : ""}${blocks.join("\n\n")}`;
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
  skills?: readonly string[];
  scripts?: readonly string[];
  /** Whether the project has contracts. */
  contracts?: boolean;
}

/** The words a condition is said in, by the kind of step it leaves. */
export function whenWords(kind: LoopNode["kind"] | undefined, when: LoopWhen): string {
  if (when === "always") return "always";
  if (kind === "script") return when === "pass" ? "on pass" : "on fail";
  if (kind === "contracts") return when === "pass" ? "if held" : "if broken";
  if (kind === "action") return when === "pass" ? "if done" : "if not";
  return when === "pass" ? "approves" : "asks for changes";
}

/** A connection's condition as the editor's panel says it: a sentence's start. `alone`: it is the only way out. */
export function caseWords(kind: LoopNode["kind"] | undefined, when: LoopWhen, alone = false): string {
  if (when === "always") return alone ? "Then" : "In any other case";
  const pass = when === "pass";
  if (kind === "script") return pass ? "If it passes" : "If it fails";
  if (kind === "contracts") return pass ? "If they hold" : "If one is broken";
  if (kind === "action") return pass ? "If it is done" : "If it is not done";
  if (kind === "human") return pass ? "If you approve" : "If you ask for changes";
  if (kind === "parallel") return pass ? "If they approve" : "If they ask for changes";
  return pass ? "If it approves" : "If it asks for changes";
}
/** The words on a connection's line: only what a condition or a limit says, nothing on a plain one. */
export function lineWords(kind: LoopNode["kind"] | undefined, e: Pick<LoopEdge, "when" | "max">): string {
  const when = e.when === "always" ? "" : kind === "human" && e.when === "pass" ? "you approve" : kind === "human" ? "you ask for changes" : whenWords(kind, e.when);
  return [when, e.max ? `up to ${e.max}×` : ""].filter(Boolean).join(" · ");
}

/** The handoff folder's own rule (A32, also the server's). */
export function handoffProblem(h: string): string | undefined {
  const segs = h.split("/");
  if (h.length > 200 || CONTROL.test(h) || h.startsWith("/") || segs.some((s) => !/^[A-Za-z0-9._-]+$/.test(s) || s === "." || s === "..")) return inFlow("the handoff folder", "a folder inside the project (letters, digits, . _ -, joined by /)");
  // Lower-cased: on a case-insensitive file system (macOS) .GIT is .git.
  const low = segs.map((s) => s.toLowerCase());
  if ([".git", ".claude", "node_modules"].includes(low[0]!) || low.includes(".git")) return "The handoff folder can't be inside .git, .claude or node_modules. Pick another folder for it in the flow's editor.";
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
  else if (start.kind === "contracts") err("The start can't be the contracts: nothing has changed yet.", start.id);
  else if (start.kind === "parallel" || (start.kind === "agent" && start.group)) err("The start can't be a parallel group or one of its steps.", start.id);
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
      if (n.skill !== undefined && (!AGENT_RE.test(n.skill) || (ctx.skills && !ctx.skills.includes(n.skill)))) err(`Missing skill "${n.skill}": it isn't in the Library.`, n.id);
      if (n.writes !== undefined) {
        if (!g.handoff) err("Writes file needs a handoff folder (set it on the flow).", n.id);
        else if (!writesOk(n.writes)) err("Writes file: a file name (letters, digits, . _ -), {round} allowed.", n.id);
        if (n.readOnly) err("A step that can't edit files can't write one.", n.id);
      }
      if (n.tree && n.group === undefined) err("Only a step inside a parallel group edits its own copy.", n.id);
      if (n.tree && n.readOnly) err("A read-only step can't edit its own copy.", n.id);
      const vp = n.verdict && verdictProblem(n.verdict);
      if (vp) err(vp, n.id);
      if (n.group !== undefined) {
        const grp = nodeOf(g, n.group);
        if (grp?.kind !== "parallel") err("This step names a group that doesn't exist.", n.id);
        else if (!n.readOnly && n.writes === undefined && !n.tree) err("A parallel step can't edit project files: make it read only, give it a file to write, or let it edit its own copy.", n.id);
        else if (n.writes !== undefined && branchesOf(g, n.group).some((b) => b.id !== n.id && b.writes !== undefined && writesCollide(b.writes, n.writes!))) err(`Two parallel steps write "${n.writes}".`, n.id);
      }
    }
    if (n.kind === "parallel") {
      const count = branchesOf(g, n.id).length;
      if (count < 2) err("A parallel group needs at least 2 steps.", n.id);
      else if (count > GROUP_MAX) err(`At most ${GROUP_MAX} steps run in parallel.`, n.id);
    }
    if (n.kind === "event" && outOf(g, n.id).some((e) => e.when !== "always")) err("An event has no result: use one connection, always.", n.id);
    if (isNotify(n)) {
      if (!n.text.trim()) err("Write what the notification says.", n.id);
      else if (n.text.length > NOTIFY_MAX || CONTROL.test(n.text)) err(`Message: one line, up to ${NOTIFY_MAX} characters.`, n.id);
      if (outOf(g, n.id).some((e) => e.when !== "always")) err("A notification has no result: use one connection, always.", n.id);
    }
    if (n.kind === "event" && onlyStarts(n.on) && g.edges.some((e) => e.to === n.id)) err(n.on === "schedule" ? "A schedule only starts a flow: nothing can lead to it." : "This event only starts a flow: nothing can lead to it.", n.id);
    if (n.kind === "event" && isFileKind(n.on)) {
      const bad = flowFilesProblem(n.on, n.files);
      if (bad) err(bad, n.id);
    }
    if (n.kind === "contracts" && ctx.contracts === false) err("This project has no contracts yet: a folder gets one in the Contracts view.", n.id);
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
    if (groupOf(g, e.from) || groupOf(g, e.to)) err("Connect the group, not a step inside it.", e.from, e.id);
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
    const reached = new Set([start.id, ...flowStarts(g).map((n) => n.id)]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const e of g.edges)
        if (reached.has(e.from) && !reached.has(e.to)) {
          reached.add(e.to);
          grew = true;
        }
    }
    // a branch is reached with its group
    for (const n of g.nodes) if (n.kind === "agent" && n.group && reached.has(n.group)) reached.add(n.id);
    for (const n of g.nodes) if (!reached.has(n.id)) out.push({ level: "warning", node: n.id, message: "Can't be reached from the start." });
  }
  return out;
}

// ── Layout and words ─────────────────────────────────────────────────────────────────────────────

export const CELL = { w: 244, h: 96 };
/** A step card, and a parallel group's frame: padding, header, gap between its cards (design D3). */
export const CARD = { w: 156, h: 72 };
export const FRAME = { pad: 12, head: 44, gap: 12 };

/** A group's frame size: from its branches (stacked in LR, side by side in TB). */
export function groupSize(n: number, layout: "LR" | "TB"): { w: number; h: number } {
  const k = Math.max(1, n);
  return layout === "LR" ? { w: CARD.w + 2 * FRAME.pad, h: FRAME.head + k * CARD.h + (k - 1) * FRAME.gap + FRAME.pad } : { w: k * CARD.w + (k - 1) * FRAME.gap + 2 * FRAME.pad, h: FRAME.head + CARD.h + FRAME.pad };
}
/** A branch's place inside its frame (relative to the group), by its branch order. */
export const branchPos = (i: number, layout: "LR" | "TB") => (layout === "LR" ? { x: FRAME.pad, y: FRAME.head + i * (CARD.h + FRAME.gap) } : { x: FRAME.pad + i * (CARD.w + FRAME.gap), y: FRAME.head });

/** Layers from the start along the connections (columns for LR, rows for TB); steps the start never reaches go last. A group is one cell as big as its frame, its branches placed inside it. */
export function arrangeLoop(g: LoopGraph): LoopGraph {
  const lr = g.layout === "LR";
  const isBranch = (n: LoopNode) => n.kind === "agent" && !!n.group && nodeOf(g, n.group)?.kind === "parallel";
  const layer = new Map<string, number>();
  const order: string[] = [];
  const queue = nodeOf(g, g.start) && !isBranch(nodeOf(g, g.start)!) ? [g.start] : [];
  if (queue.length) layer.set(g.start, 0);
  while (queue.length) {
    const id = queue.shift()!;
    order.push(id);
    for (const e of outOf(g, id))
      if (!layer.has(e.to) && nodeOf(g, e.to) && !isBranch(nodeOf(g, e.to)!)) {
        layer.set(e.to, layer.get(id)! + 1);
        queue.push(e.to);
      }
  }
  let next = layer.size ? Math.max(...layer.values()) + 1 : 0;
  for (const n of g.nodes)
    if (!layer.has(n.id) && !isBranch(n)) {
      layer.set(n.id, next++);
      order.push(n.id);
    }
  // each node's size across the layer (LR: height, TB: width) and along it
  const size = (id: string) => {
    const n = nodeOf(g, id)!;
    const s = n.kind === "parallel" ? groupSize(branchesOf(g, id).length, g.layout) : CARD;
    return lr ? { across: s.h, along: s.w } : { across: s.w, along: s.h };
  };
  const slotGap = lr ? CELL.h - CARD.h : CELL.w - CARD.w;
  const layers = new Map<number, string[]>();
  for (const id of order) layers.set(layer.get(id)!, [...(layers.get(layer.get(id)!) ?? []), id]);
  // the first step of each layer is centred on one line, so the chain stays straight through frames
  const centre = Math.max(0, ...[...layers.values()].map((ids) => size(ids[0]!).across / 2));
  const pos = new Map<string, { x: number; y: number }>();
  let main = 0;
  for (const l of [...layers.keys()].sort((a, b) => a - b)) {
    const ids = layers.get(l)!;
    let at = centre - size(ids[0]!).across / 2;
    let deepest = 0;
    for (const id of ids) {
      const s = size(id);
      pos.set(id, lr ? { x: main, y: at } : { x: at, y: main });
      at += s.across + slotGap;
      deepest = Math.max(deepest, s.along);
    }
    main += Math.max(lr ? CELL.w : CELL.h, deepest + (lr ? CELL.w - CARD.w : CELL.h - CARD.h));
  }
  for (const n of g.nodes) if (n.kind === "parallel") branchesOf(g, n.id).forEach((b, i) => pos.set(b.id, branchPos(i, g.layout)));
  return { ...g, nodes: g.nodes.map((n) => ({ ...n, ...(pos.get(n.id) ?? { x: n.x, y: n.y }) })) };
}

export const newLoop = (name: string, title?: string): LoopGraph => ({ version: 1, name, ...(title ? { title } : {}), max: 5, layout: "LR", start: "", nodes: [], edges: [] });
/** "Fix until a check passes": an assistant works on your message, a script or a reviewer says whether it's done, and it goes back while it isn't. */
export function repeatLoop(name: string, check: { script: string } | { reviewer: string }, title?: string, max = 5): LoopGraph {
  const says = { id: "check", label: "Check", x: 440, y: 0 };
  return {
    ...newLoop(name, title),
    description: "Works on your message until a check passes",
    max,
    start: "manual",
    nodes: [
      { id: "manual", kind: "event", on: "manual", label: "Manual", x: 0, y: 0 },
      { id: "fix", kind: "agent", label: "Fix", agent: "", instructions: "Do the task. When the check failed, read what it said and fix what is wrong.", x: 220, y: 0 },
      "script" in check ? { ...says, kind: "script", script: check.script } : { ...says, kind: "agent", agent: check.reviewer, instructions: "Review the changes made for the task. Say what must change, if anything.", readOnly: true, fresh: true },
      { id: "end", kind: "end", label: "End", x: 660, y: 0 },
    ],
    edges: [
      { id: "e1", from: "manual", to: "fix", when: "always" },
      { id: "e2", from: "fix", to: "check", when: "always" },
      { id: "e3", from: "check", to: "end", when: "pass" },
      { id: "e4", from: "check", to: "fix", when: "fail" },
    ],
  };
}
/** Steps = the nodes that are not end steps or groups: branches count (A14). */
export const stepsOf = (g: LoopGraph) => g.nodes.filter((n) => n.kind !== "end" && n.kind !== "parallel").length;
/** The steps marked as a start: the one a run by hand begins with, and each that starts the flow by itself. */
export const startIds = (g: LoopGraph): ReadonlySet<string> => new Set([g.start, ...flowStarts(g).map((n) => n.id)]);
/** The events a version 5 file can hold; the others came with 6 (the server's rule too). */
const EVENTS_V5: readonly FlowEventKind[] = ["commit", "push", "request", "merged"];
/** The version a graph is saved as: 12 for a notification, 11 for a manual start, 10 for an event about the architecture, 9 for one about files, 8 when a step names a skill, 6 for the newer events, 5 when it has an event or an action, 4 when it checks the contracts, 3 when a branch edits its own copy, 2 when it has a parallel group (A9, the server's rule too). */
export const loopVersion = (g: Pick<LoopGraph, "nodes" | "edges" | "start" | "limit">): LoopGraph["version"] => (g.nodes.some(isNotify) ? 12 : g.nodes.some((n) => n.kind === "event" && n.on === "manual") ? 11 : g.nodes.some(needsVersion10) ? 10 : g.nodes.some((n) => n.kind === "event" && n.files) ? 9 : g.nodes.some((n) => n.kind === "agent" && n.skill) ? 8 : g.limit !== undefined || g.nodes.some((n) => n.kind === "event" && n.on === "schedule") || flowStarts(g).some((n) => n.id !== g.start) ? 7 : g.nodes.some((n) => n.kind === "event" && !EVENTS_V5.includes(n.on)) ? 6 : g.nodes.some((n) => n.kind === "event" || n.kind === "action") ? 5 : g.nodes.some((n) => n.kind === "contracts") ? 4 : g.nodes.some((n) => n.kind === "agent" && n.tree) ? 3 : g.nodes.some((n) => n.kind === "parallel") ? 2 : 1);
/** A group's join chip: `3 in parallel · waits for all` / `· all approve` / `· any approves`. */
export function joinChip(g: LoopGraph, group: Extract<LoopNode, { kind: "parallel" }>): string {
  const n = branchesOf(g, group.id).length;
  return `${n} in parallel · ${!asksVerdict(g, group.id) ? "waits for all" : group.join === "any" ? "any approves" : "all approve"}`;
}

/** The app's own steps: nothing in them is edited, their name neither. */
export const isFixed = (n: LoopNode | undefined) => n?.kind === "contracts" || n?.kind === "event" || (n?.kind === "action" && !isNotify(n));

/** A step's second line on its card and in the step list; `role`: what its role is called. */
export function secondLine(n: LoopNode, model?: string, role?: string): string {
  if (n.kind === "agent") return [role || n.agent || "Default", ...(n.agent && model ? [model] : []), ...(n.skill ? [`/${n.skill}`] : [])].join(" · ");
  if (n.kind === "script") return n.script;
  if (n.kind === "human") return "Waits for you";
  if (n.kind === "contracts") return "Do they still hold?";
  if (n.kind === "event") return n.every ? scheduleWords(n.every) : n.files ? filesLine(n.files, n.on) : EVENTS[n.on].when;
  if (isNotify(n)) return n.text.replaceAll("`", "").trim() || "No message yet";
  if (n.kind === "action") return ACTIONS[n.do].second;
  if (n.kind === "parallel") return "Parallel group";
  return "End";
}

/** A connection's accessible name: `draft-review to writer, asks for changes, at most 2 times`. */
export function edgeAria(g: LoopGraph, e: LoopEdge): string {
  const a = nodeOf(g, e.from);
  return `${a?.label ?? e.from} to ${nodeOf(g, e.to)?.label ?? e.to}, ${whenWords(a?.kind, e.when)}${e.max ? `, at most ${e.max} ${e.max === 1 ? "time" : "times"}` : ""}`;
}
/** A step's accessible name: `Step developer, role developer, start. Goes to reviewer always.` */
export function nodeAria(g: LoopGraph, n: LoopNode): string {
  const goes = outOf(g, n.id).map((e) => `${nodeOf(g, e.to)?.label ?? e.to} ${n.kind === "human" ? (e.when === "pass" ? "when approved" : e.when === "fail" ? "when changes are asked" : "always") : whenWords(n.kind, e.when)}`);
  const start = g.start === n.id || flowStarts(g).some((s) => s.id === n.id) ? ", start" : "";
  if (n.kind === "parallel") {
    const bs = branchesOf(g, n.id);
    const join = !asksVerdict(g, n.id) ? "Waits for all." : n.join === "any" ? "One approval is enough." : "All must approve.";
    const writers = bs.filter((b) => b.tree).length;
    const head = `Parallel group ${n.label}, ${plural(bs.length, "step")}${bs.length ? `: ${bs.map((b) => b.label).join(", ")}` : ""}. ${join}${writers ? ` ${writers} edit${writers === 1 ? "s its" : " their"} own copy and ${writers === 1 ? "is" : "are"} merged in order.` : ""}`;
    return goes.length ? `${head} Goes to ${goes.join(", ")}.` : head;
  }
  const grp = groupOf(g, n.id);
  if (n.kind === "agent" && grp) return `Step ${n.label}, role ${n.agent || "Default"}${n.skill ? `, skill ${n.skill}` : ""}, in parallel group ${grp.label}, ${n.tree ? `edits its own copy${n.writes ? `, writes ${n.writes}` : ""}` : n.writes ? `writes ${n.writes}` : "read only"}.`;
  const head = n.kind === "agent" ? `Step ${n.label}, role ${n.agent || "Default"}${n.skill ? `, skill ${n.skill}` : ""}${start}.` : n.kind === "script" ? `Check ${n.label}, script ${n.script}${start}.` : n.kind === "human" ? `Checkpoint ${n.label}, waits for you.` : n.kind === "event" ? `Event ${n.label}, ${n.every ? scheduleWords(n.every).toLowerCase() : whenWord(n.on)}${start}.` : n.kind === "action" ? `Action ${n.label}${start}.` : n.kind === "contracts" ? `Contracts, do they still hold.` : `End ${n.label}.`;
  return goes.length ? `${head} Goes to ${goes.join(", ")}.` : head;
}

/** The armed loop graph's chip: what will run, with which mode, scripts, pauses and files (A19, A32). */
export function armedChip(g: LoopGraph, mode: string): string {
  const scripts = [...new Set(g.nodes.flatMap((n) => (n.kind === "script" ? [n.script] : [])))];
  const pauses = g.nodes.filter((n) => n.kind === "human").length;
  const sizes = [...new Set(g.nodes.filter((n) => n.kind === "parallel").map((n) => branchesOf(g, n.id).length))];
  const par = sizes.length === 1 ? [`${sizes[0]} in parallel`] : sizes.length > 1 ? [`up to ${Math.max(...sizes)} in parallel`] : [];
  return [`Flow: ${g.name}`, plural(stepsOf(g), "step"), `max ${g.max}`, ...par, ...(mode === "ask" || mode === "plan" ? ["edits accepted"] : []), ...(scripts.length ? [`runs ${scripts.join(", ")}`] : []), ...(g.nodes.some((n) => n.kind === "contracts") ? ["checks the contracts"] : []), ...g.nodes.flatMap((n) => (n.kind === "event" && !flowStarts(g).includes(n) ? [`waits: ${n.label}`] : n.kind === "action" ? [`does: ${n.label}`] : [])), ...(pauses ? [`pauses for you ×${pauses}`] : []), ...(g.handoff ? [`files in ${g.handoff}`] : [])].join(" · ");
}

/** The Library's Loops row chips: steps (the server's count) and checkpoints, when any. */
export function loopRowChips(g: LoopGraph, steps: number): string[] {
  const checks = g.nodes.filter((n) => n.kind === "human").length;
  return [plural(steps, "step"), ...(checks ? [plural(checks, "checkpoint")] : [])];
}
