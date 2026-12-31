import { ARCHITECTURE_KINDS, FILE_EVENT_KINDS, type FlowEventKind, type FlowFileEventKind, type FlowFileFound, type FlowFileHit, type FlowFileRule, type FlowFiles, type FlowFilesPreview, type FlowMeasure, type LoopGraph, type LoopNode, RULE_KINDS } from "@pervidere/schema";
import type { FlowEvent } from "./flowEvents.ts";

/*
 * A flow's events about files, in words and as one event (pure but for the two requests; the server looks:
 * scanner/src/flowFiles.ts). Each has settings: which files, when it is looked at (an assistant finished,
 * a commit, a push), and for a limit what is counted. One series of changes is one event with all its files.
 */

export const isFileKind = (k: FlowEventKind): k is FlowFileEventKind => (FILE_EVENT_KINDS as readonly string[]).includes(k);
export const isArchitecture = (k: FlowEventKind): boolean => (ARCHITECTURE_KINDS as readonly string[]).includes(k);
/** Those with import rules to choose from. */
export const isAboutRules = (k: FlowEventKind): boolean => (RULE_KINDS as readonly string[]).includes(k);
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
  { value: "imports", label: "Files it imports", unit: "files imported", limit: 15 },
  { value: "importedBy", label: "Files that import it", unit: "files importing it", limit: 20 },
];
const unitOf = (m: FlowMeasure | undefined) => MEASURES.find((x) => x.value === m)?.unit ?? "lines";
/** What a new step starts with. */
export const defaultFiles = (on: FlowFileEventKind): FlowFiles => ({ where: on === "apiChanged" ? "src/**/index.ts" : isArchitecture(on) ? "**" : on === "folderAdded" ? "src/*" : "src/**", after: "turn", ...(on === "fileOver" ? { measure: "lines", limit: 300 } : {}) });

/** `src/** over 300 lines, at a commit`: the settings on a card. */
export const filesLine = (f: FlowFiles, on?: FlowEventKind) => `${f.rules ? `${f.rules.join(", ")} in ` : ""}${f.folders ? "folders, " : ""}${f.where === "**" ? (on === "packageAdded" ? "any package.json" : on === "ruleLoosened" ? "any contract" : "any file") : f.where}${f.limit ? ` over ${f.limit} ${unitOf(f.measure)}` : ""}${f.uncovered ? ", no contract" : ""}${f.after === "turn" ? "" : `, ${AFTERS.find((a) => a.value === f.after)!.words}`}`;
/** "When a file is changed in src/**, once an assistant has finished". */
export const filesWhen = (when: string, f: FlowFiles) => `${when}${f.folders ? " between folders" : ""}${f.limit ? ` (over ${f.limit} ${unitOf(f.measure)})` : ""}${f.rules ? ` (${f.rules.join(", ")})` : ""}${f.where === "**" ? "" : ` in ${f.where}`}${f.uncovered ? " with no contract" : ""}, ${AFTERS.find((a) => a.value === f.after)!.words}`;

/** The rules a flow starts by, with the step each belongs to. */
export const rulesOf = (starts: readonly Extract<LoopNode, { kind: "event" }>[]): { node: string; rule: FlowFileRule }[] => starts.flatMap((n) => (n.files && isFileKind(n.on) ? [{ node: n.id, rule: { on: n.on, ...n.files } }] : []));
export const ruleKey = (r: FlowFileRule) => JSON.stringify([r.on, r.where, r.after, !!r.uncovered, r.measure, r.limit, r.rules, !!r.folders, !!r.dev]);

// oxlint-disable-next-line no-control-regex -- deliberately matching control characters
const line = (s: string) => s.replace(/[\0-\x1f\x7f]+/g, " ");
const WHAT: Record<FlowFileEventKind, [one: string, many: string]> = { folderAdded: ["Folder added", "folders added"], fileAdded: ["File added", "files added"], fileChanged: ["File changed", "files changed"], fileOver: ["File over its limit", "files over their limit"], importForbidden: ["Forbidden import", "forbidden imports"], ruleLoosened: ["Rule loosened", "import rules loosened"], importCycle: ["Import cycle", "import cycles"], packageAdded: ["Package added", "packages added"], apiChanged: ["Public API changed", "public API changes"] };
const byRule = (f: FlowFileFound) => `${line(f.rule ?? "")} "${line(f.text ?? "")}"`;
/** One found thing, as the next step is told. */
function foundLine(on: FlowFileEventKind, f: FlowFileFound, unit: string): string {
  if (on === "importForbidden") return `- ${line(f.file)}:${f.line} imports ${line(f.to ?? "")}, against ${byRule(f)} (${line(f.source ?? "")})`;
  if (on === "ruleLoosened") return `- ${byRule(f)} in ${line(f.file)}: ${line(f.note ?? "")}`;
  if (on === "importCycle") return `- ${line(f.file)}:${f.line} imports ${line(f.to ?? "")}, which closes a circle: ${(f.cycle ?? []).map((c) => line(c) || "(the project's folder)").join(" → ")}`;
  if (on === "apiChanged") return `- ${line(f.file)}: ${line(f.to ?? "")} ${line(f.note ?? "")}`;
  if (on === "packageAdded") return `- ${line(f.to ?? "")} (${line(f.note ?? "")}) in ${line(f.file)}`;
  return `- ${line(f.file)}${f.now === undefined ? "" : `: ${f.now} ${unit}${f.name ? ` (${line(f.name)})` : ""}${f.before === undefined ? "" : `, ${f.before} before`}`}`;
}
const ADVICE: Partial<Record<FlowFileEventKind, string>> = {
  importForbidden: "Put the code right, not the rule.",
  importCycle: "Break each circle where the dependency is least natural, for example by moving what both sides need to a place of its own.",
  apiChanged: "Other code may rely on these. Find what uses each one, then bring the old shape back or put its users right.",
  packageAdded: "See whether each one is needed, and whether the project already has something that does the same.",
  ruleLoosened: "A rule may be loosened on purpose. If the code should have been put right instead, bring the rule back and fix the code.",
};
/** What makes two found things the same one. */
const foundKey = (f: FlowFileFound) => [f.file, f.rule, f.to].join("\n");

/** One event of what a step's rule found. */
export function filesEvent(node: string, hit: FlowFileHit): FlowEvent {
  const { rule, files } = hit;
  const [one, many] = WHAT[rule.on];
  const unit = unitOf(rule.measure);
  const each = files.map((f) => foundLine(rule.on, f, unit));
  const first = files[0]!;
  const said = rule.after === "turn" ? "An assistant finished its work in this project. Its changes aren't necessarily committed." : rule.after === "commit" ? "This was found in a commit." : "This was found in what was pushed.";
  return {
    on: rule.on,
    node,
    hit,
    ...(rule.after === "turn" ? { dirty: true as const } : {}),
    title: files.length === 1 ? `${one}: ${rule.on === "ruleLoosened" ? line(first.rule ?? "") : rule.on === "packageAdded" ? line(first.to ?? "") : line(first.file)}` : `${files.length} ${many}`,
    text: `${said} ${files.length === 1 ? one : `${files.length} ${many}`}${rule.limit ? ` (at most ${rule.limit} ${unit})` : ""}${rule.where === "**" ? "" : `, in ${line(rule.where)}`}:\n${each.join("\n")}${ADVICE[rule.on] ? `\n${ADVICE[rule.on]}` : ""}`,
  };
}
/** What waits, with one more: the same step's files become one list; any other kind of event takes the last one's place. */
export function addEvent(waiting: readonly FlowEvent[], e: FlowEvent): FlowEvent[] {
  if (!e.hit) return [...waiting.filter((w) => w.hit), e];
  const i = waiting.findIndex((w) => w.hit && w.node === e.node && ruleKey(w.hit.rule) === ruleKey(e.hit!.rule));
  if (i < 0) return [...waiting, e];
  const files = new Map(waiting[i]!.hit!.files.map((f) => [foundKey(f), f]));
  for (const f of e.hit.files) files.set(foundKey(f), { ...f, ...(files.get(foundKey(f))?.before !== undefined ? { before: files.get(foundKey(f))!.before } : {}) });
  return waiting.map((w, j) => (j === i ? filesEvent(e.node!, { ...waiting[i]!.hit!, files: [...files.values()] }) : w));
}

/** A push from a copy that began with your uncommitted work would publish that work. */
export const publishesWork = (g: LoopGraph, starts: readonly Extract<LoopNode, { kind: "event" }>[]) => starts.some((n) => n.files?.after === "turn") && g.nodes.some((n) => n.kind === "action" && (n.do === "push" || n.do === "request"));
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
/** What of a turn's findings is still so, now that the assistant is done. */
export const stillFiles = (path: string, hit: FlowFileHit) => ask<{ hits: FlowFileHit[] }>("still", { path, hits: [hit] }).then((r) => r.hits[0]);
/** Writes an import rule into a folder's contract; its ID. */
export async function addImportRule(path: string, rule: { dir: string; kind: string; text: string; targets?: string; files?: string }): Promise<{ id: string; file: string }> {
  const res = await fetch("/api/contracts/rule", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path, ...rule }) });
  const data = (await res.json()) as { id: string; file: string; error?: string };
  if (!res.ok || data.error) throw new Error(data.error ?? `Failed (${res.status})`);
  return data;
}
