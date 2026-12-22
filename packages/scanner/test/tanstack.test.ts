import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Snapshot } from "@pervidere/schema";
import { scan } from "../src/scan.ts";

/** A TanStack Router app (file routes) — also used by the viewer's render-tree test. */
export const TANSTACK_FILES: Record<string, string> = {
  "package.json": `{ "name": "tanstack-app", "dependencies": { "@tanstack/react-router": "1" } }`,
  "src/main.tsx": `import { createRoot } from 'react-dom/client';\nimport { RouterProvider } from '@tanstack/react-router';\nimport { router } from './router';\ncreateRoot(document.body).render(<RouterProvider router={router} />);\n`,
  "src/router.ts": `export const router = {};\n`,
  "src/Root.tsx": `import { Outlet } from '@tanstack/react-router';\nexport function Root() { return <main><Outlet /></main>; }\n`,
  "src/Shell.tsx": `import { Outlet } from '@tanstack/react-router';\nimport { Panel } from './Panel';\nexport function Shell() { return <Panel><Outlet /></Panel>; }\n`,
  "src/Panel.tsx": `export function Panel({ children }: { children: unknown }) { return <section>{children as never}</section>; }\n`,
  "src/Home.tsx": `export function Home() { return <h1 />; }\n`,
  "src/Wiki.tsx": `export function Wiki() { return <article />; }\n`,
  "src/Doc.tsx": `export function Doc() { return <div />; }\n`,
  "src/withHeader.tsx": `export function withHeader(C: () => unknown) { return function Wrapped() { return <header><C /></header>; }; }\n`,
  "src/routes/__root.tsx": `import { createRootRouteWithContext } from '@tanstack/react-router';\nimport { Root } from '../Root';\nexport const Route = createRootRouteWithContext<{}>()({ component: Root });\n`,
  "src/routes/_shell.tsx": `import { createFileRoute } from '@tanstack/react-router';\nimport { Shell } from '../Shell';\nexport const Route = createFileRoute('/_shell')({ component: Shell });\n`,
  "src/routes/_shell/index.tsx": `import { createFileRoute } from '@tanstack/react-router';\nimport { Home } from '../../Home';\nexport const Route = createFileRoute('/_shell/')({ component: Home });\n`,
  "src/routes/_shell/wiki.tsx": `import { createFileRoute } from '@tanstack/react-router';\nimport { Wiki } from '../../Wiki';\nimport { withHeader } from '../../withHeader';\nexport const Route = createFileRoute('/_shell/wiki')({ component: withHeader(Wiki) });\n`,
  "src/routes/_shell/docs/$docId.tsx": `import { createFileRoute } from '@tanstack/react-router';\nimport { Doc } from '../../../Doc';\nexport const Route = createFileRoute('/_shell/docs/$docId')({ component: Doc });\n`,
};

export async function scanTanstack(dir: string): Promise<Snapshot> {
  for (const [path, text] of Object.entries(TANSTACK_FILES)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return scan(dir, { cache: false, types: false, mergeSingleExport: false });
}

let dir: string;
let s: Snapshot;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pv-tanstack-"));
  s = await scanTanstack(dir);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("TanStack Router file routes", () => {
  test("a route per createFileRoute / createRootRoute…: its id, URL (pathless segments out), parent", () => {
    const route = (id: string) => s.nodes[`route:${id}`]?.route;
    expect(Object.values(s.nodes).filter((n) => n.kind === "route").map((n) => n.name).sort()).toEqual(["/_shell", "/_shell/", "/_shell/docs/$docId", "/_shell/wiki", "__root"]);
    expect(route("/_shell/wiki")).toMatchObject({ router: "tanstack", url: "/wiki", parent: "route:/_shell", kind: "page" });
    expect(route("/_shell/")).toMatchObject({ url: "/", parent: "route:/_shell" });
    expect(route("/_shell/docs/$docId")).toMatchObject({ url: "/docs/$docId", params: ["docId"], segmentKind: "dynamic", parent: "route:/_shell" });
    expect(route("/_shell")).toMatchObject({ url: "/", segmentKind: "group", parent: "route:__root__", kind: "segment" });
  });
  test("a route with routes under it holds its component as layout, a leaf as page; a higher-order one around it", () => {
    expect(s.nodes["route:__root__"]?.route?.files).toEqual({ layout: "src/Root.tsx#Root" });
    expect(s.nodes["route:/_shell"]?.route?.files).toEqual({ layout: "src/Shell.tsx#Shell" });
    expect(s.nodes["route:/_shell/wiki"]?.route?.files).toEqual({ page: "src/Wiki.tsx#Wiki" });
    expect(s.nodes["route:/_shell/wiki"]?.route?.wrapper).toBe("src/withHeader.tsx#withHeader");
    expect(s.edges.some((e) => e.kind === "routeChild" && e.from === "route:/_shell" && e.to === "route:/_shell/wiki")).toBe(true);
  });
});
