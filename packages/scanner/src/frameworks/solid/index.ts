import type { NodeId, RouteInfo, SegmentKind } from "@pervidere/schema";
import type { FileExtract } from "../../extract/types.ts";
import { addCodeRoutes } from "../code-routes/index.ts";
import { matchNavigations } from "../react-router/index.ts";
import type { FrameworkAdapter, GraphContext } from "../types.ts";

/**
 * Solid: components are read as React's are (`<Show>`, `<For>` and the like as conditions: react/jsx.ts).
 * Solid Router's routes in code, and SolidStart's files in `src/routes`: `about.tsx`, `users/[id].tsx`,
 * `(auth)/login.tsx`; `users.tsx` next to `users/` is the layout around them; a file that exports
 * `GET`, `POST`… answers requests.
 */
export const solidAdapter: FrameworkAdapter<{ declared: boolean; start: boolean }> = {
  id: "solid",
  name: "Solid",
  version: 1,
  detect: (p) => ({ declared: !!p.deps["solid-js"] && !p.deps.react, start: !!p.deps["@solidjs/start"] }),
  listed: (f) => f.declared,
  label: (f) => (f.declared ? (f.start ? "solidstart" : "solid") : undefined),
  serverFile: (f) => FILE.test(f.absPath) && f.exports.some((e) => METHODS.test(e.exported)) && !f.exports.some((e) => e.exported === "default"),
  graph: (ctx) => {
    addCodeRoutes(ctx, "solid-router");
    addFileRoutes(ctx);
  },
};

const FILE = /^(.*\/src\/routes)\/(.+)\.[jt]sx?$/;
const METHODS = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/;
const kindOf = (seg: string): SegmentKind => (/^\(.*\)$/.test(seg) ? "group" : /^\[\.\.\./.test(seg) ? "catchAll" : /^\[\[/.test(seg) ? "optional" : seg.includes("[") ? "dynamic" : "static");

function addFileRoutes(ctx: GraphContext) {
  const { files, nodes, addEdge, moduleId, rel } = ctx;
  // (the app says it reads its routes from files: `<FileRoutes />`)
  if (![...files.values()].some((f) => f.imports.some((i) => /^(@solidjs\/start|solid-start)(\/router)?$/.test(i.specifier) && i.names.some((n) => n.imported === "FileRoutes")))) return;
  const found: { root: string; path: string[]; f: FileExtract }[] = [];
  for (const f of files.values()) {
    const m = FILE.exec(f.absPath);
    const page = f.exports.some((e) => e.exported === "default");
    if (m && !/\.(test|spec|d)$/.test(m[2]!) && (page || f.exports.some((e) => METHODS.test(e.exported)))) found.push({ root: m[1]!, path: m[2]!.split("/"), f });
  }
  found.sort((a, b) => a.path.join("/").localeCompare(b.path.join("/")));
  const byPath = new Map(found.map((x) => [`${x.root}/${x.path.join("/")}`, x]));
  const roots = new Set(found.map((x) => x.root));
  const idOf = (x: (typeof found)[number]): NodeId => `route:${roots.size > 1 ? `${rel(x.root)}:` : ""}/${parentOf(x) ? x.path.join("/") : x.path.join("/").replace(/(^|\/)index$/, "")}`;
  const parentOf = (x: (typeof found)[number]) => {
    for (let n = x.path.length - 1; n > 0; n--) {
      const up = byPath.get(`${x.root}/${x.path.slice(0, n).join("/")}`);
      if (up) return up;
    }
    return undefined;
  };
  const holds = new Set(found.map(parentOf));
  const pages: { id: NodeId; segs: string[]; kind: RouteInfo["kind"] }[] = [];
  for (const x of found) {
    const { f } = x;
    const segs = x.path.at(-1) === "index" ? x.path.slice(0, -1) : x.path;
    const shown = segs.filter((s) => kindOf(s) !== "group");
    const url = "/" + shown.map((s) => s.replace(/^\[\[([\w-]+)\]\]$/, "[$1]?")).join("/");
    const methods = f.exports.map((e) => e.exported).filter((e) => METHODS.test(e));
    const page = f.exports.some((e) => e.exported === "default");
    const kind: RouteInfo["kind"] = !page ? "api" : holds.has(x) ? "segment" : "page";
    const role = kind === "api" ? "route" : kind === "segment" ? "layout" : "page";
    const id = idOf(x);
    const parent = parentOf(x);
    const last = segs.at(-1) ?? "";
    const component = page ? ctx.exportOf(f.absPath, "default") : undefined;
    nodes[id] = {
      id,
      kind: "route",
      name: kindOf(last) === "group" ? `${url} ${last}` : url,
      filePath: rel(f.absPath),
      absPath: f.absPath,
      route: {
        router: "solidstart",
        url,
        segment: last,
        segmentKind: segs.length ? kindOf(last) : "root",
        params: shown.flatMap((s) => [...s.matchAll(/\[\[?(?:\.\.\.)?([\w-]+)/g)].map((m) => m[1]!)),
        kind,
        files: { [role]: component ?? moduleId(f.absPath) },
        ...(methods.length ? { methods } : {}),
        ...(parent ? { parent: idOf(parent) } : {}),
      },
    };
    if (parent) addEdge({ from: idOf(parent), to: id, kind: "routeChild" });
    addEdge({ from: id, to: moduleId(f.absPath), kind: "routeFile" });
    nodes[moduleId(f.absPath)]!.role = role;
    if (component && nodes[component]) nodes[component]!.role = role;
    if (kind !== "segment") pages.push({ id, kind, segs: shown.map((s) => (/^\[\.\.\./.test(s) ? "*" : s.replace(/^\[\[([\w-]+)\]\]$/, ":$1?").replace(/\[([\w-]+)\]/g, ":$1"))) });
  }
  if (pages.length) matchNavigations(ctx, pages);
}
