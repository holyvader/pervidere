import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { McpCommand } from "@pervidere/schema";
import { homedir } from "node:os";
import { findClaude, withoutServers } from "../assistantRun.ts";
import { claudeEnv } from "../engines.ts";
import { fakeAgentOn } from "../fakeAgent.ts";
import { unanswered } from "./approval.ts";

/*
 * The commands MCP servers offer Claude (their prompts), for the "/" list. Claude Code tells them once the
 * servers have started: in every conversation's stream (`CommandsHeard`), or asked on its own when you press
 * "Show the MCP servers' commands" (`mcpCommands`), which starts the servers and sends nothing to the model.
 */

/** Claude Code calls one `server:prompt (MCP)`; typed, it's `mcp__server__prompt`. */
export function commandsFrom(list: readonly { name: string; description?: string }[], servers: readonly string[]): McpCommand[] {
  return list.flatMap((c) => {
    const m = /^(.+) \(MCP\)$/.exec(c.name);
    // (a server's name may hold a colon: the longest one that fits)
    const server = m && [...servers].sort((a, b) => b.length - a.length).find((s) => m[1]!.startsWith(`${s}:`));
    if (!m || !server) return [];
    const prompt = m[1]!.slice(server.length + 1);
    if (!/^[\w:.-]+$/.test(prompt)) return [];
    return [{ name: `mcp__${server.replace(/[^A-Za-z0-9_-]/g, "_")}__${prompt}`, server, description: (c.description ?? "").replace(/\s+/g, " ").trim().slice(0, 300) }];
  });
}

/** Follows a conversation's messages: the commands, each time they're told. */
export class CommandsHeard {
  private servers: string[] | undefined;
  private list: { name: string; description?: string }[] | undefined;
  next(m: SDKMessage): McpCommand[] | undefined {
    if (m.type !== "system") return undefined;
    if (m.subtype === "init") this.servers = (m.mcp_servers ?? []).map((s) => s.name);
    else if (m.subtype === "commands_changed") this.list = m.commands;
    else return undefined;
    return this.servers && this.list ? commandsFrom(this.list, this.servers) : undefined;
  }
}

const WAIT = 30_000;
export async function mcpCommands(dir: string): Promise<McpCommand[]> {
  if (fakeAgentOn()) return FAKE_COMMANDS;
  const { claude, error } = findClaude();
  if (!claude) throw new Error(error);
  const abort = new AbortController();
  const options: Options = { cwd: dir, pathToClaudeCodeExecutable: claude, env: await claudeEnv(claude), abortController: abort, persistSession: false, ...withoutServers({}, unanswered(dir, { home: homedir() })) };
  const { query } = await import("@anthropic-ai/claude-agent-sdk");
  // no message is ever sent: the session opens, says what it has, and is closed
  let close = () => {};
  const open = new Promise<void>((ok) => (close = ok));
  const none: AsyncIterable<never> = { [Symbol.asyncIterator]: () => ({ next: () => open.then(() => ({ done: true as const, value: undefined })) }) };
  const q = query({ prompt: none, options });
  try {
    const until = Date.now() + WAIT;
    let servers = await q.mcpServerStatus();
    while (servers.some((s) => s.status === "pending") && Date.now() < until) {
      await new Promise((ok) => setTimeout(ok, 200));
      servers = await q.mcpServerStatus();
    }
    // a server's commands follow its connection by a moment
    if (servers.some((s) => s.status === "connected")) await new Promise((ok) => setTimeout(ok, 500));
    return commandsFrom(await q.supportedCommands(), servers.map((s) => s.name));
  } finally {
    close();
    abort.abort();
  }
}

export const FAKE_COMMANDS: McpCommand[] = [
  { name: "mcp__github__pr_review", server: "github", description: "Reviews a pull request" },
  { name: "mcp__github__triage", server: "github", description: "Sorts the new issues" },
];
