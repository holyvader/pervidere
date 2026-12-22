import type { SnapshotDiff } from "@pervidere/schema";
import type { AgentItem } from "./agent.ts";

/*
 * The Claude panel as a conversation (Bart, 2026-12-18: "compact"): what Claude ran between two of
 * its messages folds into one collapsed activity row, and the files a turn changed become small
 * badges at its end instead of a line each. Pure, so the panel and the tests share it.
 */

/** How a file changed: the Changes view's letters. */
export type ChangeLetter = "A" | "M" | "D" | "R";

/** A file a turn changed, as its badge shows it. */
export interface TurnFile {
  path: string;
  status: ChangeLetter;
  from?: string;
}

/** What the conversation draws, in order. */
export type ConversationEntry =
  /** An item drawn as it is (a message, a question waiting, a plan, a divider…). */
  | { type: "item"; index: number; item: AgentItem }
  /** Tool calls in a row (and the questions they asked, answered): one collapsed row. */
  | { type: "activity"; key: string; steps: { index: number; item: AgentItem }[]; running: boolean }
  /** The files a turn changed, with how it ended (`end`; none while it runs). */
  | { type: "files"; key: string; paths: string[]; end?: { index: number; item: Extract<AgentItem, { kind: "end" }> } };

/** Tools that write the file they name. */
export const EDIT_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

/** A tool's summary when it is a project path (not a command, a pattern or a URL). */
const pathOf = (summary: string) => (summary && !/\s/.test(summary) && !/^[a-z]+:\/\//i.test(summary) ? summary : undefined);

/** Answers to questions, by the tool call they're about (same id). */
function answers(items: readonly AgentItem[]) {
  const asked = new Map<string, "waiting" | "allowed" | "denied">();
  for (const it of items) if (it.kind === "permission") asked.set(it.id, it.state);
  return { asked, toolIds: new Set(items.flatMap((it) => (it.kind === "tool" ? [it.id] : []))) };
}

/**
 * The entries of a conversation (or of a parallel step's transcript). Tool calls in a row fold into
 * one activity; Claude's text, your messages, a question still waiting, plans, checkpoints, dividers
 * and notes break the row. "Changed" lines (`file`) and edit tools become the turn's files, drawn
 * once where the turn ends (with its end line) or, while it runs, last (an edit once it is done).
 */
export function conversationEntries(items: readonly AgentItem[]): ConversationEntry[] {
  const { asked, toolIds } = answers(items);
  const out: ConversationEntry[] = [];
  let run: { index: number; item: AgentItem }[] = [];
  let files: string[] = [];
  const flush = () => {
    if (!run.length) return;
    const running = run.some((s) => s.item.kind === "tool" && s.item.status === "running");
    out.push({ type: "activity", key: `a${run[0]!.index}`, steps: run, running });
    run = [];
  };
  const addFile = (p: string | undefined) => {
    if (p && !files.includes(p)) files.push(p);
  };
  items.forEach((it, index) => {
    switch (it.kind) {
      case "tool": {
        const answer = asked.get(it.id);
        // a call waiting for your answer: its question card stands for it
        if (answer === "waiting") {
          flush();
          return;
        }
        run.push({ index, item: it });
        if (EDIT_TOOLS.has(it.name) && it.status === "done" && answer !== "denied") addFile(pathOf(it.summary)); // written (not while it runs)
        return;
      }
      case "permission":
        if (it.state === "waiting") {
          flush();
          out.push({ type: "item", index, item: it });
        } else if (!toolIds.has(it.id)) run.push({ index, item: it }); // answered, with no call of its own
        return;
      case "file":
        addFile(it.path);
        return;
      case "user":
        flush();
        files = [];
        out.push({ type: "item", index, item: it });
        return;
      case "end":
        flush();
        out.push({ type: "files", key: `f${index}`, paths: files, end: { index, item: it } });
        files = [];
        return;
      default:
        flush();
        out.push({ type: "item", index, item: it });
    }
  });
  flush();
  if (files.length) out.push({ type: "files", key: `f${items.length}`, paths: files });
  return out;
}

const LETTER: Record<SnapshotDiff["files"][number]["status"], ChangeLetter> = { added: "A", modified: "M", deleted: "D", renamed: "R" };

/** How each path changed, from the snapshot's diff (a path it doesn't know yet: modified). */
export function turnFiles(paths: readonly string[], diff: SnapshotDiff | undefined): TurnFile[] {
  const by = new Map<string, SnapshotDiff["files"][number]>();
  for (const f of diff?.files ?? []) {
    by.set(f.path, f);
    if (f.from) by.set(f.from, f);
  }
  const seen = new Set<string>();
  const out: TurnFile[] = [];
  for (const p of paths) {
    const f = by.get(p);
    const path = f?.path ?? p;
    if (seen.has(path)) continue;
    seen.add(path);
    out.push({ path, status: f ? LETTER[f.status] : "M", ...(f?.from ? { from: f.from } : {}) });
  }
  return out;
}

/** What a tool call does, in words: [while it runs, once done]. */
export const TOOL_WORDS: Record<string, [string, string]> = {
  Read: ["Reading", "Read"],
  Write: ["Writing", "Wrote"],
  Edit: ["Editing", "Edited"],
  MultiEdit: ["Editing", "Edited"],
  NotebookEdit: ["Editing", "Edited"],
  Bash: ["Running", "Ran"],
  Grep: ["Searching for", "Searched for"],
  Glob: ["Looking for", "Looked for"],
  WebFetch: ["Fetching", "Fetched"],
  WebSearch: ["Searching the web for", "Searched the web for"],
};

const base = (p: string) => p.split(/[\\/]/).filter(Boolean).at(-1) ?? p;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** One step in words: "Edited Button.tsx", "Ran bun test". */
export function stepText(it: AgentItem, running = false): string {
  if (it.kind === "permission") return `${it.tool}: ${it.state === "allowed" ? "allowed" : "denied"}`;
  if (it.kind !== "tool") return "";
  const words = TOOL_WORDS[it.name];
  const what = it.name === "Bash" || !pathOf(it.summary) ? it.summary : base(it.summary);
  return `${words ? words[running ? 0 : 1] : it.name} ${what}`.trim();
}

/**
 * An activity's collapsed row: while a call runs, that call ("Editing Button.tsx"); once done, what
 * it did by kind ("Read 3 files, edited 2 files, ran a command"). A single step is said as itself.
 */
export function activitySummary(steps: readonly { item: AgentItem }[], answersOf?: (id: string) => "waiting" | "allowed" | "denied" | undefined): { text: string; failed: number; denied: number } {
  let failed = 0;
  let denied = 0;
  for (const { item } of steps) {
    if (item.kind === "tool") {
      const a = answersOf?.(item.id);
      if (a === "denied") denied++;
      else if (item.status === "failed") failed++;
    } else if (item.kind === "permission" && item.state === "denied") denied++;
  }
  const live = steps.findLast((s) => s.item.kind === "tool" && s.item.status === "running");
  if (live) return { text: stepText(live.item, true), failed, denied };
  if (steps.length === 1) return { text: stepText(steps[0]!.item), failed, denied };
  const read = new Set<string>();
  const edited = new Set<string>();
  let commands = 0;
  let searches = 0;
  let web = 0;
  let other = 0;
  for (const { item } of steps) {
    if (item.kind !== "tool") {
      other++;
      continue;
    }
    if (item.name === "Read") read.add(item.summary);
    else if (EDIT_TOOLS.has(item.name)) edited.add(item.summary);
    else if (item.name === "Bash") commands++;
    else if (item.name === "Grep" || item.name === "Glob") searches++;
    else if (item.name === "WebFetch" || item.name === "WebSearch") web++;
    else other++;
  }
  const parts = [
    read.size && `read ${plural(read.size, "file", "files")}`,
    edited.size && `edited ${plural(edited.size, "file", "files")}`,
    commands && `ran ${commands === 1 ? "a command" : `${commands} commands`}`,
    searches && `searched ${searches === 1 ? "once" : `${searches} times`}`,
    web && `looked up ${plural(web, "page", "pages")}`,
    other && plural(other, "other step", "other steps"),
  ].filter((p): p is string => !!p);
  const text = parts.join(", ");
  return { text: text.charAt(0).toUpperCase() + text.slice(1), failed, denied };
}
