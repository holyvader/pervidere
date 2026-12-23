import type { SkillDef } from "@pervidere/schema";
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
  { name: "config", aliases: ["settings"], kind: "app", description: "Open the settings" },
  { name: "init", kind: "prompt", description: "Write a CLAUDE.md for this project" },
  { name: "code-review", aliases: ["review"], kind: "prompt", hint: "[what to review]", description: "Review the current changes for bugs" },
  { name: "security-review", kind: "prompt", description: "Review the branch's changes for security problems" },
  { name: "simplify", kind: "prompt", description: "Clean up the changed code" },
  { name: "debug", kind: "prompt", hint: "[what goes wrong]", description: "Find out what goes wrong in this session" },
  { name: "doctor", aliases: ["checkup"], kind: "prompt", description: "Check the Claude Code setup" },
  { name: "help", kind: "app", description: "List the commands and skills" },
];

/** The built-in command a message is, with what follows it; none when it's something else. */
export function commandOf(text: string): { command: SlashCommand; args: string } | undefined {
  const m = /^\/([\w:.-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!m) return undefined;
  const name = m[1]!.toLowerCase();
  const command = COMMANDS.find((c) => c.name === name || c.aliases?.includes(name));
  return command && { command, args: (m[2] ?? "").trim() };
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
export type SlashItem = { command: SlashCommand; skill?: undefined } | { skill: SkillDef; command?: undefined };

/** The "/" list: the commands where a command can be (the message's start), then the skills. A command only its description matches is listed when no name does. */
export function slashItems(q: { start: number; query: string }, skills: readonly SkillDef[], off: readonly string[] = []): SlashItem[] {
  const own = matchSkills(skills, q.query, off);
  const word = q.query.toLowerCase();
  const named = (n: string) => n.toLowerCase().includes(word);
  // a skill of the project's or yours with a command's name stands in for the ones Claude Code runs as prompts
  const commands = q.start === 0 ? matchCommands(q.query).filter((c) => c.kind !== "prompt" || !skills.some((s) => !s.invalid && s.name === c.name)) : [];
  const byName = commands.filter((c) => named(c.name) || c.aliases?.some(named));
  const shown = byName.length || own.some((s) => named(s.name)) ? byName : commands;
  return [...shown.map((command) => ({ command })), ...own.map((skill) => ({ skill }))];
}

/** Whether picking it from the list runs it at once (else `/name ` is written, to add to or send). */
export const runsAtOnce = (c: SlashCommand) => c.kind !== "prompt" && !c.hint;

/** Whether a message is one of Claude Code's own reports (/context, /compact…): sent alone. */
export const isReport = (text: string) => commandOf(text)?.command.kind === "report";
