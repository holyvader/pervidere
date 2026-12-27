/*
 * The skills a role works with. Claude Code has a field for them (`skills`); Codex and Gemini CLI have none
 * (Gemini even refuses a file with a field it doesn't know), so theirs are the last line of the role's own
 * instructions: the role works the same without the app.
 */

const LINE = /(?:^|\n+)Skills of this role: ([a-z0-9][\w:-]*(?:, [a-z0-9][\w:-]*)*)\. Use them whenever the work calls for them\.\s*$/;

/** A role's instructions without that line, and the names in it. */
export function splitSkills(text: string): { prompt: string; skills: string[] } {
  const m = LINE.exec(text);
  return m ? { prompt: text.slice(0, m.index).trim(), skills: m[1]!.split(", ") } : { prompt: text.trim(), skills: [] };
}
export const joinSkills = (prompt: string, skills: readonly string[]): string => (skills.length ? `${prompt}${prompt ? "\n\n" : ""}Skills of this role: ${skills.join(", ")}. Use them whenever the work calls for them.` : prompt);
