import type { CacheInfo, NodeId } from "@pervidere/schema";
import type { GraphContext } from "../types.ts";

/** cacheLife profiles (Next 16): revalidate / expire in seconds. */
const CACHE_LIFE: Record<string, { revalidate: number; expire: number }> = {
  seconds: { revalidate: 1, expire: 60 },
  minutes: { revalidate: 60, expire: 3600 },
  hours: { revalidate: 3600, expire: 86400 },
  days: { revalidate: 86400, expire: 604800 },
  weeks: { revalidate: 604800, expire: 2592000 },
  max: { revalidate: 2592000, expire: 31536000 },
  default: { revalidate: 900, expire: 31536000 },
};

/**
 * A declaration's "use cache" scope: its own directive (`"use cache"`, `"use cache: remote"`…) or its
 * file's; cacheLife (a profile or `{ revalidate, expire }`) and cacheTag from its body.
 */
export function cacheInfoOf(own: string[], file: string[], life?: string, tags?: string[]): CacheInfo | undefined {
  const pick = (ds: string[]) => ds.find((d) => /^use cache(:\s*\w+)?$/.test(d));
  const directive = pick(own) ?? pick(file);
  if (!directive) return undefined;
  const v = directive.split(":")[1]?.trim();
  const variant: CacheInfo["variant"] = v === "remote" ? "remote" : v === "private" ? "private" : "default";
  let times = CACHE_LIFE[life ?? "default"];
  if (life && !times && life.startsWith("{")) {
    const num = (k: string) => Number(new RegExp(`${k}\\s*:\\s*(\\d+)`).exec(life)?.[1] ?? NaN);
    times = { revalidate: num("revalidate"), expire: num("expire") };
  }
  return {
    variant,
    scope: pick(own) ? "function" : "file",
    life,
    revalidate: Number.isFinite(times?.revalidate) ? times!.revalidate : undefined,
    expire: Number.isFinite(times?.expire) ? times!.expire : undefined,
    tags: tags?.length ? tags : undefined,
  };
}

/** 3600 → "1h", 86400 → "1d". */
export function seconds(n: number): string {
  if (n % 86400 === 0) return `${n / 86400}d`;
  if (n % 3600 === 0) return `${n / 3600}h`;
  if (n % 60 === 0) return `${n / 60}m`;
  return `${n}s`;
}

/** revalidateTag / updateTag("x") → every "use cache" declaration tagged "x". */
export function addInvalidations({ nodes, addEdge }: GraphContext) {
  const byTag = new Map<string, NodeId[]>();
  for (const n of Object.values(nodes)) for (const t of n.next?.cache?.tags ?? []) (byTag.get(t) ?? byTag.set(t, []).get(t)!).push(n.id);
  for (const n of Object.values(nodes)) {
    for (const inv of n.next?.invalidates ?? []) {
      for (const to of byTag.get(inv.tag) ?? []) addEdge({ from: n.id, to, kind: "invalidates", specifiers: [inv.tag], via: undefined }, `invalidates\0${n.id}\0${to}\0${inv.tag}`);
    }
  }
}
