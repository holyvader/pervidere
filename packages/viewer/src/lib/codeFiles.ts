import type { GraphNode } from "@pervidere/schema";
import { fuzzyMatches, fuzzyScore } from "./fuzzy.ts";
import { hasCode } from "./nodeDiff.ts";
import { pluginLanguageFor } from "./pluginLanguages.ts";

/**
 * Which files the Code view opens, and how: scripts with everything the checker gives (hover,
 * completion, problems, rename); JSON and stylesheets (CSS, SCSS, Sass, LESS) read and edited, in
 * their own language, formatted with the project's formatter (JSON's syntax checked as you type).
 */
export const isScriptFile = (file: string) => /\.(?:[mc]?[jt]sx?)$/i.test(file);
export const isJsonFile = (file: string) => /\.jsonc?$/i.test(file);
export const isStyleFile = (file: string) => /\.(?:css|scss|sass|less)$/i.test(file);
export const isYamlFile = (file: string) => /\.ya?ml$/i.test(file);
/** Files made of keys and list items: the breadcrumb and the pinned lines name the ones around a place (lib/keyLevels.ts). */
export const hasKeyLevels = (file: string) => isYamlFile(file) || isJsonFile(file);
export const isMarkdownFile = (file: string) => /\.(?:md|mdx|markdown)$/i.test(file);
/** A page, a component's template (Angular's), or a file that is a component (Vue's, Svelte's). */
export const isTemplateFile = (file: string) => /\.(?:html?|vue|svelte)$/i.test(file);
/** An SVG: text (edited as XML) with a picture preview beside it. */
export const isSvgFile = (file: string) => /\.svg$/i.test(file);
/** A picture the browser shows (not SVG, which is text): the Code view shows it instead of its bytes. */
export const isRasterImage = (file: string) => /\.(?:png|jpe?g|gif|webp|avif|ico|bmp)$/i.test(file);

/**
 * Whether the Code view has a language for this file (highlighting, its tools, the project's
 * formatter): a script, JSON, a stylesheet, YAML, Markdown (with its preview), a plugin language's. Any
 * other text file (`.gitignore`, `.env`) opens and edits too, as plain text: nothing formats it.
 */
export const hasCodeLanguage = (file: string) => isScriptFile(file) || isJsonFile(file) || isStyleFile(file) || isYamlFile(file) || isMarkdownFile(file) || isTemplateFile(file) || !!pluginLanguageFor(file);

/** A tree row that opens in the Code view: code, or a JSON / stylesheet / plugin-language file the project uses (A17: callers memo on the languages' version). */
export const opensInCode = (n: GraphNode) => hasCode(n) || (!!n.asset && !n.missing && n.kind === "module" && (isJsonFile(n.filePath) || isStyleFile(n.filePath) || !!pluginLanguageFor(n.filePath)));

/**
 * A snapshot path inside the scanned folder: the scanner writes files it followed out of it (a
 * monorepo's sibling package, `../../packages/x/src/a.ts`) relative too, climbing out with `..`.
 * Those aren't the project's files: the Project panel and quick open leave them out.
 */
export const insideProject = (filePath: string) => !!filePath && !filePath.startsWith("../") && filePath !== ".." && !filePath.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(filePath);

/**
 * A file as the Code view keeps it: a path inside the project, relative to its root, with `/`.
 * An absolute path inside the project is made relative; one outside it, or one that climbs out
 * (`..`), is undefined: the server answers those with an error and the view can't show them.
 */
export function projectFile(root: string | undefined, file: unknown): string | undefined {
  if (typeof file !== "string" || !file) return undefined;
  let f = file.replace(/\\/g, "/");
  const abs = f.startsWith("/") || /^[A-Za-z]:\//.test(f);
  if (abs) {
    const r = root?.replace(/\\/g, "/").replace(/\/+$/, "");
    if (!r || !f.startsWith(`${r}/`)) return undefined;
    f = f.slice(r.length + 1);
  }
  f = f.replace(/^(?:\.\/)+/, "");
  if (!f || f.split("/").some((part) => part === "..")) return undefined;
  return f;
}

const baseName = (file: string) => file.slice(file.lastIndexOf("/") + 1);

/**
 * The letters to bold in a ⌘P file row, split into its name and its folder path (shown dimmed): the
 * name's match when the query matches the name (as `quickOpenFiles` ranks it), else the match spread
 * over the whole path, so a file found by its folders shows why.
 */
export function quickOpenMarks(file: string, query: string): { name: number[]; dir: number[] } {
  const q = query.trim();
  const name = baseName(file);
  if (!q) return { name: [], dir: [] };
  const inName = fuzzyMatches(name, q);
  if (inName.length) return { name: inName, dir: [] };
  const start = file.length - name.length;
  const all = fuzzyMatches(file, q);
  return { name: all.filter((i) => i >= start).map((i) => i - start), dir: all.filter((i) => i < start - 1) };
}

/**
 * What's typed (or pasted) in quick open, apart: the file and where in it. `services/client.ts:398`,
 * `client.ts:398:12`, `client.ts(398,12)` (TypeScript's); quotes around it and a `./` before it go.
 * `line` is 1-based, `col` 0-based (as the editor's positions).
 */
export function fileQuery(typed: string): { query: string; line?: number; col?: number } {
  const text = typed.trim().replace(/^(['"`])(.*?)\1?$/, "$2").replace(/^\.\//, "");
  const m = /^(.+?)(?::(\d+)(?::(\d+))?|\((\d+)(?:,\s*(\d+))?\)):?$/.exec(text);
  // (a `:` just typed, its line still to come, isn't part of the name)
  if (!m) return { query: text.replace(/:$/, "") };
  const line = Math.max(1, Number(m[2] ?? m[4]));
  const col = m[3] ?? m[5];
  return { query: m[1]!, line, ...(col ? { col: Math.max(0, Number(col) - 1) } : {}) };
}

/** A path typed as it is (whole, or its end from a folder on) beats letters spread over other paths. */
function pathBonus(file: string, q: string): number {
  if (!q.includes("/")) return 0;
  const f = `/${file.toLowerCase()}`;
  const path = q.toLowerCase().replace(/^\/?/, "/");
  return f === path ? 2000 : f.endsWith(path) ? 1000 : 0;
}

/** How far an ignored file goes back: past a project file of about the same match (`dist/page.js`), not past one matched by its folders only. */
const IGNORED_BEHIND = 4;

/**
 * Quick open's file rows, in order: with no query the open tabs (latest first), then the project's
 * files, A-Z; with one, best match first. `others` are the project's files the scan didn't model
 * (package.json, a README, a config): found like the rest, just after a modelled file that matches
 * as well. Then the plugin-language files the project doesn't import (A16, `extra`), noted so. The
 * files .gitignore ignores (`ignored`) are found too, noted, after the project's own that match as well.
 */
export type QuickOpenNote = "not imported" | "ignored";
export function quickOpenFiles(modelled: string[], tabs: string[], extra: string[], query: string, others: string[] = [], ignored: string[] = []): { file: string; note?: QuickOpenNote }[] {
  const q = query.trim();
  const scanned = new Set(modelled);
  const plugin = new Set(extra);
  const rest = others.filter((f) => !scanned.has(f) && !plugin.has(f));
  const known = new Set([...modelled, ...rest]);
  // (the scan reads ignored code too: it's still ignored)
  const out = new Set(ignored);
  const files = [...new Set([...known, ...ignored])];
  const behind = (f: string) => (out.has(f) ? IGNORED_BEHIND : scanned.has(f) ? 0 : 0.5);
  const scored = q
    ? files
        .map((f) => {
          // a match in the name beats one spread over the path
          const inName = fuzzyScore(baseName(f), q);
          const s = inName >= 0 ? inName + 5 : fuzzyScore(f, q);
          return { f, hit: s >= 0, s: s + pathBonus(f, q) - behind(f) };
        })
        .filter((x) => x.hit)
        .sort((a, b) => b.s - a.s)
        .map((x) => x.f)
    : [...tabs.slice().reverse(), ...[modelled.filter((f) => !out.has(f)), rest.filter((f) => !out.has(f)), ignored].flatMap((list) => list.filter((f) => !tabs.includes(f)).sort())];
  const notImported = new Set(extra.filter((f) => !known.has(f) && !out.has(f)));
  // a not-imported file open in a tab is already among the tabs: list it once, there
  const listed = new Set(scored);
  const unlisted = [...notImported].filter((f) => !listed.has(f) && (!q || fuzzyScore(f, q) >= 0));
  const noted = (file: string, note?: QuickOpenNote) => (note ? { file, note } : { file });
  return [...scored.map((f) => noted(f, notImported.has(f) ? "not imported" : out.has(f) ? "ignored" : undefined)), ...unlisted.map((f) => noted(f, "not imported"))];
}
