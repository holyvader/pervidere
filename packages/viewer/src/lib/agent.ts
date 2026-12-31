import { WORKTREE_FENCE } from "@pervidere/schema";
import { hasDesignLink } from "@pervidere/schema/designs";
import type { AgentConversationRecord, AgentEngine, AgentEvent, AgentHistory, AgentLimit, AgentMode, AgentAlways, AgentForm, AgentQuestion, AgentStatus, AgentTodo, AgentTokens, ForkLane, McpCommand } from "@pervidere/schema";
import { create } from "zustand";
import { chooseAssistant, nameOf, TOOL_NAME, useAssistants } from "./assistants.ts";
import { detailsShown, useExplorer } from "../store.ts";
import { readNdjson } from "./api.ts";
import { isComparison } from "./diff.ts";
import { readSetting, writeSetting } from "./settings.ts";
import { fetchSuggestion } from "./suggestion.ts";
import { sendableAgent, sendableSkillsOff } from "./agentLibrary.ts";
import { type AgentFile, attachmentsPayload, FILES_ONLY_PROMPT, fitAttachments, forgetLocal, keptFile, readAttachment } from "./agentFiles.ts";
import { type AgentRef, codeRef, refsOf, withRefs } from "./agentRefs.ts";
import { useCodeEditor } from "./codeEditor.ts";
import { pointedNow } from "./pointed.ts";
import type { ContractsItem, SentContracts } from "./contractsTurn.ts";
import { openView, read } from "./projects.ts";
import { isFolder } from "../graph/drawn.ts";
import { goesAlone, isReport } from "./slashCommands.ts";
import { flowFileHooks } from "./flowFiles.ts";
import { FRESH_MS, freshIds, GLIDE_MS, mergeTick, nextActiveFile, type Tick, TICK_MS, userBusy } from "./followClaude.ts";
import { fetchSnapshot } from "./snapshotLoad.ts";

/**
 * Claude Code on the open project (both servers' /api/agent, scanner/src/agent.ts): a turn streams
 * AgentEvents; with `snapshot`, the server reads the open snapshot again as files change and sends
 * `refresh` events, which `followRefresh` puts under the diagram.
 */

/** How long to wait for what's installed (a slow login shell takes 5 s there): then the panel offers to look again, never an endless spinner. */
const STATUS_TIMEOUT_MS = 15_000;

export async function fetchAgentStatus(refresh = false): Promise<AgentStatus> {
  // the other assistants' tools are looked for only while they're on
  const others = useAssistants.getState().on.filter((e) => e !== "claude");
  const q = [...(refresh ? ["refresh=1"] : []), ...(others.length ? [`engines=${others.join(",")}`] : [])].join("&");
  const res = await fetch(`/api/agent${q ? `?${q}` : ""}`, { signal: AbortSignal.timeout(STATUS_TIMEOUT_MS) }).catch((e: Error) => {
    throw e.name === "TimeoutError" ? new Error("It took too long to answer.") : e;
  });
  if (!res.ok) throw new Error(`Couldn't ask what's installed (${res.status})`);
  return (await res.json()) as AgentStatus;
}

export interface AgentTurn {
  /** The project folder (the open snapshot's rootDir). */
  path: string;
  prompt: string;
  /** Who works (default: Claude). */
  engine?: AgentEngine;
  /** Continues the session a `session` event named. */
  resume?: string;
  model?: string;
  /** The open snapshot's file: the diagram follows the edits. */
  snapshot?: string;
  baseline?: string;
  mode?: AgentMode;
  agent?: string;
  skillsOff?: string[];
  /** The thread (default Main). */
  thread?: string;
  effort?: string;
  instructions?: string;
  /** A loop's parallel step (a lane of the thread: several run at once). */
  lane?: string;
  /** The one path a lane's edit tools may write (project-relative). */
  scope?: string;
  /** Images and files sent with the message (lib/agentFiles.ts). */
  attachments?: { id: string; name: string; type: string; data: string }[];
  /** A writer lane's fork: it runs in its own copy of the project (lib/forks.ts). */
  fork?: string;
  /** A new id: the turn goes on through a window reload, and the page takes it back (`resumeTurns`). None: it ends with the page. */
  turn?: string;
  /** Work out what may be written next, once it has answered (lib/suggestion.ts asks for it). */
  suggest?: boolean;
  /** The conversation has a link to a claude.ai design: Claude may read it (the message alone is looked at by the server). */
  designs?: boolean;
}

/**
 * How turns reach threads (lib/threads.ts fills these in): the thread on screen, and how a thread's
 * conversation changes wherever it is kept. Without threads loaded: the open project's Main.
 */
export const threadHooks = {
  key: (): { root: string; thread: string } | undefined => {
    const root = useExplorer.getState().snapshot?.rootDir;
    return root ? { root, thread: "main" } : undefined;
  },
  /** The conversation holding an item (a flow's run is on screen in its own view): the one in the panel first. */
  of: (_id: string): { root: string; thread: string } | undefined => threadHooks.key(),
  update: (_root: string, _thread: string, fn: (c: AgentState) => Partial<AgentState>) => useAgent.setState(fn),
  get: (_root: string, _thread: string): AgentState => useAgent.getState(),
  /** A turn ended (the thread's tab may become "done, not seen yet"). */
  ended: (_root: string, _thread: string) => {},
  /** The folder a thread's turns run in (an isolated thread's worktree: lib/threads.ts). */
  cwdOf: (root: string, _thread: string): string => root,
  /** AI settings for a turn (lib/aiSettings.ts). */
  settings: (_root: string): { model?: string; effort?: string; instructions?: string } => ({}),
  /** The mode a project's messages start in, by its AI settings. */
  mode: (_root: string): AgentMode | undefined => undefined,
};
/** A chat in its assistant's own program (lib/chatTerminal.ts fills these in): the app sends nothing into its conversation then. */
export const chatTerminalHooks = {
  /** The chat is in a terminal now. */
  holds: (_root: string, _thread: string): boolean => false,
  /** Text for the message box goes where one types there, unsent. */
  write: (_text: string) => {},
  /** Back to the chat, without asking (the chat closes, its folder goes). */
  leave: async (_root: string, _thread: string): Promise<void> => {},
  /** It asks about an edit. */
  waits: (_root: string, _thread: string): boolean => false,
};
const inTerminal = (key = threadHooks.key()) => !!key && chatTerminalHooks.holds(key.root, key.thread);
/** An element or lines the way each of these programs reads a file named in a message. */
export const atRef = (r: AgentRef) => `@${r.path}${r.lines ? `#L${r.lines[0]}-${r.lines[1]}` : ""} `;

/** A turn as the contracts' check sees it (lib/contractsGuard.ts). */
export interface GuardTurn {
  key: { root: string; thread: string };
  text: string;
  refs: readonly AgentRef[];
  /** The session it goes on in. */
  session?: string;
  /** It's the conversation on screen. */
  onScreen: boolean;
  signal: AbortSignal;
  cur: () => AgentState;
  apply: (fn: (c: AgentState) => Partial<AgentState>) => void;
}
export interface TurnGuard {
  /** Text the assistant gets after the message, and what it was. */
  add?: string;
  sent?: SentContracts;
  /** The message reached a session. */
  delivered: (session: string | undefined) => void;
  /** After a turn: what must go back to the assistant, if anything. */
  check: () => Promise<string | undefined>;
}
export const guardHooks: { start?: (t: GuardTurn) => Promise<TurnGuard | undefined> } = {};
/** The MCP servers' commands, as a conversation tells them (lib/mcp.ts). */
export const mcpHooks: { commands?: (root: string, commands: McpCommand[]) => void } = {};
/** Questions the app itself asks in the conversation (not the assistant's), by id. */
export const localAsks = new Map<string, (answer: "yes" | "always" | "no") => void>();
/** The running turns, by `<root>\n<thread>`, and lanes by `<root>\n<thread>\n<lane>` (each its own stream: a switch never aborts one). */
const turns = new Map<string, AbortController>();
/** Who works in each running turn. */
const turnEngines = new Map<string, AgentEngine>();
/** Whether a thread has a turn running: its own or any lane (A11). */
export const turnRunning = (root: string, thread: string) => {
  const k = `${root}\n${thread}`;
  for (const t of turns.keys()) if (t === k || t.startsWith(`${k}\n`)) return true;
  return false;
};
const within = (a: string, b: string) => a === b || b.startsWith(a.endsWith("/") ? a : `${a}/`);
/**
 * Whether a turn of Main runs in `dir` (or a folder inside it, or one it's inside), its conversation on
 * screen or not (S5). Only Main's turns send `refresh` events: another thread's never read the project again.
 */
export function mainWorkingIn(dir: string): boolean {
  for (const k of turns.keys()) {
    const [root, thread] = k.split("\n") as [string, string];
    if (thread !== "main") continue;
    const cwd = threadHooks.cwdOf(root, thread);
    if (within(cwd, dir) || within(dir, cwd)) return true;
  }
  return false;
}

/**
 * The other thread whose turn runs in this one's folder (or one inside it, or around it): the threads of a
 * folder share it, so they take turns (the server refuses a second turn there).
 */
export function folderHolder(key: { root: string; thread: string }): { root: string; thread: string } | undefined {
  const dir = threadHooks.cwdOf(key.root, key.thread);
  for (const k of turns.keys()) {
    const [root, thread] = k.split("\n") as [string, string];
    if (root === key.root && thread === key.thread) continue;
    const cwd = threadHooks.cwdOf(root, thread);
    if (within(cwd, dir) || within(dir, cwd)) return { root, thread };
  }
  return undefined;
}

/** A flow's step waits until no other thread works in its folder (it can't be put in a queue: the flow is at that step). */
async function folderFree(key: { root: string; thread: string }, signal: AbortSignal) {
  while (!signal.aborted && folderHolder(key)) await new Promise((ok) => setTimeout(ok, 200));
}

/** What an answer with a worktree block asks for (lib/chatWorktree.ts): the app makes it and goes on there. */
export const worktreeHooks: { asked?: (key: { root: string; thread: string }, text: string, turn: { engine: AgentEngine; mode: AgentMode; model?: string }) => Promise<void> } = {};
const ASKS_WORKTREE = new RegExp(`^[ \\t]*\`\`\`${WORKTREE_FENCE}\\b`, "m");

/** Who the running flow goes with (it keeps its conversation's assistant to the end). */
const flowEngine = (): AgentEngine | undefined => {
  const at = useAgent.getState().loopAt;
  return at && engineOf(threadHooks.get(at.root, at.thread));
};
/** Whether an assistant works now, in any thread (a flow between two turns too): it can't be turned off then. */
export const engineWorking = (e: AgentEngine): boolean => [...turns.keys()].some((k) => (turnEngines.get(k) ?? "claude") === e) || e === flowEngine();

/** A turn the server refused before it started: its HTTP status (429: no free slot, 409: busy…). */
export class TurnRefused extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Runs one turn; resolves when the stream ends (after `done`). Aborting the signal stops the session. */
export async function runAgentTurn(turn: AgentTurn, onEvent: (e: AgentEvent) => void, signal?: AbortSignal): Promise<void> {
  const res = await fetch("/api/agent", { signal, method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(turn) });
  if (!res.ok || !res.body) {
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    throw new TurnRefused(data.error ?? `Couldn't start ${nameOf(turn.engine ?? "claude")} (${res.status})`, res.status);
  }
  await readNdjson<AgentEvent>(res.body, onEvent);
}

/** Takes a turn back after a reload: its events after the first `after`, then the live ones. False: it's gone, or another window has it. */
async function attachTurn(turn: string, after: number, onOpen: () => void, onEvent: (e: AgentEvent) => void, signal: AbortSignal): Promise<boolean> {
  const res = await fetch("/api/agent/attach", { signal, method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ turn, after }) });
  if (!res.ok || !res.body) return false;
  onOpen();
  await readNdjson<AgentEvent>(res.body, onEvent);
  return true;
}

const post = async (path: string, body: unknown) => {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error ?? `${path} failed (${res.status})`);
  return data;
};

/** Answers a `permission` event (`message`: the answers, or why not; `always`: with the rules it offered). */
export const answerPermission = (id: string, allow: boolean, message?: string, always?: boolean) => post("/api/agent/permission", { id, allow, message, always }).then(() => undefined);

/** Stops a thread's session (its stream then ends with `cancelled`, `done`). */
export const stopAgent = (path?: string, thread?: string) => post("/api/agent/stop", path ? { path, thread } : {}).then((d) => (d as { stopped?: boolean }).stopped === true);

// Refreshes are loaded in order; while one loads, newer ones wait and are merged: only the newest
// snapshot is shown, with every changed file since the last one shown (new elements come from those).
let loading: Promise<void> | undefined;
let queued: { file: string; files: Set<string>; diff?: Extract<AgentEvent, { type: "refresh" }>["diff"] } | undefined;

let lastGlide = 0;
/** The files of the turn's bursts (set while a turn runs): the diagram fits them once at its end. */
let turnBurst: Set<string> | undefined;

/** A turn starts: the diagram counts what it brings and leaves out (D9), and its bursts. */
function followTurnStart() {
  turnBurst = new Set();
  useExplorer.getState().followTurn("start");
}

/**
 * A turn ended: once its last refresh is on screen, the one notice of what the diagram left out (D9),
 * and after a burst the one camera fit (Follow on, the user not busy) to what it touched.
 */
async function followTurnEnd() {
  while (loading) await loading;
  const files = turnBurst;
  turnBurst = undefined;
  const st = useExplorer.getState();
  st.followTurn("end");
  if (!files?.size || !useAgent.getState().follow || userBusy() || !st.snapshot) return;
  const ids = st.visible.filter((id) => !isFolder(id) && files.has(st.snapshot!.nodes[id]?.filePath ?? ""));
  if (ids.length) {
    st.addNodes([], { fit: true, fitTo: ids });
    lastGlide = Date.now();
  }
}
let tickTimer: ReturnType<typeof setTimeout> | undefined;
let freshTimer: ReturnType<typeof setTimeout> | undefined;

/** A refresh's elements: `fresh` for FRESH_MS, one tick per TICK_MS (faster ones merge into the next). */
function freshTick(ids: string[], files: string[]) {
  // nothing in it (a turn's last refresh, a discard's): no tick, so the last one's tints keep their time
  if (!ids.length && !files.length) return;
  const { tick: prev } = useAgent.getState();
  const { tick, merged } = mergeTick(prev, ids, files, Date.now());
  if (!merged) publish(tick);
  else {
    // the window's end sends the union as a new tick
    useAgent.setState({ tick: { ...tick } });
    clearTimeout(tickTimer);
    tickTimer = setTimeout(() => publish({ ...useAgent.getState().tick!, n: useAgent.getState().tick!.n + 1, at: Date.now() }), Math.max(0, tick.at + TICK_MS - Date.now()));
  }
}
function publish(tick: Tick) {
  useAgent.setState({ tick, fresh: tick.ids });
  clearTimeout(freshTimer);
  freshTimer = setTimeout(() => useAgent.setState({ fresh: [] }), FRESH_MS);
}

/** Puts a `refresh` event's snapshot under the open diagram (ignored if another project or view is open by then). */
/** A turn's refresh is still being read onto the screen (its last one lands after the turn's stream ends). */
export const followLoading = () => !!loading || !!queued;

export function followRefresh(e: Extract<AgentEvent, { type: "refresh" }>): Promise<void> {
  if (queued && queued.file === e.file) {
    for (const f of e.files) queued.files.add(f);
    queued.diff = e.diff;
  } else queued = { file: e.file, files: new Set(e.files), diff: e.diff };
  if (!loading)
    loading = (async () => {
      while (queued) {
        const { file, files, diff } = queued;
        queued = undefined;
        try {
          // Claude's changes since the conversation started, on the working tree (in memory only)
          const snapshot = await fetchSnapshot(file, diff);
          // the camera glides to the edit only with Follow on, at most every few seconds, never while the
          // user moves, never in a burst (it only recolours: the camera fits once at the turn's end)
          const a = useAgent.getState();
          const now = Date.now();
          const ids = freshIds(snapshot, files);
          const burst = files.size > 0 && mergeTick(a.tick, ids, [...files], now).tick.burst;
          if (burst && turnBurst) for (const f of files) turnBurst.add(f);
          const glide = a.follow && !burst && !userBusy(now) && now - lastGlide >= GLIDE_MS;
          useExplorer.getState().followSnapshot(snapshot, file, [...files], glide);
          if (glide && files.size) lastGlide = now;
          if (useExplorer.getState().snapshotName === file) freshTick(ids, [...files]);
        } catch (err) {
          useExplorer.getState().notify(`Couldn't show ${aiName()}'s changes: ${(err as Error).message}`, "failed");
        }
      }
      loading = undefined;
    })();
  return loading;
}

// ── The conversation (the Claude panel, components/agent/AgentPanel.tsx) ─────────────────────────

/** One entry of the conversation, in order. */
export type AgentItem =
  | { kind: "user"; text: string; refs?: AgentRef[]; agent?: string; /** Images and files sent with it (no bytes: shown from the server's copy). */ files?: AgentFile[]; /** Contracts that went with it. */ contracts?: SentContracts; /** When it was sent (ms). */ at?: number }
  /** Something the app did (Keep, Discard), said in the conversation. */
  | { kind: "note"; text: string; /** What a tool printed: shown as it is. */ output?: boolean }
  /** Claude's text (whole: streamed text is `draft` until it is). */
  | { kind: "text"; text: string }
  | { kind: "tool"; id: string; name: string; summary: string; status: "running" | "done" | "failed" }
  /** A file changed outside Claude's edit tools (Bash: a codegen, sed…), seen by the server's watcher. */
  | { kind: "file"; path: string }
  | { kind: "permission"; id: string; tool: string; summary: string; input: string; truncated?: number; blockedPath?: string; questions?: AgentQuestion[]; freeReply?: boolean; form?: AgentForm; always?: AgentAlways; /** What was answered, a line a question (Claude's own questions only). */ answers?: string[]; /** Asked by Pervidere, not the assistant (`localAsks`). */ local?: true; state: "waiting" | "allowed" | "denied" }
  /** The contracts checked after a turn (lib/contractsGuard.ts). */
  | ContractsItem
  /** A turn ended: finished (`ok`), failed (`text` says why) or stopped. */
  | { kind: "end"; ok: boolean; stopped?: boolean; text?: string; costUsd?: number; ms?: number; plan?: boolean; tokens?: AgentTokens; /** When the turn ended (ms). */ at?: number }
  | { kind: "error"; text: string }
  /** A finished plan (plan mode): Implement / Revise on the latest one. */
  | { kind: "plan"; id: string; text: string }
  /** A loop's step, drawn as a divider (`step`: a loop graph's step label). */
  | { kind: "loop"; iteration: number; max: number; phase: LoopPhase; detail?: string; step?: string; /** A parallel group's closing divider: `<step> · <detail>`. */ close?: boolean; /** A8: files changed outside the handoff folder during the group. */ outside?: string[] }
  /** A loop graph's checkpoint: waits for the owner's Approve / Request changes (components/agent/CheckpointCard.tsx). */
  | { kind: "checkpoint"; id: string; step: string; text: string; state: "waiting" | "approved" | "changes" | "skipped"; reply?: string; /** An action asks before it does it: the word of its button. */ yes?: string; /** The checkpoint has no connection for changes: the step that gets them, or none (lib/loopGraph.ts, `changesTo`). */ changes?: { to?: string } }
  /** A loop graph's parallel group (components/agent/ParallelBlock.tsx): one row per branch, each lane's transcript in `lanes` (`<id>/<branch>`). `outside`: project files changed outside the handoff folder meanwhile (A8). */
  | {
      kind: "parallel";
      id: string;
      step: string;
      round: number;
      max: number;
      lanes: string[];
      state: "running" | "done";
      outside?: string[];
      /** Its writers' fork (lib/forks.ts): while the server holds it open, the block's finish card shows. */
      fork?: string;
      /** The merge call runs (the footer and the pill say so). */
      merging?: boolean;
      /** Why the fork is still open: stopped, a step broke, or the server's refusal of the merge. */
      forkReason?: string;
      /** The server's note after a finish (a branch left as it was…). */
      forkNote?: string;
    };

/** How a parallel step stands (its row's status word). */
export type LaneState = "queued" | "working" | "approved" | "changes" | "finished" | "failed" | "stopped";
/** A parallel step's own transcript and row (kept beside the conversation, never in its items). */
export interface Lane {
  items: AgentItem[];
  draft: string;
  state: LaneState;
  label: string;
  agent?: string;
  model?: string;
  startedAt?: number;
  endedAt?: number;
  costUsd?: number;
  /** Its handoff file, when it writes one. */
  file?: string;
  /** The first line of an error result. */
  error?: string;
  /** A writer: it edits its own copy (a worktree), merged when the group ends. */
  tree?: boolean;
  /** Its copy is being made (before the fork exists). */
  preparing?: boolean;
  /** How many files it changed in its copy (A9: never the thread's changes). */
  copyFiles?: number;
  /** What became of its copy (the fork's lane once closed) and the fork's base (A4). */
  merge?: { outcome: NonNullable<ForkLane["outcome"]>; files?: string[]; conflicts?: string[]; with?: string; branch: string; base: string };
}

export type LoopPhase = "work" | "check" | "wait" | "approved" | "passed" | "failed" | "max" | "stopped";

export interface Conversation {
  items: AgentItem[];
  /** Claude's text as it streams, until its `text` event. */
  draft: string;
  sessionId?: string;
  /** Whose session that is (none said: Claude's, the only one before there were others). */
  engine?: AgentEngine;
  /** The assistant picked for the next message. */
  pick?: AgentEngine;
  model?: string;
  /** How hard the assistant thinks, picked for this conversation (none: as the AI settings say). */
  effort?: Effort;
  /** Files Claude changed in this conversation (project-relative), newest last. */
  changed: string[];
  /** Why the diagram couldn't follow the last edits (cleared by the next refresh). */
  followError?: string;
  /** The project before Claude's first edit: later turns compare with it too. */
  baseline?: { id: string; at: string; sha?: string };
  /** Claude's task list (TodoWrite), the latest. */
  todos?: AgentTodo[];
  /** Parallel steps' transcripts, by `<block id>/<branch id>`. */
  lanes?: Record<string, Lane>;
  /** What the check of the contracts does now, after a turn. */
  checking?: string;
  /** Messages written while Claude worked: sent one by one as turns end (or now, by Send now). */
  queue?: QueuedMessage[];
  /** The turn going on that a reload can take back, and how many of its events are in here (`resumeTurns`). */
  turn?: { id: string; seen: number };
  /** Claude has answered and the turn is still open (background work, the diagram's last read): it isn't working. */
  answered?: boolean;
  /** What Claude left running in the background, in words. */
  background?: string[];
  /** What you may write next, as the assistant guesses (lib/suggestion.ts): until the next message, never kept. */
  suggestion?: string;
}

/** A message waiting for the turn going on to end. */
export interface QueuedMessage {
  id: string;
  text: string;
  /** Images and files that go with it. */
  files?: AgentFile[];
  /** What was attached or pointed at when it was written (not when it's sent). */
  refs?: AgentRef[];
  /** The mode it was written with, outside the panel (`sendTo`); else the composer's when it's sent. */
  mode?: AgentMode;
}

/** A conversation with nothing in it. Every field is listed (undefined too): zustand merges a `set`, so a field left out would keep the last conversation's value. */
export const EMPTY_CONVERSATION: Required<Pick<Conversation, "items" | "draft" | "changed">> & { [K in "sessionId" | "engine" | "pick" | "model" | "effort" | "followError" | "baseline" | "todos" | "lanes" | "queue" | "checking" | "turn" | "answered" | "background" | "suggestion"]: undefined } & { activeFile: undefined } = {
  items: [],
  draft: "",
  changed: [],
  sessionId: undefined,
  engine: undefined,
  pick: undefined,
  model: undefined,
  effort: undefined,
  followError: undefined,
  baseline: undefined,
  todos: undefined,
  lanes: undefined,
  queue: undefined,
  checking: undefined,
  turn: undefined,
  answered: undefined,
  background: undefined,
  suggestion: undefined,
  activeFile: undefined,
};

/** Whether the turn going on (since the last message) showed a plan: it then ends as "Plan ready". */
const planned = (items: readonly AgentItem[]) => {
  for (let i = items.length - 1; i >= 0; i--) {
    const k = items[i]!.kind;
    if (k === "plan") return true;
    if (k === "user") return false;
  }
  return false;
};
/** The end of a turn that showed a plan: ready, never an error. */
const planEnd = (c: Conversation, e?: { costUsd?: number; ms?: number; tokens?: AgentTokens }): Conversation => ({ ...c, draft: "", items: [...c.items, { kind: "end", ok: true, plan: true, ...(e?.costUsd ? { costUsd: e.costUsd } : {}), ...(e?.ms !== undefined ? { ms: e.ms } : {}), ...(e?.tokens ? { tokens: e.tokens } : {}) }] });

/**
 * The files Claude changed: the edit tools' list (in the order they came) merged with git's list since
 * the baseline (a `changes` event), which also has what Bash changed. A file is listed once; files only
 * git knows of come last, in its order. A file the tools named stays even when git no longer sees it
 * changed (an ignored file, or one put back as it was).
 */
export function mergeChanged(tools: readonly string[], fromGit: readonly string[]): string[] {
  const have = new Set(tools);
  return [...tools, ...fromGit.filter((f) => !have.has(f) && (have.add(f), true))];
}

/** Whether this turn (since the last message sent) already has a line for the file changed outside the edit tools. */
function saidThisTurn(items: readonly AgentItem[], path: string): boolean {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!;
    if (it.kind === "user") return false;
    if (it.kind === "file" && it.path === path) return true;
  }
  return false;
}

/** A turn's end, with the time it came (the reducer is pure, so the time is put in here). */
const timed = (before: Conversation, after: Conversation, at = Date.now()): Conversation => {
  const end = after.items.at(-1);
  if (end?.kind !== "end" || end.at !== undefined || after.items.length === before.items.length) return after;
  return { ...after, items: [...after.items.slice(0, -1), { ...end, at }] };
};

/** A conversation after one event (pure: the store and the tests use it). */
/** Says that the conversation was summarised. */
function compactedNote(e: Extract<AgentEvent, { type: "compacted" }>): string {
  const k = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
  const size = e.before && e.after ? ` from ${k(e.before)} to ${k(e.after)} tokens` : e.before ? ` (it had ${k(e.before)} tokens)` : "";
  return `${e.auto ? "The conversation got long, so it was summarised" : "Conversation summarised"}${size}. It goes on from the summary.`;
}

export function reduceAgent(c: Conversation, e: AgentEvent): Conversation {
  const next = reduceItems(c, e);
  if (e.type === "background") return { ...next, background: e.tasks.length ? e.tasks : undefined };
  const answered = e.type === "result" ? true : e.type === "delta" || e.type === "text" || e.type === "tool" || e.type === "permission" ? undefined : next.answered;
  return answered === next.answered ? next : { ...next, answered };
}

/** Claude has answered, and only what it left in the background keeps the turn open. */
export const onlyBackground = (s: Pick<Conversation, "answered" | "background"> & { running: boolean }): boolean => s.running && !!s.answered && !!s.background?.length;
/** Claude is at work (not: its background commands). */
export const isWorking = (s: Pick<Conversation, "answered" | "background"> & { running: boolean }): boolean => s.running && !onlyBackground(s);

function reduceItems(c: Conversation, e: AgentEvent): Conversation {
  const update = <K extends AgentItem["kind"]>(kind: K, id: string, patch: Partial<Extract<AgentItem, { kind: K }>>) => ({
    ...c,
    items: c.items.map((it) => (it.kind === kind && "id" in it && it.id === id ? { ...it, ...patch } : it)),
  });
  switch (e.type) {
    case "session":
      return { ...c, sessionId: e.sessionId, model: e.model };
    // for the "/" list, not the conversation (mcpHooks)
    case "mcp_commands":
      return c;
    case "delta":
      return { ...c, draft: c.draft + e.text };
    case "text":
      return { ...c, draft: "", items: [...c.items, { kind: "text", text: e.text }] };
    case "compacted":
      return { ...c, items: [...c.items, { kind: "note", text: compactedNote(e) }] };
    case "tool":
      return { ...c, items: [...c.items, { kind: "tool", id: e.id, name: e.name, summary: e.summary, status: "running" }] };
    case "tool_result":
      return update("tool", e.id, { status: e.error ? "failed" : "done" });
    case "file": {
      const changed = [...c.changed.filter((f) => f !== e.path), e.path];
      // a line once per turn: git's list (a `changes` event) may have named the file before the watcher did
      return e.tool === "watch" && !saidThisTurn(c.items, e.path) ? { ...c, changed, items: [...c.items, { kind: "file", path: e.path }] } : { ...c, changed };
    }
    case "changes": {
      // git's list (AI1): files a Bash command changed join the edit tools' list, each once, newest last
      const added = e.files.filter((f) => !c.changed.includes(f));
      if (!added.length) return c;
      return { ...c, changed: mergeChanged(c.changed, e.files), items: [...c.items, ...added.map((path) => ({ kind: "file" as const, path }))] };
    }
    case "permission":
      return { ...c, items: [...c.items, { kind: "permission", id: e.id, tool: e.tool, summary: e.summary, input: e.input, ...(e.questions ? { questions: e.questions } : {}), ...(e.freeReply ? { freeReply: true } : {}), ...(e.form ? { form: e.form } : {}), ...(e.always ? { always: e.always } : {}), ...(e.truncated ? { truncated: e.truncated } : {}), ...(e.blockedPath ? { blockedPath: e.blockedPath } : {}), state: "waiting" }] };
    case "permission_done":
      return update("permission", e.id, { state: e.allowed ? "allowed" : "denied", ...(e.answers ? { answers: e.answers } : {}) });
    case "refresh":
      return c.followError ? { ...c, followError: undefined } : c;
    case "refresh_error":
      return { ...c, followError: e.message };
    case "baseline":
      return { ...c, baseline: { id: e.id, at: e.at, ...(e.sha ? { sha: e.sha } : {}) } };
    case "result":
      if (planned(c.items)) return c.items.at(-1)?.kind === "end" ? c : planEnd(c, e);
      // a finished turn's text is already in the conversation; a failed one says why
      return { ...c, draft: "", items: [...c.items, { kind: "end", ok: e.ok, ...(e.ok ? {} : { text: e.text }), costUsd: e.costUsd, ms: e.ms, ...(e.tokens ? { tokens: e.tokens } : {}) }] };
    case "cancelled":
      if (planned(c.items)) return c.items.at(-1)?.kind === "end" ? c : planEnd(c);
      return { ...c, draft: "", items: [...c.items, { kind: "end", ok: false, stopped: true }] };
    case "error":
      if (planned(c.items)) return c.items.at(-1)?.kind === "end" ? c : planEnd(c);
      return { ...c, draft: "", items: [...c.items, { kind: "error", text: e.message }] };
    case "plan":
      return { ...c, draft: "", items: [...(c.draft ? [...c.items, { kind: "text" as const, text: c.draft }] : c.items), { kind: "plan", id: e.id, text: e.text }] };
    case "todos":
      return { ...c, todos: e.items };
    case "limits":
      return c; // the plan's, not the conversation's (noteLimits)
    case "background":
    case "flow_files":
      return c;
    case "done":
      return c.draft ? { ...c, draft: "", items: [...c.items, { kind: "text", text: c.draft }] } : c;
  }
}

/** Threads whose next queued message goes even after a stop (Send now). */
const sendNow = new Set<string>();
const dropQueued = (q: QueuedMessage[] | undefined, id: string) => {
  const rest = (q ?? []).filter((m) => m.id !== id);
  return rest.length ? rest : undefined;
};

/** Threads whose queue waits for another thread's turn in the same folder. */
const held = new Set<string>();
/** A turn ended: the messages that waited for the folder, unless a flow works there between its turns. */
export function drainHeld() {
  const { loopAt } = useAgent.getState();
  for (const tk of [...held]) {
    const [root, thread] = tk.split("\n") as [string, string];
    if (loopAt) {
      const [a, b] = [threadHooks.cwdOf(loopAt.root, loopAt.thread), threadHooks.cwdOf(root, thread)];
      if (within(a, b) || within(b, a)) continue;
    }
    held.delete(tk);
    drainQueue({ root, thread });
  }
}

/**
 * A turn ended: the thread's first queued message is sent — not after a stop you asked for (the
 * queue waits, each message with its Send now), nor while a turn, a loop or a question holds it.
 */
export function drainQueue(key: { root: string; thread: string }, stopped = false) {
  const tk = `${key.root}\n${key.thread}`;
  const forced = sendNow.delete(tk);
  if (stopped && !forced) return;
  const c = threadHooks.get(key.root, key.thread);
  const next = c.queue?.[0];
  if (!next || inTerminal(key) || turnRunning(key.root, key.thread) || loopHere(useAgent.getState(), key)) return;
  if (folderHolder(key)) return void held.add(tk);
  threadHooks.update(key.root, key.thread, (s) => ({ queue: dropQueued(s.queue, next.id) }));
  const shown = threadHooks.key();
  const onScreen = shown?.root === key.root && shown.thread === key.thread;
  void useAgent.getState().send(next.text, { ...(onScreen ? {} : { target: key }), files: next.files ?? [], refs: next.refs ?? [], ...(next.mode ? { mode: next.mode } : {}) });
}

/**
 * A message to a chat that may not be the one on screen, nor of its project (the Overview): sent, or put in
 * that chat's queue while it works or another chat works in its folder.
 */
export async function sendTo(key: { root: string; thread: string }, text: string, o: { mode?: AgentMode; engine?: AgentEngine } = {}): Promise<void> {
  await ensureHistory(key.root, key.thread);
  const { engine, mode } = o;
  if (engine) threadHooks.update(key.root, key.thread, () => ({ pick: engine }));
  const looping = loopHere(useAgent.getState(), key);
  if (looping || turnRunning(key.root, key.thread) || folderHolder(key)) {
    useAgent.getState().enqueue(text, undefined, undefined, key, mode);
    if (!looping) drainQueue(key);
    return;
  }
  await useAgent.getState().send(text, { target: key, files: [], refs: [], ...(mode ? { mode } : {}) });
}

/**
 * Claude is a view that may live in any container (lib/viewContainers.ts sets these): whether it's on
 * screen, how to put it away, and how to bring its container out when it opens.
 */
export const agentHooks = {
  /** Dock mode (lib/claudeLite.ts): true when its message box took the focus instead of the panel opening. */
  instead: () => false,
  /** The panel is asked for by name (its tab, the rail): dock mode ends. */
  classic: () => {},
  shown: () => useAgent.getState().open && detailsShown(useExplorer.getState()),
  hide: () => useAgent.getState().setOpen(false),
  unfold: () => {
    if (!detailsShown(useExplorer.getState())) useExplorer.getState().setDetailsOpen(true);
  },
};

/** ⌃⌘I: opens the panel (unfolding the sidebar), or closes it when it's open and unfolded. */
export function toggleClaude() {
  if (!useAssistants.getState().on.length) return;
  if (agentHooks.shown()) agentHooks.hide();
  else useAgent.getState().setOpen(true);
}

const LIMITS_KEY = "pervidere.claudeLimits";
/** The plan's usage meters as last reported (any thread's turn), with when. */
export interface PlanLimits {
  rows: AgentLimit[];
  at: number;
}
/**
 * Keeps the plan's meters: a full list (after a turn) replaces them, a rate-limit notice (during one)
 * updates its meter. Kept in localStorage, so the ring shows the last known state after a reload.
 */
export function noteLimits(rows: AgentLimit[], complete: boolean) {
  const prev = useAgent.getState().limits?.rows ?? [];
  const next = complete ? rows : [...prev.filter((p) => !rows.some((r) => r.kind === p.kind)), ...rows];
  const limits = { rows: next, at: Date.now() };
  writeSetting(LIMITS_KEY, limits);
  useAgent.setState({ limits });
}

const OPEN_KEY = "pervidere.agentOpen";
const FOLLOW_KEY = "pervidere.agentFollow";
const INCLUDE_KEY = "pervidere.includePointed";
const MODE_KEY = "pervidere.agentMode";
const MODEL_KEY = "pervidere.agentModel";
const SKILLS_OFF_KEY = "pervidere.agentSkillsOff";

const SUGGEST_KEY = "pervidere.suggestNext";
const ALLOW_BYPASS_KEY = "pervidere.agentAllowBypass";

/** The modes, in ⌘.'s order (Bypass only when allowed in Settings). */
export const MODES: AgentMode[] = ["ask", "plan", "default", "edit", "auto", "bypass"];
export const MODE_LABEL: Record<AgentMode, string> = { ask: "Read only", plan: "Plan", default: "Ask before edits", edit: "Accept edits", auto: "Auto", bypass: "Bypass permissions" };
/** What each mode lets Claude do, under its name in the picker. */
export const MODE_HINT: Record<AgentMode, string> = {
  ask: "Answers only: no edits, no commands",
  plan: "Researches and writes a plan to approve",
  default: "Asks you before every edit and command",
  edit: "Edits project files; asks before commands",
  auto: "A safety check approves actions; asks when unsure",
  bypass: "Nothing asks you: use with care",
};
export const MODE_PLACEHOLDER: Record<AgentMode, string> = {
  ask: "Ask about the project",
  plan: "Describe what to plan",
  default: "Ask Claude to change the project",
  edit: "Ask Claude to change the project",
  auto: "Ask Claude to change the project",
  bypass: "Ask Claude to change the project",
};
/** Claude Code's permission mode for each (what its session reports back). */
export const PERMISSION_MODE: Record<AgentMode, string> = { ask: "default", plan: "plan", default: "default", edit: "acceptEdits", auto: "auto", bypass: "bypassPermissions" };
const PERMISSION_LABEL: Record<string, string> = { default: "Ask before edits", acceptEdits: "Accept edits", plan: "Plan", auto: "Auto", bypassPermissions: "Bypass permissions", dontAsk: "Don't ask" };

/** The modes the picker offers: Bypass permissions only once allowed in Settings (or while it's the mode). */
export const modesOffered = (allowBypass: boolean, mode: AgentMode, engine: AgentEngine = "claude") => MODES.filter((m) => (m !== "bypass" || allowBypass || mode === "bypass") && (m !== "auto" || engine !== "gemini"));
/** The mode a turn of `engine` runs in: Gemini CLI has nothing like Auto's check, so it accepts edits and asks for the rest. */
export const modeFor = (mode: AgentMode, engine: AgentEngine = "claude"): AgentMode => (mode === "auto" && engine === "gemini" ? "edit" : mode);
/** `MODE_HINT` for an assistant. */
export const modeHint = (mode: AgentMode, engine: AgentEngine = "claude"): string => (mode === "auto" && engine === "codex" ? "Works in a sandbox; asks to go beyond it" : MODE_HINT[mode]);

/** A note when Claude Code started in another mode than asked (auto mode not available, settings that forbid bypass). */
export function modeMismatch(asked: AgentMode, reported: string | undefined): string | undefined {
  if (!reported || reported === PERMISSION_MODE[asked]) return undefined;
  return `${TOOL_NAME[currentEngine() ?? "claude"]} ran in ${PERMISSION_LABEL[reported] ?? reported}, not ${MODE_LABEL[asked]}: ${asked === "auto" ? "auto mode isn't available for this account or project" : asked === "bypass" ? "this project's or your own settings don't allow bypassing permissions" : "its settings chose another mode"}.`;
}

/** Sent by a plan's Implement: the plan's session goes on, in the mode picked. */
export const IMPLEMENT_PROMPT = "Implement the approved plan.";

/** Implement: Mode becomes Accept edits (or Ask before edits), and the plan's session is asked to carry it out. */
export function implementPlan(mode: AgentMode = "edit", at?: { root: string; thread: string }) {
  if (at) return void sendTo(at, IMPLEMENT_PROMPT, { mode });
  const a = useAgent.getState();
  if (a.running) return;
  a.setMode(mode);
  void a.send(IMPLEMENT_PROMPT);
}
/**
 * The assistant a conversation's next message goes to: the one picked for it, else the one whose
 * session it is, else the one picked last; the first that's on when that one is off (none on: undefined).
 */
export function engineOf(c: Pick<Conversation, "pick" | "engine" | "sessionId">, s: { on: readonly AgentEngine[]; choice: AgentEngine } = useAssistants.getState()): AgentEngine | undefined {
  const want = c.pick ?? c.engine ?? (c.sessionId ? "claude" : s.choice);
  return s.on.includes(want) ? want : s.on.includes(s.choice) ? s.choice : s.on[0];
}
/** Who a menu's entry was put to, while that entry runs (`askAs`). */
let asked: AgentEngine | undefined;
/** The assistant in use: the one a menu's entry was just put to, else the one of the conversation on screen. */
export const currentEngine = () => asked ?? engineOf(useAgent.getState());
export const aiName = () => nameOf(currentEngine());
export function useEngine(): AgentEngine | undefined {
  const s = useAssistants();
  return useAgent((a) => engineOf(a, s));
}
export const useAiName = () => nameOf(useEngine());
/** Picks the assistant the conversation on screen goes on with; new conversations start with it too. */
export function pickAssistant(e: AgentEngine) {
  if (useAgent.getState().running) return;
  chooseAssistant(e);
  useAgent.setState({ pick: e });
}
/**
 * Runs what asks an assistant, asking `e`: `run` sees it as `currentEngine()`, and the conversation it
 * leaves on screen goes on with it. `apart`: what `run` starts isn't in that conversation (a new
 * thread, a commit message), so the conversation keeps the assistant it has.
 */
export function askAs(e: AgentEngine, run: () => void, apart = false) {
  asked = e;
  try {
    run();
  } finally {
    asked = undefined;
  }
  if (!apart) pickAssistant(e);
}
/** A conversation's session when it's this assistant's (a flow goes on in it), else none. */
export const sessionOf = (c: Pick<Conversation, "engine" | "sessionId">, engine: AgentEngine) => ((c.engine ?? "claude") === engine ? c.sessionId : undefined);
/** The model picked for an assistant other than Claude. */
const ownModel = (e: AgentEngine) => useAssistants.getState().model[e] || undefined;

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];
/** The effort a turn is sent with: the conversation's, else the AI settings'. Gemini has no such setting. */
export const effortSent = (engine: AgentEngine, picked: Effort | undefined, settings: string | undefined): { effort?: string } => {
  const effort = engine === "gemini" ? undefined : (picked ?? settings);
  return effort ? { effort } : {};
};

export const MODEL_CHOICES = ["opus", "sonnet", "haiku", "fable"];

/** Overrides for one turn (the loop's reviewer turns): `resume: null` starts a new session. */
export interface SendOverrides {
  resume?: string | null;
  mode?: AgentMode;
  agent?: string;
  /** The skill a flow's step starts with: used even where it's switched off. */
  skill?: string;
  /** Who works (a flow: whoever it started with), else the conversation's assistant. */
  engine?: AgentEngine;
  /** A loop step's role model (else the composer's / the AI settings'). */
  model?: string;
  /** The thread a turn goes to when it isn't the one on screen (the agent loop's, S6): its events go to it wherever it is. */
  target?: { root: string; thread: string };
  /** Images and files for this message (a queued one's), instead of those attached in the composer. */
  files?: AgentFile[];
  /** What the message points at (`takeRefs`), instead of what's attached in the composer. */
  refs?: AgentRef[];
}

/** How a turn ended, for the loop. */
export interface TurnOutcome {
  ok: boolean;
  stopped: boolean;
  /** Claude's last text in the turn. */
  lastText?: string;
  /** The session the turn ran in (its `result` event's). */
  sessionId?: string;
}

/** Skills switched off, per project (`pervidere.agentSkillsOff`: { [rootDir]: names }). */
export const skillsOffFor = (root: string | undefined): string[] => (root ? (readSetting<Record<string, string[]>>(SKILLS_OFF_KEY, {})[root] ?? []) : []);

export interface AgentState extends Conversation {
  open: boolean;
  /** Whether Claude Code can be started here (asked when the panel first opens). */
  status?: AgentStatus;
  statusError?: string;
  /** The project this conversation is about (a snapshot's rootDir): another one starts a new conversation. */
  project?: string;
  /** A turn is running. */
  running: boolean;
  /** The claude.ai plan's usage meters, last reported (none with an API key). */
  limits?: PlanLimits;
  setOpen: (open: boolean) => void;
  checkStatus: (refresh?: boolean) => Promise<void>;
  /** Sends a message about the open project: a new session, or the same one continued (`over`: one turn's mode, agent, session). */
  send: (prompt: string, over?: SendOverrides) => Promise<TurnOutcome>;
  /** Stops the turn of the thread on screen, or of `target` (the agent loop's). */
  stop: (target?: { root: string; thread: string }) => Promise<void>;
  /** `always`: don't ask again (where the question offers it); `message`: the answers, or what to do instead. */
  answer: (id: string, allow: boolean, always?: boolean, message?: string) => Promise<void>;
  /** Puts a message in the thread's queue (Claude is working): it's sent when the turn ends. */
  enqueue: (text: string, files?: AgentFile[], refs?: AgentRef[], at?: { root: string; thread: string }, mode?: AgentMode) => void;
  /** What goes with the message being sent, as the box shows it: what's attached (then no more), and what's pointed at when that is included (lib/pointed.ts). */
  takeRefs: () => AgentRef[];
  /** Takes a message out of the queue (and returns its text; with `restoreFiles` its files and elements go back to the composer: Edit). */
  unqueue: (id: string, restoreFiles?: boolean, at?: { root: string; thread: string }) => string | undefined;
  /** Sends a queued message now: the turn going on stops, and this one goes first. */
  sendQueuedNow: (id: string, at?: { root: string; thread: string }) => Promise<void>;
  /** A new conversation (not while a turn runs). */
  reset: () => void;
  /** Diagram elements attached to the next message ("Ask Claude about this"). */
  refs: AgentRef[];
  /** Images and files attached to the next message (dropped, pasted or picked; lib/agentFiles.ts). */
  files: AgentFile[];
  /** Files being read (scaled, encoded) before they show as chips. */
  filesReading: number;
  /** Reads files into attachments of the next message (refusing what's over the limits, with a notice). */
  addFiles: (files: readonly (File | Blob)[]) => Promise<void>;
  removeFile: (id: string) => void;
  /** Bumped when the message box should take the focus (something was attached). */
  focusToken: number;
  /** Attaches elements to the next message and opens the panel on it. */
  attach: (ids: string[]) => void;
  /** Attaches lines of a file (the Code view's "Ask Claude about selection"). */
  attachLines: (file: string, from: number, to: number) => void;
  detach: (id: string) => void;
  /** Keep Claude's changes: they stay, and the next turn compares with the project as it is then. */
  keep: () => void;
  /** Discard Claude's changes: every file put back as it was when the conversation started (no per-file discard: Bart, 2026-12-21). */
  discard: () => Promise<string | undefined>;
  /** A discard is in progress. */
  discarding: boolean;
  /** Whether what's pointed at goes with the messages: off until you say so, then kept, one for every chat, project and assistant (`pervidere.includePointed`). */
  includePointed: boolean;
  /** This conversation's id and when it started (kept with the project). */
  conversationId: string;
  startedAt?: string;
  /** The project's conversations before this one, newest first (read-only, the History tab). */
  past: AgentConversationRecord[];
  /** The project whose history is loaded (saves go to it), and its thread. */
  historyFor?: string;
  historyThread?: string;
  /** The panel shows the History (and, when set, that past conversation). */
  historyOpen: boolean;
  viewing?: string;
  showHistory: (open: boolean, viewing?: string) => void;
  /** The Library's tab: Agents each time it opens, unless the opener asks for another (the Loop popover's "Edit loops…"). */
  /** Loads a thread's conversations: the one going on comes back, the ones before it go to History. */
  loadHistory: (rootDir: string, thread?: string) => Promise<void>;
  setIncludePointed: (on: boolean) => void;
  /** Follow Claude: the views go where it edits (`pervidere.agentFollow`). */
  follow: boolean;
  setFollow: (on: boolean) => void;
  /** The file Claude is editing (project-relative): the last edited this turn. */
  activeFile?: string;
  /** Node ids in the files of the last refresh (cleared after FRESH_MS). */
  fresh: string[];
  /** The last tick (views react to `tick.n`). */
  tick?: Tick;
  /** The composer's mode, agent ("" = default) and model ("" = default). */
  mode: AgentMode;
  setMode: (mode: AgentMode) => void;
  /** Settings › Assistants: Bypass permissions is offered. */
  allowBypass: boolean;
  /** Whether the empty box offers what you may write next: on until you say otherwise, for every chat, project and assistant. */
  suggestNext: boolean;
  setSuggestNext: (on: boolean) => void;
  setAllowBypass: (on: boolean) => void;
  agentName: string;
  setAgentName: (name: string) => void;
  setEffort: (effort: Effort | undefined) => void;
  modelChoice: string;
  setModelChoice: (model: string) => void;
  /** Skills switched off for the open project. */
  skillsOff: string[];
  setSkillOff: (name: string, off: boolean) => void;
  /** Revise was pressed on a plan: the composer asks what should change. */
  revising: boolean;
  revise: () => void;
  /** Text put in the composer from elsewhere (a skill's Use): taken by the composer. */
  insert?: { text: string; n: number };
  insertText: (text: string) => void;
  /** A loop running: where it is (the pill, Stop loop), in the thread `loopAt` only. */
  loopRun?: { iteration: number; max: number; phase: LoopPhase; step?: string };
  /** The thread a loop runs in (one loop at a time, app-wide): only that thread's composer, Stop, New conversation and pill are the loop's (S1). */
  loopAt?: { root: string; thread: string };
  /** Adds a loop divider to the conversation. */
  addLoopItem: (item: Omit<Extract<AgentItem, { kind: "loop" }>, "kind">) => void;
}

/** A loop runs in the thread on screen (`key`): its composer, Stop and pill belong to the loop (S1). */
export const loopHere = (s: Pick<AgentState, "loopAt">, key = threadHooks.key()): boolean => !!s.loopAt && !!key && s.loopAt.root === key.root && s.loopAt.thread === key.thread;

/** Stops the flow that runs in a chat (lib/agentLoop.ts sets it: it knows the threads, they don't know it). */
export const loopHooks: { stop?: () => Promise<void> } = {};

/** Texts put in the composer so far (each `insert` is told apart by its number). */
let inserts = 0;

/** What a turn came to so far. */
const outcomeAfter = (o: TurnOutcome, e: AgentEvent): TurnOutcome =>
  e.type === "result" ? { ok: e.ok, stopped: false, ...(e.sessionId ? { sessionId: e.sessionId } : {}) } : e.type === "cancelled" ? { ok: false, stopped: true } : o;

/** One event of a turn, in its conversation (counted there: a reload asks for the ones after it). */
function applyEvent(apply: (fn: (c: AgentState) => Partial<AgentState>) => void, e: AgentEvent) {
  if (e.type === "limits") noteLimits(e.rows, e.complete);
  apply((s) => ({ ...timed(s, reduceAgent(s, e)), activeFile: nextActiveFile(s.activeFile, e), ...(s.turn ? { turn: { ...s.turn, seen: s.turn.seen + 1 } } : {}) }));
}

/** A thread has answered: what may be written next, once the assistant has said it, unless something was written meanwhile. */
async function suggestNext({ root, thread }: { root: string; thread: string }) {
  const c = threadHooks.get(root, thread);
  if (!useAgent.getState().suggestNext || c.queue?.length) return;
  const text = await fetchSuggestion(root, thread);
  const now = threadHooks.get(root, thread);
  if (!text || !useAgent.getState().suggestNext || now.conversationId !== c.conversationId || turnRunning(root, thread)) return;
  threadHooks.update(root, thread, () => ({ suggestion: text }));
}

/** A thread's turn is over. */
function endTurn({ root, thread }: { root: string; thread: string }) {
  turns.delete(`${root}\n${thread}`);
  threadHooks.update(root, thread, (s) => ({ running: false, activeFile: undefined, turn: undefined, answered: undefined, background: undefined, ...(s.draft ? reduceAgent(s, { type: "done" }) : {}) }));
  threadHooks.ended(root, thread);
}

export const useAgent = create<AgentState>((set, get) => ({
  ...EMPTY_CONVERSATION,
  includePointed: readSetting(INCLUDE_KEY, false),
  follow: readSetting(FOLLOW_KEY, true),
  fresh: [],
  mode: ((m) => (MODES.includes(m as AgentMode) && (m !== "bypass" || readSetting(ALLOW_BYPASS_KEY, false)) ? (m as AgentMode) : "edit"))(readSetting<string>(MODE_KEY, "edit")),
  allowBypass: readSetting(ALLOW_BYPASS_KEY, false),
  suggestNext: readSetting(SUGGEST_KEY, true),
  setSuggestNext: (suggestNext) => {
    writeSetting(SUGGEST_KEY, suggestNext ? undefined : false);
    set({ suggestNext, ...(suggestNext ? {} : { suggestion: undefined }) });
  },
  setAllowBypass: (allowBypass) => {
    writeSetting(ALLOW_BYPASS_KEY, allowBypass || undefined);
    set({ allowBypass });
    // turned off while it's the mode: back to Accept edits
    if (!allowBypass && get().mode === "bypass") get().setMode("edit");
  },
  agentName: "",
  modelChoice: ((m) => (MODEL_CHOICES.includes(m) ? m : ""))(readSetting<string>(MODEL_KEY, "")),
  skillsOff: [],
  revising: false,
  // on the right from the start, until it's closed (Bart, 2026-12-28)
  open: readSetting(OPEN_KEY, true),
  running: false,
  limits: readSetting<PlanLimits | undefined>(LIMITS_KEY, undefined),
  refs: [],
  files: [],
  filesReading: 0,
  focusToken: 0,
  discarding: false,
  conversationId: newId(),
  past: [],
  historyOpen: false,

  showHistory: (historyOpen, viewing) => set({ historyOpen, viewing: historyOpen ? viewing : undefined }),

  setFollow: (follow) => {
    writeSetting(FOLLOW_KEY, follow);
    set({ follow });
  },
  setMode: (mode) => {
    writeSetting(MODE_KEY, mode);
    set({ mode, ...(mode !== "plan" ? { revising: false } : {}) });
  },
  setAgentName: (agentName) => set({ agentName }),
  setEffort: (effort) => set({ effort }),
  setModelChoice: (modelChoice) => {
    writeSetting(MODEL_KEY, modelChoice || undefined);
    set({ modelChoice });
  },
  setSkillOff: (name, off) => {
    const root = useExplorer.getState().snapshot?.rootDir;
    if (!root) return;
    const all = readSetting<Record<string, string[]>>(SKILLS_OFF_KEY, {});
    const now = (all[root] ?? []).filter((n) => n !== name);
    if (off) now.push(name);
    const { [root]: _, ...rest } = all;
    writeSetting(SKILLS_OFF_KEY, now.length ? { ...rest, [root]: now } : rest);
    set({ skillsOff: now });
  },
  revise: () => set((s) => ({ revising: true, focusToken: s.focusToken + 1 })),
  insertText: (text) => inTerminal() ? chatTerminalHooks.write(text) : set((s) => ({ insert: { text, n: ++inserts }, focusToken: s.focusToken + 1, historyOpen: false })),
  addLoopItem: (item) => set((s) => ({ items: [...s.items, { kind: "loop", ...item }] })),

  loadHistory: async (rootDir, thread = "main") => {
    // what's waiting to be saved goes to its own project first
    if (saveTimer) saveNow();
    const onScreen = () => {
      const k = threadHooks.key();
      return k?.root === rootDir && k.thread === thread;
    };
    const h = await fetchHistory(rootDir, thread);
    if (!onScreen()) return;
    const s = get();
    if (loadedFor(s, rootDir, thread)) return set({ skillsOff: skillsOffFor(rootDir) }); // a send, or a turn taken back, loaded it first
    // a conversation already going on (sent before the history arrived): it stays, the kept one goes to the past (B1)
    if (s.items.length || s.running) {
      set(mergeKept(s, h, rootDir, thread));
      if (s.items.length) scheduleSave();
      return;
    }
    set({
      ...EMPTY_CONVERSATION,
      ...(h.current ? fromRecord(h.current) : { conversationId: newId(), startedAt: undefined }),
      past: h.past ?? [],
      project: rootDir,
      historyFor: rootDir,
      historyThread: thread,
      viewing: undefined,
      skillsOff: skillsOffFor(rootDir),
    });
  },

  setOpen: (open) => {
    // every assistant off: there is nothing to open
    if (open && !useAssistants.getState().on.length) return;
    if (open && agentHooks.instead()) return;
    writeSetting(OPEN_KEY, open);
    // its container folded (the right sidebar's rail, the left sidebar, the panel): opening Claude brings it out
    if (open) agentHooks.unfold();
    set({ open });
    if (open && !get().status) void get().checkStatus();
  },

  checkStatus: async (refresh) => {
    try {
      set({ status: await fetchAgentStatus(refresh), statusError: undefined });
    } catch (e) {
      set({ statusError: (e as Error).message });
    }
  },

  send: async (prompt, over = {}) => {
    const text = prompt.trim();
    const first = useExplorer.getState().snapshot;
    const stopped: TurnOutcome = { ok: false, stopped: true };
    const key = over.target ?? threadHooks.key();
    const shownFirst = threadHooks.key();
    const filesHere = !over.target || (shownFirst?.root === over.target.root && shownFirst.thread === over.target.thread);
    const hasFiles = !!over.files?.length || (filesHere && get().files.length > 0);
    if ((!text && !hasFiles) || !first || !key || turnRunning(key.root, key.thread)) return stopped;
    if (inTerminal(key)) {
      // one conversation, two writers would split it. What you ask from elsewhere is written there for you to send
      if (!over.target && !over.engine && !over.agent && !over.skill) chatTerminalHooks.write(withRefs(text, over.refs ?? []));
      else useExplorer.getState().notify(`This chat is open in the terminal: go back to Chat in ${aiName()}'s panel first`, "warning");
      return stopped;
    }
    if (over.engine ? !useAssistants.getState().on.includes(over.engine) : !currentEngine()) {
      useExplorer.getState().notify(`${over.engine ? nameOf(over.engine) : "Every assistant"} is off: turn it on in Settings › Plugins`, "warning");
      return stopped;
    }
    // a reloaded page takes its running turns back first: a message sent meanwhile would be refused
    if (resuming) await resuming;
    if (turnRunning(key.root, key.thread)) return stopped;
    const tk = `${key.root}\n${key.thread}`;
    const main = key.thread === "main" && key.root === first.rootDir;
    // the thread's conversation, on screen (useAgent) or kept in the background (lib/threads.ts)
    const cur = () => threadHooks.get(key.root, key.thread);
    const apply = (fn: (c: AgentState) => Partial<AgentState>) => threadHooks.update(key.root, key.thread, fn);
    // its kept history first: what this turn writes is saved with it, never over it (B1)
    await ensureHistory(key.root, key.thread);
    if (turnRunning(key.root, key.thread)) return stopped;
    // another chat works in this folder: the message waits for it (what a review or a flow sends says it's busy instead)
    if (Object.keys(over).every((k) => k === "refs" || k === "files") && !loopHere(get(), key) && folderHolder(key)) {
      get().enqueue(text, over.files ?? get().files, over.refs ?? get().refs, key);
      set({ ...(over.refs ? {} : { refs: [] }), ...(over.files ? {} : { files: [] }) });
      held.add(tk);
      return stopped;
    }
    if (!cur().startedAt) apply(() => ({ startedAt: new Date().toISOString() }));
    // Claude edits the working tree: a branch or a comparison on screen can't show its edits, so the
    // working tree opens first (its cached snapshot at once) and the diagram follows from there
    if (main && (isComparison(first) || first.commit)) {
      set((s) => ({ items: [...s.items, { kind: "note", text: `Opened the working tree: ${nameOf(over.engine ?? currentEngine())} edits it, and the diagram follows its edits there.` }] }));
      await openView(first.rootDir, { kind: "worktree" }, { refresh: false }).catch(() => {});
    }
    const { snapshot, snapshotName } = useExplorer.getState();
    if (!snapshot) return stopped;
    const follow = main && !isComparison(snapshot) && !snapshot.commit;
    const turn = new AbortController();
    const engine = over.engine ?? engineOf(cur())!;
    // one of Claude Code's own reports (/context, /compact…) goes alone: what's attached waits for the next message
    const report = engine === "claude" && isReport(text);
    // an MCP server's command too: anything written under it would become the command's arguments
    const alone = engine === "claude" && goesAlone(text);
    turns.set(tk, turn);
    turnEngines.set(tk, engine);
    const shown = threadHooks.key();
    const onScreen = !over.target || (shown?.root === key.root && shown.thread === key.thread);
    // (a flow's steps leave what's attached meanwhile for the next message)
    const refs = alone ? [] : (over.refs ?? (over.target ? [] : get().refs));
    const files = over.files ?? (onScreen && !alone ? get().files : []);
    // another project's chat: the message box on screen says nothing about it, its own settings do
    const elsewhere = !!shownFirst && shownFirst.root !== key.root;
    const mode = modeFor(over.mode ?? (elsewhere ? threadHooks.mode(key.root) : undefined) ?? get().mode, engine);
    const isClaude = engine === "claude";
    const agent = sendableAgent(over.agent ?? ((!elsewhere && get().agentName) || undefined));
    // another assistant can't go on in this one's session: it starts its own
    const before = cur();
    const switched = !!before.sessionId && (before.engine ?? "claude") !== engine;
    const resume = over.resume === null ? undefined : (over.resume ?? (switched ? undefined : before.sessionId));
    // AI settings (user < project < the thread's composer: lib/aiSettings.ts)
    const ai = threadHooks.settings(key.root);
    const model = over.model ?? (isClaude ? (!elsewhere && get().modelChoice) || ai.model || undefined : ownModel(engine));
    const skillsOff = sendableSkillsOff(elsewhere ? skillsOffFor(key.root) : get().skillsOff).filter((n) => n !== over.skill);
    if (onScreen && !alone) set({ ...(over.refs || over.target ? {} : { refs: [] }), revising: false, ...(over.files ? {} : { files: [] }) });
    apply((s) => ({ running: true, answered: undefined, background: undefined, suggestion: undefined, activeFile: undefined, engine, pick: undefined, ...(switched ? { sessionId: undefined } : {}), items: [...s.items, ...(switched ? [{ kind: "note" as const, text: `${nameOf(engine)} goes on from here. It hasn't seen the messages above.` }] : []), { kind: "user", text, at: Date.now(), ...(refs.length ? { refs } : {}), ...(agent ? { agent } : {}), ...(files.length ? { files: files.map(keptFile) } : {}) }] }));
    let outcome: TurnOutcome = { ok: false, stopped: false };
    let lastText: string | undefined;
    let asksWorktree: string | undefined;
    if (follow) followTurnStart();
    // a flow runs in this page: its steps end with it
    const keeps = !loopHere(get(), key);
    // what the flows that are on wait for; a flow's own turns never start one
    const rules = keeps ? (flowFileHooks.rules?.(key.root) ?? []) : [];
    const turnOnce = (prompt: string, session: string | undefined, sent?: AgentFile[]) => {
      const id = keeps ? newId() : undefined;
      apply(() => ({ turn: id ? { id, seen: 0 } : undefined }));
      return runAgentTurn(
        {
          path: key.root,
          ...(isClaude ? {} : { engine }),
          prompt,
          ...(sent?.length ? { attachments: attachmentsPayload(sent) } : {}),
          resume: session,
          mode,
          ...(key.thread !== "main" ? { thread: key.thread } : {}),
          ...(agent ? { agent } : {}),
          ...(model ? { model } : {}),
          ...effortSent(engine, cur().effort, ai.effort),
          ...(ai.instructions ? { instructions: ai.instructions } : {}),
          ...(skillsOff.length ? { skillsOff } : {}),
          ...(rules.length ? { fileRules: rules } : {}),
          ...(follow && snapshotName ? { snapshot: snapshotName, baseline: cur().baseline?.id } : {}),
          ...(id ? { turn: id } : {}),
          // (a flow writes its own messages, and Claude Code's reports are followed by nothing)
          ...(keeps && !report && get().suggestNext ? { suggest: true } : {}),
          ...(cur().items.some((it) => "text" in it && hasDesignLink(it.text ?? "")) ? { designs: true } : {}),
        },
        (e) => {
          if (e.type === "refresh" && follow) void followRefresh(e);
          if (e.type === "mcp_commands") mcpHooks.commands?.(key.root, e.commands);
          if (e.type === "text") lastText = e.text;
          if (e.type === "text" && keeps && ASKS_WORKTREE.test(e.text)) asksWorktree = e.text;
          if (e.type === "flow_files") flowFileHooks.found?.(key.root, e.hits);
          outcome = outcomeAfter(outcome, e);
          applyEvent(apply, e);
          // Claude Code started in another mode than asked: said once, in the conversation
          const mismatch = e.type === "session" ? modeMismatch(mode, e.permissionMode) : undefined;
          if (mismatch) apply((s) => ({ items: [...s.items, { kind: "error", text: mismatch }] }));
        },
        turn.signal,
      );
    };
    try {
      if (!keeps) await folderFree(key, turn.signal);
      const guard = report ? undefined : await guardHooks.start?.({ key, text, refs, session: resume, onScreen, signal: turn.signal, cur, apply });
      if (guard?.sent && !alone) apply((s) => ({ items: s.items.map((it, i) => (i === s.items.length - 1 && it.kind === "user" ? { ...it, contracts: guard.sent } : it)) }));
      await turnOnce(`${withRefs(text || FILES_ONLY_PROMPT, refs)}${guard?.add && !alone ? `\n\n${guard.add}` : ""}`, resume, files);
      if (!alone) guard?.delivered(cur().sessionId);
      // the contracts, held against what the turn did: failures go back as the next prompt. A flow has its own checks
      while (guard && outcome.ok && !turn.signal.aborted && mode !== "ask" && mode !== "plan" && !planned(cur().items) && !loopHere(get(), key)) {
        const back = await guard.check();
        if (turn.signal.aborted) throw new Error("Stopped");
        if (!back) break;
        outcome = { ok: false, stopped: false };
        await turnOnce(back, cur().sessionId);
      }
    } catch (e) {
      if (!turn.signal.aborted && cur().turn) await untilGone();
      // cut, not reloaded: nobody will take it back, so it doesn't run on
      if (cur().turn && !(e instanceof TurnRefused)) void stopAgent(key.root, key.thread).catch(() => {});
      if (turn.signal.aborted && cur().items.at(-1)?.kind === "user") apply((s) => reduceAgent(s, { type: "cancelled" }));
      if (!turn.signal.aborted) apply((s) => reduceAgent(s, { type: "error", message: (e as Error).message }));
      outcome = { ok: false, stopped: turn.signal.aborted };
    } finally {
      endTurn(key);
      if (follow) await followTurnEnd();
    }
    // a plan ends a turn well, whatever followed it
    const items = cur().items;
    const end = items.at(-1);
    if (end?.kind === "end" && end.plan) outcome = { ok: true, stopped: false };
    // the worktree it asked for first: what waits in the queue goes on there
    if (asksWorktree && outcome.ok) await worktreeHooks.asked?.(key, asksWorktree, { engine, mode, ...(model ? { model } : {}) });
    if (keeps && outcome.ok) void suggestNext(key);
    // the next queued message, once this turn's promise has settled (a loop awaiting it goes on first)
    setTimeout(() => (drainQueue(key, outcome.stopped), drainHeld()), 0);
    return { ...outcome, lastText };
  },

  // the server stops the session; the stream then ends by itself (cancelled, done)
  takeRefs: () => {
    const { refs, includePointed } = get();
    const have = new Set(refs.map((r) => r.id));
    const pointed = (includePointed ? pointedNow()?.refs : undefined)?.filter((r) => !have.has(r.id)) ?? [];
    if (refs.length) set({ refs: [] });
    return [...refs, ...pointed];
  },
  enqueue: (text, files, refs, key = threadHooks.key(), mode) => {
    const t = text.trim();
    if ((!t && !files?.length) || !key) return;
    threadHooks.update(key.root, key.thread, (s) => ({ queue: [...(s.queue ?? []), { id: newId(), text: t, ...(files?.length ? { files } : {}), ...(refs?.length ? { refs } : {}), ...(mode ? { mode } : {}) }] }));
  },
  unqueue: (id, restoreFiles, key = threadHooks.key()) => {
    if (!key) return undefined;
    const found = threadHooks.get(key.root, key.thread).queue?.find((q) => q.id === id);
    threadHooks.update(key.root, key.thread, (s) => ({ queue: dropQueued(s.queue, id) }));
    if (restoreFiles && found?.files?.length) set((s) => ({ files: [...s.files, ...found.files!.filter((f) => !s.files.some((g) => g.id === f.id))] }));
    // (the open file isn't something to attach: the one open when it's sent goes along)
    if (restoreFiles && found?.refs) set((s) => ({ refs: [...s.refs, ...found.refs!.filter((r) => !r.open && !s.refs.some((x) => x.id === r.id))] }));
    return found?.text;
  },
  sendQueuedNow: async (id, key = threadHooks.key()) => {
    if (!key) return;
    const c = threadHooks.get(key.root, key.thread);
    const q = c.queue?.find((m) => m.id === id);
    if (!q) return;
    if (!turnRunning(key.root, key.thread) && folderHolder(key)) return useExplorer.getState().notify("Another chat is working in this folder: stop it, or do this in a new worktree", "warning");
    // first in line, and sent even though the turn ends stopped
    threadHooks.update(key.root, key.thread, (s) => ({ queue: [q, ...(dropQueued(s.queue, id) ?? [])] }));
    sendNow.add(`${key.root}\n${key.thread}`);
    if (turnRunning(key.root, key.thread)) await get().stop(key);
    else drainQueue(key);
  },

  stop: async (target) => {
    const key = target?.root ? target : threadHooks.key();
    if (!key) return;
    // the thread's own turn and every lane of it (A11)
    const k = `${key.root}\n${key.thread}`;
    const mine = [...turns].filter(([t]) => t === k || t.startsWith(`${k}\n`));
    try {
      if (!(await stopAgent(key.root, key.thread))) for (const [, c] of mine) c.abort();
    } catch {
      for (const [, c] of mine) c.abort();
    }
    // lanes always end here too: one whose POST hasn't reached the server yet isn't among what the
    // server stopped, and would run its whole turn after the stop (closing the request aborts it there)
    for (const [t, c] of turns) if (t.startsWith(`${k}\n`)) c.abort();
  },

  answer: async (id, allow, always, message) => {
    const own = localAsks.get(id);
    if (own) return own(allow ? (always ? "always" : "yes") : "no");
    try {
      await answerPermission(id, allow, message, always);
    } catch (e) {
      set((s) => reduceAgent(s, { type: "error", message: (e as Error).message }));
    }
  },

  attach: (ids) => {
    const { snapshot } = useExplorer.getState();
    if (!snapshot) return;
    const have = new Set(get().refs.map((r) => r.id));
    const found = refsOf(snapshot, ids);
    const add = found.filter((r) => !have.has(r.id));
    if (inTerminal() && found.length) {
      if (!get().open) get().setOpen(true);
      return chatTerminalHooks.write(found.map(atRef).join(""));
    }
    // (a new list also when it's all attached already, but not when there was nothing to attach: the tour's step tells by it)
    set((s) => ({ refs: found.length ? [...s.refs, ...add] : s.refs, focusToken: s.focusToken + 1 }));
    if (!get().open) get().setOpen(true);
    if (!add.length && !get().refs.length) useExplorer.getState().notify(`${aiName()} can't open that (a library, or a deleted file)`, "warning");
  },

  attachLines: (file, from, to) => {
    const ref = codeRef(file, from, to);
    if (inTerminal()) {
      if (!get().open) get().setOpen(true);
      return chatTerminalHooks.write(atRef(ref));
    }
    set((s) => ({ refs: s.refs.some((r) => r.id === ref.id) ? [...s.refs] : [...s.refs, ref], focusToken: s.focusToken + 1 }));
    if (!get().open) get().setOpen(true);
  },

  detach: (id) => set((s) => ({ refs: s.refs.filter((r) => r.id !== id) })),

  addFiles: async (list) => {
    if (!list.length) return;
    const named = list.map((f) => ({ f, name: (f as File).name || "pasted", size: f.size }));
    const { take, refused } = fitAttachments([...get().files, ...Array.from({ length: get().filesReading }, () => ({ size: 0 }))], named);
    if (refused.length) useExplorer.getState().notify(refused.length === 1 ? `Not attached: ${refused[0]}` : `Not attached (${refused.length}): ${refused.join("; ")}`, "failed");
    if (!take.length) return;
    if (!get().open) get().setOpen(true);
    set((s) => ({ filesReading: s.filesReading + take.length }));
    for (const { f, name } of take) {
      try {
        const file = await readAttachment(f, name);
        set((s) => ({ files: [...s.files, file], focusToken: s.focusToken + 1 }));
      } catch (e) {
        useExplorer.getState().notify(`Couldn't read ${name}: ${(e as Error).message}`, "failed");
      } finally {
        set((s) => ({ filesReading: Math.max(0, s.filesReading - 1) }));
      }
    }
  },

  removeFile: (id) => {
    forgetLocal(id);
    set((s) => ({ files: s.files.filter((f) => f.id !== id) }));
  },

  setIncludePointed: (includePointed) => (writeSetting(INCLUDE_KEY, includePointed || undefined), set({ includePointed })),

  keep: () => {
    const n = get().changed.length;
    set((s) => ({ baseline: undefined, changed: [], items: [...s.items, { kind: "note", text: `Kept ${aiName()}'s changes to ${n} ${n === 1 ? "file" : "files"}. The diagram compares with the project as it is now from the next message on.` }] }));
    void clearChanges();
  },

  discard: async () => {
    const { baseline, running } = get();
    const dir = useExplorer.getState().snapshot?.rootDir;
    if (!baseline || running || !dir || get().discarding) return "Not now";
    set({ discarding: true });
    try {
      const res = await fetch("/api/agent/discard", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: dir, baseline: baseline.id }) });
      const data = (await res.json().catch(() => ({}))) as { restored?: string[]; error?: string };
      if (!res.ok || !data.restored) throw new Error(data.error ?? `Discard failed (${res.status})`);
      const n = data.restored.length;
      const time = new Date(baseline.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      set((s) => ({
        changed: [],
        items: [...s.items, { kind: "note", text: n ? `Discarded ${aiName()}'s changes: ${n} ${n === 1 ? "file put back as it was" : "files put back as they were"} at ${time}.` : "Nothing to discard: the files are as they were." }],
      }));
      // the files changed on disk: the project read again, quietly, with none of Claude's changes left
      void read(dir, {}, true);
    } catch (e) {
      set((s) => reduceAgent(s, { type: "error", message: (e as Error).message }));
      return (e as Error).message;
    } finally {
      set({ discarding: false });
    }
  },

  reset: () => {
    // a loop that runs (a checkpoint waiting, a check script) keeps its conversation: its card answers the loop (S3)
    if (get().running || loopHere(get())) return;
    // the conversation goes to the History (read-only), a new one begins
    const s = get();
    const done = s.items.length ? [{ ...toRecord(s), endedAt: new Date().toISOString() }] : [];
    set({ ...EMPTY_CONVERSATION, refs: [], files: [], conversationId: newId(), startedAt: undefined, past: [...done, ...s.past].slice(0, HISTORY_KEPT), project: useExplorer.getState().snapshot?.rootDir });
    void clearChanges();
  },
}));

// ── Lanes: a loop graph's parallel steps (lib/agentLoop.ts runs them, ParallelBlock shows them) ───

/** Lane deltas reach the store at most this often, one timer per block (A12, D16). */
export const LANE_FLUSH_MS = 250;
export const laneKey = (block: string, lane: string) => `${block}/${lane}`;
/** Streamed text waiting for its block's flush, by `<root>\n<thread>\n<block>` → lane key. */
const pendingText = new Map<string, Map<string, string>>();
const flushTimers = new Map<string, ReturnType<typeof setTimeout>>();

function flushBlock(root: string, thread: string, block: string) {
  const id = `${root}\n${thread}\n${block}`;
  clearTimeout(flushTimers.get(id));
  flushTimers.delete(id);
  const pend = pendingText.get(id);
  pendingText.delete(id);
  if (!pend?.size) return;
  threadHooks.update(root, thread, (s) => {
    const lanes = { ...s.lanes };
    for (const [k, t] of pend) if (lanes[k]) lanes[k] = { ...lanes[k]!, draft: lanes[k]!.draft + t };
    return { lanes };
  });
}

/** Changes one lane of a thread's conversation (on screen or kept in the background). */
export function patchLane(root: string, thread: string, k: string, fn: (l: Lane) => Partial<Lane>) {
  threadHooks.update(root, thread, (s) => {
    const l = s.lanes?.[k];
    return l ? { lanes: { ...s.lanes, [k]: { ...l, ...fn(l) } } } : {};
  });
}

export interface LaneTurn {
  /** Who works (default Claude). */
  engine?: AgentEngine;
  block: string;
  lane: string;
  mode: AgentMode;
  agent?: string;
  model?: string;
  /** The skill it starts with. */
  skill?: string;
  /** null: a new session. */
  resume?: string | null;
  scope?: string;
  /** A writer's fork: the turn runs in the lane's own copy. */
  fork?: string;
  /** Each file the lane's turn changed (never a lane item: a watcher sees every sibling's writes, A8). */
  onFile?: (path: string) => void;
}

/**
 * Runs one parallel step: its own stream (`<root>\n<thread>\n<lane>`), its events reduced into its lane
 * (deltas batched), no snapshot or baseline (lanes never drive the diagram, A1). Throws TurnRefused when
 * the server refused it before it started (429: no free slot; the caller queues it).
 */
export async function sendLane(key: { root: string; thread: string }, prompt: string, o: LaneTurn): Promise<TurnOutcome> {
  const tk = `${key.root}\n${key.thread}\n${o.lane}`;
  const k = laneKey(o.block, o.lane);
  // a second start of a running lane is a failure with its reason, not a stop (N2)
  if (turns.has(tk)) {
    patchLane(key.root, key.thread, k, () => ({ state: "failed", error: "This step is already running", endedAt: Date.now() }));
    return { ok: false, stopped: false };
  }
  const bid = `${key.root}\n${key.thread}\n${o.block}`;
  const ctl = new AbortController();
  turns.set(tk, ctl);
  const ai = threadHooks.settings(key.root);
  const agent = sendableAgent(o.agent || undefined);
  const engine = o.engine ?? "claude";
  const isClaude = engine === "claude";
  const model = o.model ?? (isClaude ? ai.model : ownModel(engine));
  const skillsOff = sendableSkillsOff(useAgent.getState().skillsOff).filter((n) => n !== o.skill);
  let outcome: TurnOutcome = { ok: false, stopped: false };
  let lastText: string | undefined;
  const apply = (e: AgentEvent) => {
    flushBlock(key.root, key.thread, o.block);
    patchLane(key.root, key.thread, k, (l) => {
      const c = reduceAgent({ items: l.items, draft: l.draft, changed: [] }, e);
      return { items: c.items, draft: c.draft, ...(e.type === "session" ? { model: e.model } : {}), ...(e.type === "result" ? { costUsd: e.costUsd, ...(e.ok ? {} : { error: e.text.split("\n")[0] }) } : {}) };
    });
  };
  try {
    await folderFree(key, ctl.signal);
    await runAgentTurn(
      {
        path: key.root,
        prompt,
        ...(isClaude ? {} : { engine }),
        mode: modeFor(o.mode, engine),
        lane: o.lane,
        ...(key.thread !== "main" ? { thread: key.thread } : {}),
        ...(o.resume ? { resume: o.resume } : {}),
        ...(agent ? { agent } : {}),
        ...(model ? { model } : {}),
        ...effortSent(engine, threadHooks.get(key.root, key.thread).effort, ai.effort),
        ...(ai.instructions ? { instructions: ai.instructions } : {}),
        ...(skillsOff.length ? { skillsOff } : {}),
        ...(o.scope ? { scope: o.scope } : {}),
        ...(o.fork ? { fork: o.fork } : {}),
      },
      (e) => {
        if (e.type === "delta") {
          const pend = pendingText.get(bid) ?? new Map<string, string>();
          pendingText.set(bid, pend);
          pend.set(k, (pend.get(k) ?? "") + e.text);
          if (!flushTimers.has(bid)) flushTimers.set(bid, setTimeout(() => flushBlock(key.root, key.thread, o.block), LANE_FLUSH_MS));
          return;
        }
        if (e.type === "file") return o.onFile?.(e.path);
        if (e.type === "text") lastText = e.text;
        if (e.type === "result") outcome = { ok: e.ok, stopped: false, ...(e.sessionId ? { sessionId: e.sessionId } : {}) };
        if (e.type === "cancelled") outcome = { ok: false, stopped: true };
        apply(e);
      },
      ctl.signal,
    );
  } catch (e) {
    if (e instanceof TurnRefused) {
      turns.delete(tk);
      throw e;
    }
    // the page going away ends the stream: stopped, not failed (F3.10)
    const stopped = ctl.signal.aborted || unloading;
    if (!stopped) apply({ type: "error", message: (e as Error).message });
    // stopped here (the request closed before the server's own `cancelled`): the lane says so all the same
    else if (ctl.signal.aborted && !outcome.stopped) apply({ type: "cancelled" });
    outcome = { ok: false, stopped };
  } finally {
    turns.delete(tk);
    flushBlock(key.root, key.thread, o.block);
    patchLane(key.root, key.thread, k, (l) => (l.draft ? { items: [...l.items, { kind: "text", text: l.draft }], draft: "" } : {}));
  }
  return { ...outcome, lastText };
}

/** The conversation on screen is Main's, and works (a flow between two turns too). */
const mainShownWorking = () => useAgent.getState().running && (threadHooks.key()?.thread ?? "main") === "main";

/**
 * The user's own edits while Claude's changes are on screen and no turn runs (lib/watch.ts): the
 * server reads the open snapshot again, with Claude's changes since the conversation's baseline still
 * on it. "plain": there is nothing to compare with (no baseline, or the server lost it), so the caller
 * reads the project plainly; "busy": a turn or a scan is on, ask again after it; "done": shown, or
 * nothing to do now.
 */
export async function refreshClaudeChanges(): Promise<"done" | "plain" | "busy"> {
  const { baseline, discarding } = useAgent.getState();
  const { snapshot, snapshotName } = useExplorer.getState();
  if (mainShownWorking() || discarding) return "busy";
  if (!baseline || !snapshot?.diff?.session || !snapshot.rootDir || !snapshotName) return "plain";
  try {
    const res = await fetch("/api/agent/refresh", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: snapshot.rootDir, baseline: baseline.id, snapshot: snapshotName }) });
    if (res.status === 409) return "busy";
    const data = (await res.json().catch(() => ({}))) as { file?: string; diff?: NonNullable<Extract<AgentEvent, { type: "refresh" }>["diff"]> };
    if (!res.ok || !data.file || !data.diff) return "plain";
    // a turn or another conversation started meanwhile: its refreshes are newer
    const now = useAgent.getState();
    if (mainShownWorking() || now.baseline?.id !== baseline.id) return "done";
    await followRefresh({ type: "refresh", file: data.file, files: [], typed: true, ms: 0, nodeCount: 0, diff: data.diff });
    return "done";
  } catch {
    return "done"; // the server is gone: the watch stream reconnects and reads again
  }
}

/** A new conversation: the open working tree without the last one's changes on it (read again, no diff). */
async function clearChanges() {
  const { snapshot, snapshotName } = useExplorer.getState();
  if (!snapshot?.diff?.session || !snapshotName) return;
  try {
    useExplorer.getState().followSnapshot(await fetchSnapshot(snapshotName), snapshotName, []);
  } catch {
    /* the next refresh or open replaces it anyway */
  }
}

/** A mention in the panel clicked: the element on the diagram (added if it isn't), selected and centred. */
export function showOnDiagram(id: string) {
  const st = useExplorer.getState();
  if (!st.snapshot?.nodes[id] && !id.startsWith("dir:")) return;
  st.addNodes([id], { select: id, focus: id });
}

// ── Kept with the project (the servers' /api/agent/history) ──────────────────────────────────────

/** Past conversations kept per project (as the server keeps them). */
export const HISTORY_KEPT = 50;

function newId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `c-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** A conversation's title in the History: its first message, short. */
export function titleOf(items: readonly AgentItem[]): string {
  const first = items.find((it) => it.kind === "user");
  const text = first?.kind === "user" ? first.text.replace(/\s+/g, " ").trim() : "";
  return text.length > 80 ? `${text.slice(0, 79)}…` : text || "Conversation";
}

/** The conversation going on, as kept with the project. */
export function toRecord(s: Conversation & { conversationId: string; startedAt?: string }): AgentConversationRecord {
  return {
    id: s.conversationId,
    startedAt: s.startedAt ?? new Date().toISOString(),
    title: titleOf(s.items),
    // the text still streaming is kept as text (a reload mid-turn keeps what was written)
    items: s.draft ? [...s.items, { kind: "text", text: s.draft }] : s.items,
    ...(s.sessionId ? { sessionId: s.sessionId } : {}),
    ...(s.engine && s.engine !== "claude" ? { engine: s.engine } : {}),
    ...(s.effort ? { effort: s.effort } : {}),
    ...(s.baseline ? { baseline: s.baseline } : {}),
    ...(s.changed.length ? { changed: s.changed } : {}),
    ...(s.todos?.length ? { todos: s.todos } : {}),
    ...(s.lanes && Object.keys(s.lanes).length ? { lanes: keptLanes(s.lanes) } : {}),
    ...(s.turn ? { turn: { ...s.turn, ...(s.draft ? { draft: true } : {}), ...(s.answered ? { answered: true } : {}), ...(s.background ? { background: s.background } : {}) } } : {}),
  };
}

/**
 * Lanes as kept (A12): each its last LANE_ITEMS_KEPT items, each text clipped to LANE_TEXT_KEPT characters,
 * and all of a record's lanes' items within `budget` characters (the history file has a size limit, and
 * groups multiply it): the newest lanes keep their transcripts, older ones their newest items that fit,
 * else only their row.
 */
export const LANE_ITEMS_KEPT = 200;
export const LANE_TEXT_KEPT = 4000;
/** The lanes' budget of the current conversation, and of each past one (saved 50 at a time). */
export const LANE_BUDGET = 1_000_000;
export const PAST_LANE_BUDGET = 100_000;
/** A saved record's lanes and lane items that are objects (a hand edit, a cut write or a later build may hold others: skipped). */
const isObj = (x: unknown): x is object => !!x && typeof x === "object";
const laneEntries = (lanes: Record<string, Lane>) => Object.entries(lanes).filter((e): e is [string, Lane] => isObj(e[1]));
const laneItems = (l: Lane): AgentItem[] => (Array.isArray(l.items) ? l.items.filter(isObj) : []);
export function keptLanes(lanes: Record<string, Lane>, budget = LANE_BUDGET): Record<string, Lane> {
  const clip = (it: AgentItem): AgentItem => (it.kind === "text" && it.text.length > LANE_TEXT_KEPT ? { ...it, text: `${it.text.slice(0, LANE_TEXT_KEPT - 1)}…` } : it);
  const out = laneEntries(lanes).map(([k, l]): [string, Lane] => [k, { ...l, items: [...laneItems(l), ...(typeof l.draft === "string" && l.draft ? [{ kind: "text" as const, text: l.draft }] : [])].slice(-LANE_ITEMS_KEPT).map(clip), draft: "" }]);
  let left = budget;
  // lanes are added block by block: the last ones are the newest
  for (let i = out.length - 1; i >= 0; i--) {
    const l = out[i]![1];
    const sizes = l.items.map((it) => JSON.stringify(it).length + 1);
    const total = sizes.reduce((a, b) => a + b, 0);
    if (total <= left) {
      left -= total;
      continue;
    }
    let from = l.items.length;
    while (from > 0 && sizes[from - 1]! <= left) left -= sizes[--from]!;
    out[i] = [out[i]![0], { ...l, items: l.items.slice(from) }];
    left = 0;
  }
  return Object.fromEntries(out);
}
/** A thread's history as saved: past conversations' lanes trimmed to PAST_LANE_BUDGET each. */
export function keptHistory(current: AgentConversationRecord | undefined, past: AgentConversationRecord[]): AgentHistory {
  const trim = (r: AgentConversationRecord): AgentConversationRecord => (r.lanes && typeof r.lanes === "object" ? { ...r, lanes: keptLanes(r.lanes as Record<string, Lane>, PAST_LANE_BUDGET) } : r);
  return { ...(current ? { current } : {}), past: past.map(trim) };
}
/** A kept item back: a question that waited can't be answered any more, a running tool didn't finish. */
const settledItem = (it: AgentItem): AgentItem =>
  it.kind === "permission" && it.state === "waiting" ? { ...it, state: "denied" } : it.kind === "checkpoint" && it.state === "waiting" ? { ...it, state: "skipped" } : it.kind === "tool" && it.status === "running" ? { ...it, status: "failed" } : it.kind === "parallel" && (it.state === "running" || it.merging) ? { ...it, state: "done", merging: undefined } : it;

/** A kept conversation back in the panel. A question that was waiting when it was saved can't be answered any more: denied. */
export function fromRecord(r: AgentConversationRecord) {
  const items = (r.items as AgentItem[]).map(settledItem);
  // a lane that was working or waiting for a slot when the page went away: stopped (F3.10)
  const lanes = r.lanes && typeof r.lanes === "object" ? Object.fromEntries(laneEntries(r.lanes as Record<string, Lane>).map(([k, l]) => [k, { ...l, draft: "", items: laneItems(l).map(settledItem), state: l.state === "working" || l.state === "queued" ? ("stopped" as const) : l.state }])) : undefined;
  return { conversationId: r.id, startedAt: r.startedAt, items, sessionId: r.sessionId, engine: r.engine, effort: EFFORTS.find((e) => e === r.effort), baseline: r.baseline, changed: r.changed ?? [], todos: r.todos, lanes };
}

/** A conversation kept while its turn ran, back as it was then: the question still waits, the text is still being written. */
export function fromRunningRecord(r: AgentConversationRecord & { turn: NonNullable<AgentConversationRecord["turn"]> }) {
  const items = r.items as AgentItem[];
  const last = items.at(-1);
  const draft = r.turn.draft && last?.kind === "text" ? last.text : "";
  return { ...fromRecord(r), items: draft ? items.slice(0, -1) : items, draft, turn: { id: r.turn.id, seen: r.turn.seen }, answered: r.turn.answered, background: r.turn.background };
}

/** Whether a conversation holds its thread's kept history (loaded, so it may be saved over it). */
export const loadedFor = (c: { historyFor?: string; historyThread?: string }, root: string, thread: string) => c.historyFor === root && (c.historyThread ?? "main") === thread;

/** A thread's kept history (none when it can't be read: a fresh conversation, saved from now on). */
async function fetchHistory(root: string, thread: string): Promise<AgentHistory> {
  try {
    const h = (await (await fetch(`/api/agent/history?path=${encodeURIComponent(root)}&thread=${encodeURIComponent(thread)}`)).json()) as AgentHistory;
    return { ...(h.current ? { current: h.current } : {}), past: Array.isArray(h.past) ? h.past : [] };
  } catch {
    return { past: [] };
  }
}

/** The kept history under a live conversation: the live one stays on, the kept one goes to the past. */
function mergeKept(c: { conversationId: string }, h: AgentHistory, root: string, thread: string): Partial<AgentState> {
  const kept = h.current && h.current.id !== c.conversationId && h.current.items.length ? [h.current] : [];
  return { past: [...kept, ...h.past].slice(0, HISTORY_KEPT), historyFor: root, historyThread: thread };
}

/** Loads a thread's kept history into its conversation (on screen or in the background) unless it's there. */
export async function ensureHistory(root: string, thread: string): Promise<void> {
  if (loadedFor(threadHooks.get(root, thread), root, thread)) return;
  const h = await fetchHistory(root, thread);
  threadHooks.update(root, thread, (c) => {
    if (loadedFor(c, root, thread)) return {};
    if (c.items.length || c.running) return mergeKept(c, h, root, thread);
    return { ...(h.current ? fromRecord(h.current) : {}), past: h.past, historyFor: root, historyThread: thread };
  });
}

/** Running turns are being taken back (`resumeTurns`): a message waits for it. */
let resuming: Promise<unknown> | undefined;

/**
 * After a reload: every turn that ran in the page before goes on here, in whichever project and thread it is.
 * The kept conversation says how many of the turn's events it holds, the server sends the rest. A question that
 * waited waits again. A turn another window has stays there.
 */
export function resumeTurns(): Promise<void> {
  let settled = () => {};
  resuming = new Promise<void>((ok) => (settled = ok)).then(() => void (resuming = undefined));
  return (async () => {
    let mine: { id: string; root: string; thread: string }[] = [];
    try {
      // the page before may just be closing its streams: asked again for a moment
      for (let i = 0; i < 5; i++) {
        const { turns: held = [] } = (await (await fetch("/api/agent")).json()) as AgentStatus;
        mine = held.filter((t) => !t.attached);
        if (mine.length === held.length) break;
        await new Promise((ok) => setTimeout(ok, 300));
      }
    } catch {
      /* no server: nothing to take back */
    }
    await Promise.all(mine.map((t) => new Promise<void>((taken) => void resumeTurn(t, taken).catch(() => {}).finally(taken))));
  })().finally(settled);
}

async function resumeTurn({ id, root, thread }: { id: string; root: string; thread: string }, taken: () => void): Promise<void> {
  const record = (await fetchHistory(root, thread)).current;
  if (record?.turn?.id !== id) return;
  await ensureHistory(root, thread);
  const key = { root, thread };
  const cur = () => threadHooks.get(root, thread);
  const apply = (fn: (c: AgentState) => Partial<AgentState>) => threadHooks.update(root, thread, fn);
  if (cur().conversationId !== record.id || turnRunning(root, thread)) return;
  const tk = `${root}\n${thread}`;
  const control = new AbortController();
  let outcome: TurnOutcome = { ok: false, stopped: false };
  let follow = false;
  try {
    const open = () => {
      turns.set(tk, control);
      turnEngines.set(tk, record.engine ?? "claude");
      apply(() => ({ ...fromRunningRecord({ ...record, turn: record.turn! }), running: true }));
      follow = thread === "main";
      if (follow) followTurnStart();
      taken();
    };
    const got = await attachTurn(id, record.turn.seen, open, (e) => {
      // the diagram follows while its project is the one on screen (a replayed refresh reads the newest)
      if (e.type === "refresh" && follow && useExplorer.getState().snapshotName === e.file) void followRefresh(e);
      if (e.type === "flow_files") flowFileHooks.found?.(root, e.hits);
      outcome = outcomeAfter(outcome, e);
      applyEvent(apply, e);
    }, control.signal);
    if (!got) return;
  } catch (e) {
    if (!turns.has(tk)) return;
    if (!control.signal.aborted) await untilGone();
    void stopAgent(root, thread).catch(() => {});
    apply((s) => reduceAgent(s, control.signal.aborted ? { type: "cancelled" } : { type: "error", message: (e as Error).message }));
    outcome = { ok: false, stopped: control.signal.aborted };
  }
  endTurn(key);
  if (follow) await followTurnEnd();
  if (outcome.ok) void suggestNext(key);
  setTimeout(() => (drainQueue(key, outcome.stopped), drainHeld()), 0);
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
/** Saves the conversation on screen now (a switch of thread or project flushes what's waiting: S7). */
export function saveNow(keepalive = false) {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  const s = useAgent.getState();
  if (!s.historyFor) return;
  const history = keptHistory(s.items.length ? toRecord(s) : undefined, s.past);
  const body = JSON.stringify({ path: s.historyFor, ...(s.historyThread && s.historyThread !== "main" ? { thread: s.historyThread } : {}), history });
  // keepalive (the page going away) carries at most 64 KB: a bigger history goes as usual
  void fetch("/api/agent/history", { method: "PUT", headers: { "Content-Type": "application/json" }, body, keepalive: keepalive && body.length < 60_000 }).catch(() => {});
}
/** The page is going away: streams that end now were cut, not failed. */
let unloading = false;
/**
 * A turn's stream was cut while the page is going away (the browser cuts it before `pagehide`): it isn't a
 * failure. This never comes back then, and what's saved is the turn still running, for the reloaded page.
 * It does when the user chose to stay: the stream really broke.
 */
const untilGone = () => (unloading ? new Promise<void>((ok) => setTimeout(ok, 3000)) : Promise.resolve());
/** Whether the page is going away (a parallel step's card then says it was reloaded). */
export const pageUnloading = () => unloading;
// a reload (or the window closing) right after a turn: what's waiting is saved on the way out
if (typeof window !== "undefined")
  for (const ev of ["pagehide", "beforeunload"])
    window.addEventListener(ev, () => {
      unloading = true;
      if (saveTimer) saveNow(true);
    });
if (typeof window !== "undefined") window.addEventListener("pageshow", () => (unloading = false));
/** Saves now what's waiting to be saved, if anything. */
export function flushSave(keepalive = false) {
  if (saveTimer) saveNow(keepalive);
}
/** Saves a moment after a change (a turn's events come in bursts). */
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 600);
}

useAgent.subscribe((s, prev) => {
  // a swap of threads (lib/threads.ts) changes historyFor / historyThread with the items: not a change to save
  if (s.historyFor !== prev.historyFor || s.historyThread !== prev.historyThread) return;
  if (s.historyFor && (s.items !== prev.items || s.past !== prev.past || s.sessionId !== prev.sessionId || s.effort !== prev.effort || s.baseline !== prev.baseline || s.changed !== prev.changed || s.todos !== prev.todos || s.background !== prev.background || s.answered !== prev.answered || s.lanes !== prev.lanes)) scheduleSave();
});
// (a project opened: lib/threads.ts swaps its thread's conversation in, loading its history the first time)
// the panel was left open last time: whether Claude Code is there is asked now (opening it asks otherwise)
if (useAgent.getState().open) void useAgent.getState().checkStatus();
