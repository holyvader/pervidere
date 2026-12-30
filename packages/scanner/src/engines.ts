import { randomUUID } from "node:crypto";
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { HookCallback, Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentEngine, AgentMode, AgentQuestion, EngineStatus, SkillDef } from "@pervidere/schema";
import type { TurnRole } from "./agentLibrary.ts";
import { fakeAgentOn } from "./fakeAgent.ts";
import { userPath } from "./userPath.ts";
import type { FormAnswer, FormRequest } from "./questions.ts";

/*
 * The assistants besides Claude Code: Codex (codexQuery.ts, `codex app-server`) and Gemini CLI
 * (geminiQuery.ts, `gemini --acp`). Each is a function shaped like the Agent SDK's `query`: it runs one
 * turn of the user's own installed tool, with their login, and yields the SDK's messages, so
 * scanner/src/agent.ts handles all three the same way (questions, changed files, the diagram).
 * This file: where their tools are, and what the two have in common.
 */

export type OtherEngine = Exclude<AgentEngine, "claude">;

const TOOL: Record<OtherEngine, { exe: string; env: string; missing: string }> = {
  codex: { exe: "codex", env: "PERVIDERE_CODEX_PATH", missing: "Codex isn't installed (no `codex` on PATH). Install it with `npm install -g @openai/codex` or `brew install --cask codex`, then run `codex login`." },
  gemini: { exe: "gemini", env: "PERVIDERE_GEMINI_PATH", missing: "Gemini CLI isn't installed (no `gemini` on PATH). Install it with `npm install -g @google/gemini-cli`, then add an API key: Google accounts for personal use can't sign in to it any more." },
};

const isExecutable = (p: string) => {
  try {
    accessSync(p, constants.X_OK);
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

const found = new Map<OtherEngine, EngineStatus>();

/** An assistant's executable: its PERVIDERE_…_PATH, else the first on the login shell's PATH (npm and nvm folders are only there). Cached; `refresh` looks again. */
export async function findEngine(engine: OtherEngine, refresh = false): Promise<EngineStatus> {
  if (fakeAgentOn()) return { path: "fake" };
  const known = found.get(engine);
  if (known?.path && !refresh) return known;
  const t = TOOL[engine];
  const env = process.env[t.env];
  let status: EngineStatus;
  if (env) status = isExecutable(env) ? { path: env } : { path: null, error: `${t.env} is not an executable file: ${env}` };
  else {
    const exe = process.platform === "win32" ? `${t.exe}.exe` : t.exe;
    const dirs = [...(process.env.PATH ?? "").split(delimiter), ...(await userPath()).split(delimiter), join(homedir(), ".local", "bin")].filter(Boolean);
    const hit = dirs.map((d) => join(d, exe)).find(isExecutable);
    status = hit ? { path: hit } : { path: null, error: t.missing };
  }
  found.set(engine, status);
  return status;
}

/** The tool's environment: the login shell's PATH (npm's launchers start with `#!/usr/bin/env node`), its own folder first. */
export async function engineEnv(path: string): Promise<NodeJS.ProcessEnv> {
  return { ...process.env, PATH: [dirname(path), process.env.PATH, await userPath()].filter(Boolean).join(delimiter) };
}

/**
 * Claude Code's environment. The desktop app starts with launchd's short PATH, which Claude's commands, hooks
 * and MCP servers would inherit. The login shell's PATH goes first, in the user's order: their node and git
 * win over the system's, and over whatever sits beside `claude` (Homebrew's folder), which comes last.
 */
export async function claudeEnv(path: string): Promise<NodeJS.ProcessEnv> {
  const dirs = [await userPath(), process.env.PATH ?? "", dirname(path)].flatMap((p) => p.split(delimiter)).filter(Boolean);
  return { ...process.env, PATH: [...new Set(dirs)].join(delimiter) };
}

/** What a turn of another assistant is run with (what agent.ts knows and the SDK's `Options` have no word for). */
export interface EngineTurn {
  path: string;
  mode: AgentMode;
  log: (line: string) => void;
  askQuestions?: (questions: AgentQuestion[], signal: AbortSignal) => Promise<string | undefined>;
  /** An MCP server's form, page or yes/no (questions.ts). */
  askForm?: (request: FormRequest, signal: AbortSignal) => Promise<FormAnswer>;
  /** The role it has taken on (its prompt is in the instructions already). */
  role?: TurnRole;
  /** The skills the message names (`/name`), and those its role works with (`role`). */
  skills?: readonly (SkillDef & { role?: true })[];
  /** Skills switched off, by name. */
  skillsOff?: readonly string[];
  /** A flow's parallel step: the one path it may write ("scope"), or its own copy of the project ("copy"). */
  lane?: "scope" | "copy";
  /** Why such a step may not write a file (undefined: the mode decides): asked before every edit, whatever the mode. */
  denied?: (file: string) => string | undefined;
}

/** The mode a turn runs in: a role that only reads never writes, whatever the panel says. */
export const modeWith = (mode: AgentMode, role: TurnRole | undefined): AgentMode => (role?.readOnly && mode !== "plan" ? "ask" : mode);
/** A role as the instructions have it. */
export const roleText = (r: TurnRole) => `Your role in this turn is "${r.name}". Work as it says:\n${r.prompt}`;
/** The skills it works with, as said to an assistant (`$name` for Codex). */
export const roleSkillsText = (names: readonly string[], sign = "") => (names.length ? `Your role works with these skills: ${names.map((n) => sign + n).join(", ")}. Use them whenever the work calls for them.` : "");

/** How each mode is put to an assistant that isn't Claude Code (its tools have other names, and commands run where it reads files with them). */
export const ENGINE_MODE_RULES: Record<AgentMode, string> = {
  ask: "Mode: Read only. The user wants answers, not changes: don't edit files or run anything that changes something; explain, and say what you would change.",
  plan: "Mode: Plan. Research, then answer with a plan as your final message, in Markdown. Don't change anything, and don't start on the plan until the user approves it.",
  default: "Mode: Ask before edits. File edits and commands are shown to the user for approval first: make each one small and self-explanatory, and if the user declines one, ask what they want instead of trying another way.",
  edit: "Mode: Accept edits. File edits inside the project go ahead without asking; commands and anything outside the project still ask the user.",
  auto: "Mode: Auto. You work in a sandbox: edits and commands inside the project go ahead, and anything beyond it asks the user. Stay within the task.",
  bypass: "Mode: Bypass permissions. Nothing asks the user: be conservative, stay inside the project, and never run destructive commands (deleting data, force-pushing, changing anything outside the project) without the user saying so in this conversation.",
};

/** The text the app adds to Claude Code's system prompt, for tools that take it another way. */
export const appendedPrompt = (o: Options): string => {
  const sp = o.systemPrompt;
  return typeof sp === "string" ? sp : sp && typeof sp === "object" && "append" in sp ? (sp.append ?? "") : "";
};

/** A message as agentAttachments.ts `promptWith` makes it: its text, and its images inline (documents are named by path in the text). */
export async function readPrompt(prompt: string | AsyncIterable<unknown>): Promise<{ text: string; images: { type: string; data: string }[] }> {
  if (typeof prompt === "string") return { text: prompt, images: [] };
  let text = "";
  const images: { type: string; data: string }[] = [];
  for await (const m of prompt) {
    const content = (m as { message?: { content?: unknown } }).message?.content;
    if (typeof content === "string") text += content;
    else if (Array.isArray(content))
      for (const b of content as { type?: string; text?: string; source?: { media_type?: string; data?: string } }[]) {
        if (b.type === "text") text += b.text ?? "";
        else if (b.type === "image" && b.source?.data) images.push({ type: b.source.media_type ?? "image/png", data: b.source.data });
      }
  }
  return { text, images };
}

/** Whether a turn is followed by the question what the user may write next: as Claude Code, from the second answer on and not for a plan. */
export const suggests = (o: Options, mode: AgentMode): boolean => !!o.promptSuggestions && !!o.resume && mode !== "plan";

/** Whether `p` (absolute, or relative to `dir`) is inside `dir`. */
export function inFolder(dir: string, p: string): boolean {
  const rel = relative(dir, resolve(dir, p));
  return !!rel && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export interface TurnUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
}

/** The SDK's messages, made from what another tool reports; and the app's hooks and questions, asked as the SDK asks them. */
export class SdkVoice {
  private readonly t0 = Date.now();
  session = "";

  constructor(private readonly o: Options) {}

  private msg(m: Record<string, unknown>): SDKMessage {
    return { uuid: randomUUID(), session_id: this.session, parent_tool_use_id: null, ...m } as unknown as SDKMessage;
  }
  init(session: string, model: string): SDKMessage {
    this.session = session;
    return this.msg({ type: "system", subtype: "init", model, cwd: this.o.cwd, permissionMode: this.o.permissionMode ?? "default" });
  }
  delta(text: string): SDKMessage {
    return this.msg({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } } });
  }
  text(text: string): SDKMessage {
    return this.msg({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } });
  }
  tool(id: string, name: string, input: unknown): SDKMessage {
    return this.msg({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name, input }] } });
  }
  toolResult(id: string, failed: boolean): SDKMessage {
    return this.msg({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "", is_error: failed }] } });
  }
  suggestion(suggestion: string): SDKMessage {
    return this.msg({ type: "prompt_suggestion", suggestion });
  }
  result(text: string, usage?: TurnUsage): SDKMessage {
    return this.msg({ type: "result", subtype: "success", result: text, is_error: false, num_turns: 1, total_cost_usd: 0, duration_ms: Date.now() - this.t0, usage: usage ?? {} });
  }
  failed(why: string, usage?: TurnUsage): SDKMessage {
    return this.msg({ type: "result", subtype: "error_during_execution", errors: [why], is_error: true, num_turns: 1, total_cost_usd: 0, duration_ms: Date.now() - this.t0, usage: usage ?? {} });
  }

  /** The user's answer to a question (`canUseTool`); without anyone to ask, no. */
  async allowed(tool: string, input: Record<string, unknown>, id: string, title?: string, requestSignal?: AbortSignal): Promise<boolean> {
    // what was said before the question is on its way (a queue): it's read first
    await new Promise((ok) => setImmediate(ok));
    const signal = requestSignal ?? this.o.abortController?.signal ?? new AbortController().signal;
    if (signal.aborted) return false;
    const r = await this.o.canUseTool?.(tool, input, { signal, toolUseID: id, ...(title ? { title } : {}) } as never);
    return r?.behavior === "allow";
  }
  /** Says a file was written, as Claude Code's PostToolUse hook does: the app lists it and the diagram follows. */
  async edited(path: string, id: string) {
    const cwd = this.o.cwd ?? process.cwd();
    const file_path = resolve(cwd, path);
    for (const m of this.o.hooks?.PostToolUse ?? [])
      for (const hook of m.hooks as HookCallback[])
        await hook({ hook_event_name: "PostToolUse", tool_name: "Edit", tool_input: { file_path }, tool_response: {}, tool_use_id: id, session_id: this.session, transcript_path: "", cwd } as never, id, { signal: new AbortController().signal });
  }
  /** Shows the plan card (the app's answer to ExitPlanMode). */
  async plan(text: string) {
    await this.allowed("ExitPlanMode", { plan: text }, randomUUID());
  }
}
