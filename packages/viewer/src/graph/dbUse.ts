import type { DbCall, DbFields, DbTable, Snapshot } from "@pervidere/schema";
import type { LibraryFilter } from "./packages.ts";
import type { GraphIndex } from "./relations.ts";
import { type DbTouch, routeEndpoints } from "./routeEndpoints.ts";
import { cached } from "./renderStack.ts";

/**
 * What a route, an endpoint or any function reads from and writes to the database, table by table:
 * the calls its call tree ends in (graph/routeEndpoints.ts), put together. And the other way round:
 * who reads or writes a table or one of its fields. Pure: tested in test/dbUse.test.ts.
 */
export interface FieldUse {
  name: string;
  /** As the schema says; none: the field isn't in it. */
  type?: string;
  read: boolean;
  write: boolean;
  /** Looked for or sorted by. */
  filter: boolean;
  /** The calls that touch it. */
  calls: DbTouch[];
}

export interface TableUse {
  id: string;
  name: string;
  table?: DbTable;
  read: boolean;
  write: boolean;
  /** Every field is read by at least one call that picks none. */
  all: boolean;
  /** Some fields are only known when the code runs. */
  more: boolean;
  fields: FieldUse[];
  calls: DbTouch[];
}

export interface DbUse {
  tables: TableUse[];
  /** Calls whose table can't be told (raw SQL). */
  unknown: DbTouch[];
  calls: number;
}

const tableOf = (s: Snapshot, id: string) => s.tables?.find((t) => t.id === id);
/** `prisma:Article` → Article. */
export const tableName = (id: string) => id.slice(id.indexOf(":") + 1).split("#").pop()!;
const partsOf = (c: DbCall): [DbFields[], "read" | "write" | "filter"][] => [[c.reads ?? [], "read"], [c.writes ?? [], "write"], [c.filters ?? [], "filter"]];

/** The calls put together by table, the tables written first, then by name; a table's fields in its schema's order. */
export function dbUseOf(s: Snapshot, touches: readonly DbTouch[]): DbUse {
  const tables = new Map<string, TableUse>();
  const unknown: DbTouch[] = [];
  const entry = (id: string): TableUse => {
    let t = tables.get(id);
    if (!t) {
      const table = tableOf(s, id);
      tables.set(id, (t = { id, name: table?.name ?? tableName(id), table, read: false, write: false, all: false, more: false, fields: [], calls: [] }));
    }
    return t;
  };
  for (const touch of touches) {
    const { call } = touch;
    if (!call.table) {
      unknown.push(touch);
      continue;
    }
    // (a count touches the table and no field of it)
    const own = entry(call.table);
    if (!own.calls.includes(touch)) own.calls.push(touch);
    if (!call.writes?.length) own.read = true;
    if (call.unknown) own.more = true;
    for (const [list, how] of partsOf(call))
      for (const part of list) {
        const t = entry(part.table);
        if (!t.calls.includes(touch)) t.calls.push(touch);
        if (how !== "filter") t[how] = true;
        if (how === "read" && part.all) t.all = true;
        if (part.more) t.more = true;
        for (const name of part.fields) {
          let f = t.fields.find((x) => x.name === name);
          if (!f) t.fields.push((f = { name, type: t.table?.fields.find((x) => x.name === name)?.type, read: false, write: false, filter: false, calls: [] }));
          f[how] = true;
          if (!f.calls.includes(touch)) f.calls.push(touch);
        }
      }
  }
  for (const t of tables.values()) {
    const at = new Map(t.table?.fields.map((f, i) => [f.name, i]));
    t.fields.sort((a, b) => (at.get(a.name) ?? 1e6) - (at.get(b.name) ?? 1e6));
  }
  return { tables: [...tables.values()].sort((a, b) => Number(b.write) - Number(a.write) || a.name.localeCompare(b.name)), unknown, calls: touches.length };
}

/** What a route, or any element, does with the database. Cached. */
export function dbUse(s: Snapshot, index: GraphIndex, id: string, filter: LibraryFilter): DbUse {
  return cached(s, `db|${id}`, filter, () => {
    // a file: what each of its declarations does
    const parts = s.nodes[id]?.kind === "module" ? [id, ...(index.out.get(id) ?? []).filter((e) => e.kind === "declares").map((e) => e.to)] : [id];
    const touches = new Map<DbCall, DbTouch>();
    for (const p of parts) for (const t of routeEndpoints(s, index, p, filter).db) if (!touches.has(t.call)) touches.set(t.call, t);
    return dbUseOf(s, [...touches.values()]);
  });
}

/** "reads 3 tables, writes 1" */
export function dbSummary(u: DbUse): string {
  const n = (k: number, word: string) => `${word} ${k} table${k === 1 ? "" : "s"}`;
  const read = u.tables.filter((t) => t.read).length;
  const write = u.tables.filter((t) => t.write).length;
  const parts = [read ? n(read, "reads") : "", write ? n(write, "writes") : "", u.unknown.length ? `${u.unknown.length} raw SQL call${u.unknown.length === 1 ? "" : "s"}` : ""].filter(Boolean);
  return parts.join(", ") || "looks nothing up";
}

/** A table's fields in a line: "all 9 fields", "slug, title", with what's only known at run time said. */
export function fieldsLine(t: TableUse): string {
  const read = t.fields.filter((f) => f.read || f.write);
  const names = (read.length ? read : t.fields).map((f) => f.name);
  const total = t.table?.fields.filter((f) => !f.relation).length ?? 0;
  const own = t.all && total > 1 ? `all ${total} fields` : names.join(", ");
  return [own || (t.more ? "" : "counts its rows"), t.more ? "fields only known when it runs" : ""].filter(Boolean).join(", + ");
}

const MAX_NAMES = 6;
/** One call in words: `reads slug, title + author.username, where slug`. */
export function callWords(c: DbCall): string {
  if (!c.table) return "raw SQL: its tables can't be told from the code";
  const list = (parts: DbFields[] | undefined, own: string): string =>
    (parts ?? [])
      .map((p) => {
        const names = p.all ? "all fields" : [...p.fields.slice(0, MAX_NAMES), ...(p.fields.length > MAX_NAMES ? [`${p.fields.length - MAX_NAMES} more`] : []), ...(p.more ? ["…"] : [])].join(", ");
        return p.relation || p.table !== own ? `${p.relation ?? tableName(p.table)}: ${names}` : names;
      })
      .filter((x) => x && !x.endsWith(": "))
      .join(" + ");
  const deletes = /^(delete|remove|soft|clear|nativeDelete|destroy|findOneAndDelete|findByIdAndDelete)/.test(c.op);
  const read = deletes ? "" : list(c.reads, c.table);
  const write = deletes ? "" : list(c.writes, c.table);
  const where = list(c.filters, c.table);
  return [deletes ? "deletes rows" : "", write && `writes ${write}`, read && `reads ${read}`, where && `where ${where}`, c.unknown ? "its arguments are made elsewhere" : ""].filter(Boolean).join(" · ") || "counts rows";
}

export interface TableUser {
  /** A page or API route. */
  route: string;
  read: boolean;
  write: boolean;
}

/** The routes that read or write a table (or one field of it), the ones that write first. */
export function routesUsing(s: Snapshot, index: GraphIndex, filter: LibraryFilter, table: string, field?: string): TableUser[] {
  const out: TableUser[] = [];
  for (const n of Object.values(s.nodes)) {
    if (n.kind !== "route" || (n.route?.kind !== "page" && n.route?.kind !== "api")) continue;
    const t = dbUse(s, index, n.id, filter).tables.find((x) => x.id === table);
    const hit = field ? t?.fields.find((f) => f.name === field) : t;
    if (hit) out.push({ route: n.id, read: hit.read, write: hit.write });
  }
  return out.sort((a, b) => Number(b.write) - Number(a.write) || (s.nodes[a.route]!.route!.url).localeCompare(s.nodes[b.route]!.route!.url));
}

/** The functions that call the database for a table (or one field), with their lines. */
export function ownersUsing(s: Snapshot, table: string, field?: string): { id: string; call: DbCall }[] {
  return Object.values(s.nodes).flatMap((n) => (n.dbCalls ?? []).filter((c) => (field ? partsOf(c).some(([l]) => l.some((p) => p.table === table && p.fields.includes(field))) : c.table === table || partsOf(c).some(([l]) => l.some((p) => p.table === table)))).map((call) => ({ id: n.id, call })));
}

/** A route's use of the database as a Markdown table. */
export function dbMarkdown(u: DbUse): string {
  const row = (t: TableUse) => `| ${t.name} | ${t.fields.filter((f) => f.read).map((f) => f.name).join(", ") || "–"} | ${t.fields.filter((f) => f.write).map((f) => f.name).join(", ") || "–"} | ${t.fields.filter((f) => f.filter).map((f) => f.name).join(", ") || "–"} |`;
  return ["| Table | Reads | Writes | Looks up by |", "| --- | --- | --- | --- |", ...u.tables.map(row), ...(u.unknown.length ? [`| raw SQL (${u.unknown.length}) | ? | ? | ? |`] : [])].join("\n");
}
