import type { SnapshotDiff } from "@pervidere/schema";
import type { AgentItem } from "./agent.ts";
import { type ChatRemote, type ChatRequest, chatSegments, requestOfUrl } from "./chatLinks.ts";
import type { Block } from "./markdown.ts";

/*
 * The Claude panel as a conversation (Bart, 2026-12-22: chat bubbles): everything Claude ran in a
 * turn folds into one collapsed activity row, the files a turn changed become one card at its end,
 * and a long answer is said in several bubbles. Pure, so the panel and the tests share it.
 */

/** How a file changed: the Changes view's letters. */
export type ChangeLetter = "A" | "M" | "D" | "R";

/** A file a turn changed, as its card lists it. */
export interface TurnFile {
  path: string;
  status: ChangeLetter;
  from?: string;
}

/** What the conversation draws, in order. */
export type ConversationEntry =
  /** An item drawn as it is (a message, a question waiting, a plan, a divider…). */
  | { type: "item"; index: number; item: AgentItem }
  /** A turn's tool calls (and the questions they asked, answered): one collapsed row, where the first one ran. */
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
 * The entries of a conversation (or of a parallel step's transcript). A turn's tool calls fold into one
 * activity, drawn where the first of them ran: Claude's words between them don't break it (the steps
 * would be a row between every two bubbles). Your messages, plans, checkpoints, dividers and parallel
 * groups start another. "Changed" lines (`file`) and edit tools become the turn's files, drawn once
 * where the turn ends (with its end line) or, while it runs, last (an edit once it is done).
 */
export function conversationEntries(items: readonly AgentItem[]): ConversationEntry[] {
  const { asked, toolIds } = answers(items);
  const out: ConversationEntry[] = [];
  let run: Extract<ConversationEntry, { type: "activity" }> | undefined;
  let files: string[] = [];
  const step = (index: number, item: AgentItem) => {
    if (!run) out.push((run = { type: "activity", key: `a${index}`, steps: [], running: false }));
    run.steps.push({ index, item });
    if (item.kind === "tool" && item.status === "running") run.running = true;
  };
  const addFile = (p: string | undefined) => {
    if (p && !files.includes(p)) files.push(p);
  };
  items.forEach((it, index) => {
    switch (it.kind) {
      case "tool": {
        const answer = asked.get(it.id);
        // a call waiting for your answer: its question card stands for it
        if (answer === "waiting") return;
        step(index, it);
        if (EDIT_TOOLS.has(it.name) && it.status === "done" && answer !== "denied") addFile(pathOf(it.summary)); // written (not while it runs)
        return;
      }
      case "permission":
        if (it.state === "waiting" || it.questions) out.push({ type: "item", index, item: it });
        else if (!toolIds.has(it.id)) step(index, it); // answered, with no call of its own
        return;
      case "file": {
        // git's last look, just after the end: still that turn's
        const at = out.at(-1);
        if (at?.type === "files" && at.end) {
          if (!at.paths.includes(it.path)) at.paths = [...at.paths, it.path];
        } else addFile(it.path);
        return;
      }
      case "text":
      case "note":
      case "error":
        out.push({ type: "item", index, item: it });
        return;
      case "user":
        run = undefined;
        files = [];
        out.push({ type: "item", index, item: it });
        return;
      case "end":
        run = undefined;
        out.push({ type: "files", key: `f${index}`, paths: files, end: { index, item: it } });
        files = [];
        return;
      default:
        run = undefined;
        out.push({ type: "item", index, item: it });
    }
  });
  if (files.length) out.push({ type: "files", key: "f-open", paths: files });
  return out;
}

/** Who an entry is from: consecutive ones of Claude's share one avatar. */
export function entrySide(e: ConversationEntry): "you" | "claude" | "between" {
  if (e.type !== "item") return "claude";
  const k = e.item.kind;
  return k === "user" ? "you" : k === "note" || k === "loop" || k === "parallel" ? "between" : "claude";
}

/** A folder of a turn's files, as its card groups them. */
export interface FileFolder {
  /** "" for files at the project's root. */
  dir: string;
  files: TurnFile[];
}

/** Files by folder, folders and files in alphabetical order. */
export function filesByFolder(files: readonly TurnFile[]): FileFolder[] {
  const by = new Map<string, TurnFile[]>();
  for (const f of files) {
    const dir = f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : "";
    by.set(dir, [...(by.get(dir) ?? []), f]);
  }
  return [...by.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([dir, fs]) => ({ dir, files: fs.sort((a, b) => a.path.localeCompare(b.path)) }));
}

/** More requests than this in one turn is a list Claude talks about, not something it made: no cards. */
const CARDS_MAX = 2;

/**
 * The pull / merge requests a turn's answers link to, by the item that names each first: shown as a
 * card under that bubble. Only the project's own (`requestOfUrl`), each once a turn.
 */
export function requestCards(items: readonly AgentItem[], remote: ChatRemote | undefined): Map<number, ChatRequest[]> {
  const out = new Map<number, ChatRequest[]>();
  if (!remote) return out;
  let turn: { index: number; r: ChatRequest }[] = [];
  const close = () => {
    if (turn.length <= CARDS_MAX) for (const { index, r } of turn) out.set(index, [...(out.get(index) ?? []), r]);
    turn = [];
  };
  items.forEach((it, index) => {
    if (it.kind === "user") close();
    if (it.kind !== "text" || !it.text.includes("http")) return;
    for (const s of chatSegments(it.text)) {
      const r = "url" in s ? requestOfUrl(s.url, remote) : undefined;
      if (r && !turn.some((t) => t.r.url === r.url)) turn.push({ index, r });
    }
  });
  close();
  return out;
}

/** An answer's blocks as the bubbles it's said in: a heading starts one, a rule ends one. */
export function answerBubbles(blocks: readonly Block[]): Block[][] {
  const out: Block[][] = [];
  let now: Block[] = [];
  const flush = () => {
    if (now.length) out.push(now);
    now = [];
  };
  for (const b of blocks) {
    if (b.kind === "hr") {
      flush();
      continue;
    }
    if (b.kind === "h" && now.some((x) => x.kind !== "h")) flush();
    now.push(b);
  }
  flush();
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

/** The last part of a path. */
export const base = (p: string) => p.split(/[\\/]/).filter(Boolean).at(-1) ?? p;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** One step in words: "Edited Button.tsx", "Ran bun test". */
export function stepText(it: AgentItem, running = false): string {
  if (it.kind === "permission" && it.local) return `${it.summary}: ${it.state === "allowed" ? "allowed" : "skipped"}`;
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

/**
 * The collapsed row's words: the call running now while it's the last thing said (`live`), a single step
 * as itself, else how many steps the turn took ("Worked through 7 steps"; what they were: `activitySummary`).
 */
export function activityLabel(steps: readonly { item: AgentItem }[], live: boolean): string {
  if (steps.length === 1 || (live && steps.some((s) => s.item.kind === "tool" && s.item.status === "running"))) return activitySummary(steps).text;
  return `Worked through ${steps.length} steps`;
}
