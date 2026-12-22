import { webUrl } from "@pervidere/schema/plugins";
import MarkdownIt from "markdown-it";

/*
 * Markdown from a plugin (design §15 "Markdown in plugin mode"): the preview's options (`html: false`,
 * linkify: raw HTML stays text), plus two rules. Images never load: each becomes a placeholder
 * "Image: <alt>" (a link to the image). Every http(s) link opens in the browser (Bart 2026-12-15: the
 * content of Jira / Linear is trusted); any other link (mailto:, file:, a user name in it) is plain text
 * followed by its URL, never clickable. A link to `mention:<id>` is an @mention (Bart 2026-12-16): a
 * highlighted name, never a link; `mention:you` is a mention of the signed-in person. Unit-tested in
 * test/pluginViews.test.ts.
 */

const md = new MarkdownIt({ html: false, linkify: true });
const esc = md.utils.escapeHtml;

md.renderer.rules.image = (tokens, i, _opts, env) => {
  const t = tokens[i]!;
  const alt = t.children?.map((c) => c.content).join("") || t.content;
  const label = esc(alt ? `Image: ${alt}` : "Image");
  const url = webUrl(t.attrGet("src"));
  // a picture on the plugin's own site is shown, loaded through the app (Bart 2026-12-15); a click previews it
  const src = url ? (env as Env | undefined)?.media?.(url) : undefined;
  if (url && src) return `<button type="button" class="pv-pmd__pic" data-plugin-media="${esc(url)}" data-name="${esc(alt || "Image")}" title="${esc(alt || "Image")}"><img src="${esc(src)}" alt="${esc(alt)}" loading="lazy" decoding="async"></button>`;
  return url ? `<a class="pv-pmd__img" href="${esc(url)}" data-plugin-link="" title="${esc(url)}">${label}</a>` : `<span class="pv-pmd__img">${label}</span>`;
};

md.core.ruler.push("plugin_links", (state) => {
  for (const block of state.tokens) {
    if (block.type !== "inline" || !block.children) continue;
    const kids = block.children;
    const open: { blocked: boolean; href: string; mention?: boolean }[] = [];
    for (let i = 0; i < kids.length; i++) {
      const t = kids[i]!;
      if (t.type === "link_open" && MENTION.test(String(t.attrGet("href") ?? ""))) {
        // an @mention: a highlighted name (the text between is the name), not a link
        open.push({ blocked: false, href: "", mention: true });
        t.type = "plugin_mention_open";
        t.meta = { you: String(t.attrGet("href")) === "mention:you" };
        continue;
      }
      if (t.type === "link_open") {
        const href = String(t.attrGet("href") ?? "");
        const url = webUrl(href);
        open.push({ blocked: !url, href });
        if (url) {
          t.attrSet("href", url);
          t.attrSet("data-plugin-link", "");
          t.attrSet("title", url);
        } else {
          t.type = "plugin_text";
          t.tag = "";
          t.content = "";
        }
      } else if (t.type === "link_close") {
        const o = open.pop();
        if (o?.mention) {
          t.type = "plugin_mention_close";
          continue;
        }
        if (o?.blocked) {
          const prev = kids[i - 1];
          // a bare URL (linkify) already shows itself
          const shown = prev?.type === "text" && (prev.content === o.href || o.href.endsWith(prev.content));
          t.type = "plugin_url";
          t.tag = "";
          t.content = shown ? "" : o.href;
        }
      }
    }
  }
});
md.renderer.rules.plugin_text = () => "";
md.renderer.rules.plugin_mention_open = (tokens, i) => {
  const you = !!tokens[i]!.meta?.you;
  // focusable, so ⇧F10 / the Menu key open its menu (lib/menuKey.ts)
  return `<span class="pv-pmd__mention" data-mention=""${you ? ' data-you=""' : ""} tabindex="0" data-menu=""${you ? ' title="Mentions you"' : ""}>`;
};
md.renderer.rules.plugin_mention_close = () => "</span>";
md.renderer.rules.plugin_url = (tokens, i) => {
  const href = tokens[i]!.content;
  return href ? ` <span class="pv-pmd__url">${esc(href)}</span>` : "";
};

/** `mention:you` (you) or `mention:<id>` (someone else): ids are letters, digits and `:_.-`. */
const MENTION = /^mention:[A-Za-z0-9:_.-]{1,128}$/;

/** How many times `text` (a plugin's markdown) mentions you. */
export function mentionsOfYou(text: string): number {
  let n = 0;
  for (const block of md.parse(text, {})) for (const t of block.children ?? []) if (t.type === "plugin_mention_open" && t.meta?.you) n++;
  return n;
}

type Env = { links: readonly string[]; media?: (url: string) => string | undefined };
/**
 * A plugin's markdown as HTML; its web links open in the browser. Pictures load only when `media` gives
 * an address for them (the app's own, for the plugin's sites); everything else loads nothing.
 */
export const renderPluginMarkdown = (text: string, links: readonly string[], media?: (url: string) => string | undefined) => md.render(text, { links, media } satisfies Env);
