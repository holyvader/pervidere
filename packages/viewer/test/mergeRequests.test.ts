import { beforeEach, describe, expect, test } from "bun:test";
import type { MenuEntry } from "@pervidere/design-system";
import type { GitRefs, HostRequestRow } from "@pervidere/schema";
import { mrCheckMenu, mrCommentMenu, mrFileMenu, mrListMenu, mrMenu } from "../src/components/gitlog/mrMenus.tsx";
import { useGitLog } from "../src/lib/gitLog.ts";
import { ago, checkoutTarget, filterCounts, filterRows, mrMark, reviewPrompt, setMrFilter, useMergeRequests } from "../src/lib/mergeRequests.ts";

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
const find = (es: MenuEntry[], value: string): MenuEntry | undefined => {
  for (const e of es) {
    if ("value" in e && e.value === value) return e;
    if (e.type === "submenu") {
      const f = find(e.entries, value);
      if (f) return f;
    }
  }
  return undefined;
};
const sub = (es: MenuEntry[], value: string) => labels((find(es, value) as Extract<MenuEntry, { type: "submenu" }>).entries);
const off = (e: MenuEntry | undefined) => !!(e && "disabled" in e && e.disabled);

const row = (n: number, more: Partial<HostRequestRow> = {}): HostRequestRow => ({ number: n, provider: "github", ref: `refs/pull/${n}/head`, sha: "a".repeat(40), title: `Request ${n}`, author: "bob", headBranch: `feat/${n}`, baseBranch: "main", state: "open", url: `https://github.com/acme/demo/pull/${n}`, reviewers: [], ...more });
const rows = [row(1, { author: "Eve" }), row(2, { reviewers: ["eve", "team:core"] }), row(3)];
const refs = (local: string[], remote: string[] = [], head = "main") =>
  ({ head: { sha: "x", branch: head }, local: local.map((name) => ({ name, ref: `refs/heads/${name}`, sha: "x" })), remote: remote.map((name) => ({ name, ref: `refs/remotes/${name}`, sha: "x", remote: true })), tags: [], repo: null }) as unknown as GitRefs;

describe("filters (GT3: Mine · Review requested · All)", () => {
  test("by the logged-in user, case-insensitive; no user: only All", () => {
    expect(filterRows(rows, "mine", "eve").map((r) => r.number)).toEqual([1]);
    expect(filterRows(rows, "review", "eve").map((r) => r.number)).toEqual([2]);
    expect(filterRows(rows, "all", "eve")).toHaveLength(3);
    expect(filterRows(rows, "mine", undefined)).toEqual([]);
    expect(filterCounts(rows, "eve")).toEqual({ mine: 1, review: 1, all: 3 });
  });
  test("marks, times", () => {
    expect(mrMark(row(4))).toBe("#4");
    expect(mrMark(row(4, { provider: "gitlab" }))).toBe("!4");
    const now = Date.parse("2026-01-10T12:00:00Z");
    expect(ago("2026-01-10T11:58:00Z", now)).toBe("2 min ago");
    expect(ago("2026-01-10T09:00:00Z", now)).toBe("3 h ago");
    expect(ago("2026-01-07T12:00:00Z", now)).toBe("3 d ago");
    expect(ago(undefined, now)).toBe("");
  });
});

describe("Check out branch", () => {
  test("its local branch, else origin's, else why not", () => {
    expect(checkoutTarget(row(1), refs(["main", "feat/1"]))).toEqual({ branch: "feat/1" });
    expect(checkoutTarget(row(1), refs(["main"], ["origin/feat/1"]))).toEqual({ branch: "origin/feat/1" });
    expect(checkoutTarget(row(1), refs(["main", "feat/1"], [], "feat/1"))).toEqual({ branch: "feat/1", current: true });
    expect(checkoutTarget(row(1), refs(["main"]))).toMatchObject({ reason: expect.stringContaining("Fetch first") });
    expect(checkoutTarget(row(1, { headBranch: undefined }), refs([]))).toHaveProperty("reason");
  });
});

describe("Ask Claude to review: the prompt", () => {
  test("names the request, says read-only, lists files and the description", () => {
    const p = reviewPrompt(row(12, { title: "Search" }), { files: [{ path: "src/a.ts", status: "added", additions: 3, deletions: 0 }], checks: [], comments: [], request: { ...row(12), body: "Adds search" } });
    expect(p).toContain('pull request #12 "Search" by bob');
    expect(p).toContain("NOT checked out");
    expect(p).toContain("gh pr diff 12");
    expect(p).toContain("- added src/a.ts +3 −0");
    expect(p).toContain("Adds search");
    expect(reviewPrompt(row(5, { provider: "gitlab" }))).toContain("glab mr diff 5");
  });
});

describe("menus (CLAUDE.md: every surface has one)", () => {
  beforeEach(() => {
    useGitLog.setState({ refs: refs(["main", "feat/1"], ["origin/feat/2"]) });
    setMrFilter("all");
  });
  test("a row: Show preview · Open in Compare │ Check out · Refresh │ Copy ▸ · Open in browser │ Ask Claude to review", () => {
    const m = mrMenu(row(1));
    expect(labels(m)).toEqual(["Show preview", "Open in Compare", "|", "Check out feat/1…", "Refresh", "|", "Copy", "Open in browser", "|", "Ask Claude to review"]);
    expect(sub(m, "copy")).toEqual(["Link", "Number (#1)", "Title", "Branch name (feat/1)"]);
    // picked: no Show preview; origin's branch; a branch that isn't here: disabled
    expect(labels(mrMenu(row(2), { picked: true }))[0]).toBe("Open in Compare");
    expect(String((find(mrMenu(row(2)), "checkout") as { label: string }).label)).toBe("Check out origin/feat/2…");
    expect(off(find(mrMenu(row(3)), "checkout"))).toBe(true);
  });
  test("selected text in the preview comes first", () => {
    expect(labels(mrMenu(row(1), { picked: true, selection: "search field" })).slice(0, 3)).toEqual(["Copy", 'Find "search field" in files', "Ask Claude about selection"]);
  });
  test("the list: Refresh │ the filters, the current one ticked", () => {
    setMrFilter("review");
    const m = mrListMenu();
    expect(labels(m)).toEqual(["Refresh", "|", "Mine", "Review requested", "All"]);
    expect((find(m, "filter:review") as { hint?: string }).hint).toBe("✓");
    expect(useMergeRequests.getState().filter).toBe("review");
    setMrFilter("all");
  });
  test("a file, a check, a comment", () => {
    expect(labels(mrFileMenu(row(1), { path: "src/a/b.ts", status: "renamed", from: "src/a/old.ts" }))).toEqual(["Open in Compare at this file", "|", "Copy", "|", "Ask Claude about b.ts in #1"]);
    expect(sub(mrFileMenu(row(1), { path: "src/a/b.ts", status: "renamed", from: "src/a/old.ts" }), "copy")).toEqual(["Path", "Old path"]);
    expect(labels(mrCheckMenu({ name: "test", state: "failed", url: "https://ci.example.test/x" }))).toEqual(["Open in browser", "|", "Copy"]);
    expect(labels(mrCheckMenu({ name: "test", state: "failed" }))).toEqual(["Copy"]);
    expect(labels(mrCommentMenu(row(1), { author: "alice", body: "nit" }))).toEqual(["Copy", "|", "Ask Claude about this comment"]);
  });
});
