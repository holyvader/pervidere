import { describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { CloneHost, CloneRepo } from "@pervidere/schema";
import { cloneUrlOf, folderNameOf, updatedLabel, visibleRepos } from "../src/lib/cloneRepo.ts";
import { cloneAreaMenuEntries, hostMenuEntries, repoMenuEntries } from "../src/components/clone/cloneMenus.tsx";
import { areaMenuEntries, noProjectMenuEntries } from "../src/components/projects/projectsMenus.tsx";

/* Clone repository… (G2): the dialog's pure parts and its right-click menus. */

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
const sub = (es: MenuEntry[], value: string) => {
  const e = es.find((x) => "value" in x && x.value === value);
  return e?.type === "submenu" ? e.entries : [];
};
const noop = () => {};

const repo = (over: Partial<CloneRepo>): CloneRepo => ({ host: "github.com", provider: "github", name: "web", fullPath: "acme/web", visibility: "private", httpsUrl: "https://github.com/acme/web.git", sshUrl: "git@github.com:acme/web.git", webUrl: "https://github.com/acme/web", ...over });
const REPOS = [repo({}), repo({ host: "git.corp.test", provider: "gitlab", name: "demo", fullPath: "qt/ca/demo", description: "Payments service", httpsUrl: "https://git.corp.test/qt/ca/demo.git", sshUrl: "git@git.corp.test:qt/ca/demo.git", webUrl: undefined })];
const HOSTS: CloneHost[] = [
  { host: "github.com", provider: "github", tool: "gh", state: "ok", protocol: "https" },
  { host: "git.corp.test", provider: "gitlab", tool: "glab", state: "ok", protocol: "ssh" },
  { host: "ghe.old.test", provider: "github", tool: "gh", state: "signed-out", protocol: "https", error: "Sign in: run `gh auth login --hostname ghe.old.test`" },
];

describe("the dialog's helpers", () => {
  test("filter by host and words", () => {
    expect(visibleRepos(REPOS, "all", "").length).toBe(2);
    expect(visibleRepos(REPOS, "git.corp.test", "").map((r) => r.name)).toEqual(["demo"]);
    expect(visibleRepos(REPOS, "all", "payments ca").map((r) => r.name)).toEqual(["demo"]);
    expect(visibleRepos(REPOS, "github.com", "payments")).toEqual([]);
  });
  test("the host CLI's protocol picks the URL; a choice wins", () => {
    expect(cloneUrlOf(REPOS[0]!, HOSTS)).toBe("https://github.com/acme/web.git");
    expect(cloneUrlOf(REPOS[1]!, HOSTS)).toBe("git@git.corp.test:qt/ca/demo.git");
    expect(cloneUrlOf(REPOS[1]!, HOSTS, "https")).toBe("https://git.corp.test/qt/ca/demo.git");
    expect(cloneUrlOf(repo({ sshUrl: undefined }), HOSTS, "ssh")).toBe("https://github.com/acme/web.git");
  });
  test("folder names and dates", () => {
    expect(folderNameOf("git@github.com:acme/web.git")).toBe("web");
    expect(folderNameOf("https://h/a/b/")).toBe("b");
    const now = Date.parse("2026-12-21T12:00:00Z");
    expect(updatedLabel("2026-12-21T08:00:00Z", now)).toBe("updated today");
    expect(updatedLabel("2026-12-18T08:00:00Z", now)).toBe("updated 3 days ago");
    expect(updatedLabel("2025-01-01T00:00:00Z", now)).toBe("updated 2025-01-01");
    expect(updatedLabel(undefined, now)).toBe("");
  });
});

describe("menus", () => {
  test("a repository row: open on host · clone · copy", () => {
    const es = repoMenuEntries(REPOS[0]!, { clone: noop, openOnHost: noop, cloneWith: { label: "Clone with SSH", run: noop } });
    expect(labels(es)).toEqual(["Open on github.com", "|", "Clone web", "Clone with SSH", "|", "Copy"]);
    expect(labels(sub(es, "copy"))).toEqual(["HTTPS clone URL", "SSH clone URL", "Path", "Page link"]);
    // no page, no SSH: those entries go
    const bare = repoMenuEntries(repo({ webUrl: undefined, sshUrl: undefined }), { clone: noop, openOnHost: noop });
    expect(labels(bare)).toEqual(["Clone web", "|", "Copy"]);
    expect(labels(sub(bare, "copy"))).toEqual(["HTTPS clone URL", "Path"]);
  });
  test("a host chip", () => {
    const a = { showOnly: noop, showAll: noop, refresh: noop, openOnHost: noop };
    expect(labels(hostMenuEntries(HOSTS[0], "all", a))).toEqual(["Open github.com", "|", "Show only github.com", "Show all hosts", "Read the lists again", "|", "Copy host name"]);
    expect(labels(hostMenuEntries(HOSTS[2], "all", a)).at(-1)).toBe("Copy \u201cgh auth login --hostname ghe.old.test\u201d");
    expect(labels(hostMenuEntries(undefined, "all", a))).toEqual(["Show all hosts", "|", "Read the lists again"]);
  });
  test("the dialog's area", () => {
    const a = { refresh: noop, pasteUrl: noop, pickList: noop, browse: noop };
    expect(labels(cloneAreaMenuEntries("list", { ...a, clone: noop, destination: "/home/b/Projects/web" }))).toEqual(["Clone", "Paste a URL instead", "Choose folder…", "Read the lists again", "|", "Copy destination path"]);
    expect(labels(cloneAreaMenuEntries("url", a))).toEqual(["Pick from my repositories", "Choose folder…", "Read the lists again"]);
  });
  test("the Projects panel and the no-project page offer Clone repository…", () => {
    expect(labels(areaMenuEntries({ openFolder: noop, cloneRepo: noop, refresh: noop, collapseAll: noop, expandAll: noop, askProgress: noop }, "all")).slice(0, 2)).toEqual(["Open folder…", "Clone repository…"]);
    expect(labels(noProjectMenuEntries({ openFolder: noop, cloneRepo: noop, showProjects: noop }))).toEqual(["Open folder…", "Clone repository…", "|", "Focus the Projects panel"]);
  });
});
