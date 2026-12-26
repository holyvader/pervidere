import type { NodeId, RouteInfo, SegmentKind } from "@pervidere/schema";
import type { FileExtract } from "../../extract/types.ts";
import { matchNavigations } from "../react-router/index.ts";
import type { FrameworkAdapter, GraphContext } from "../types.ts";

/**
 * Svelte: `.svelte` files are read by file.ts and template.ts. SvelteKit: `src/routes/`, a route per
 * folder: `+page.svelte` with its `load` (`+page.ts`, `+page.server.ts`) and actions, `+layout.svelte`
 * around the folders in it, `+error.svelte`, `+server.ts` (a method per export). An app's routes
 * folder is known by its files, so one inside a monorepo is found too.
 */
export const svelteAdapter: FrameworkAdapter<{ declared: boolean; kit: boolean }> = {
  id: "svelte",
  name: "Svelte",
  version: 1,
  detect: (p) => {
    const has = (d: string) => !!p.deps[d] || (!p.deps.react && !p.deps.vue && !!p.above[d]);
    return { declared: has("svelte") || has("@sveltejs/kit"), kit: has("@sveltejs/kit") };
  },
  listed: (f) => f.declared,
  label: (f) => (f.declared ? (f.kit ? "sveltekit" : "svelte") : undefined),
  serverFile: (f) => /\/\+server\.[jt]s$|\/[^/]+\.server\.[jt]s$|\/src\/lib\/server\//.test(f.absPath),
  graph: (ctx) => addKitRoutes(ctx),
};

const FILE = /^(.*\/src\/routes)(\/.*)?\/\+(page|layout|error|server)(@[^.]*)?(\.server)?\.(svelte|[jt]s)$/;
const METHODS = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|fallback)$/;
const kindOf = (seg: string): SegmentKind => (/^\(.*\)$/.test(seg) ? "group" : /^\[\.\.\./.test(seg) ? "catchAll" : /^\[\[/.test(seg) ? "optional" : seg.includes("[") ? "dynamic" : "static");

interface Folder {
  root: string;
  path: string;
  files: Partial<Record<string, FileExtract>>;
}

function addKitRoutes(ctx: GraphContext) {
  const { files, nodes, addEdge, moduleId, rel } = ctx;
  const folders = new Map<string, Folder>();
  for (const f of files.values()) {
    const m = FILE.exec(f.absPath);
    if (!m) continue;
    const [, root, path = "", what, , server, ext] = m;
    const key = `${root}${path}`;
    const folder = folders.get(key) ?? folders.set(key, { root: root!, path, files: {} }).get(key)!;
    folder.files[ext === "svelte" ? what! : what === "server" ? "server" : `${what}${server ? ".server" : ""}.load`] = f;
  }
  if (!folders.size) return;
  const roots = new Set([...folders.values()].map((f) => f.root));
  const idOf = (f: Folder): NodeId => `route:${roots.size > 1 ? `${rel(f.root)}:` : ""}${f.path || "/"}`;
  const pages: { id: NodeId; segs: string[]; kind: RouteInfo["kind"] }[] = [];
  const exported = (f: FileExtract | undefined, name: string) => (f?.exports.some((e) => e.exported === name) ? ctx.exportOf(f.absPath, name) : undefined);
  for (const [key, folder] of [...folders].sort(([a], [b]) => a.localeCompare(b))) {
    const { files: own } = folder;
    const segs = folder.path.split("/").filter(Boolean);
    const shown = segs.filter((s) => kindOf(s) !== "group");
    const url = "/" + shown.map((s) => s.replace(/=\w+(?=\])/g, "").replace(/^\[\[([\w-]+)\]\]$/, "[$1]?")).join("/");
    let parent: Folder | undefined;
    for (let up = key.slice(0, key.lastIndexOf("/")); up.length >= folder.root.length && key !== folder.root; up = up.slice(0, up.lastIndexOf("/")))
      if ((parent = folders.get(up))) break;
    const main = own.page ?? own.server ?? own.layout ?? Object.values(own)[0]!;
    const methods = own.server?.exports.map((e) => e.exported).filter((e) => METHODS.test(e));
    const page = own.page ?? own["page.server.load"];
    const kind: RouteInfo["kind"] = page ? "page" : own.server ? "api" : "segment";
    const last = segs.at(-1) ?? "";
    const id = idOf(folder);
    const roles: Record<string, NodeId | undefined> = {
      page: own.page && moduleId(own.page.absPath),
      layout: own.layout && moduleId(own.layout.absPath),
      error: own.error && moduleId(own.error.absPath),
      route: own.server && moduleId(own.server.absPath),
      loader: exported(own["page.load"], "load"),
      "loader (server)": exported(own["page.server.load"], "load"),
      "layout loader": exported(own["layout.load"], "load"),
      "layout loader (server)": exported(own["layout.server.load"], "load"),
      action: exported(own["page.server.load"], "actions"),
    };
    nodes[id] = {
      id,
      kind: "route",
      name: kindOf(last) === "group" ? `${url} ${last}` : url,
      filePath: rel(main.absPath),
      absPath: main.absPath,
      route: {
        router: "sveltekit",
        url,
        segment: last,
        segmentKind: segs.length ? kindOf(last) : "root",
        params: shown.flatMap((s) => [...s.matchAll(/\[\[?(?:\.\.\.)?([\w-]+)/g)].map((m) => m[1]!)),
        kind,
        files: Object.fromEntries(Object.entries(roles).filter(([, v]) => v)),
        ...(methods?.length ? { methods } : {}),
        ...(parent ? { parent: idOf(parent) } : {}),
      },
    };
    if (parent) addEdge({ from: idOf(parent), to: id, kind: "routeChild" });
    for (const [what, f] of Object.entries(own)) {
      addEdge({ from: id, to: moduleId(f!.absPath), kind: "routeFile" });
      const role = what === "page" ? "page" : what === "layout" ? "layout" : what === "error" ? "error" : what === "server" ? "route" : undefined;
      if (!role) continue;
      nodes[moduleId(f!.absPath)]!.role = role;
      for (const d of f!.decls) {
        const n = nodes[ctx.declId(f!.absPath, d.local)];
        if (n?.exportNames?.includes("default")) n.role = role;
      }
    }
    if (kind !== "segment") pages.push({ id, kind, segs: shown.map((s) => (/^\[\.\.\./.test(s) ? "*" : s.replace(/^\[\[([\w-]+)(?:=\w+)?\]\]$/, ":$1?").replace(/\[([\w-]+)(?:=\w+)?\]/g, ":$1"))) });
  }
  if (pages.length) matchNavigations(ctx, pages);
}
