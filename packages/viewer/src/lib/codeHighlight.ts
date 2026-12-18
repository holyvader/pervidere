import { css } from "@codemirror/lang-css";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { less } from "@codemirror/lang-less";
import { markdown } from "@codemirror/lang-markdown";
import { xml } from "@codemirror/lang-xml";
import { sass } from "@codemirror/lang-sass";
import { HighlightStyle, type LanguageSupport } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { tagHighlighter, tags as t } from "@lezer/highlight";
import { pluginLanguageFor } from "./pluginLanguages.ts";

/*
 * The editor's code colours and languages, shared by the editor (codeMirror.ts) and the settings'
 * previews (codePreview.ts). Each colour is the language's editor theme's (`--rae-ed-*`, set by
 * lib/editorThemes.ts on the editor's ground), else the app theme's `syntax.*` token.
 */

/** A colour: the language's own pick, else its editor theme's, else the app theme's token. */
const col = (...chain: string[]) => chain.reduceRight((inner, v) => (v.startsWith("--") ? `var(${v}, ${inner})` : v), "inherit");
const syn = (token: string) => `--chakra-colors-syntax-${token}`;
/** Weight and slant a language may set per token (`--rae-ed-<token>-weight / -style`). */
const face = (token: string, weight = "normal", style = "normal") => ({ fontWeight: `var(--rae-ed-${token}-weight, ${weight})`, fontStyle: `var(--rae-ed-${token}-style, ${style})` });

/**
 * The tag groups, one per code colour (lib/editorThemes.ts's EDITOR_TOKENS), with their style.
 * Each colour is the language's own pick (`--rae-ed-<token>`), else the app theme's `syntax.*`
 * token (every theme has all of them: appThemes.ts `codeColors` derives the ones it doesn't set);
 * variables keep the text colour unless a language picks one.
 */
const GROUPS = [
  { name: "keyword", tags: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword, t.definitionKeyword, t.modifier], style: { color: col("--rae-ed-keyword", syn("keyword")), ...face("keyword") } },
  { name: "constant", tags: [t.self, t.null, t.bool, t.atom], style: { color: col("--rae-ed-constant", syn("constant")), ...face("constant") } },
  { name: "type", tags: [t.typeName, t.className, t.namespace, t.tagName, t.standard(t.tagName)], style: { color: col("--rae-ed-type", syn("type")), ...face("type") } },
  { name: "function", tags: [t.function(t.variableName), t.function(t.propertyName), t.function(t.definition(t.variableName))], style: { color: col("--rae-ed-function", syn("function")), ...face("function", "500") } },
  { name: "variable", tags: [t.variableName, t.definition(t.variableName)], style: { color: col("--rae-ed-variable", "--rae-ed-fg"), ...face("variable") } },
  { name: "property", tags: [t.propertyName, t.attributeName, t.definition(t.propertyName), t.labelName], style: { color: col("--rae-ed-property", syn("property")), ...face("property") } },
  { name: "string", tags: [t.string, t.special(t.string), t.regexp, t.escape, t.attributeValue, t.character], style: { color: col("--rae-ed-string", "--rae-ed-literal", syn("literal")), ...face("string") } },
  { name: "number", tags: [t.number, t.unit, t.color], style: { color: col("--rae-ed-number", syn("number")), ...face("number") } },
  // = => + - || && ! === ?? (the member dot stays punctuation)
  { name: "operator", tags: [t.operator, t.function(t.punctuation)], style: { color: col("--rae-ed-operator", syn("operator")), ...face("operator") } },
  { name: "punct", tags: [t.punctuation, t.bracket, t.separator, t.angleBracket, t.derefOperator], style: { color: col("--rae-ed-punct", syn("punct")), ...face("punct") } },
  { name: "comment", tags: [t.comment, t.lineComment, t.blockComment, t.docComment], style: { color: col("--rae-ed-comment", syn("comment")), ...face("comment", "normal", "italic") } },
  { name: "invalid", tags: [t.invalid], style: { color: "var(--chakra-colors-diff-removed-fg)" } },
  // Markdown: headings in the keywords' colour, bold; emphasis as written; links and code as literals; quotes as comments
  { name: "heading", tags: [t.heading, t.heading1, t.heading2, t.heading3, t.heading4, t.heading5, t.heading6], style: { color: col("--rae-ed-keyword", syn("keyword")), fontWeight: "700" } },
  { name: "strong", tags: [t.strong], style: { fontWeight: "700" } },
  { name: "emphasis", tags: [t.emphasis], style: { fontStyle: "italic" } },
  { name: "strike", tags: [t.strikethrough], style: { textDecoration: "line-through" } },
  { name: "link", tags: [t.link, t.url], style: { color: col("--rae-ed-string", "--rae-ed-literal", syn("literal")), textDecoration: "underline" } },
  { name: "code", tags: [t.monospace], style: { color: col("--rae-ed-number", syn("number")) } },
  { name: "quote", tags: [t.quote, t.contentSeparator], style: { color: col("--rae-ed-comment", syn("comment")) } },
];

/**
 * What the tags can't tell, drawn over them as `rae-sx-*` marks (lib/codeStructure.ts finds them in
 * the syntax tree; the checker adds its own, codeMirror.ts `semanticField`): a function or method's
 * own name where it's defined (bold), parameters (italic, their colour), type parameters (italic)
 * and module-level variables (their colour). `!important`: a mark may sit inside or around the
 * tag's span, and wins either way.
 */
export const STRUCTURE_CLASSES = {
  def: `color: ${col("--rae-ed-function", syn("function"))} !important; font-weight: var(--rae-ed-function-weight, 700) !important;`,
  param: `color: ${col("--rae-ed-parameter", syn("parameter"))} !important; font-style: var(--rae-ed-parameter-style, italic) !important; font-weight: var(--rae-ed-parameter-weight, normal);`,
  tparam: "font-style: italic !important;",
  global: `color: ${col("--rae-ed-global", syn("global"))} !important; font-style: var(--rae-ed-global-style, normal); font-weight: var(--rae-ed-global-weight, normal);`,
} as const;
export type StructureKind = keyof typeof STRUCTURE_CLASSES;

/** Their CSS: on the mark and on any tag span inside it. */
export const structureCss = Object.entries(STRUCTURE_CLASSES)
  .map(([k, v]) => `.rae-sx-${k}, .rae-sx-${k} span { ${v} }`)
  .join("\n");

/** The editor's code colours. */
export const highlight = HighlightStyle.define(GROUPS.map((g) => ({ tag: g.tags, ...g.style })));

/** The same colours as plain classes (`rae-hl-<group>`), for static previews… */
export const highlightClasses = tagHighlighter(GROUPS.flatMap((g) => g.tags.map((tag) => ({ tag, class: `rae-hl-${g.name}` }))));

const kebab = (k: string) => k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
/** …and the CSS that styles them (codePreview.ts adds it to the page once). */
export const highlightClassesCss = `${GROUPS.map((g) => `.rae-hl-${g.name} { ${Object.entries(g.style).map(([k, v]) => `${kebab(k)}: ${v};`).join(" ")} }`).join("\n")}\n${structureCss}`;

/** The language of a file by its extension: TypeScript / JavaScript (JSX where it can be), JSON, CSS, SCSS / Sass, LESS, else a plugin's. */
export function language(file: string): LanguageSupport | Extension {
  const ext = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
  if (ext === "ts" || ext === "mts" || ext === "cts") return javascript({ typescript: true });
  if (ext === "tsx") return javascript({ typescript: true, jsx: true });
  if (ext === "js" || ext === "mjs" || ext === "cjs" || ext === "jsx") return javascript({ jsx: true });
  if (ext === "json" || ext === "jsonc") return json();
  if (ext === "css") return css();
  if (ext === "scss") return sass();
  if (ext === "sass") return sass({ indented: true });
  if (ext === "less") return less();
  if (ext === "md" || ext === "mdx" || ext === "markdown") return markdown();
  if (ext === "svg") return xml();
  return pluginLanguageFor(file)?.support ?? [];
}
