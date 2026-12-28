import { describe, expect, test } from "bun:test";
import { hitRuns } from "../src/lib/hitColours.ts";
import { beforeMatch, leadStart, runPieces } from "../src/lib/hitText.ts";

/* A hit's line in Search and Usages: cut before the match, in the editor's colours (2026-12-23). */

const colours = (file: string, line: string) => Object.fromEntries(hitRuns(file, line).map((r) => [line.slice(r.from, r.to), r.cls]));

describe("the shown part before a match", () => {
  test("without its indent; cut at a word when it's long", () => {
    expect(beforeMatch("    const title = 1", 10)).toBe("const ");
    const line = "  export function something(argument: string) { return title; }";
    const col = line.indexOf("title");
    expect(beforeMatch(line, col, 20)).toMatch(/^…\S.* return $/);
    expect(line.slice(leadStart(line, col, 20).from, col)).toBe(beforeMatch(line, col, 20).slice(1));
  });
});

test("runPieces cuts the runs to the part asked for and keeps every character", () => {
  const runs = [{ from: 0, to: 5, cls: "a" }, { from: 6, to: 11, cls: "b" }];
  expect(runPieces("const title = 1", runs, 2, 9)).toEqual([{ text: "nst", cls: "a" }, { text: " " }, { text: "tit", cls: "b" }]);
  expect(runPieces("const title = 1", runs, 0, 15).map((p) => p.text).join("")).toBe("const title = 1");
  expect(runPieces("abc", [], 1, 1)).toEqual([]);
});

describe("hitRuns", () => {
  test("code, by its language", () => {
    expect(colours("a.ts", 'const title = String("x");')).toMatchObject({ const: "pv-hl-keyword", '"x"': "pv-hl-string" });
  });
  test("a key in quotes has a property's colour, its value a string's", () => {
    expect(colours("a.ts", "  'wizard.stepper.open': 'Show steps',")).toMatchObject({ "'wizard.stepper.open'": "pv-hl-property", "'Show steps'": "pv-hl-string" });
    expect(colours("a.ts", "  ? 'a' : 'b'")).toMatchObject({ "'a'": "pv-hl-string" });
  });
  test("a stylesheet's declaration alone on its line keeps its offsets", () => {
    const line = "  color: #db2d4a;";
    const runs = hitRuns("a.css", line);
    expect(runs.length).toBeGreaterThan(0);
    expect(runs.every((r) => r.from >= 0 && r.to <= line.length && r.from < r.to)).toBe(true);
    expect(Object.keys(colours("a.css", line))).toContain("color");
  });
  test("a block comment's middle line is a comment; very long lines stay plain", () => {
    expect(hitRuns("a.ts", " * const title")).toEqual([{ from: 1, to: 14, cls: "pv-hl-comment" }]);
    expect(hitRuns("a.js", "const a=1;".repeat(100))).toEqual([]);
  });
});
