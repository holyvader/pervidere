import { flowStarts, type LoopGraph } from "@pervidere/schema";
import type { AgentItem, LoopPhase } from "./agent.ts";
import { EVENTS } from "./flowEvents.ts";
import { filesWhen } from "./flowFiles.ts";
import { scheduleWords } from "./flowSchedule.ts";

/*
 * What the Flows view shows of a run, read from its conversation (pure; test/flowRunView.test.ts): its
 * steps in order, each with what happened in it, and how it ended.
 */

export interface RunStep {
  key: number;
  name: string;
  round: number;
  max: number;
  state: "working" | "waiting" | "done" | "failed";
  /** What the step's end said ("failed (exit 1)"), or what it does now. */
  detail?: string;
  items: AgentItem[];
}

const asks = (it: AgentItem) => (it.kind === "permission" || it.kind === "checkpoint") && it.state === "waiting";
const ENDS: Partial<Record<LoopPhase, RunStep["state"]>> = { approved: "done", passed: "done", failed: "failed", stopped: "failed" };

/** The steps of a run: a divider with a step's name begins one, or ends the one of that name. `live`: it still runs. */
export function runSteps(items: readonly AgentItem[], live: boolean): { steps: RunStep[]; before: AgentItem[]; after: AgentItem[]; end?: Extract<AgentItem, { kind: "loop" }> } {
  const steps: RunStep[] = [];
  const before: AgentItem[] = [];
  // said once it was over (its changes taken)
  const after: AgentItem[] = [];
  let end: Extract<AgentItem, { kind: "loop" }> | undefined;
  for (const [i, it] of items.entries()) {
    const at = steps.at(-1);
    if (it.kind !== "loop") {
      (end ? after : (at?.items ?? before)).push(it);
      continue;
    }
    if (it.step === undefined) {
      end = it;
      continue;
    }
    const over = ENDS[it.phase];
    // two notifications of one name in a row are two steps
    const ended = at?.state === "done" || at?.state === "failed";
    if (at && at.name === it.step && at.round === it.iteration && (over || it.phase === "wait") && !(over && ended)) {
      if (over) at.state = over;
      at.detail = it.detail;
    } else steps.push({ key: i, name: it.step, round: it.iteration, max: it.max, state: over ?? "working", ...(it.detail ? { detail: it.detail } : {}), items: [] });
  }
  // a step with no word of its end is over once another one began, or the run ended
  for (const [i, s] of steps.entries()) {
    if (s.state !== "working") continue;
    const last = i === steps.length - 1;
    if (last && live) {
      if (s.items.some(asks)) s.state = "waiting";
      continue;
    }
    const turn = s.items.findLast((it) => it.kind === "end");
    const bad = last && end && end.phase !== "passed";
    s.state = bad || (turn?.kind === "end" && !turn.ok) ? "failed" : "done";
    // "checking test…" isn't what it came to
    if (s.detail?.endsWith("…")) s.detail = undefined;
  }
  return { steps, before, after, ...(end ? { end } : {}) };
}

/** How a run ended, from its conversation: a stop of yours is neither passed nor failed. */
export function runOutcome(items: readonly AgentItem[]): { state: "passed" | "failed" | "stopped"; detail?: string } {
  const last = items.findLast((it) => (it.kind === "loop" && it.step === undefined) || (it.kind === "note" && it.text.startsWith("Can't run")));
  if (!last) return { state: "failed", detail: "It didn't start" };
  if (last.kind === "note") return { state: "failed", detail: last.text.split("\n")[0]! };
  if (last.kind !== "loop") return { state: "failed" };
  if (last.phase === "passed") return { state: "passed", ...(last.detail ? { detail: last.detail } : {}) };
  return { state: last.phase === "stopped" && last.detail === "Flow stopped" ? "stopped" : "failed", ...(last.detail ? { detail: last.detail } : {}) };
}

/** A flow's steps by name, in the order they lead to each other: what starts it, its ends and a group's branches aren't steps of their own. */
export function planOf(g: LoopGraph): string[] {
  const starts = new Set(flowStarts(g).map((n) => n.id));
  const queue = [g.start, ...starts];
  const seen = new Set<string>();
  const out: string[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    const n = g.nodes.find((x) => x.id === id);
    if (!n || seen.has(id)) continue;
    seen.add(id);
    if (!starts.has(id) && n.kind !== "end" && !(n.kind === "agent" && n.group) && !out.includes(n.label)) out.push(n.label);
    // the way on before the way back
    const next = g.edges.filter((e) => e.from === id);
    queue.push(...next.filter((e) => e.when !== "fail").map((e) => e.to), ...next.filter((e) => e.when === "fail").map((e) => e.to));
  }
  return out;
}

/** What starts a flow, in a sentence: "Weekdays at 09:45, or when main gets new commits". */
export function startsWords(g: LoopGraph): string {
  return flowStarts(g)
    .map((n, i) => {
      const s = n.every ? scheduleWords(n.every) : n.files ? filesWhen(EVENTS[n.on].when, n.files) : EVENTS[n.on].when;
      return i ? s.charAt(0).toLowerCase() + s.slice(1) : s;
    })
    .join(", or ");
}

/** Where a flow may work, and what that means. */
export const PLACES: { value: "copy" | "project"; label: string; text: string }[] = [
  { value: "copy", label: "Its own copy of the project", text: "Your files stay as they are, and you decide after the run whether to take its changes. Its commits go to a branch of its own, and it doesn't see changes you haven't committed, unless it starts after an assistant's work: then it begins with everything you have." },
  { value: "project", label: "The project folder", text: "It sees everything you have now, and changes your files while you work." },
];
/** How long a run took or has taken: "42 s", "6 min". */
export const tookWords = (ms: number): string => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.floor(ms / 60_000)} min`);

export const STATE_WORDS = { running: "Running", passed: "Passed", failed: "Failed", stopped: "Stopped" };
