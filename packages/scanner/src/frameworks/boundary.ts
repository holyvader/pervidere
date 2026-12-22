import type { ModuleType } from "@pervidere/schema";
import type { FileExtract } from "../extract/types.ts";
import type { GraphContext } from "./types.ts";

/*
 * Server / client boundaries, shared by adapters: walks over value imports, and the final marking of
 * files and their declarations.
 */

export const isClientFile = (f: FileExtract) => f.directives.includes("use client");
export const isServerFile = (f: FileExtract) => f.directives.includes("use server") || f.serverOnly;

const valueImports = (f: FileExtract) =>
  f.imports.filter((i) => i.type !== "type-only" && i.resolved?.kind === "local").map((i) => (i.resolved as { path: string }).path);

/** Adds every file reachable from `starts` by value imports to `set`, not entering files `stop` says. */
export function reach(files: Map<string, FileExtract>, starts: string[], set: Set<string>, stop: (f: FileExtract) => boolean) {
  const queue = [...starts];
  while (queue.length) {
    const p = queue.pop()!;
    if (set.has(p)) continue;
    const f = files.get(p);
    if (!f) continue;
    set.add(p);
    for (const next of valueImports(f)) {
      const nf = files.get(next);
      if (nf && !stop(nf)) queue.push(next);
    }
  }
}

/**
 * The default for a client-rendered app: everything runs in the browser, except files the
 * framework names as server entry points (`isServerRoot`: API routes, middleware…), `"use server"` /
 * `server-only` files, and what only they import.
 */
export function clientAppBoundaries(ctx: GraphContext, isServerRoot: (f: FileExtract) => boolean) {
  const server = new Set<string>();
  const client = new Set<string>();
  for (const f of ctx.files.values()) if (isServerRoot(f) || isServerFile(f)) reach(ctx.files, [f.absPath], server, isClientFile);
  for (const f of ctx.files.values()) if (!server.has(f.absPath) || isClientFile(f)) client.add(f.absPath);
  markModuleTypes(ctx, server, client);
}

/** Puts `moduleType` on files and their declarations: directives first, then which side reached them. */
export function markModuleTypes(ctx: GraphContext, server: Set<string>, client: Set<string>) {
  for (const f of ctx.files.values()) {
    let t: ModuleType | undefined;
    if (isClientFile(f)) t = "client";
    else if (f.directives.includes("use server") || f.serverOnly) t = "server";
    else if (server.has(f.absPath) && client.has(f.absPath)) t = "shared";
    else if (server.has(f.absPath)) t = "server";
    else if (client.has(f.absPath)) t = "client";
    const mid = ctx.moduleId(f.absPath);
    if (!t) continue;
    ctx.nodes[mid]!.moduleType = t;
    for (const d of f.decls) {
      const n = ctx.nodes[`${mid}#${d.local}`];
      if (n) n.moduleType = t;
    }
  }
}
