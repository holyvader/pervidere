import type { GraphNode, Snapshot } from "@pervidere/schema";
import { nodesOf } from "./perProject.ts";

/*
 * A server's endpoints written in code (Express, Fastify, Hono, Koa, Nest…): the ones a file has,
 * several in one, and whether a project is only a server. Pure: tested in test/served.test.ts.
 */

/** An endpoint a server declares in code (not a file of an `api` folder, which is its own). */
export const isServed = (n: GraphNode | undefined): boolean => n?.kind === "route" && n.route?.kind === "api" && !!n.loc;

const cache = new WeakMap<Snapshot, { byFile: Map<string, string[]>; pages: boolean; served: boolean }>();
/** (Worked out as a project is made ready, lib/snapshotLoad.ts.) */
export function servedIndex(s: Snapshot) {
  let m = cache.get(s);
  if (m) return m;
  const byFile = new Map<string, string[]>();
  let pages = false;
  let served = false;
  for (const n of nodesOf(s.nodes)) {
    if (n.kind === "component" || n.route?.kind === "page") pages = true;
    if (!isServed(n)) continue;
    if (n.route!.router !== "electron") served = true;
    const handler = n.route!.files.route;
    for (const file of new Set([n.filePath, handler ? s.nodes[handler]?.filePath : undefined])) if (file) byFile.set(file, [...(byFile.get(file) ?? []), n.id]);
  }
  for (const list of byFile.values()) list.sort((a, b) => s.nodes[a]!.filePath.localeCompare(s.nodes[b]!.filePath) || s.nodes[a]!.loc!.line - s.nodes[b]!.loc!.line);
  cache.set(s, (m = { byFile, pages, served }));
  return m;
}

const NONE: string[] = [];
/** The endpoints a file declares, or whose handlers it holds, in the order they're written. */
export const servedIn = (s: Snapshot | undefined, file: string | undefined): string[] => (s && file ? (servedIndex(s).byFile.get(file) ?? NONE) : NONE);

/** A server and nothing else: no page and no component, so there's nothing a preview could show. */
export const onlyServes = (s: Snapshot | undefined): boolean => !!s && servedIndex(s).served && !servedIndex(s).pages;

/** What runs for an endpoint, in order: its middlewares, then its handler. */
const ENTRY = /^(canActivate|use|intercept|transform)$/;
export function runsFor(s: Snapshot, n: GraphNode): { id: string; member?: string; role: string }[] {
  const files = Object.entries(n.route?.files ?? {});
  const at = (role: string) => Number(role.split(" ")[1] ?? 1);
  return [
    ...files.filter(([role, id]) => id && role.startsWith("middleware")).sort(([a], [b]) => at(a) - at(b)).map(([role, id]) => {
      // (a guard, a pipe, an interceptor: a class, the one method of it that runs)
      const entry = n.route!.router === "nestjs" ? s.nodes[id!]?.functions?.find((f) => ENTRY.test(f.name))?.name : undefined;
      return { id: id!, role, ...(entry ? { member: entry } : {}) };
    }),
    ...files.filter(([role, id]) => id && role === "route").map(([role, id]) => ({ id: id!, role, ...(n.route!.member ? { member: n.route!.member } : {}) })),
  ];
}

/** `GET /users/:id` */
export const servedName = (n: GraphNode | undefined, id: string): string => (n?.route ? `${n.route.methods?.join(", ") ?? ""} ${n.route.url}`.trim() : id);

/** Why a server has no Live preview. */
export const NO_PAGES = "No Live preview: this project is a server, it has no pages to show";
