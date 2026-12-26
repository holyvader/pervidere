import type { DbCall, DbTable } from "@pervidere/schema";
import type { DbArg, FileExtract, RawEntity, RawSqlCall } from "../../extract/types.ts";
import { isFunction, memberName, type N, type SourceText, unwrap, walk } from "../../extract/util.ts";
import type { GraphContext } from "../types.ts";
import { argOf } from "./extract.ts";
import { done, shapeOf, Touched } from "./index.ts";

/**
 * Kysely: queries name their tables and columns as text (`db.selectFrom("person as p").select("p.id")`).
 * The tables are what the database's type lists (`interface DB { person: PersonTable }`); one that
 * isn't found there is still a table, by its name.
 */
const START: Record<string, RawSqlCall["kind"]> = { selectFrom: "read", insertInto: "write", replaceInto: "write", updateTable: "write", deleteFrom: "remove" };

const texts = (e: N): string[] => {
  const x = unwrap(e);
  if (x?.type === "ArrayExpression") return x.elements.flatMap(texts);
  return x?.type === "Literal" && typeof x.value === "string" ? [x.value] : [];
};

export function sqlCallsIn(body: N, src: SourceText): RawSqlCall[] {
  const out: RawSqlCall[] = [];
  const kept = new Map<string, RawSqlCall>();
  const vars = new Map<string, N>();
  let any = false;
  const derived: string[] = [];
  walk(body, (n) => {
    if (n.type === "VariableDeclarator" && n.id?.type === "Identifier" && unwrap(n.init)?.type === "ObjectExpression") vars.set(n.id.name, unwrap(n.init));
    if (n.type === "CallExpression" && unwrap(n.callee)?.type === "MemberExpression" && Object.hasOwn(START, memberName(unwrap(n.callee).property) ?? "")) any = true;
    if (n.type === "CallExpression" && /^with(Recursive)?$/.test(memberName(unwrap(n.callee)?.property) ?? "")) derived.push(...texts(n.arguments[0]).map((t) => t.replace(/\(.*/, "").trim()));
  });
  if (!any) return out;
  const rootOf = (e: N): string | undefined => {
    let x = e;
    while (x?.type === "CallExpression" || x?.type === "MemberExpression") x = unwrap(x.type === "CallExpression" ? x.callee : x.object);
    return x?.type === "Identifier" ? x.name : undefined;
  };
  walk(body, (n, anc) => {
    const callee = n.type === "CallExpression" ? unwrap(n.callee) : undefined;
    if (callee?.type !== "MemberExpression" || callee.computed) return;
    const op = memberName(callee.property) ?? "";
    if (Object.hasOwn(START, op)) {
      const names = texts(n.arguments[0]);
      if (!names.length) return;
      const l = src.loc(callee.property.start);
      const call: RawSqlCall = { op, kind: START[op]!, tables: {}, ...(derived.length ? { derived } : {}), line: l.line, col: l.col };
      names.forEach((t) => table(call, t));
      let i = anc.length - 1;
      let cur = n;
      for (; i > 0 && anc[i].type === "MemberExpression" && unwrap(anc[i].object) === cur && anc[i - 1].type === "CallExpression" && unwrap(anc[i - 1].callee) === anc[i]; i -= 2) {
        cur = anc[i - 1];
        step(call, memberName(anc[i].property) ?? "", cur.arguments);
      }
      const holder = anc[i];
      if (holder?.type === "VariableDeclarator" && holder.id?.type === "Identifier") kept.set(holder.id.name, call);
      out.push(call);
    } else {
      const root = rootOf(callee.object);
      const call = root ? kept.get(root) : undefined;
      if (call && /^(where|whereRef|select|selectAll|orderBy|groupBy|having|set|values|returning|returningAll|\w+Join)$/.test(op)) step(call, op, n.arguments);
    }
  });
  return out;

  function table(c: RawSqlCall, written: string): string {
    const [name, alias] = written.split(/\s+as\s+/i);
    c.tables[alias ?? name!] = name!;
    return alias ?? name!;
  }
  function step(c: RawSqlCall, name: string, args: N[]) {
    const [a, , b] = args;
    const add = (key: "reads" | "all" | "filters", list: string[]) => list.length && (c[key] = [...new Set([...(c[key] ?? []), ...list.map((t) => t.split(/\s+as\s+/i)[0]!)])]);
    if (name === "select" || name === "returning") {
      add("reads", texts(a));
      // (a callback, an expression of its own: what it picks isn't all told)
      const x = unwrap(a);
      if (!texts(a).length || (x?.type === "ArrayExpression" && x.elements.some((y: N) => !texts(y).length))) {
        const found: string[] = [];
        walk(a, (m) => {
          if (m.type === "CallExpression" && /^(ref|count|sum|max|min|avg)$/.test(memberName(unwrap(m.callee)?.property) ?? "")) found.push(...texts(m.arguments[0]));
        });
        found.length ? add("reads", found) : (c.more = true);
      }
    } else if (name === "selectAll" || name === "returningAll") add("all", texts(a).length ? texts(a) : [""]);
    else if (/Join(Lateral)?$/.test(name)) {
      if (texts(a)[0]) table(c, texts(a)[0]!);
      add("filters", args.slice(1).flatMap(texts));
    } else if (name === "where" || name === "having" || name === "whereRef") {
      if (isFunction(unwrap(a)) || unwrap(a)?.type === "CallExpression")
        walk(a, (m) => {
          if (Object.hasOwn(START, memberName(unwrap(m.callee)?.property) ?? "")) return false;
          if (m.type === "CallExpression") add("filters", texts(m.arguments[0]).filter((t) => /^[\w.]+$/.test(t)));
        });
      else add("filters", texts(a));
      if (name === "whereRef") add("filters", texts(b));
    } else if (name === "orderBy" || name === "groupBy" || name === "distinctOn") add("filters", texts(a).map((t) => t.replace(/\s+(asc|desc)$/i, "")));
    else if (name === "set" || name === "values") {
      const x = unwrap(a);
      if (texts(a)[0]) c.sets = { o: { [texts(a)[0]!]: true } };
      else c.sets = isFunction(x) ? argOf(x.body, vars) : argOf(a, vars);
    } else if (name === "onConflict")
      walk(a, (m) => {
        if (m.type === "CallExpression" && memberName(unwrap(m.callee)?.property) === "doUpdateSet") c.sets = { o: {}, spread: [c.sets ?? "?", argOf(m.arguments[0], vars)] };
      });
    else if (name === "$if") c.more = true;
  }
}

/** Interfaces that may be a database or a table: `interface DB { album: AlbumTable }`. */
export function typeShapes(stmt: N, out: FileExtract, src: SourceText) {
  const d = stmt.type === "ExportNamedDeclaration" ? stmt.declaration : stmt;
  const body = d?.type === "TSInterfaceDeclaration" ? d.body?.body : d?.type === "TSTypeAliasDeclaration" && d.typeAnnotation?.type === "TSTypeLiteral" ? d.typeAnnotation.members : undefined;
  if (!body?.length || !d.id?.name) return;
  const fields = body.flatMap((m: N) => {
    const name = m.type === "TSPropertySignature" ? memberName(m.key) : undefined;
    const t = m.typeAnnotation?.typeAnnotation;
    return name ? [{ name, type: src.slice(t, 60), line: src.loc(m.start).line, ...(t?.type === "TSTypeReference" && t.typeName?.type === "Identifier" ? { to: t.typeName.name } : {}) }] : [];
  });
  (out.shapes ??= {})[d.id.name] = { fields, line: src.loc(d.start).line };
}

/** `Kysely<DB>`: the names of the database types a file mentions. */
export const databaseTypes = (text: string): string[] => [...new Set([...text.matchAll(/\bKysely(?:\w*)<\s*(\w+)\s*>/g)].map((m) => m[1]!))];

export function sqlTables(ctx: GraphContext): Map<string, DbTable> {
  const out = new Map<string, DbTable>();
  const { files, rel } = ctx;
  for (const f of files.values())
    for (const name of f.databaseTypes ?? []) {
      const o = shapeAt(ctx, f, name);
      if (!o) continue;
      for (const t of o.shape.fields) {
        if (out.has(t.name)) continue;
        const row = t.to ? shapeAt(ctx, o.f, t.to) : undefined;
        out.set(t.name, { id: `kysely:${t.name}`, name: t.name, via: "kysely", file: rel((row ?? o).f.absPath), line: row ? row.shape.line : t.line, fields: (row?.shape.fields ?? []).map((x) => ({ name: x.name, type: x.type.replace(/^Generated<(.+)>$/, "$1"), line: x.line })) });
      }
    }
  return out;
}

function shapeAt(ctx: GraphContext, f: FileExtract, name: string): { f: FileExtract; shape: Pick<RawEntity, "fields" | "line"> } | undefined {
  // (types come through `import type` too)
  const seek = (g: FileExtract, local: string, depth: number): ReturnType<typeof shapeAt> => {
    if (depth > 6) return undefined;
    const own = g.shapes && Object.hasOwn(g.shapes, local) ? g.shapes[local] : g.decls.find((d) => d.local === local)?.entity;
    if (own) return { f: g, shape: own };
    const imp = g.imports.find((i) => i.names.some((n) => n.local === local));
    const to = imp?.resolved?.kind === "local" ? ctx.files.get(imp.resolved.path) : undefined;
    return to ? exported(to, imp!.names.find((n) => n.local === local)!.imported, depth + 1) : undefined;
  };
  const exported = (g: FileExtract, name: string, depth: number): ReturnType<typeof shapeAt> => {
    const e = g.exports.find((x) => x.exported === name);
    if (e?.local) return seek(g, e.local, depth);
    for (const x of e ? [e] : g.exports.filter((y) => y.exported === "*")) {
      const r = x.from !== undefined ? g.imports[x.from]?.resolved : undefined;
      const h = r?.kind === "local" ? ctx.files.get(r.path) : undefined;
      const hit = h && depth < 6 ? exported(h, x.imported && x.imported !== "*" ? x.imported : name, depth + 1) : undefined;
      if (hit) return hit;
    }
    return undefined;
  };
  return seek(f, name, 0);
}

export function sqlCall(ctx: GraphContext, f: FileExtract, c: RawSqlCall, tables: Map<string, DbTable>): DbCall | undefined {
  const [reads, writes, filters] = [new Touched(), new Touched(), new Touched()];
  const tableOf = (alias: string): DbTable => {
    const name = c.tables[alias] ?? alias;
    let t = tables.get(name) ?? tables.get(name.split(".").at(-1)!);
    if (!t) tables.set(name, (t = { id: `kysely:${name}`, name, via: "kysely", file: "", line: 0, fields: [] }));
    return t;
  };
  // (`with("recent", …)`: no table, unless the database has one by that name)
  const made = (alias: string) => !!c.derived?.includes(c.tables[alias] ?? alias) && !tables.has(c.tables[alias] ?? alias);
  const aliases = Object.keys(c.tables).filter((a) => !made(a));
  if (!aliases.length) return undefined;
  const main = tableOf(aliases[0]!);
  /** `p.id`, or `id`: of the table that has it, else the main one. */
  const put = (to: Touched, column: string) => {
    const parts = column.split(".");
    const field = parts.pop()!;
    const alias = parts.at(-1);
    if (field === "*") return whole(alias ?? "");
    const t = alias ? (aliases.includes(alias) ? tableOf(alias) : undefined) : (aliases.map(tableOf).find((x) => x.fields.some((y) => y.name === field)) ?? main);
    // (an outer query's table: that query's)
    if (t) to.add(t.id, [field]);
  };
  const whole = (alias: string) => {
    for (const t of alias ? [tableOf(alias)] : c.kind === "read" ? aliases.map(tableOf) : [main]) reads.add(t.id, t.fields.map((x) => x.name), { all: true });
  };
  c.reads?.forEach((x) => put(reads, x));
  c.all?.forEach(whole);
  if (c.more) reads.add(main.id, [], { more: true });
  c.filters?.forEach((x) => put(filters, x));
  if (c.sets !== undefined) {
    const s: DbArg = c.sets;
    const shape = shapeOf(ctx, f, s);
    writes.add(main.id, [...(shape?.keys.keys() ?? [])], !shape || shape.more ? { more: true } : {});
  }
  if (c.kind === "remove") writes.add(main.id, main.fields.map((x) => x.name), { all: true });
  const call: DbCall = { via: "kysely", op: c.op, table: main.id, name: main.name, line: c.line, col: c.col, ...(c.event ? { event: true as const } : {}) };
  return done(call, reads, writes, filters);
}
