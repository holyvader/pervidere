import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { cacheRoot } from "./cache.ts";
import { appendedPrompt, engineEnv, type EngineTurn, inFolder, readPrompt, SdkVoice, suggests } from "./engines.ts";
import { Feed, RpcError, RpcProcess } from "./jsonRpc.ts";
import { SUGGEST_PROMPT } from "./suggestion.ts";

/*
 * One turn of Gemini CLI, through its ACP mode (`gemini --acp`, the Agent Client Protocol editors use;
 * checked against 0.74): a new session, or the conversation's loaded by id. Gemini always runs in its
 * "default" approval mode, where every edit and command asks; the app answers by the panel's mode
 * (yes to edits inside the project in Accept edits…), so a mode never depends on Gemini's own
 * settings or on the folder being trusted there.
 */

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);

export const GEMINI_SIGN_IN = "Gemini CLI has no working sign-in. Put GEMINI_API_KEY=… (from https://aistudio.google.com/apikey) in ~/.gemini/.env, or run `gemini` in a terminal and choose how to sign in. Google accounts for personal use can't sign in to it any more.";

/**
 * Read only and Plan: the tools that write are refused by Gemini's own policy engine, above the
 * user's rules (a tool the user always allows would otherwise not ask). Its own plan mode isn't used:
 * leaving it can switch the session to one that asks nothing.
 */
export const READ_ONLY_POLICY = `[[rule]]
toolName = ["write_file", "replace", "run_shell_command", "enter_plan_mode", "exit_plan_mode"]
decision = "deny"
priority = 999
denyMessage = "The user chose a read-only mode in Pervidere: answer without changing anything."
`;

/** Gemini CLI's own tools (its docs' tools reference, 0.74): what a role's list leaves out is refused by name. */
const GEMINI_TOOLS = ["run_shell_command", "glob", "grep_search", "list_directory", "read_file", "read_many_files", "replace", "write_file", "ask_user", "write_todos", "tracker_create_task", "tracker_update_task", "tracker_get_task", "tracker_list_tasks", "tracker_add_dependency", "tracker_visualize", "list_mcp_resources", "read_mcp_resource", "google_web_search", "web_fetch"];
const matches = (tool: string, pattern: string) => new RegExp(`^${pattern.split("*").map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(tool);

/**
 * The turn's rules for Gemini's policy engine, above the user's own. Skills are used without asking, as
 * Claude Code and Codex do, but for those switched off; a role with a list of tools has no others.
 */
export function geminiPolicy(turn: Pick<EngineTurn, "mode" | "role" | "skillsOff" | "lane">): string {
  const off = turn.skillsOff ?? [];
  const tools = turn.role?.tools;
  const refused = tools ? [...GEMINI_TOOLS.filter((t) => !tools.some((p) => matches(t, p))), ...(tools.some((p) => p === "*" || p.startsWith("mcp_")) ? [] : ["mcp_*"])] : [];
  const only = `Your role "${turn.role?.name}" doesn't use this tool.`;
  return [
    ...(turn.mode === "ask" || turn.mode === "plan" ? [READ_ONLY_POLICY] : []),
    ...(refused.length ? [`[[rule]]\ntoolName = ${JSON.stringify(refused)}\ndecision = "deny"\npriority = 998\ndenyMessage = ${JSON.stringify(only)}\n`] : []),
    ...(off.length ? [`[[rule]]\ntoolName = "activate_skill"\nargsPattern = ${JSON.stringify(`"name":"(?:${off.join("|")})"`)}\ndecision = "deny"\npriority = 997\ndenyMessage = "The user switched this skill off in Pervidere."\n`] : []),
    // a parallel step's edits are always asked about, so its limits hold even where the user always allows edits
    ...(turn.lane ? [`[[rule]]\ntoolName = ["write_file", "replace"]\ndecision = "ask_user"\npriority = 900\n`] : []),
    `[[rule]]\ntoolName = "activate_skill"\ndecision = "allow"\npriority = 500\n`,
  ].join("\n");
}

const EDITS = new Set(["edit", "delete", "move"]);

/** The files a tool call names: its diffs' paths, else its locations. */
export function filesOf(call: Obj): string[] {
  const diffs = list(call.content).filter((c) => c.type === "diff").map((c) => str(c.path));
  const all = diffs.length ? diffs : list(call.locations).map((l) => str(l.path));
  return [...new Set(all.filter(Boolean))];
}

/** A tool call as the app names Claude's: the tool, and the input its row and question show. */
export function toolOf(call: Obj): { name: string; input: Obj } {
  const title = str(call.title);
  const about: Obj = title ? { description: title } : {};
  const mcp = obj(obj(obj(call._meta)["gemini-cli"]).mcp);
  if (mcp.server_name) return { name: `mcp__${str(mcp.server_name)}__${str(mcp.tool_name)}`, input: { description: title } };
  const file = filesOf(call)[0];
  switch (call.kind) {
    case "execute":
      return { name: "Bash", input: { command: title } };
    case "edit":
    case "delete":
    case "move":
      return { name: "Edit", input: file ? { file_path: file } : about };
    case "read":
      return { name: "Read", input: file ? { file_path: file } : about };
    case "search":
      return { name: "Grep", input: { pattern: title } };
    case "fetch":
      return { name: "WebFetch", input: about };
    default:
      return { name: "Tool", input: about };
  }
}

async function open(path: string, cwd: string, args: string[], on: { update: (u: Obj) => void; ask: (p: Obj) => Promise<unknown>; exit: (why: string) => void; log: (l: string) => void }): Promise<RpcProcess> {
  const rpc = new RpcProcess({
    command: path,
    args: ["--acp", ...args],
    cwd,
    env: await engineEnv(path),
    onNotification: (method, p) => method === "session/update" && on.update(obj(p.update)),
    onRequest: (method, p) => (method === "session/request_permission" ? on.ask(p) : Promise.reject(new Error(`${method} isn't supported by Pervidere`))),
    onStderr: on.log,
    onExit: on.exit,
  });
  await rpc.request("initialize", { protocolVersion: 1, clientInfo: { name: "pervidere", title: "Pervidere", version: "1" }, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
  return rpc;
}

const signIn = (e: unknown): Error => (e instanceof RpcError && e.code === -32000 ? new Error(`${GEMINI_SIGN_IN} (${e.message})`) : (e as Error));

/** Runs one turn of Gemini CLI, yielding the Agent SDK's messages. */
export async function* geminiQuery(prompt: string | AsyncIterable<unknown>, o: Options, turn: EngineTurn): AsyncGenerator<SDKMessage> {
  const cwd = o.cwd ?? process.cwd();
  const signal = o.abortController?.signal;
  const voice = new SdkVoice(o);
  const feed = new Feed<SDKMessage>();
  const { mode } = turn;
  const readOnly = mode === "ask" || mode === "plan";
  /** A resumed session's past messages are sent again while it loads: not this turn's. */
  let live = false;
  let text = "";
  let lastText = "";
  const calls = new Map<string, Obj>();
  const done = new Set<string>();

  /** Gemini streams its text in pieces only: a message is whole when a tool starts or the turn ends. */
  const flush = () => {
    if (text.trim()) {
      lastText = text;
      feed.push(voice.text(text));
    }
    text = "";
  };
  const show = (call: Obj) => {
    const id = str(call.toolCallId);
    const known = calls.get(id);
    calls.set(id, { ...known, ...call });
    if (known) return;
    flush();
    const t = toolOf(call);
    feed.push(voice.tool(id, t.name, t.input));
  };
  /** What it says to the question what the user may write next. */
  let aside: string | undefined;
  const update = (u: Obj) => {
    if (aside !== undefined) {
      if (u.sessionUpdate === "agent_message_chunk") aside += str(obj(u.content).text);
      return;
    }
    if (!live) return;
    if (u.sessionUpdate === "agent_message_chunk") {
      const piece = str(obj(u.content).text);
      // an answer cut off and started again
      if (obj(u._meta).reset) text = "";
      text += piece;
      if (piece) feed.push(voice.delta(piece));
    } else if (u.sessionUpdate === "plan") {
      feed.push(voice.tool("plan", "TodoWrite", { todos: list(u.entries).map((e) => ({ content: str(e.content), status: str(e.status) })) }));
    } else if (u.sessionUpdate === "tool_call" || u.sessionUpdate === "tool_call_update") {
      const id = str(u.toolCallId);
      show(u);
      if ((u.status !== "completed" && u.status !== "failed") || done.has(id)) return;
      done.add(id);
      feed.push(voice.toolResult(id, u.status === "failed"));
      const call = calls.get(id)!;
      if (u.status === "completed" && EDITS.has(str(call.kind))) for (const f of filesOf(call)) void voice.edited(f, id).catch((e: Error) => turn.log(`gemini: ${e.message}`));
    }
  };

  /**
   * Gemini can't copy a conversation: it's asked in a new session, with the last message and answer in the
   * question, by its smallest model. The session is of a folder of the app's own, never among the project's.
   */
  const suggest = async (said: string) => {
    const dir = join(dirname(cacheRoot()), "aside");
    mkdirSync(dir, { recursive: true });
    const s = await rpc!.request("session/new", { cwd: dir, mcpServers: [] });
    const sessionId = str(s.sessionId);
    const small = list(obj(s.models).availableModels).map((m) => str(m.modelId)).find((m) => m.includes("flash-lite"));
    if (small) await rpc!.request("session/set_model", { sessionId, modelId: small });
    aside = "";
    await rpc!.request("session/prompt", { sessionId, prompt: [{ type: "text", text: `<conversation>\nUser: ${said.slice(0, 4000)}\n\nYou: ${lastText.slice(-6000)}\n</conversation>\n\n${SUGGEST_PROMPT}` }] });
    if (aside.trim()) feed.push(voice.suggestion(aside));
  };

  const ask = async (p: Obj): Promise<unknown> => {
    // nobody is asked anything for a suggestion
    if (aside !== undefined) return { outcome: { outcome: "cancelled" } };
    const call = obj(p.toolCall);
    show(call);
    const once = list(p.options).find((x) => x.kind === "allow_once");
    const files = filesOf(call);
    const isEdit = EDITS.has(str(call.kind));
    let yes: boolean;
    const why = isEdit && turn.denied ? (files.length ? files.map(turn.denied).find(Boolean) : "it doesn't say which file") : undefined;
    if (why) turn.log(`gemini: edit refused: ${why}`);
    if (readOnly || !once || why) yes = false;
    else if (mode === "bypass") yes = true;
    // (Gemini has no sandbox to leave Auto to: it acts as Accept edits)
    else if ((mode === "edit" || mode === "auto") && isEdit && files.length > 0 && files.every((f) => inFolder(cwd, f))) yes = true;
    else {
      const t = toolOf(call);
      const diffs = list(call.content).filter((c) => c.type === "diff").map((c) => ({ file: str(c.path), before: str(c.oldText), after: str(c.newText) }));
      yes = await voice.allowed(t.name, { ...t.input, ...(diffs.length ? { changes: diffs } : {}) }, str(call.toolCallId), isEdit && files.length ? files.map((f) => (inFolder(cwd, f) ? relative(cwd, f) : f)).join(", ") : undefined);
    }
    return { outcome: yes ? { outcome: "selected", optionId: once!.optionId } : { outcome: "cancelled" } };
  };

  if (signal?.aborted) return;
  const temp = mkdtempSync(join(tmpdir(), "pv-gemini-"));
  let rpc: RpcProcess | undefined;
  let session = "";
  let force: ReturnType<typeof setTimeout> | undefined;
  /** It has answered, and is only asked what may come next. */
  let asking = false;
  const onAbort = () => {
    if (asking) return feed.end();
    if (!live) return rpc?.close(), feed.end();
    rpc?.notify("session/cancel", { sessionId: session });
    force = setTimeout(() => feed.end(), 2000);
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    writeFileSync(join(temp, "turn.toml"), geminiPolicy(turn));
    const skills = turn.skills ?? [];
    const folders = [...(o.additionalDirectories ?? []), ...skills.map((s) => dirname(s.file))];
    const args = [...(o.model ? ["--model", o.model] : []), "--admin-policy", join(temp, "turn.toml"), ...(folders.length ? ["--include-directories", folders.join(",")] : [])];
    rpc = await open(turn.path, cwd, args, { update, ask, exit: (why) => feed.fail(new Error(`Gemini: ${why}`)), log: (l) => turn.log(`gemini stderr: ${l.slice(0, 500)}`) });
    const at = { cwd, mcpServers: [] };
    const opened = await (o.resume ? rpc.request("session/load", { sessionId: o.resume, ...at }) : rpc.request("session/new", at)).catch((e: unknown) => Promise.reject(signIn(e)));
    session = o.resume ?? str(opened.sessionId);
    await rpc.request("session/set_mode", { sessionId: session, modeId: "default" });
    yield voice.init(session, o.model ?? (str(obj(opened.models).currentModelId) || "gemini"));
    const input = await readPrompt(prompt);
    // a skill the message names is handed over whole: Gemini has no way to be told to start one
    const about = [appendedPrompt(o), ...skills.map((s) => `${s.role ? `Your role works with the skill "${s.name}": use it whenever the work calls for it.` : `The user asks for the skill "${s.name}" (/${s.name} in their message). Follow it.`} Its other files are in ${dirname(s.file)}:\n<skill name="${s.name}">\n${s.body ?? ""}\n</skill>`)].filter(Boolean).join("\n\n");
    const parts = [...input.images.map((i) => ({ type: "image", mimeType: i.type, data: i.data })), { type: "text", text: about ? `<pervidere>\n${about}\n</pervidere>\n\n${input.text}` : input.text }];
    if (signal?.aborted) return;
    live = true;
    rpc.request("session/prompt", { sessionId: session, prompt: parts }).then(
      async (r) => {
        flush();
        const u = obj(r.usage);
        const cached = num(u.cachedReadTokens);
        const usage = { input_tokens: Math.max(0, num(u.inputTokens) - cached), output_tokens: num(u.outputTokens) + num(u.thoughtTokens), cache_read_input_tokens: cached, cache_creation_input_tokens: 0 };
        if (r.stopReason === "end_turn") {
          if (mode === "plan" && lastText) await voice.plan(lastText);
          feed.push(voice.result(lastText, usage));
          if (suggests(o, mode)) {
            asking = true;
            await suggest(input.text).catch((e: Error) => turn.log(`gemini: no suggestion: ${e.message}`));
          }
        } else if (r.stopReason !== "cancelled") feed.push(voice.failed(r.stopReason === "max_tokens" ? "The conversation got too long for Gemini: start a new one" : r.stopReason === "refusal" ? "Gemini declined to answer" : "Gemini stopped before it finished", usage));
        feed.end();
      },
      (e: unknown) => {
        flush();
        feed.fail(signIn(e));
      },
    );
    yield* feed;
  } catch (e) {
    if (!signal?.aborted) throw e;
  } finally {
    clearTimeout(force);
    signal?.removeEventListener("abort", onAbort);
    rpc?.close();
    rmSync(temp, { recursive: true, force: true });
  }
}

/** The models Gemini CLI offers this sign-in. */
export async function geminiModels(path: string): Promise<{ id: string; label: string }[]> {
  const cwd = mkdtempSync(join(tmpdir(), "pv-gemini-"));
  let rpc: RpcProcess | undefined;
  try {
    rpc = await open(path, cwd, [], { update: () => {}, ask: () => Promise.reject(new Error("Not now")), exit: () => {}, log: () => {} });
    const r = await rpc.request("session/new", { cwd, mcpServers: [] }).catch((e: unknown) => Promise.reject(signIn(e)));
    return list(obj(r.models).availableModels).filter((m) => str(m.modelId)).map((m) => ({ id: str(m.modelId), label: str(m.name) || str(m.modelId) }));
  } finally {
    rpc?.close();
    rmSync(cwd, { recursive: true, force: true });
  }
}
