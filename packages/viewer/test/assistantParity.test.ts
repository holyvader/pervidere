import { expect, test } from "bun:test";
import { Glob } from "bun";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_ENGINES } from "@pervidere/schema";
import { useAssistants } from "../src/lib/assistants.ts";
import { EMPTY_CONVERSATION, engineWorking, threadHooks, useAgent } from "../src/lib/agent.ts";

/*
 * AI-1: what the app does with Claude it does with Codex and Gemini. Every line of the code that treats
 * Claude apart is counted here, with why. A new one makes this fail: do it for the others too, or, when
 * their tool can't, raise the number and say why.
 */
const APART: Record<string, [lines: number, why: string]> = {
  "viewer/src/components/agent/AgentPanel.tsx": [5, "Claude Code's own / commands (/compact, /context…) and MCP servers' prompts: Codex's and Gemini's modes for apps have neither"],
  "viewer/src/components/agent/ComposerControls.tsx": [4, "each has its models; Claude's picked one is kept in another setting"],
  "viewer/src/components/agent/Library.tsx": [3, "each one's own form: Codex and Gemini need a description, and their models come from their tools"],
  "viewer/src/components/agent/UsageButton.tsx": [1, "only Claude Code says how much of the plan is used"],
  "viewer/src/lib/agent.ts": [10, "Claude Code's own / commands, its setting for the model, and requests that name no assistant mean Claude"],
  "viewer/src/lib/agentLibrary.ts": [1, "a request that names no assistant means Claude"],
  "viewer/src/lib/api.ts": [1, "a request that names no assistant means Claude"],
  "viewer/src/lib/assistantMenus.ts": [1, "the menus are written with Claude's name, and renamed for the others"],
  "viewer/src/lib/assistants.ts": [3, "names, and where Claude's tool and models are listed"],
  "viewer/src/lib/commitDialog.ts": [1, "each has its own setting for the model"],
  "viewer/src/lib/contractsDraft.ts": [1, "each has its own setting for the model"],
  "viewer/src/lib/flowActions.ts": [1, "each has its own setting for the model"],
  "viewer/src/lib/flowDraw.ts": [1, "each has its own setting for the model"],
  "viewer/src/lib/mcp.ts": [2, "MCP servers' prompts, which only Claude Code offers as / commands"],
  "scanner/src/agent.ts": [13, "Claude runs through its SDK, the others through their own programs; its SDK also takes PDFs whole, free replies and the answer about a repository's MCP servers"],
  "scanner/src/agentLibrary.ts": [10, "each one's own file format and folders (only Claude Code has a field for a role's skills)"],
  "scanner/src/mcp/files.ts": [1, "only Claude Code writes its settings file while it runs, under a lock"],
  "scanner/src/mcp/format.ts": [3, "each one's own file format"],
  "scanner/src/mcp/servers.ts": [7, "Claude's own places for servers, and its question about those that came with the repository"],
};
/** A comparison of who works with Claude (not the panel, view or plugin called "claude"). */
const LINE = /(?:\b(?:engine|e|to|assistant)\b\s*(?:\?\? "claude"\))?|\?\? "claude"\))\s*[!=]== "claude"|\bisClaude\b/;

test("AI-1 nothing is for Claude alone but what is listed here, with its reason", () => {
  const root = join(import.meta.dir, "../..");
  const found: Record<string, number> = {};
  for (const dir of ["viewer/src", "scanner/src", "server/src"])
    for (const f of new Glob("**/*.{ts,tsx}").scanSync(join(root, dir))) {
      const n = readFileSync(join(root, dir, f), "utf8").split("\n").filter((l) => LINE.test(l) && !/^\s*(\/\/|\*)/.test(l)).length;
      if (n) found[`${dir}/${f.replaceAll("\\", "/")}`] = n;
    }
  expect(found).toEqual(Object.fromEntries(Object.entries(APART).map(([f, [n]]) => [f, n])));
});

test("AI-1 an assistant whose flow runs is at work, whichever it is", () => {
  const { get } = threadHooks;
  const { on } = useAssistants.getState();
  try {
    useAssistants.setState({ on: AGENT_ENGINES });
    useAgent.setState({ loopAt: { root: "/p", thread: "t" } });
    for (const engine of AGENT_ENGINES) {
      threadHooks.get = (() => ({ ...EMPTY_CONVERSATION, engine })) as unknown as typeof get;
      // (one that's off gives way to one that's on: all are on here)
      expect(AGENT_ENGINES.filter(engineWorking)).toEqual([engine]);
    }
  } finally {
    threadHooks.get = get;
    useAssistants.setState({ on });
    useAgent.setState({ loopAt: undefined });
  }
});
