import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { LoopGraph, Snapshot } from "@pervidere/schema";
import { FIRST_LINES } from "../src/components/git/ChangesCode.tsx";
import { isLockFile, projectFiles, takeOff } from "../src/lib/allChanges.ts";
import { firstRows } from "../src/lib/lineDiff.ts";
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

describe("Claude's review suggestions", () => {
  test("read from a review-comments block or plain JSON; unsafe or empty ones dropped", () => {
    const text = 'Found two.\n```review-comments\n[{"file":"a.ts","line":3,"body":" Off by one "},{"file":"../x","line":1,"body":"no"},{"path":"b.ts","line":9,"startLine":7,"side":"old","body":"Range"},{"file":"c.ts","line":0,"body":"bad line"}]\n```';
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
