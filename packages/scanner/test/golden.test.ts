import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Snapshot } from "@pervidere/schema";
import { scan } from "../src/scan.ts";
import { ANGULAR_FILES } from "./angularFixtures.ts";
import { BACKEND_PROJECTS } from "./backendFixtures.ts";
import { ELECTRON_FILES } from "./electronFixtures.ts";
import { MODEL_PROJECTS } from "./modelFixtures.ts";
import { NEST_FILES } from "./nestFixtures.ts";
import { SOLID_PROJECTS } from "./solidFixtures.ts";
import { SVELTE_FILES } from "./svelteFixtures.ts";
import { VUE_PROJECTS } from "./vueFixtures.ts";
import { DB_PROJECTS } from "./databaseFixtures.ts";
import { CODE_ROUTE_PROJECTS } from "./codeRoutesFixtures.ts";
import { REACT_ROUTER_PROJECTS } from "./reactRouterFixtures.ts";
import { TANSTACK_FILES } from "./tanstack.test.ts";

/*
 * Golden snapshots: whole scans of small projects covering every framework rule the scanner knows
 * (React, the Next.js App and Pages Routers, middleware, rendering, Cache Components, TanStack Router,
 * React Query / tRPC / HTTP clients), compared to the JSON kept in test/golden. Any change to what a
 * scan holds fails here. Moving framework rules into adapters must keep these byte-identical.
 * After an intended change: `PERVIDERE_UPDATE_GOLDEN=1 bun test packages/scanner/test/golden.test.ts`.
 */

const fixture = (name: string) => new URL(`../../fixtures/${name}/`, import.meta.url).pathname;
const goldenDir = new URL("./golden/", import.meta.url).pathname;
const UPDATE = process.env.PERVIDERE_UPDATE_GOLDEN === "1";

const LAYOUT = `export default function L({ children }: { children: unknown }) { return <html>{children as never}</html>; }`;
const ALIAS = `{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./*"] } } }`;

export const GOLDEN_PROJECTS: Record<string, Record<string, string>> = {
  "next-routes": {
    "package.json": `{ "name": "r", "dependencies": { "next": "16" } }`,
    "app/layout.tsx": LAYOUT,
    "app/(marketing)/layout.tsx": `export default function M({ children }: { children: unknown }) { return <div>{children as never}</div>; }`,
    "app/(marketing)/page.tsx": `import Link from "next/link";\nimport { useRouter } from "next/navigation";\nexport default function Home({ slug }: { slug: string }) {\n  const router = useRouter();\n  return <><Link href="/blog/new">new</Link><Link href={\`/blog/\${slug}\`}>post</Link><a href="/docs/a/b?x=1">docs</a><button onClick={() => router.push("/dashboard")} /></>;\n}`,
    "app/blog/[slug]/page.tsx": `import { redirect } from "next/navigation";\nexport default async function Post() { const r = await fetch("/api/posts"); if (!r.ok) redirect("/"); return <p />; }`,
    "app/blog/[slug]/loading.tsx": `export default function L() { return <p>…</p>; }`,
    "app/blog/[slug]/error.tsx": `"use client";\nexport default function E() { return <p>!</p>; }`,
    "app/blog/new/page.tsx": `import { revalidatePath } from "next/cache";\nexport default function New() { async function save() { "use server"; revalidatePath("/blog/new"); } return <form action={save} />; }`,
    "app/blog/@modal/default.tsx": `export default function D() { return null; }`,
    "app/docs/[[...slug]]/page.tsx": `export default function Docs() { return <p />; }`,
    "app/shop/[...all]/page.tsx": `export default function All() { return <p />; }`,
    "app/@modal/default.tsx": `export default function D() { return null; }`,
    "app/@modal/(.)blog/[slug]/page.tsx": `export default function Quick() { return <dialog />; }`,
    "app/dashboard/page.tsx": `export default function D() { return <p />; }`,
    "app/dashboard/[team]/page.tsx": `export default function T() { return <p />; }`,
    "app/not-found.tsx": `export default function NF() { return <p>404</p>; }`,
    "app/api/posts/route.ts": `export async function GET() { return Response.json([]); }\nexport async function POST() { return Response.json({}); }`,
    "proxy.ts": `import { NextResponse, type NextRequest } from "next/server";\nexport function proxy(req: NextRequest) {\n  if (!req.cookies.get("s")) return NextResponse.redirect(new URL("/", req.url));\n  return NextResponse.rewrite(new URL("/dashboard", req.url));\n}\nexport const config = { matcher: ["/dashboard/:path*", { source: "/api/:path+", has: [{ type: "header", key: "x-key" }], missing: [{ type: "cookie", key: "skip", value: "1" }] }] };`,
  },
  "next-render": {
    "package.json": `{ "name": "r", "dependencies": { "next": "16" } }`,
    "tsconfig.json": ALIAS,
    "app/layout.tsx": LAYOUT,
    "app/page.tsx": `import { Buy } from "@/components/Buy";\nexport default function Home() { return <Buy />; }`,
    "components/Buy.tsx": `"use client";\nimport { useState } from "react";\nimport { order } from "@/lib/actions";\nexport function Buy() { const [n, setN] = useState(0); return <button onClick={() => { setN(n + 1); order(); }} />; }`,
    "lib/actions.ts": `"use server";\nimport { cookies } from "next/headers";\nexport async function order() { (await cookies()).set("x", "1"); }`,
    "app/account/page.tsx": `import { Greeting } from "@/components/Greeting";\nexport default function Account() { return <Greeting />; }`,
    "components/Greeting.tsx": `import { UserName } from "./UserName";\nexport function Greeting() { return <p>Hi <UserName /></p>; }`,
    "components/UserName.tsx": `import { cookies } from "next/headers";\nexport async function UserName() { return <b>{(await cookies()).get("name")?.value}</b>; }`,
    "app/news/page.tsx": `export const revalidate = 60;\nexport default async function News() { const r = await fetch("https://x.dev/news"); return <p>{String(r.ok)}</p>; }`,
    "app/live/page.tsx": `export default async function Live() { const r = await fetch("https://x.dev/live", { cache: "no-store" }); return <p>{String(r.ok)}</p>; }`,
    "app/posts/[slug]/page.tsx": `export function generateStaticParams() { return [{ slug: "a" }]; }\nexport default function Post() { return <p />; }`,
    "app/admin/layout.tsx": `export const dynamic = "force-dynamic";\nexport default function A({ children }: { children: unknown }) { return <div>{children as never}</div>; }`,
    "app/admin/page.tsx": `export default function Admin() { return <p />; }`,
    "app/api/feed/route.ts": `export const dynamic = "force-static";\nexport function GET() { return Response.json([]); }`,
    "app/api/me/route.ts": `export function GET() { return Response.json({}); }`,
    "app/search/page.tsx": `export default async function Search({ searchParams }: { searchParams: Promise<{ q?: string }> }) { const { q } = await searchParams; return <p>{q}</p>; }`,
  },
  "next-cache": {
    "package.json": `{ "name": "c", "dependencies": { "next": "16" } }`,
    "next.config.ts": `const config = { cacheComponents: true };\nexport default config;`,
    "tsconfig.json": ALIAS,
    "app/layout.tsx": LAYOUT,
    "lib/catalog.ts": `import { cacheLife, cacheTag } from "next/cache";\nexport async function getDeals() { "use cache"; cacheLife("hours"); cacheTag("deals", "products"); return [1]; }\nexport async function getStock() { "use cache: remote"; cacheLife({ revalidate: 60, expire: 600 }); cacheTag("stock"); return 3; }`,
    "lib/cached-file.ts": `"use cache";\nexport async function getBanner() { return "hi"; }`,
    "lib/actions.ts": `"use server";\nimport { revalidateTag, updateTag } from "next/cache";\nexport async function refresh() { revalidateTag("deals", "max"); updateTag("stock"); }`,
    "app/deals/page.tsx": `import { getDeals, getStock } from "@/lib/catalog";\nexport default async function Deals() { await getDeals(); await getStock(); return <p />; }`,
    "app/account/page.tsx": `import { Suspense } from "react";\nimport { cookies } from "next/headers";\nasync function Who() { return <p>{(await cookies()).get("n")?.value}</p>; }\nexport default function Account() { return <Suspense fallback={null}><Who /></Suspense>; }`,
    "app/feed/page.tsx": `export default async function Feed() { const r = await fetch("https://x.dev/feed"); return <p>{String(r.ok)}</p>; }`,
    "app/feed/loading.tsx": `export default function L() { return <p>…</p>; }`,
    "app/me/page.tsx": `import { headers } from "next/headers";\nexport const instant = false;\nexport default async function Me() { return <p>{(await headers()).get("ua")}</p>; }`,
    "app/broken/page.tsx": `import { cookies } from "next/headers";\nexport default async function Broken() { return <p>{(await cookies()).get("x")?.value}</p>; }`,
    "app/client/page.tsx": `"use client";\nimport { useEffect } from "react";\nexport default function C() { useEffect(() => { fetch("/api/x"); }, []); return <p />; }`,
  },
  "next-pages": {
    "package.json": `{ "name": "p", "dependencies": { "next": "14" } }`,
    "pages/_app.tsx": `export default function App({ Component, pageProps }: { Component: () => unknown; pageProps: object }) { return <Component {...pageProps} />; }`,
    "pages/index.tsx": `import Link from "next/link";\nimport dynamic from "next/dynamic";\nconst Chart = dynamic(() => import("../components/Chart"));\nexport default function Home() { return <main><Link href="/about">about</Link><Chart /></main>; }`,
    "pages/about.tsx": `export default function About() { return <p />; }`,
    "pages/404.tsx": `export default function NF() { return <p />; }`,
    "pages/api/hello.ts": `export default function handler() { return null; }`,
    "components/Chart.tsx": `export default function Chart() { return <svg />; }`,
    "middleware.ts": `export function middleware() {}`,
  },
  "react-libs": {
    "package.json": `{ "name": "l", "dependencies": { "react": "19", "@tanstack/react-query": "5", "axios": "1" } }`,
    "src/main.tsx": `import { createRoot } from "react-dom/client";\nimport { App } from "./App";\ncreateRoot(document.body).render(<App />);`,
    "src/App.tsx": `import { lazy, Suspense, memo, forwardRef, createContext, useContext } from "react";\nimport { Users } from "./Users";\nconst Settings = lazy(() => import("./Settings"));\nexport const Theme = createContext("light");\nconst Box = memo(forwardRef<HTMLDivElement, { label: string }>(function Box({ label }, ref) { return <div ref={ref}>{label}</div>; }));\nexport function App({ admin, items }: { admin?: boolean; items: string[] }) {\n  const theme = useContext(Theme);\n  if (!items.length) return null;\n  return <Theme.Provider value={theme}>{admin ? <Suspense fallback={null}><Settings /></Suspense> : <Users />}{items.map((i) => <Box key={i} label={i} />)}</Theme.Provider>;\n}`,
    "src/Settings.tsx": `import { Component } from "react";\nexport default class Settings extends Component<{ title?: string }> { render() { return <section>{this.props.title}</section>; } }`,
    "src/Users.tsx": `import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";\nimport axios from "axios";\nimport { trpc } from "./trpc";\nexport function useUsers() { return useQuery({ queryKey: ["users"], queryFn: () => axios.get("/api/users") }); }\nexport function Users() {\n  const q = useUsers();\n  const qc = useQueryClient();\n  const m = useMutation({ mutationFn: () => fetch("/api/users", { method: "POST" }), onSuccess: () => qc.invalidateQueries({ queryKey: ["users"] }) });\n  const me = trpc.user.byId.useQuery({ id: 1 });\n  return <ul onClick={() => m.mutate()}>{q.data ? <li>{String(me.data)}</li> : null}</ul>;\n}`,
    "src/trpc.ts": `export const trpc = {} as any;`,
  },
  tanstack: TANSTACK_FILES,
  ...REACT_ROUTER_PROJECTS,
  ...CODE_ROUTE_PROJECTS,
  angular: ANGULAR_FILES,
  ...DB_PROJECTS,
  ...VUE_PROJECTS,
  sveltekit: SVELTE_FILES,
  ...BACKEND_PROJECTS,
  nestjs: NEST_FILES,
  electron: ELECTRON_FILES,
  ...MODEL_PROJECTS,
  ...SOLID_PROJECTS,
};

/** What a scan holds, without what changes from run to run (times, folders) or by version (refresh.test checks scanVersion). */
export function normalize(s: Snapshot): unknown {
  const { createdAt: _c, rootDir: _r, stats: _s, scanVersion: _v, ...rest } = s;
  const nodes = Object.fromEntries(
    Object.entries(s.nodes)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, n]) => {
        const { absPath: _a, ...keep } = n;
        return [id, keep];
      }),
  );
  return { ...rest, nodes };
}

function writeProject(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "pv-golden-"));
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), t);
  }
  return dir;
}

function compare(name: string, s: Snapshot) {
  const text = JSON.stringify(normalize(s), null, 1) + "\n";
  const path = join(goldenDir, `${name}.json`);
  if (UPDATE || !existsSync(path)) {
    writeFileSync(path, text);
    return;
  }
  // parsed: key order doesn't matter to readers, and a failure shows a readable diff
  expect(JSON.parse(text)).toEqual(JSON.parse(readFileSync(path, "utf8")));
}

describe("golden snapshots", () => {
  for (const name of ["next-app", "react-app"]) {
    for (const merge of [false, true]) {
      test(`${name}${merge ? " (merged)" : ""}`, async () => {
        compare(`${name}${merge ? "-merged" : ""}`, await scan(fixture(name), { cache: false, types: false, mergeSingleExport: merge }));
      });
    }
  }
  for (const [name, files] of Object.entries(GOLDEN_PROJECTS)) {
    test(name, async () => {
      const dir = writeProject(files);
      try {
        compare(name, await scan(dir, { cache: false, types: false, mergeSingleExport: false }));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});
