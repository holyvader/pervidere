import { AGENT_ENGINES, type AgentEngine, type AgentStatus, ENGINE_NAME, type EngineStatus } from "@pervidere/schema";
import type { PluginInfo } from "@pervidere/schema/plugins";
import { create } from "zustand";
import { readSetting, writeSetting } from "./settings.ts";

/*
 * The assistants (Claude, Codex, Gemini): which are on, and the one picked. Each is a built-in plugin
 * (plugins/<id>, `contributes.assistant`) switched in Settings › Plugins; Claude is on until it's
 * turned off, the others are off until turned on. lib/plugins.ts tells this store (`setAssistants`);
 * until the plugin list is read, what was saved last decides. Which assistant a conversation uses is
 * `engineOf` (lib/agent.ts). With none on, nothing of the AI side shows anywhere.
 */

/** What a plugin's consent says, for the assistants (lib/pluginRules.ts has the rest of it). */
type Switches = Readonly<Record<string, { on: boolean } | undefined>>;

/** An assistant's switch: as saved; never touched, Claude is on. */
export const assistantSwitch = (id: string, consents: Switches): boolean => consents[id]?.on ?? id === "claude";

/** Whether a plugin is one of the app's assistants. */
export const assistantOf = (info: Pick<PluginInfo, "manifest"> | undefined): AgentEngine | undefined => info?.manifest?.contributes?.assistant?.engine;

/** The assistants that are on, in the app's order. */
export const assistantsOn = (consents: Switches, masterOff: boolean): AgentEngine[] => (masterOff ? [] : AGENT_ENGINES.filter((e) => assistantSwitch(e, consents)));

const CHOICE = "pervidere.ai.engine";
const modelKey = (e: AgentEngine) => `pervidere.ai.model.${e}`;
const isEngine = (v: unknown): v is AgentEngine => AGENT_ENGINES.includes(v as AgentEngine);

export interface EngineModel {
  id: string;
  label: string;
}

interface AssistantsState {
  on: readonly AgentEngine[];
  /** The assistant picked last: a new conversation starts with it. */
  choice: AgentEngine;
  /** Codex's and Gemini's picked model ("" = their own default); Claude's is the composer's `modelChoice`. */
  model: Partial<Record<AgentEngine, string>>;
  /** The models their tools offer, once asked. */
  models: Partial<Record<AgentEngine, { list?: EngineModel[]; loading?: boolean; error?: string }>>;
}

export const useAssistants = create<AssistantsState>(() => {
  const choice = readSetting<unknown>(CHOICE, "claude");
  return {
    on: assistantsOn(readSetting<Switches>("pervidere.plugins", {}), readSetting("pervidere.pluginsOff", false)),
    choice: isEngine(choice) ? choice : "claude",
    model: { codex: readSetting(modelKey("codex"), ""), gemini: readSetting(modelKey("gemini"), "") },
    models: {},
  };
});

/** lib/plugins.ts: the switches changed. */
export function setAssistants(on: readonly AgentEngine[]) {
  const prev = useAssistants.getState().on;
  if (prev.join() !== on.join()) useAssistants.setState({ on });
}

export function chooseAssistant(choice: AgentEngine) {
  writeSetting(CHOICE, choice);
  useAssistants.setState({ choice });
}

export function setEngineModel(e: AgentEngine, model: string) {
  writeSetting(modelKey(e), model || undefined);
  useAssistants.setState((s) => ({ model: { ...s.model, [e]: model } }));
}

/** Asks an assistant's tool for its models, once (again after a failure). */
export async function loadModels(e: AgentEngine) {
  const known = useAssistants.getState().models[e];
  if (e === "claude" || known?.list || known?.loading) return;
  const put = (m: AssistantsState["models"][AgentEngine]) => useAssistants.setState((s) => ({ models: { ...s.models, [e]: m } }));
  put({ loading: true });
  try {
    const res = await fetch(`/api/agent/models?engine=${e}`);
    const data = (await res.json().catch(() => ({}))) as { models?: EngineModel[]; error?: string };
    if (!res.ok || !data.models) throw new Error(data.error ?? `HTTP ${res.status}`);
    put({ list: data.models });
  } catch (err) {
    put({ error: (err as Error).message });
  }
}

export const nameOf = (e: AgentEngine | undefined): string => (e ? ENGINE_NAME[e] : "the assistant");
/** The command line tool each one runs, as its maker calls it. */
export const TOOL_NAME: Record<AgentEngine, string> = { claude: "Claude Code", codex: "Codex", gemini: "Gemini CLI" };

/** A text written about Claude, about the assistant `e` instead. */
export const sayAs = (text: string, e: AgentEngine | undefined): string => (!e || e === "claude" ? text : text.replace(/\bClaude Code\b/g, TOOL_NAME[e]).replace(/\bClaude\b/g, ENGINE_NAME[e]));

/** Whether an assistant's tool was found here (undefined: not asked yet). */
export function toolStatus(status: AgentStatus | undefined, e: AgentEngine): EngineStatus | undefined {
  if (!status) return undefined;
  return e === "claude" ? { path: status.claude, ...(status.error ? { error: status.error } : {}) } : status.engines?.[e];
}
