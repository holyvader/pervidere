import { describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import { markdownPageEntries } from "../src/components/menus/markdownMenu.tsx";
import { docViewMenuEntries } from "../src/lib/docViewMenus.ts";
import { fenceHtml } from "../src/lib/fenceColours.ts";
import { frontMatter } from "../src/lib/frontMatter.ts";
import { imageUrl, linkTarget, markdownModeOf, outlineOf, renderMarkdown, renderPage, slug } from "../src/lib/markdownPreview.ts";
import { anchorsOf, lineOfTop, topOfLine } from "../src/lib/markdownScroll.ts";
import { hasCodeLanguage, isRasterImage, isSvgFile } from "../src/lib/codeFiles.ts";

describe("the Markdown preview", () => {
  test("renders CommonMark, tables, heading anchors; raw HTML shown, never run", () => {
    const html = renderMarkdown("# Getting started!\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n<script>alert(1)</script>\n\n[x](javascript:alert(1))");
    expect(html).toContain('<h1 id="getting-started">Getting started!</h1>');
    expect(html).toContain("<table>");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain('href="javascript:');
    expect(slug("Ünïcode & Co. 2")).toBe("ünïcode--co-2");
  });

  test("IDE-54 comments are left out, other raw HTML stays text", () => {
    const rules = "<!-- BEGIN:nextjs-agent-rules -->\n# Rules\n\nRead the docs.\n<!-- END:nextjs-agent-rules -->\n";
    expect(renderMarkdown(rules)).toBe('<h1 id="rules">Rules</h1>\n<p>Read the docs.</p>\n');
    expect(renderMarkdown("<!-- a\n\n# b\n\nc -->\n\nd")).toBe("<p>d</p>\n");
    expect(renderMarkdown("one <!-- two\nthree --> four")).toBe("<p>one  four</p>\n");
    expect(renderMarkdown("<!-- a --> **b** <!-- c -->\n# d")).toContain("<strong>b</strong>");
    expect(renderMarkdown("<!-- a --> <!-- b -->")).toBe("");
    expect(renderMarkdown("- one\n  <!-- a\n\n  b -->\n- two")).not.toContain("--");
    expect(renderMarkdown("> <!-- a\n> b -->\n> c")).toBe("<blockquote>\n<p>c</p>\n</blockquote>\n");
    expect(renderMarkdown("## Setup <!-- omit in toc -->")).toContain('<h2 id="setup">');
    // never a way in for HTML
    expect(renderMarkdown("<!-- a --><script>alert(1)</script>")).toBe("<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>\n");
    expect(renderMarkdown("<!--><img src=x onerror=alert(1)>-->")).not.toContain("<img");
  });

  test("a comment in code, escaped or never closed shows as written", () => {
    for (const text of ["`<!-- a -->`", "```html\n<!-- a -->\n```", "    <!-- a -->", "\\<!-- a -->"]) expect(renderMarkdown(text)).toContain("&lt;!-- a --&gt;");
    expect(renderMarkdown("<!-- a\n\nb")).toBe("<p>&lt;!-- a</p>\n<p>b</p>\n");
    // (a list item ends the comment that starts in it)
    expect(renderMarkdown("- <!-- a\n\nb -->")).toContain("b --&gt;");
  });

  test("links: a heading, a page outside, a project file relative to the file", () => {
    expect(linkTarget("docs/guide.md", "#setup")).toEqual({ kind: "anchor", id: "setup" });
    expect(linkTarget("docs/guide.md", "https://x.dev")).toEqual({ kind: "external", url: "https://x.dev" });
    expect(linkTarget("docs/guide.md", "../README.md#top")).toEqual({ kind: "file", file: "README.md" });
    expect(linkTarget("docs/guide.md", "./api/a.md")).toEqual({ kind: "file", file: "docs/api/a.md" });
    expect(linkTarget("docs/guide.md", "/src/a.ts")).toEqual({ kind: "file", file: "src/a.ts" });
    expect(linkTarget("README.md", "../../etc/passwd")).toBeUndefined();
    expect(linkTarget("README.md", "file:///etc/passwd")).toBeUndefined();
  });

  test("relative images load from the project (the snapshot's version); others as written", () => {
    const from = { root: "/p", file: "docs/guide.md", sha: "worktree" };
    expect(imageUrl("img/a.png", from)).toBe("/api/code/raw?path=%2Fp&file=docs%2Fimg%2Fa.png");
    expect(imageUrl("../logo.svg", { ...from, sha: "abc" })).toBe("/api/code/raw?path=%2Fp&file=logo.svg&rev=abc");
    expect(imageUrl("https://x.dev/a.png", from)).toBe("https://x.dev/a.png");
    expect(renderMarkdown("![The *logo*](../logo.png)", from)).toContain('<img src="/api/code/raw?path=%2Fp&amp;file=logo.png" alt="The logo">');
  });

  test("Markdown edits; a file with no language stays read only", () => {
    expect(hasCodeLanguage("README.md")).toBe(true);
    expect(hasCodeLanguage("docs/a.mdx")).toBe(true);
    expect(hasCodeLanguage(".gitignore")).toBe(false);
    expect(hasCodeLanguage(".env")).toBe(false);
  });
});

describe("image files in the Code view", () => {
  test("pictures shown as pictures; SVG is text with a picture beside it", () => {
    for (const f of ["a.png", "b.JPG", "c.jpeg", "d.gif", "e.webp", "f.avif", "favicon.ico", "g.bmp"]) expect(isRasterImage(f)).toBe(true);
    expect(isRasterImage("logo.svg")).toBe(false);
    expect(isSvgFile("public/logo.svg")).toBe(true);
    expect(isRasterImage("README.md")).toBe(false);
  });
});

const from = { root: "/p", file: "docs/guide.md", sha: "worktree" };
const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : e.label));

describe("a Markdown file's page", () => {
  test("IDE-78 the --- block is a table's rows, the lines under it keep their numbers", () => {
    const skill = "---\nname: desktop\ndescription: Build, run: or change\n  the app\ntools: [Read, 'Edit']\nuse:\n  - one\n  - two\nnote: >\n  a\n  b\nmeta:\n  title: T\nempty:\n---\n\n# Desktop\n";
    const front = frontMatter(skill)!;
    expect(front.rows).toEqual([
      { key: "name", value: "desktop" },
      { key: "description", value: "Build, run: or change the app" },
      { key: "tools", value: "Read, Edit" },
      { key: "use", value: "one, two" },
      { key: "note", value: "a b" },
      { key: "meta", value: "title: T" },
      { key: "empty", value: "" },
    ]);
    expect(renderMarkdown(front.body, from)).toBe('<h1 data-line="17" id="desktop">Desktop</h1>\n');
    expect(frontMatter("---\r\nname: a\r\n---\r\nb")!.rows).toEqual([{ key: "name", value: "a" }]);
  });

  test("IDE-78 rules around plain text, or never closed, stay Markdown", () => {
    for (const text of ["---\n\nJust text\n\n---\n", "---\nname: a\n", "---\n---\n", "# a\n---\nb: c\n---\n", "---\nSee https://x.dev\n---\n"]) expect(frontMatter(text)).toBeUndefined();
  });

  test("blocks say their line; a code block has its language, Copy and its text escaped", () => {
    const { html } = renderPage("a\n\n```sh\nx < 1\n```\n\n```<b>\ny\n```\n", from);
    expect(html).toContain('<p data-line="1">a</p>');
    expect(html).toContain('<div class="pv-mdprev__code" data-line="3"><div class="pv-mdprev__code-bar"><span>sh</span><button type="button" data-copy-code="">Copy</button></div><pre><code>x &lt; 1\n</code></pre>');
    expect(html).not.toContain("<b>");
  });

  test("code in the editor's colours, never as HTML; an unknown language stays plain", () => {
    (globalThis as { document?: unknown }).document ??= { getElementById: () => ({}) };
    expect(fenceHtml('const a = "<img>";', "ts")).toContain('<span class="pv-hl-string">&quot;&lt;img&gt;&quot;</span>');
    expect(fenceHtml("# hi\necho $A", "bash")).toContain('<span class="pv-hl-comment"># hi</span>');
    expect(fenceHtml("a\n\nb\n", "yaml")!.replace(/<[^>]*>/g, "")).toBe("a\n\nb\n");
    expect(fenceHtml("x", "nope")).toBeUndefined();
  });

  test("On this page: two levels without the title, a repeated heading with its own anchor", () => {
    const { headings, html } = renderPage("# T\n## Setup\n### `a` b\n#### deep\n## Setup\n", from);
    expect(outlineOf(headings)).toEqual([
      { id: "setup", text: "Setup", level: 0 },
      { id: "a-b", text: "a b", level: 1 },
      { id: "setup-1", text: "Setup", level: 0 },
    ]);
    expect(html).toContain('id="setup-1"');
    expect(outlineOf(renderPage("# T\n## One\n", from).headings)).toEqual([]);
    expect(outlineOf(renderPage("# A\n# B\n", from).headings).length).toBe(2);
  });

  test("IDE-79 a line has its place on the page, and the place its line", () => {
    const a = anchorsOf([{ line: 5, top: 95 }, { line: 5, top: 98 }, { line: 3, top: 100 }, { line: 9, top: 300 }], { line: 11, top: 400 });
    expect(a).toEqual([{ line: 1, top: 0 }, { line: 3, top: 100 }, { line: 9, top: 300 }, { line: 11, top: 400 }]);
    expect(topOfLine(a, 6)).toBe(200);
    expect(lineOfTop(a, 200)).toBe(6);
    for (const line of [1, 2.5, 3, 8.25, 11]) expect(lineOfTop(a, topOfLine(a, line))).toBeCloseTo(line);
    expect(topOfLine(a, 99)).toBe(400);
  });
});

describe("a Markdown or SVG file's switch and menus", () => {
  test("IDE-77 Read, Split, Code (the one shown ticked), then the panels; an SVG has Picture", () => {
    const picked: string[] = [];
    const entries = (svg: boolean) => docViewMenuEntries({ svg, shown: "preview", onMode: (m) => picked.push(m), panels: { diagram: false, preview: true }, onPanel: (p) => picked.push(p) });
    expect(labels(entries(false))).toEqual(["Read ✓", "Split", "Code", "|", "Show Diagram", "Hide Live preview"]);
    expect(labels(entries(true)).slice(0, 3)).toEqual(["Picture ✓", "Split", "Code"]);
    for (const e of entries(false)) if (e.type === "item") e.onSelect?.();
    expect(picked).toEqual(["preview", "split", "code", "diagram", "preview"]);
    // before any pick: to read
    expect(markdownModeOf({}, "a.md")).toBe("preview");
    expect(markdownModeOf({ "a.md": "code" }, "a.md")).toBe("code");
  });

  test("the page's menu: the link, the block's source, its code, the file", () => {
    const did: unknown[] = [];
    const act = { open: (f: string) => did.push(f), heading: (id: string) => did.push(id), source: (l: number) => did.push(l) };
    const page = (p: object) => markdownPageEntries({ file: "docs/a.md", text: "x", selected: "", ...p }, act);
    expect(labels(page({})).slice(0, 2)).toEqual(["Copy as Markdown", "|"]);
    const all = page({ href: "b.md", code: "y", line: 4 });
    expect(labels(all).slice(0, 7)).toEqual(["Open file", "Copy path", "|", "Show in the code", "|", "Copy code block", "Copy as Markdown"]);
    expect(labels(page({ href: "#s" })).slice(0, 2)).toEqual(["Go to heading", "Copy link to heading"]);
    for (const e of [all[0]!, all[3]!, page({ href: "#s" })[0]!]) if (e.type === "item") e.onSelect?.();
    expect(did).toEqual(["docs/b.md", 4, "s"]);
  });
});
