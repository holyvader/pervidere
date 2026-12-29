/*
 * The `---` block a Markdown file may start with (a skill's name and description, a page's title), as
 * rows for the preview's table. Not a YAML parser: the keys on the first level, each value as text.
 */

export interface FrontMatter {
  rows: { key: string; value: string }[];
  /** The text without the block: its lines emptied, so every line keeps its number. */
  body: string;
}

const KEY = /^([^\s#:'"-][^:]*?|"[^"]+"|'[^']+')\s*:(?:\s+(.*))?$/;
const unquote = (v: string) => (/^(["']).*\1$/s.test(v) && v.length > 1 ? v.slice(1, -1) : v);

/** A value's lines as one text: folded as YAML folds them, a list as `a, b`, `|` and nested keys line by line. */
function valueOf(first: string, more: string[]): string {
  const head = first.trim();
  const rest = more.map((l) => l.trim()).filter(Boolean);
  if (/^\|[+-]?\d?$/.test(head)) return rest.join("\n");
  if (/^>[+-]?\d?$/.test(head)) return rest.join(" ");
  if (!head && rest.length && rest.every((l) => /^-\s/.test(l))) return rest.map((l) => unquote(l.replace(/^-\s+/, ""))).join(", ");
  if (!head && rest.some((l) => KEY.test(l))) return rest.join("\n");
  if (/^\[[^[\]{}]*\]$/.test(head)) return head.slice(1, -1).split(",").map((v) => unquote(v.trim())).filter(Boolean).join(", ");
  return unquote([head, ...rest].filter(Boolean).join(" "));
}

/** The block at the top of the file; undefined without one, or when it isn't keys and values (then `---` is a rule). */
export function frontMatter(text: string): FrontMatter | undefined {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0]?.trimEnd() !== "---") return undefined;
  const end = lines.findIndex((l, i) => i > 0 && /^(?:---|\.\.\.)\s*$/.test(l));
  if (end < 0) return undefined;
  const found: { key: string; first: string; more: string[] }[] = [];
  for (const line of lines.slice(1, end)) {
    if (/^#/.test(line)) continue;
    const key = KEY.exec(line);
    if (key) found.push({ key: unquote(key[1]!), first: key[2] ?? "", more: [] });
    // (a blank line, an indented one or a list's item goes with the key above)
    else if (found.length && /^(?:\s|-\s|$)/.test(line)) found.at(-1)!.more.push(line);
    else if (line.trim()) return undefined;
  }
  if (!found.length) return undefined;
  return { rows: found.map((f) => ({ key: f.key, value: valueOf(f.first, f.more) })), body: [...lines.slice(0, end + 1).map(() => ""), ...lines.slice(end + 1)].join("\n") };
}
