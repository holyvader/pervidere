import type { AgentEngine } from "@pervidere/schema";
import { type Effort, EFFORTS } from "./agent.ts";

/*
 * How hard an assistant thinks before it answers, as the picker under the message box shows it: rising
 * bars and a name (components/agent/EffortPicker.tsx). Picked for one conversation; one without a pick
 * goes by the AI settings.
 */

export const EFFORT_NAME: Record<Effort, string> = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };
const NOTE: Record<Effort, string> = { low: "Quick, small edits", medium: "Everyday changes", high: "Harder changes", xhigh: "Long, many-step work", max: "Slowest, uses the most" };

/** What an assistant can be told: Codex goes up to Extra high, and Gemini has no such setting. */
export const effortsOf = (engine: AgentEngine): readonly Effort[] => (engine === "gemini" ? [] : engine === "codex" ? EFFORTS.filter((e) => e !== "max") : EFFORTS);
/** As this assistant takes it: Codex's most is Extra high. */
export const effortFor = (engine: AgentEngine, e: Effort | undefined): Effort | undefined => (engine === "codex" && e === "max" ? "xhigh" : e);
/** How many of the five bars are lit. */
export const effortBars = (e: Effort | undefined): number => (e ? EFFORTS.indexOf(e) + 1 : 0);

export interface EffortChoice {
  value: Effort | undefined;
  name: string;
  note: string;
  bars: number;
}
/** The picker's rows, "Default" first: what that is, is said beside it. */
export function effortChoices(engine: AgentEngine, ai: string, settings: Effort | undefined): EffortChoice[] {
  const set = effortFor(engine, settings);
  const levels = effortsOf(engine).map((value): EffortChoice => ({ value, name: EFFORT_NAME[value], note: NOTE[value], bars: effortBars(value) }));
  return [{ value: undefined, name: "Default", note: set ? `${EFFORT_NAME[set]}, as in AI settings` : `${ai}'s own choice`, bars: effortBars(set) }, ...levels];
}
