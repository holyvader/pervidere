import type { CodeRef, NestClass, NestMiddleware } from "../../extract/types.ts";
import { isFunction, memberName, type N, type SourceText, unwrap, walk } from "../../extract/util.ts";
import type { ExtractHooks } from "../extract.ts";

/**
 * NestJS in a file: controllers, GraphQL resolvers, gateways and message handlers with the endpoints
 * their methods answer; guards, pipes and interceptors on them; modules (the controllers they hold,
 * the middlewares they put on paths, what they put under a path); and the app's own settings
 * (`setGlobalPrefix`, versions, global guards).
 */
const HTTP: Record<string, string> = { Get: "GET", Post: "POST", Put: "PUT", Patch: "PATCH", Delete: "DELETE", Options: "OPTIONS", Head: "HEAD", All: "ALL", Search: "SEARCH", Sse: "GET" };
const GRAPHQL: Record<string, string> = { Query: "QUERY", Mutation: "MUTATION", Subscription: "SUBSCRIPTION", ResolveField: "FIELD", ResolveProperty: "FIELD" };
const MESSAGE: Record<string, string> = { SubscribeMessage: "MESSAGE", MessagePattern: "MESSAGE", EventPattern: "EVENT", GrpcMethod: "MESSAGE" };
const TYPES: Record<string, NestClass["type"]> = { Controller: "controller", Resolver: "resolver", WebSocketGateway: "gateway", Module: "module" };
const ENHANCER = /^Use(Guards|Pipes|Interceptors)$/;

interface Decorator {
  name: string;
  args: N[];
  start: number;
}
const decoratorsOf = (n: N): Decorator[] =>
  (n.decorators ?? []).flatMap((d: N) => {
    const x = unwrap(d.expression);
    const callee = x?.type === "CallExpression" ? unwrap(x.callee) : x;
    const name = callee?.type === "Identifier" ? callee.name : callee?.type === "MemberExpression" ? memberName(callee.property) : undefined;
    return name ? [{ name, args: x.type === "CallExpression" ? x.arguments : [], start: d.start }] : [];
  });

const propOf = (o: N, key: string): N => {
  const x = unwrap(o);
  return x?.type === "ObjectExpression" ? unwrap(x.properties.find((p: N) => p.type === "Property" && memberName(p.key) === key)?.value) : undefined;
};
/** A path or a name as written: text, a constant in braces. */
function textOf(e: N): string | undefined {
  const x = unwrap(e);
  if (x?.type === "Literal") return x.value === null ? undefined : String(x.value);
  if (x?.type === "TemplateLiteral") return x.quasis.map((q: N, i: number) => (q.value?.cooked ?? "") + (i < x.expressions.length ? (textOf(x.expressions[i]) ?? "[…]") : "")).join("");
  if (x?.type === "BinaryExpression" && x.operator === "+") return (textOf(x.left) ?? "[…]") + (textOf(x.right) ?? "[…]");
  if (x?.type === "Identifier") return `{${x.name}}`;
  // (`config.get("app.apiPrefix")`: told when it runs)
  if (x?.type === "CallExpression" && unwrap(x.arguments[0])?.type === "Literal" && typeof unwrap(x.arguments[0]).value === "string") return `{${unwrap(x.arguments[0]).value.split(/[.:]/).at(-1).replace(/\W/g, "_")}}`;
  if (x?.type === "MemberExpression" && !x.computed && unwrap(x.object)?.type === "Identifier") return `{${unwrap(x.object).name}.${memberName(x.property)}}`;
  return undefined;
}
const textsOf = (e: N): string[] => {
  const x = unwrap(e);
  return x?.type === "ArrayExpression" ? x.elements.flatMap((y: N) => textOf(y) ?? []) : [textOf(x)].filter((t): t is string => t !== undefined);
};
/** A class handed over: itself, an instance, one a mixin makes (`AuthGuard('jwt')`: the mixin). */
function refOf(e: N): CodeRef[] {
  const x = unwrap(e);
  if (x?.type === "Identifier") return [{ local: x.name }];
  if (x?.type === "NewExpression" || x?.type === "CallExpression") return refOf(x.callee);
  if (x?.type === "MemberExpression" && !x.computed && unwrap(x.object)?.type === "Identifier") return [{ local: unwrap(x.object).name, member: memberName(x.property) }];
  if (x?.type === "SpreadElement") return refOf(x.argument).map((r) => ({ ...r, all: true }));
  return [];
}
/** The file's lists, by name (`const providers = [...]`), set while its classes are read. */
let lists = new Map<string, N>();
/** A list's elements, the file's own lists in it (`[...common]`) read in place. */
const elementsOf = (e: N, depth = 0): N[] => {
  const x = unwrap(e);
  if (x?.type === "Identifier" && lists.has(x.name) && depth < 5) return elementsOf(lists.get(x.name), depth + 1);
  if (x?.type !== "ArrayExpression") return [];
  return x.elements.flatMap((y: N) => (y?.type === "SpreadElement" ? (unwrap(y.argument)?.type === "Identifier" && lists.has(unwrap(y.argument).name) ? elementsOf(y.argument, depth + 1) : [y]) : y ? [y] : []));
};
const refsIn = (e: N): CodeRef[] => (unwrap(e)?.type === "Identifier" && !lists.has(unwrap(e).name) ? refOf(e).map((r) => ({ ...r, all: true as const })) : elementsOf(e).flatMap(refOf));
const uses = (list: Decorator[]) => list.filter((d) => ENHANCER.test(d.name)).toSorted((a, b) => order(a.name) - order(b.name)).flatMap((d) => d.args.flatMap(refOf));
/** Guards run first, then interceptors, then pipes. */
const order = (name: string) => ["UseGuards", "UseInterceptors", "UsePipes"].indexOf(name);

export const nestExtract: ExtractHooks = {
  id: "nest",
  prepare(program, out, { src }) {
    lists = new Map();
    if (!/Controller|@Module/.test(src.text)) return;
    for (const s of program.body) {
      const d = s.type === "ExportNamedDeclaration" ? s.declaration : s;
      if (d?.type !== "VariableDeclaration") continue;
      for (const v of d.declarations) if (v.id?.type === "Identifier" && unwrap(v.init)?.type === "ArrayExpression") lists.set(v.id.name, v.init);
    }
    for (const [name, list] of lists) {
      const names = elementsOf(list).flatMap(refOf);
      if (names.some((r) => /Controller$/.test(r.local))) (out.nestLists ??= {})[name] = names;
    }
  },
  classDecl(cls, decl, { src }) {
    const own = decoratorsOf(cls);
    const kind = own.find((d) => Object.hasOwn(TYPES, d.name));
    const methods = (cls.body?.body ?? []).filter((m: N) => m.type === "MethodDefinition" && m.kind === "method");
    const endpoints = methods.flatMap((m: N) => endpointsOf(m, kind && TYPES[kind.name], src));
    if (!kind && !endpoints.length) return;
    const out: NestClass = { type: kind ? TYPES[kind.name]! : "messages", endpoints };
    const arg = unwrap(kind?.args[0]);
    if (out.type === "controller") {
      const paths = arg?.type === "ObjectExpression" ? textsOf(propOf(arg, "path")) : arg ? textsOf(arg) : [];
      if (paths.length) out.paths = paths;
      const version = textsOf(propOf(arg, "version") ?? own.find((d) => d.name === "Version")?.args[0]);
      if (version.length) out.versions = version;
    } else if (out.type === "resolver") {
      // `@Resolver(() => Post)`, `@Resolver(Post)`, `@Resolver("Post")`
      const of = isFunction(arg) ? unwrap(arg.body) : arg;
      const name = of?.type === "Identifier" ? of.name : textOf(of);
      if (name) out.of = name;
    } else if (out.type === "module" && arg?.type === "ObjectExpression") {
      const controllers = refsIn(propOf(arg, "controllers"));
      if (controllers.length) out.controllers = controllers;
      const guards = elementsOf(propOf(arg, "providers")).flatMap((p: N) => (/^\{APP_(GUARD|INTERCEPTOR|PIPE)\}$/.test(textOf(propOf(p, "provide")) ?? "") ? refOf(propOf(p, "useClass") ?? propOf(p, "useExisting")) : []));
      if (guards.length) out.global = guards;
      const configure = methods.find((m: N) => memberName(m.key) === "configure");
      const list = configure ? middlewaresIn(configure.value.body) : [];
      if (list.length) out.middlewares = list;
    }
    const guards = uses(own);
    if (guards.length) out.uses = guards;
    decl.nest = out;
  },
  program(program, out, { src }) {
    // (what a container puts in place of a class or a token: `{ provide: UserRepository, useClass: SqlUserRepository }`)
    if (!/\bprovide\s*:|\bNestFactory\b|\bRouterModule\b|\bsetGlobalPrefix\b/.test(src.text)) return;
    walk(program, (n) => {
      if (n.type === "ObjectExpression") {
        const provide = propOf(n, "provide");
        const use = provide && unwrap(propOf(n, "useClass") ?? propOf(n, "useExisting"));
        if (use?.type === "Identifier") (out.provides ??= []).push({ ...(provide.type === "Literal" ? { token: String(provide.value) } : { ref: textOf(provide)?.slice(1, -1) }), use: use.name });
        const path = propOf(n, "path");
        const module = propOf(n, "module");
        if (path && module?.type === "Identifier") ((out.nestApp ??= {}).modules ??= []).push({ path: textOf(path) ?? "[…]", module: module.name });
        return;
      }
      if (n.type !== "CallExpression" || unwrap(n.callee)?.type !== "MemberExpression") return;
      const method = memberName(unwrap(n.callee).property);
      if (method === "setGlobalPrefix") {
        const exclude = propOf(n.arguments[1], "exclude");
        out.nestApp = { ...out.nestApp, prefix: textOf(n.arguments[0]) ?? "[…]", ...(exclude?.type === "ArrayExpression" ? { exclude: exclude.elements.flatMap((x: N) => textOf(propOf(x, "path") ?? x) ?? []) } : {}) };
      } else if (method === "enableVersioning") {
        const type = memberName(unwrap(propOf(n.arguments[0], "type"))?.property);
        const prefix = propOf(n.arguments[0], "prefix");
        const defaults = textsOf(propOf(n.arguments[0], "defaultVersion"));
        if (!type || type === "URI") out.nestApp = { ...out.nestApp, versioned: prefix?.type === "Literal" ? (prefix.value === false ? "" : String(prefix.value)) : "v", ...(defaults.length ? { version: defaults } : {}) };
      } else if (/^useGlobal(Guards|Interceptors|Pipes)$/.test(method ?? "")) (((out.nestApp ??= {}).global ??= []) as CodeRef[]).push(...n.arguments.flatMap(refOf));
    });
  },
};

function endpointsOf(m: N, type: NestClass["type"] | undefined, src: SourceText): NestClass["endpoints"] {
  const list = decoratorsOf(m);
  const member = memberName(m.key);
  if (!member) return [];
  const loc = src.loc(m.key.start);
  const guards = uses(list);
  const more = { member, line: loc.line, col: loc.col, ...(guards.length ? { uses: guards } : {}) };
  return list.flatMap((d) => {
    const [a, b] = d.args.map(unwrap);
    if (type === "controller" && Object.hasOwn(HTTP, d.name)) {
      const paths = a?.type === "ObjectExpression" ? textsOf(propOf(a, "path")) : a ? textsOf(a) : [];
      const versions = textsOf(list.find((x) => x.name === "Version")?.args[0]);
      return [{ methods: [HTTP[d.name]!], paths, ...(versions.length ? { versions } : {}), ...more }];
    }
    if (type === "resolver" && Object.hasOwn(GRAPHQL, d.name)) {
      const name = (a?.type === "Literal" ? textOf(a) : undefined) ?? textOf(propOf(a, "name")) ?? textOf(propOf(b, "name")) ?? member;
      return [{ methods: [GRAPHQL[d.name]!], paths: [name], ...more }];
    }
    if (Object.hasOwn(MESSAGE, d.name)) return [{ methods: [MESSAGE[d.name]!], paths: [textOf(a) ?? (a?.type === "ObjectExpression" ? (textOf(propOf(a, "cmd")) ?? src.slice(a, 60)) : member)], ...more }];
    return [];
  });
}

/** `consumer.apply(Auth).exclude("x").forRoutes({ path, method }, UsersController)`. */
function middlewaresIn(body: N): NestMiddleware[] {
  const out: NestMiddleware[] = [];
  walk(body, (n) => {
    const callee = n.type === "CallExpression" ? unwrap(n.callee) : undefined;
    if (callee?.type !== "MemberExpression" || memberName(callee.property) !== "forRoutes") return;
    const found: NestMiddleware = { uses: [], routes: [] };
    for (const a of n.arguments) {
      const x = unwrap(a);
      const method = memberName(propOf(x, "method")?.property);
      if (x?.type === "ObjectExpression") found.routes.push({ path: textOf(propOf(x, "path")) ?? "*", ...(method && method !== "ALL" ? { method } : {}) });
      else if (x?.type === "Identifier") found.routes.push({ controller: x.name });
      else found.routes.push({ path: textOf(x) ?? "*" });
    }
    for (let c = unwrap(callee.object); c?.type === "CallExpression" && unwrap(c.callee)?.type === "MemberExpression"; c = unwrap(unwrap(c.callee).object)) {
      const name = memberName(unwrap(c.callee).property);
      if (name === "exclude") found.exclude = c.arguments.flatMap((x: N) => textOf(propOf(x, "path") ?? x) ?? []);
      if (name === "apply") {
        found.uses = c.arguments.flatMap(refOf);
        break;
      }
    }
    if (found.uses.length) out.push(found);
  });
  return out;
}
