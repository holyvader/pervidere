import MarkdownIt from "markdown-it";
import { create } from "zustand";
import { markdownComments, withoutComments } from "./markdownComments.ts";

/**
 * Markdown and SVG files in the Code view: the source, the rendered preview, or both side by side
 * (IntelliJ's and VS Code's Markdown editor), picked per file. The preview is the text as typed.
 */
export type MarkdownMode = "code" | "split" | "preview";

export const useMarkdownMode = create<{ byFile: Record<string, MarkdownMode> }>(() => ({ byFile: {} }));

/** The last pick, for the next Markdown file opened. */
const LAST_KEY = "pervidere.markdownMode";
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
 * as written, never run (the preview lives inside the IDE, next to its API), except comments, which are
 * left out (lib/markdownComments.ts). Headings get GitHub's
 * anchors, so `#section` links work.
 */
const md = new MarkdownIt({ html: false, linkify: true }).use(markdownComments);
md.renderer.rules.heading_open = (tokens, i, opts, _env, self) => {
  const inline = tokens[i + 1];
  if (inline?.type === "inline") tokens[i]!.attrSet("id", slug(withoutComments(inline.content)));
  return self.renderToken(tokens, i, opts);
};

/** Where the file is, for its relative images: the project root, the file, the version (a commit sha, or "worktree"). */
export interface MarkdownSource {
  root: string;
  file: string;
  sha: string;
}

/** A project image's bytes from the server (`/api/code/raw`), of the snapshot's version. */
export function rawFileUrl(root: string, file: string, sha: string): string {
  const rev = sha === "worktree" ? "" : `&rev=${encodeURIComponent(sha)}`;
  return `/api/code/raw?path=${encodeURIComponent(root)}&file=${encodeURIComponent(file)}${rev}`;
}

/** A relative image's URL: the project file's bytes from the server (`/api/code/raw`); others as written. */
export function imageUrl(src: string, from: MarkdownSource): string {
  const to = linkTarget(from.file, src);
  return to?.kind === "file" ? rawFileUrl(from.root, to.file, from.sha) : src;
}

md.renderer.rules.image = (tokens, i, opts, env, self) => {
  const token = tokens[i]!;
  const src = token.attrGet("src");
  const from = (env as { from?: MarkdownSource } | undefined)?.from;
  if (typeof src === "string" && src && from) token.attrSet("src", imageUrl(src, from));
  // (the alt text: the image's own text, as markdown-it's default renderer gives it)
  token.attrSet("alt", self.renderInlineAsText(token.children ?? [], opts, env));
  return self.renderToken(tokens, i, opts);
};

/** The file's text as HTML; `from`: where it is, so its relative images load. */
export const renderMarkdown = (text: string, from?: MarkdownSource) => md.render(text, { from });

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
