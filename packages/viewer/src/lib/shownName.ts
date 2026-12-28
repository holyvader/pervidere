import { TITLE_MAX } from "@pervidere/schema";

/*
 * What an agent, a skill or a flow is called (Bart, 2026-12-28): `title`, any words the user likes, is what
 * the app shows; `name` is its id, the file's name, which the assistants, the flows and the settings know it
 * by. A new one's id follows its title until the user writes one. Pure.
 */

/** Where an agent, a skill or a flow comes from, in the words of every list. */
export const SOURCE_NAME = { project: "Project", user: "User", builtin: "Built-in" } as const;

export const shownName = (x: { name: string; title?: string }): string => x.title || x.name;

/** Text without its accents, in lowercase: what names are looked for and made into ids by. */
export const plain = (text: string): string =>
  text
    .replace(/[łŁ]/g, "l")
    .replace(/[đĐ]/g, "d")
    .replace(/[øØ]/g, "o")
    .replace(/ß/g, "ss")
    .replace(/[æÆ]/g, "ae")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

/** The id a title makes: "Żółta łódź 2" → "zolta-lodz-2". Empty when it has no Latin letter or digit. */
export const idFrom = (title: string): string =>
  plain(title)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 64)
    .replace(/-+$/, "");

/** A title as it's typed: one line, no longer than the files take. */
export const typedTitle = (text: string): string => text.replace(/\s/g, " ").slice(0, TITLE_MAX);
/** The title to save: none when it says only the id. */
export const savedTitle = (title: string, id: string): string => (title.trim() === id ? "" : title.trim());

/** Options by what they're called; two of the same name also say their id. */
export function withIds<T extends { value: string; label: string }>(options: T[]): T[] {
  const seen = new Map<string, number>();
  for (const o of options) seen.set(o.label, (seen.get(o.label) ?? 0) + 1);
  return options.map((o) => (seen.get(o.label)! > 1 && o.value && o.label !== o.value ? { ...o, label: `${o.label} (${o.value})` } : o));
}

export const ID_HINT = "Lowercase letters, digits and dashes, starting with a letter or digit.";
