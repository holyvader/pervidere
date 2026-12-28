import type { SkillDef } from "@pervidere/schema";
import { idFrom } from "./shownName.ts";

/*
 * "/" in the Claude message box (Bart, 2026-12-18): the skills Claude Code can use, as a list over the
 * box, filtered by what follows the slash; picking one writes `/<name> `. Pure, for the composer and tests.
 */

/** The `/word` the caret is in (at the box's start or after a space), with where it starts; none elsewhere. */
export function slashQuery(text: string, caret: number): { start: number; query: string } | undefined {
  const before = text.slice(0, caret);
  const m = before.match(/(^|\s)\/([\w:.-]*)$/);
  if (!m) return undefined;
  return { start: before.length - m[2]!.length - 1, query: m[2]! };
}

/** The skills for a query: names starting with it first, then names or descriptions holding it; usable before switched off. */
export function matchSkills(skills: readonly SkillDef[], query: string, off: readonly string[] = []): SkillDef[] {
  const q = query.toLowerCase();
  const rank = (s: SkillDef) => {
    const n = s.name.toLowerCase();
    return n.startsWith(q) ? 0 : n.includes(q) || idFrom(s.title ?? "").includes(q) ? 1 : s.description.toLowerCase().includes(q) ? 2 : -1;
  };
  return skills
    .filter((s) => !s.invalid && rank(s) >= 0)
    .sort((a, b) => Number(off.includes(a.name)) - Number(off.includes(b.name)) || rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/** The box after picking `name` for the `/word` at `start` (the caret goes after the space). */
export function applySkill(text: string, start: number, caret: number, name: string): { text: string; caret: number } {
  const after = text.slice(caret).replace(/^[\w:.-]*/, "");
  const head = `${text.slice(0, start)}/${name} `;
  return { text: head + after.replace(/^ /, ""), caret: head.length };
}
