import type { NodeId } from "@pervidere/schema";
import type { CodeRef, FileExtract, TrpcItem } from "../../extract/types.ts";
import type { FrameworkAdapter, GraphContext } from "../types.ts";

/** tRPC: every procedure is an API route by its path (`QUERY posts.byId`), and the client's calls of it point there. */
export const trpcAdapter: FrameworkAdapter<{ declared: boolean }> = {
  id: "trpc",
  name: "tRPC",
  version: 1,
  detect: (p) => ({ declared: !!p.deps["@trpc/server"] }),
  listed: (f) => f.declared,
  serverFile: (f) => !!f.trpc,
  graph: addProcedures,
};

const isTest = (path: string) => /\.(test|spec|e2e)\.[cm]?[jt]sx?$|(^|\/)(__tests__|__mocks__)\//.test(path);

function addProcedures(ctx: GraphContext) {
  const { files, nodes, rel, addEdge } = ctx;
  const list = [...files.values()].filter((f) => f.trpc && !isTest(rel(f.absPath))).sort((a, b) => a.absPath.localeCompare(b.absPath));
  if (!list.length) return;
  const find = (f: FileExtract, ref: CodeRef): { f: FileExtract; name: string; item: TrpcItem } | undefined => {
    const o = ctx.originOf(f, ref.local, ref.member) ?? undefined;
    const item = o && !o.ns && o.f.trpc && Object.hasOwn(o.f.trpc, o.local) ? o.f.trpc[o.local] : undefined;
    return item && { f: o!.f, name: o!.local, item };
  };
  const nodeOf = (f: FileExtract, ref: CodeRef | undefined): NodeId | undefined => {
    const t = ref && ctx.resolveRef(f, ref.local, ref.member);
    const n = t && nodes[t.id];
    return n && n.kind !== "external" && n.kind !== "module" && n.kind !== "type" ? n.id : undefined;
  };
  /** What runs first, through the procedures it's built on. */
  const before = (f: FileExtract, i: { base?: CodeRef; uses?: CodeRef[] }, depth = 0): NodeId[] => {
    const base = i.base && depth < 8 ? find(f, i.base) : undefined;
    return [...(base && !("ref" in base.item) && !("items" in base.item) ? before(base.f, base.item, depth + 1) : []), ...(i.uses ?? []).flatMap((u) => nodeOf(f, u) ?? [])];
  };
  // a router no other one holds is where the paths start
  const inner = new Set<string>();
  const key = (f: FileExtract, name: string) => `${f.absPath}\0${name}`;
  const mark = (f: FileExtract, i: TrpcItem) => {
    if ("ref" in i) {
      const t = find(f, i.ref);
      if (t) inner.add(key(t.f, t.name));
    } else if ("items" in i) for (const x of [...Object.values(i.items), ...(i.spread ?? [])]) mark(f, x);
  };
  for (const f of list) for (const i of Object.values(f.trpc!)) mark(f, i);

  const taken = new Map<string, NodeId>();
  const walk = (f: FileExtract, i: TrpcItem, path: string[], depth: number) => {
    if (depth > 20) return;
    if ("ref" in i) {
      const t = find(f, i.ref);
      if (t) walk(t.f, t.item, path, depth + 1);
      return;
    }
    if ("items" in i) {
      for (const [k, x] of Object.entries(i.items)) walk(f, x, [...path, k], depth + 1);
      for (const x of i.spread ?? []) walk(f, x, path, depth + 1);
      return;
    }
    if (!("kind" in i) || !path.length) return;
    const url = path.join(".");
    let id: NodeId = `route:${i.kind} ${url}`;
    if (nodes[id]) {
      if (nodes[id]!.absPath === f.absPath && nodes[id]!.loc!.line === i.line) return;
      id = `${id} ${rel(f.absPath)}`;
      if (nodes[id]) return;
    }
    const handler = nodeOf(f, i.handler);
    const runs = [...new Set(before(f, i))].filter((x) => x !== handler);
    nodes[id] = {
      id,
      kind: "route",
      name: `${i.kind} ${url}`,
      filePath: rel(f.absPath),
      absPath: f.absPath,
      loc: { line: i.line, col: i.col },
      route: { router: "trpc", url, segment: path.at(-1)!, segmentKind: "static", params: [], kind: "api", files: { ...(handler ? { route: handler } : {}), ...Object.fromEntries(runs.map((m, n) => [n ? `middleware ${n + 1}` : "middleware", m])) }, methods: [i.kind] },
    };
    addEdge({ from: id, to: handler ? (nodes[handler]!.moduleId ?? handler) : ctx.moduleId(f.absPath), kind: "routeFile" });
    if (!taken.has(`${i.kind} ${url}`)) taken.set(`${i.kind} ${url}`, id);
  };
  for (const f of list) for (const [name, i] of Object.entries(f.trpc!)) if ("items" in i && !inner.has(key(f, name))) walk(f, i, [], 0);
  if (!taken.size) return;
  for (const n of Object.values(nodes)) {
    if (n.kind === "route") continue;
    for (const c of n.apiCalls ?? []) {
      const to = c.via === "trpc" ? taken.get(`${c.method} ${c.path}`) : undefined;
      if (to) addEdge({ from: n.id, to, kind: "fetches", href: c.path, via: "fetch" }, `fetches\0${n.id}\0${to}`);
    }
  }
}
