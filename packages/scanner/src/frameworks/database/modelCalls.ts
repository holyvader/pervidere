import type { DbCall, DbTable, NodeId } from "@pervidere/schema";
import type { DbArg, FileExtract, RawEntity, RawModelCall } from "../../extract/types.ts";
import type { GraphContext } from "../types.ts";
import { done, shapeOf, Touched } from "./touched.ts";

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
    // (Sequelize gives a model without a key an `id`)
    if (r.e.via === "sequelize" && !list.some(({ x }) => x.name === "id")) list.unshift({ f: r.f, x: { name: "id", type: "number", line: r.e.line } });
    byClass.set(id, {
      id: `model:${r.local}${[...raw].some(([o, x]) => o !== id && x.local === r.local && x.e.table !== undefined) ? `@${rel(r.f.absPath)}` : ""}`,
      name: r.local,
      via: r.e.via ?? "typeorm",
      file: rel(r.f.absPath),
      line: r.e.line,
      fields: list.map(({ x }) => ({ name: x.name, type: x.type, line: x.line })),
      hidden: new Set(list.filter(({ x }) => x.hidden).map(({ x }) => x.name)),
      eager: list.filter(({ x }) => x.eager).map(({ x }) => x.name),
      keys: new Set(list.filter(({ x }) => x.key).map(({ x }) => x.name)),
    });
  }
  // models that are constants (`mongoose.model("User", userSchema)`), or classes given their fields (`User.init({…})`)
  const constFields = new Map<NodeId, { f: FileExtract; x: RawEntity["fields"][number] }[]>();
  for (const f of files.values())
    for (const [local, m] of Object.entries(f.models ?? {})) {
      const o = m.schema ? ctx.originOf(f, m.schema) : undefined;
      const schema = o?.f.schemas && Object.hasOwn(o.f.schemas, o.local) ? o.f.schemas[o.local] : undefined;
      const g = schema ? o!.f : f;
      const list = (schema?.fields ?? m.fields ?? []).map((x) => ({ f: g, x }));
      const id = declId(f.absPath, local);
      if (byClass.has(id)) continue;
      constFields.set(id, list);
      const twice = [...byClass.values()].some((t) => t.id === `model:${m.name}`);
      byClass.set(id, { id: `model:${m.name}${twice ? `@${rel(f.absPath)}` : ""}`, name: m.name, via: m.via, file: rel(g.absPath), line: schema?.line ?? m.line, fields: list.map(({ x }) => ({ name: x.name, type: x.type, line: x.line })), hidden: new Set(list.filter(({ x }) => x.hidden).map(({ x }) => x.name)), eager: [], keys: new Set(list.filter(({ x }) => x.key).map(({ x }) => x.name)) });
    }
  const named = (name: string) => [...byClass.values()].find((t) => t.name === name);
  for (const [id, t] of byClass)
    (constFields.get(id) ?? fieldsOf(id)).forEach(({ f, x }) => {
      const i = t.fields.findIndex((y) => y.name === x.name);
      if (!x.to || i < 0) return;
      const to = x.to.startsWith("name:") ? undefined : idOf(f, x.to);
      const table = x.to.startsWith("name:") ? named(x.to.slice(5)) : to ? byClass.get(to) : undefined;
      t.fields[i]!.relation = table?.id ?? `model:${x.to.replace(/^name:/, "")}`;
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
  // `User.hasMany(Post, { as: "posts" })`
  for (const f of files.values())
    for (const a of f.associations ?? []) {
      const [of, to] = [find(f, a.of, undefined) ?? named(a.of), find(f, a.to, undefined) ?? named(a.to)];
      if (of?.via === "sequelize" && to && !of.fields.some((x) => x.name === a.as)) of.fields.push({ name: a.as, type: to.name, line: a.line, relation: to.id });
    }
  return { byClass, find: (f, name, self) => find(f, name, self) };
}

export function modelCall(ctx: GraphContext, f: FileExtract, c: RawModelCall, models: ModelTables, self: { f: FileExtract; local: string }): DbCall | undefined {
  const table = c.target ? models.find(f, c.target, self) : undefined;
  if (!table || (c.for ?? "typeorm") !== table.via) return undefined;
  const byId = new Map([...models.byClass.values()].map((t) => [t.id, t]));
  const [reads, writes, filters] = [new Touched(), new Touched(), new Touched()];
  const other = (of: ModelTable, field: string) => byId.get(of.fields.find((x) => x.name === field)?.relation ?? "");
  const columns = (t: ModelTable) => t.fields.filter((x) => (!x.relation || (t.via === "mongoose" && t.keys.has(x.name))) && !t.hidden.has(x.name)).map((x) => x.name);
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
      // (`$or: [{ … }]`; a field's own `{ $gt: 1 }` is the field)
      if (k.startsWith("$")) {
        if (/^\$(or|and|nor|not|set|inc|push)$/.test(k)) names(to, t, v.v, v.f, relation, depth + 1);
        continue;
      }
      const next = other(t, k);
      if (next && typeof v.v === "object" && ("o" in v.v || "list" in v.v)) names(to, next, v.v, v.f, k, depth + 1);
      else to.add(t.id, [k], rel);
    }
  };

  const call: DbCall = { via: table.via, op: c.op, table: table.id, name: table.name, line: c.line, col: c.col, ...(c.event ? { event: true as const } : {}) };
  for (const w of c.where ?? []) names(filters, table, w, f);
  for (const w of c.wheres ?? []) put(filters, w);
  if (c.byId) filters.add(table.id, table.fields.some((x) => x.name === "_id") ? ["_id"] : table.fields.some((x) => x.name === "id") ? ["id"] : table.fields.slice(0, 1).map((x) => x.name));
  if (c.kind === "read" && !(c.counts && !c.gets)) {
    if (c.select !== undefined) names(reads, table, c.select, f);
    else if (c.omits?.length) reads.add(table.id, columns(table).filter((n) => !c.omits!.includes(n)));
    else if (c.selects) {
      for (const p of c.selects) {
        // (Mongoose keeps a reference in the document: picking it isn't reading what it points at)
        const whole = p === "" ? table : table.via === "mongoose" ? undefined : other(walkTo(p)!.t, walkTo(p)!.field);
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
    for (const j of c.joins ?? []) j.startsWith("+") ? put(reads, j.slice(1)) : whole(j);
    for (const p of c.populated ?? []) put(reads, p);
    const include = (of: ModelTable, list: RawModelCall["includes"], depth: number) => {
      for (const i of list ?? []) {
        const model = i.model ? models.find(f, i.model) : undefined;
        const field = of.fields.find((x) => (i.as ? x.name === i.as : model && x.relation === model.id));
        const next = model ?? (field?.relation ? byId.get(field.relation) : undefined);
        if (!next || depth > 5) continue;
        const relation = i.as ?? field?.name ?? next.name;
        if (i.selects) reads.add(next.id, i.selects, { relation });
        else readAll(next, relation);
        include(next, i.includes, depth + 1);
      }
    };
    include(table, c.includes, 0);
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
  if (c.rows && c.kind !== "read") readAll(table);
  return done(call, reads, writes, filters);
}
