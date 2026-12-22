import { describe, expect, test } from "bun:test";
import type { GraphNode, Snapshot } from "@pervidere/schema";
import { changedDeclarations, changedInWorkingTree, changedLines } from "../src/lib/changedElements.ts";

const decl = (id: string, line: number, endLine: number, kind: GraphNode["kind"] = "function"): GraphNode =>
  ({ id, kind, name: id, filePath: "src/a.ts", loc: { line, column: 0 }, endLine }) as unknown as GraphNode;
const snap = (nodes: GraphNode[]) => ({ rootDir: "/p", nodes: Object.fromEntries(nodes.map((n) => [n.id, n])) }) as unknown as Snapshot;

describe("changed declarations (Changes view, Show all changes)", () => {
  const before = ["function a() {", "  return 1;", "}", "", "function b() {", "  return 2;", "}"].join("\n");

  test("an edited line marks the declaration it's in as changed", () => {
    const now = before.replace("return 2;", "return 3;");
    const out = changedDeclarations(snap([decl("a", 1, 3), decl("b", 5, 7)]), "src/a.ts", changedLines(before, now));
    expect(out.map((e) => [e.node.id, e.change])).toEqual([["b", "changed"]]);
  });

  test("a declaration whose every line is new is added", () => {
    const now = `${before}\n\nfunction c() {\n  return 4;\n}`;
    const out = changedDeclarations(snap([decl("a", 1, 3), decl("b", 5, 7), decl("c", 9, 11)]), "src/a.ts", changedLines(before, now));
    expect(out.map((e) => [e.node.id, e.change])).toEqual([["c", "added"]]);
  });

  test("a deleted line touches the lines around it", () => {
    const now = before.replace("  return 1;\n", "");
    const out = changedDeclarations(snap([decl("a", 1, 2), decl("b", 4, 6)]), "src/a.ts", changedLines(before, now));
    expect(out.map((e) => e.node.id)).toEqual(["a"]);
  });

  test("a new file: everything in it is added; modules are left out", () => {
    const out = changedDeclarations(snap([decl("m", 1, 7, "module"), decl("a", 1, 3)]), "src/a.ts", { added: new Set(), touched: new Set(), all: true });
    expect(out.map((e) => [e.node.id, e.change])).toEqual([["a", "added"]]);
  });
});

describe("added or changed by name (the line diff can pair braces across functions)", () => {
  test("an edited function followed by a new one: the edited one changed, the new one added", () => {
    const before = ["export function formatTitle(title: string, max = 20): string {", "  return title.length > max ? title.slice(0, max) + \"…\" : title;", "}"].join("\n");
    const now = [
      "export function formatTitle(title: string, max = 24): string {",
      "  return title.length > max ? title.slice(0, max - 1) + \"…\" : title;",
      "}",
      "export function formatCount(n: number): string {",
      "  return n === 1 ? \"1 item\" : `${n} items`;",
      "}",
    ].join("\n");
    const out = changedDeclarations(snap([decl("formatTitle", 1, 3), decl("formatCount", 4, 6)]), "src/a.ts", changedLines(before, now));
    expect(out.map((e) => [e.node.id, e.change])).toEqual([
      ["formatTitle", "changed"],
      ["formatCount", "added"],
    ]);
  });

  test("declarations the file no longer has are listed as removed, with their old line and a guessed kind", () => {
    const before = ["export function Chart() {", "  return null;", "}", "export type Point = { x: number };", "const useZoom = () => 1;", "function helper() {}"].join("\n");
    const now = "export type Point = { x: number };\n";
    expect(changedLines(before, now).removed).toEqual([
      { name: "Chart", kind: "component", line: 1 },
      { name: "useZoom", kind: "hook", line: 5 },
      { name: "helper", kind: "function", line: 6 },
    ]);
  });
});

describe("changedInWorkingTree reads only what can matter (a switch can change thousands of files)", () => {
  test("files with no scanned declaration aren't read; at most a few reads at once", async () => {
    const real = globalThis.fetch;
    let open = 0;
    let most = 0;
    const urls: string[] = [];
    const before = "function a() {\n  return 1;\n}";
    globalThis.fetch = (async (input: string) => {
      urls.push(String(input));
      open++;
      most = Math.max(most, open);
      await Bun.sleep(1);
      open--;
      const now = String(input).includes("sha=worktree");
      return Response.json({ text: now ? before.replace("1", "2") : before });
    }) as typeof fetch;
    try {
      // 2,000 bulk files nothing was scanned in, and 40 files with a declaration each
      const nodes = Array.from({ length: 40 }, (_, i) => ({ ...decl(`d${i}`, 1, 3), filePath: `src/f${i}.ts` }) as GraphNode);
      const files = [...Array.from({ length: 2000 }, (_, i) => ({ path: `bulk/f${i}.txt`, status: "modified" })), ...nodes.map((n) => ({ path: n.filePath!, status: "modified" }))];
      const out = await changedInWorkingTree(snap(nodes), "HEAD", files as never);
      expect(out.size).toBe(40);
      expect(urls.some((u) => u.includes("bulk"))).toBe(false);
      expect(urls.length).toBe(80);
      expect(most).toBeLessThanOrEqual(16);
    } finally {
      globalThis.fetch = real;
    }
  });
});
