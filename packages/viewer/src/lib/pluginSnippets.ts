import { type Completion, type CompletionContext, type CompletionResult, snippetCompletion } from "@codemirror/autocomplete";

/*
 * Snippets from plugins (F6): VS Code's snippet JSON (`{ name: { prefix, body, description } }`)
 * turned into CodeMirror snippet completions, per editor language. The completion source reads the
 * registry when it runs, so plugins turned on or off take effect without rebuilding an editor.
 */

export const SNIPPET_CAPS = { perFile: 200, bodyChars: 4096 } as const;

/** A VS Code snippet body → CodeMirror's template: `$1`, `${2:name}`, `${3|a,b|}` (first choice), `$0`; `\$` and braces escaped; variables dropped. */
export function convertSnippet(body: string | readonly string[]): string {
  const src = typeof body === "string" ? body : body.join("\n");
  let out = "";
  let i = 0;
  const lit = (ch: string) => (ch === "{" || ch === "}" ? `\\${ch}` : ch);
  while (i < src.length) {
    const ch = src[i]!;
    if (ch === "\\" && i + 1 < src.length && "$}\\".includes(src[i + 1]!)) {
      out += lit(src[i + 1]!);
      i += 2;
      continue;
    }
    if (ch !== "$") {
      out += lit(ch);
      i++;
      continue;
    }
    const simple = /^\$(\d+)/.exec(src.slice(i));
    if (simple) {
      out += `\${${simple[1]}}`;
      i += simple[0].length;
      continue;
    }
    const field = /^\$\{(\d+)(?::((?:\\.|[^}\\])*)|\|([^|]*)\|)?\}/.exec(src.slice(i));
    if (field) {
      const text = (field[2] ?? field[3]?.split(",")[0] ?? "").replace(/\\(.)/g, "$1").replace(/\$\{?\w+\}?/g, "").replace(/[{}]/g, (b) => `\\${b}`);
      out += text ? `\${${field[1]}:${text}}` : `\${${field[1]}}`;
      i += field[0].length;
      continue;
    }
    const variable = /^\$(\{[A-Za-z_]\w*(?::[^}]*)?\}|[A-Za-z_]\w*)/.exec(src.slice(i));
    if (variable) {
      i += variable[0].length;
      continue;
    }
    out += "$";
    i++;
  }
  return out;
}

export interface SnippetDef {
  prefix: string;
  template: string;
  detail: string;
}

/** A snippet file, checked: its snippets (up to 200, bodies up to 4 KB), or why not. */
export function parseSnippets(text: string, pluginName: string): { snippets: SnippetDef[]; warnings: string[] } {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { snippets: [], warnings: ["The snippet file isn't JSON"] };
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return { snippets: [], warnings: ["The snippet file isn't an object"] };
  const snippets: SnippetDef[] = [];
  const warnings: string[] = [];
  for (const [name, s] of Object.entries(v as Record<string, { prefix?: unknown; body?: unknown; description?: unknown }>).slice(0, SNIPPET_CAPS.perFile)) {
    const body = s?.body;
    const prefixes = (Array.isArray(s?.prefix) ? s.prefix : [s?.prefix]).filter((p): p is string => typeof p === "string" && /^\S{1,40}$/.test(p));
    const ok = typeof body === "string" || (Array.isArray(body) && body.every((l) => typeof l === "string"));
    if (!ok || !prefixes.length) {
      warnings.push(`Snippet "${name.slice(0, 40)}" has no prefix or body`);
      continue;
    }
    const joined = typeof body === "string" ? body : (body as string[]).join("\n");
    if (joined.length > SNIPPET_CAPS.bodyChars) {
      warnings.push(`Snippet "${name.slice(0, 40)}" is longer than 4 KB`);
      continue;
    }
    const detail = typeof s.description === "string" && s.description.trim() ? s.description.trim().slice(0, 80) : `snippet · ${pluginName}`;
    for (const prefix of prefixes) snippets.push({ prefix, template: convertSnippet(joined), detail });
  }
  return { snippets, warnings };
}

let byLanguage = new Map<string, Completion[]>();

/** Replaces the snippets in use (the plugins that are on), per editor language. */
export function setPluginSnippets(list: readonly { language: string; snippets: readonly SnippetDef[] }[]) {
  const next = new Map<string, Completion[]>();
  for (const { language, snippets } of list) next.set(language, [...(next.get(language) ?? []), ...snippets.map((s) => snippetCompletion(s.template, { label: s.prefix, detail: s.detail, type: "text" }))]);
  byLanguage = next;
}

/** The completion source for a file of `language` (read on each call): the snippets whose prefix starts the word typed. */
export const pluginSnippetSource =
  (language: () => string | undefined) =>
  (ctx: CompletionContext): CompletionResult | null => {
    const list = byLanguage.get(language() ?? "");
    if (!list?.length) return null;
    const word = ctx.matchBefore(/[\w-]+$/);
    if (!word && !ctx.explicit) return null;
    return { from: word?.from ?? ctx.pos, options: list, validFor: /^[\w-]*$/ };
  };
