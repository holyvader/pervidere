import MarkdownIt from "markdown-it";
import { create } from "zustand";

/**
 * Markdown files in the Code view: the source, the rendered preview, or both side by side
 * (IntelliJ's and VS Code's Markdown editor), picked per file. The preview is the text as typed.
 */
export type MarkdownMode = "code" | "split" | "preview";

export const useMarkdownMode = create<{ byFile: Record<string, MarkdownMode> }>(() => ({ byFile: {} }));

/** The last pick, for the next Markdown file opened. */
const LAST_KEY = "rae.markdownMode";
const lastMode = (): MarkdownMode => {
  try {
    const v = localStorage.getItem(LAST_KEY);
    return v === "code" || v === "preview" || v === "split" ? v : "split";
  } catch {
    return "split";
  }
};

export const markdownModeOf = (byFile: Record<string, MarkdownMode>, file: string): MarkdownMode => byFile[file] ?? lastMode();

export function setMarkdownMode(file: string, mode: MarkdownMode) {
  useMarkdownMode.setState((s) => ({ byFile: { ...s.byFile, [file]: mode } }));
  try {
    localStorage.setItem(LAST_KEY, mode);
  } catch {
    // (no storage: the pick lasts this session)
  }
}

/** A heading's anchor, as GitHub makes it: lower case, spaces to `-`, punctuation dropped. */
export const slug = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");

/**
 * The renderer: CommonMark + tables and strikethrough, links found in the text; raw HTML is shown
 * as written, never run (the preview lives inside the IDE, next to its API). Headings get GitHub's
 * anchors, so `#section` links work.
 */
const md = new MarkdownIt({ html: false, linkify: true });
md.renderer.rules.heading_open = (tokens, i, opts, _env, self) => {
  const inline = tokens[i + 1];
  if (inline?.type === "inline") tokens[i]!.attrSet("id", slug(inline.content));
  return self.renderToken(tokens, i, opts);
};

export const renderMarkdown = (text: string) => md.render(text);

/**
 * Where a link in a Markdown file goes: a heading in it (`#x`), a page outside (http, mailto), or
 * another project file (relative to the file, `docs/a.md#x` → `docs/a.md`). Undefined: nowhere (a
 * path climbing out of the project).
 */
export function linkTarget(file: string, href: string): { kind: "anchor"; id: string } | { kind: "external"; url: string } | { kind: "file"; file: string } | undefined {
  if (href.startsWith("#")) return { kind: "anchor", id: decodeURIComponent(href.slice(1)) };
  if (/^(?:https?:|mailto:)/i.test(href)) return { kind: "external", url: href };
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("//")) return undefined;
  const path = decodeURIComponent(href.replace(/[?#].*$/, ""));
  if (!path) return undefined;
  const parts = path.startsWith("/") ? [] : file.split("/").slice(0, -1);
  for (const seg of path.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (!parts.length) return undefined;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.length ? { kind: "file", file: parts.join("/") } : undefined;
}
