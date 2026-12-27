import type { DbCall, DbFields } from "@pervidere/schema";
import type { DbArg, FileExtract } from "../../extract/types.ts";
import type { GraphContext } from "../types.ts";

/** Fields touched, table by table, in the order met. */
export class Touched {
  private list = new Map<string, DbFields>();
  add(table: string, fields: string[], extra: Pick<DbFields, "all" | "more" | "relation"> = {}) {
    const key = `${table}|${extra.relation ?? ""}`;
    const known = this.list.get(key) ?? { table, fields: [], ...(extra.relation ? { relation: extra.relation } : {}) };
    known.fields = [...new Set([...known.fields, ...fields])];
    if (extra.all) known.all = true;
    if (extra.more) known.more = true;
    if (known.fields.length || known.all || known.more) this.list.set(key, known);
  }
  get out(): DbFields[] | undefined {
    return this.list.size ? [...this.list.values()] : undefined;
  }
}

/** An argument's keys, names followed to the constants they stand for (in any file), spreads merged; undefined: it isn't an object that can be told. */
export function shapeOf(ctx: GraphContext, f: FileExtract, a: DbArg | undefined, depth = 0): Shape | undefined {
  if (a === undefined || a === true || a === false || a === "?" || depth > 10) return undefined;
  if ("text" in a) return undefined;
  if ("ref" in a) {
    const o = ctx.originOf(f, a.ref);
    const known = o?.f.dbArgs && Object.hasOwn(o.f.dbArgs, o.local) ? o.f.dbArgs[o.local] : undefined;
    return o && known !== undefined ? shapeOf(ctx, o.f, known, depth + 1) : undefined;
  }
  if ("list" in a) {
    const all = a.list.map((x) => shapeOf(ctx, f, x, depth + 1));
    return { keys: new Map(all.flatMap((s) => [...(s?.keys ?? [])])), more: all.some((s) => !s || s.more) };
  }
  const keys = new Map(Object.entries(a.o).map(([k, v]) => [k, { v, f }] as const));
  let more = false;
  for (const s of a.spread ?? []) {
    if (s === false) continue;
    const inner = shapeOf(ctx, f, s, depth + 1);
    if (!inner) more = true;
    else {
      more ||= inner.more;
      for (const [k, v] of inner.keys) if (!keys.has(k)) keys.set(k, v);
    }
  }
  return { keys, more };
}

export const done = (call: DbCall, reads: Touched, writes: Touched, filters: Touched): DbCall => ({ ...call, ...(reads.out ? { reads: reads.out } : {}), ...(writes.out ? { writes: writes.out } : {}), ...(filters.out ? { filters: filters.out } : {}) });

export interface Shape {
  keys: Map<string, { v: DbArg; f: FileExtract }>;
  /** Something in it is only known when it runs. */
  more: boolean;
}
