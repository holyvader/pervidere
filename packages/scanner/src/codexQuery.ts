import { isAbsolute, relative } from "node:path";
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { AgentMode } from "@pervidere/schema";
import { appendedPrompt, engineEnv, type EngineTurn, inFolder, readPrompt, SdkVoice, type TurnUsage } from "./engines.ts";
import { Feed, RpcProcess } from "./jsonRpc.ts";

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

/** A command as the user would write it: without the shell Codex wraps it in. */
export function plainCommand(item: Obj): string {
  const actions = Array.isArray(item.commandActions) ? item.commandActions.map((a) => str(obj(a).command)).filter(Boolean) : [];
  if (actions.length === 1) return actions[0]!;
  const command = str(item.command);
  return /^\S*sh -l?c '([^']*)'$/.exec(command)?.[1] ?? command;
}

interface Change {
  path: string;
  diff: string;
  moved?: string;
}
const changesOf = (item: Obj): Change[] =>
  (Array.isArray(item.changes) ? item.changes : []).map(obj).map((c) => {
    const moved = str(obj(c.kind).move_path);
    return { path: str(c.path), diff: str(c.diff), ...(moved ? { moved } : {}) };
  });
const pathsOf = (changes: Change[]) => changes.flatMap((c) => [c.path, ...(c.moved ? [c.moved] : [])]);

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
  /** Finished items still being noted: the turn's end waits for them. */
  const noting: Promise<void>[] = [];
  const usage: TurnUsage = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  /** Patches by item id: an approval names only the item. */
  const patches = new Map<string, Change[]>();
  const shown = new Set<string>();

  const show = (item: Obj) => {
    const id = str(item.id);
    if (shown.has(id)) return;
    const say = (name: string, input: Obj) => (shown.add(id), feed.push(voice.tool(id, name, input)));
    if (item.type === "commandExecution") say("Bash", { command: plainCommand(item) });
    else if (item.type === "mcpToolCall") say(`mcp__${str(item.server)}__${str(item.tool)}`, obj(item.arguments));
    else if (item.type === "webSearch") say("WebSearch", { query: str(item.query) });
    else if (item.type === "fileChange") {
      const changes = changesOf(item);
      patches.set(id, changes);
      if (!changes.length) return;
      shown.add(id);
      changes.forEach((c, i) => feed.push(voice.tool(`${id}:${i}`, "Edit", { file_path: c.moved ?? c.path })));
    }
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
    show(item);
    const failed = item.status === "failed" || item.status === "declined";
    if (item.type === "fileChange") {
      const changes = changesOf(item);
      changes.forEach((_, i) => feed.push(voice.toolResult(`${id}:${i}`, failed)));
      if (!failed) for (const p of pathsOf(changes)) await voice.edited(p, id);
    } else if (shown.has(id)) feed.push(voice.toolResult(id, failed));
  };

  const onNotification = (method: string, p: Obj) => {
    // a helper agent's own thread: its commands and words aren't this conversation's
    if (over || (typeof p.threadId === "string" && threadId && p.threadId !== threadId)) return;
    if (method === "item/agentMessage/delta") feed.push(voice.delta(str(p.delta)));
    else if (method === "turn/started") turnId = str(obj(p.turn).id);
    else if (method === "item/started") show(obj(p.item));
    else if (method === "item/completed") noting.push(finish(obj(p.item)).catch((e: Error) => turn.log(`codex: ${e.message}`)));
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
      const t = obj(p.turn);
      void (async () => {
        await Promise.all(noting);
        if (t.status === "failed") {
          const error = obj(t.error);
          feed.push(voice.failed(error.codexErrorInfo === "unauthorized" ? CODEX_SIGN_IN : str(error.message) || "Codex stopped with an error", usage));
        } else if (t.status === "completed") {
          if (mode === "plan" && lastText) await voice.plan(lastText);
          feed.push(voice.result(lastText, usage));
        }
        feed.end();
      })();
    }
  };

  const decide = (yes: boolean) => ({ decision: yes ? "accept" : "decline" });
  const onRequest = async (method: string, p: Obj): Promise<unknown> => {
    const readOnly = mode === "ask" || mode === "plan";
    const id = str(p.approvalId) || str(p.itemId);
    if (method === "item/fileChange/requestApproval") {
      if (readOnly) return decide(false);
      const changes = patches.get(str(p.itemId)) ?? [];
      const paths = pathsOf(changes);
      if (mode === "bypass" || (mode === "edit" && !p.grantRoot && paths.length > 0 && paths.every((f) => inFolder(cwd, f)))) return decide(true);
      const named = paths.map((f) => (isAbsolute(f) && inFolder(cwd, f) ? relative(cwd, f) : f)).join(", ");
      return decide(await voice.allowed("Edit", { file_path: paths[0] ?? str(p.grantRoot), ...(p.reason ? { reason: p.reason } : {}), changes: changes.map((c) => ({ file: c.path, diff: c.diff })) }, id, named || undefined));
    }
    if (method === "item/commandExecution/requestApproval") {
      if (readOnly) return decide(false);
      if (mode === "bypass") return decide(true);
      const net = obj(p.networkApprovalContext);
      if (net.host) return decide(await voice.allowed("Network", { host: net.host, command: p.command }, id, `Connect to ${str(net.host)}`));
      // the command as Codex will run it: what's allowed is what's shown
      const command = str(p.command);
      return decide(await voice.allowed("Bash", { command }, id, p.reason ? str(p.reason) : undefined));
    }
    // more rights for the whole turn, forms and questions of its own: nothing here shows them, so no
    if (method === "item/permissions/requestApproval") return { permissions: {}, scope: "turn" };
    if (method === "mcpServer/elicitation/request") return { action: "decline", content: null, _meta: null };
    if (method === "item/tool/requestUserInput") return { answers: {} };
    throw new Error(`${method} isn't supported by Pervidere`);
  };

  if (signal?.aborted) return;
  const rpc = new RpcProcess({
    command: turn.path,
    args: ["app-server"],
    cwd,
    env: await engineEnv(turn.path),
    onNotification,
    onRequest,
    onStderr: (l) => turn.log(`codex stderr: ${l.slice(0, 500)}`),
    onExit: (why) => feed.fail(new Error(`Codex: ${why}`)),
  });
  let force: ReturnType<typeof setTimeout> | undefined;
  const onAbort = () => {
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
    const setup = { cwd, ...CODEX_MODE[mode], approvalsReviewer: "user", developerInstructions: appendedPrompt(o), ...(o.model ? { model: o.model } : {}) };
    const started = await (o.resume ? rpc.request("thread/resume", { threadId: o.resume, excludeTurns: true, ...setup }) : rpc.request("thread/start", { ...setup, ...(o.persistSession === false ? { ephemeral: true } : {}) }));
    threadId = str(obj(started.thread).id);
    yield voice.init(threadId, str(started.model));
    const { text, images } = await readPrompt(prompt);
    const input = [...images.map((i) => ({ type: "image", url: `data:${i.type};base64,${i.data}` })), { type: "text", text, text_elements: [] }];
    const t = await rpc.request("turn/start", { threadId, input, ...(o.effort ? { effort: o.effort } : {}) });
    turnId = str(obj(t.turn).id);
    if (signal?.aborted) onAbort();
    yield* feed;
  } catch (e) {
    if (!signal?.aborted) throw e;
  } finally {
    clearTimeout(force);
    signal?.removeEventListener("abort", onAbort);
    rpc.close();
  }
}

/** The models Codex offers this account. */
export async function codexModels(path: string): Promise<{ id: string; label: string }[]> {
  const rpc = new RpcProcess({ command: path, args: ["app-server"], cwd: process.cwd(), env: await engineEnv(path), onNotification: () => {}, onRequest: () => Promise.reject(new Error("Not now")), onExit: () => {} });
  try {
    await rpc.request("initialize", { clientInfo: { name: "pervidere", title: "Pervidere", version: "1" }, capabilities: null });
    rpc.notify("initialized");
    const r = await rpc.request("model/list", {});
    return (Array.isArray(r.data) ? r.data : []).map(obj).filter((m) => !m.hidden && str(m.id)).map((m) => ({ id: str(m.id), label: str(m.displayName) || str(m.id) }));
  } finally {
    rpc.close();
  }
}
