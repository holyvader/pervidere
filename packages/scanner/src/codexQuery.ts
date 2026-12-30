import { createHash, randomUUID } from "node:crypto";
import { isAbsolute, relative } from "node:path";
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentMode, AgentQuestion } from "@pervidere/schema";
import { appendedPrompt, engineEnv, type EngineTurn, inFolder, readPrompt, SdkVoice, suggests, type TurnUsage } from "./engines.ts";
import { Feed, RpcProcess } from "./jsonRpc.ts";
import { SUGGEST_PROMPT } from "./suggestion.ts";

/*
 * One turn of Codex, through `codex app-server` (its editor extensions' own protocol; the shapes used
 * here were read from `codex app-server generate-ts`, 0.179): a new thread, or the conversation's
 * resumed by id. Codex asks before commands and patches with server requests, which become the app's
 * questions; what it runs and writes becomes tool rows and changed files.
 */

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

export const CODEX_SIGN_IN = "Codex isn't signed in. Run `codex login` in a terminal, then send the message again.";

/**
 * Each mode as Codex's approval policy and sandbox. "untrusted" asks before every patch and every
 * command that isn't a plain read; Accept edits then answers yes by itself to patches inside the
 * project (`onRequest`), so commands still ask, as with Claude. Auto leaves it to the sandbox.
 */
export const CODEX_MODE: Record<AgentMode, { approvalPolicy: string; sandbox: string }> = {
  ask: { approvalPolicy: "never", sandbox: "read-only" },
  plan: { approvalPolicy: "never", sandbox: "read-only" },
  default: { approvalPolicy: "untrusted", sandbox: "workspace-write" },
  edit: { approvalPolicy: "untrusted", sandbox: "workspace-write" },
  auto: { approvalPolicy: "on-request", sandbox: "workspace-write" },
  bypass: { approvalPolicy: "never", sandbox: "danger-full-access" },
};

/**
 * A parallel step's: every edit comes here to be checked, so none goes ahead by the sandbox alone. One that
 * may write a single path has a sandbox that writes nothing (an edit allowed here still lands); one with its
 * own copy writes only in there, whatever folders the user's settings add.
 */
export function codexMode(mode: AgentMode, lane?: "scope" | "copy"): { approvalPolicy: string; sandbox: string; config?: Record<string, unknown> } {
  const own = CODEX_MODE[mode];
  if (!lane || own.sandbox === "read-only") return own;
  if (lane === "scope") return { approvalPolicy: "untrusted", sandbox: "read-only" };
  return { approvalPolicy: mode === "auto" || mode === "bypass" ? "on-request" : own.approvalPolicy, sandbox: "workspace-write", config: { "sandbox_workspace_write.writable_roots": [] } };
}

/** A command as the user would write it: without the shell Codex wraps it in. */
export function plainCommand(item: Obj): string {
  const actions = Array.isArray(item.commandActions) ? item.commandActions.map((a) => str(obj(a).command)).filter(Boolean) : [];
  if (actions.length === 1) return actions[0]!;
  const command = str(item.command);
  return /^\S*sh -l?c '([^']*)'$/.exec(command)?.[1] ?? command;
}

const RPC_TIMEOUT = 60_000;
const IDLE_TIMEOUT = 10 * 60_000;

// thread/resume updates permissions but does not rewrite the model's earlier developer message.
// Remember only a digest. After an app restart we resend once, even for an unchanged mode.
const instructions = new Map<string, string>();

function questionsOf(p: Obj): AgentQuestion[] {
  return (Array.isArray(p.questions) ? p.questions : []).map(obj).map((q) => ({
    id: str(q.id), header: str(q.header), question: str(q.question),
    isSecret: q.isSecret === true, isOther: q.isOther === true,
    options: (Array.isArray(q.options) ? q.options : []).map(obj).map((option) => ({
      label: str(option.label), description: str(option.description),
    })).filter((option) => option.label),
  })).filter((q) => q.id && q.question);
}

function userAnswers(questions: AgentQuestion[], message?: string) {
  if (!message) return { answers: {} };
  const values: unknown = JSON.parse(message);
  if (!Array.isArray(values) || values.length !== questions.length) throw new Error("Missing answers");
  const answers = questions.map((q, i) => {
    const value = str(values[i]);
    if (!value.trim() || (q.options.length && !q.isOther && !q.options.some((option) => option.label === value))) throw new Error("Invalid answer");
    return [q.id, { answers: [value] }];
  });
  return { answers: Object.fromEntries(answers) };
}

interface Change {
  kind: string;
  path: string;
  diff: string;
  moved?: string;
}
const changesOf = (item: Obj): Change[] =>
  (Array.isArray(item.changes) ? item.changes : []).map(obj).map((c) => {
    const moved = str(obj(c.kind).move_path);
    return { kind: moved ? "move" : str(obj(c.kind).type), path: str(c.path), diff: str(c.diff), ...(moved ? { moved } : {}) };
  });
const pathsOf = (changes: Change[]) => changes.flatMap((c) => [c.path, ...(c.moved ? [c.moved] : [])]);

/** Codex's arguments: skills switched off are off for this run only, over the user's own settings. */
export const codexArgs = (skillsOff: readonly string[] = []) => [...(skillsOff.length ? ["-c", `skills.config=[${skillsOff.map((n) => `{name=${JSON.stringify(n)},enabled=false}`).join(",")}]`] : []), "app-server"];

/** Runs one turn of Codex, yielding the Agent SDK's messages. */
export async function* codexQuery(prompt: string | AsyncIterable<unknown>, o: Options, turn: EngineTurn): AsyncGenerator<SDKMessage> {
  const cwd = o.cwd ?? process.cwd();
  const signal = o.abortController?.signal;
  const voice = new SdkVoice(o);
  const feed = new Feed<SDKMessage>();
  const { mode } = turn;
  let threadId = "";
  let turnId = "";
  let lastText = "";
  let over = false;
  /** It has answered, and is only asked what may come next. */
  let asking = false;
  /** Finished items still being noted: the turn's end waits for them. */
  const noting: Promise<void>[] = [];
  const usage: TurnUsage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  /** Patches by item id: an approval names only the item. */
  const patches = new Map<string, Change[]>();
  const shown = new Set<string>();
  const commands = new Map<string, { command: string; cwd: string }>();
  const pending = new Map<string | number, AbortController>();
  const reviews = new Map<string, AbortController>();
  let idle: ReturnType<typeof setTimeout> | undefined;
  let streaming = false;
  const activity = () => {
    clearTimeout(idle);
    // No deadline while the person is reading a diff or answering questions.
    if (streaming && !over && !pending.size) idle = setTimeout(() => feed.fail(new Error("Codex stopped responding for 10 minutes.")), IDLE_TIMEOUT);
  };
  const stopRequests = () => {
    for (const controller of pending.values()) controller.abort();
  };

  const show = (item: Obj) => {
    const id = str(item.id);
    if (shown.has(id)) return;
    const say = (name: string, input: Obj) => (shown.add(id), feed.push(voice.tool(id, name, input)));
    if (item.type === "commandExecution") say("Bash", { command: plainCommand(item) });
    else if (item.type === "mcpToolCall") say(`mcp__${str(item.server)}__${str(item.tool)}`, obj(item.arguments));
    else if (item.type === "webSearch") say("WebSearch", { query: str(item.query) });
  };
  const finish = async (item: Obj) => {
    const id = str(item.id);
    if (item.type === "agentMessage") {
      const text = str(item.text);
      if (!text.trim()) return;
      lastText = text;
      feed.push(voice.text(text));
      return;
    }
    if (item.type === "fileChange") {
      const current = changesOf(item);
      const changes = current.length ? current : patches.get(id) ?? [];
      changes.forEach((c, i) => feed.push(voice.tool(`${id}:${i}`, "Edit", { file_path: c.moved ?? c.path })));
      const failed = item.status !== "completed";
      changes.forEach((_, i) => feed.push(voice.toolResult(`${id}:${i}`, failed)));
      if (!failed) for (const p of pathsOf(changes)) await voice.edited(p, id);
      return;
    }
    show(item);
    const failed = item.status === "failed" || item.status === "declined";
    if (shown.has(id)) feed.push(voice.toolResult(id, failed));
  };

  /** The question what the user may write next, in a copy of the conversation that isn't kept. */
  let aside: { threadId: string; text: string; ended: () => void } | undefined;
  const suggest = async () => {
    const fork = await rpc.request("thread/fork", { threadId, ephemeral: true, excludeTurns: true, cwd, approvalPolicy: "never", sandbox: "read-only" });
    await new Promise<void>((ended, fail) => {
      aside = { threadId: str(obj(fork.thread).id), text: "", ended };
      rpc.request("turn/start", { threadId: aside.threadId, effort: "low", input: [{ type: "text", text: SUGGEST_PROMPT, text_elements: [] }] }).catch(fail);
    });
    if (aside?.text) feed.push(voice.suggestion(aside.text));
  };

  const onNotification = (method: string, p: Obj) => {
    if (aside && p.threadId === aside.threadId) {
      const item = obj(p.item);
      if (method === "item/completed" && item.type === "agentMessage") aside.text = str(item.text);
      else if (method === "turn/completed") aside.ended();
      return;
    }
    // a helper agent's own thread: its commands and words aren't this conversation's
    if (over || (typeof p.threadId === "string" && threadId && p.threadId !== threadId)) return;
    activity();
    if (method === "serverRequest/resolved") {
      const id = p.requestId;
      if (typeof id === "number" || typeof id === "string") pending.get(id)?.abort();
    } else if (method === "item/agentMessage/delta") feed.push(voice.delta(str(p.delta)));
    else if (method === "turn/started") turnId = str(obj(p.turn).id);
    else if (method === "item/started") {
      const item = obj(p.item);
      if (item.type === "fileChange") patches.set(str(item.id), changesOf(item));
      else {
        if (item.type === "commandExecution") commands.set(str(item.id), { command: str(item.command), cwd: str(item.cwd) });
        show(item);
      }
    } else if (method === "item/fileChange/patchUpdated") {
      const id = str(p.itemId);
      const changes = changesOf(p);
      if (JSON.stringify(patches.get(id)) !== JSON.stringify(changes)) {
        patches.set(id, changes);
        reviews.get(id)?.abort();
      }
    } else if (method === "item/completed") noting.push(finish(obj(p.item)).catch((e: Error) => turn.log(`codex: ${e.message}`)));
    else if (method === "turn/plan/updated") {
      const todos = (Array.isArray(p.plan) ? p.plan : []).map(obj).map((s) => ({ content: str(s.step), status: s.status === "inProgress" ? "in_progress" : str(s.status) }));
      feed.push(voice.tool(`plan-${turnId}`, "TodoWrite", { todos }));
    } else if (method === "thread/tokenUsage/updated") {
      // a resumed thread first says again what its last turn used
      if (!turnId || p.turnId !== turnId) return;
      const last = obj(obj(p.tokenUsage).last);
      usage.input_tokens += Math.max(0, num(last.inputTokens) - num(last.cachedInputTokens));
      usage.output_tokens += num(last.outputTokens);
      usage.cache_read_input_tokens += num(last.cachedInputTokens);
      usage.cache_creation_input_tokens += num(last.cacheWriteInputTokens);
    } else if (method === "error") turn.log(`codex: ${str(obj(p.error).message)}`);
    else if (method === "turn/completed") {
      over = true;
      clearTimeout(idle);
      stopRequests();
      const t = obj(p.turn);
      void (async () => {
        await Promise.all(noting);
        if (t.status === "failed") {
          const error = obj(t.error);
          feed.push(voice.failed(error.codexErrorInfo === "unauthorized" ? CODEX_SIGN_IN : str(error.message) || "Codex stopped with an error", usage));
        } else if (t.status === "interrupted") {
          // A server-side interrupt must also reach runAgent's normal cancellation path.
          o.abortController?.abort();
        } else if (t.status === "completed") {
          if (mode === "plan" && lastText) await voice.plan(lastText);
          feed.push(voice.result(lastText, usage));
          if (suggests(o, mode)) {
            asking = true;
            await suggest().catch((e: Error) => turn.log(`codex: no suggestion: ${e.message}`));
          }
        }
        feed.end();
      })().catch((e: Error) => feed.fail(e));
    }
  };

  const decide = (yes: boolean) => ({ decision: yes ? "accept" : "decline" });
  const handle = async (method: string, p: Obj, request: AbortSignal): Promise<unknown> => {
    // nobody is asked anything for a suggestion
    if (asking) throw new Error("Not now");
    const readOnly = mode === "ask" || mode === "plan";
    const itemId = str(p.itemId);
    const id = str(p.approvalId) || itemId || randomUUID();
    if (method === "item/fileChange/requestApproval") {
      if (readOnly || request.aborted) return decide(false);
      if (mode === "bypass" && !turn.denied) return decide(true);
      // An answer applies only to the exact revision the reviewer saw.
      while (!request.aborted) {
        const changes = patches.get(itemId) ?? [];
        if (!changes.length || changes.some((c) => !c.path || !c.kind)) return decide(false);
        const paths = pathsOf(changes);
        // a parallel step's limits: no answer lifts them
        const why = turn.denied && (p.grantRoot ? "it asks for a whole folder" : paths.map(turn.denied).find(Boolean));
        if (why) {
          turn.log(`codex: edit refused: ${why}`);
          return decide(false);
        }
        if (mode === "bypass") return decide(true);
        if ((mode === "edit" || (mode === "auto" && turn.lane)) && !p.grantRoot && paths.every((f) => inFolder(cwd, f))) return decide(true);
        const label = (f: string) => isAbsolute(f) && inFolder(cwd, f) ? relative(cwd, f) : f;
        const named = changes.map((c) => `${c.kind} ${label(c.path)}${c.moved ? " → " + label(c.moved) : ""}`).join(", ");
        const review = new AbortController();
        reviews.set(itemId, review);
        const input = {
          file_path: paths[0], ...(p.reason ? { reason: p.reason } : {}), ...(p.grantRoot ? { grantRoot: p.grantRoot } : {}),
          changes: changes.map((c) => ({ operation: c.kind, file: c.path, ...(c.moved ? { destination: c.moved } : {}), diff: c.diff })),
        };
        try {
          const yes = await voice.allowed("Edit", input, randomUUID(), named, AbortSignal.any([request, review.signal]));
          if (!review.signal.aborted) return decide(yes && !request.aborted);
        } finally {
          reviews.delete(itemId);
        }
      }
      return decide(false);
    }
    if (method === "item/commandExecution/requestApproval") {
      if (readOnly) return decide(false);
      if (mode === "bypass") return decide(true);
      const started = commands.get(itemId);
      const directory = str(p.cwd) || started?.cwd || cwd;
      const net = obj(p.networkApprovalContext);
      if (net.host) return decide(await voice.allowed("Network", { ...net, command: p.command, cwd: directory }, id, `Connect to ${str(net.host)}`, request));
      // the command as Codex will run it: what's allowed is what's shown
      const command = str(p.command) || (!p.approvalId && p.kind !== "writeStdin" ? started?.command : "");
      if (!command?.trim()) return decide(false);
      const title = [str(p.reason), `Working directory: ${directory}`].filter(Boolean).join(" · ");
      return decide(await voice.allowed("Bash", { command }, id, title, request));
    }
    // more rights for the whole turn: nothing here shows them, so no
    if (method === "item/permissions/requestApproval") return { permissions: {}, scope: "turn" };
    if (method === "mcpServer/elicitation/request") {
      const known = p.mode === undefined || p.mode === "form" || p.mode === "url";
      if (readOnly || !known || !turn.askForm) return { action: "decline", content: null, _meta: null };
      const { action, content } = await turn.askForm({ serverName: str(p.serverName) || "An MCP server", message: str(p.message), mode: p.mode === "url" ? "url" : "form", url: str(p.url), requestedSchema: obj(p.requestedSchema) }, request);
      return { action, content: content ?? null, _meta: null };
    }
    if (method === "item/tool/requestUserInput") {
      const questions = questionsOf(p);
      if (!questions.length || !turn.askQuestions) return { answers: {} };
      const deadline = num(p.autoResolutionMs);
      const wait = deadline > 0 && p.isBlocking !== true ? AbortSignal.any([request, AbortSignal.timeout(deadline)]) : request;
      return userAnswers(questions, await turn.askQuestions(questions, wait));
    }
    throw new Error(`${method} isn't supported by Pervidere`);
  };

  const onRequest = async (method: string, p: Obj, id: number | string) => {
    const controller = new AbortController();
    pending.set(id, controller);
    activity();
    try {
      return await handle(method, p, signal ? AbortSignal.any([signal, controller.signal]) : controller.signal);
    } finally {
      pending.delete(id);
      activity();
    }
  };

  if (signal?.aborted) return;
  const rpc = new RpcProcess({
    command: turn.path,
    requestTimeoutMs: RPC_TIMEOUT,
    args: codexArgs(turn.skillsOff),
    cwd,
    env: await engineEnv(turn.path),
    onNotification,
    onRequest,
    onStderr: (l) => turn.log(`codex stderr: ${l.slice(0, 500)}`),
    onExit: (why) => feed.fail(new Error(`Codex: ${why}`)),
  });
  let force: ReturnType<typeof setTimeout> | undefined;
  const onAbort = () => {
    if (over) return asking ? feed.end() : undefined;
    if (!turnId) return rpc.close(), feed.end();
    void rpc.request("turn/interrupt", { threadId, turnId }).catch(() => {});
    force = setTimeout(() => feed.end(), 2000);
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    await rpc.request("initialize", { clientInfo: { name: "pervidere", title: "Pervidere", version: "1" }, capabilities: null });
    rpc.notify("initialized");
    const account = await rpc.request("account/read", {});
    if (!account.account && account.requiresOpenaiAuth) throw new Error(CODEX_SIGN_IN);
    const setup = { cwd, ...codexMode(mode, turn.lane), approvalsReviewer: "user", developerInstructions: appendedPrompt(o), ...(o.model ? { model: o.model } : {}) };
    const started = await (o.resume ? rpc.request("thread/resume", { threadId: o.resume, excludeTurns: true, ...setup }) : rpc.request("thread/start", { ...setup, ...(o.persistSession === false ? { ephemeral: true } : {}) }));
    threadId = str(obj(started.thread).id);
    const digest = createHash("sha256").update(setup.developerInstructions).digest("hex");
    if (o.resume && setup.developerInstructions && instructions.get(threadId) !== digest) {
      await rpc.request("thread/inject_items", {
        threadId,
        items: [{ type: "message", role: "developer", content: [{ type: "input_text", text: "These Pervidere instructions replace previous Pervidere instructions until updated.\n" + setup.developerInstructions }] }],
      });
    }
    instructions.set(threadId, digest);
    if (instructions.size > 256) instructions.delete(instructions.keys().next().value!);
    yield voice.init(threadId, str(started.model));
    const { text, images } = await readPrompt(prompt);
    // a skill is named with `$` here, and its file goes along
    const skills = turn.skills ?? [];
    const said = skills.reduce((t, s) => t.replace(new RegExp(`(?<=^|\\s)/${s.name}(?=\\s|$)`, "g"), () => `$${s.name}`), text);
    const input = [...images.map((i) => ({ type: "image", url: `data:${i.type};base64,${i.data}` })), ...skills.map((s) => ({ type: "skill", name: s.name, path: s.file })), { type: "text", text: said, text_elements: [] }];
    // (its highest is "xhigh")
    const effort = o.effort === "max" ? "xhigh" : (o.effort ?? turn.role?.effort);
    const t = await rpc.request("turn/start", { threadId, input, ...(effort ? { effort } : {}) });
    turnId = str(obj(t.turn).id);
    streaming = true;
    activity();
    if (signal?.aborted) onAbort();
    yield* feed;
  } catch (e) {
    if (!signal?.aborted) throw e;
  } finally {
    over = true;
    clearTimeout(idle);
    stopRequests();
    clearTimeout(force);
    signal?.removeEventListener("abort", onAbort);
    rpc.close();
  }
}

/** How Codex's MCP servers do in a folder: it starts them to see (mcp/check.ts). */
export async function codexServers(path: string, cwd: string): Promise<{ name: string; state: "connected" | "sign-in" | "failed"; message?: string }[]> {
  const rpc = new RpcProcess({ requestTimeoutMs: 60_000, command: path, args: ["app-server"], cwd, env: await engineEnv(path), onNotification: () => {}, onRequest: () => Promise.reject(new Error("Not now")), onExit: () => {} });
  try {
    await rpc.request("initialize", { clientInfo: { name: "pervidere", title: "Pervidere", version: "1" }, capabilities: null });
    rpc.notify("initialized");
    const servers: { name: string; state: "connected" | "sign-in" | "failed"; message?: string }[] = [];
    let cursor = "";
    for (let page = 0; page < 20; page++) {
      const r = await rpc.request("mcpServerStatus/list", { cwd, ...(cursor ? { cursor } : {}) });
      for (const s of (Array.isArray(r.data) ? r.data : []).map(obj)) {
        const why = str(s.toolsError);
        // the reason is at the end of a chain of wrappers
        servers.push({ name: str(s.name), ...(s.authStatus === "notLoggedIn" ? { state: "sign-in" } : why ? { state: "failed", message: why.replace(/^MCP startup failed: /, "").replace(/ Transport \[.*?\] error:/g, "") } : { state: "connected" }) });
      }
      cursor = str(r.nextCursor);
      if (!cursor) break;
    }
    return servers;
  } finally {
    rpc.close();
  }
}

/** The models Codex offers this account. */
export async function codexModels(path: string): Promise<{ id: string; label: string }[]> {
  const rpc = new RpcProcess({ requestTimeoutMs: RPC_TIMEOUT, command: path, args: ["app-server"], cwd: process.cwd(), env: await engineEnv(path), onNotification: () => {}, onRequest: () => Promise.reject(new Error("Not now")), onExit: () => {} });
  try {
    await rpc.request("initialize", { clientInfo: { name: "pervidere", title: "Pervidere", version: "1" }, capabilities: null });
    rpc.notify("initialized");
    const models = new Map<string, string>();
    const seen = new Set<string>();
    let cursor = "";
    do {
      const r = await rpc.request("model/list", cursor ? { cursor } : {});
      for (const m of (Array.isArray(r.data) ? r.data : []).map(obj)) {
        const id = str(m.id);
        if (!m.hidden && id) models.set(id, str(m.displayName) || id);
      }
      cursor = str(r.nextCursor);
      if (cursor && seen.has(cursor)) throw new Error("Codex repeated a model list cursor");
      seen.add(cursor);
    } while (cursor);
    return Array.from(models, ([id, label]) => ({ id, label }));
  } finally {
    rpc.close();
  }
}
