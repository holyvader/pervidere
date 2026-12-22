import { describe, expect, test } from "bun:test";
import type { GitStatusFile, LoopGraph, Snapshot } from "@pervidere/schema";
import { listedFiles, projectFiles } from "../src/lib/allChanges.ts";
import { validateLoop } from "../src/lib/loopGraph.ts";
import { REVIEW_MR_COMMENTS, reviewMr } from "../src/lib/loopTemplates.ts";
import { parseSuggestions } from "../src/lib/review.ts";

describe("All files", () => {
  const snapshot = {
    nodes: {
      a: { id: "a", kind: "component", filePath: "src/b.tsx" },
      b: { id: "b", kind: "module", filePath: "src/a.ts" },
      c: { id: "c", kind: "external", filePath: "node_modules/x" },
      d: { id: "asset:logo", kind: "module", filePath: "logo.svg" },
    },
  } as unknown as Snapshot;
  test("lists the project's scanned files, changed ones first and once", () => {
    expect(projectFiles(snapshot)).toEqual(["src/a.ts", "src/b.tsx"]);
    const changed = [{ path: "src/b.tsx", status: "modified", additions: 1, deletions: 0 }] as GitStatusFile[];
    expect(listedFiles(changed, undefined)).toBe(changed);
    expect(listedFiles(changed, projectFiles(snapshot)).map((f) => [f.path, f.status])).toEqual([["src/b.tsx", "modified"], ["src/a.ts", "unchanged"]]);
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
