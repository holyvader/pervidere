import type { AgentAlways, AgentQuestion } from "@pervidere/schema";
import type { AgentItem } from "./agent.ts";

/*
 * Answering what an assistant asks (components/agent/QuestionCard.tsx): what is picked and typed for each
 * question, and the answers as the servers read them (scanner/src/questions.ts `parseAnswers`).
 */

/** One question's answer so far: the options picked, and what was typed instead (or beside, where several may be picked). */
export interface Draft {
  picked: string[];
  typed: string;
}

export function emptyDraft(q: AgentQuestion): Draft {
  const start = q.initial === undefined ? [] : [q.initial].flat();
  return q.options.length ? { picked: start.filter((l) => q.options.some((o) => o.label === l)), typed: "" } : { picked: [], typed: start.join(", ") };
}

/** An option pressed: with several allowed it's added or taken away; else it replaces the answer (an optional one can be taken back). */
export function pick(q: AgentQuestion, d: Draft, label: string): Draft {
  const on = d.picked.includes(label);
  if (q.multiSelect) return { ...d, picked: q.options.map((o) => o.label).filter((l) => (l === label ? !on : d.picked.includes(l))) };
  return { picked: on && q.optional ? [] : [label], typed: "" };
}

/** Something typed: it takes the place of a single choice, and goes beside several. */
export const typeIn = (q: AgentQuestion, d: Draft, typed: string): Draft => ({ picked: q.multiSelect || !typed.trim() ? d.picked : [], typed });

export const answered = (q: AgentQuestion, d: Draft): boolean => !!q.optional || d.picked.length > 0 || !!d.typed.trim();

/** The message that answers the card. */
export const answerMessage = (questions: AgentQuestion[], drafts: Draft[]): string =>
  JSON.stringify(questions.map((q, i) => {
    const d = drafts[i]!;
    const typed = d.typed.trim();
    return q.multiSelect ? [...d.picked, ...(typed ? [typed] : [])] : typed ? d.typed : (d.picked[0] ?? "");
  }));

/** A message typed in the box instead of picking. */
export const replyMessage = (text: string): string => JSON.stringify({ reply: text });

export type PermissionItem = Extract<AgentItem, { kind: "permission" }>;

/** A question that waits and that a typed message can answer (Claude's own). */
export const replyable = (items: readonly AgentItem[]): PermissionItem | undefined =>
  items.find((it): it is PermissionItem => it.kind === "permission" && it.state === "waiting" && !!it.questions && !!it.freeReply);

/** "Always allow" in words. */
export const alwaysLabel = (a: AgentAlways): string => (a.scope === "project" ? "Always in this project" : "Until this turn ends");

/** What a waiting card asks, in a few words (a parallel step's row): "asks: Which layout?". */
export const asksText = (it: PermissionItem): string => (it.questions ? `asks: ${it.form?.message ?? it.questions[0]?.question ?? ""}` : `wants to use ${it.tool}`);
