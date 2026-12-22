import { create } from "zustand";
import type { AgentMode } from "@pervidere/schema";
import { MODEL_CHOICES, MODES, threadHooks, useAgent } from "./agent.ts";
import { readSetting, writeSetting } from "./settings.ts";

/*
 * AI settings, for me (every project) or for one project: the project's fields win over mine,
 * field by field, and an unset field falls through (to Claude Code's own default at the end).
 * The composer's model picker still wins over both for the turn it sends.
 */

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export const INSTRUCTIONS_MAX = 4000;

export interface AiSettings {
  model?: string;
  /** The composer's mode for a new conversation (lib/agent.ts AgentMode). */
  mode?: string;
  effort?: (typeof EFFORTS)[number];
  instructions?: string;
  /** New threads get their own copy of the repo (a git worktree). */
  isolated?: boolean;
}
export type AiScope = "user" | "project";

const USER_KEY = "pervidere.ai.user";
const projectKey = (root: string) => `pervidere.ai.project:${root}`;

/** Fields that mean something (an empty text or an unknown effort is unset). */
export function cleanAi(s: AiSettings): AiSettings {
  const out: AiSettings = {};
  if (s.model) out.model = s.model;
  if (s.mode) out.mode = s.mode;
  if (s.effort && EFFORTS.includes(s.effort)) out.effort = s.effort;
  const text = s.instructions?.trim();
  if (text) out.instructions = text.slice(0, INSTRUCTIONS_MAX);
  if (typeof s.isolated === "boolean") out.isolated = s.isolated;
  return out;
}

/** Mine first, the project's over it: what a turn in `root` uses. */
export function effectiveAi(user: AiSettings, project: AiSettings): AiSettings & { isolated: boolean } {
  return { isolated: true, ...cleanAi(user), ...cleanAi(project) };
}

/** My settings; the composer's old model and mode keys read as mine until saved once. */
export function readUserAi(): AiSettings {
  const saved = readSetting<AiSettings | null>(USER_KEY, null);
  if (saved && typeof saved === "object") return cleanAi(saved);
  return cleanAi({ model: readSetting<string>("pervidere.agentModel", ""), mode: readSetting<string>("pervidere.agentMode", "") });
}
export const readProjectAi = (root: string): AiSettings => cleanAi(readSetting<AiSettings>(projectKey(root), {}));
export const readAi = (root: string) => effectiveAi(readUserAi(), readProjectAi(root));

/** Bumped on every write (Settings re-reads). */
export const useAiVersion = create<{ n: number }>(() => ({ n: 0 }));

export function writeAi(scope: AiScope, root: string | undefined, s: AiSettings) {
  const clean = cleanAi(s);
  const empty = Object.keys(clean).length === 0;
  if (scope === "user") writeSetting(USER_KEY, clean);
  else if (root) writeSetting(projectKey(root), empty ? undefined : clean);
  useAiVersion.setState((v) => ({ n: v.n + 1 }));
}

threadHooks.settings = (root) => {
  const ai = readAi(root);
  return { model: ai.model, effort: ai.effort, instructions: ai.instructions };
};

/** The composer starts from the effective Model and Mode of the project on screen (F3.1): on a project or thread switch, and when they're saved. */
export function applyAiToComposer(root: string | undefined) {
  if (!root) return;
  const ai = readAi(root);
  const a = useAgent.getState();
  const mode = ai.mode && MODES.includes(ai.mode as AgentMode) && (ai.mode !== "bypass" || a.allowBypass) ? (ai.mode as AgentMode) : a.mode;
  if (a.running) return;
  useAgent.setState({ modelChoice: ai.model && MODEL_CHOICES.includes(ai.model) ? ai.model : "", mode });
}
