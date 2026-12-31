import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { LoopGraph, Snapshot } from "@pervidere/schema";
import { FIRST_LINES } from "../src/components/git/ChangesCode.tsx";
import { absolutePath, everyFile, isLockFile, projectFiles, takeOff, withoutWhitespace } from "../src/lib/allChanges.ts";
import { changedLines } from "../src/lib/changedElements.ts";
import { diffLines, firstRows } from "../src/lib/lineDiff.ts";
import { validateLoop } from "../src/lib/loopGraph.ts";
import { REVIEW_MR_COMMENTS, reviewMr } from "../src/lib/reviewMrFlow.ts";
import { parseSuggestions } from "../src/lib/review.ts";

describe("the diagram's added files", () => {
  const snapshot = {
    nodes: {
      a: { id: "a", kind: "component", filePath: "src/b.tsx" },
      b: { id: "b", kind: "module", filePath: "src/a.ts" },
      b1: { id: "b1", kind: "function", filePath: "src/a.ts" },
      c: { id: "c", kind: "external", filePath: "node_modules/x" },
      d: { id: "asset:logo", kind: "module", filePath: "logo.svg" },
    },
  } as unknown as Snapshot;
  test("the project's scanned files, without libraries and assets", () => {
    expect(projectFiles(snapshot)).toEqual(["src/a.ts", "src/b.tsx"]);
  });
  test("IDE-172 a file is taken off with everything of it, an element alone", () => {
    const added = new Set(["a", "b", "b1"]);
    expect([...takeOff(snapshot, added, "b")]).toEqual(["a"]);
    expect([...takeOff(snapshot, added, "b1")]).toEqual(["a", "b"]);
  });
  test("IDE-172 the window lists only what changed: no switch to all files", async () => {
    const text = await Bun.file(join(import.meta.dir, "../src/components/git/ChangesModal.tsx")).text();
    expect(text).not.toContain("allChangesAllFiles");
    expect(text).toContain("<AddUnmodified");
  });
});

describe("long diffs", () => {
  const rows = (n: number, from = 0) => ({ type: "rows" as const, rows: Array.from({ length: n }, (_, i) => from + i) });
  test("IDE-173 the first lines, and how many are left out", () => {
    const parts = [rows(200), { type: "fold" as const, count: 40 }, rows(150, 200), { type: "fold" as const, count: 7 }, rows(3, 350)];
    const cut = firstRows(parts, 300);
    expect(cut.parts).toEqual([rows(200), { type: "fold", count: 40 }, rows(100, 200)]);
    expect(cut.hidden).toBe(50 + 7 + 3);
    expect(firstRows(parts, 353)).toEqual({ parts, hidden: 0 });
    // a short one is left as it is
    expect(firstRows([rows(300)], 300).hidden).toBe(0);
    expect(FIRST_LINES).toBe(300);
  });
  test("IDE-173 a picked or commented line is never left out", () => {
    const cut = firstRows([rows(1000)], 300, (r) => r === 499);
    expect(cut.parts).toEqual([rows(500)]);
    expect(cut.hidden).toBe(500);
  });
  test("IDE-174 lock files start collapsed, other files don't", () => {
    for (const p of ["package-lock.json", "apps/web/pnpm-lock.yaml", "yarn.lock", "bun.lock", "Cargo.lock", "go.sum"]) expect(isLockFile(p)).toBe(true);
    for (const p of ["package.json", "src/lock.ts", "my-yarn.lock.ts", "docs/package-lock.json.md"]) expect(isLockFile(p)).toBe(false);
  });
});

describe("a project in a folder of its repository", () => {
  test("IDE-207 the repository's files are listed with the project's, a moved one once", () => {
    const f = (path: string, from?: string) => ({ path, ...(from ? { from } : {}) });
    expect(everyFile([f("a.ts"), f("gone.ts")], [f("../api/s.ts"), f("../lib/gone.ts", "gone.ts")]).map((x) => x.path)).toEqual(["a.ts", "../api/s.ts", "../lib/gone.ts"]);
    expect(absolutePath("/repo/web/", "../api/s.ts")).toBe("/repo/api/s.ts");
    expect(absolutePath("/repo/web", "src/a.ts")).toBe("/repo/web/src/a.ts");
  });
  test("IDE-207 an assistant's comment on such a file is taken, one with .. further in isn't", () => {
    expect(parseSuggestions('[{"file":"../api/s.ts","line":1,"body":"x"},{"file":"a/../../s.ts","line":1,"body":"x"}]').map((c) => c.file)).toEqual(["../api/s.ts"]);
  });
});

describe("Hide whitespace changes", () => {
  const f = (path: string, additions: number, deletions: number, status: "modified" | "renamed" = "modified") => ({ path, status, additions, deletions });
  test("IDE-205 whitespace-only files leave, the others are counted without it", () => {
    const lines = new Map([
      ["indent.ts", changedLines("a {\nb\n}\n", "a {\n  b\n}\n")],
      ["eof.ts", changedLines("a", "a\n")],
      ["both.ts", changedLines("a {\nb\n}\n", "a {\n  b\n  c\n}\n")],
      ["mode.sh", changedLines("a\n", "a\n")],
      ["moved.ts", changedLines("a\n", " a\n")],
    ]);
    const files = [f("indent.ts", 1, 1), f("eof.ts", 1, 1), f("both.ts", 2, 1), f("mode.sh", 0, 0), f("moved.ts", 1, 1, "renamed"), f("unread.png", 0, 0)];
    expect(withoutWhitespace(files, lines).map((x) => [x.path, x.additions, x.deletions])).toEqual([["both.ts", 1, 0], ["mode.sh", 0, 0], ["moved.ts", 0, 0], ["unread.png", 0, 0]]);
    expect(withoutWhitespace(files, lines, new Set(["indent.ts"]))[0]!.path).toBe("indent.ts"); // it has comments
  });
  test("IDE-205 shown, a re-indented line is a change", () => {
    expect(diffLines(["a", "b"], ["a", "  b"], 1, 1, true).map((l) => l.type)).toEqual(["same", "del", "add"]);
    expect(diffLines(["a", "b"], ["a", "  b"]).map((l) => l.type)).toEqual(["same", "same"]);
  });
});

describe("Claude's review suggestions", () => {
  test("read from a review-comments block or plain JSON; unsafe or empty ones dropped", () => {
    const text = 'Found two.\n```review-comments\n[{"file":"a.ts","line":3,"body":" Off by one "},{"file":"a/../../x","line":1,"body":"no"},{"path":"b.ts","line":9,"startLine":7,"side":"old","body":"Range"},{"file":"c.ts","line":0,"body":"bad line"}]\n```';
    expect(parseSuggestions(text)).toEqual([
      { file: "a.ts", line: 3, side: "new", body: "Off by one" },
      { file: "b.ts", line: 9, startLine: 7, side: "old", body: "Range" },
    ]);
    expect(parseSuggestions('{"comments":[{"file":"a.ts","line":1,"body":"x"}]}')).toHaveLength(1);
    expect(parseSuggestions("not json")).toEqual([]);
  });
});

describe("Review MR flow", () => {
  test("validates with the built-in agents and ends in the comments file", () => {
    const g: LoopGraph = reviewMr("review-mr");
    expect(validateLoop(g, { agents: [], scripts: [] })).toEqual([]);
    const last = g.nodes.find((n) => n.id === "comments") as { writes?: string };
    expect(`${g.handoff}/${last.writes}`).toBe(REVIEW_MR_COMMENTS);
  });
});
