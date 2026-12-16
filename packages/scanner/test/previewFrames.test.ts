import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import { createResolver, parseFrame } from "../src/preview/frames.ts";
import { decodeMap, lookup, mapUrlOf, dataMap, type RawMap } from "../src/preview/sourceMap.ts";

describe("stack frames", () => {
  test("V8 frames, with parentheses in the URL (webpack's layers)", () => {
    expect(parseFrame("    at LazyBox (webpack-internal:///(app-pages-browser)/./components/LazyBox.tsx:42:94)")).toEqual({
      owner: "LazyBox",
      url: "webpack-internal:///(app-pages-browser)/./components/LazyBox.tsx",
      line: 42,
      col: 94,
    });
    expect(parseFrame("    at http://localhost:5173/src/App.tsx:17:21")).toEqual({ owner: undefined, url: "http://localhost:5173/src/App.tsx", line: 17, col: 21 });
    expect(parseFrame("    at Object.react_stack_bottom_frame (http://x/a.js:1:2)")?.owner).toBe("react_stack_bottom_frame");
  });
  test("WebKit / Gecko frames", () => {
    expect(parseFrame("App@http://localhost:5173/src/App.tsx:17:21")).toEqual({ owner: "App", url: "http://localhost:5173/src/App.tsx", line: 17, col: 21 });
  });
});

describe("source maps", () => {
  test("a bundler's map gives back the source line of generated code", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rae-map-"));
    try {
      writeFileSync(join(dir, "x.tsx"), ["type P = { a: string };", "", "export function Panel(p: P) {", "  const label: string = p.a;", '  return <section title={label}>MARKER</section>;', "}"].join("\n"));
      const out = await Bun.build({ entrypoints: [join(dir, "x.tsx")], sourcemap: "inline", target: "browser", external: ["react", "react/jsx-dev-runtime"] });
      const code = await out.outputs[0]!.text();
      const raw = dataMap(mapUrlOf(code)!) as RawMap;
      const map = decodeMap(raw, "http://localhost:1/x.js");
      const lines = code.split("\n");
      const line = lines.findIndex((l) => l.includes("MARKER"));
      const at = lookup(map, line, lines[line]!.indexOf("MARKER"));
      expect(at?.source.endsWith("x.tsx")).toBe(true);
      expect(at?.line).toBe(4); // 0-based: the JSX line
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test("index maps (sections, Turbopack's chunks) shift into the right section", () => {
    const section = (src: string): RawMap => ({ version: 3, sources: [src], mappings: "AAAA;AACA;AACA" });
    const map = decodeMap({ sections: [{ offset: { line: 0, column: 0 }, map: section("turbopack:///[project]/a.tsx") }, { offset: { line: 10, column: 0 }, map: section("turbopack:///[project]/b.tsx") }] }, "http://x/chunk.js");
    expect(lookup(map, 1, 5)).toEqual({ source: "turbopack:///[project]/a.tsx", line: 1, column: 0 });
    expect(lookup(map, 12, 0)).toEqual({ source: "turbopack:///[project]/b.tsx", line: 2, column: 0 });
  });
  test("relative sources resolve against the map's URL", () => {
    const map = decodeMap({ version: 3, sources: ["App.tsx"], mappings: "AAAA" }, "http://127.0.0.1:9/src/App.tsx");
    expect(lookup(map, 0, 0)?.source).toBe("http://127.0.0.1:9/src/App.tsx");
  });
});

describe("resolving frames: only the dev server is fetched", () => {
  const serve = (hits: string[]) =>
    new Promise<{ server: Server; origin: string }>((ok) => {
      const server = createServer((q, s) => {
        hits.push(q.url ?? "");
        s.end("x");
      }).listen(0, "127.0.0.1", () => ok({ server, origin: `http://127.0.0.1:${(server.address() as { port: number }).port}` }));
    });

  test("a URL that only looks like the proxy's (userinfo, a longer port) is never fetched", async () => {
    const upHits: string[] = [];
    const decoyHits: string[] = [];
    const up = await serve(upHits);
    const decoy = await serve(decoyHits);
    const self = "http://127.0.0.1:5123";
    const resolver = createResolver(up.origin, self, tmpdir());
    const decoyHost = decoy.origin.slice("http://".length);
    await resolver.resolve([
      // as string prefixes, these passed: the first then pointed the fetch at the decoy
      `    at A (${self}@${decoyHost}/evil.js:1:1)`,
      `    at B (${self}4/evil.js:1:1)`,
      // the proxy's own: fetched from the dev server
      `    at C (${self}/src/App.tsx:1:1)`,
    ]);
    expect(decoyHits).toEqual([]);
    expect(upHits).toEqual(["/src/App.tsx"]);
    up.server.close();
    decoy.server.close();
  });
});

describe("a Node script whose code isn't on disk as run (vitest's transformed .ts, tester m9)", () => {
  test("the runtime's inline source map places a breakpoint on its source line and maps the pause back", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rae-inline-"));
    try {
      // price.ts on disk; V8 runs vite-node's transform: two lines added on top, the map inline (scriptParsed's sourceMapURL)
      const src = ["export function price(qty: number, vip?: boolean) {", "  if (qty <= 0) {", '    throw new Error("empty");', "  }", "  const base = qty * 10;", "  const off = vip ? 5 : 0;", "  return base - off;", "}"];
      writeFileSync(join(dir, "price.ts"), src.join("\n"));
      // generated lines 2.. are source lines 0.. (0-based), column 0 each
      const raw: RawMap = { version: 3, sources: ["price.ts"], mappings: ";;" + src.map((_, i) => (i === 0 ? "AAAA" : "AACA")).join(";") };
      const url = `file://${join(dir, "price.ts")}`;
      const r = createResolver("http://127.0.0.1:9", "http://127.0.0.1:9", dir);
      r.inlineMap!(url, `data:application/json;base64,${Buffer.from(JSON.stringify(raw)).toString("base64")}`);
      expect(await r.generated(url, "price.ts", 6)).toEqual([{ line: 7, col: 0 }]);
      expect(await r.site(url, 8, 1)).toMatchObject({ file: "price.ts", line: 6 });
      // only a data: URL is taken (never a path or a URL the process names)
      const r2 = createResolver("http://127.0.0.1:9", "http://127.0.0.1:9", dir);
      r2.inlineMap!(url, "file:///etc/passwd");
      expect(await r2.generated(url, "price.ts", 6)).toEqual([{ line: 5, col: 0 }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test("a plain .js source readable on disk: the runtime's inline map wins over the disk copy (impl review R6)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rae-inline-js-"));
    try {
      // calc.js as in the real vitest probe: its imports are hoisted, so a source line runs one line lower
      const src = ['import { price } from "./price";', "export function total(items) {", "  let sum = 0;", "  for (const q of items) {", "    sum += price(q);", "  }", "  return sum;", "}"];
      writeFileSync(join(dir, "calc.js"), src.join("\n"));
      const raw: RawMap = { version: 3, sources: ["calc.js"], mappings: ";" + src.map((_, i) => (i === 0 ? "AAAA" : "AACA")).join(";") };
      const url = `file://${join(dir, "calc.js")}`;
      const r = createResolver("http://127.0.0.1:9", "http://127.0.0.1:9", dir);
      // read before the map came (a breakpoint sent early), then the script is parsed with its map
      await r.generated(url, "calc.js", 5);
      r.inlineMap!(url, `data:application/json;base64,${Buffer.from(JSON.stringify(raw)).toString("base64")}`);
      expect(await r.generated(url, "calc.js", 5)).toEqual([{ line: 5, col: 0 }]); // 0-based: source line 5 runs as line 6
      expect(await r.site(url, 6, 1)).toMatchObject({ file: "calc.js", line: 5 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
