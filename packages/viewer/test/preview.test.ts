import { describe, expect, test } from "bun:test";
import type { Snapshot } from "@pervidere/schema";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scan } from "../../scanner/src/scan.ts";
import { crumbsOf, hiddenMatch, matchItem, projectFile, resolveRoute, routeAt, routeMatches, routeParamNames, routeParams } from "../src/lib/preview.ts";

// Two components named Button (different files), rendered from the same file on lines 6 and 7.
async function project(): Promise<Snapshot> {
  const dir = mkdtempSync(join(tmpdir(), "pv-preview-"));
  const write = (f: string, text: string) => {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), text);
  };
  write("package.json", JSON.stringify({ name: "p", dependencies: { react: "*" } }));
  write("src/a/Button.tsx", "export function Button() {\n  return <button>a</button>;\n}\n");
  write("src/b/Button.tsx", "export function Button() {\n  return <button>b</button>;\n}\n");
  write("src/Header.tsx", "export function Header() {\n  return <header />;\n}\n");
  write(
    "src/App.tsx",
    'import { Button as A } from "./a/Button";\nimport { Button as B } from "./b/Button";\nimport { Header } from "./Header";\n\nexport function App() {\n  return (<main>\n    <A />\n    <B />\n    <Header />\n  </main>);\n}\n',
  );
  try {
    return await scan(dir, { cache: false, types: false, mergeSingleExport: false });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
let cached: Promise<Snapshot> | undefined;
const load = () => (cached ??= project());
const fileOf = (s: Snapshot, item: Parameters<typeof matchItem>[1]) => matchItem(s, item, "http://localhost/")?.filePath;

describe("live preview matching", () => {
  test("a page's path finds the project file (a dev server's root may be a subfolder)", async () => {
    const s = await load();
    expect(projectFile(s, "/src/App.tsx")).toBe("src/App.tsx");
    expect(projectFile(s, "src/a/Button.tsx")).toBe("src/a/Button.tsx");
    expect(projectFile(s, "/Users/me/p/src/b/Button.tsx")).toBe("src/b/Button.tsx");
    expect(projectFile(s, "node_modules/x/index.js")).toBeUndefined();
  });

  test("the JSX site tells two components of the same name apart", async () => {
    const s = await load();
    expect(fileOf(s, { name: "Button", at: { file: "/src/App.tsx", line: 7, owner: "App" } })).toBe("src/a/Button.tsx");
    expect(fileOf(s, { name: "Button", at: { file: "/src/App.tsx", line: 8, owner: "App" } })).toBe("src/b/Button.tsx");
  });

  test("a name alone matches only when it's unique", async () => {
    const s = await load();
    expect(fileOf(s, { name: "Header" })).toBe("src/Header.tsx");
    expect(fileOf(s, { name: "Button" })).toBeUndefined();
    expect(fileOf(s, { name: "LinkComponent", at: { file: "node_modules/next/dist/client/link.js" } })).toBeUndefined();
  });

  test("route patterns", () => {
    expect(routeMatches("/", "/")).toBe(true);
    expect(routeMatches("/blog/[slug]", "/blog/hello")).toBe(true);
    expect(routeMatches("/blog/[slug]", "/blog")).toBe(false);
    expect(routeMatches("/docs/[...all]", "/docs/a/b")).toBe(true);
    expect(routeMatches("/docs/[...all]", "/docs")).toBe(false);
    expect(routeMatches("/shop/[[...opt]]", "/shop")).toBe(true);
    expect(routeMatches("/about", "/contact")).toBe(false);
  });

  test("route parameters' values", () => {
    expect(routeParams("/blog/[slug]", "/blog/hello%20there")).toEqual([["slug", "hello there"]]);
    expect(routeParams("/docs/[...all]", "/docs/a/b")).toEqual([["all", "a/b"]]);
    expect(routeParams("/posts/$postId", "/posts/7")).toEqual([["postId", "7"]]);
    expect(routeParams("/about", "/about")).toEqual([]);
  });

  test("React Router patterns: :param, * splat, optional segments", () => {
    expect(routeMatches("/concerts/:city", "/concerts/slc")).toBe(true);
    expect(routeMatches("/concerts/:city", "/concerts")).toBe(false);
    expect(routeMatches("/files/*", "/files/a/b")).toBe(true);
    expect(routeMatches("/files/*", "/files")).toBe(true);
    expect(routeMatches("/:lang?/categories", "/categories")).toBe(true);
    expect(routeMatches("/:lang?/categories", "/en/categories")).toBe(true);
    expect(routeMatches("/:lang?/categories", "/en/fr/categories")).toBe(false);
    expect(routeMatches("/users/:id/edit?", "/users/7")).toBe(true);
    expect(routeMatches("/users/:id/edit?", "/users/7/edit")).toBe(true);
    expect(routeMatches("/users/:id/edit?", "/users/7/view")).toBe(false);
    expect(routeParams("/concerts/:city", "/concerts/slc")).toEqual([["city", "slc"]]);
    expect(routeParams("/files/*", "/files/a/b")).toEqual([["*", "a/b"]]);
    expect(routeParams("/:lang?/categories", "/en/categories")).toEqual([["lang", "en"]]);
    expect(routeParams("/:lang?/categories", "/categories")).toEqual([]);
  });
});

// A Next app: app/ (layout) → (shop) group → products/[id] and products/new pages.
async function nextApp(): Promise<Snapshot> {
  const dir = mkdtempSync(join(tmpdir(), "pv-preview-next-"));
  const write = (f: string, text: string) => {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), text);
  };
  write("package.json", JSON.stringify({ name: "n", dependencies: { react: "*", next: "*" } }));
  write("app/layout.tsx", "export default function RootLayout({ children }: { children: React.ReactNode }) {\n  return <html><body>{children}</body></html>;\n}\n");
  write("app/page.tsx", "export default function Home() {\n  return <main />;\n}\n");
  write("components/Price.tsx", "export function Price() {\n  return <b>1</b>;\n}\n");
  write("components/Card.tsx", 'import { Price } from "./Price";\nexport function Card() {\n  return <div><Price /></div>;\n}\n');
  write("app/(shop)/products/[id]/page.tsx", 'import { Card } from "../../../../components/Card";\nexport default function Product() {\n  return <Card />;\n}\n');
  write("app/(shop)/products/new/page.tsx", "export default function NewProduct() {\n  return <form />;\n}\n");
  try {
    return await scan(dir, { cache: false, types: false, mergeSingleExport: false });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
let nextCached: Promise<Snapshot> | undefined;
const loadNext = () => (nextCached ??= nextApp());

describe("live preview route bar", () => {
  test("the most specific page route serves a path", async () => {
    const s = await loadNext();
    expect(routeAt(s, "/products/new")?.route?.url).toBe("/products/new");
    expect(routeAt(s, "/products/42")?.route?.url).toBe("/products/[id]");
    expect(routeAt(s, "/")?.route?.url).toBe("/");
    expect(routeAt(s, "/nowhere")).toBeUndefined();
  });

  test("the breadcrumb: route segments, then the components on screen down to the one shown", async () => {
    const s = await loadNext();
    const id = (name: string) => Object.values(s.nodes).find((n) => n.kind === "component" && n.name === name)!.id;
    const items = [
      { id: 1, name: "RootLayout", server: true },
      { id: 2, name: "Product", server: true, parent: 1 },
      { id: 3, name: "Card", parent: 2 },
      { id: 4, name: "Price", parent: 3 },
    ];
    const matched = new Map([
      [1, id("RootLayout")],
      [2, id("Product")],
      [3, id("Card")],
      [4, id("Price")],
    ]);
    const href = "http://localhost:3000/products/42";
    const labels = (shown?: string) => crumbsOf(s, items, matched, href, shown).map((c) => `${c.kind[0]}:${c.label}`);
    expect(labels(id("Price"))).toEqual(["r:/", "r:(shop)/products/[id]", "e:RootLayout", "e:Product", "e:Card", "e:Price"]);
    // nothing on screen shown: down to the page
    expect(labels()).toEqual(["r:/", "r:(shop)/products/[id]", "e:RootLayout", "e:Product"]);
    // the file shown: its component on screen
    expect(labels(s.nodes[id("Card")]!.moduleId)).toEqual(["r:/", "r:(shop)/products/[id]", "e:RootLayout", "e:Product", "e:Card"]);
  });
});

// Routes under a locale a proxy fills in: app/[var1]/[lang]/test, app/[var1]/[lang]/page, and a direct /[a]/[b]/[c].
async function localeApp(): Promise<Snapshot> {
  const dir = mkdtempSync(join(tmpdir(), "pv-preview-locale-"));
  const write = (f: string, text: string) => {
    mkdirSync(join(dir, f, ".."), { recursive: true });
    writeFileSync(join(dir, f), text);
  };
  write("package.json", JSON.stringify({ name: "l", dependencies: { react: "*", next: "*" } }));
  write("app/layout.tsx", "export default function RootLayout({ children }: { children: React.ReactNode }) {\n  return <html><body>{children}</body></html>;\n}\n");
  write("app/[var1]/[lang]/test/page.tsx", "export default function TestPage() {\n  return <main />;\n}\n");
  write("app/[var1]/[lang]/page.tsx", "export default function TenantHome() {\n  return <main />;\n}\n");
  write("app/shop/[x]/[y]/page.tsx", "export default function Shop() {\n  return <main />;\n}\n");
  try {
    return await scan(dir, { cache: false, types: false, mergeSingleExport: false });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
let localeCached: Promise<Snapshot> | undefined;
const loadLocale = () => (localeCached ??= localeApp());

describe("hidden route segments", () => {
  test("leaving parameters out of a pattern", () => {
    expect(hiddenMatch("/[var1]/[lang]/test", "/something/test")).toBeUndefined();
    expect(hiddenMatch("/[var1]/[lang]/test", "/something/test", new Set(), 1)).toEqual(["lang"]);
    expect(hiddenMatch("/[var1]/[lang]/test", "/something/test", new Set(["lang"]))).toEqual(["lang"]);
    // a locale's name goes first when either could be left out
    expect(hiddenMatch("/[a]/[locale]", "/x", new Set(), 1)).toEqual(["locale"]);
    expect(hiddenMatch("/[var1]/[lang]/test", "/something/en/test")).toEqual([]);
  });

  test("a path without the proxy's segment matches its route, inferred", async () => {
    const s = await loadLocale();
    const hit = resolveRoute(s, "/something/test", { lang: "de" });
    expect(hit?.route.route?.url).toBe("/[var1]/[lang]/test");
    expect(hit?.params).toEqual([
      { name: "var1", value: "something" },
      { name: "lang", value: "de", hidden: "inferred" },
    ]);
    // as written still wins when nothing is declared
    expect(resolveRoute(s, "/something/en/test")?.params).toEqual([
      { name: "var1", value: "something" },
      { name: "lang", value: "en" },
    ]);
  });

  test("declared hidden parameters win over a route taking the path as written", async () => {
    const s = await loadLocale();
    // `/acme/test` as written is /[var1]/[lang] with lang = "test", no locale: the test page instead
    expect(routeAt(s, "/acme/test")?.route?.url).toBe("/[var1]/[lang]/test");
    // a locale-looking value as written stays as written
    expect(routeAt(s, "/acme/de")?.route?.url).toBe("/[var1]/[lang]");
    // /shop/1: /shop/[x]/[y] with one left out, the first (a proxy prefixes) unless [y] is declared
    expect(resolveRoute(s, "/shop/1")?.params.map((p) => `${p.name}:${p.hidden ?? "-"}`)).toEqual(["x:inferred", "y:-"]);
    expect(resolveRoute(s, "/shop/1", { hidden: { y: "" } })?.params).toEqual([
      { name: "x", value: "1" },
      { name: "y", value: "", hidden: "set" },
    ]);
    // [lang] declared, with its value
    const hit = resolveRoute(s, "/acme/test", { hidden: { lang: "pl" } });
    expect(hit?.route.route?.url).toBe("/[var1]/[lang]/test");
    expect(hit?.params.find((p) => p.name === "lang")).toEqual({ name: "lang", value: "pl", hidden: "set" });
    // a URL showing the declared parameter still matches
    expect(routeAt(s, "/acme/en/test", { hidden: { lang: "" } })?.route?.url).toBe("/[var1]/[lang]/test");
    expect(routeParamNames(s)).toEqual(["lang", "var1", "x", "y"]);
  });
});
