import { spawn } from "node:child_process";
import { stripVTControlCharacters } from "node:util";
import type { AgentEngine, McpChecked, McpState } from "@pervidere/schema";
import { findClaude } from "../assistantRun.ts";
import { codexServers } from "../codexQuery.ts";
import { claudeEnv, engineEnv, findEngine } from "../engines.ts";
import { fakeAgentOn } from "../fakeAgent.ts";

/*
 * Settings › MCP servers › Check connections: each assistant is asked how its servers do, so the answer is
 * what it would get in a conversation (its sign-ins, its environment). It starts the servers, so it runs only
 * when asked. Claude Code and Gemini CLI say it as text (`claude mcp list`, `gemini mcp list`), Codex over its
 * app server.
 */

const TIMEOUT = 60_000;
type Result = McpChecked["results"][number];

function run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((ok, no) => {
    const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let out = "";
    const add = (d: Buffer) => (out = (out + d.toString()).slice(-256 * 1024));
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    const t = setTimeout(() => (child.kill("SIGKILL"), no(new Error("It took more than a minute"))), TIMEOUT);
    child.on("error", (e) => (clearTimeout(t), no(e)));
    child.on("close", () => (clearTimeout(t), ok(stripVTControlCharacters(out))));
  });
}

const short = (m: string) => m.replace(/\s+/g, " ").trim().slice(0, 300);

/** `name: address - ✔ Connected`, one a line. */
export function claudeSays(out: string): { name: string; address: string; state: McpState; message?: string }[] {
  return out.split("\n").flatMap((line) => {
    const m = /^(.+?): (.*) - ([^\w\s]\S*) (.+)$/.exec(line.trim());
    if (!m) return [];
    const [, name, address, , said] = m as unknown as [string, string, string, string, string];
    const state: McpState = /^connected/i.test(said) ? "connected" : /auth/i.test(said) ? "sign-in" : /^pending/i.test(said) ? "waiting" : /^disabled/i.test(said) ? "off" : /^not checked/i.test(said) ? "unchecked" : "failed";
    const why = /^failed to connect\s*(?:—|-)\s*(.+)$/i.exec(said)?.[1];
    return [{ name, address: address.replace(/ \((?:HTTP|SSE|stdio)\)$/i, ""), state, ...(state === "failed" ? { message: short(why ?? said) } : {}) }];
  });
}

const GEMINI_TRUST = "Gemini uses MCP servers only in a folder you trust";
/** `✓ name: address (type) - Connected`. */
export function geminiSays(out: string): { name: string; state: McpState; message?: string }[] {
  const untrusted = /folder is untrusted/i.test(out);
  return out.split("\n").flatMap((line): { name: string; state: McpState; message?: string }[] => {
    const m = /^[^\w\s]\s+(.+?): .* - (\w[\w ]*)$/.exec(line.trim());
    if (!m) return [];
    const said = m[2]!.toLowerCase();
    if (said === "disabled") return [untrusted ? { name: m[1]!, state: "unchecked", message: GEMINI_TRUST } : { name: m[1]!, state: "off" }];
    return [{ name: m[1]!, state: said === "connected" ? "connected" : "failed", ...(said === "connected" ? {} : { message: "Gemini couldn't connect. It may need a sign-in" }) }];
  });
}

const of = (assistant: AgentEngine, r: { name: string; state: McpState; message?: string }): Result => ({ assistant, name: r.name, state: r.state, ...(r.message ? { message: r.message } : {}) });

export async function checkServers(dir: string): Promise<McpChecked> {
  const out: McpChecked = { results: [], errors: [], elsewhere: [] };
  if (fakeAgentOn()) return fakeCheck(dir, out);
  const ask = async (assistant: AgentEngine, how: () => Promise<void>) => how().catch((e: Error) => void out.errors.push({ assistant, message: short(e.message) }));
  await Promise.all([
    ask("claude", async () => {
      const { claude } = findClaude();
      if (!claude) return;
      for (const r of claudeSays(await run(claude, ["mcp", "list"], dir, await claudeEnv(claude)))) {
        // from a claude.ai account or a plugin: not in a file the app reads
        if (/^(claude\.ai |plugin:)/.test(r.name)) out.elsewhere.push({ assistant: "claude", name: r.name.replace(/^(claude\.ai |plugin:)/, ""), address: r.address, state: r.state });
        else out.results.push(of("claude", r));
      }
    }),
    ask("codex", async () => {
      const { path } = await findEngine("codex");
      if (path) out.results.push(...(await codexServers(path, dir)).map((r) => of("codex", { ...r, ...(r.message ? { message: short(r.message) } : {}) })));
    }),
    ask("gemini", async () => {
      const { path } = await findEngine("gemini");
      if (path) out.results.push(...geminiSays(await run(path, ["mcp", "list"], dir, await engineEnv(path))).map((r) => of("gemini", r)));
    }),
  ]);
  return out;
}

/** The fake assistants (tests): a command that starts with "missing" fails, an address with "sign-in" needs one. */
async function fakeCheck(dir: string, out: McpChecked): Promise<McpChecked> {
  const { listServers } = await import("./servers.ts");
  const { servers } = await listServers(dir);
  for (const s of servers)
    for (const e of s.entries) {
      const state: McpState = e.off ? "off" : e.use && e.use !== "yes" ? "waiting" : e.def?.command?.startsWith("missing") ? "failed" : e.def?.url?.includes("sign-in") && e.assistant === "codex" ? "sign-in" : "connected";
      out.results.push({ assistant: e.assistant, name: s.name, state, ...(state === "failed" ? { message: `${e.def!.command}: command not found` } : {}) });
    }
  out.elsewhere.push({ assistant: "claude", name: "Notion", address: "https://mcp.notion.example/mcp", state: "connected" });
  return out;
}
