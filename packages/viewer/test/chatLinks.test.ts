import { describe, expect, test } from "bun:test";
import { chatSegments, remoteParts, requestMark, requestOfUrl, requestRef, trimUrl } from "../src/lib/chatLinks.ts";

const GH = { url: "git@github.com:acme/shop.git", provider: "github" as const };
const GL = { url: "https://gitlab.acme.dev/team/sub/shop.git", provider: "gitlab" as const };

describe("chat links (AI5)", () => {
  test("bare URLs become links, trailing punctuation stays text", () => {
    expect(chatSegments("See https://example.com/a.")).toEqual([{ text: "See " }, { text: "https://example.com/a", url: "https://example.com/a" }, { text: "." }]);
    expect(chatSegments("(docs: https://x.dev/page), then")).toEqual([{ text: "(docs: " }, { text: "https://x.dev/page", url: "https://x.dev/page" }, { text: "), then" }]);
    expect(chatSegments("Done: http://a.io/x?y=1!")).toEqual([{ text: "Done: " }, { text: "http://a.io/x?y=1", url: "http://a.io/x?y=1" }, { text: "!" }]);
    expect(chatSegments("two https://a.io and https://b.io;")).toEqual([{ text: "two " }, { text: "https://a.io", url: "https://a.io" }, { text: " and " }, { text: "https://b.io", url: "https://b.io" }, { text: ";" }]);
    expect(chatSegments("no links here")).toEqual([{ text: "no links here" }]);
    expect(chatSegments("ftp://a.io and https:// alone")).toEqual([{ text: "ftp://a.io and https:// alone" }]);
  });

  test("trimUrl keeps balanced brackets inside the URL", () => {
    expect(trimUrl("https://en.wikipedia.org/wiki/A_(b)")).toBe("https://en.wikipedia.org/wiki/A_(b)");
    expect(trimUrl("https://en.wikipedia.org/wiki/A_(b))")).toBe("https://en.wikipedia.org/wiki/A_(b)");
    expect(trimUrl("https://a.io/x],")).toBe("https://a.io/x");
    expect(trimUrl("https://a.io/x...")).toBe("https://a.io/x");
    expect(trimUrl("https://a.io/x**")).toBe("https://a.io/x");
  });

  test("a GitLab remote's !N is a request; not inside a word, not with GitHub", () => {
    expect(chatSegments("See !42")).toEqual([{ text: "See !42" }]);
    expect(chatSegments("See #42")).toEqual([{ text: "See #42" }]);
  });

  test("remote URLs in every git form", () => {
    expect(remoteParts("git@github.com:acme/shop.git")).toEqual({ host: "github.com", path: "acme/shop" });
    expect(remoteParts("https://GitHub.com/acme/shop")).toEqual({ host: "github.com", path: "acme/shop" });
    expect(remoteParts("ssh://git@gitlab.acme.dev:2222/team/sub/shop.git")).toEqual({ host: "gitlab.acme.dev", path: "team/sub/shop" });
    expect(remoteParts("/local/path")).toBeUndefined();
    expect(remoteParts(undefined)).toBeUndefined();
  });

  test("PR / MR links of the project's own remote, incl. self-hosted GitLab", () => {
    expect(requestOfUrl("https://github.com/acme/shop/pull/12", GH)).toEqual({ provider: "github", number: 12, url: "https://github.com/acme/shop/pull/12" });
    expect(requestOfUrl("https://github.com/Acme/Shop/pull/12/files", GH)).toMatchObject({ number: 12 });
    expect(requestOfUrl("https://gitlab.acme.dev/team/sub/shop/-/merge_requests/7", GL)).toEqual({ provider: "gitlab", number: 7, url: "https://gitlab.acme.dev/team/sub/shop/-/merge_requests/7" });
    expect(requestOfUrl("https://gitlab.acme.dev/team/sub/shop/-/merge_requests/7/diffs", GL)).toMatchObject({ number: 7 });
    // provider unknown yet: the URL's shape decides
    expect(requestOfUrl("https://gitlab.acme.dev/team/sub/shop/-/merge_requests/7", { url: GL.url })).toMatchObject({ provider: "gitlab" });
  });

  test("other links are not requests: another repo, another host, an issue, the other provider, no remote", () => {
    expect(requestOfUrl("https://github.com/acme/other/pull/12", GH)).toBeUndefined();
    expect(requestOfUrl("https://github.com/acme/shop/issues/12", GH)).toBeUndefined();
    expect(requestOfUrl("https://evil.com/acme/shop/pull/12", GH)).toBeUndefined();
    expect(requestOfUrl("https://github.com/acme/shop/-/merge_requests/3", GH)).toBeUndefined();
    expect(requestOfUrl("https://gitlab.acme.dev/team/sub/shop/pull/3", GL)).toBeUndefined();
    expect(requestOfUrl("https://github.com/acme/shop/pull/12", undefined)).toBeUndefined();
    expect(requestOfUrl("not a url", GH)).toBeUndefined();
  });

  test("ref and mark", () => {
    expect(requestRef({ provider: "github", number: 3 })).toBe("refs/pull/3/head");
    expect(requestRef({ provider: "gitlab", number: 3 })).toBe("refs/merge-requests/3/head");
    expect(requestMark({ provider: "github", number: 3 })).toBe("#3");
    expect(requestMark({ provider: "gitlab", number: 3 })).toBe("!3");
  });
});

describe("a chat link's right-click menu", () => {
  test("a web link: Open in browser │ Copy link", async () => {
    const { chatLinkMenu } = await import("../src/components/agent/chatLinkMenu.tsx");
    const labels = (es: ReturnType<typeof chatLinkMenu>) => es.map((e) => (e.type === "separator" ? "|" : e.type === "label" ? `#${String(e.label)}` : String(e.label)));
    expect(labels(chatLinkMenu("https://example.com/a"))).toEqual(["Open in browser", "|", "Copy link"]);
  });
  test("a request of the remote: Open in Compare · Open in browser │ Copy link · Copy number │ Ask Claude", async () => {
    const { chatLinkMenu } = await import("../src/components/agent/chatLinkMenu.tsx");
    const r = requestOfUrl("https://gitlab.acme.dev/team/sub/shop/-/merge_requests/7", GL)!;
    const es = chatLinkMenu(r.url, r);
    expect(es.map((e) => (e.type === "separator" ? "|" : String((e as { label: unknown }).label)))).toEqual(["Open !7 in Compare", "Open in browser", "|", "Copy link", "Copy number", "|", "Ask Claude about this merge request"]);
  });
  test("IDE-100 a claude.ai design: Open in its own window · Open in browser │ Copy link │ Build this with Claude", async () => {
    const { chatLinkMenu } = await import("../src/components/agent/chatLinkMenu.tsx");
    const es = chatLinkMenu("https://claude.ai/artifact/W811Jbk5oEZNTxXqzwkcnN#artboard-Main");
    expect(es.map((e) => (e.type === "separator" ? "|" : String((e as { label: unknown }).label)))).toEqual(["Open in its own window", "Open in browser", "|", "Copy link", "|", "Build this with Claude"]);
  });
});
