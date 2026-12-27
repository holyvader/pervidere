import { isAbsolute, relative, sep } from "node:path";
import { type AgentEngine, ENGINE_NAME } from "@pervidere/schema";
import { type Answer, err } from "./answer.ts";

/*
 * One question to an assistant, outside any conversation (a commit message, a drawn flow): no tools, one
 * turn, nothing kept as a session. Another assistant than Claude answers in its read-only mode (it has no
 * way to go without tools). A question about the code itself (`reads`) may read the project.
 */

export interface Question {
  /** The folder it's asked in. */
  root: string;
  prompt: string;
  /** What it's told it does, before the question. */
  system: string;
  engine: AgentEngine;
  model?: string;
  /** "write a message": what it couldn't do, in a failure's words. */
  what: string;
  timeout?: number;
  /** The person stopped waiting. */
  signal?: AbortSignal;
  /** It may read the project's files (never change anything), over as many turns as that takes. */
  reads?: boolean;
  /** What it reads now, in words. */
  onTool?: (doing: string) => void;
}
const READS = ["Read", "Grep", "Glob"];
const READ_TURNS = 120;

export const MODEL_NAME = /^\w[\w.[\]-]{0,99}$/;

/** "Reading src/pay.ts": a tool call as the screen says it. */
export function doingWords(root: string, tool: string, input: unknown): string {
  const i = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const file = typeof i.file_path === "string" ? i.file_path : undefined;
  if (file) return `Reading ${isAbsolute(file) ? relative(root, file).split(sep).join("/") : file}`.slice(0, 200);
  if (typeof i.pattern === "string") return `Looking for ${i.pattern}`.slice(0, 200);
  return tool === "Bash" && typeof i.command === "string" ? `Running ${i.command}`.slice(0, 200) : "Looking around";
}

/** Its answer's text, or why there's none. */
export async function askOnce(q: Question): Promise<string | Answer> {
  const other = q.engine === "codex" || q.engine === "gemini" ? q.engine : undefined;
  const name = ENGINE_NAME[q.engine];
  const { engineQuery, findClaude } = await import("./assistantRun.ts");
  const { claudeEnv, findEngine } = await import("./engines.ts");
  const { claude, error } = other ? await findEngine(other).then((s) => ({ claude: s.path, error: s.error })) : findClaude();
  if (!claude) return err(503, "no_claude", error ?? "Claude Code not found");
  const query = other ? engineQuery(other, { path: claude, mode: "ask", log: () => {} }) : (await import("@anthropic-ai/claude-agent-sdk")).query;
  const abort = new AbortController();
  let late = false;
  const timer = setTimeout(() => ((late = true), abort.abort()), q.timeout ?? 120_000);
  const stop = () => abort.abort();
  if (q.signal?.aborted) stop();
  q.signal?.addEventListener("abort", stop);
  let text = "";
  let failed: string | undefined;
  try {
    for await (const m of query({
      prompt: q.prompt,
      options: {
        cwd: q.root,
        pathToClaudeCodeExecutable: claude,
        ...(other ? {} : { env: await claudeEnv(claude) }),
        abortController: abort,
        tools: q.reads ? READS : [],
        // inside the project reading needs no answer; anything that asks is refused
        ...(q.reads ? { permissionMode: "default" as const, canUseTool: async () => ({ behavior: "deny" as const, message: "Only this project's files can be read" }) } : {}),
        // no MCP servers: a repository's would start without a question (mcp/approval.ts)
        strictMcpConfig: true,
        maxTurns: q.reads ? READ_TURNS : 1,
        persistSession: false,
        systemPrompt: q.system,
        ...(q.model ? { model: q.model } : {}),
      },
    })) {
      if (q.onTool && m.type === "assistant") for (const b of m.message.content) if (b.type === "tool_use") q.onTool(doingWords(q.root, b.name, b.input));
      if (m.type === "result") {
        if (m.subtype === "success") text = m.result;
        else failed = `${name} couldn't ${q.what} this time.`;
      }
    }
  } catch (e) {
    failed = late ? `${name} took too long to answer.` : abort.signal.aborted ? "Stopped." : `${name} couldn't ${q.what}: ${String((e as Error)?.message ?? e).trim().slice(0, 200)}`;
  } finally {
    clearTimeout(timer);
    q.signal?.removeEventListener("abort", stop);
  }
  if (!text) return err(502, "claude_failed", failed ?? `${name} answered with nothing.`);
  return text;
}
