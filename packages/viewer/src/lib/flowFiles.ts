import { FILE_EVENT_KINDS, type FlowEventKind, type FlowFileEventKind, type FlowFileHit, type FlowFileRule, type FlowFiles, type FlowFilesPreview, type FlowMeasure, type LoopGraph, type LoopNode } from "@pervidere/schema";
import type { FlowEvent } from "./flowEvents.ts";

/*
 * A flow's events about files, in words and as one event (pure but for the two requests; the server looks:
 * scanner/src/flowFiles.ts). Each has settings: which files, when it is looked at (an assistant finished,
 * a commit, a push), and for a limit what is counted. One series of changes is one event with all its files.
 */

export const isFileKind = (k: FlowEventKind): k is FlowFileEventKind => (FILE_EVENT_KINDS as readonly string[]).includes(k);
export const AFTERS: { value: FlowFiles["after"]; label: string; words: string }[] = [
  { value: "turn", label: "An assistant finishes its work", words: "once an assistant has finished" },
  { value: "commit", label: "A commit", words: "at a commit" },
  { value: "push", label: "A push", words: "at a push" },
];
export const MEASURES: { value: FlowMeasure; label: string; unit: string; limit: number }[] = [
  { value: "lines", label: "Lines in a file", unit: "lines", limit: 300 },
  { value: "functions", label: "Functions and methods in a file", unit: "functions", limit: 15 },
  { value: "methods", label: "Methods in a class", unit: "methods in a class", limit: 10 },
  { value: "functionLines", label: "Lines in a function", unit: "lines in a function", limit: 60 },
];
const unitOf = (m: FlowMeasure | undefined) => MEASURES.find((x) => x.value === m)?.unit ?? "lines";
/** What a new step starts with. */
export const defaultFiles = (on: FlowFileEventKind): FlowFiles => ({ where: on === "folderAdded" ? "src/*" : "src/**", after: "turn", ...(on === "fileOver" ? { measure: "lines", limit: 300 } : {}) });

/** `src/** over 300 lines, at a commit`: the settings on a card. */
export const filesLine = (f: FlowFiles) => `${f.where}${f.limit ? ` over ${f.limit} ${unitOf(f.measure)}` : ""}${f.uncovered ? ", no contract" : ""}${f.after === "turn" ? "" : `, ${AFTERS.find((a) => a.value === f.after)!.words}`}`;
/** "When a file is changed in src/**, once an assistant has finished". */
export const filesWhen = (when: string, f: FlowFiles) => `${when}${f.limit ? ` (over ${f.limit} ${unitOf(f.measure)})` : ""} in ${f.where}${f.uncovered ? " with no contract" : ""}, ${AFTERS.find((a) => a.value === f.after)!.words}`;

/** The rules a flow starts by, with the step each belongs to. */
export const rulesOf = (starts: readonly Extract<LoopNode, { kind: "event" }>[]): { node: string; rule: FlowFileRule }[] => starts.flatMap((n) => (n.files && isFileKind(n.on) ? [{ node: n.id, rule: { on: n.on, ...n.files } }] : []));
export const ruleKey = (r: FlowFileRule) => JSON.stringify([r.on, r.where, r.after, !!r.uncovered, r.measure, r.limit]);

// oxlint-disable-next-line no-control-regex -- deliberately matching control characters
const line = (s: string) => s.replace(/[\0-\x1f\x7f]+/g, " ");
const WHAT: Record<FlowFileEventKind, [one: string, many: string]> = { folderAdded: ["Folder added", "folders added"], fileAdded: ["File added", "files added"], fileChanged: ["File changed", "files changed"], fileOver: ["File over its limit", "files over their limit"] };

/** One event of what a step's rule found. */
export function filesEvent(node: string, hit: FlowFileHit): FlowEvent {
  const { rule, files } = hit;
  const [one, many] = WHAT[rule.on];
  const unit = unitOf(rule.measure);
  const each = files.map((f) => `- ${line(f.file)}${f.now === undefined ? "" : `: ${f.now} ${unit}${f.name ? ` (${line(f.name)})` : ""}${f.before === undefined ? "" : `, ${f.before} before`}`}`);
  const said = rule.after === "turn" ? "An assistant finished its work in this project. Its changes aren't necessarily committed." : rule.after === "commit" ? "This was found in a commit." : "This was found in what was pushed.";
  return {
    on: rule.on,
    node,
    hit,
    ...(rule.after === "turn" ? { dirty: true as const } : {}),
    title: files.length === 1 ? `${one}: ${line(files[0]!.file)}` : `${files.length} ${many}`,
    text: `${said} ${files.length === 1 ? one : `${files.length} ${many}`}${rule.limit ? ` (at most ${rule.limit} ${unit})` : ""}, in ${line(rule.where)}:\n${each.join("\n")}`,
  };
}
/** What waits, with one more: the same step's files become one list; any other kind of event takes the last one's place. */
export function addEvent(waiting: readonly FlowEvent[], e: FlowEvent): FlowEvent[] {
  if (!e.hit) return [...waiting.filter((w) => w.hit), e];
  const i = waiting.findIndex((w) => w.hit && w.node === e.node && ruleKey(w.hit.rule) === ruleKey(e.hit!.rule));
  if (i < 0) return [...waiting, e];
  const files = new Map(waiting[i]!.hit!.files.map((f) => [f.file, f]));
  for (const f of e.hit.files) files.set(f.file, { ...f, ...(files.get(f.file)?.before !== undefined ? { before: files.get(f.file)!.before } : {}) });
  return waiting.map((w, j) => (j === i ? filesEvent(e.node!, { rule: e.hit!.rule, files: [...files.values()] }) : w));
}

/** A push from a copy that began with your uncommitted work would publish that work. */
export const publishesWork = (g: LoopGraph, starts: readonly Extract<LoopNode, { kind: "event" }>[]) => starts.some((n) => n.files?.after === "turn") && g.nodes.some((n) => n.kind === "action" && n.do !== "commit");
export const PUBLISHES = "This flow pushes, and its copy would start with your uncommitted changes: they would be pushed too. Let it work in the project folder, or start it at a commit.";

/** Between a turn and the flows that are on (lib/flowTriggers.ts fills it in). */
export const flowFileHooks: { rules?: (root: string) => FlowFileRule[]; found?: (root: string, hits: FlowFileHit[]) => void } = {};

async function ask<T>(route: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`/api/agent/flow-files/${route}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), ...(signal ? { signal } : {}) });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok || data.error) throw new Error(data.error ?? `Failed (${res.status})`);
  return data;
}
export const previewFiles = (path: string, rule: FlowFileRule, signal?: AbortSignal) => ask<FlowFilesPreview>("preview", { path, rule }, signal);
export const rangeFiles = (path: string, range: { from?: string; onto?: string; to: string }, rules: FlowFileRule[]) => ask<{ hits: FlowFileHit[] }>("range", { path, ...range, rules }).then((r) => r.hits);
