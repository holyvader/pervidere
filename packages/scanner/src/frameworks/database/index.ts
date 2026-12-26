import type { DbCall, DbFields, DbTable, NodeId } from "@pervidere/schema";
import type { DbArg, DbColumn, FileExtract, RawDbCall, RawModelCall, RawSqlCall } from "../../extract/types.ts";
import type { FrameworkAdapter, GraphContext } from "../types.ts";
import { modelCall, modelTables } from "./modelCalls.ts";
import { sqlCall, sqlTables } from "./kysely.ts";
import { prismaTables } from "./prismaSchema.ts";

/**
 * What the code reads from and writes to the database: each call of extract.ts with its table and
 * fields, told by the schema (`schema.prisma`, Drizzle's tables). A read is what the query fetches:
 * the fields `select` names, all of a table's when nothing does. What only the running code knows
 * (a spread, arguments made elsewhere) is marked, never left out.
 */
export const databaseAdapter: FrameworkAdapter<Record<string, never>> = {
  id: "database",
  name: "Database",
  version: 1,
  detect: () => ({}),
  listed: () => false,
  graph: (ctx) => addDbCalls(ctx),
};

const READS = /^(findUnique|findUniqueOrThrow|findFirst|findFirstOrThrow|findMany)$/;
/** These hand back a number, not the rows. */
const COUNTED = /^(createMany|updateMany|deleteMany)$/;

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

function addDbCalls(ctx: GraphContext) {
  const { files, nodes } = ctx;
  const raw: { id: NodeId; f: FileExtract; calls: RawDbCall[]; models: RawModelCall[]; sql: RawSqlCall[]; local: string }[] = [];
  for (const f of files.values()) for (const d of f.decls) if (d.dbCalls?.length || d.modelCalls?.length || d.sqlCalls?.length) raw.push({ id: ctx.declId(f.absPath, d.local), f, calls: d.dbCalls ?? [], models: d.modelCalls ?? [], sql: d.sqlCalls ?? [], local: d.local });
  if (!raw.length) return;
  const prisma = raw.some((r) => r.calls.some((c) => c.via === "prisma")) ? new Map(prismaTables(ctx.project.rootDir).map((t) => [t.name, t])) : new Map<string, DbTable>();
  const drizzle = drizzleTables(ctx);
  const models = modelTables(ctx);
  const sql = raw.some((r) => r.sql.length) ? sqlTables(ctx) : new Map<string, DbTable>();
  const used = new Set<string>();
  for (const { id, f, calls, models: onModels, sql: onTables, local } of raw) {
    const node = nodes[id];
    if (!node) continue;
    const out = calls.flatMap((c) => (c.via === "prisma" ? prismaCall(ctx, f, c, prisma) : drizzleCall(ctx, f, c, drizzle)) ?? []);
    if (models.byClass.size) for (const c of onModels) out.push(...[modelCall(ctx, f, c, models, { f, local })].filter((x) => !!x));
    out.push(...onTables.flatMap((c) => sqlCall(ctx, f, c, sql) ?? []));
    out.sort((a, b) => a.line - b.line);
    if (!out.length) continue;
    node.dbCalls = out;
    // the same calls read as a library's, or as an HTTP client's (`db.delete(…)`): once
    const lines = new Set(out.map((c) => c.line));
    if (node.apiCalls) node.apiCalls = node.apiCalls.filter((a) => a.via !== "http" || !lines.has(a.line));
    if (!node.apiCalls?.length) delete node.apiCalls;
    if (node.libraryCalls) {
      const roots = new Set([...calls, ...onModels].map((c) => c.root.split(".")[0]!));
      node.libraryCalls = node.libraryCalls.filter((l) => !/^(drizzle-orm|@prisma\/client|typeorm|mongoose|sequelize(-typescript)?|kysely|@mikro-orm\/\w+)(\/|$)/.test(nodes[l.lib]?.name ?? "") && !(roots.has(l.name.split(".")[0]!) && l.line !== undefined && lines.has(l.line)));
      if (!node.libraryCalls.length) delete node.libraryCalls;
    }
    for (const c of out) for (const x of [...(c.reads ?? []), ...(c.writes ?? []), ...(c.filters ?? [])]) used.add(x.table);
  }
  // every table of a schema something asks for: the unused ones say as much as the used
  if ([...used].some((t) => t.startsWith("prisma:"))) ctx.tables.push(...prisma.values());
  if ([...used].some((t) => t.startsWith("model:"))) ctx.tables.push(...[...models.byClass.values()].map(({ hidden: _h, eager: _e, keys: _k, ...t }) => t));
  if ([...used].some((t) => t.startsWith("kysely:"))) ctx.tables.push(...sql.values());
  if ([...used].some((t) => t.startsWith("drizzle:"))) ctx.tables.push(...new Set(drizzle.byConst.values()));
}

// ---- arguments -----------------------------------------------------------------------------------

interface Shape {
  keys: Map<string, { v: DbArg; f: FileExtract }>;
  /** Something in it is only known when it runs. */
  more: boolean;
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

const at = (c: RawDbCall) => ({ line: c.line, col: c.col, ...(c.event ? { event: true as const } : {}) });
export const done = (call: DbCall, reads: Touched, writes: Touched, filters: Touched): DbCall => ({ ...call, ...(reads.out ? { reads: reads.out } : {}), ...(writes.out ? { writes: writes.out } : {}), ...(filters.out ? { filters: filters.out } : {}) });

// ---- Prisma --------------------------------------------------------------------------------------

const scalars = (t: DbTable) => t.fields.filter((x) => !x.relation).map((x) => x.name);

function prismaCall(ctx: GraphContext, f: FileExtract, c: RawDbCall, models: Map<string, DbTable>): DbCall | undefined {
  if (!c.target) return { via: "prisma", op: c.op, name: "raw SQL", unknown: true, ...at(c) };
  const model = c.target.charAt(0).toUpperCase() + c.target.slice(1);
  const table = models.get(model) ?? models.get(c.target);
  // no such model: some other object with a `create()`; without a schema only what's called prisma counts
  if (!table && (models.size || !/prisma/i.test(c.root))) return undefined;
  // (`authClient.account.delete(id)`: a client by another name, handed no query)
  if (c.args !== undefined && !(typeof c.args === "object" && "o" in c.args) && !/prisma|(^|\.)(db|tx|trx|orm|database)$/i.test(c.root)) return undefined;
  const t: DbTable = table ?? { id: `prisma:${model}`, name: model, via: "prisma", file: "", line: 0, fields: [] };
  const byId = new Map([...models.values()].map((m) => [m.id, m]));
  const [reads, writes, filters] = [new Touched(), new Touched(), new Touched()];
  const args = c.args === undefined ? undefined : shapeOf(ctx, f, c.args);
  const get = (key: string) => args?.keys.get(key);
  const other = (of: DbTable, field: string) => byId.get(of.fields.find((x) => x.name === field)?.relation ?? "");

  /** What `select` / `include` / `omit` leaves of a table. */
  const read = (of: DbTable, s: Shape | undefined, relation: string | undefined, depth: number) => {
    const rel = relation ? { relation } : {};
    if (depth > 8) return;
    const part = (key: string) => {
      const p = s?.keys.get(key);
      return p && { given: p, shape: shapeOf(ctx, p.f, p.v) };
    };
    const select = part("select");
    const include = part("include");
    const omit = part("omit");
    if (select) {
      const names: string[] = [];
      for (const [k, { v, f: vf }] of select.shape?.keys ?? []) {
        if (v === false || k.startsWith("_")) continue;
        const next = other(of, k);
        if (next) read(next, shapeOf(ctx, vf, v), k, depth + 1);
        else names.push(k);
      }
      reads.add(of.id, names, { ...rel, ...(!select.shape || select.shape.more ? { more: true } : {}) });
    } else {
      const left = scalars(of).filter((n) => (omit?.shape?.keys.get(n)?.v ?? false) === false);
      reads.add(of.id, left, { ...rel, ...(omit ? {} : { all: true }) });
      for (const [k, { v, f: vf }] of include?.shape?.keys ?? []) {
        const next = v === false || k.startsWith("_") ? undefined : other(of, k);
        if (next) read(next, shapeOf(ctx, vf, v), k, depth + 1);
      }
      if (include && (!include.shape || include.shape.more)) reads.add(of.id, [], { ...rel, more: true });
    }
    // a relation's own `where` / `orderBy`
    if (relation) for (const key of ["where", "orderBy"]) look(of, s?.keys.get(key), relation, depth + 1);
  };
  /** The fields a `where` / `orderBy` / `cursor` names. */
  const look = (of: DbTable, a: { v: DbArg; f: FileExtract } | undefined, relation: string | undefined, depth: number) => {
    if (!a || depth > 10 || a.v === false) return;
    const rel = relation ? { relation } : {};
    const s = shapeOf(ctx, a.f, a.v);
    if (!s) return void filters.add(of.id, [], { ...rel, more: true });
    if (s.more) filters.add(of.id, [], { ...rel, more: true });
    for (const [k, v] of s.keys) {
      if (v.v === false) continue;
      if (/^(AND|OR|NOT|some|every|none|is|isNot)$/.test(k)) look(of, v, relation, depth + 1);
      else if (k.startsWith("_")) continue;
      else if (other(of, k)) look(other(of, k)!, v, k, depth + 1);
      // (`userId_slug: { userId, slug }`: a compound key)
      else if (table && !of.fields.some((x) => x.name === k)) look(of, v, relation, depth + 1);
      else filters.add(of.id, [k], rel);
    }
  };
  /** The fields a `data` sets, in the tables it makes rows in on the way too. */
  const write = (of: DbTable, a: { v: DbArg; f: FileExtract } | undefined, relation: string | undefined, depth: number) => {
    if (!a || depth > 10) return;
    const rel = relation ? { relation } : {};
    const s = shapeOf(ctx, a.f, a.v);
    if (!s || s.more) writes.add(of.id, [], { ...rel, more: true });
    for (const [k, v] of s?.keys ?? []) {
      const next = other(of, k);
      if (!next) {
        writes.add(of.id, [k], rel);
        continue;
      }
      for (const [op, x] of shapeOf(ctx, v.f, v.v)?.keys ?? []) {
        const inner = shapeOf(ctx, x.f, x.v);
        if (op === "create") write(next, x, k, depth + 1);
        else if (op === "createMany") write(next, inner?.keys.get("data"), k, depth + 1);
        else if (op === "update" || op === "updateMany") {
          write(next, inner?.keys.get("data") ?? x, k, depth + 1);
          look(next, inner?.keys.get("where"), k, depth + 1);
        } else if (op === "upsert" || op === "connectOrCreate") {
          write(next, inner?.keys.get("create"), k, depth + 1);
          write(next, inner?.keys.get("update"), k, depth + 1);
          look(next, inner?.keys.get("where"), k, depth + 1);
        } else if (op === "delete" || op === "deleteMany") writes.add(next.id, scalars(next), { relation: k, all: true });
        else if (op === "connect" || op === "set") look(next, x, k, depth + 1);
      }
    }
  };

  const call: DbCall = { via: "prisma", op: c.op, table: t.id, name: c.target, ...at(c) };
  if (c.args !== undefined && !args) call.unknown = true;
  for (const key of ["where", "orderBy", "cursor"]) look(t, get(key), undefined, 0);
  for (const key of ["distinct", "by"]) {
    const v = get(key)?.v;
    // (`by: ["status"]`: names as text aren't kept)
    if (v !== undefined && v !== false) filters.add(t.id, [], { more: true });
  }
  if (READS.test(c.op) || (!COUNTED.test(c.op) && /^(create|update|upsert|delete)/.test(c.op))) {
    if (!call.unknown) read(t, args, undefined, 0);
  }
  for (const key of ["_sum", "_avg", "_min", "_max", "_count"]) {
    const s = get(key) && shapeOf(ctx, get(key)!.f, get(key)!.v);
    if (s) reads.add(t.id, [...s.keys.keys()].filter((k) => !k.startsWith("_")));
  }
  for (const key of ["data", "create", "update"]) write(t, get(key), undefined, 0);
  if (/^delete/.test(c.op)) writes.add(t.id, scalars(t), { all: true });
  return done(call, reads, writes, filters);
}

// ---- Drizzle -------------------------------------------------------------------------------------

interface DrizzleTables {
  /** `<file>#<const>` → table. */
  byConst: Map<string, DbTable>;
  /** `db.query.<name>`: by the constant's name. */
  byName: Map<string, DbTable>;
}

function drizzleTables(ctx: GraphContext): DrizzleTables {
  const byConst = new Map<string, DbTable>();
  const byName = new Map<string, DbTable>();
  const all = [...ctx.files.values()].sort((a, b) => a.absPath.localeCompare(b.absPath));
  for (const f of all)
    for (const [local, t] of Object.entries(f.tables ?? {})) {
      const table: DbTable = { id: `drizzle:${byName.has(local) ? `${ctx.rel(f.absPath)}#` : ""}${local}`, name: local, via: "drizzle", file: ctx.rel(f.absPath), line: t.line, fields: t.fields.map((x) => ({ ...x })) };
      byConst.set(`${f.absPath}#${local}`, table);
      if (!byName.has(local)) byName.set(local, table);
    }
  for (const f of all)
    for (const r of f.tableRelations ?? []) {
      const of = tableOf(ctx, f, r.of, { byConst, byName });
      for (const [name, to] of Object.entries(r.relations)) {
        const other = tableOf(ctx, f, to, { byConst, byName });
        if (of && other && !of.fields.some((x) => x.name === name)) of.fields.push({ name, type: other.name, relation: other.id });
      }
    }
  return { byConst, byName };
}

/** A name in a file → the table it is: a constant (imported, or `schema.users`), else the one by that name. */
function tableOf(ctx: GraphContext, f: FileExtract, name: string, tables: DrizzleTables): DbTable | undefined {
  const [local, member] = name.split(".");
  const o = ctx.originOf(f, local!);
  if (o && !member) return tables.byConst.get(`${o.f.absPath}#${o.local}`) ;
  // `schema.users`: from whichever file the namespace gathers it
  return tables.byName.get(member ?? local!);
}

function drizzleCall(ctx: GraphContext, f: FileExtract, c: RawDbCall, tables: DrizzleTables): DbCall | undefined {
  const query = c.op.startsWith("query.");
  const t = query ? tables.byName.get(c.target!) : tableOf(ctx, f, c.target!, tables);
  if (!t) return undefined;
  const byId = new Map([...tables.byConst.values()].map((x) => [x.id, x]));
  const [reads, writes, filters] = [new Touched(), new Touched(), new Touched()];
  const op = c.op.replace(/^query\./, "");
  const call: DbCall = { via: "drizzle", op, table: t.id, name: t.name, ...at(c) };
  const columns = (list: DbColumn[] | undefined, into: Touched, fallback?: DbTable) => {
    for (const x of list ?? []) {
      const of = tableOf(ctx, f, x.of, tables) ?? (fallback?.name === x.of ? fallback : undefined);
      if (!of) continue;
      if (!x.field) into.add(of.id, scalars(of), { all: true });
      else if (of.fields.some((y) => y.name === x.field)) into.add(of.id, [x.field]);
    }
  };
  if (query) {
    const read = (of: DbTable, s: Shape | undefined, relation: string | undefined, depth: number) => {
      if (depth > 8) return;
      const rel = relation ? { relation } : {};
      const given = s?.keys.get("columns");
      const cols = given && shapeOf(ctx, given.f, given.v);
      const yes = [...(cols?.keys ?? [])].filter(([, x]) => x.v !== false).map(([k]) => k);
      const no = [...(cols?.keys ?? [])].filter(([, x]) => x.v === false).map(([k]) => k);
      if (!given) reads.add(of.id, scalars(of), { ...rel, all: true });
      else reads.add(of.id, yes.length || !no.length ? yes : scalars(of).filter((x) => !no.includes(x)), { ...rel, ...(!cols || cols.more ? { more: true } : {}) });
      const w = s?.keys.get("with");
      const inner = w && shapeOf(ctx, w.f, w.v);
      for (const [k, x] of inner?.keys ?? []) {
        const next = x.v === false ? undefined : byId.get(of.fields.find((y) => y.name === k)?.relation ?? "");
        if (next) read(next, shapeOf(ctx, x.f, x.v), k, depth + 1);
      }
    };
    const args = shapeOf(ctx, f, c.args);
    if (c.args !== undefined && c.args !== false && c.args !== "?" && !args) call.unknown = true;
    else read(t, args, undefined, 0);
    columns(c.where, filters, t);
    // `where: { id: 1 }`, `where: (users, { eq }) => eq(users.id, 1)` (its columns above)
    const where = args?.keys.get("where");
    for (const [k] of (where && shapeOf(ctx, where.f, where.v)?.keys) ?? []) if (t.fields.some((x) => x.name === k)) filters.add(t.id, [k]);
    return done(call, reads, writes, filters);
  }
  const joined = (c.joins ?? []).flatMap((j) => tableOf(ctx, f, j, tables) ?? []);
  if (c.picks) columns(c.picks, reads, t);
  else if (c.args === true) for (const x of [t, ...joined]) reads.add(x.id, scalars(x), { all: true });
  if (op === "insert" || op === "update") {
    const s = shapeOf(ctx, f, c.sets);
    if (!s || s.more) writes.add(t.id, [], { more: true });
    if (s) writes.add(t.id, [...s.keys.keys()].filter((k) => !t.fields.length || t.fields.some((x) => x.name === k)));
  } else if (op === "delete") writes.add(t.id, scalars(t), { all: true });
  columns(c.where, filters, t);
  return done(call, reads, writes, filters);
}
