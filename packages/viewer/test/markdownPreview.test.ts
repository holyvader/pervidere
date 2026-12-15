import { describe, expect, test } from "bun:test";
import { imageUrl, linkTarget, renderMarkdown, slug } from "../src/lib/markdownPreview.ts";
import { hasCodeLanguage } from "../src/lib/codeFiles.ts";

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
