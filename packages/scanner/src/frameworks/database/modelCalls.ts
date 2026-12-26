import type { DbCall, DbTable, NodeId } from "@pervidere/schema";
import type { DbArg, FileExtract, RawEntity, RawModelCall } from "../../extract/types.ts";
import type { GraphContext } from "../types.ts";
import { done, shapeOf, Touched } from "./index.ts";

/** The tables classes declare, and the calls on them (models.ts reads both from the files). */
export interface ModelTables {
  byClass: Map<NodeId, ModelTable>;
  /** What a name in a file is the table of: an entity, a repository's constant, a class that is a repository. */
  find(f: FileExtract, name: string, self?: { f: FileExtract; local: string }): ModelTable | undefined;
}
export interface ModelTable extends DbTable {
  hidden: Set<string>;
  eager: string[];
  /** Relations kept as a key in the table itself. */
  keys: Set<string>;
}

export function modelTables(ctx: GraphContext): ModelTables {
  const { files, declId, rel } = ctx;
  const raw = new Map<NodeId, { f: FileExtract; local: string; e: RawEntity; base?: string }>();
  for (const f of files.values()) for (const d of f.decls) if (d.entity) raw.set(declId(f.absPath, d.local), { f, local: d.local, e: d.entity, ...(d.superClass ? { base: d.superClass } : {}) });
  const byClass = new Map<NodeId, ModelTable>();
  const idOf = (f: FileExtract, name: string): NodeId | undefined => {
    const o = ctx.originOf(f, name);
    return o && !o.ns ? declId(o.f.absPath, o.local) : undefined;
  };
  /** A class's fields and those of the classes it extends (`BaseEntity { @Column() id }`). */
  const fieldsOf = (id: NodeId, depth = 0): { f: FileExtract; x: RawEntity["fields"][number] }[] => {
    const r = raw.get(id);
    if (!r || depth > 5) return [];
    const base = r.base && idOf(r.f, r.base);
    return [...(base ? fieldsOf(base, depth + 1) : []), ...r.e.fields.map((x) => ({ f: r.f, x }))];
  };
  for (const [id, r] of raw) {
    if (r.e.table === undefined) continue;
    const list = fieldsOf(id);
    byClass.set(id, {
      id: `model:${r.local}${[...raw].some(([o, x]) => o !== id && x.local === r.local && x.e.table !== undefined) ? `@${rel(r.f.absPath)}` : ""}`,
      name: r.local,
      via: "typeorm",
      file: rel(r.f.absPath),
      line: r.e.line,
      fields: list.map(({ x }) => ({ name: x.name, type: x.type, line: x.line })),
      hidden: new Set(list.filter(({ x }) => x.hidden).map(({ x }) => x.name)),
      eager: list.filter(({ x }) => x.eager).map(({ x }) => x.name),
      keys: new Set(list.filter(({ x }) => x.key).map(({ x }) => x.name)),
    });
  }
  for (const [id, t] of byClass)
    fieldsOf(id).forEach(({ f, x }, i) => {
      if (!x.to) return;
      const to = idOf(f, x.to);
      t.fields[i]!.relation = (to && byClass.get(to)?.id) ?? `model:${x.to}`;
    });
  const find = (f: FileExtract, name: string, self: { f: FileExtract; local: string } | undefined, depth = 0): ModelTable | undefined => {
    const o = name === "this" ? self : ctx.originOf(f, name);
    if (!o || depth > 6) return undefined;
    const table = byClass.get(declId(o.f.absPath, o.local));
    if (table) return table;
    const of = o.f.repositories && Object.hasOwn(o.f.repositories, o.local) ? o.f.repositories[o.local] : undefined;
    if (of) return find(o.f, of, undefined, depth + 1);
    // `class UserRepository extends Repository<User>`
    const d = o.f.decls.find((x) => x.local === o.local);
    return d?.repositoryOf ? find(o.f, d.repositoryOf, undefined, depth + 1) : d?.superClass ? find(o.f, d.superClass, undefined, depth + 1) : undefined;
  };
  return { byClass, find: (f, name, self) => find(f, name, self) };
}

export function modelCall(ctx: GraphContext, f: FileExtract, c: RawModelCall, models: ModelTables, self: { f: FileExtract; local: string }): DbCall | undefined {
  const table = c.target ? models.find(f, c.target, self) : undefined;
  if (!table) return undefined;
  const byId = new Map([...models.byClass.values()].map((t) => [t.id, t]));
  const [reads, writes, filters] = [new Touched(), new Touched(), new Touched()];
  const other = (of: ModelTable, field: string) => byId.get(of.fields.find((x) => x.name === field)?.relation ?? "");
  const columns = (t: ModelTable) => t.fields.filter((x) => !x.relation && !t.hidden.has(x.name)).map((x) => x.name);
  /** A path from the main table → the table its last name is a field of. */
  const walkTo = (path: string): { t: ModelTable; field: string; relation?: string } | undefined => {
    const parts = path.split(".");
    let t = table;
    let relation: string | undefined;
    for (const p of parts.slice(0, -1)) {
      const next = other(t, p);
      if (!next) return { t, field: p, ...(relation ? { relation } : {}) };
      t = next;
      relation = p;
    }
    return { t, field: parts.at(-1)!, ...(relation ? { relation } : {}) };
  };
  const readAll = (t: ModelTable, relation?: string, depth = 0) => {
    reads.add(t.id, columns(t), { all: true, ...(relation ? { relation } : {}) });
    // (what an entity always brings with it)
    if (depth < 2 && c.op !== "query") for (const e of t.eager) if (other(t, e)) readAll(other(t, e)!, e, depth + 1);
  };
  const put = (to: Touched, path: string) => {
    const x = walkTo(path);
    if (x) to.add(x.t.id, [x.field], x.relation ? { relation: x.relation } : {});
  };
  /** Every name an object holds, relations' objects read through: `{ author: { name } }`. */
  const names = (to: Touched, t: ModelTable, a: DbArg | undefined, g: FileExtract, relation?: string, depth = 0) => {
    if (a === undefined || a === false || depth > 8) return;
    const rel = relation ? { relation } : {};
    if (typeof a === "object" && "list" in a) return void a.list.forEach((x) => (typeof x === "object" && "text" in x ? put(to, x.text) : names(to, t, x, g, relation, depth + 1)));
    const s = shapeOf(ctx, g, a);
    if (!s || s.more) to.add(t.id, [], { ...rel, more: true });
    for (const [k, v] of s?.keys ?? []) {
      if (v.v === false) continue;
      const next = other(t, k);
      if (next && typeof v.v === "object" && ("o" in v.v || "list" in v.v)) names(to, next, v.v, v.f, k, depth + 1);
      else to.add(t.id, [k], rel);
    }
  };

  const call: DbCall = { via: table.via, op: c.op, table: table.id, name: table.name, line: c.line, col: c.col, ...(c.event ? { event: true as const } : {}) };
  for (const w of c.where ?? []) names(filters, table, w, f);
  for (const w of c.wheres ?? []) put(filters, w);
  if (c.byId) filters.add(table.id, table.fields.some((x) => x.name === "id") ? ["id"] : table.fields.slice(0, 1).map((x) => x.name));
  if (c.kind === "read" && !(c.counts && !c.gets)) {
    if (c.select !== undefined) names(reads, table, c.select, f);
    else if (c.selects) {
      for (const p of c.selects) {
        const whole = p === "" ? table : other(walkTo(p)!.t, walkTo(p)!.field);
        if (whole) readAll(whole, p.split(".").at(-1) || undefined);
        else put(reads, p);
      }
      if (c.selectMore) reads.add(table.id, [], { more: true });
    } else readAll(table);
    const whole = (path: string) => {
      const x = walkTo(path);
      const next = x && other(x.t, x.field);
      if (next) readAll(next, x.field);
    };
    c.joins?.forEach(whole);
    const relations = (a: DbArg | undefined, g: FileExtract, base: string) => {
      if (a === undefined || a === false) return;
      if (typeof a === "object" && "list" in a) return a.list.forEach((x) => typeof x === "object" && "text" in x && whole(x.text));
      const s = shapeOf(ctx, g, a);
      if (!s) reads.add(table.id, [], { more: true });
      for (const [k, v] of s?.keys ?? []) {
        if (v.v === false) continue;
        whole(base + k);
        if (typeof v.v === "object" && "o" in v.v) relations(v.v, v.f, `${base}${k}.`);
      }
    };
    relations(c.relations, f, "");
  } else if (c.kind === "write") {
    if (c.sets !== undefined) names(writes, table, c.sets, f);
    for (const n of c.setNames ?? []) writes.add(table.id, [n]);
    if (c.setMore) writes.add(table.id, [], { more: true });
  } else if (c.kind === "remove") writes.add(table.id, columns(table), { all: true });
  return done(call, reads, writes, filters);
}
