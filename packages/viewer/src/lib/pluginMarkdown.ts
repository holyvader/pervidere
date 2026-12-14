import { allowedUrl } from "@rae/schema/plugins";
import MarkdownIt from "markdown-it";

/*
 * Markdown from a plugin (design §15 "Markdown in plugin mode"): the preview's options (`html: false`,
 * linkify: raw HTML stays text), plus two rules. Images never load: each becomes a placeholder
 * "Image: <alt>" (a link to the image when its host passes the plugin's link rule). Links open in the
 * browser only when their host is in the plugin's `links` / `network.hosts` (A1); any other link is
 * plain text followed by its URL, never clickable. Unit-tested in test/pluginMarkdown.test.ts.
 */

const md = new MarkdownIt({ html: false, linkify: true });
const esc = md.utils.escapeHtml;

md.renderer.rules.image = (tokens, i, _opts, env) => {
  const t = tokens[i]!;
  const alt = t.children?.map((c) => c.content).join("") || t.content;
  const label = esc(alt ? `Image: ${alt}` : "Image");
  const url = allowedUrl(t.attrGet("src"), (env as { links?: readonly string[] } | undefined)?.links ?? []);
  return url ? `<a class="rae-pmd__img" href="${esc(url)}" data-plugin-link="" title="${esc(url)}">${label}</a>` : `<span class="rae-pmd__img">${label}</span>`;
};

md.core.ruler.push("plugin_links", (state) => {
  const links = (state.env as { links: readonly string[] }).links ?? [];
  for (const block of state.tokens) {
    if (block.type !== "inline" || !block.children) continue;
    const kids = block.children;
    const open: { blocked: boolean; href: string }[] = [];
    for (let i = 0; i < kids.length; i++) {
      const t = kids[i]!;
      if (t.type === "link_open") {
        const href = String(t.attrGet("href") ?? "");
        const url = allowedUrl(href, links);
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
md.renderer.rules.plugin_url = (tokens, i) => {
  const href = tokens[i]!.content;
  return href ? ` <span class="rae-pmd__url">${esc(href)}</span>` : "";
};

/** A plugin's markdown as HTML that loads nothing and links only to the plugin's own sites. */
export const renderPluginMarkdown = (text: string, links: readonly string[]) => md.render(text, { links });
