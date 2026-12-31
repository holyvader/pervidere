import { describe, expect, test } from "bun:test";
import { Glob } from "bun";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_ENGINES } from "@pervidere/schema";
import type { MenuEntry } from "@pervidere/design-system";
import { menuFor } from "../src/lib/assistantMenus.ts";
import { chooseAssistant, setAssistants, useAssistants } from "../src/lib/assistants.ts";
import { askAs, currentEngine, EMPTY_CONVERSATION, engineWorking, threadHooks, useAgent } from "../src/lib/agent.ts";

/*
 * AI-1: what the app does with Claude it does with Codex and Gemini. Every line of the code that treats
 * Claude apart is counted here, with why. A new one makes this fail: do it for the others too, or, when
 * their tool can't, raise the number and say why.
 */
const APART: Record<string, [lines: number, why: string]> = {
  "viewer/src/components/agent/AgentPanel.tsx": [5, "Claude Code's own / commands (/compact, /context…) and MCP servers' prompts: Codex's and Gemini's modes for apps have neither"],
  "viewer/src/components/agent/ComposerControls.tsx": [4, "each has its models; Claude's picked one is kept in another setting"],
  "viewer/src/components/agent/EntryEditor.tsx": [2, "each one's own form: Codex and Gemini need a description, and their models come from their tools"],
  "viewer/src/components/agent/UsageButton.tsx": [1, "only Claude Code says how much of the plan is used"],
  "viewer/src/lib/agent.ts": [10, "Claude Code's own / commands, its setting for the model, and requests that name no assistant mean Claude"],
  "viewer/src/lib/agentLibrary.ts": [1, "a request that names no assistant means Claude"],
  "viewer/src/lib/api.ts": [1, "a request that names no assistant means Claude"],
  "viewer/src/lib/aiTheme.ts": [1, "each has its own setting for the model"],
  "viewer/src/lib/assistantMenus.ts": [2, "the menus are written with Claude's name, and renamed for the others; Build this with Claude stays Claude's: a claude.ai design is read with your claude.ai sign-in, which Codex and Gemini don't have"],
  "viewer/src/lib/assistants.ts": [3, "names, and where Claude's tool and models are listed"],
  "viewer/src/lib/chatWorktree.ts": [2, "each has its own setting for the model"],
  "viewer/src/lib/commitDialog.ts": [1, "each has its own setting for the model"],
  "viewer/src/lib/contractsDraft.ts": [1, "each has its own setting for the model"],
  "viewer/src/lib/flowActions.ts": [1, "each has its own setting for the model"],
  "viewer/src/lib/flowDraw.ts": [1, "each has its own setting for the model"],
  "viewer/src/lib/mcp.ts": [2, "MCP servers' prompts, which only Claude Code offers as / commands"],
  "viewer/src/lib/panels.ts": [1, "each has its own setting for the model"],
  "scanner/src/agent.ts": [14, "claude.ai designs are read with your claude.ai sign-in, which only Claude Code has; Claude runs through its SDK, the others through their own programs; its SDK also takes PDFs whole, free replies and the answer about a repository's MCP servers"],
  "scanner/src/agentLibrary.ts": [10, "each one's own file format and folders (only Claude Code has a field for a role's skills)"],
  "scanner/src/assistantTerminal.ts": [3, "each one's own program in the terminal: where Claude's is found, and where it keeps its conversations"],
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

/*
 * What the app says: a text names Claude only where it is about Claude itself. A menu's "Ask Claude …" and
 * "… with Claude" are renamed and offered for each assistant (lib/assistantMenus.ts); a text about whoever
 * answers uses aiName() / useAiName() / sayAs, or says "the assistant" where that isn't known.
 */
const SAYS_CLAUDE: Record<string, [lines: number, why: string]> = {
  "components/agent/ClaudeActivity.tsx": [3, "the name of the one at work replaces it where it is shown"],
  "components/mcp/McpAsk.tsx": [1, "only Claude Code asks about a repository's MCP servers"],
  "components/mcp/McpSettings.tsx": [2, "only Claude Code asks about a repository's MCP servers"],
  "components/settings/SettingsModal.tsx": [4, "Claude's own setting for the model, the three tools' files by name, and which one is on at first"],
  "lib/assistantMenus.ts": [2, "finds the menu entries to rename"],
  "lib/assistants.ts": [1, "the tools' names"],
  "lib/slashCommands.ts": [2, "Claude Code's own / commands"],
  "lib/viewLayout.ts": [1, "the view's title, renamed where the views are listed"],
};
const spoken = (line: string) => line.replace(/\/\*.*?\*\//g, "").replace(/(^|[^:])\/\/.*$/, "$1");
const RENAMED = /"Ask Claude\b|`Ask Claude\b|\bwith Claude"|\bsayAs\(/;

test("AI-2 no text says Claude where it means whichever assistant is in use", () => {
  const src = join(import.meta.dir, "../src");
  const found: Record<string, number> = {};
  for (const f of new Glob("**/*.{ts,tsx}").scanSync(src)) {
    const n = readFileSync(join(src, f), "utf8").split("\n").filter((l) => !/^\s*(\/\/|\/?\*)/.test(l) && /\bClaude\b/.test(spoken(l)) && !RENAMED.test(l)).length;
    if (n) found[f.replaceAll("\\", "/")] = n;
  }
  expect(found).toEqual(Object.fromEntries(Object.entries(SAYS_CLAUDE).map(([f, [n]]) => [f, n])));
});

test("AI-2 the app's own plugins don't say Claude either, except Claude's", () => {
  const dir = join(import.meta.dir, "../../../plugins");
  const files = [...new Glob("*/{plugin.json,main.js}").scanSync(dir)].map((f) => f.replaceAll("\\", "/"));
  expect(files).toContain("jira/plugin.json");
  expect(files.filter((f) => !f.startsWith("claude/") && /\bClaude\b/.test(readFileSync(join(dir, f), "utf8")))).toEqual([]);
});

describe("AI-2 what can be asked of one assistant can be asked of each that is on", () => {
  const item = (value: string, label: string, onSelect = () => {}): MenuEntry => ({ type: "item", value, label, onSelect });
  const shape = (es: MenuEntry[]): unknown[] => es.map((e) => (e.type === "separator" ? "-" : e.type === "submenu" ? [e.label, shape(e.entries)] : e.type === "item" ? `${e.label}${e.disabled ? " (off)" : ""}` : e.label));
  const none = () => {};

  test("AI-2 the one in use stays one click away, the others are in one submenu", () => {
    const menu = [item("open", "Open"), item("write", "Write contracts with Claude"), item("ask", "Ask Claude about this"), item("copy", "Copy")];
    expect(shape(menuFor(menu, "codex", { on: AGENT_ENGINES, busy: false, askAs: none }))).toEqual([
      "Open",
      "Write contracts with Codex",
      "Ask Codex about this",
      ["Ask another assistant", ["Write contracts with Claude", "Ask Claude about this", "Write contracts with Gemini", "Ask Gemini about this"]],
      "Copy",
    ]);
    // alone, nothing is added
    expect(shape(menuFor(menu, "claude", { on: ["claude"], busy: false, askAs: none }))).toEqual(shape(menu));
  });
  test("AI-1 building from a claude.ai design is Claude's alone: asked of it whichever is in use, and not there when it is off", () => {
    const asked: string[] = [];
    const o = (on: readonly ("claude" | "codex" | "gemini")[], busy = false) => ({ on, busy, askAs: (e: string) => void asked.push(e) });
    const menu = [item("copy", "Copy"), item("build-design", "Build this with Claude")];
    expect(shape(menuFor(menu, "claude", o(AGENT_ENGINES)))).toEqual(["Copy", "Build this with Claude"]);
    const other = menuFor(menu, "codex", o(AGENT_ENGINES));
    expect(shape(other)).toEqual(["Copy", "Build this with Claude"]);
    if (other[1]!.type === "item") other[1]!.onSelect();
    expect(asked).toEqual(["claude"]);
    expect(shape(menuFor(menu, "codex", o(AGENT_ENGINES, true)))).toEqual(["Copy", "Build this with Claude (off)"]);
    expect(shape(menuFor(menu, "codex", o(["codex", "gemini"])))).toEqual(["Copy"]);
    expect(shape(menuFor(menu, undefined, o([])))).toEqual(["Copy"]);
  });
  test("AI-2 while one answers, its message box can't be handed over, but a review of its own can start", () => {
    const menu = [item("ask", "Ask Claude about this"), item("ask-review", "Ask Claude to review")];
    expect(shape(menuFor(menu, "claude", { on: ["claude", "codex"], busy: true, askAs: none }))[2]).toEqual(["Ask another assistant", ["Ask Codex about this (off)", "Ask Codex to review"]]);
  });
  test("AI-2 the picked one is asked, and the conversation goes on with it unless the entry starts its own", () => {
    const seen: unknown[] = [];
    try {
      setAssistants(AGENT_ENGINES);
      useAgent.setState({ ...EMPTY_CONVERSATION, running: false });
      const pick = (value: string) => {
        const sub = menuFor([item(value, "Ask Claude to review", () => seen.push(currentEngine()))], currentEngine(), { on: AGENT_ENGINES, busy: false, askAs })[1]!;
        const e = sub.type === "submenu" && sub.entries.find((x) => x.type === "item" && x.value === `codex:${value}`);
        if (e && e.type === "item") e.onSelect();
      };
      pick("ask-review");
      expect([seen, currentEngine()]).toEqual([["codex"], "claude"]);
      pick("ask");
      expect([seen, currentEngine()]).toEqual([["codex", "codex"], "codex"]);
    } finally {
      setAssistants(["claude"]);
      chooseAssistant("claude");
      useAgent.setState({ ...EMPTY_CONVERSATION });
    }
  });
});
