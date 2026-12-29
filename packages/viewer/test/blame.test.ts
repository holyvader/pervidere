import { beforeEach, describe, expect, test } from "bun:test";
import { ChangeSet, Text } from "@codemirror/state";
import type { MenuEntry } from "@pervidere/design-system";
import type { GitBlameCommit, GitRequest, Snapshot } from "@pervidere/schema";
import { AGE_STEPS, ageSteps, blameApplies, blameBlocks, blameLabel, blameTooltip, relativeDate, shortAuthor, toggleBlame, useBlame } from "../src/lib/blame.ts";
import { linesFromChunks } from "../src/lib/blameGutter.ts";
import { Chunk } from "@codemirror/merge";
import { annotateEntry, blockMenu, lineNumberMenu, popoverMenu } from "../src/components/blame/blameMenus.tsx";
import { MENU_ACTIONS } from "../src/lib/appMenu.ts";
import { useExplorer } from "../src/store.ts";

/* Git blame in the Code view (GT2): blocks, ages, labels, line mapping, menus. */

const labels = (es: MenuEntry[]) => es.map((e) => (e.type === "separator" ? "|" : String(e.label)));
const sub = (es: MenuEntry[], value: string) => {
  const e = es.find((x) => "value" in x && x.value === value);
  return e?.type === "submenu" ? labels(e.entries) : undefined;
};
const commit = (sha: string, date: string, more: Partial<GitBlameCommit> = {}): GitBlameCommit => ({ sha: sha.repeat(40).slice(0, 40), author: "Alice Example", email: "alice@acme.test", date, summary: `commit ${sha}`, ...more });
const NOW = Date.parse("2026-12-21T12:00:00Z");

describe("pure parts", () => {
  test("blocks: runs of lines from the same commit; typed lines (-1) a run of their own", () => {
    expect(blameBlocks([0, 0, 1, 1, 1, 0, -1, -1, 2])).toEqual([
      { from: 1, to: 2, commit: 0 },
      { from: 3, to: 5, commit: 1 },
      { from: 6, to: 6, commit: 0 },
      { from: 7, to: 8, commit: -1 },
      { from: 9, to: 9, commit: 2 },
    ]);
    expect(blameBlocks([])).toEqual([]);
  });

  test("ages: by rank of date, newest 0 to oldest AGE_STEPS − 1; uncommitted −1; one date = all newest", () => {
    const cs = [commit("a", "2026-01-01T00:00:00Z"), commit("b", "2026-12-01T00:00:00Z"), commit("0", "", { uncommitted: true }), commit("c", "2026-06-01T00:00:00Z"), commit("d", "2026-12-01T00:00:00Z")];
    expect(ageSteps(cs)).toEqual([AGE_STEPS - 1, 0, -1, 2, 0]);
    expect(ageSteps([commit("a", "2026-01-01T00:00:00Z")])).toEqual([0]);
    expect(ageSteps([])).toEqual([]);
  });

  test("relative dates, short authors, labels and hover text", () => {
    expect(relativeDate("2026-12-21T08:00:00Z", NOW)).toBe("today");
    expect(relativeDate("2026-12-20T08:00:00Z", NOW)).toBe("yesterday");
    expect(relativeDate("2026-12-16T08:00:00Z", NOW)).toBe("5 days ago");
    expect(relativeDate("2026-11-21T08:00:00Z", NOW)).toBe("4 weeks ago");
    expect(relativeDate("2026-06-21T08:00:00Z", NOW)).toBe("6 months ago");
    expect(relativeDate("2025-06-21T08:00:00Z", NOW)).toBe("a year ago");
    expect(relativeDate("2022-06-21T08:00:00Z", NOW)).toBe("4 years ago");
    expect(relativeDate("nope", NOW)).toBe("");
    expect(shortAuthor("Alice Example")).toBe("Alice E.");
    expect(shortAuthor("Zoë Ünïcode")).toBe("Zoë Ü.");
    expect(shortAuthor("bart")).toBe("bart");
    expect(blameLabel(commit("a", "2026-12-16T08:00:00Z"), NOW)).toEqual({ who: "Alice E.", when: "5 days ago" });
    expect(blameLabel(commit("0", "", { uncommitted: true }), NOW)).toEqual({ who: "Not committed yet", when: "" });
    const tip = blameTooltip(commit("a", "2026-01-04T10:00:00Z"), "The body.");
    expect(tip.startsWith("aaaaaaaa · Alice Example <alice@acme.test> · ")).toBe(true);
    expect(tip.endsWith("commit a\n\nThe body.")).toBe(true);
    expect(blameTooltip(undefined)).toMatch(/Not committed yet/);
  });

  test("lines follow the edits (a diff against the blame's text): typed, changed and split lines are not committed, the rest keep theirs", () => {
    const base = Text.of(["one", "two", "three", "four"]);
    const lines = [0, 1, 2, 3];
    const after = (edit: { from: number; to?: number; insert?: string }) => {
      const cs = ChangeSet.of(edit, base.length);
      const doc = cs.apply(base);
      return linesFromChunks(lines, base, doc, Chunk.updateB([], base, doc, cs));
    };
    // a new line between two and three
    expect(after({ from: base.line(3).from, insert: "new\n" })).toEqual([0, 1, -1, 2, 3]);
    // line two deleted
    expect(after({ from: base.line(2).from, to: base.line(3).from })).toEqual([0, 2, 3]);
    // a changed line
    expect(after({ from: base.line(4).from + 2, insert: "x" })).toEqual([0, 1, 2, -1]);
    // "// draft" + Enter typed at the start of line one: the new line is the draft, "one" keeps its commit
    expect(after({ from: 0, insert: "// draft\n" })).toEqual([-1, 0, 1, 2, 3]);
    // two lines joined
    expect(after({ from: base.line(2).to, to: base.line(3).from })).toEqual([0, -1, 3]);
    // a new line at the end of a file ending in a newline (its empty last line has no blame: -2)
    const nl = Text.of(["one", "two", "", ""]);
    const cs = ChangeSet.of({ from: nl.line(4).from, insert: "five\n" }, nl.length);
    expect(linesFromChunks([0, 1, 2, -2], nl, cs.apply(nl), Chunk.updateB([], nl, cs.apply(nl), cs))).toEqual([0, 1, 2, -1, -2]);
    // no change
    expect(linesFromChunks(lines, base, base, [])).toEqual(lines);
  });
});

describe("menus", () => {
  beforeEach(() => {
    // Use a distinct fixture so a previous test's cached "not a repository" status cannot apply.
    useExplorer.setState({ snapshot: { rootDir: "/blame-menu-fixture", nodes: {}, edges: [] } as unknown as Snapshot });
    useBlame.setState({ on: {}, data: {}, origins: {}, details: {}, popover: undefined, changes: undefined });
  });
  const at = { x: 1, y: 1 };

  test("line numbers: the line's commit, annotate, copy, Ask Claude; read only: copy and Ask Claude only", () => {
    const m = lineNumberMenu({ file: "src/App.tsx", line: 4, writable: true, at });
    expect(labels(m)).toEqual(["Show commit for line 4", "|", "Annotate with Git Blame", "|", "Copy", "|", "Ask Claude about line 4"]);
    expect(sub(m, "copy")).toEqual(["Path:line", "Relative path"]);
    expect(labels(lineNumberMenu({ file: "src/App.tsx", line: 4, writable: false, at }))).toEqual(["Copy", "|", "Ask Claude about line 4"]);
    // a comparison: no blame
    useExplorer.setState({ snapshot: { rootDir: "/blame-menu-fixture", nodes: {}, edges: [], diff: { base: { ref: "main", sha: "1".repeat(40) }, head: { ref: "feature", sha: "2".repeat(40) } } } as unknown as Snapshot });
    expect(blameApplies()).toBe(false);
    expect(labels(lineNumberMenu({ file: "src/App.tsx", line: 4, writable: true, at }))).toEqual(["Copy", "|", "Ask Claude about line 4"]);
  });

  test("annotate toggles to Close Annotations, per file", () => {
    expect((annotateEntry("a.ts") as { label: string }).label).toBe("Annotate with Git Blame");
    useBlame.setState({ on: { "/blame-menu-fixture|a.ts": true }, data: { "/blame-menu-fixture|a.ts": { phase: "ready", blame: { file: "a.ts", commits: [], lines: [] } } } });
    expect((annotateEntry("a.ts") as { label: string }).label).toBe("Close Annotations");
    expect((annotateEntry("b.ts") as { label: string }).label).toBe("Annotate with Git Blame");
    toggleBlame("a.ts", false);
    expect(useBlame.getState().on).toEqual({});
  });

  test("a block of a commit: details, Git log, diff, its request, annotations, copy, Ask Claude", () => {
    const c = commit("a", "2026-01-04T10:00:00Z");
    const r: GitRequest = { number: 7, provider: "github", ref: "refs/pull/7/head", sha: "", title: "Add login", url: "https://github.com/acme/demo/pull/7" };
    const m = blockMenu({ file: "src/App.tsx", line: 3, commit: c, at, request: r });
    expect(labels(m)).toEqual(["Show Commit Details", "Show Commit in Git Log", "Show Diff for This Commit", "Show #7's Changes", "|", "Annotate with Git Blame", "|", "Copy", "|", "Ask Claude about this change"]);
    expect(sub(m, "copy")).toEqual(["Hash", "Short hash", "Message", "Author", "Link to #7"]);
    expect(labels(popoverMenu({ file: "src/App.tsx", line: 3, commit: c }))).toEqual(["Show Commit in Git Log", "Show Diff for This Commit", "|", "Annotate with Git Blame", "|", "Copy", "|", "Ask Claude about this change"]);
    const gl = blockMenu({ file: "x", line: 1, commit: c, at, request: { ...r, provider: "gitlab" } });
    expect(labels(gl)).toContain("Show !7's Changes");
  });

  test("lines not committed yet: Commit This File…, annotations, copy, Ask Claude", () => {
    const m = blockMenu({ file: "src/App.tsx", line: 9, commit: commit("0", "", { uncommitted: true }), at });
    expect(labels(m)).toEqual(["Commit This File…", "|", "Annotate with Git Blame", "|", "Copy", "|", "Ask Claude about line 9"]);
    expect(labels(popoverMenu({ file: "src/App.tsx", line: 9, commit: undefined }))[0]).toBe("Commit This File…");
  });

  test("the menu bar's Git menu has Annotate with Git Blame (its label follows the toggle)", () => {
    const a = MENU_ACTIONS["git.blame"]!;
    expect(a).toBeDefined();
    const ctx = (label?: string) => ({ project: true, code: true, caret: true, palette: new Map(label ? [["git.blame", { id: "git.blame", label, run: () => {} }]] : []) }) as never;
    expect(a.label!(ctx("Git: Annotate with Blame"))).toBe("Annotate with Git Blame");
    expect(a.label!(ctx("Git: Close Annotations"))).toBe("Close Annotations");
  });
});
