import { LanguageSupport, StreamLanguage } from "@codemirror/language";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { highlightCode } from "@lezer/highlight";
import { addHighlightCss, highlightClasses, language } from "./codeHighlight.ts";

/*
 * The code blocks of a Markdown page in the editor's colours, as HTML. Loaded on demand with the
 * editor's languages (MarkdownPreview.tsx).
 */

/** What a block is called, by the extension the editor knows it by. */
const EXT: Record<string, string> = { typescript: "ts", javascript: "js", node: "js", yml: "yaml", markdown: "md", xml: "svg" };
const SHELL = new Set(["sh", "bash", "zsh", "shell", "console", "shell-session"]);
const shellSupport = new LanguageSupport(StreamLanguage.define(shell));
/** Longer blocks stay plain: they are drawn again as you type. */
const LONGEST = 40_000;

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The code as HTML (escaped), its runs in `pv-hl-*` spans; undefined for a language the editor doesn't know. */
export function fenceHtml(code: string, lang: string): string | undefined {
  if (!lang || code.length > LONGEST) return undefined;
  const name = lang.toLowerCase();
  const support = SHELL.has(name) ? shellSupport : language(`code.${EXT[name] ?? name}`);
  if (!(support instanceof LanguageSupport)) return undefined;
  addHighlightCss();
  let out = "";
  highlightCode(code, support.language.parser.parse(code), highlightClasses, (text, cls) => void (out += cls ? `<span class="${cls}">${escapeHtml(text)}</span>` : escapeHtml(text)), () => void (out += "\n"));
  return out;
}
