import type { DbArg, FileExtract, RawEntity, RawModelCall } from "../../extract/types.ts";
import { memberName, type N, type SourceText, unwrap, walk } from "../../extract/util.ts";

/**
 * Mongoose and Sequelize: models are constants (`mongoose.model("User", schema)`,
 * `sequelize.define("user", {…})`) or classes (`User.init({…})`), and queries are calls on them.
 * The same name means another thing in each (`User.update`), so a call is read once per library that
 * has it, and the graph keeps the one that fits the model.
 */
const chain = (e: N): string => {
  const x = unwrap(e);
  if (x?.type === "Identifier") return x.name;
  if (x?.type === "MemberExpression" && !x.computed) return `${chain(x.object)}.${memberName(x.property)}`;
  return "?";
};
const prop = (o: N, key: string): N => {
  const x = unwrap(o);
  return x?.type === "ObjectExpression" ? unwrap(x.properties.find((p: N) => p.type === "Property" && memberName(p.key) === key)?.value) : undefined;
};
const text = (e: N): string | undefined => (unwrap(e)?.type === "Literal" && typeof unwrap(e).value === "string" ? unwrap(e).value : undefined);

/** The fields of a Mongoose schema's or a Sequelize model's object. */
function fieldsOf(o: N, src: SourceText, lib: "mongoose" | "sequelize"): RawEntity["fields"] {
  const x = unwrap(o);
  if (x?.type !== "ObjectExpression") return [];
  return x.properties.flatMap((p: N) => {
    const name = p.type === "Property" ? memberName(p.key) : undefined;
    if (!name) return [];
    let v = unwrap(p.value);
    const list = v?.type === "ArrayExpression";
    if (list) v = unwrap(v.elements[0]);
    const type = v?.type === "ObjectExpression" ? prop(v, "type") : v;
    const written = type?.type === "Identifier" || type?.type === "MemberExpression" ? memberName(type.property ?? type)! : type?.type === "CallExpression" ? (memberName(unwrap(type.callee)?.property ?? type.callee) ?? "column") : "object";
    const ref = lib === "mongoose" && v?.type === "ObjectExpression" ? (text(prop(v, "ref")) ?? (prop(v, "ref")?.type === "Identifier" ? prop(v, "ref").name : undefined)) : undefined;
    return [{ name, type: `${written}${list ? "[]" : ""}`, line: src.loc(p.start).line, ...(ref ? { to: `name:${ref}`, key: true as const } : {}), ...(v?.type === "ObjectExpression" && prop(v, "select")?.value === false ? { hidden: true as const } : {}) }];
  });
}

const plain = (name: string, type: string, line: number) => ({ name, type, line });

/** A module-level constant that is a schema or a model (`default`: the file's default export). */
export function moduleModel(name: string, init: N, out: FileExtract, src: SourceText) {
  const x = unwrap(init);
  if (x?.type !== "CallExpression" && x?.type !== "NewExpression") return;
  const callee = chain(x.callee);
  const line = src.loc(x.start).line;
  if (/(^|\.)Schema$/.test(callee) && unwrap(x.arguments[0])?.type === "ObjectExpression") {
    const stamps = prop(x.arguments[1], "timestamps");
    (out.schemas ??= {})[name] = { line, fields: [plain("_id", "ObjectId", line), ...fieldsOf(x.arguments[0], src, "mongoose"), ...(stamps && stamps.value !== false ? [plain("createdAt", "Date", line), plain("updatedAt", "Date", line)] : [])] };
  } else if (/(^|\.)model$/.test(callee) && x.type === "CallExpression" && text(x.arguments[0]) && x.arguments[1]) {
    const schema = unwrap(x.arguments[1]);
    if (schema?.type === "Identifier") (out.models ??= {})[name] = { name: text(x.arguments[0])!, via: "mongoose", schema: schema.name, line };
    else {
      moduleModel(`${name} schema`, schema, out, src);
      if (out.schemas?.[`${name} schema`]) (out.models ??= {})[name] = { name: text(x.arguments[0])!, via: "mongoose", schema: `${name} schema`, line };
    }
  } else if (/\.define$/.test(callee) && text(x.arguments[0]) && unwrap(x.arguments[1])?.type === "ObjectExpression") (out.models ??= {})[name] = { name: text(x.arguments[0])!, via: "sequelize", line, fields: sequelizeFields(x.arguments[1], x.arguments[2], line, src) };
}

function sequelizeFields(o: N, options: N, line: number, src: SourceText): RawEntity["fields"] {
  const own = fieldsOf(o, src, "sequelize");
  const has = (n: string) => own.some((f) => f.name === n);
  return [...(has("id") ? [] : [plain("id", "INTEGER", line)]), ...own, ...(prop(options, "timestamps")?.value === false ? [] : ["createdAt", "updatedAt"].filter((n) => !has(n)).map((n) => plain(n, "DATE", line)))];
}

/** Statements about models: `User.init({…}, { sequelize })`, `User.hasMany(Post, { as: "posts" })`, in a function too. */
export function modelStatements(program: N, out: FileExtract, src: SourceText) {
  if (!/\.(init|hasMany|hasOne|belongsTo|belongsToMany)\(/.test(src.text)) return;
  walk(program, (n) => {
    const callee = n.type === "CallExpression" ? unwrap(n.callee) : undefined;
    if (callee?.type !== "MemberExpression") return;
    const of = unwrap(callee.object)?.type === "Identifier" ? unwrap(callee.object).name : memberName(unwrap(callee.object)?.property);
    const op = memberName(callee.property) ?? "";
    if (!of) return;
    if (op === "init" && n.arguments.length === 2 && prop(n.arguments[1], "sequelize")) (out.models ??= {})[of] = { name: of, via: "sequelize", line: src.loc(n.start).line, fields: sequelizeFields(n.arguments[0], n.arguments[1], src.loc(n.start).line, src) };
    else if (/^(hasMany|hasOne|belongsTo|belongsToMany)$/.test(op)) {
      const to = unwrap(n.arguments[0]);
      const name = to?.type === "Identifier" ? to.name : memberName(to?.property);
      if (name) (out.associations ??= []).push({ of, to: name, as: text(prop(n.arguments[1], "as")) ?? `${name.charAt(0).toLowerCase()}${name.slice(1)}${/Many$/.test(op) ? "s" : ""}`, line: src.loc(n.start).line });
    }
  });
}

type Base = Pick<RawModelCall, "op" | "root" | "target" | "sure" | "line" | "col">;
interface Tools {
  arg(e: N): DbArg;
  /** What a thing being saved carries. */
  saved(e: N): { sets?: DbArg; names?: string[]; more?: true };
}
const carries = (w: ReturnType<Tools["saved"]>) => ({ ...(w.sets !== undefined ? { sets: w.sets } : {}), ...(w.names?.length ? { setNames: w.names } : {}), ...(w.more ? { setMore: true as const } : {}) });

export const MODEL_OP =
  /^(find|findOne|findById|findOneAndUpdate|findByIdAndUpdate|findOneAndReplace|findOneAndDelete|findByIdAndDelete|updateOne|updateMany|replaceOne|create|insertMany|insertOne|deleteOne|deleteMany|countDocuments|estimatedDocumentCount|exists|distinct|aggregate|findAll|findByPk|findAndCountAll|findOrCreate|findOrBuild|findCreateFind|bulkCreate|update|destroy|count|sum|max|min|upsert|increment|decrement)$/;

/** Mongoose's reading of a call; `steps`: what's chained on it (`.select("name").populate("author")`). */
export function mongooseCall(base: Base, args: N[], steps: { name: string; call: N }[], t: Tools): RawModelCall | undefined {
  const { op } = base;
  const [a, b, c] = args;
  const c0 = { ...base, for: "mongoose" as const };
  const byId = /ById/.test(op) ? { byId: true as const } : {};
  const where = !byId.byId && a && !text(a) ? { where: [t.arg(a)] } : {};
  const out: RawModelCall = { ...c0, kind: "read", ...byId, ...where };
  /** `"name email -password"`, `{ name: 1 }`, `["name"]`. */
  const project = (e: N) => {
    const s = text(e);
    const x = unwrap(e);
    const names = s !== undefined ? s.split(/\s+/).filter(Boolean) : x?.type === "ObjectExpression" ? x.properties.flatMap((p: N) => (p.type === "Property" ? [`${unwrap(p.value)?.value === 0 || unwrap(p.value)?.value === false ? "-" : ""}${memberName(p.key)}`] : [])) : x?.type === "ArrayExpression" ? x.elements.flatMap((y: N) => text(y) ?? []) : undefined;
    if (!names) return void (e && (out.selectMore = true));
    const plus = names.filter((n: string) => n.startsWith("+")).map((n: string) => n.slice(1));
    const minus = names.filter((n: string) => n.startsWith("-")).map((n: string) => n.slice(1));
    const only = names.filter((n: string) => !/^[+-]/.test(n));
    if (only.length) out.selects = [...(out.selects ?? []), ...only];
    if (minus.length) out.omits = minus;
    if (plus.length) out.joins = [...(out.joins ?? []), ...plus.map((p: string) => `+${p}`)];
  };
  if (/^(find|findOne|findById)$/.test(op)) {
    if (b && unwrap(b)?.type !== "Identifier") project(b);
  } else if (/AndUpdate$|^findOneAndReplace$/.test(op)) Object.assign(out, update(b), { kind: "write", rows: true });
  else if (/AndDelete$/.test(op)) Object.assign(out, { kind: "remove", rows: true });
  else if (/^(updateOne|updateMany|replaceOne)$/.test(op)) Object.assign(out, update(b), { kind: "write" });
  else if (/^(create|insertMany|insertOne)$/.test(op)) {
    delete out.where;
    Object.assign(out, { kind: "write" }, carries(t.saved(a)));
  } else if (/^delete(One|Many)$/.test(op)) out.kind = "remove";
  else if (/^(countDocuments|estimatedDocumentCount|exists|count)$/.test(op)) out.kind = "count";
  else if (op === "distinct") {
    delete out.where;
    if (text(a)) out.selects = [text(a)!];
    if (b) out.where = [t.arg(b)];
  } else if (op === "aggregate") {
    delete out.where;
    out.selectMore = true;
    out.selects = [];
  } else return undefined;
  for (const s of steps) {
    const [x, y] = s.call.arguments;
    if (s.name === "select") project(x);
    else if (s.name === "populate") {
      const path = text(x) ?? text(prop(x, "path"));
      const only = text(y) ?? text(prop(x, "select"));
      if (path) for (const p of path.split(/\s+/)) only && !/(^|\s)[+-]/.test(only) ? (out.populated = [...(out.populated ?? []), ...only.split(/\s+/).map((f) => `${p}.${f}`)]) : (out.joins = [...(out.joins ?? []), p]);
    } else if (s.name === "sort") {
      const names = text(x)?.split(/\s+/).map((n) => n.replace(/^[+-]/, "")) ?? (unwrap(x)?.type === "ObjectExpression" ? unwrap(x).properties.flatMap((p: N) => memberName(p.key) ?? []) : []);
      out.wheres = [...(out.wheres ?? []), ...names.filter(Boolean)];
    } else if (/^(where|gt|lt|equals)$/.test(s.name) && text(x)) out.wheres = [...(out.wheres ?? []), text(x)!];
    else if (/^(countDocuments|count)$/.test(s.name)) out.kind = "count";
  }
  void c;
  return out;

  /** `{ name }`, `{ $set: { name }, $inc: { visits: 1 } }`. */
  function update(e: N) {
    const x = unwrap(e);
    if (x?.type !== "ObjectExpression") return carries(t.saved(e));
    const names: string[] = [];
    let more = false;
    const sets: N[] = [];
    for (const p of x.properties) {
      const k = p.type === "Property" ? memberName(p.key) : undefined;
      if (!k) more = true;
      else if (!k.startsWith("$")) names.push(k);
      else if (unwrap(p.value)?.type === "ObjectExpression") sets.push(...unwrap(p.value).properties);
      else more = true;
    }
    for (const p of sets) p.type === "Property" && memberName(p.key) ? names.push(memberName(p.key)!) : (more = true);
    return { ...(names.length ? { setNames: names.map((n) => n.split(".")[0]!) } : {}), ...(more ? { setMore: true as const } : {}) };
  }
}

/** Sequelize's reading of a call. */
export function sequelizeCall(base: Base, args: N[], t: Tools): RawModelCall | undefined {
  const { op } = base;
  const [a, b] = args;
  const read = (o: N): Partial<RawModelCall> => {
    const attributes = prop(o, "attributes");
    const names = (e: N): string[] => (unwrap(e)?.type === "ArrayExpression" ? unwrap(e).elements.flatMap((y: N) => text(y) ?? text(unwrap(y)?.elements?.[0]) ?? []) : []);
    const where = [prop(o, "where")].filter(Boolean).map(t.arg);
    const order = prop(o, "order");
    const sorted = order?.type === "ArrayExpression" ? order.elements.flatMap((y: N) => text(y) ?? text(unwrap(y)?.elements?.[0]) ?? []) : [];
    const include = prop(o, "include");
    return {
      ...(attributes?.type === "ArrayExpression" ? { selects: names(attributes) } : attributes?.type === "ObjectExpression" ? { omits: names(prop(attributes, "exclude")) } : attributes ? { selectMore: true as const, selects: [] } : {}),
      ...(where.length ? { where } : {}),
      ...(sorted.length ? { wheres: sorted } : {}),
      ...(include ? { includes: includesOf(include) } : {}),
      ...(o && unwrap(o)?.type !== "ObjectExpression" ? { selectMore: true as const } : {}),
    };
  };
  const includesOf = (e: N): NonNullable<RawModelCall["includes"]> =>
    (unwrap(e)?.type === "ArrayExpression" ? unwrap(e).elements : [e]).flatMap((raw: N) => {
      const y = unwrap(raw);
      if (y?.type === "Identifier") return [{ model: y.name }];
      if (text(y)) return [{ as: text(y)! }];
      const m = prop(y, "model") ?? prop(y, "association");
      const attributes = prop(y, "attributes");
      const as = text(prop(y, "as")) ?? text(m);
      const model = m?.type === "Identifier" ? m.name : undefined;
      const inner = prop(y, "include");
      return model || as ? [{ ...(model ? { model } : {}), ...(as ? { as } : {}), ...(attributes?.type === "ArrayExpression" ? { selects: attributes.elements.flatMap((z: N) => text(z) ?? []) } : {}), ...(inner ? { includes: includesOf(inner) } : {}) }] : [];
    });
  const c0 = { ...base, for: "sequelize" as const };
  if (/^(findAll|findOne|findAndCountAll)$/.test(op)) return { ...c0, kind: "read", ...read(a) };
  if (op === "findByPk") return { ...c0, kind: "read", ...read(b), byId: true };
  if (/^(findOrCreate|findOrBuild|findCreateFind)$/.test(op)) return { ...c0, kind: op === "findOrBuild" ? "read" : "write", rows: true, ...read(a), ...carries(prop(a, "defaults") ? t.saved(prop(a, "defaults")) : {}) };
  if (/^(create|bulkCreate|upsert)$/.test(op)) return { ...c0, kind: "write", ...carries(t.saved(a)) };
  if (op === "update") return { ...c0, kind: "write", ...(prop(b, "where") ? { where: [t.arg(prop(b, "where"))] } : {}), ...carries(t.saved(a)) };
  if (/crement$/.test(op)) return { ...c0, kind: "write", ...(prop(b, "where") ? { where: [t.arg(prop(b, "where"))] } : {}), ...(text(a) ? { setNames: [text(a)!] } : carries(t.saved(a))) };
  if (op === "destroy") return { ...c0, kind: "remove", ...(prop(a, "where") ? { where: [t.arg(prop(a, "where"))] } : {}) };
  if (/^(count|sum|max|min)$/.test(op)) return { ...c0, kind: "count", ...(prop(text(a) ? b : a, "where") ? { where: [t.arg(prop(text(a) ? b : a, "where"))] } : {}), ...(text(a) ? { wheres: [text(a)!] } : {}) };
  return undefined;
}
