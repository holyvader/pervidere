import { angular } from "@codemirror/lang-angular";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { less } from "@codemirror/lang-less";
import { markdown } from "@codemirror/lang-markdown";
import { vue } from "@codemirror/lang-vue";
import { xml } from "@codemirror/lang-xml";
import { yamlLanguage } from "@codemirror/lang-yaml";
import { sass } from "@codemirror/lang-sass";
import { HighlightStyle, LanguageSupport } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { svelte } from "@replit/codemirror-lang-svelte";
import { styleTags, tagHighlighter, tags as t } from "@lezer/highlight";
import { pluginLanguageFor } from "./pluginLanguages.ts";

/*
 * The editor's code colours and languages, shared by the editor (codeMirror.ts) and the settings'
 * previews (codePreview.ts). Each colour is the language's editor theme's (`--pv-ed-*`, set by
 * lib/editorThemes.ts on the editor's ground), else the app theme's `syntax.*` token.
 */

/** A colour: the language's own pick, else its editor theme's, else the app theme's token. */
const col = (...chain: string[]) => chain.reduceRight((inner, v) => (v.startsWith("--") ? `var(${v}, ${inner})` : v), "inherit");
const syn = (token: string) => `--chakra-colors-syntax-${token}`;
/** Weight and slant a language may set per token (`--pv-ed-<token>-weight / -style`). */
const face = (token: string, weight = "normal", style = "normal") => ({ fontWeight: `var(--pv-ed-${token}-weight, ${weight})`, fontStyle: `var(--pv-ed-${token}-style, ${style})` });

/**
 * The tag groups, one per code colour (lib/editorThemes.ts's EDITOR_TOKENS), with their style.
 * Each colour is the language's own pick (`--pv-ed-<token>`), else the app theme's `syntax.*`
 * token (every theme has all of them: appThemes.ts `codeColors` derives the ones it doesn't set);
 * variables keep the text colour unless a language picks one.
 */
const GROUPS = [
  { name: "keyword", tags: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword, t.definitionKeyword, t.modifier], style: { color: col("--pv-ed-keyword", syn("keyword")), ...face("keyword") } },
  { name: "constant", tags: [t.self, t.null, t.bool, t.atom], style: { color: col("--pv-ed-constant", syn("constant")), ...face("constant") } },
  { name: "type", tags: [t.typeName, t.className, t.namespace, t.tagName, t.standard(t.tagName)], style: { color: col("--pv-ed-type", syn("type")), ...face("type") } },
  { name: "function", tags: [t.function(t.variableName), t.function(t.propertyName), t.function(t.definition(t.variableName))], style: { color: col("--pv-ed-function", syn("function")), ...face("function", "500") } },
  { name: "variable", tags: [t.variableName, t.definition(t.variableName)], style: { color: col("--pv-ed-variable", "--pv-ed-fg"), ...face("variable") } },
  { name: "property", tags: [t.propertyName, t.attributeName, t.definition(t.propertyName), t.labelName], style: { color: col("--pv-ed-property", syn("property")), ...face("property") } },
  { name: "string", tags: [t.string, t.special(t.string), t.regexp, t.escape, t.attributeValue, t.character], style: { color: col("--pv-ed-string", "--pv-ed-literal", syn("literal")), ...face("string") } },
  { name: "number", tags: [t.number, t.unit, t.color], style: { color: col("--pv-ed-number", syn("number")), ...face("number") } },
  // = => + - || && ! === ?? (the member dot stays punctuation)
  { name: "operator", tags: [t.operator, t.function(t.punctuation)], style: { color: col("--pv-ed-operator", syn("operator")), ...face("operator") } },
  { name: "punct", tags: [t.punctuation, t.bracket, t.separator, t.angleBracket, t.derefOperator], style: { color: col("--pv-ed-punct", syn("punct")), ...face("punct") } },
  { name: "comment", tags: [t.comment, t.lineComment, t.blockComment, t.docComment], style: { color: col("--pv-ed-comment", syn("comment")), ...face("comment", "normal", "italic") } },
  { name: "invalid", tags: [t.invalid], style: { color: "var(--chakra-colors-diff-removed-fg)" } },
  // Markdown: headings in the keywords' colour, bold; emphasis as written; links and code as literals; quotes as comments
  { name: "heading", tags: [t.heading, t.heading1, t.heading2, t.heading3, t.heading4, t.heading5, t.heading6], style: { color: col("--pv-ed-keyword", syn("keyword")), fontWeight: "700" } },
  { name: "strong", tags: [t.strong], style: { fontWeight: "700" } },
  { name: "emphasis", tags: [t.emphasis], style: { fontStyle: "italic" } },
  { name: "strike", tags: [t.strikethrough], style: { textDecoration: "line-through" } },
  { name: "link", tags: [t.link, t.url], style: { color: col("--pv-ed-string", "--pv-ed-literal", syn("literal")), textDecoration: "underline" } },
  { name: "code", tags: [t.monospace], style: { color: col("--pv-ed-number", syn("number")) } },
  { name: "quote", tags: [t.quote, t.contentSeparator], style: { color: col("--pv-ed-comment", syn("comment")) } },
];

/**
 * What the tags can't tell, drawn over them as `pv-sx-*` marks (lib/codeStructure.ts finds them in
 * the syntax tree; the checker adds its own, codeMirror.ts `semanticField`): a function or method's
 * own name where it's defined (bold), parameters (italic, their colour), type parameters (italic)
 * and module-level variables (their colour), and keys written in quotes (a property's). `!important`: a mark may sit inside or around the
 * tag's span, and wins either way.
 */
export const STRUCTURE_CLASSES = {
  def: `color: ${col("--pv-ed-function", syn("function"))} !important; font-weight: var(--pv-ed-function-weight, 700) !important;`,
  param: `color: ${col("--pv-ed-parameter", syn("parameter"))} !important; font-style: var(--pv-ed-parameter-style, italic) !important; font-weight: var(--pv-ed-parameter-weight, normal);`,
  tparam: "font-style: italic !important;",
  key: `color: ${col("--pv-ed-property", syn("property"))} !important; font-weight: var(--pv-ed-property-weight, normal) !important; font-style: var(--pv-ed-property-style, normal) !important;`,
  global: `color: ${col("--pv-ed-global", syn("global"))} !important; font-style: var(--pv-ed-global-style, normal); font-weight: var(--pv-ed-global-weight, normal);`,
} as const;
export type StructureKind = keyof typeof STRUCTURE_CLASSES;

/** Their CSS: on the mark and on any tag span inside it. */
export const structureCss = Object.entries(STRUCTURE_CLASSES)
  .map(([k, v]) => `.pv-sx-${k}, .pv-sx-${k} span { ${v} }`)
  .join("\n");

/** The editor's code colours. */
export const highlight = HighlightStyle.define(GROUPS.map((g) => ({ tag: g.tags, ...g.style })));

/** The same colours as plain classes (`pv-hl-<group>`), for static previews… */
export const highlightClasses = tagHighlighter(GROUPS.flatMap((g) => g.tags.map((tag) => ({ tag, class: `pv-hl-${g.name}` }))));

const kebab = (k: string) => k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
/** …and the CSS that styles them (codePreview.ts adds it to the page once). */
export const highlightClassesCss = `${GROUPS.map((g) => `.pv-hl-${g.name} { ${Object.entries(g.style).map(([k, v]) => `${kebab(k)}: ${v};`).join(" ")} }`).join("\n")}\n${structureCss}`;

/** Adds that CSS to the page, once. */
export function addHighlightCss() {
  if (document.getElementById("pv-hl-classes")) return;
  const style = document.createElement("style");
  style.id = "pv-hl-classes";
  style.textContent = highlightClassesCss;
  document.head.appendChild(style);
}

/** YAML, its plain and block text coloured as the strings they are, and `---` as punctuation (the parser gives them no colour). */
const yaml = yamlLanguage.configure({ props: [styleTags({ "Literal BlockLiteralContent": t.string, "DirectiveEnd DocEnd": t.separator })] });

/** The language of a file by its extension: TypeScript / JavaScript (JSX where it can be), JSON, YAML, CSS, SCSS / Sass, LESS, else a plugin's. */
export function language(file: string): LanguageSupport | Extension {
  const ext = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
  if (ext === "ts" || ext === "mts" || ext === "cts") return javascript({ typescript: true });
  if (ext === "tsx") return javascript({ typescript: true, jsx: true });
  if (ext === "js" || ext === "mjs" || ext === "cjs" || ext === "jsx") return javascript({ jsx: true });
  if (ext === "json" || ext === "jsonc") return json();
  if (ext === "yaml" || ext === "yml") return new LanguageSupport(yaml);
  if (ext === "css") return css();
  if (ext === "scss") return sass();
  if (ext === "sass") return sass({ indented: true });
  if (ext === "less") return less();
  if (ext === "md" || ext === "mdx" || ext === "markdown") return markdown();
  if (ext === "svg") return xml();
  // (a template's bindings and blocks are Angular's; a plain page reads the same)
  if (ext === "vue") return vue();
  if (ext === "svelte") return svelte();
  if (ext === "html" || ext === "htm") return angular({ base: html() });
  return pluginLanguageFor(file)?.support ?? [];
}
