import { clientAppBoundaries, isClientFile, isServerFile, markModuleTypes, reach } from "../boundary.ts";
import type { FrameworkAdapter, GraphContext } from "../types.ts";
import { addInvalidations, cacheInfoOf } from "./cache.ts";
import { detectNext, nextRoleOf, type NextFeatures } from "./project.ts";
import { addAppRoutes } from "./routes.ts";

/**
 * Next.js: App and Pages Router roles, App Router routes (segments, navigations matched to them,
 * rendering as `next build` labels it, Cache Components), middleware / proxy matchers, "use cache"
 * scopes and their invalidation, and the server / client boundary.
 */
export const nextAdapter: FrameworkAdapter<NextFeatures> = {
  id: "next",
  name: "Next.js",
  version: 1,
  detect: detectNext,
  label: (f) => (f.appDir ? "next-app" : f.pagesDir ? "next-pages" : "react"),
  snapshot: (f) => (f.appDir ? { next: { cacheComponents: !!f.cacheComponents } } : {}),
  roleOf: nextRoleOf,
  decl(node, d, f) {
    const cache = d.kind === "type" ? undefined : cacheInfoOf(d.directives, f.directives, d.cacheLife, d.cacheTags);
    if (d.dynamicApis || cache || d.invalidates) node.next = { dynamicApis: d.dynamicApis, cache, invalidates: d.invalidates };
  },
  boundaries: (ctx, f) => (f.appDir ? appRouterBoundaries(ctx, f) : clientAppBoundaries(ctx, (file) => isServerRole(nextRoleOf(file.absPath, f, ctx.project)))),
  graph(ctx, f) {
    addInvalidations(ctx);
    if (f.appDir) addAppRoutes(ctx, f);
  },
};

const isServerRole = (role: string | undefined) => role === "api" || role === "middleware";

/**
 * App Router: its files are server by default; `"use client"` files and everything they (value-)import
 * are client; files reached from both sides are shared. A Pages Router beside it renders on the client
 * (its API routes on the server).
 */
function appRouterBoundaries(ctx: GraphContext, f: NextFeatures) {
  const { files } = ctx;
  const server = new Set<string>();
  const client = new Set<string>();
  const serverRoots: string[] = [];
  const clientRoots: string[] = [];
  for (const file of files.values()) {
    const role = nextRoleOf(file.absPath, f, ctx.project);
    if (isClientFile(file)) clientRoots.push(file.absPath);
    else if (role || isServerFile(file)) serverRoots.push(file.absPath);
  }
  // server traversal stops at client boundaries (the client file itself is still "used by" server)
  reach(files, serverRoots, server, isClientFile);
  // client traversal stops at "use server" files (the client only holds references to actions)
  const isActions = (x: { directives: string[] }) => x.directives.includes("use server");
  reach(files, clientRoots, client, isActions);
  if (f.pagesDir) {
    for (const file of files.values()) {
      const role = nextRoleOf(file.absPath, f, ctx.project);
      if (role === "api") reach(files, [file.absPath], server, isClientFile);
      else if (role && file.absPath.startsWith(f.pagesDir + "/")) reach(files, [file.absPath], client, isActions);
    }
  }
  markModuleTypes(ctx, server, client);
}
