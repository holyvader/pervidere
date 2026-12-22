import { readSetting, writeSetting } from "./settings.ts";

/* The command palette's commands run lately, the last first (`pervidere.recentCommands`): listed on top. */
const KEY = "pervidere.recentCommands";
const MAX = 8;

export function recentCommands(): string[] {
  const v = readSetting<unknown>(KEY, []);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

export function usedCommand(id: string) {
  writeSetting(KEY, [id, ...recentCommands().filter((x) => x !== id)].slice(0, MAX));
}
