import type { DbArg, FileExtract, RawEntity, RawModelCall } from "../../extract/types.ts";
import { isFunction, memberName, type N, type SourceText, unwrap, walk } from "../../extract/util.ts";
import { MODEL_OP, mongooseCall, sequelizeCall } from "./activeModels.ts";
import { argOf } from "./extract.ts";

/**
 * Databases through classes: TypeORM's entities and repositories (MikroORM's are alike).
 * `@Entity() class User { @Column() name }` is a table; `this.users.find({ where, select })`,
 * `manager.save(User, …)`, `User.findOne()` and query builders are its calls. What a call is made on
 * is kept by name (a class, a repository's constant): the graph finds the table (modelCalls.ts).
 */
const COLUMN = /^(Column|PrimaryColumn|PrimaryGeneratedColumn|CreateDateColumn|UpdateDateColumn|DeleteDateColumn|VersionColumn|ObjectIdColumn|ViewColumn|TreeLevelColumn|VirtualColumn|Property|PrimaryKey|SerializedPrimaryKey|Enum|Embedded|Formula|Prop|ForeignKeyColumn|ForeignKey)$/;
const RELATION = /^(OneToOne|OneToMany|ManyToOne|ManyToMany|TreeParent|TreeChildren|BelongsTo|HasMany|HasOne|BelongsToMany)$/;
const REPOSITORY = /^(Repository|TreeRepository|MongoRepository|EntityRepository|SqlEntityRepository|BaseRepository)$/;
const MANAGER = /(^|\.)(manager|entityManager|em|dataSource|\w*DataSource|connection|queryRunner|transactionalEntityManager|orm)(\(\))?$/i;
/** `find` and the like: with options; `…By`: with a `where` alone. */
const FIND = /^(find|findOne|findOneOrFail|findAndCount|findAll|findByCursor)$/;
const FIND_BY = /^(findBy|findOneBy|findOneByOrFail|findAndCountBy)$/;
const FIND_ID = /^(findById|findByIds|findOneById)$/;
const COUNT = /^(count|countBy|exist|exists|existsBy|sum|average|minimum|maximum)$/;
const WRITE = /^(save|insert|upsert|update|persist|persistAndFlush|increment|decrement|restore|nativeInsert|nativeUpdate|updateAll)$/;
const REMOVE = /^(delete|remove|softDelete|softRemove|clear|removeAndFlush|nativeDelete|deleteAll)$/;
const OPTIONS = /^(where|select|relations|order|orderBy|take|skip|limit|offset|cache|lock|withDeleted|loadEagerRelations|join|comment|fields|populate|filters|transaction|loadRelationIds|relationLoadStrategy)$/;

export function entityOf(cls: N, src: SourceText): RawEntity | undefined {
  const decorator = (n: N, name: RegExp): N | undefined => (n.decorators ?? []).map((d: N) => unwrap(d.expression)).find((x: N) => x?.type === "CallExpression" && name.test(unwrap(x.callee)?.name ?? ""));
  const own = decorator(cls, cls.superClass ? /^(Entity|ViewEntity|ChildEntity|Schema|Table)$/ : /^(Entity|ViewEntity|ChildEntity|Schema)$/) ?? ((cls.decorators ?? []).some((d: N) => unwrap(d.expression)?.type === "Identifier" && unwrap(d.expression).name === "Table" && cls.superClass) ? { callee: { name: "Table" }, arguments: [] } : undefined);
  const lib = ({ Schema: "mongoose", Table: "sequelize" } as const)[unwrap(own?.callee)?.name as "Schema" | "Table"];
  const fields: RawEntity["fields"] = [];
  for (const m of cls.body?.body ?? []) {
    if (m.type !== "PropertyDefinition" && m.type !== "AccessorProperty") continue;
    const name = memberName(m.key);
    if (!name) continue;
    const written = m.typeAnnotation ? src.slice(m.typeAnnotation.typeAnnotation, 60) : undefined;
    const line = src.loc(m.key.start).line;
    const relation = decorator(m, RELATION);
    if (relation) {
      const kind = unwrap(relation.callee).name;
      const first = unwrap(relation.arguments[0]);
      const target = isFunction(first) ? unwrap(first.body) : first?.type === "ObjectExpression" ? unwrap(unwrap(prop(first, "entity"))?.body ?? prop(first, "entity")) : first;
      const to = target?.type === "Identifier" ? target.name : /^(?:Relation<|Collection<)?(\w+)/.exec(written ?? "")?.[1];
      if (to) fields.push({ name, type: written ?? to, line, to, ...(relation.arguments.some((a: N) => isTrue(prop(a, "eager"))) ? { eager: true } : {}), ...(/ToOne$|Parent$/.test(kind) ? { key: true } : {}) });
      continue;
    }
    const column = decorator(m, COLUMN) ?? ((m.decorators ?? []).some((d: N) => unwrap(d.expression)?.type === "Identifier" && COLUMN.test(unwrap(d.expression).name)) ? { arguments: [] } : undefined);
    if (!column) continue;
    const ref = prop(column.arguments[0], "ref") ?? prop(unwrap(column.arguments[0])?.elements?.[0], "ref");
    const text = unwrap(column.arguments[0]);
    const type = written ?? (text?.type === "Literal" ? String(text.value) : "column");
    const refName = ref?.type === "Literal" ? String(ref.value) : ref?.type === "Identifier" ? ref.name : ref?.type === "MemberExpression" ? named(ref.object) : undefined;
    fields.push({ name, type, line, ...(refName ? { to: `name:${refName}`, key: true as const } : {}), ...(column.arguments.some((a: N) => prop(a, "select")?.value === false) ? { hidden: true } : {}) });
  }
  if (!own && !fields.length) return undefined;
  if (lib === "mongoose") {
    const line = src.loc(cls.start).line;
    fields.unshift({ name: "_id", type: "ObjectId", line });
    if (isTrue(prop(own.arguments[0], "timestamps"))) fields.push({ name: "createdAt", type: "Date", line }, { name: "updatedAt", type: "Date", line });
  }
  const arg = unwrap(own?.arguments[0]);
  const table = arg?.type === "Literal" ? String(arg.value) : (prop(arg, "name") ?? prop(arg, "tableName"))?.value;
  return { ...(lib ? { via: lib } : {}), ...(own ? { table: typeof table === "string" ? table : cls.id?.name } : {}), fields, line: src.loc((cls.id ?? cls).start).line };
}

const prop = (o: N, key: string): N => {
  const x = unwrap(o);
  return x?.type === "ObjectExpression" ? unwrap(x.properties.find((p: N) => p.type === "Property" && memberName(p.key) === key)?.value) : undefined;
};
const isTrue = (x: N) => x?.type === "Literal" && x.value === true;
const named = (e: N): string | undefined => (unwrap(e)?.type === "Identifier" ? unwrap(e).name : undefined);

/** `Repository<User>`, `Repository<User> & X`: User. */
export function repositoryType(ann: N): string | undefined {
  const t = ann?.type === "TSTypeAnnotation" ? ann.typeAnnotation : ann;
  if (t?.type === "TSIntersectionType") return t.types.map(repositoryType).find(Boolean);
  if (t?.type !== "TSTypeReference" || !REPOSITORY.test(t.typeName?.name ?? "")) return undefined;
  const of = t.typeArguments?.params?.[0];
  return of?.type === "TSTypeReference" ? of.typeName?.name : undefined;
}
/** `getRepository(User)`, `dataSource.getRepository(User)`, with `.extend({…})`. */
export function repositoryMade(e: N): string | undefined {
  let x = unwrap(e);
  if (x?.type === "AwaitExpression") x = unwrap(x.argument);
  if (x?.type !== "CallExpression") return undefined;
  const callee = unwrap(x.callee);
  const name = callee?.type === "Identifier" ? callee.name : memberName(callee?.property);
  if (/^get(Tree|Mongo|Custom)?Repository$/.test(name ?? "")) return named(x.arguments[0]);
  return callee?.type === "MemberExpression" && /^(extend|withRepository)$/.test(name ?? "") ? (repositoryMade(callee.object) ?? named(x.arguments[0])) : undefined;
}

const chainText = (e: N): string => {
  const x = unwrap(e);
  if (x?.type === "Identifier") return x.name;
  if (x?.type === "ThisExpression") return "this";
  if (x?.type === "MemberExpression" && !x.computed) return `${chainText(x.object)}.${memberName(x.property)}`;
  if (x?.type === "CallExpression") return `${chainText(x.callee)}()`;
  if (x?.type === "AwaitExpression") return chainText(x.argument);
  return "?";
};
const texts = (e: N): string[] => {
  const x = unwrap(e);
  if (x?.type === "ArrayExpression") return x.elements.flatMap(texts);
  if (x?.type === "TemplateLiteral") return [x.quasis.map((q: N) => q.value?.cooked ?? "").join(" ? ")];
  return x?.type === "Literal" && typeof x.value === "string" ? [x.value] : [];
};

/** The repositories a class's fields are: `this.users` → User. */
export function repositoryFields(cls: N): Map<string, string> {
  const out = new Map<string, string>();
  const read = (holder: N, target: N) => {
    const injected = (holder.decorators ?? []).map((d: N) => unwrap(d.expression)).find((x: N) => /^Inject(Repository|Model)$/.test(unwrap(x?.callee)?.name ?? ""));
    const name = memberName(target?.key ?? target);
    const entity = repositoryType(target?.typeAnnotation) ?? named(injected?.arguments[0]) ?? named(unwrap(injected?.arguments[0])?.object) ?? repositoryMade(holder.value);
    if (name && entity) out.set(`this.${name}`, entity);
  };
  for (const m of cls.body?.body ?? []) {
    if (m.type === "PropertyDefinition") read(m, m);
    else if (m.kind === "constructor") {
      for (const p of m.value.params ?? []) if (p.type === "TSParameterProperty") read(p, p.parameter?.type === "AssignmentPattern" ? p.parameter.left : p.parameter);
      walk(m.value.body, (n) => {
        if (n.type === "AssignmentExpression" && unwrap(n.left?.object)?.type === "ThisExpression" && repositoryMade(n.right)) out.set(`this.${memberName(n.left.property)}`, repositoryMade(n.right)!);
      });
    }
  }
  return out;
}

/** The calls of a body. `fields`: the class's repositories; `types`: what its other fields and names are (`this.users` → UserRepository). */
export function modelCallsIn(body: N, params: N[] | undefined, fields: ReadonlyMap<string, string>, types: ReadonlyMap<string, string>, src: SourceText): RawModelCall[] {
  const out: RawModelCall[] = [];
  const repos = new Map(fields);
  const vars = new Map<string, N>();
  // what's set on a thing before it's saved: `user.name = x`, `Object.assign(user, dto)`
  const set = new Map<string, { names: string[]; more: boolean }>();
  let any = false;
  const param = (raw: N) => {
    const p = raw?.type === "AssignmentPattern" ? raw.left : raw;
    const entity = p?.type === "Identifier" ? repositoryType(p.typeAnnotation) : undefined;
    if (entity) repos.set(p.name, entity);
  };
  params?.forEach(param);
  const setOf = (name: string) => set.get(name) ?? set.set(name, { names: [], more: false }).get(name)!;
  walk(body, (n) => {
    if (isFunction(n)) n.params.forEach(param);
    else if (n.type === "VariableDeclarator" && n.id?.type === "Identifier" && n.init) {
      const entity = repositoryType(n.id.typeAnnotation) ?? repositoryMade(n.init);
      if (entity) repos.set(n.id.name, entity);
      else vars.set(n.id.name, unwrap(n.init)?.type === "AwaitExpression" ? unwrap(unwrap(n.init).argument) : unwrap(n.init));
    } else if (n.type === "UpdateExpression" && named(unwrap(n.argument)?.object)) setOf(named(unwrap(n.argument).object)!).names.push(memberName(unwrap(n.argument).property) ?? "?");
    else if (n.type === "AssignmentExpression" && n.left?.type === "MemberExpression" && !n.left.computed && named(n.left.object)) setOf(named(n.left.object)!).names.push(memberName(n.left.property) ?? "?");
    else if (n.type === "CallExpression") {
      any = true;
      // `article.comments.push(comment)`
      const list = /\.(push|splice|unshift)$/.test(chainText(n.callee)) ? unwrap(unwrap(n.callee).object) : undefined;
      if (list?.type === "MemberExpression" && named(list.object)) setOf(named(list.object)!).names.push(memberName(list.property) ?? "?");
      if (chainText(n.callee) === "Object.assign" && named(n.arguments[0]))
        for (const a of n.arguments.slice(1)) {
          const o = unwrap(a);
          if (o?.type === "ObjectExpression") for (const p of o.properties) p.type === "Property" ? setOf(named(n.arguments[0])!).names.push(memberName(p.key) ?? "?") : (setOf(named(n.arguments[0])!).more = true);
          else setOf(named(n.arguments[0])!).more = true;
        }
    }
  });
  if (!any) return out;
  const arg = (e: N): DbArg => argOf(e, vars);

  /** What an expression is a repository of; `maybe`: by its name only, the graph knows. */
  const on = (e: N): { target: string; sure: boolean } | undefined => {
    const x = unwrap(e);
    const key = chainText(x);
    const known = repos.get(key) ?? (x?.type === "CallExpression" ? repositoryMade(x) : undefined);
    if (known) return { target: known, sure: true };
    if (key === "this") return { target: "this", sure: false };
    const type = types.get(key);
    if (type) return { target: type, sure: false };
    return x?.type === "Identifier" && !vars.has(x.name) ? { target: x.name, sure: false } : undefined;
  };
  const at = (n: N) => {
    const l = src.loc((unwrap(n.callee)?.property ?? n).start);
    return { line: l.line, col: l.col };
  };
  /** What a saved thing carries: an object, one made just before (`repo.create({…})`, `new User()`), one changed since it was read. */
  const saved = (e: N, depth = 0): { sets?: DbArg; names?: string[]; more?: true } => {
    let x = unwrap(e);
    if (x?.type === "AwaitExpression") x = unwrap(x.argument);
    if (x?.type === "ArrayExpression" && x.elements.length === 1) x = unwrap(x.elements[0]);
    if (x?.type === "ObjectExpression") return { sets: arg(x) };
    if (x?.type === "CallExpression" && /^(create|merge|assign)$/.test(memberName(unwrap(x.callee)?.property) ?? "")) {
      const o = x.arguments.map(unwrap).findLast((a: N) => a?.type === "ObjectExpression" || a?.type === "Identifier");
      return o ? saved(o, depth + 1) : { more: true };
    }
    if (x?.type === "Identifier" && depth < 4) {
      const s = set.get(x.name);
      const init = vars.get(x.name);
      const made = init && init !== x && /^(ObjectExpression|CallExpression|NewExpression)$/.test(init.type) ? (init.type === "NewExpression" ? (unwrap(init.arguments[0]) ? saved(init.arguments[0], depth + 1) : {}) : saved(init, depth + 1)) : undefined;
      if (!s && !made) return { more: true };
      const names = [...(s?.names ?? []), ...(made?.names ?? [])];
      return { ...(made?.sets ? { sets: made.sets } : {}), ...(names.length ? { names } : {}), ...(s?.more || (made?.more && !names.length) || (!names.length && !made?.sets) ? { more: true as const } : {}) };
    }
    return { more: true };
  };

  // query builders kept in a variable: every chain that starts from it is one query
  const builders = new Map<string, RawModelCall & { alias: Map<string, string> }>();
  const heads = new Set<N>();
  walk(body, (n, anc) => {
    if (n.type !== "CallExpression" || heads.has(n)) return;
    const callee = unwrap(n.callee);
    if (callee?.type !== "MemberExpression" || callee.computed) return;
    const op = memberName(callee.property) ?? "";
    const first = unwrap(n.arguments[0]);

    if (op === "createQueryBuilder" || op === "createSelectQueryBuilder") {
      const repo = on(callee.object);
      const entity = named(first);
      const alias = texts(n.arguments[entity ? 1 : 0])[0];
      const call: RawModelCall & { alias: Map<string, string> } = { op: "query", root: chainText(callee.object), target: entity ?? repo?.target, sure: !!entity || !!repo?.sure, ...at(n), kind: "read", alias: new Map(alias ? [[alias, ""]] : []) };
      const steps = chainAbove(n, anc);
      steps.forEach((s) => heads.add(s.call));
      const top = anc[anc.length - 1 - steps.length * 2];
      const holder = top?.type === "AwaitExpression" ? anc[anc.length - 2 - steps.length * 2] : top;
      const build = () => {
        for (const s of steps) builderStep(call, s.name, s.call.arguments);
        out.push(call);
      };
      if (holder?.type === "VariableDeclarator" && holder.id?.type === "Identifier") builders.set(holder.id.name, call);
      return build();
    }
    const root = rootOf(n);
    const builder = root && builders.get(root);
    if (builder) {
      builderStep(builder, op, n.arguments);
      return;
    }

    // Mongoose's and Sequelize's: a thing's own `user.save()`, `user.update({…})`, `user.destroy()`
    const own = named(callee.object);
    if (own && /^(save|update|destroy|remove|deleteOne|reload)$/.test(op)) {
      const model = modelBehind(vars.get(own));
      if (model) {
        const w = op === "save" ? saved(callee.object) : saved(first);
        for (const lib of ["mongoose", "sequelize"] as const)
          out.push({ op, root: own, target: model, sure: false, ...at(n), for: lib, kind: op === "save" || op === "update" ? "write" : op === "reload" ? "read" : "remove", ...(/^(save|update)$/.test(op) ? { ...(w.sets !== undefined ? { sets: w.sets } : {}), ...(w.names?.length ? { setNames: w.names } : {}), ...(w.more ? { setMore: true as const } : {}) } : {}) });
        return;
      }
    }

    let repo = on(callee.object);
    let args: N[] = n.arguments;
    // `manager.find(User, { … })`
    if (!repo?.sure && MANAGER.test(chainText(callee.object)) && first?.type === "Identifier" && /^[A-Z]/.test(first.name)) {
      repo = { target: first.name, sure: true };
      args = args.slice(1);
    } else if (!repo?.sure && MANAGER.test(chainText(callee.object)) && /^(save|remove|persist|persistAndFlush|softRemove|insert|removeAndFlush)$/.test(op) && first?.type === "Identifier") {
      // `manager.save(user)`: what it was made as
      const made = vars.get(first.name);
      const entity = made?.type === "NewExpression" ? named(made.callee) : made?.type === "CallExpression" && memberName(unwrap(made.callee)?.property) === "create" ? named(made.arguments[0]) : undefined;
      if (!entity) return;
      repo = { target: entity, sure: true };
    }
    if (!repo || isFunction(unwrap(args[0]))) return;
    if (MODEL_OP.test(op) && !isFunction(first)) {
      const base = { op, root: chainText(callee.object), target: repo.target, sure: repo.sure, ...at(n) };
      const tools = { arg, saved };
      const m = mongooseCall(base, n.arguments, chainAbove(n, anc), tools);
      const s = sequelizeCall(base, n.arguments, tools);
      if (m) out.push(m);
      if (s) out.push(s);
    }
    // (`cache.delete(key)`, `list.find(…)`: only a class or a constant the graph knows is a table)
    const base = { op, root: chainText(callee.object), target: repo.target, sure: repo.sure, ...at(n) };
    const [a, b] = args;
    if (FIND.test(op) || FIND_BY.test(op) || FIND_ID.test(op)) {
      const options = FIND.test(op) ? unwrap(b)?.type === "ObjectExpression" ? unwrap(b) : unwrap(a)?.type === "Identifier" && vars.get(unwrap(a).name)?.type === "ObjectExpression" ? vars.get(unwrap(a).name) : unwrap(a) : undefined;
      const isOptions = options?.type === "ObjectExpression" && options.properties.some((p: N) => p.type === "Property" && OPTIONS.test(memberName(p.key) ?? ""));
      const get = (...keys: string[]) => (isOptions ? keys.map((k) => prop(options, k)).find(Boolean) : undefined);
      const where = isOptions ? [get("where"), get("order", "orderBy")].filter(Boolean) : FIND_ID.test(op) || !a ? [] : [a];
      const select = get("select", "fields");
      const relations = get("relations", "populate");
      out.push({ ...base, kind: "read", ...(select ? { select: arg(select) } : {}), ...(relations ? { relations: arg(relations) } : {}), ...(where.length ? { where: where.map(arg) } : {}), ...(FIND_ID.test(op) || (a && !isOptions && unwrap(a).type !== "ObjectExpression" && op === "findOne" && !FIND_BY.test(op)) ? { byId: true as const, where: [] } : {}) });
    } else if (COUNT.test(op)) out.push({ ...base, kind: "count", where: args.map((x) => arg(prop(x, "where") ?? x)) });
    else if (WRITE.test(op)) {
      const two = /^(update|nativeUpdate|increment|decrement|restore)$/.test(op);
      const w = two ? (/crement$/.test(op) ? { names: texts(b) } : op === "restore" ? {} : saved(b)) : saved(a);
      out.push({ ...base, kind: "write", ...(two && unwrap(a)?.type === "ObjectExpression" ? { where: [arg(a)] } : {}), ...(w.sets !== undefined ? { sets: w.sets } : {}), ...(w.names?.length ? { setNames: w.names } : {}), ...(w.more ? { setMore: true as const } : {}) });
    } else if (REMOVE.test(op)) out.push({ ...base, kind: "remove", ...(unwrap(a)?.type === "ObjectExpression" ? { where: [arg(a)] } : {}) });
  });
  return out.map(({ alias: _alias, ...c }: RawModelCall & { alias?: unknown }) => c);

  /** The model a variable's thing is of: `new User(…)`, `await User.findOne(…)`. */
  function modelBehind(init: N | undefined): string | undefined {
    if (init?.type === "NewExpression") return named(init.callee) ?? repos.get(chainText(init.callee));
    let x = init;
    let op: string | undefined;
    while (x?.type === "CallExpression" && unwrap(x.callee)?.type === "MemberExpression") {
      op = memberName(unwrap(x.callee).property);
      x = unwrap(unwrap(x.callee).object);
    }
    return op && /^(find|create|build)/.test(op) ? (named(x) ?? repos.get(chainText(x))) : undefined;
  }
  function rootOf(n: N): string | undefined {
    let x = n;
    while (x?.type === "CallExpression" || x?.type === "MemberExpression") x = unwrap(x.type === "CallExpression" ? x.callee : x.object);
    return x?.type === "Identifier" ? x.name : undefined;
  }
  /** One step of a query builder. */
  function builderStep(c: RawModelCall & { alias: Map<string, string> }, name: string, args: N[]) {
    /** `article.slug` → the path from the main table: `slug`, `author.name` for a joined one. */
    const pathOf = (t: string): string | undefined => {
      const [a, ...rest] = t.split(".");
      if (!rest.length) return c.alias.has(t) ? c.alias.get(t) : undefined;
      const base = c.alias.get(a!);
      return base === undefined ? undefined : [base, ...rest].filter(Boolean).join(".");
    };
    const inText = (list: string[]) => list.flatMap((t) => [...t.matchAll(/["`]?(\w+)["`]?\.["`]?(\w+)["`]?/g)].flatMap((m) => pathOf(`${m[1]}.${m[2]}`) ?? []));
    const add = (key: "selects" | "wheres" | "joins", list: string[]) => list.length && (c[key] = [...new Set([...(c[key] ?? []), ...list])]);
    const [a, b] = args;
    if (/^(select|addSelect)$/.test(name)) {
      if (name === "select") c.selects = [];
      for (const t of texts(a)) {
        const p = /^\w+(\.\w+)?$/.test(t) ? pathOf(t) : undefined;
        if (p !== undefined) add("selects", [p]);
        else add("selects", inText([t]));
      }
      if (!texts(a).length && args.length) c.selectMore = true;
    } else if (/^(from|into|update|delete)$/.test(name)) {
      if (named(a)) {
        c.target = named(a)!;
        c.sure = true;
      }
      if (texts(b)[0]) c.alias.set(texts(b)[0]!, "");
      if (name === "delete") c.kind = "remove";
      else if (name !== "from") c.kind = "write";
    } else if (name === "insert") c.kind = "write";
    else if (/Join(AndSelect|AndMapOne|AndMapMany)?$/.test(name)) {
      const [of, alias, on] = /AndMap/.test(name) ? args.slice(1) : args;
      const path = texts(of)[0] && pathOf(texts(of)[0]!);
      if (path && texts(alias)[0]) c.alias.set(texts(alias)[0]!, path);
      if (path && /And(Select|Map)/.test(name)) add("joins", [path]);
      add("wheres", inText(texts(on)));
    } else if (/^(where|andWhere|orWhere|having|andHaving|orHaving|orderBy|addOrderBy|groupBy|addGroupBy|setFindOptions)$/.test(name)) {
      if (unwrap(a)?.type === "ObjectExpression") c.where = [...(c.where ?? []), arg(a)];
      else add("wheres", inText(texts(a)));
      // (an UPDATE's own columns have no table's name)
      if (c.kind !== "read") add("wheres", texts(a).flatMap((t) => [...t.matchAll(/(?<![:.\w])([a-z]\w*)\s*(?:=|<|>|!=|in\b|like\b|is\b)/gi)].map((m) => m[1]!)));
    } else if (name === "whereInIds") c.byId = true;
    else if (/^(set|values)$/.test(name)) {
      const s = saved(a);
      if (s.sets !== undefined) c.sets = s.sets;
      if (s.more) c.setMore = true;
    } else if (name === "getCount" && c.kind === "read" && !c.gets) c.counts = true;
    else if (/^(get|stream|execute)/.test(name)) {
      c.gets = true;
      delete c.counts;
    }
  }
}

/** The calls made on a call's result, in order. */
function chainAbove(n: N, anc: N[]): { name: string; call: N }[] {
  const out: { name: string; call: N }[] = [];
  let cur = n;
  for (let i = anc.length - 1; i > 0; i -= 2) {
    const [member, call] = [anc[i], anc[i - 1]];
    if (member.type !== "MemberExpression" || unwrap(member.object) !== cur || call.type !== "CallExpression" || unwrap(call.callee) !== member) break;
    out.push({ name: memberName(member.property) ?? "", call });
    cur = call;
  }
  return out;
}

/** `export const users = dataSource.getRepository(User)`. */
export function moduleRepository(name: string, init: N, out: FileExtract) {
  const entity = repositoryMade(init);
  if (entity) (out.repositories ??= {})[name] = entity;
}
