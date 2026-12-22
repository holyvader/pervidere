import { describe, expect, test } from "bun:test";
import type { Edge, GraphNode, Snapshot } from "@pervidere/schema";
import { buildIndex } from "../src/graph/relations.ts";
import { codeLinks, isDeclarationSite } from "../src/lib/codeLinks.ts";
import { lexSource } from "../src/lib/syntax.ts";

const mod = (id: string): GraphNode => ({ id, kind: "module", name: id.split("/").pop()!, filePath: id });
const decl = (file: string, name: string, extra: Partial<GraphNode> = {}): GraphNode => ({ id: `${file}#${name}`, kind: "function", name, filePath: file, moduleId: file, ...extra });
const e = (kind: Edge["kind"], from: string, to: string, specifiers?: string[]): Edge => ({ kind, from, to, ...(specifiers ? { specifiers } : {}) });

function snapshot(): Snapshot {
  const nodes = [
    mod("app/page.tsx"), decl("app/page.tsx", "Page", { kind: "component", typeRefs: { PageProps: "app/types.ts#PageProps" } }), decl("app/page.tsx", "formatRow"),
    mod("lib/data.ts"), decl("lib/data.ts", "getTodos", { exportNames: ["getTodos"] }),
    mod("app/types.ts"), decl("app/types.ts", "PageProps", { kind: "type" }),
    { id: "ext:react", kind: "external", name: "react", filePath: "react" } as GraphNode,
  ];
  return {
    schemaVersion: 2, createdAt: "", rootDir: "/r", entry: "/r", framework: "next-app", stats: { files: 3, durationMs: 1, phases: {}, cacheHits: 0, types: true },
    nodes: Object.fromEntries(nodes.map((n) => [n.id, n])),
    edges: [
      e("declares", "app/page.tsx", "app/page.tsx#Page"),
      e("declares", "app/page.tsx", "app/page.tsx#formatRow"),
      e("declares", "lib/data.ts", "lib/data.ts#getTodos"),
      e("imports", "app/page.tsx", "lib/data.ts", ["getTodos as load"]),
      e("imports", "app/page.tsx", "ext:react", ["useState"]),
      e("invokes", "app/page.tsx#Page", "lib/data.ts#getTodos"),
      e("usesHook", "app/page.tsx#Page", "ext:react", ["useState"]),
    ],
  };
}

describe("code links", () => {
  test("a declaration's names: what it calls and its types; never itself or a library", () => {
    const s = snapshot();
    const links = codeLinks(s, buildIndex(s), s.nodes["app/page.tsx#Page"]!);
    expect(links.get("getTodos")).toBe("lib/data.ts#getTodos");
    // a library's hook isn't a link
    expect(links.has("useState")).toBe(false);
    expect(links.get("PageProps")).toBe("app/types.ts#PageProps");
    expect(links.has("Page")).toBe(false);
  });
  test("a whole file: imports under their local name lead to the declaration exported; its own declarations are links too (CV2)", () => {
    const s = snapshot();
    const links = codeLinks(s, buildIndex(s), s.nodes["app/page.tsx"]!);
    expect(links.get("load")).toBe("lib/data.ts#getTodos");
    // what the file declares itself goes to that declaration
    expect(links.get("Page")).toBe("app/page.tsx#Page");
    expect(links.get("formatRow")).toBe("app/page.tsx#formatRow");
    // the file isn't a link to itself
    expect([...links.values()]).not.toContain("app/page.tsx");
  });
  test("a name where it's declared isn't a link; where it's used, it is", () => {
    const [line] = lexSource("export function formatRow() { return formatRow(); }");
    const before = (i: number) => line!.slice(0, i).findLast((t) => t.t.trim() !== "");
    const at = (name: string, nth: number) => line!.map((t, i) => [t, i] as const).filter(([t]) => t.t === name)[nth]![1];
    expect(isDeclarationSite(before(at("formatRow", 0)))).toBe(true);
    expect(isDeclarationSite(before(at("formatRow", 1)))).toBe(false);
    for (const src of ["const x = 1", "let x", "class x {}", "interface x {}", "type x = 1", "enum x {}"]) {
      const [l] = lexSource(src);
      const i = l!.findIndex((t) => t.t === "x");
      expect(isDeclarationSite(l!.slice(0, i).findLast((t) => t.t.trim() !== "")), src).toBe(true);
    }
  });
  test("a declaration shown with its whole file: the file's imports are links too", () => {
    const s = snapshot();
    const index = buildIndex(s);
    const page = s.nodes["app/page.tsx#Page"]!;
    expect(codeLinks(s, index, page).has("load")).toBe(false);
    const whole = codeLinks(s, index, page, true);
    expect(whole.get("load")).toBe("lib/data.ts#getTodos");
    expect(whole.has("useState")).toBe(false);
    // still not itself, nor its own file; the file's other declarations are
    expect(whole.has("Page")).toBe(false);
    expect(whole.get("formatRow")).toBe("app/page.tsx#formatRow");
  });
});
