import type { Edge as GraphEdge } from "@pervidere/schema";
import { formatCondition, summarize } from "./conditions.ts";
import { relationWord } from "./relationWords.ts";

/*
 * The one label of the relations between two elements (react-flow skill, "Edge lanes"): each kind
 * named once, in its colour, and the render condition when only one of them has one.
 */

export interface PairRelation {
  edge: GraphEdge;
  change?: "added" | "removed";
}
export interface PairLabel {
  /** The relations' names, each once: `mark` is + / − while comparing. */
  words: { kind: GraphEdge["kind"]; text: string; change?: "added" | "removed" }[];
  /** The condition ("isOpen ∧ …"), when a single relation has one. */
  when?: string;
  /** Every relation in full, a line each: names, specifiers and all conditions. */
  title: string;
  /** Only plain imports: their colour already says it, so a selection leaves them unlabelled. */
  quiet: boolean;
}

const MARK = { added: "+ ", removed: "− " } as const;

/** One relation in full: its name, what it imports, each condition it's drawn under. */
export function relationTitle({ edge, change }: PairRelation): string {
  return [
    (change ? MARK[change] : "") + relationWord(edge) + (edge.specifiers?.length ? `: ${edge.specifiers.join(", ")}` : ""),
    ...(edge.conditions || edge.variants
      ? (edge.variants ?? [edge.conditions ?? []]).map((c) => `when ${c.length ? c.map(formatCondition).join("  ∧  ") : "always"}`)
      : []),
  ].join("\n");
}

export function pairLabel(relations: readonly PairRelation[]): PairLabel {
  const words: PairLabel["words"] = [];
  for (const { edge, change } of relations) {
    const more = (edge.variants?.length ?? 0) - 1;
    const text = `${change ? MARK[change] : ""}${relationWord(edge)}${more > 0 ? ` (+${more})` : ""}`;
    if (!words.some((w) => w.text === text)) words.push({ kind: edge.kind, text, change });
  }
  const conditions = relations.map((r) => summarize(r.edge.conditions, 26)).filter((c) => !!c);
  return {
    words,
    when: conditions.length === 1 ? conditions[0] : undefined,
    title: relations.map(relationTitle).join("\n"),
    quiet: relations.every((r) => r.edge.kind === "imports" && !r.change && !r.edge.conditions?.length && !r.edge.variants?.length),
  };
}
