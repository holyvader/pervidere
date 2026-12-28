import { describe, expect, test } from "bun:test";
import { imageUrl, linkTarget, renderMarkdown, slug } from "../src/lib/markdownPreview.ts";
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
    expect(hasCodeLanguage("docker-compose.yml")).toBe(false);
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
