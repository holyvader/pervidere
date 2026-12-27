import { type Options, query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { codexQuery } from "./codexQuery.ts";
import type { EngineTurn, OtherEngine } from "./engines.ts";
import { fakeAgentOn } from "./fakeAgent.ts";
import { geminiQuery } from "./geminiQuery.ts";

/* Finding an assistant's tool and starting it, for whoever needs one: a turn (agent.ts), a question (askOnce.ts), a check of its servers (mcp/). */

/** The `claude` executable: `PERVIDERE_CLAUDE_PATH`, else the first on PATH or in the usual install folders. Cached; `refresh` looks again. With PERVIDERE_FAKE_AGENT=1: "fake" (tests). */
export function findClaude(refresh = false): { claude: string | null; error?: string } {
  if (fakeAgentOn()) return { claude: "fake" };
  if (found && !refresh) return found;
  const exe = process.platform === "win32" ? "claude.exe" : "claude";
  const env = process.env.PERVIDERE_CLAUDE_PATH;
  if (env) {
    found = isExecutable(env) ? { claude: env } : { claude: null, error: `PERVIDERE_CLAUDE_PATH is not an executable file: ${env}` };
    return found;
  }
  const dirs = [...(process.env.PATH ?? "").split(delimiter).filter(Boolean), ...CANDIDATE_DIRS()];
  const hit = dirs.map((d) => join(d, exe)).find(isExecutable);
  found = hit ? { claude: hit } : { claude: null, error: "Claude Code isn't installed (no `claude` on PATH or in ~/.local/bin). Install it from https://claude.com/claude-code, or set PERVIDERE_CLAUDE_PATH." };
  return found;
}

/** Runs another assistant as the SDK's `query` (its plan-limits request, which only Claude has, is missing). */
export const engineQuery = (engine: OtherEngine, turn: EngineTurn) =>
  ((p: { prompt: string | AsyncIterable<unknown>; options?: Options }) => (engine === "codex" ? codexQuery : geminiQuery)(p.prompt, p.options ?? {}, turn)) as unknown as typeof sdkQuery;

/** The turn's settings with some of the repository's MCP servers switched off. */
export function withoutServers(base: Partial<Options>, names: readonly string[]): Partial<Options> {
  const settings = typeof base.settings === "object" ? base.settings : {};
  return names.length ? { settings: { ...settings, disabledMcpjsonServers: [...names] } as Options["settings"] } : {};
}

// Where `claude` usually lives. The desktop app starts with launchd's short PATH (no shell
// profile), so the common install folders are searched as well.
export const CANDIDATE_DIRS = () => [
  join(homedir(), ".local", "bin"),
  join(homedir(), ".claude", "local"),
  "/opt/homebrew/bin",
  "/usr/local/bin",
  join(homedir(), ".npm-global", "bin"),
  join(homedir(), ".bun", "bin"),
  join(homedir(), ".volta", "bin"),
];

export const isExecutable = (p: string) => {
  try {
    accessSync(p, constants.X_OK);
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

export let found: { claude: string | null; error?: string } | undefined;
