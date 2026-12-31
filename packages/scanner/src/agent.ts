import { appSent } from "@pervidere/schema/say";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { query as sdkQuery, type CanUseTool, type HookCallback, type Options, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { AGENT_ENGINES, AGENT_MODES, ENGINE_NAME, type AgentEngine, type AgentEvent, type AgentLimit, type AgentMode, type AgentQuestion, type AgentTokens, type AgentStatus, type AgentTodo, type FlowFileRule, type Snapshot } from "@pervidere/schema";
import { engineQuery, findClaude, withoutServers } from "./assistantRun.ts";
import { parseRules } from "./flowFileRules.ts";
import { type FileMark, takeMark, turnHits } from "./flowFiles.ts";
import { type AgentAttachment, parseAttachments, promptWith, saveAttachments } from "./agentAttachments.ts";
import { ambiguousEntry, builtinFor, ENTRY_NAME, readLibrary, roleFor, skillsCalled, skillsNamed, withBuiltinSkills } from "./agentLibrary.ts";
import { unanswered } from "./mcp/approval.ts";
import { CommandsHeard } from "./mcp/commands.ts";
import { heldTurns } from "./heldTurns.ts";
import { handoffProblem } from "./agentLoops.ts";
import { flowRule } from "./flowDraft.ts";
import { WORKTREE_RULE } from "./worktreeRule.ts";
import { fakeAgentOn, fakeQuery, INSTRUCTIONS_MARK } from "./fakeAgent.ts";
import { findThread, isFinishing, isInside, relInside, resolveLaneTree, resolveThread, THREAD_ID, type ThreadsCtx, updateTip } from "./threads.ts";
import { worktreesRootOf } from "./worktrees.ts";
import { FORK_OPEN_TEXT, forkFinishingBlocks, forkLane, openForkOf } from "./forks.ts";
import { codexModels } from "./codexQuery.ts";
import { claudeEnv, ENGINE_MODE_RULES, findEngine, modeWith, type OtherEngine, roleSkillsText, roleText } from "./engines.ts";
import { geminiModels } from "./geminiQuery.ts";
import { pickSnapshot, type RefreshResult } from "./refresh.ts";
import { createBaseline, getBaseline, sessionDiff, sessionFiles, type Baseline } from "./sessionDiff.ts";
import { DESIGN_ENV, DESIGN_RULE, DESIGN_TOOLS, designHook, readsDesigns } from "./designs.ts";
import { awaitSuggestion, dropSuggestion, takeSuggestion } from "./suggestion.ts";
import { watchTree } from "./watch.ts";
import { alwaysOf, answersSaid, ASK_RULE, claudeAnswers, claudeQuestions, type FormAnswer, formContent, formQuestions, type FormRequest, parseAnswers, SKIPPED, webPage } from "./questions.ts";

export type { AgentEvent, AgentStatus };

/**
 * Claude Code working on the open project, through the Agent SDK. Both servers (the desktop app's
 * sidecar and the Vite dev plugin) run this in-process and stream its `AgentEvent`s as NDJSON.
 *
 * - Runs the user's installed `claude` (their login, settings and CLAUDE.md), never a bundled one.
 * - Or another assistant (`engine`: Codex, Gemini; engines.ts), whose turn yields the same messages. Its role
 *   (`roleFor`), skills and a parallel step's limits are handed over in `EngineTurn`: the SDK's options for them mean nothing there.
 * - `acceptEdits`: file edits inside the project go ahead; anything else that would prompt (Bash, edits
 *   elsewhere, web) becomes a `permission` event that the viewer answers (`answerPermission`).
 * - Every file Claude writes is reported (`file`, from a PostToolUse hook; edits made through Bash from a
 *   watcher), and with `snapshot` that snapshot is read again as they come (`refresh`): the diagram follows.
 * - Several threads at once (MAX_RUNNING_TURNS across the app), one turn per thread and per folder: a
 *   project's Main works in its folder, an isolated thread in its worktree (scanner/src/threads.ts).
 * - Lanes (a loop's parallel group): several turns of one thread in its folder, each read only or
 *   confined to its own `scope` by a PreToolUse hook. Per folder, concurrent turns' edit-tool writes are
 *   confined to pairwise-disjoint paths, and at most one turn may edit freely.
 */

/** Tools that write files, and where their input names the file. */
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
/** Tools that change no file; any other may (a command, an MCP server, an agent of its own). */
const READ_TOOLS = new Set(["Read", "Glob", "Grep", "LS", "NotebookRead", "WebFetch", "WebSearch", "TodoWrite", "AskUserQuestion", "ExitPlanMode", "EnterPlanMode", "ToolSearch"]);

/** Told to Claude, after Claude Code's own system prompt. */
const APPEND_PROMPT = [
  "You are running inside Pervidere, a desktop app that draws the user's React / Next.js project as a diagram of folders, files, components, hooks and their relations.",
  "The user watches that diagram update while you edit the project's files, so keep edits focused, and finish with a short summary of what you changed.",
  "Your messages show as chat bubbles in a narrow side panel, so write like a colleague in a chat: lead with the outcome in a sentence or two, keep to short paragraphs and short lists, and leave out what the panel already shows (the steps you ran, the list of changed files, time and cost). Give more detail when the user asks for it.",
  "Whenever you mention a merge request or pull request, write it as a Markdown link with its full URL in the repository it really belongs to, which may not be this project's: [!12](https://host/group/repo/-/merge_requests/12). Take the URL from the command that created or listed it, never guess it; without a known URL, name the repository in words instead.",
].join(" ");

export interface AgentRequest {
  /** The project folder: Claude works there (its cwd). */
  path: string;
  /** Who works (default: Claude). */
  engine?: AgentEngine;
  prompt: string;
  /** A session id from an earlier `session` event: continues that conversation. */
  resume?: string;
  /** A model alias or id (`sonnet`, `opus`, `claude-opus-5-5`…); default: the user's Claude Code default. */
  model?: string;
  /** The snapshot open in the viewer (a file name): refreshed while Claude edits (needs `AgentRunOptions.refresh`). */
  snapshot?: string;
  /** The conversation's baseline (a `baseline` event's id): refreshes carry Claude's changes since then. */
  baseline?: string;
  /** How Claude may act (AgentMode; default: accept edits). */
  mode?: AgentMode;
  /** A subagent to run the turn as (a built-in, or a `.claude/agents` file's name). */
  agent?: string;
  /** Skills switched off for this project (Settings.skillOverrides: "off"). */
  skillsOff?: string[];
  /** The thread (default `main`; a path inside a thread's worktree names its own). */
  thread?: string;
  /** Claude Code's effort (AI settings). */
  effort?: Effort;
  /** The user's extra instructions (AI settings), appended to the system prompt. */
  instructions?: string;
  /** A named turn inside the thread (a loop's parallel step id): several lanes of one thread may run at once. */
  lane?: string;
  /** A lane's one writable path (project-relative, a file or folder): its edit tools are denied elsewhere in the folder. */
  scope?: string;
  /** A writer lane's fork (scanner/src/forks.ts): the lane runs in its own copy of the project (L1c). */
  fork?: string;
  /** What the flows that are on wait for in this turn's work (flowFiles.ts); only for a turn in the project's own folder. */
  fileRules?: FlowFileRule[];
  /** Images and files sent with the message (agentAttachments.ts): saved, listed under the prompt, images / PDFs inline. */
  attachments?: AgentAttachment[];
  /** Work out what the user may write next, once it has answered (suggestion.ts): asked for with `suggestionFor`. */
  suggest?: boolean;
  /** The conversation has a link to a claude.ai design (designs.ts): Claude may read it. */
  designs?: boolean;
}

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];
export const INSTRUCTIONS_MAX = 4000;
/** At most this many turns run at once, across projects and threads. */
export const MAX_RUNNING_TURNS = 3;

/** Ask mode: nothing that writes or runs (MCP tools that write still ask through the permission prompt). */
const ASK_DISALLOWED = ["Edit", "Write", "MultiEdit", "NotebookEdit", "Bash"];

/** Claude Code's permission mode for each of the panel's modes. */
export const PERMISSION_MODE: Record<AgentMode, NonNullable<Options["permissionMode"]>> = { ask: "default", plan: "plan", default: "default", edit: "acceptEdits", auto: "auto", bypass: "bypassPermissions" };

/** Told to Claude with the mode, so it works within it (not only stopped by it). */
export const MODE_RULES: Record<AgentMode, string> = {
  ask: "Mode: Read only. The user wants answers, not changes: don't edit files or run commands (those tools are off); explain, and say what you would change.",
  plan: "Mode: Plan. Research and write a plan; don't change anything until the user approves it.",
  default: "Mode: Ask before edits. Every file edit and command is shown to the user for approval first: make each one small and self-explanatory, and if the user denies one, don't retry it another way: ask what they want instead.",
  edit: "Mode: Accept edits. File edits inside the project go ahead without asking; commands and anything outside the project still ask the user.",
  auto: "Mode: Auto. A safety classifier approves or denies each action and asks the user when unsure: stay within the task, and if an action is denied, don't work around it.",
  bypass: "Mode: Bypass permissions. Nothing asks the user: be conservative, stay inside the project, and never run destructive commands (deleting data, force-pushing, changing anything outside the project) without the user saying so in this conversation.",
};

/** The text appended to Claude Code's system prompt for a mode (another assistant's: the same, its modes in its own terms). */
export const appendPrompt = (mode: AgentMode | undefined, engine: AgentEngine = "claude") => `${APPEND_PROMPT}${engine === "claude" ? ` ${ASK_RULE}` : ""}\n\n${(engine === "claude" ? MODE_RULES : ENGINE_MODE_RULES)[mode ?? "edit"]}`;

/** What only Claude Code understands, left out for another assistant (its role and skills go through `EngineTurn`). */
const forOthers = (o: Partial<Options>): Partial<Options> => ({ ...o, agent: undefined, agents: undefined, settings: undefined });

/** The models another assistant offers (GET /api/agent/models?engine=): asked of its tool, or why it can't say. */
export async function engineModels(engine: string | null): Promise<{ status: number; body: unknown }> {
  if (engine !== "codex" && engine !== "gemini") return { status: 400, body: { error: appSent("engine", "codex or gemini") } };
  if (fakeAgentOn()) return { status: 200, body: { models: [{ id: `fake-${engine}`, label: `Fake ${ENGINE_NAME[engine]}` }] } };
  const { path, error } = await findEngine(engine);
  if (!path) return { status: 503, body: { error } };
  try {
    return { status: 200, body: { models: await (engine === "codex" ? codexModels : geminiModels)(path) } };
  } catch (e) {
    return { status: 502, body: { error: (e as Error).message } };
  }
}

/** The SDK options a request's mode, agent and skills set (merged into the turn's options). */
export function modeOptions(req: Pick<AgentRequest, "mode" | "agent" | "skillsOff">, dir: string, home?: string): Partial<Options> {
  const mode = req.mode ?? "edit";
  const builtin = req.agent ? builtinFor(dir, req.agent, home) : undefined;
  return {
    permissionMode: PERMISSION_MODE[mode],
    ...(mode === "bypass" ? { allowDangerouslySkipPermissions: true } : {}),
    disallowedTools: mode === "ask" ? [...ASK_DISALLOWED] : [],
    ...(req.agent ? { agent: req.agent } : {}),
    ...(builtin ? { agents: { [builtin.name]: { description: builtin.description, prompt: builtin.prompt, ...(builtin.tools ? { tools: builtin.tools } : {}), ...(builtin.model ? { model: builtin.model } : {}) } } } : {}),
    ...(req.skillsOff?.length ? { settings: { skillOverrides: Object.fromEntries(req.skillsOff.map((n) => [n, "off" as const])) } } : {}),
  };
}

/** A writer lane's extra options (A3): worktree tools off, `blockWritesOutsideWorkingDirectories` beside the mode's settings. */
export function writerOptions(base: Partial<Options>): Partial<Options> {
  const settings = typeof base.settings === "object" ? base.settings : {};
  return { disallowedTools: [...(base.disallowedTools ?? []), ...TREE_DISALLOWED], settings: { ...settings, blockWritesOutsideWorkingDirectories: true } as Options["settings"] };
}

/** The most of a plan file read. */
export const PLAN_FILE_MAX = 256 * 1024;
export const PLAN_FALLBACK = "Claude finished planning. Ask it to show the plan.";

/** Where Claude Code writes plans for a project: `plansDirectory` from its settings (project local, project, user), else ~/.claude/plans. */
export function plansDirectoryFor(project: string, home: string = homedir()): string {
  let root = project;
  try {
    root = realpathSync(project);
  } catch {
    /* as given */
  }
  for (const file of [join(root, ".claude", "settings.local.json"), join(root, ".claude", "settings.json"), join(home, ".claude", "settings.json")]) {
    try {
      const v = (JSON.parse(readFileSync(file, "utf8")) as { plansDirectory?: unknown }).plansDirectory;
      if (typeof v === "string" && v.trim()) return isAbsolute(v) ? v : resolve(root, v.replace(/^~(?=\/|$)/, home));
    } catch {
      /* none there */
    }
  }
  return join(home, ".claude", "plans");
}

/**
 * The text of a finished plan, from the first that has it: the tool input's `plan` (older CLIs and the
 * fake agent), the newest `*.md` in the plans folder written since the turn started, the turn's last
 * text, or a line saying so.
 */
export function resolvePlanText(input: unknown, at: { plansDir?: string; turnStart: number; lastText?: string }): string {
  const plan = (input && typeof input === "object" ? (input as Record<string, unknown>).plan : undefined);
  if (typeof plan === "string" && plan.trim()) return plan;
  if (at.plansDir) {
    let best: { file: string; mtime: number } | undefined;
    try {
      for (const name of readdirSync(at.plansDir)) {
        if (!name.endsWith(".md")) continue;
        const file = join(at.plansDir, name);
        const st = lstatSync(file);
        if (!st.isFile() || st.size > PLAN_FILE_MAX || st.mtimeMs < at.turnStart) continue;
        if (!best || st.mtimeMs > best.mtime) best = { file, mtime: st.mtimeMs };
      }
      if (best) {
        const text = readFileSync(best.file, "utf8");
        if (text.trim()) return text;
      }
    } catch {
      /* no plans folder */
    }
  }
  if (at.lastText?.trim()) return at.lastText;
  return PLAN_FALLBACK;
}

/** What a turn's plan card tells Claude while the user reads it. */
export const PLAN_DENY = "Shown to the user in Pervidere. Wait for their next message.";

/** Reads the open snapshot's project again (the host's way: in-process, or the scanner CLI). */
export type Refresher = (types: boolean) => Promise<RefreshResult & { diff?: Snapshot["diff"] }>;

/** A file whose change can change the diagram: source files, package.json, tsconfigs. */
const WATCHED = /\.(tsx?|jsx?|mjs|cjs|mts|cts)$|(^|\/)(package\.json|tsconfig[^/]*\.json|jsconfig\.json)$/;
const SKIP_DIRS = new Set(["node_modules", ".git", ".next", "dist", "build", "out", "coverage", ".turbo", ".explorer"]);
const watched = (rel: string) => WATCHED.test(rel) && !rel.split("/").some((seg) => SKIP_DIRS.has(seg) || seg.startsWith("."));

/**
 * Refreshes while files change: `changed` waits for a quiet moment (`debounceMs`) but never longer
 * than `maxWaitMs` from the first change, so a long run of edits still shows; one refresh at a
 * time, and changes made during one get the next. `finish` runs the last one (typed, at a turn's end).
 */
export function createFollower(refresh: Refresher, emit: (e: AgentEvent) => void, { debounceMs = 400, maxWaitMs = 2000 } = {}) {
  let pending = new Set<string>();
  let any = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let firstAt: number | undefined;
  let running: Promise<void> | undefined;
  let finishing = false;

  const run = async (types: boolean) => {
    const files = [...pending];
    pending = new Set();
    try {
      emit({ type: "refresh", files, ...(await refresh(types)) });
    } catch (e) {
      emit({ type: "refresh_error", message: (e as Error).message || String(e) });
    }
  };
  const fire = async () => {
    timer = undefined;
    firstAt = undefined;
    if (running || !pending.size) return; // the running one calls again when it ends
    running = run(false);
    await running;
    running = undefined;
    // (not once the last refresh is under way: it takes what's pending, so nothing lands after the turn)
    if (pending.size && !timer && !finishing) void fire();
  };
  return {
    changed(path: string) {
      pending.add(path);
      any = true;
      const now = Date.now();
      firstAt ??= now;
      clearTimeout(timer);
      timer = setTimeout(() => void fire(), Math.max(0, Math.min(debounceMs, firstAt + maxWaitMs - now)));
    },
    /** The last refresh, after the turn: waits for one running, then runs if anything changed this turn. */
    async finish(types: boolean) {
      finishing = true;
      clearTimeout(timer);
      timer = undefined;
      await running;
      if (any) await run(types);
    },
    dispose() {
      clearTimeout(timer);
    },
  };
}

interface Pending {
  tool: string;
  settle: (allowed: boolean, message?: string, always?: boolean) => void;
}

interface Session {
  /** Who works. */
  engine: AgentEngine;
  /** The project (real path), thread and lane ("" for an ordinary turn): the session's identity. */
  root: string;
  thread: string;
  lane: string;
  scope?: string;
  /** Claude's cwd: the project, or the thread's folder in its worktree. */
  dir: string;
  configRoot?: string;
  /** A writer lane's host (the folder its fork merges into): occupied for everyone else (L6). */
  host?: string;
  fork?: string;
  abort: AbortController;
  pending: Map<string, Pending>;
}

/** The running sessions, by `<root>\n<thread>\n<lane>`. */
const sessions = new Map<string, Session>();
const keyOf = (root: string, thread: string, lane = "") => `${root}\n${thread}\n${lane}`;
/** The running sessions of one thread (its ordinary turn or its lanes). */
const ofThread = (root: string, thread: string) => [...sessions.values()].filter((s) => s.root === root && s.thread === thread);

export function agentStatus(): AgentStatus {
  return { ...findClaude(), running: [...sessions.values()].map((s) => ({ root: s.root, thread: s.thread, ...(s.lane ? { lane: s.lane } : {}), ...(s.fork ? { fork: s.fork } : {}) })), turns: heldTurns(), limit: MAX_RUNNING_TURNS, ...(fakeAgentOn() ? { fake: true } : {}) };
}

/** GET /api/agent: the status with the other assistants asked about (`?engines=codex,gemini`; `?refresh=1` looks for every tool again). */
export async function agentStatusFor(params: URLSearchParams): Promise<AgentStatus> {
  const refresh = params.has("refresh");
  if (refresh) findClaude(true);
  const asked = (params.get("engines") ?? "").split(",").filter((e): e is OtherEngine => e === "codex" || e === "gemini");
  const engines = Object.fromEntries(await Promise.all(asked.map(async (e) => [e, await findEngine(e, refresh)] as const)));
  return { ...agentStatus(), ...(asked.length ? { engines } : {}) };
}

const within = (dir: string, p: string) => relInside(relative(dir, p));
const realOr = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

/**
 * Whether Claude works in `dir` (a session's cwd is it or inside it; A2); with `config`, also when it
 * is a session's config root (an isolated thread reads the project's `.claude`). Without `dir`: the
 * folder of any running session.
 */
export function agentRunning(dir?: string, opts: { config?: boolean } = {}): string | undefined {
  const all = [...sessions.values()];
  if (dir === undefined) return all[0]?.dir;
  const d = realOr(dir);
  const hit = all.find((s) => within(d, s.dir) || within(s.dir, d) || (s.host !== undefined && (within(d, s.host) || within(s.host, d))) || (opts.config && s.configRoot === d));
  return hit ? (hit.host !== undefined && !(within(d, hit.dir) || within(hit.dir, d)) ? hit.host : hit.dir) : undefined;
}

/** Whether that thread of that project has a turn running (its own, or any lane). */
export const threadRunning = (root: string, thread: string) => ofThread(realOr(root), thread).length > 0;

/** Answers a `permission` event of any session (`message`: why not, or the answers; `always`: with the rules it offered). False when no such question is waiting. */
export function answerPermission(id: string, allow: boolean, message?: string, always?: boolean): boolean {
  for (const s of sessions.values()) {
    const p = s.pending.get(id);
    if (p) {
      p.settle(allow, message, always);
      return true;
    }
  }
  return false;
}

/** Stops one thread's sessions, every lane of it (`path` its project or worktree), or every one (none given: quitting). False when none runs. */
export function stopAgent(sel?: { path?: string; thread?: string }, ctx?: ThreadsCtx): boolean {
  if (!sel?.path) {
    const any = sessions.size > 0;
    for (const s of sessions.values()) s.abort.abort();
    dropSuggestion();
    return any;
  }
  const self = ctx ? resolveThread(ctx, sel.path) : undefined;
  const hit = ofThread(self?.rootDir ?? realOr(sel.path), self?.id ?? sel.thread ?? "main");
  for (const s of hit) s.abort.abort();
  return hit.length > 0;
}

/** What the user may write next in a thread that has just answered; null when nothing is suggested. */
export async function suggestionFor(sel: { path: string; thread?: string }, ctx?: ThreadsCtx): Promise<string | null> {
  const self = ctx ? resolveThread(ctx, sel.path) : undefined;
  return (await takeSuggestion(keyOf(self?.rootDir ?? realOr(sel.path), self?.id ?? sel.thread ?? "main"))) ?? null;
}

// ── Lanes' scopes (A2, A3) ──────────────────────────────────────────────────────────────────────

/** A lane's name: a loop step id. */
export const LANE_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** File systems that fold case (macOS, Windows): paths are compared lower-cased there. */
const FOLDS = process.platform === "darwin" || process.platform === "win32";

/** What a lane is told (appended to the system prompt). */
export const laneLine = (scope?: string) => (scope !== undefined ? `You run beside other agents. Change no project file; write only ${scope}.` : "You run beside other agents, read only.");
/** What a writer lane is told (spec 3.5). */
export const treeLine = (dir: string, branch: string) =>
  `You run beside other agents, in your own copy of the project at ${dir} (a git worktree on branch ${branch}). Work only there, with relative paths. Dependencies aren't installed in it: install them if you need them. Don't switch branches, stash, or touch other worktrees. You may commit; uncommitted changes are collected too.`;
/** The tools no turn may use: a worktree switch would leave the folder it works in (a writer's copy too: A3). */
export const TREE_DISALLOWED = ["EnterWorktree", "ExitWorktree"];

const lstatExists = (p: string) => {
  try {
    lstatSync(p);
    return true;
  } catch {
    return false;
  }
};

/** The real path of `p`: its deepest existing ancestor's real path, with the rest appended as written. */
function realDeep(p: string): string {
  const rest: string[] = [];
  for (let d = p; ; ) {
    try {
      return join(realpathSync.native(d), ...rest.reverse());
    } catch {
      // a link that leads nowhere: writing through it would land who knows where
      if (lstatExists(d)) throw new Error(`Unresolvable link: ${d}`);
      const up = resolve(d, "..");
      if (up === d) return p;
      rest.push(d.slice(up.length).replace(/^[\\/]+/, ""));
      d = up;
    }
  }
}

/**
 * Whether a lane's edit tool may write: `undefined` = no decision (not an edit tool, or a path outside the
 * turn's folder and outside `configRoot`, an isolated thread's project: today's permission flow decides);
 * otherwise the deny reason. Fails closed: a missing path, a scope reached through a link, or any error
 * denies. `fold`: compare case-insensitively (the platform's default; tests pass it).
 */
export function scopeDenial(cwd: string, scope: string, tool: string, input: unknown, opts: { configRoot?: string; fold?: boolean } = {}): string | undefined {
  if (!EDIT_TOOLS.has(tool)) return undefined;
  const reason = `This step may only write ${scope}`;
  try {
    const i = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
    const p = tool === "NotebookEdit" ? (i.notebook_path ?? i.file_path) : i.file_path;
    if (typeof p !== "string" || !p) return reason;
    const folds = opts.fold ?? FOLDS;
    const fold = (x: string) => (folds ? x.toLowerCase() : x);
    const inside = (dir: string, x: string) => within(fold(dir), fold(x));
    const lexical = resolve(cwd, p);
    const folder = realpathSync.native(cwd);
    const real = realDeep(lexical);
    const guarded = (dir: string) => inside(realpathSync.native(dir), real) || inside(resolve(dir), lexical);
    // outside the turn's folder (and its project): today's flow decides; inside the project but not the
    // turn's folder (an isolated thread's main checkout): never in scope
    if (!guarded(cwd)) return opts.configRoot !== undefined && guarded(opts.configRoot) ? reason : undefined;
    const lexScope = join(folder, scope);
    const realScope = realDeep(lexScope);
    if (fold(realScope) !== fold(lexScope)) {
      // which one is the link: the scope itself (its folder is real), or a folder above it
      const up = dirname(lexScope);
      return fold(realDeep(up)) === fold(up) ? `${scope} is a link: this step can't write` : "The handoff folder is a link: this step can't write";
    }
    if (!inside(realScope, real)) return reason;
    // a hard link isn't seen by realpath: an in-place write would change its other name's file too
    if (existsSync(real) && lstatSync(real).nlink > 1) return `${scope} has another name (a hard link): this step can't write`;
    return undefined;
  } catch {
    return reason;
  }
}

/** The PreToolUse hook that applies a lane's scope (registered with onFailure "block"); it never throws. */
export function scopeHook(cwd: string, scope: string, configRoot?: string): HookCallback {
  return async (input) => {
    try {
      if (input.hook_event_name !== "PreToolUse" || !EDIT_TOOLS.has(input.tool_name)) return { continue: true };
      const denied = scopeDenial(cwd, scope, input.tool_name, input.tool_input, { configRoot });
      return denied ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: denied } } : { continue: true };
    } catch {
      return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: `This step may only write ${scope}` } };
    }
  };
}

/**
 * A writer lane's guard (spec 3.5, A2): an edit tool's path whose real path is inside the lane's own tree
 * is allowed (no decision); one inside the host, its repository, the project, the shared git dir or
 * threadsRoot is denied; anything else gets no decision (today's flow). Fails closed.
 */
export function treeDenial(tree: string, guarded: readonly string[], tool: string, input: unknown, opts: { cwd?: string; fold?: boolean } = {}): string | undefined {
  if (!EDIT_TOOLS.has(tool)) return undefined;
  const reason = `This step edits its own copy of the project: use paths inside ${tree}`;
  try {
    const i = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
    const p = tool === "NotebookEdit" ? (i.notebook_path ?? i.file_path) : i.file_path;
    if (typeof p !== "string" || !p) return reason;
    const folds = opts.fold ?? FOLDS;
    const fold = (x: string) => (folds ? x.toLowerCase() : x);
    const inside = (dir: string, x: string) => within(fold(dir), fold(x));
    const lexical = resolve(opts.cwd ?? tree, p);
    const real = realDeep(lexical);
    if (inside(realpathSync.native(tree), real)) return undefined;
    for (const g of guarded) {
      const rg = realOr(g);
      if (inside(rg, real) || inside(resolve(g), lexical)) return reason;
    }
    return undefined;
  } catch {
    return reason;
  }
}

/** The PreToolUse hook that applies `treeDenial` (onFailure "block"); it never throws. */
export function treeHook(tree: string, guarded: readonly string[], cwd: string): HookCallback {
  return async (input) => {
    const reason = `This step edits its own copy of the project: use paths inside ${tree}`;
    try {
      if (input.hook_event_name !== "PreToolUse" || !EDIT_TOOLS.has(input.tool_name)) return { continue: true };
      const denied = treeDenial(tree, guarded, input.tool_name, input.tool_input, { cwd });
      return denied ? { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: denied } } : { continue: true };
    } catch {
      return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } };
    }
  };
}

/** The worktree the app made (for a ticket, a branch, a thread or a parallel step) that `dir` is in; undefined for any other folder. */
export function appWorktree(dir: string, ctx?: ThreadsCtx): string | undefined {
  if (!ctx) return undefined;
  const roots = [worktreesRootOf(ctx), ctx.threadsRoot].map(realOr);
  for (let d = realOr(dir); roots.some((r) => d !== r && within(r, d)); d = dirname(d)) if (existsSync(join(d, ".git"))) return d;
  return undefined;
}

/** Why Claude Code asks about a path that isn't in the folder it works in. A rule of the user's own ("ask") gives another reason, or none. */
const OUTSIDE = /outside allowed working directories/;

/**
 * Whether a question is only about reading inside the turn's own worktree (SEC-12): the project may be one
 * folder of a monorepo, and what it uses (node_modules, a shared package) lies beside it. By real path, so a
 * link that leads out is asked about; anything that writes or runs always is. In doubt: false, and the user is asked.
 */
export function readsWorktree(tree: string | undefined, cwd: string, tool: string, input: Record<string, unknown>, reason?: string): boolean {
  if (!tree || !reason || !OUTSIDE.test(reason)) return false;
  if (tool !== "Read" && tool !== "Glob" && tool !== "Grep") return false;
  const p = tool === "Read" ? input.file_path : (input.path ?? cwd);
  if (typeof p !== "string" || !p) return false;
  // a Glob's pattern can name a folder of its own, whatever its path
  if (tool === "Glob" && (typeof input.pattern !== "string" || /\.\.|(^|[{,])([~/\\]|[a-z]:)/i.test(input.pattern))) return false;
  try {
    return within(tree, realDeep(resolve(cwd, p)));
  } catch {
    return false;
  }
}

/** A turn's identity and folders, resolved and checked before it starts (both servers answer the status). */
export interface ResolvedTurn {
  root: string;
  thread: string;
  cwd: string;
  configRoot?: string;
  title?: string;
  isolated: boolean;
  lane: string;
  scope?: string;
  /** A writer lane (L1c, A12a): its fork, own tree, branch, host and the folders its guard protects. */
  fork?: { id: string; tree: string; branch: string; host: string; guarded: string[] };
}

/** Whether two project-relative scopes overlap: equal, or one inside the other (case-folded where the file system folds). */
export function scopesOverlap(a: string, b: string, folds = FOLDS): boolean {
  const fold = (p: string) => (folds ? p.toLowerCase() : p).replace(/\/+$/, "");
  const x = fold(a);
  const y = fold(b);
  return x === y || x.startsWith(`${y}/`) || y.startsWith(`${x}/`);
}

/**
 * Who a turn is (A9): a path inside a thread's worktree is that thread (another `thread` → 400); an
 * isolated thread's cwd comes from its record, never the request. Refuses a second turn of a thread or
 * in a folder (409) and a turn past the limit (429).
 */
export function resolveTurn(req: AgentRequest, ctx?: ThreadsCtx): ResolvedTurn | { error: string; status: number } {
  let dir: string;
  try {
    dir = realpathSync(req.path);
    if (!statSync(dir).isDirectory()) throw new Error(`Not a folder: ${req.path}`);
  } catch (e) {
    return { error: (e as Error).message, status: 400 };
  }
  // A11: a step's own copy is no one's folder but its lane's (whose cwd comes from the fork's record)
  if (ctx && resolveLaneTree(ctx, dir)) return { error: "This folder is a parallel step's own copy", status: 400 };
  const self = ctx ? resolveThread(ctx, dir) : undefined;
  if (self && req.thread && req.thread !== self.id) return { error: "This folder is a thread's own: it runs that thread only", status: 400 };
  const root = self?.rootDir ?? dir;
  const thread = self?.id ?? req.thread ?? "main";
  const lane = req.lane ?? "";
  // L1: a lane can't be a project writer: read only, or confined to its scope; a scope belongs to a lane
  if (req.scope !== undefined && !lane) return { error: "scope needs a lane", status: 400 };
  // L1c: a writer lane names its fork; it has no scope and edits (never Read only or Plan)
  if (req.fork !== undefined && !lane) return { error: "fork needs a lane", status: 400 };
  if (req.fork !== undefined && req.scope !== undefined) return { error: "A step with its own copy has no scope", status: 400 };
  if (req.fork !== undefined && (req.mode === "ask" || req.mode === "plan")) return { error: "A step with its own copy edits: not in Read only or Plan", status: 400 };
  if (lane && req.mode !== "ask" && !req.scope && req.fork === undefined) return { error: "A parallel step has to be read-only or have a folder of its own to write in. Set one of the two on the step in the flow's editor.", status: 400 };
  const scoped = req.scope !== undefined ? { scope: req.scope } : {};
  let t: ResolvedTurn = { root, thread, cwd: dir, isolated: false, lane, ...scoped };
  if (thread !== "main") {
    const rec = ctx ? findThread(ctx, root, thread) : undefined;
    if (!rec || rec.archived) return { error: "No such thread in this project", status: 404 };
    t = rec.isolated && rec.dir ? { root, thread, cwd: realOr(rec.dir), configRoot: root, title: rec.title, isolated: true, lane, ...scoped } : { root, thread, cwd: root, title: rec.title, isolated: false, lane, ...scoped };
  }
  if (thread !== "main" && isFinishing(root, thread)) return { error: "This thread is being finished: no new turn", status: 409 };
  if (req.fork !== undefined) {
    const host = t.cwd;
    const fl = ctx ? forkLane(ctx, root, thread, req.fork, lane) : { error: "No such parallel step in this thread", status: 404 };
    if ("error" in fl) return fl;
    t = { ...t, cwd: fl.dir, configRoot: root, fork: { id: req.fork, tree: fl.tree, branch: fl.branch, host, guarded: fl.guarded } };
  }
  // A6: a fork of this thread, or of this folder, is being merged
  const merging = forkFinishingBlocks(root, thread, t.fork?.host ?? t.cwd);
  if (merging) return { error: merging, status: 409 };
  // L7: an open fork waits for its answer before the thread's ordinary turns
  if (!lane && ctx && openForkOf(ctx, root, thread)) return { error: FORK_OPEN_TEXT, status: 409 };
  // L2: an ordinary turn excludes every other turn of its thread; lanes exclude the ordinary turn and their own name
  const mine = ofThread(root, thread);
  if (!lane ? mine.length : mine.some((s) => !s.lane)) return { error: "This thread is already working: stop it first", status: 409 };
  if (lane && mine.some((s) => s.lane === lane)) return { error: "This step is already running", status: 409 };
  // L1b: lanes' scopes are pairwise disjoint
  if (req.scope !== undefined && mine.some((s) => s.scope !== undefined && scopesOverlap(s.scope, req.scope!))) return { error: "Another step of this thread writes there", status: 409 };
  // one turn per folder, a folder inside another counted as the same (nested projects: N1); L3: lanes of one thread share it
  // L6: a writer's host counts as its folder for everyone but its own thread's lanes
  const busy = [...sessions.values()].find((s) => {
    if (lane && s.lane && s.root === root && s.thread === thread) return false;
    const mine = [t.cwd, ...(t.fork ? [t.fork.host] : [])];
    const theirs = [s.dir, ...(s.host !== undefined ? [s.host] : [])];
    return mine.some((a) => theirs.some((b) => isInside(a, b) || isInside(b, a)));
  });
  if (busy) return { error: `${ENGINE_NAME[busy.engine]} is already working in ${busy.dir}: stop it first`, status: 409 };
  if (sessions.size >= MAX_RUNNING_TURNS) return { error: `${MAX_RUNNING_TURNS} threads are working: wait for one or stop it`, status: 429 };
  return t;
}

/** The most of a tool call's input a permission question carries (whole commands are far shorter). */
export const PERMISSION_INPUT_MAX = 50_000;

/** A tool call's whole input, as the user should see it before allowing it: a Bash command as written, else JSON. */
export function fullInput(tool: string, input: unknown): string {
  const i = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  if (tool === "Bash" && typeof i.command === "string") return i.command;
  try {
    return JSON.stringify(input, null, 2) ?? "";
  } catch {
    return String(input);
  }
}

const clip = (s: string, n = 160) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** A path for display: relative to the project when inside it. */
function shown(dir: string, p: string): string {
  const abs = isAbsolute(p) ? p : resolve(dir, p);
  const rel = relative(dir, abs);
  return rel && !rel.startsWith("..") && !isAbsolute(rel) ? rel.split(sep).join("/") : abs;
}

/** A short, readable form of a tool call's input: its file, command, pattern or URL. */
export function summarize(dir: string, tool: string, input: unknown): string {
  const i = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const str = (k: string) => (typeof i[k] === "string" ? (i[k] as string) : undefined);
  const file = str("file_path") ?? str("notebook_path") ?? str("path");
  if (tool === "Bash") return clip(str("command") ?? "");
  if (tool === "Grep" || tool === "Glob") return clip([str("pattern"), file && shown(dir, file)].filter(Boolean).join(" in "));
  if (file) return shown(dir, file);
  const any = str("url") ?? str("query") ?? str("description") ?? str("prompt");
  if (any) return clip(any);
  try {
    return clip(JSON.stringify(input) ?? "");
  } catch {
    return "";
  }
}

/** A TodoWrite call's list. */
export function todosOf(input: unknown): AgentTodo[] {
  const list = (input && typeof input === "object" ? (input as { todos?: unknown }).todos : undefined) ?? [];
  if (!Array.isArray(list)) return [];
  return list.slice(0, 100).flatMap((t): AgentTodo[] => {
    const o = (t && typeof t === "object" ? t : {}) as Record<string, unknown>;
    const text = typeof o.content === "string" ? o.content : typeof o.text === "string" ? o.text : "";
    if (!text) return [];
    const status = o.status === "completed" || o.status === "in_progress" ? o.status : "pending";
    return [{ text: clip(text, 300), status }];
  });
}

/** What runs in the background now, in words (the whole set, each time it changes); undefined for another message. */
export function backgroundOf(m: SDKMessage): string[] | undefined {
  if (m.type !== "system" || m.subtype !== "background_tasks_changed") return undefined;
  return m.tasks.filter((t) => !t.ambient).slice(0, 20).map((t) => clip(t.description || t.task_type, 200));
}

/** Turns one SDK message into the events the viewer gets (the main agent's only). */
export function toEvents(dir: string, m: SDKMessage): AgentEvent[] {
  if (m.type === "system" && m.subtype === "init") return [{ type: "session", sessionId: m.session_id, model: m.model, cwd: m.cwd, permissionMode: m.permissionMode }];
  // Claude Code's own commands (/compact, /usage…): what they say, and the conversation summarised
  if (m.type === "system" && m.subtype === "local_command_output") return m.content.trim() ? [{ type: "text", text: m.content }] : [];
  if (m.type === "system" && m.subtype === "compact_boundary") {
    const { trigger, pre_tokens: before, post_tokens: after } = m.compact_metadata;
    return [{ type: "compacted", auto: trigger === "auto", ...(before ? { before } : {}), ...(after ? { after } : {}) }];
  }
  if (m.type === "stream_event") {
    if (m.parent_tool_use_id) return [];
    const e = m.event;
    return e.type === "content_block_delta" && e.delta.type === "text_delta" ? [{ type: "delta", text: e.delta.text }] : [];
  }
  if (m.type === "assistant") {
    if (m.parent_tool_use_id) return [];
    const out: AgentEvent[] = [];
    for (const b of m.message.content) {
      if (b.type === "text" && b.text) out.push({ type: "text", text: b.text });
      else if (b.type === "tool_use" && b.name === "TodoWrite") out.push({ type: "todos", items: todosOf(b.input) });
      // the plan card, the question card say it (canUseTool)
      else if (b.type === "tool_use" && (b.name === "ExitPlanMode" || b.name === "AskUserQuestion")) continue;
      else if (b.type === "tool_use") out.push({ type: "tool", id: b.id, name: b.name, summary: summarize(dir, b.name, b.input) });
    }
    return out;
  }
  if (m.type === "user") {
    if (m.parent_tool_use_id || typeof m.message.content === "string") return [];
    return m.message.content.flatMap((b): AgentEvent[] => (b.type === "tool_result" ? [{ type: "tool_result", id: b.tool_use_id, error: !!b.is_error }] : []));
  }
  if (m.type === "result") {
    const text = m.subtype === "success" ? m.result : m.errors.join("\n") || m.subtype;
    const tokens = tokensOf(m.usage);
    return [{ type: "result", ok: m.subtype === "success" && !m.is_error, text, sessionId: m.session_id, turns: m.num_turns, costUsd: m.total_cost_usd, ms: m.duration_ms, ...(tokens ? { tokens } : {}) }];
  }
  if (m.type === "rate_limit_event") {
    const row = limitFromNotice(m.rate_limit_info);
    return row ? [{ type: "limits", rows: [row], complete: false }] : [];
  }
  return [];
}

/** A result's `usage` (the main loop's, this turn) as token counts; none when it says nothing. */
export function tokensOf(u: unknown): AgentTokens | undefined {
  const o = (u && typeof u === "object" ? u : {}) as Record<string, unknown>;
  const n = (k: string) => (typeof o[k] === "number" && Number.isFinite(o[k]) ? (o[k] as number) : 0);
  const t = { input: n("input_tokens"), output: n("output_tokens"), cacheRead: n("cache_read_input_tokens"), cacheWrite: n("cache_creation_input_tokens") };
  return t.input + t.output + t.cacheRead + t.cacheWrite > 0 ? t : undefined;
}

/** Rate-limit notice types as the usage endpoint's meters (so the two merge), with how to say them. */
const NOTICE_KINDS: Record<string, { kind: string; label: string; group: string }> = {
  five_hour: { kind: "session", label: "Session", group: "session" },
  seven_day: { kind: "weekly_all", label: "Week · all models", group: "weekly" },
  seven_day_opus: { kind: "weekly_opus", label: "Week · Opus", group: "weekly" },
  seven_day_sonnet: { kind: "weekly_sonnet", label: "Week · Sonnet", group: "weekly" },
  seven_day_overage_included: { kind: "weekly_overage", label: "Week · with extra usage", group: "weekly" },
  overage: { kind: "overage", label: "Extra usage", group: "other" },
};
const clampPct = (p: number) => Math.max(0, Math.min(100, p));

/** A rate-limit notice's meter (only one that says how much is used: `utilization`, a 0–1 share). */
export function limitFromNotice(info: { rateLimitType?: string; utilization?: number; resetsAt?: number; status?: string } | undefined): AgentLimit | undefined {
  if (!info?.rateLimitType || typeof info.utilization !== "number" || !Number.isFinite(info.utilization)) return undefined;
  const k = NOTICE_KINDS[info.rateLimitType] ?? { kind: info.rateLimitType, label: info.rateLimitType.replace(/_/g, " "), group: "other" };
  const pct = info.utilization <= 1 ? info.utilization * 100 : info.utilization;
  return {
    ...k,
    percent: clampPct(Math.round(pct)),
    ...(info.resetsAt ? { resetsAt: new Date(info.resetsAt * 1000).toISOString() } : {}),
    ...(info.status === "rejected" ? { severity: "critical" } : info.status === "allowed_warning" ? { severity: "warning" } : {}),
  };
}

/** The usage endpoint's rows (`/usage`'s data) as meters; undefined when the plan has none (API key, Bedrock…). */
export function limitsFromUsage(r: unknown): AgentLimit[] | undefined {
  const rows = (r as { rate_limits?: { limits?: unknown } } | undefined)?.rate_limits?.limits;
  if (!Array.isArray(rows)) return undefined;
  return rows.flatMap((x): AgentLimit[] => {
    const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    if (typeof o.kind !== "string" || typeof o.percent !== "number") return [];
    const scope = o.scope as { model?: { display_name?: string } | null; surface?: { display_name?: string } | null } | null | undefined;
    const scoped = scope?.model?.display_name ?? scope?.surface?.display_name;
    const label = o.kind === "session" ? "Session" : o.kind === "weekly_all" ? "Week · all models" : scoped ? `Week · ${scoped}` : o.kind.replace(/_/g, " ");
    return [
      {
        kind: scoped ? `${o.kind}:${scoped}` : o.kind,
        label,
        group: typeof o.group === "string" ? o.group : "other",
        percent: clampPct(Math.round(o.percent)),
        ...(typeof o.resets_at === "string" ? { resetsAt: o.resets_at } : {}),
        ...(typeof o.severity === "string" ? { severity: o.severity } : {}),
        ...(o.is_active === true ? { active: true } : {}),
      },
    ];
  });
}

/** The plan's usage meters from Claude Code (`/usage`'s data), within 3 s; none on failure or without a plan. */
async function planLimits(q: unknown, log: (line: string) => void): Promise<AgentLimit[] | undefined> {
  const ask = (q as { usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?: (o: { skipBehaviors: boolean }) => Promise<unknown> }).usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
  if (typeof ask !== "function") return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const r = await Promise.race([ask.call(q, { skipBehaviors: true }), new Promise<undefined>((res) => (timer = setTimeout(res, 3000, undefined)))]);
    return limitsFromUsage(r);
  } catch (e) {
    log(`agent: plan limits unavailable: ${(e as Error).message}`);
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

export interface AgentRunOptions {
  /** Stops the session (as `stopAgent`): the request went away. */
  signal?: AbortSignal;
  onLog?: (msg: string) => void;
  /** For tests: stands in for the SDK's `query`. */
  query?: typeof sdkQuery;
  /** Reads `req.snapshot` again (`rootDir`: the project, for when that file was replaced); without it, edits are only reported. */
  refresh?: (snapshot: string, types: boolean, rootDir: string) => Promise<RefreshResult>;
  /** For tests: the follower's timings. */
  follow?: { debounceMs?: number; maxWaitMs?: number };
  /** Watch the folder for edits made outside Claude's edit tools (default on). */
  watch?: boolean;
  /** Where snapshots are: with it, a conversation gets a baseline and refreshes carry the diff since then. */
  snapshotsDir?: string;
  /** Threads (worktrees, records, attachments): without it only Main runs. */
  threads?: ThreadsCtx;
  /** Where a message's attachments are saved (default: the system's temp folder). */
  attachmentsDir?: string;
}

/** Runs one turn of a session (a new one, or `resume`d), emitting events; resolves after `done`. Never throws. */
export async function runAgent(req: AgentRequest, emit: (e: AgentEvent) => void, opts: AgentRunOptions = {}): Promise<void> {
  const log = opts.onLog ?? (() => {});
  const engine = req.engine ?? "claude";
  const { claude, error } = engine === "claude" ? findClaude() : await findEngine(engine).then((s) => ({ claude: s.path, error: s.error }));
  // the fake agent only with PERVIDERE_FAKE_AGENT=1, never because an executable is called "fake" (PERVIDERE_CLAUDE_PATH=fake)
  const fake = claude === "fake" && fakeAgentOn();
  if (!claude) {
    emit({ type: "error", message: error ?? "Claude Code not found" });
    return emit({ type: "done" });
  }
  const turn = resolveTurn(req, opts.threads);
  if ("error" in turn) {
    emit({ type: "error", message: turn.error });
    return emit({ type: "done" });
  }
  const dir = turn.cwd;
  // another assistant's role: found here and handed over (Claude Code finds its own)
  const role = engine !== "claude" && req.agent ? roleFor(engine, turn.configRoot ?? dir, req.agent) : undefined;
  if (engine !== "claude" && req.agent && !role) {
    emit({ type: "error", message: `${ENGINE_NAME[engine]} has no agent named ${req.agent} here: add it in Agents & flows, or pick another` });
    return emit({ type: "done" });
  }
  if (role) req = { ...req, mode: modeWith(req.mode ?? "edit", role), ...(req.model || !role.model ? {} : { model: role.model }) };
  // the skills the message names (Codex uses one it found in the folder it works in; Gemini is given the text; Claude Code finds its own)
  const skills = skillsNamed(engine, engine === "codex" ? dir : (turn.configRoot ?? dir), req.prompt, req.skillsOff);
  // those its role works with: whole when the session starts, by name after that
  const at = turn.configRoot ?? dir;
  const wanted = role?.skills ?? (engine === "claude" && req.agent ? readLibrary(at).agents.find((a) => a.name === req.agent && a.source !== "builtin")?.skills : undefined) ?? [];
  const roles = skillsCalled(engine, engine === "codex" ? dir : at, wanted, req.skillsOff).filter((s) => !skills.includes(s) && !skills.some((x) => x.name === s.name));
  const collision = ambiguousEntry(engine, at, req.agent, [...skills.map(s => s.name), ...wanted]);
  if (collision) {
    emit({ type: "error", message: `More than one definition of “${collision}”. Rename one in Agents & flows before sending.` });
    return emit({ type: "done" });
  }
  const roleSkills = req.resume ? [] : roles.filter((s) => s.source !== "builtin").map((s) => ({ ...s, role: true as const }));
  const builtin = withBuiltinSkills("", req.resume ? [] : roles).text.replaceAll("The user asks for the skill", "Your role works with the skill");
  // the app's own: their text goes along, for every assistant
  const own = withBuiltinSkills(req.prompt, skills);
  req = { ...req, prompt: own.prompt };
  // only Main follows the diagram (isolated threads' changes are seen in their own workspace tab); lanes
  // never do (A1): several at once would each take a baseline and refresh the same snapshot
  if (turn.thread !== "main" || turn.lane) opts = { ...opts, refresh: undefined };

  const session: Session = { engine, root: turn.root, thread: turn.thread, lane: turn.lane, ...(turn.scope !== undefined ? { scope: turn.scope } : {}), ...(turn.fork ? { host: turn.fork.host, fork: turn.fork.id } : {}), dir, configRoot: turn.configRoot, abort: new AbortController(), pending: new Map() };
  const sessionKey = keyOf(turn.root, turn.thread, turn.lane);
  sessions.set(sessionKey, session);
  dropSuggestion(sessionKey);
  const onOuterAbort = () => session.abort.abort();
  opts.signal?.addEventListener("abort", onOuterAbort);
  if (opts.signal?.aborted) session.abort.abort();

  const turnStart = Date.now();
  /** The turn's last text (a plan's fallback). */
  let lastText: string | undefined;
  /** A plan was shown: the turn ends as "Plan ready", whatever follows. */
  let planned = false;
  // Questions the permission mode leaves to the user: asked in the viewer, answered over HTTP. Plan
  // mode's ExitPlanMode isn't one: its plan becomes a card, and the turn stops there.
  const tree = appWorktree(dir, opts.threads);
  const canUseTool: CanUseTool = async (toolName, input, ctx) => {
    // the scope's second line (Ask before edits); in Accept edits, Auto and Bypass the PreToolUse hook is the only one
    if (turn.scope !== undefined) {
      const denied = scopeDenial(dir, turn.scope, toolName, input, { configRoot: turn.configRoot });
      if (denied) return { behavior: "deny", message: denied };
    }
    // a writer's tree guard, second line (as the scope's)
    if (turn.fork) {
      const denied = treeDenial(turn.fork.tree, turn.fork.guarded, toolName, input, { cwd: dir });
      if (denied) return { behavior: "deny", message: denied };
    }
    if (toolName === "ExitPlanMode") {
      planned = true;
      emit({ type: "plan", id: ctx.toolUseID || randomUUID(), text: resolvePlanText(input, { plansDir: plansDirectoryFor(dir), turnStart, lastText }) });
      return { behavior: "deny", message: PLAN_DENY, interrupt: true };
    }
    if (toolName === "AskUserQuestion") {
      const questions = claudeQuestions(input);
      if (!questions.length) return { behavior: "deny", message: "No questions to ask" };
      const text = questions.map((q) => q.question).join("\n");
      const { allowed, message } = await waitForAnswer(
        { type: "permission", id: ctx.toolUseID || randomUUID(), tool: toolName, summary: text, input: text, questions, freeReply: true },
        ctx.signal,
        (m) => {
          const a = parseAnswers(m, questions.length);
          return a && answersSaid(a);
        },
      );
      const answers = allowed ? parseAnswers(message, questions.length) : undefined;
      return answers ? { behavior: "allow", updatedInput: claudeAnswers(input, questions, answers) } : { behavior: "deny", message: message && !allowed ? message : SKIPPED };
    }
    if (readsWorktree(tree, dir, toolName, input, ctx.decisionReason)) return { behavior: "allow", updatedInput: input };
    return ask(toolName, input, ctx);
  };
  /** Shows a question and waits. `said`: what of the answer the conversation keeps (nothing without it). */
  const waitForAnswer = (event: Extract<AgentEvent, { type: "permission" }>, signal: AbortSignal, said?: (message?: string) => string[] | undefined) =>
    new Promise<{ allowed: boolean; message?: string; always?: boolean }>((ok) => {
      const { id, tool } = event;
      if (signal.aborted) return ok({ allowed: false });
      const settle = (allowed: boolean, message?: string, always?: boolean) => {
        if (!session.pending.delete(id)) return;
        signal.removeEventListener("abort", onAbort);
        const answers = allowed ? said?.(message) : undefined;
        emit({ type: "permission_done", id, allowed, ...(answers ? { answers } : {}) });
        log(`agent: ${tool} ${allowed ? "accepted" : "declined"}`);
        ok({ allowed, message, always });
      };
      const onAbort = () => settle(false, "Stopped");
      session.pending.set(id, { tool, settle });
      signal.addEventListener("abort", onAbort);
      emit(event);
    });
  const ask: CanUseTool = async (toolName, input, { signal, toolUseID, blockedPath, title, suggestions, suppressAlwaysAllowRule }) => {
    const whole = fullInput(toolName, input);
    const extra = whole.length - PERMISSION_INPUT_MAX;
    // a thread's own worktree and a flow's parallel steps keep asking: a rule would reach past them, into the project
    const remember = suppressAlwaysAllowRule || turn.isolated || turn.lane ? undefined : alwaysOf(suggestions);
    const { allowed, message, always } = await waitForAnswer({
      type: "permission",
      id: toolUseID || randomUUID(),
      tool: toolName,
      summary: title ?? summarize(dir, toolName, input),
      input: extra > 0 ? whole.slice(0, PERMISSION_INPUT_MAX) : whole,
      ...(extra > 0 ? { truncated: extra } : {}),
      ...(blockedPath ? { blockedPath } : {}),
      ...(remember ? { always: remember.offer } : {}),
      // only Claude Code passes a refusal's words on
      ...(engine === "claude" ? { freeReply: true } : {}),
    }, signal);
    return allowed ? { behavior: "allow", updatedInput: input, ...(always && remember ? { updatedPermissions: remember.updates } : {}) } : { behavior: "deny", message: message || "The user denied this in Pervidere." };
  };
  const askQuestions = async (questions: AgentQuestion[], signal: AbortSignal) => {
    const text = questions.map((q) => q.question).join("\n");
    const { allowed, message } = await waitForAnswer({
      type: "permission", id: randomUUID(), tool: "AskUserQuestion", summary: text, input: text, questions,
    }, signal);
    return allowed ? message : undefined;
  };
  /** An MCP server's form, page or yes/no, while a tool of it runs. */
  const askForm = async (r: FormRequest, signal: AbortSignal): Promise<FormAnswer> => {
    const url = r.mode === "url" ? webPage(r.url) : undefined;
    if (r.mode === "url" && !url) return { action: "decline" };
    const questions = r.mode === "url" ? [] : formQuestions(r.requestedSchema);
    const { allowed, message } = await waitForAnswer({
      type: "permission", id: randomUUID(), tool: r.serverName, summary: r.message, input: [r.message, ...questions.map((q) => q.question)].join("\n"),
      questions, form: { server: r.serverName, message: r.message, ...(url ? { url } : {}) },
    }, signal);
    if (signal.aborted) return { action: "cancel" };
    if (!allowed) return { action: "decline" };
    if (r.mode === "url") return { action: "accept" };
    const a = parseAnswers(message, questions.length);
    if (questions.length && (!a || "reply" in a)) return { action: "decline" };
    return { action: "accept", content: a && "values" in a ? formContent(r.requestedSchema, a.values) : {} };
  };

  // The open snapshot, read again as files change. Followed by name: when the viewer replaces it
  // (its own refresh), the refresh names the new one and the next ones follow that.
  // the snapshot to follow: the one named, else (none named: the view on screen wasn't the working
  // tree) the project's newest working-tree snapshot, so the diagram can still follow when it's opened
  let snapshot = req.snapshot;
  if (!snapshot && opts.refresh && opts.snapshotsDir) {
    try {
      snapshot = pickSnapshot(opts.snapshotsDir, "", dir);
    } catch {
      /* the project has no working-tree snapshot yet: edits are only reported */
    }
  }
  // Claude's changes as a comparison: the conversation's baseline (taken before its first edit), and
  // with every refresh the diff since then
  let baseline: Baseline | undefined;
  /** The baseline was taken by this turn: nothing has changed since it yet (no first read of the changed files). */
  let freshBaseline = false;
  if (snapshot && opts.refresh && opts.snapshotsDir) {
    baseline = req.baseline ? getBaseline(req.baseline, dir) : undefined;
    if (!baseline) {
      try {
        // the project as it is now, not as the open snapshot last saw it: edits the user made since
        // (unwatched, or the viewer was closed) are part of "before Claude", not Claude's changes
        try {
          snapshot = (await opts.refresh(snapshot, false, dir)).file;
        } catch (e) {
          log(`agent: baseline from the open snapshot (couldn't read the project again: ${(e as Error).message})`);
        }
        const path = join(opts.snapshotsDir, pickSnapshot(opts.snapshotsDir, snapshot, dir));
        baseline = await createBaseline(dir, path, (m) => log(`agent: ${m}`));
        freshBaseline = true;
        log(`agent: baseline ${baseline.id}${baseline.sha ? ` at ${baseline.sha.slice(0, 10)}` : " (no git: no code diffs)"}`);
      } catch (e) {
        log(`agent: no baseline: ${(e as Error).message}`);
      }
    }
    if (baseline) emit({ type: "baseline", id: baseline.id, at: baseline.at, ...(baseline.sha ? { sha: baseline.sha } : {}) });
  }
  const follower =
    snapshot && opts.refresh
      ? createFollower(
          async (types) => {
            const r = await opts.refresh!(snapshot!, types, dir);
            snapshot = r.file;
            if (!baseline || !opts.snapshotsDir) return r;
            try {
              const head = JSON.parse(readFileSync(join(opts.snapshotsDir, r.file), "utf8")) as Snapshot;
              return { ...r, diff: await sessionDiff(baseline, head) };
            } catch (e) {
              log(`agent: no diff for this refresh: ${(e as Error).message}`);
              return r;
            }
          },
          emit,
          opts.follow,
        )
      : undefined;
  /** When each file was last reported (the hook and the watcher both see an edit tool's writes). */
  const reported = new Map<string, number>();
  const report = (absPath: string, tool: string) => {
    reported.set(absPath, Date.now());
    const path = shown(dir, absPath);
    emit({ type: "file", path, absPath, tool });
    follower?.changed(path);
  };

  // Every file changed since the baseline, read from git (AI1): what Bash changed too (formatters,
  // codegen, mv, sed), which the hook never names and the watcher sees only for source files. Read at
  // the start, after tool results (debounced) and at the turn's end; sent when the list changed. A file
  // new to the list is handed to the follower, so the diagram and the code diffs catch up with it.
  let lastChanges: string | undefined;
  const known = new Set<string>();
  let changesTimer: ReturnType<typeof setTimeout> | undefined;
  let changesRun: Promise<void> = Promise.resolve();
  const readChanges = (follow: boolean) =>
    (changesRun = changesRun.then(async () => {
      const b = baseline;
      if (!b?.sha) return;
      try {
        const files = (await sessionFiles(b)).sort();
        if (follow) for (const f of files) if (!known.has(f)) follower?.changed(f);
        for (const f of files) known.add(f);
        const key = files.join("\0");
        if (key === lastChanges) return;
        lastChanges = key;
        emit({ type: "changes", files });
      } catch (e) {
        log(`agent: couldn't list the changed files: ${(e as Error).message}`);
      }
    }));
  const scheduleChanges = () => {
    if (!baseline?.sha) return;
    clearTimeout(changesTimer);
    changesTimer = setTimeout(() => void readChanges(true), 600);
  };
  // the list as the turn starts (earlier turns' files): awaited, so a file this turn changes is never taken for one of them
  if (freshBaseline) lastChanges = "";
  else await readChanges(false);

  // What flows wait for in this turn's work: the project as it is now, compared at every answer that ended well
  const fileRules = !turn.isolated && !turn.lane && !turn.fork ? (req.fileRules ?? []) : [];
  let mark: FileMark | undefined;
  let wrote = new Set<string>();
  let ran = false;
  const markFiles = async () => {
    wrote = new Set();
    ran = false;
    mark = fileRules.length ? await takeMark(dir, fileRules).catch((e: Error) => void log(`agent: no mark for the flows: ${e.message}`)) : undefined;
  };
  const tellFlows = async () => {
    if (!mark || (!wrote.size && !ran)) return;
    try {
      const hits = await turnHits(dir, mark, fileRules, { own: wrote, ran });
      if (hits.length) emit({ type: "flow_files", hits });
    } catch (e) {
      log(`agent: couldn't tell the flows what changed: ${(e as Error).message}`);
    }
    await markFiles();
  };
  await markFiles();

  // Files Claude wrote: the hook names them exactly.
  const onEdited: HookCallback = async (input) => {
    if (input.hook_event_name === "PostToolUse" && EDIT_TOOLS.has(input.tool_name)) {
      const i = (input.tool_input ?? {}) as Record<string, unknown>;
      const p = (typeof i.file_path === "string" && i.file_path) || (typeof i.notebook_path === "string" && i.notebook_path);
      if (p) {
        const abs = isAbsolute(p) ? p : resolve(dir, p);
        const rel = relative(dir, abs).split(sep).join("/");
        if (!rel.startsWith("../")) wrote.add(rel);
        report(abs, input.tool_name);
      }
    }
    return { continue: true };
  };

  // Edits made some other way (Bash: sed, mv, a code generator…): the watcher reports them a moment
  // later, unless the hook already did (its PostToolUse runs after the write the watcher saw).
  let stopWatching: (() => void) | undefined;
  /** Watcher sightings waiting for the hook: run now when the turn ends. */
  const late = new Map<ReturnType<typeof setTimeout>, () => void>();
  if (opts.watch !== false) {
    try {
      // per folder where Node's recursive watcher loses replaced files (scanner/src/watch.ts)
      stopWatching = watchTree(dir, (rel) => {
        if (!rel || !watched(rel)) return;
        const absPath = join(dir, rel);
        const check = () => {
          late.delete(t);
          if (Date.now() - (reported.get(absPath) ?? 0) > 3000) report(absPath, "watch");
        };
        const t = setTimeout(check, 1000);
        late.set(t, check);
      }, { onError: (e) => log(`agent: watcher stopped: ${e.message}`) });
    } catch (e) {
      log(`agent: can't watch ${dir}: ${(e as Error).message}`);
    }
  }

  const designs = engine === "claude" && readsDesigns(req);
  const guards = [
    // a lane's scope (A2): fails closed, so a hook that throws or times out blocks the edit
    ...(turn.scope !== undefined ? [{ matcher: [...EDIT_TOOLS].join("|"), hooks: [scopeHook(dir, turn.scope, turn.configRoot)] }] : []),
    // a writer's own copy (spec 3.5): absolute paths into the host, the project or a sibling's copy are denied
    ...(turn.fork ? [{ matcher: [...EDIT_TOOLS].join("|"), hooks: [treeHook(turn.fork.tree, turn.fork.guarded, dir)] }] : []),
    // claude.ai designs are read, never published
    ...(designs ? [{ matcher: DESIGN_TOOLS, hooks: [designHook] }] : []),
  ].map((h) => ({ ...h, onFailure: "block" as const, timeout: 10 }));
  const options: Options = {
    cwd: dir,
    ...(!fake ? { pathToClaudeCodeExecutable: claude! } : {}),
    // the SDK takes this as the whole environment; the other assistants make their own (engineEnv)
    ...(!fake && engine === "claude" ? { env: { ...(await claudeEnv(claude)), ...(designs ? DESIGN_ENV : {}) } } : {}),
    abortController: session.abort,
    canUseTool,
    onElicitation: (r, { signal }) => askForm(r, signal),
    // a picture of an option (a layout, a snippet) beside its label
    toolConfig: { askUserQuestion: { previewFormat: "markdown" } },
    hooks: {
      PostToolUse: [{ matcher: [...EDIT_TOOLS].join("|"), hooks: [onEdited] }],
      ...(guards.length ? { PreToolUse: guards } : {}),
    },
    includePartialMessages: true,
    systemPrompt: { type: "preset", preset: "claude_code", append: appendPrompt(req.mode, engine) + (turn.fork ? `\n\n${treeLine(dir, turn.fork.branch)}` : turn.lane ? `\n\n${laneLine(turn.scope)}` : `\n\n${flowRule(engine)}\n\n${WORKTREE_RULE}`) + (role ? `\n\n${roleText(role)}` : "") + (roles.length ? `\n\n${roleSkillsText(roles.map((s) => s.name), engine === "codex" ? "$" : "")}` : "") + (builtin ? `\n\n${builtin}` : "") + (designs ? `\n\n${DESIGN_RULE}` : "") + (own.text ? `\n\n${own.text}` : "") + (req.instructions?.trim() ? `\n\n${INSTRUCTIONS_MARK}\n${req.instructions.trim()}` : "") },
    // mode, agent, skills
    ...modeOptions(req, dir),
    // a writer: no worktree switch, and Claude Code's own rule against writes outside its folders (A3, not a hook)
    ...(turn.fork ? writerOptions(modeOptions(req, dir)) : {}),
    // servers that came with the repository wait for your answer (mcp/approval.ts): Claude Code run this way asks nothing
    ...withoutServers(turn.fork ? writerOptions(modeOptions(req, dir)) : modeOptions(req, dir), engine === "claude" ? unanswered(turn.isolated || turn.fork ? (turn.configRoot ?? dir) : dir, { home: homedir() }) : []),
    // the app makes the worktrees (worktreeRule.ts): Claude Code's own would leave the folder the app shows
    disallowedTools: [...(modeOptions(req, dir).disallowedTools ?? []), ...TREE_DISALLOWED],
    ...(req.resume ? { resume: req.resume } : {}),
    ...(req.model ? { model: req.model } : {}),
    ...(req.effort ? { effort: req.effort } : {}),
    ...(req.suggest ? { promptSuggestions: true } : {}),
    // an isolated thread: the project's own settings, hooks, permissions and .mcp.json (the trusted checkout)
    ...(turn.isolated || turn.fork ? { projectConfigRoot: turn.configRoot } : {}),
    ...(turn.title && !req.resume ? { title: turn.title } : {}),
    stderr: (line: string) => log(`agent stderr: ${line.trimEnd()}`),
  };

  log(`agent: start in ${dir}${req.resume ? ` (resume ${req.resume})` : ""} with ${claude}`);
  const t0 = Date.now();
  let resulted = false;
  // Claude Code ends when its background work has (a dev server Claude left running, an agent), not with the
  // answer, and may go on by itself when some of it finishes: every answer ends with its own `result`
  let background: string[] = [];
  /** Everything it left running, what isn't said too: the session is open until that ends. */
  let leftRunning = 0;
  const heard = new CommandsHeard();
  let answered = false;
  let cost = 0;
  try {
    const query = opts.query ?? (fake ? fakeQuery : engine === "claude" ? sdkQuery : engineQuery(engine, {
      path: claude, mode: req.mode ?? "edit", log, askQuestions, askForm,
      ...(role ? { role } : {}),
      skills: [...skills.filter((s) => s.source !== "builtin"), ...roleSkills],
      skillsOff: req.skillsOff ?? [],
      // a parallel step's limits: Claude Code has them as hooks
      ...(turn.scope !== undefined ? { lane: "scope" as const, denied: (file: string) => scopeDenial(dir, turn.scope!, "Edit", { file_path: file }, { configRoot: turn.configRoot }) } : {}),
      ...(turn.fork ? { lane: "copy" as const, denied: (file: string) => treeDenial(turn.fork!.tree, turn.fork!.guarded, "Edit", { file_path: file }, { cwd: dir }) } : {}),
    }));
    // attachments: saved where Claude may read them (their own folders only), images and PDFs inline too
    let prompt: Parameters<typeof sdkQuery>[0]["prompt"] = req.prompt;
    if (req.attachments?.length) {
      const saved = saveAttachments(opts.attachmentsDir ?? join(tmpdir(), "pv-agent-attachments"), req.attachments);
      prompt = promptWith(req.prompt, req.attachments, saved, engine === "claude");
      options.additionalDirectories = [...(options.additionalDirectories ?? []), ...saved.map((s) => dirname(s.path))];
      log(`agent: ${saved.length} attachment(s), ${saved.filter((s) => s.inline === "image" || (engine === "claude" && s.inline === "document")).length} inline`);
    }
    const q = query({ prompt, options: engine === "claude" ? options : (forOthers(options) as Options) });
    const rest = q[Symbol.asyncIterator]();
    /** The turn is over, and what's left of its messages is read for a suggestion. */
    let handedOver = false;
    const messages: AsyncIterable<SDKMessage> = {
      [Symbol.asyncIterator]: () => ({
        next: () => rest.next(),
        return: async () => {
          if (!handedOver) await rest.return?.(undefined);
          return { done: true, value: undefined };
        },
      }),
    };
    for await (const m of messages) {
      const tasks = backgroundOf(m);
      if (m.type === "system" && m.subtype === "background_tasks_changed") leftRunning = m.tasks.length;
      if (tasks && tasks.join("\n") !== background.join("\n")) emit({ type: "background", tasks: (background = tasks) });
      // the plan's meters once the turn has its answer (an experimental control request: never holds the turn)
      if (m.type === "result") {
        const rows = await planLimits(q, log);
        if (rows?.length) emit({ type: "limits", rows, complete: true });
      }
      const commands = heard.next(m);
      if (commands) emit({ type: "mcp_commands", commands });
      for (const e of toEvents(dir, m)) {
        if (e.type === "text") lastText = e.text;
        if (e.type === "tool_result") scheduleChanges();
        if (e.type === "tool" && !READ_TOOLS.has(e.name) && !EDIT_TOOLS.has(e.name)) ran = true;
        if (e.type === "result") {
          if (resulted && (planned || answered)) continue;
          resulted = true;
          answered = !session.abort.signal.aborted;
          // (the session's total so far)
          const total = e.costUsd;
          e.costUsd = Math.max(0, total - cost);
          cost = total;
          // after a plan, the interrupting deny may end the turn as an error: it's a plan ready, not a failure
          if (planned && !e.ok) {
            emit({ ...e, ok: true, text: "Plan ready" });
            continue;
          }
          if (e.ok && !planned && answered) await tellFlows();
        }
        if (e.type === "delta" || e.type === "text" || e.type === "tool") answered = false;
        if (e.type === "session" && req.agent) emit({ ...e, agent: req.agent });
        else emit(e);
      }
      // only a suggestion can still come: the turn doesn't wait for it
      if (req.suggest && m.type === "result" && m.subtype === "success" && answered && !planned && !leftRunning) {
        handedOver = true;
        awaitSuggestion(sessionKey, rest, session.abort);
        break;
      }
    }
    if (planned && !resulted) emit({ type: "result", ok: true, text: "Plan ready", sessionId: "", turns: 0, costUsd: 0, ms: Date.now() - t0 });
    else if (session.abort.signal.aborted && !answered) emit({ type: "cancelled" });
  } catch (e) {
    if (planned) {
      if (!resulted) emit({ type: "result", ok: true, text: "Plan ready", sessionId: "", turns: 0, costUsd: 0, ms: Date.now() - t0 });
      log(`agent: ended after the plan: ${(e as Error).message}`);
    } else if (session.abort.signal.aborted) {
      // only the background work was stopped: the answer stands
      if (!answered) emit({ type: "cancelled" });
    }
    // after an error result the SDK throws too: the result already said why
    else if (resulted) log(`agent: ended with an error result: ${(e as Error).message}`);
    else {
      log(`agent: failed: ${(e as Error).stack ?? e}`);
      emit({ type: "error", message: (e as Error).message || String(e) });
    }
  } finally {
    if (background.length) emit({ type: "background", tasks: [] });
    for (const p of [...session.pending.values()]) p.settle(false, "The session ended");
    stopWatching?.();
    for (const [t, check] of [...late]) {
      clearTimeout(t);
      check();
    }
    // the turn's last list of changed files, before the diagram's last read (it takes the new ones in)
    clearTimeout(changesTimer);
    if (!opts.signal?.aborted) void readChanges(true);
    await changesRun;
    // The diagram catches up: typed after a finished turn, structure only after a stop; nothing
    // when the page went away (no one to show it to).
    if (follower) {
      if (opts.signal?.aborted) follower.dispose();
      else await follower.finish(!session.abort.signal.aborted);
    }
    opts.signal?.removeEventListener("abort", onOuterAbort);
    // the tip first, then the session ends: a finish that follows sees the thread's last commit (N10)
    if (turn.isolated && !turn.fork && opts.threads) await updateTip(opts.threads, turn.root, turn.thread).catch(() => {});
    sessions.delete(sessionKey);
    log(`agent: ended after ${Date.now() - t0}ms`);
    emit({ type: "done" });
  }
}

/** Reads an /api/agent request body: the fields checked, or an error to send back (400). */
export function parseAgentRequest(body: unknown): AgentRequest | { error: string } {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  if (typeof b.path !== "string" || !b.path) return { error: "path is required" };
  if (typeof b.prompt !== "string" || !b.prompt.trim()) return { error: "prompt is required" };
  if (b.engine !== undefined && !AGENT_ENGINES.includes(b.engine as AgentEngine)) return { error: appSent(`engine`, `one of ${AGENT_ENGINES.join(", ")}`) };
  // both end up as `claude` arguments: never one that starts with a dash (an option)
  if (b.resume !== undefined && (typeof b.resume !== "string" || !/^[0-9a-f][0-9a-f-]{7,63}$/i.test(b.resume))) return { error: appSent("resume", "a session id") };
  if (b.model !== undefined && (typeof b.model !== "string" || !/^\w[\w.[\]-]{0,99}$/.test(b.model))) return { error: appSent("model", "a model name") };
  if (b.snapshot !== undefined && (typeof b.snapshot !== "string" || !/^[\w.-]+\.json$/.test(b.snapshot) || b.snapshot === "index.json")) return { error: appSent("snapshot", "a snapshot file name") };
  if (b.baseline !== undefined && (typeof b.baseline !== "string" || !/^[0-9a-f-]{36}$/.test(b.baseline))) return { error: appSent("baseline", "a baseline id") };
  if (b.mode !== undefined && !AGENT_MODES.includes(b.mode as AgentMode)) return { error: appSent(`mode`, `one of ${AGENT_MODES.join(", ")}`) };
  if (b.agent !== undefined && (typeof b.agent !== "string" || !ENTRY_NAME.test(b.agent))) return { error: appSent("agent", "an agent name") };
  if (b.thread !== undefined && (typeof b.thread !== "string" || !THREAD_ID.test(b.thread))) return { error: appSent("thread", "a thread id") };
  if (b.effort !== undefined && !EFFORTS.includes(b.effort as Effort)) return { error: appSent(`effort`, `one of ${EFFORTS.join(", ")}`) };
  if (b.instructions !== undefined && (typeof b.instructions !== "string" || b.instructions.length > INSTRUCTIONS_MAX || b.instructions.includes("\u0000"))) return { error: appSent(`instructions`, `text of at most ${INSTRUCTIONS_MAX} characters`) };
  if (b.lane !== undefined && (typeof b.lane !== "string" || !LANE_RE.test(b.lane))) return { error: appSent("lane", "a step id") };
  if (b.scope !== undefined && (typeof b.scope !== "string" || !!handoffProblem(b.scope))) return { error: appSent("scope", "a project-relative path outside .git, .claude and node_modules") };
  if (b.fork !== undefined && (typeof b.fork !== "string" || !THREAD_ID.test(b.fork))) return { error: appSent("fork", "a fork id") };
  if (b.suggest !== undefined && typeof b.suggest !== "boolean") return { error: appSent("suggest", "true or false") };
  if (b.designs !== undefined && typeof b.designs !== "boolean") return { error: appSent("designs", "true or false") };
  const attachments = b.attachments === undefined ? undefined : parseAttachments(b.attachments);
  if (attachments && "error" in attachments) return { error: attachments.error };
  const fileRules = b.fileRules === undefined ? undefined : parseRules(b.fileRules);
  if (typeof fileRules === "string") return { error: fileRules };
  if (b.skillsOff !== undefined && (!Array.isArray(b.skillsOff) || b.skillsOff.length > 100 || !b.skillsOff.every((n) => typeof n === "string" && ENTRY_NAME.test(n)))) return { error: appSent("skillsOff", "up to 100 skill names") };
  return {
    path: b.path,
    prompt: b.prompt,
    ...(b.engine && b.engine !== "claude" ? { engine: b.engine as AgentEngine } : {}),
    ...(b.resume ? { resume: b.resume as string } : {}),
    ...(b.model ? { model: b.model as string } : {}),
    ...(b.snapshot ? { snapshot: b.snapshot as string } : {}),
    ...(b.baseline ? { baseline: b.baseline as string } : {}),
    ...(b.mode ? { mode: b.mode as AgentMode } : {}),
    ...(b.agent ? { agent: b.agent as string } : {}),
    ...((b.skillsOff as string[] | undefined)?.length ? { skillsOff: b.skillsOff as string[] } : {}),
    ...(b.thread ? { thread: b.thread as string } : {}),
    ...(b.effort ? { effort: b.effort as Effort } : {}),
    ...(typeof b.instructions === "string" && b.instructions.trim() ? { instructions: b.instructions } : {}),
    ...(b.lane ? { lane: b.lane as string } : {}),
    ...(typeof b.scope === "string" ? { scope: b.scope } : {}),
    ...(typeof b.fork === "string" ? { fork: b.fork } : {}),
    ...(attachments?.length ? { attachments } : {}),
    ...(fileRules?.length ? { fileRules } : {}),
    ...(b.suggest ? { suggest: true } : {}),
    ...(b.designs ? { designs: true } : {}),
  };
}

