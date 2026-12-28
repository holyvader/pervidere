import { type AppTheme, allThemes, codeColors, editorColors, getThemeState, isHex, mix, normalizeHex, onAppThemeChange, optionalDefaults } from "@pervidere/design-system";
import { useSyncExternalStore } from "react";
import { readSetting, writeSetting } from "./settings.ts";
import { onLanguagesChange, pluginLanguageFor, pluginLanguages } from "./pluginLanguages.ts";

/*
 * The Code view's colours, per language. Each language the editor knows (scripts, JSON, YAML, CSS,
 * SCSS / Sass, Less) follows the editor default, which follows the app theme, unless one is picked:
 * any app theme, built-in or custom, lends the editor its code colours. The editor's ground
 * (`.pv-codev__code`, which holds the editor, its sticky line and peeks) carries `data-pv-lang`;
 * a stylesheet of our own sets `--pv-ed-*` there, and the editor's theme and highlighting read
 * those with the app's `syntax.*` tokens as fallback. So a change is a new stylesheet: no editor
 * is rebuilt.
 */

/** A built-in language, or a plugin language's id (F5). */
export type EditorLanguage = "script" | "json" | "yaml" | "css" | "scss" | "less" | (string & {});
/** A plugin language id as a stored key or a `[data-pv-lang]` value (A13). */
const LANG_ID = /^[a-z][a-z0-9-]{0,31}$/;

export const EDITOR_LANGUAGES: { id: EditorLanguage; label: string; files: string }[] = [
  { id: "script", label: "TypeScript & JavaScript", files: ".ts .tsx .js .jsx .mjs .cjs" },
  { id: "json", label: "JSON", files: ".json .jsonc" },
  { id: "yaml", label: "YAML", files: ".yaml .yml" },
  { id: "css", label: "CSS", files: ".css" },
  { id: "scss", label: "SCSS & Sass", files: ".scss .sass" },
  { id: "less", label: "Less", files: ".less" },
];

/** The editor language of a file, by its extension. */
export function editorLanguage(file: string): EditorLanguage | undefined {
  const ext = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
  if (/^[mc]?[jt]sx?$/.test(ext)) return "script";
  if (ext === "json" || ext === "jsonc") return "json";
  if (ext === "yaml" || ext === "yml") return "yaml";
  if (ext === "css") return "css";
  if (ext === "scss" || ext === "sass") return "scss";
  if (ext === "less") return "less";
  return pluginLanguageFor(file)?.id;
}

/** The code colours a language can set one by one (codeHighlight.ts's groups). */
export type EditorToken = "keyword" | "constant" | "type" | "function" | "variable" | "parameter" | "global" | "property" | "string" | "number" | "operator" | "punct" | "comment";

export const EDITOR_TOKENS: { id: EditorToken; label: string }[] = [
  { id: "keyword", label: "Keywords" },
  { id: "constant", label: "true, false, null, this" },
  { id: "type", label: "Types, classes & tags" },
  { id: "function", label: "Functions" },
  { id: "variable", label: "Variables" },
  { id: "parameter", label: "Parameters" },
  { id: "global", label: "Module constants" },
  { id: "property", label: "Properties, keys & attributes" },
  { id: "string", label: "Strings" },
  { id: "number", label: "Numbers & units" },
  { id: "operator", label: "Operators" },
  { id: "punct", label: "Punctuation" },
  { id: "comment", label: "Comments" },
];

/** A token's own look in one language: any of colour, bold, italic (unset: the theme's). */
export interface TokenStyle {
  color?: string;
  bold?: boolean;
  italic?: boolean;
}

/** The colour a token has in a theme, before any language's own pick. */
export function tokenColor(theme: AppTheme, token: EditorToken): string {
  const c = theme.colors;
  const d = codeColors(theme);
  const map: Record<EditorToken, string> = { keyword: c.keyword, constant: d.constant, type: c.type, function: d.function, variable: c.text, parameter: d.parameter, global: d.global, property: d.property, string: c.string, number: d.number, operator: d.operator, punct: c.punctuation, comment: c.comment };
  return map[token];
}

/** A token's weight and slant in a theme, before any language's own pick. */
export const tokenFace = (token: EditorToken): Required<Omit<TokenStyle, "color">> => ({ bold: false, italic: token === "comment" || token === "parameter" });

/** "app": the app theme's code colours; any other value is an app theme's id. */
export const FOLLOW_APP = "app";
/** A language's "same as the editor default". */
export const SAME_AS_DEFAULT = "default";

export interface EditorThemeChoice {
  /** The editor default: FOLLOW_APP or a theme id. */
  default: string;
  /** Per language: SAME_AS_DEFAULT (or missing), FOLLOW_APP or a theme id. */
  languages: Partial<Record<string, string>>;
  /** Per language, tokens with a look of their own (over whichever theme it shows). */
  tokens?: Partial<Record<string, Partial<Record<EditorToken, TokenStyle>>>>;
}

const KEY = "pervidere.editorThemes";
const EMPTY: EditorThemeChoice = { default: FOLLOW_APP, languages: {} };

function read(): EditorThemeChoice {
  const v = readSetting<unknown>(KEY, null);
  if (!v || typeof v !== "object") return EMPTY;
  const o = v as Record<string, unknown>;
  const languages: EditorThemeChoice["languages"] = {};
  const raw = o.languages && typeof o.languages === "object" ? (o.languages as Record<string, unknown>) : {};
  // ids of plugin languages not loaded yet are kept (plugins load after this runs), when they're ids
  const ids = Object.keys(raw).filter((k) => LANG_ID.test(k));
  for (const id of ids) if (typeof raw[id] === "string" && raw[id] !== SAME_AS_DEFAULT) languages[id] = raw[id] as string;
  const tokens: NonNullable<EditorThemeChoice["tokens"]> = {};
  const rawTokens = o.tokens && typeof o.tokens === "object" ? (o.tokens as Record<string, unknown>) : {};
  for (const id of Object.keys(rawTokens).filter((k) => LANG_ID.test(k))) {
    const per = rawTokens[id];
    if (!per || typeof per !== "object") continue;
    for (const k of EDITOR_TOKENS) {
      const st = cleanStyle((per as Record<string, unknown>)[k.id]);
      if (st) (tokens[id] ??= {})[k.id] = st;
    }
  }
  return { default: typeof o.default === "string" ? o.default : FOLLOW_APP, languages, ...(Object.keys(tokens).length ? { tokens } : {}) };
}

/** A stored token style, checked; undefined when nothing's left in it. */
function cleanStyle(v: unknown): TokenStyle | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  const out: TokenStyle = {};
  if (typeof o.color === "string" && isHex(o.color)) out.color = normalizeHex(o.color);
  if (typeof o.bold === "boolean") out.bold = o.bold;
  if (typeof o.italic === "boolean") out.italic = o.italic;
  return Object.keys(out).length ? out : undefined;
}

let choice: EditorThemeChoice | undefined;
const listeners = new Set<() => void>();

const current = () => (choice ??= read());

/** The theme a language's code is shown in (undefined: the app theme's own code colours). */
export function editorThemeFor(lang: EditorLanguage, c: EditorThemeChoice, themes: readonly AppTheme[], app: AppTheme): AppTheme | undefined {
  const pick = c.languages[lang] ?? c.default;
  const id = pick === SAME_AS_DEFAULT ? c.default : pick;
  if (id === FOLLOW_APP) return undefined;
  const theme = themes.find((t) => t.id === id);
  // a theme since deleted, or the app theme itself: nothing to override
  return !theme || theme.id === app.id ? undefined : theme;
}

/** The `--pv-ed-*` variables of a theme's code colours. */
export function editorVariables(theme: AppTheme): Record<string, string> {
  const c = theme.colors;
  return {
    "--pv-ed-bg": c.code,
    "--pv-ed-fg": c.text,
    "--pv-ed-gutter": mix(c.text, c.code, 0.5),
    "--pv-ed-active": mix(c.code, c.text, theme.mode === "dark" ? 0.05 : 0.04),
    "--pv-ed-bracket": mix(c.code, c.text, 0.35),
    // the other occurrences of the word at the caret / the selection
    "--pv-ed-match": mix(c.code, c.accent ?? optionalDefaults(theme).accent, theme.mode === "dark" ? 0.22 : 0.14),
    "--pv-ed-keyword": c.keyword,
    "--pv-ed-type": c.type,
    "--pv-ed-name": c.name,
    "--pv-ed-literal": c.string,
    "--pv-ed-punct": c.punctuation,
    "--pv-ed-comment": c.comment,
    // the finer colours: the theme's own, else derived from it
    ...Object.fromEntries(Object.entries(codeColors(theme)).map(([k, v]) => [`--pv-ed-${k}`, v])),
    // the selection, focused and not: the theme's own, else derived from it (codeMirror.ts reads them)
    "--pv-ed-selection": editorColors(theme).editorSelection,
    "--pv-ed-selection-inactive": editorColors(theme).editorSelectionInactive,
    "color-scheme": theme.mode,
  };
}

/** The stylesheet for a choice: one rule per language whose colours aren't the app theme's. */
export function editorThemeCss(c: EditorThemeChoice, themes: readonly AppTheme[], app: AppTheme): string {
  const rules: string[] = [];
  for (const id of [...EDITOR_LANGUAGES.map((l) => l.id), ...pluginLanguages().map((l) => l.id)]) {
    if (!LANG_ID.test(id)) continue;
    const theme = editorThemeFor(id, c, themes, app);
    const vars = { ...(theme ? editorVariables(theme) : {}), ...tokenVariables(c.tokens?.[id]) };
    if (!Object.keys(vars).length) continue;
    rules.push(`[data-pv-lang="${id}"] {\n${Object.entries(vars).map(([k, v]) => `  ${k}: ${v};`).join("\n")}\n}`);
  }
  return rules.join("\n");
}

/** A language's own token looks as `--pv-ed-<token>[-weight|-style]`. */
export function tokenVariables(tokens: Partial<Record<EditorToken, TokenStyle>> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, st] of Object.entries(tokens ?? {})) {
    if (st.color) out[`--pv-ed-${k}`] = st.color;
    if (st.bold !== undefined) out[`--pv-ed-${k}-weight`] = st.bold ? "700" : "400";
    if (st.italic !== undefined) out[`--pv-ed-${k}-style`] = st.italic ? "italic" : "normal";
  }
  return out;
}

const STYLE_ID = "pv-editor-themes";

function apply() {
  if (typeof document === "undefined") return;
  let style = document.getElementById(STYLE_ID);
  if (!style) {
    style = document.createElement("style");
    style.id = STYLE_ID;
    document.head.appendChild(style);
  }
  const themes = getThemeState();
  const text = editorThemeCss(current(), allThemes(themes.custom), themes.active);
  if (style.textContent !== text) style.textContent = text;
}

let installed = false;
/** Applies the stored editor colours, and keeps them in step with the app's themes (call once at startup). */
export function applyStoredEditorThemes() {
  choice = read();
  if (!installed) {
    installed = true;
    onAppThemeChange(() => apply());
    onLanguagesChange(() => apply());
  }
  apply();
}


/** Picks the editor default (FOLLOW_APP or a theme id). */
export function setEditorDefaultTheme(id: string) {
  choice = { ...current(), default: id };
  save();
}

/** Picks a language's theme (SAME_AS_DEFAULT, FOLLOW_APP or a theme id). */
export function setEditorLanguageTheme(lang: EditorLanguage, id: string) {
  const languages = { ...current().languages };
  if (id === SAME_AS_DEFAULT) delete languages[lang];
  else languages[lang] = id;
  choice = { ...current(), languages };
  save();
}

/** Sets (or, with undefined, clears) a token's own look in a language: merged with what it has. */
export function setEditorToken(lang: EditorLanguage, token: EditorToken, patch: TokenStyle | undefined) {
  const c = current();
  const per = { ...c.tokens?.[lang] };
  const merged = patch ? cleanStyle({ ...per[token], ...patch }) : undefined;
  if (merged) per[token] = merged;
  else delete per[token];
  const tokens = { ...c.tokens, [lang]: per };
  if (!Object.keys(per).length) delete tokens[lang];
  choice = { ...c, tokens };
  if (!Object.keys(tokens).length) delete choice.tokens;
  save();
}

/** Clears a language's own token looks. */
export function resetEditorTokens(lang: EditorLanguage) {
  const c = current();
  if (!c.tokens?.[lang]) return;
  const tokens = { ...c.tokens };
  delete tokens[lang];
  choice = { ...c, tokens };
  if (!Object.keys(tokens).length) delete choice.tokens;
  save();
}

/** Every language back to the editor default, and that to the app theme. */
export function resetEditorThemes() {
  choice = EMPTY;
  save();
}

function save() {
  writeSetting(KEY, current());
  apply();
  for (const l of listeners) l();
}

/** The editor colours chosen, re-rendering when they change. */
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

export function useEditorThemes(): EditorThemeChoice {
  return useSyncExternalStore(subscribe, current);
}
