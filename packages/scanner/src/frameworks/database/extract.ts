import type { DbArg, DbColumn, DeclExtract, FileExtract, RawDbCall } from "../../extract/types.ts";
import { isFunction, memberName, type N, runsOnEvent, type SourceText, unwrap, walk } from "../../extract/util.ts";
import { modelStatements, moduleModel } from "./activeModels.ts";
import { databaseTypes, sqlCallsIn, typeShapes } from "./kysely.ts";
import { entityOf, modelCallsIn, moduleRepository, repositoryFields, repositoryType } from "./models.ts";
import type { ExtractHooks } from "../extract.ts";

/**
 * Database calls in a file, as written (the graph finds their tables and fields: index.ts):
 * Prisma's `prisma.article.findMany({ select, where })` and Drizzle's `db.select({…}).from(users)`,
 * `db.query.users.findFirst({…})`, `db.insert(users).values({…})`; Drizzle's tables and relations;
 * constants that are parts of a query (`const userSelect = { id: true }`).
 */
const PRISMA_OP = /^(findUnique|findUniqueOrThrow|findFirst|findFirstOrThrow|findMany|create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany|count|aggregate|groupBy)$/;
const PRISMA_RAW = /^\$(queryRaw|executeRaw|queryRawUnsafe|executeRawUnsafe|queryRawTyped)$/;
const TABLE_MAKER = /^(pg|mysql|sqlite|singlestore|gel|mssql|cockroach)Table$|^(create|make)\w*Table$|^\w*Table$/;

export const databaseExtract: ExtractHooks = {
  id: "database",
  moduleVar(name, init, out, { src }) {
    const x = unwrap(init);
    moduleRepository(name, init, out);
    moduleModel(name, init, out, src);
    if (x?.type === "CallExpression") {
      table(name, x, out, src);
      relations(x, out);
    } else if (x?.type === "ObjectExpression" && looksLikeArgs(x)) (out.dbArgs ??= {})[name] = argOf(x);
    return false;
  },
  program(program, out, { src }) {
    for (const s of program.body) if (s.type === "ExportDefaultDeclaration") moduleModel("default", s.declaration, out, src);
    modelStatements(program, out, src);
    const types = databaseTypes(src.text);
    if (types.length) out.databaseTypes = types;
    // (few files say what a database holds)
    if (types.length || /["']kysely["']/.test(src.text) || /\b(interface|type) (DB|\w*Database|\w*Tables?)\b/.test(src.text)) for (const s of program.body) typeShapes(s, out, src);
  },
  classDecl(cls, decl, { src }) {
    const entity = entityOf(cls, src);
    if (entity) decl.entity = entity;
    const of = unwrap(cls.superClass)?.type === "Identifier" ? repositoryType({ type: "TSTypeReference", typeName: cls.superClass, typeArguments: cls.superTypeArguments ?? cls.superTypeParameters }) : undefined;
    if (of) decl.repositoryOf = of;
    const repos = repositoryFields(cls);
    const types = new Map(Object.entries(decl.fields ?? {}).map(([k, v]) => [`this.${k}`, v]));
    // (a method at a time: a name means another thing in the next one)
    const calls = (cls.body?.body ?? []).flatMap((m: N) => {
      const fn = isFunction(m.value) ? m.value : undefined;
      return m.value ? modelCallsIn(fn ? fn.body : m.value, fn?.params, repos, types, src) : [];
    });
    if (calls.length) decl.modelCalls = calls;
  },
  declBody(body, fn, decl, { src }) {
    const sql = sqlCallsIn(body, src);
    if (sql.length) decl.sqlCalls = sql;
    if (body.type !== "ClassBody") {
      const models = modelCallsIn(body, fn?.params, new Map(), new Map(), src);
      if (models.length) decl.modelCalls = models;
    }
    const calls = dbCallsIn(body, src, decl);
    if (calls.length) decl.dbCalls = calls;
  },
};

/** An object with `true`s in it, or a query's keys: worth keeping for whoever names it. */
function looksLikeArgs(x: N): boolean {
  return x.properties.length > 0 && x.properties.some((p: N) => {
    const v = p.type === "Property" ? unwrap(p.value) : undefined;
    return (v?.type === "Literal" && v.value === true) || (v?.type === "ObjectExpression" && /^(select|include|omit|where|columns|with|data)$/.test(memberName(p.key) ?? "")) || (v?.type === "ObjectExpression" && looksLikeArgs(v));
  });
}

/** An argument as plain data. */
export function argOf(e: N, vars?: ReadonlyMap<string, N>, depth = 0): DbArg {
  const x = unwrap(e);
  if (!x || depth > 14) return "?";
  if (x.type === "Literal") return x.value !== false && x.value !== null;
  if (x.type === "Identifier") {
    if (x.name === "undefined") return false;
    const local = vars?.get(x.name);
    if (local) return argOf(local, vars, depth + 1);
    return { ref: x.name };
  }
  if (x.type === "ObjectExpression") {
    const o: Record<string, DbArg> = {};
    const spread: DbArg[] = [];
    for (const p of x.properties) {
      if (p.type === "SpreadElement") {
        const s = argOf(p.argument, vars, depth + 1);
        // `...(q && { title: q })`: may be there
        spread.push(s);
      } else {
        const k = p.computed ? undefined : memberName(p.key);
        if (k === undefined) spread.push("?");
        else o[k] = argOf(p.value, vars, depth + 1);
      }
    }
    return { o, ...(spread.length ? { spread } : {}) };
  }
  if (x.type === "ArrayExpression") return { list: x.elements.map((i: N) => (unwrap(i)?.type === "Literal" && typeof unwrap(i).value === "string" ? { text: unwrap(i).value } : i ? argOf(i.type === "SpreadElement" ? i.argument : i, vars, depth + 1) : false)) };
  if (x.type === "LogicalExpression") return argOf(x.right, vars, depth + 1);
  if (x.type === "ConditionalExpression") {
    const [a, b] = [argOf(x.consequent, vars, depth + 1), argOf(x.alternate, vars, depth + 1)];
    return typeof a === "object" && typeof b === "object" ? { o: {}, spread: [a, b] } : typeof a === "object" ? a : typeof b === "object" ? b : a || b;
  }
  // `Prisma.validator<…>()({ … })`
  if (x.type === "CallExpression" && /validator/.test(memberName(unwrap(unwrap(unwrap(x.callee)?.callee))?.property) ?? "")) return argOf(x.arguments?.[0], vars, depth + 1);
  // (`items.map((i) => ({ sku: i.sku }))`: each of the list is that)
  if (x.type === "CallExpression" && memberName(unwrap(x.callee)?.property) === "map") {
    const fn = unwrap(x.arguments?.[0]);
    const ret = isFunction(fn) ? (fn.body?.type === "BlockStatement" ? fn.body.body.findLast((s: N) => s.type === "ReturnStatement")?.argument : fn.body) : undefined;
    if (ret) return { list: [argOf(ret, vars, depth + 1)] };
  }
  return "?";
}

/** `a.b.c` as its names from the root; undefined when something in it is computed or called. */
function chainOf(e: N): string[] | undefined {
  const x = unwrap(e);
  if (x?.type === "Identifier") return [x.name];
  if (x?.type === "ThisExpression") return ["this"];
  if (x?.type === "CallExpression") {
    // (`this.prisma()`, `getDb().user.findMany`, `db().query`)
    const c = chainOf(x.callee);
    return c && !x.arguments.some((a: N) => a) ? [...c.slice(0, -1), `${c.at(-1)}()`] : undefined;
  }
  if (x?.type === "AwaitExpression") return chainOf(x.argument);
  if (x?.type !== "MemberExpression" || x.computed) return undefined;
  const o = chainOf(x.object);
  return o && [...o, memberName(x.property) ?? "?"];
}

function dbCallsIn(root: N, src: SourceText, decl?: DeclExtract): RawDbCall[] {
  const out: RawDbCall[] = [];
  // (few functions talk to a database: look for one before reading further)
  let any = false;
  const vars = new Map<string, N>();
  walk(root, (n) => {
    if (n.type === "VariableDeclarator" && n.id?.type === "Identifier" && n.init) {
      const v = unwrap(n.init);
      if (v?.type === "ObjectExpression") vars.set(n.id.name, v);
    } else if (n.type === "CallExpression" || n.type === "TaggedTemplateExpression") any = true;
  });
  if (!any) return out;
  const timed = decl?.kind === "component" || decl?.kind === "hook";
  const at = (n: N, anc: N[]) => ({ line: src.loc(n.start).line, col: src.loc(n.start).col, ...(timed && runsOnEvent(anc, root) ? { event: true as const } : {}) });
  walk(root, (n, anc) => {
    if (n.type === "TaggedTemplateExpression") {
      const c = chainOf(n.tag);
      if (c && PRISMA_RAW.test(c.at(-1)!)) out.push({ via: "prisma", op: c.at(-1)!, root: c.slice(0, -1).join("."), ...at(n, anc) });
      return;
    }
    if (n.type !== "CallExpression") return;
    const callee = unwrap(n.callee);
    if (callee?.type !== "MemberExpression" || callee.computed) return;
    const op = memberName(callee.property) ?? "";
    if (PRISMA_OP.test(op) || op === "$count") {
      const c = chainOf(callee.object);
      if (!c) return;
      if (c.at(-2) === "query") out.push({ via: "drizzle", op: `query.${op}`, root: c.slice(0, -2).join("."), target: c.at(-1)!, args: argOf(n.arguments?.[0], vars), where: columnsIn(prop(n.arguments?.[0], ["where", "orderBy"])), ...at(n, anc) });
      else if (op === "$count") {
        const t = unwrap(n.arguments?.[0]);
        if (t?.type === "Identifier") out.push({ via: "drizzle", op: "count", root: c.join("."), target: t.name, picks: [], where: columnsIn([n.arguments[1]]), ...at(n, anc) });
      } else if (c.length >= 2) out.push({ via: "prisma", op, root: c.slice(0, -1).join("."), target: c.at(-1)!, ...(n.arguments?.length ? { args: argOf(n.arguments[0], vars) } : {}), ...at(n, anc) });
      // (`tx.db.update(users)`: Drizzle's, handed a table; the graph tells which it is)
      if (!/^(update|delete)$/.test(op) || !tableName(n.arguments?.[0])) return;
    }
    if (PRISMA_RAW.test(op)) {
      const c = chainOf(callee.object);
      if (c) out.push({ via: "prisma", op, root: c.join("."), ...at(n, anc) });
      return;
    }
    // Drizzle: the start of a chain (`db.select(…)`), read up to its end
    if (/^(select|selectDistinct|selectDistinctOn|insert|update|delete)$/.test(op)) {
      const c = chainOf(callee.object);
      if (!c) return;
      const chain = chainAbove(n, anc);
      const call = drizzleCall(op, n, chain, vars);
      if (call) out.push({ via: "drizzle", root: c.join("."), ...call, ...at(n, anc) });
    }
  });
  return out;
}

/** The calls made on a call's result, in order: `db.select().from(t).where(…)` → from, where. */
function chainAbove(n: N, anc: N[]): { name: string; args: N[] }[] {
  const out: { name: string; args: N[] }[] = [];
  let cur = n;
  for (let i = anc.length - 1; i > 0; i -= 2) {
    const [member, call] = [anc[i], anc[i - 1]];
    if (member.type !== "MemberExpression" || unwrap(member.object) !== cur || call.type !== "CallExpression" || unwrap(call.callee) !== member) break;
    out.push({ name: memberName(member.property) ?? "", args: call.arguments ?? [] });
    cur = call;
  }
  return out;
}

const prop = (e: N, keys: string[]): N[] => {
  const x = unwrap(e);
  return x?.type === "ObjectExpression" ? x.properties.filter((p: N) => p.type === "Property" && keys.includes(memberName(p.key) ?? "")).map((p: N) => p.value) : [];
};

/** Every `name.member` in some code: columns, once the graph knows the names that are tables. */
function columnsIn(list: N[]): DbColumn[] {
  const out: DbColumn[] = [];
  for (const e of list)
    if (e)
      walk(e, (n) => {
        if (n.type !== "MemberExpression" || n.computed || unwrap(n.object)?.type !== "Identifier") return;
        const c = { of: unwrap(n.object).name, field: memberName(n.property) };
        if (!out.some((o) => o.of === c.of && o.field === c.field)) out.push(c);
      });
  return out;
}

const tableName = (e: N): string | undefined => (unwrap(e)?.type === "Identifier" ? unwrap(e).name : unwrap(e)?.type === "MemberExpression" && unwrap(unwrap(e).object)?.type === "Identifier" ? `${unwrap(unwrap(e).object).name}.${memberName(unwrap(e).property)}` : undefined);

function drizzleCall(op: string, n: N, chain: { name: string; args: N[] }[], vars: ReadonlyMap<string, N>): Omit<RawDbCall, "via" | "root" | "line" | "col"> | undefined {
  const step = (name: string) => chain.find((c) => c.name === name);
  const target = op.startsWith("select") ? step("from")?.args[0] : n.arguments?.[0];
  const name = target && tableName(target);
  if (!name) return undefined;
  // (a Map's or a Set's `delete(key)`, an API client's: nothing after it says it's a query; the graph checks the name is a table)
  const where = columnsIn(chain.filter((c) => /^(where|orderBy|groupBy|having|on|\w*[jJ]oin)$/.test(c.name)).flatMap((c) => (/[jJ]oin$/.test(c.name) ? c.args.slice(1) : c.args)));
  const joins = chain.filter((c) => /[jJ]oin$/.test(c.name)).flatMap((c) => tableName(c.args[0]) ?? []);
  const call: Omit<RawDbCall, "via" | "root" | "line" | "col"> = { op, target: name, ...(where.length ? { where } : {}), ...(joins.length ? { joins } : {}) };
  const picked = op.startsWith("select") ? unwrap(n.arguments?.[op === "selectDistinctOn" ? 1 : 0]) : unwrap(step("returning")?.args[0]);
  const all = op.startsWith("select") ? !picked : !!step("returning") && !picked;
  if (picked) call.picks = picksOf(picked);
  else if (all) call.args = true;
  const values = step(op === "insert" ? "values" : "set")?.args[0];
  if (values) call.sets = argOf(values, vars);
  const conflict = step("onConflictDoUpdate") ?? step("onDuplicateKeyUpdate");
  const set = conflict && prop(conflict.args[0], ["set"])[0];
  if (set) call.sets = { o: {}, spread: [call.sets ?? "?", argOf(set, vars)] };
  return call;
}

/** `{ id: users.id, author: { name: users.name }, post: posts, n: count() }`: the columns, whole tables by their name alone. */
function picksOf(e: N): DbColumn[] {
  const x = unwrap(e);
  if (x?.type !== "ObjectExpression") return x?.type === "Identifier" ? [{ of: x.name }] : columnsIn([x]);
  return x.properties.flatMap((p: N): DbColumn[] => {
    const v = unwrap(p.type === "SpreadElement" ? p.argument : p.value);
    if (v?.type === "ObjectExpression") return picksOf(v);
    if (v?.type === "Identifier") return [{ of: v.name }];
    // `...getTableColumns(users)`
    if (v?.type === "CallExpression" && /^get(Table)?Columns$/.test(unwrap(v.callee)?.name ?? "") && tableName(v.arguments?.[0])) return [{ of: tableName(v.arguments[0])! }];
    return columnsIn([v]);
  });
}

/** `export const users = pgTable("users", { id: serial("id").primaryKey() })`, `schema.table(…)`, `(t) => ({ id: t.serial() })`. */
function table(name: string, x: N, out: FileExtract, src: SourceText) {
  const callee = unwrap(x.callee);
  const maker = callee?.type === "MemberExpression" ? memberName(callee.property) : callee?.name;
  if (!maker || !(TABLE_MAKER.test(maker) || (maker === "table" && callee.type === "MemberExpression"))) return;
  const text = unwrap(x.arguments?.[0]);
  let cols = unwrap(x.arguments?.[1]);
  if (isFunction(cols)) cols = unwrap(cols.body?.type === "BlockStatement" ? cols.body.body.findLast((s: N) => s.type === "ReturnStatement")?.argument : cols.body);
  if (text?.type !== "Literal" || typeof text.value !== "string" || cols?.type !== "ObjectExpression") return;
  const fields = cols.properties.flatMap((p: N) => {
    if (p.type === "SpreadElement") return [];
    const key = memberName(p.key);
    // the innermost call: the column's type (`varchar("name", …).notNull()`)
    let c = unwrap(p.value);
    while (c?.type === "CallExpression" && unwrap(c.callee)?.type === "MemberExpression" && unwrap(unwrap(c.callee).object)?.type === "CallExpression") c = unwrap(unwrap(c.callee).object);
    const type = c?.type === "CallExpression" ? (unwrap(c.callee)?.type === "MemberExpression" ? memberName(unwrap(c.callee).property) : unwrap(c.callee)?.name) : undefined;
    return key ? [{ name: key, type: type ?? "column", line: src.loc(p.start).line }] : [];
  });
  (out.tables ??= {})[name] = { name: text.value, line: src.loc(x.start).line, fields };
}

/** `relations(posts, ({ one, many }) => ({ author: one(users, …), tags: many(tags) }))`, `defineRelations(schema, (r) => ({ posts: { author: r.one.users(…) } }))`. */
function relations(x: N, out: FileExtract) {
  const maker = unwrap(x.callee)?.name;
  if (maker !== "relations" && maker !== "defineRelations") return;
  const fn = unwrap(x.arguments?.[1]);
  const body = isFunction(fn) ? unwrap(fn.body?.type === "BlockStatement" ? fn.body.body.findLast((s: N) => s.type === "ReturnStatement")?.argument : fn.body) : undefined;
  if (body?.type !== "ObjectExpression") return;
  const read = (o: N): Record<string, string> =>
    Object.fromEntries(
      o.properties.flatMap((p: N) => {
        const v = unwrap(p.value);
        const callee = v?.type === "CallExpression" ? unwrap(v.callee) : undefined;
        const to = callee?.type === "MemberExpression" ? memberName(callee.property) : tableName(v?.arguments?.[0]);
        return memberName(p.key) && to ? [[memberName(p.key)!, to]] : [];
      }),
    );
  if (maker === "relations") {
    const of = tableName(x.arguments?.[0]);
    if (of) (out.tableRelations ??= []).push({ of, relations: read(body) });
  } else for (const p of body.properties) if (memberName(p.key) && unwrap(p.value)?.type === "ObjectExpression") (out.tableRelations ??= []).push({ of: memberName(p.key)!, relations: read(unwrap(p.value)) });
}
