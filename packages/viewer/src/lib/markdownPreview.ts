import MarkdownIt from "markdown-it";
import { create } from "zustand";
import { markdownComments, withoutComments } from "./markdownComments.ts";

/**
 * Markdown and SVG files: Read (an SVG's Picture), Split, Code, the one switch on their path row
 * (DocViewSwitch.tsx; Bart, 2026-12-29), picked per file. The page is the text as typed.
 */
export type MarkdownMode = "code" | "split" | "preview";

export const useMarkdownMode = create<{ byFile: Record<string, MarkdownMode> }>(() => ({ byFile: {} }));

/** The last pick, for the next Markdown file opened; before any pick, the page to read. */
const LAST_KEY = "pervidere.markdownMode";
const lastMode = (): MarkdownMode => {
  try {
    const v = localStorage.getItem(LAST_KEY);
    return v === "code" || v === "preview" || v === "split" ? v : "preview";
  } catch {
    return "preview";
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
  const id = tokens[i]!.meta?.id as string | undefined;
  if (id !== undefined) tokens[i]!.attrSet("id", id);
  return self.renderToken(tokens, i, opts);
};
// the anchors, a title met again numbered as GitHub does (`setup`, `setup-1`)
md.core.ruler.push("heading_ids", (state) => {
  const seen = new Map<string, number>();
  state.tokens.forEach((t, i) => {
    const inline = state.tokens[i + 1];
    if (t.type !== "heading_open" || inline?.type !== "inline") return;
    const id = slug(withoutComments(inline.content));
    const n = seen.get(id) ?? 0;
    seen.set(id, n + 1);
    t.meta = { id: n ? `${id}-${n}` : id };
  });
});

/** A code block's text as HTML in the editor's colours (lib/fenceColours.ts, loaded on demand); undefined: plain. */
export type PaintCode = (code: string, lang: string) => string | undefined;
interface Env extends Record<PropertyKey, unknown> {
  from?: MarkdownSource;
  paint?: PaintCode;
}

const escapeHtml = md.utils.escapeHtml;
// a code block of a page: its language and Copy over it, the code in the editor's colours
const plainFence = md.renderer.rules.fence!;
md.renderer.rules.fence = (tokens, i, opts, env, self) => {
  const { from, paint } = (env ?? {}) as Env;
  if (!from) return plainFence(tokens, i, opts, env, self);
  const t = tokens[i]!;
  const lang = md.utils.unescapeAll(t.info).trim().split(/\s+/)[0] ?? "";
  const line = t.attrGet("data-line");
  return `<div class="pv-mdprev__code"${line ? ` data-line="${line}"` : ""}><div class="pv-mdprev__code-bar"><span>${escapeHtml(lang || "text")}</span><button type="button" data-copy-code="">Copy</button></div><pre><code>${paint?.(t.content, lang) ?? escapeHtml(t.content)}</code></pre></div>\n`;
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

export interface Heading {
  id: string;
  text: string;
  level: number;
}

/**
 * The file's text as HTML; `from`: where it is, so its relative images load, its blocks say the line they
 * start on (`data-line`, from 1) and its code blocks have their bar.
 */
export const renderMarkdown = (text: string, from?: MarkdownSource) => renderPage(text, from).html;

/** The same, with the page's headings; `paint` colours its code. */
export function renderPage(text: string, from?: MarkdownSource, paint?: PaintCode): { html: string; headings: Heading[] } {
  const env: Env = { from, paint };
  const tokens = md.parse(text, env);
  const headings: Heading[] = [];
  tokens.forEach((t, i) => {
    if (from && t.map && t.nesting >= 0 && t.type !== "inline") t.attrSet("data-line", String(t.map[0] + 1));
    if (t.type === "heading_open") headings.push({ id: String(t.meta?.id ?? ""), text: md.renderer.renderInlineAsText(tokens[i + 1]?.children ?? [], md.options, env).trim(), level: Number(t.tag.slice(1)) });
  });
  return { html: md.renderer.render(tokens, md.options, env), headings };
}

/** The headings "On this page" lists: two levels, the title (a first heading alone on its level) left out; none when there are fewer than two. */
export function outlineOf(headings: Heading[]): Heading[] {
  const top = Math.min(...headings.map((h) => h.level));
  const title = headings[0]?.level === top && headings.filter((h) => h.level === top).length === 1;
  const rest = (title ? headings.slice(1) : headings).filter((h) => h.id && h.text);
  const first = Math.min(...rest.map((h) => h.level));
  const out = rest.filter((h) => h.level <= first + 1).map((h) => ({ ...h, level: h.level - first }));
  return out.length > 1 ? out : [];
}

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
