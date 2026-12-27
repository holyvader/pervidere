import type { McpCommand, SkillDef } from "@pervidere/schema";
import { matchSkills } from "./slashSkills.ts";

/*
 * Claude Code's built-in commands in the message box (Bart, 2026-12-23), listed over the skills when
 * "/" starts the message. Three kinds:
 *   app     the app does it itself, at once (a new conversation, the model…): Claude isn't asked
 *   report  Claude Code answers it itself: sent alone, without what's attached or the contracts (`isReport`)
 *   prompt  work for Claude: sent like any message (as a skill is)
 * Pure (slashRun.ts does the app's). A command that isn't here still goes to Claude Code as typed.
 */
export interface SlashCommand {
  name: string;
  aliases?: readonly string[];
  description: string;
  kind: "app" | "report" | "prompt";
  /** What follows it: picking it writes `/name ` and waits. */
  hint?: string;
}

export const COMMANDS: readonly SlashCommand[] = [
  { name: "clear", aliases: ["new", "reset"], kind: "app", description: "Start a new conversation (this one goes to History)" },
  { name: "compact", kind: "report", hint: "[what to keep]", description: "Summarise the conversation to free up context" },
  { name: "context", kind: "report", description: "Show what fills Claude's context" },
  { name: "usage", aliases: ["cost", "stats"], kind: "report", description: "Show the session's cost and the plan's usage" },
  { name: "model", kind: "app", hint: "[name]", description: "Choose the model for the next messages" },
  { name: "resume", aliases: ["continue", "history"], kind: "app", description: "Show past conversations" },
  { name: "skills", kind: "app", description: "Show the project's and your skills" },
  { name: "agents", kind: "app", description: "Show the project's and your agents" },
  { name: "mcp", kind: "app", description: "Show the MCP servers: add, change, sign in" },
  { name: "config", aliases: ["settings"], kind: "app", description: "Open the settings" },
  { name: "init", kind: "prompt", description: "Write a CLAUDE.md for this project" },
  { name: "code-review", aliases: ["review"], kind: "prompt", hint: "[what to review]", description: "Review the current changes for bugs" },
  { name: "security-review", kind: "prompt", description: "Review the branch's changes for security problems" },
  { name: "simplify", kind: "prompt", description: "Clean up the changed code" },
  { name: "debug", kind: "prompt", hint: "[what goes wrong]", description: "Find out what goes wrong in this session" },
  { name: "doctor", aliases: ["checkup"], kind: "prompt", description: "Check the Claude Code setup" },
  { name: "help", kind: "app", description: "List the commands and skills" },
];

/** With another assistant: only what the app does itself (`/model` names Claude's models; "…" has the others'). */
const forOthers = (c: SlashCommand) => c.kind === "app" && c.name !== "model";

/** The built-in command a message is, with what follows it; none when it's something else. `claude`: Claude Code is who it's for. */
export function commandOf(text: string, claude = true): { command: SlashCommand; args: string } | undefined {
  const m = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!m) return undefined;
  const name = m[1]!.toLowerCase();
  const command = COMMANDS.find((c) => c.name === name || c.aliases?.includes(name));
  return !command || (!claude && !forOthers(command)) ? undefined : { command, args: (m[2] ?? "").trim() };
}

/** The commands for a query: names (or other names) starting with it first, then holding it, then descriptions. */
export function matchCommands(query: string): SlashCommand[] {
  const q = query.toLowerCase();
  const rank = (c: SlashCommand) => {
    const names = [c.name, ...(c.aliases ?? [])];
    return names.includes(q) ? 0 : c.name.startsWith(q) ? 1 : names.some((n) => n.startsWith(q)) ? 2 : names.some((n) => n.includes(q)) ? 3 : c.description.toLowerCase().includes(q) ? 4 : -1;
  };
  // (a stable sort: the list's own order within a rank)
  return COMMANDS.filter((c) => rank(c) >= 0).sort((a, b) => (q ? rank(a) - rank(b) : 0));
}

/** A row of the "/" list. */
export type SlashItem =
  | { command: SlashCommand; skill?: undefined; mcp?: undefined; ask?: undefined }
  | { skill: SkillDef; command?: undefined; mcp?: undefined; ask?: undefined }
  /** A command an MCP server offers. */
  | { mcp: McpCommand; command?: undefined; skill?: undefined; ask?: undefined }
  /** The servers haven't said their commands yet: a pick asks them (it starts them, so it isn't done unasked). */
  | { ask: "ask" | "asking"; command?: undefined; skill?: undefined; mcp?: undefined };
/** The group a row is listed under. */
export const slashGroup = (it: SlashItem): string => (it.command ? "Commands" : it.skill ? "Skills" : "MCP servers");
/** A row's own key, and what's written after the slash (nothing for the asking row). */
export const slashName = (it: SlashItem): string => it.command?.name ?? it.skill?.name ?? it.mcp?.name ?? "";

/** MCP commands for a query: the prompt's own name starting with it first, then its server's, then anything that holds it. */
export function matchMcp(commands: readonly McpCommand[], query: string): McpCommand[] {
  const q = query.toLowerCase();
  const rank = (c: McpCommand) => {
    const own = c.name.slice(c.name.indexOf("__", 5) + 2).toLowerCase();
    return own.startsWith(q) ? 0 : c.server.toLowerCase().startsWith(q) || c.name.toLowerCase().startsWith(q) ? 1 : c.name.toLowerCase().includes(q) ? 2 : c.description.toLowerCase().includes(q) ? 3 : -1;
  };
  return commands.filter((c) => rank(c) >= 0).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/** The "/" list: the commands where a command can be (the message's start), then the skills. A command only its description matches is listed when no name does. */
export function slashItems(q: { start: number; query: string }, skills: readonly SkillDef[], off: readonly string[] = [], mcp: { commands?: readonly McpCommand[]; ask?: "ask" | "asking" } = {}, claude = true): SlashItem[] {
  const own = matchSkills(skills, q.query, off);
  const word = q.query.toLowerCase();
  const named = (n: string) => n.toLowerCase().includes(word);
  // a skill of the project's or yours with a command's name stands in for the ones Claude Code runs as prompts
  const commands = q.start === 0 ? matchCommands(q.query).filter((c) => claude || forOthers(c)).filter((c) => c.kind !== "prompt" || !skills.some((s) => !s.invalid && s.name === c.name)) : [];
  const byName = commands.filter((c) => named(c.name) || c.aliases?.some(named));
  const shown = byName.length || own.some((s) => named(s.name)) ? byName : commands;
  // an MCP command is one only at the message's start, as Claude Code reads it
  const theirs = q.start === 0 ? matchMcp(mcp.commands ?? [], q.query) : [];
  const ask = q.start === 0 && !mcp.commands && mcp.ask && (!word || "mcp".startsWith(word) || word.startsWith("mcp") || (!shown.length && !own.length)) ? [{ ask: mcp.ask }] : [];
  return [...shown.map((command) => ({ command })), ...own.map((skill) => ({ skill })), ...theirs.map((c) => ({ mcp: c })), ...ask];
}

/** Whether picking it from the list runs it at once (else `/name ` is written, to add to or send). */
export const runsAtOnce = (c: SlashCommand) => c.kind !== "prompt" && !c.hint;

/** Whether a message is one of Claude Code's own reports (/context, /compact…): sent alone. */
export const isReport = (text: string) => commandOf(text)?.command.kind === "report";

/** An MCP server's command: Claude Code cuts what follows it into the server's arguments. */
export const isMcpCommand = (text: string) => /^\s*\/mcp__[\w-]+__\S/.test(text);
/** Sent with nothing added (what's attached waits for the next message, and the contracts aren't written under it). */
export const goesAlone = (text: string) => isReport(text) || isMcpCommand(text);
