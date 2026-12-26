import { wrappedHandler } from "../../extract/commonjs.ts";
import type { CodeRef, FileExtract, RawRouter, RawServerCall, ServerHandler, ServerTarget } from "../../extract/types.ts";
import { isFunction, memberName, type N, type SourceText, unwrap, walk } from "../../extract/util.ts";
import type { DeclCandidate, ExtractHooks } from "../extract.ts";

/**
 * A server's endpoints as written, in Express, Fastify, Hono, Koa and routers shaped like them
 * (`app.get("/x", auth, handler)`, `router.route("/x").post(…)`, `app.route({ method, url, handler })`),
 * and how routers are put together (`app.use("/api", router)`, `register(plugin, { prefix })`, a
 * function handed the router). The graph joins them across files (index.ts). A handler written in
 * place becomes a declaration of the file, named by what it serves (`GET /articles`), so its calls
 * are its own.
 */
const VERB = /^(get|post|put|patch|delete|del|head|options|all|any|trace)$/;
const PACKAGES: Record<string, string> = {
  express: "express", "express-promise-router": "express", polka: "express", restify: "express", "router": "express",
  hono: "hono", "@hono/zod-openapi": "hono", "hono/tiny": "hono", "hono/quick": "hono", "hono-openapi": "hono",
  koa: "koa", "koa-router": "koa", "@koa/router": "koa", fastify: "fastify", elysia: "elysia",
};
const TYPES: Record<string, string> = { FastifyInstance: "fastify", FastifyZodProvider: "fastify", Hono: "hono", OpenAPIHono: "hono", Express: "express", Application: "express", IRouter: "express", Elysia: "elysia" };
/** Names a router goes by, when nothing else says what's handed over. */
const ROUTER_NAME = /(app|router|route|server|fastify|api)s?$/i;
const REQUEST = /^_{0,2}(req|request|ctx|c|context|res|reply|response)$/;

const LIBRARY = /["'](express|express-promise-router|polka|restify|hono|@hono\/zod-openapi|hono-openapi|koa|koa-router|@koa\/router|fastify|elysia)["']/;

type Binding = { init?: N; param?: { fn: N; i: number; type?: N } };
interface Scope {
  node: N;
  up?: Scope;
  names: Map<string, Binding>;
  fields: Map<string, N>;
}

export const backendExtract: ExtractHooks = {
  id: "backend",
  prepare(program, out, { src }, add) {
    unwrapHandlers(program);
    // (few files serve anything: look for the words before reading further)
    if (!LIBRARY.test(src.text) && !/\bcreateRoute\(|\.\s*(get|post|put|patch|delete|del|all|any|route|routes|use|register|on|openapi|group)\s*(<[^(]*>)?\(/.test(src.text)) return;
    new Reader(program, out, src, add).read();
  },
};

/** `export const create = catchAsync(async (req, res) => …)`: the function is what the name stands for. */
function unwrapHandlers(program: N) {
  for (const stmt of program.body) {
    const d = stmt.type === "ExportNamedDeclaration" ? stmt.declaration : stmt;
    if (d?.type === "VariableDeclaration") for (const v of d.declarations) v.init = wrappedHandler(v.init) ?? v.init;
    else if (stmt.type === "ExportDefaultDeclaration") stmt.declaration = wrappedHandler(stmt.declaration) ?? stmt.declaration;
  }
}

const own = <T,>(r: Record<string, T>, key: string): T | undefined => (Object.hasOwn(r, key) ? r[key] : undefined);

class Reader {
  routers: Record<string, RawRouter> = {};
  calls: RawServerCall[] = [];
  maybe: RawServerCall[] = [];
  scopes = new Map<N, Scope>();
  top: Scope;
  known = new Map<N, string | undefined>();
  hoisted = new Map<N, string>();
  names = new Set<string>();
  imports = new Map<string, { source: string; imported: string }>();

  constructor(
    readonly program: N,
    readonly out: FileExtract,
    readonly src: SourceText,
    readonly add: (c: DeclCandidate) => void,
  ) {
    this.top = { node: program, names: new Map(), fields: new Map() };
    this.scopes.set(program, this.top);
  }

  read() {
    for (const s of this.program.body)
      if (s.type === "ImportDeclaration")
        for (const x of s.specifiers ?? []) {
          const imported = x.type === "ImportDefaultSpecifier" ? "default" : x.type === "ImportNamespaceSpecifier" ? "*" : (memberName(x.imported) ?? x.local.name);
          this.imports.set(x.local.name, { source: s.source.value, imported });
        }
    walk(this.program, (n, anc) => {
      const scope = this.scopeOf(anc);
      if (n.type === "VariableDeclarator" && n.id?.type === "Identifier") scope.names.set(n.id.name, { init: n.init });
      else if (isFunction(n) || n.type === "ClassDeclaration" || n.type === "ClassExpression") {
        const s: Scope = { node: n, up: scope, names: new Map(), fields: new Map() };
        this.scopes.set(n, s);
        if (n.type === "FunctionDeclaration" && n.id) {
          this.names.add(n.id.name);
          if (scope !== this.top) scope.names.set(n.id.name, { init: n });
        }
        (n.params ?? []).forEach((raw: N, i: number) => {
          let p = raw?.type === "TSParameterProperty" ? raw.parameter : raw;
          if (p?.type === "AssignmentPattern") p = p.left;
          if (p?.type === "Identifier") s.names.set(p.name, { param: { fn: n, i, type: p.typeAnnotation?.typeAnnotation } });
        });
      } else if (n.type === "PropertyDefinition" && !n.computed) this.classOf(scope)?.fields.set(memberName(n.key) ?? "", n.value ?? n.typeAnnotation);
      else if (n.type === "AssignmentExpression" && n.left?.type === "MemberExpression" && unwrap(n.left.object)?.type === "ThisExpression") {
        const c = this.classOf(scope);
        const name = memberName(n.left.property) ?? "";
        if (c && (!c.fields.get(name) || c.fields.get(name).type === "TSTypeAnnotation")) c.fields.set(name, n.right);
      } else if (n.type === "AssignmentExpression" && n.left?.type === "Identifier") {
        const b = this.lookup(n.left.name, scope);
        if (b && !b.init && !b.param) b.init = n.right;
      }
    });
    for (const s of this.program.body) this.specs(s);
    walk(this.program, (n, anc) => {
      if (n.type === "ForOfStatement" && this.each(n, this.scopeOf(anc))) return false;
      if (n.type === "CallExpression") {
        if (this.each(n, this.scopeOf(anc))) return false;
        this.routerOf(n, this.scopeOf(anc));
        this.pass(n, this.scopeOf(anc));
      }
    });
    this.finish();
  }

  scopeOf(anc: N[]): Scope {
    for (let i = anc.length - 1; i >= 0; i--) {
      const s = this.scopes.get(anc[i]);
      if (s) return s;
    }
    return this.top;
  }
  classOf(s: Scope | undefined): Scope | undefined {
    for (; s; s = s.up) if (s.node.type === "ClassDeclaration" || s.node.type === "ClassExpression") return s;
    return undefined;
  }
  lookup(name: string, s: Scope | undefined): (Binding & { scope?: Scope }) | undefined {
    for (; s; s = s.up) {
      const b = s.names.get(name);
      if (b) return Object.assign(b, { scope: s });
    }
    return undefined;
  }

  /** A list's elements, written here. */
  listOf(e: N, scope: Scope): N[] | undefined {
    let x = unwrap(e);
    if (x?.type === "Identifier") x = unwrap(this.lookup(x.name, scope)?.init);
    return x?.type === "ArrayExpression" ? x.elements.filter(Boolean) : undefined;
  }
  /** `routes.forEach((r) => app.use(r.path, r.route))`: read once for each. */
  each(n: N, scope: Scope): boolean {
    const callee = unwrap(n.callee);
    // (`for (const r of routes) { … }` the same way, its names being those of the function around it)
    const loop = n.type === "ForOfStatement";
    const fn = loop ? n : unwrap(n.arguments?.[0]);
    if (!loop && (callee?.type !== "MemberExpression" || !/^(forEach|map)$/.test(memberName(callee.property) ?? "") || !isFunction(fn))) return false;
    const p = loop ? n.left?.declarations?.[0]?.id : fn.params?.[0];
    const items = p && this.listOf(loop ? n.right : callee.object, scope);
    const inner = loop ? { node: n, up: scope, names: new Map(), fields: new Map() } : this.scopes.get(fn);
    if (!items || !inner) return false;
    if (loop) {
      this.scopes.set(n, inner);
      if (p.type === "Identifier") scope.names.delete(p.name);
    }
    for (const item of items) {
      if (p.type === "Identifier") inner.names.set(p.name, { init: item });
      else if (p.type === "ObjectPattern")
        for (const q of p.properties) if (q.type === "Property" && q.value?.type === "Identifier") inner.names.set(q.value.name, { init: this.propOf(item, memberName(q.key) ?? "") });
      // (what's in the callback is read again each time)
      for (const k of this.known.keys()) if (k.start >= fn.start && k.end <= fn.end) this.known.delete(k);
      walk(fn.body, (m, anc) => {
        if (m.type === "CallExpression") {
          const s = anc.length ? this.scopeOf([fn, ...anc]) : inner;
          this.routerOf(m, s);
          this.pass(m, s);
        }
      });
    }
    return true;
  }

  propOf(o: N, key: string): N | undefined {
    const x = unwrap(o);
    return x?.type === "ObjectExpression" ? x.properties.find((p: N) => p.type === "Property" && memberName(p.key) === key)?.value : undefined;
  }
  /** What a name in a list's callback stands for this time round; else the expression itself. */
  val(e: N, scope: Scope, depth = 0): N {
    let x = unwrap(e);
    while (x?.type === "AwaitExpression") x = unwrap(x.argument);
    if (depth > 4) return x;
    if (x?.type === "Identifier") {
      const b = this.lookup(x.name, scope);
      const i = b?.scope && b.scope !== this.top && b.init ? unwrap(b.init) : undefined;
      if (i && /^(Identifier|Literal|MemberExpression|ObjectExpression|TemplateLiteral)$/.test(i.type)) return this.val(i, b!.scope!.up ?? this.top, depth + 1);
    } else if (x?.type === "MemberExpression" && !x.computed && unwrap(x.object)?.type === "Identifier") {
      const o = this.val(x.object, scope, depth + 1);
      const p = o?.type === "ObjectExpression" ? this.propOf(o, memberName(x.property) ?? "") : undefined;
      if (p) return this.val(p, scope, depth + 1);
    }
    return x;
  }

  key(n: N, r: RawRouter, tag = ""): string {
    const k = `${tag}${n.start}`;
    this.routers[k] ??= r;
    return k;
  }

  /** A path as written: `/users/:id`, names in braces (`{BASE}/x`), a pattern's source. */
  text(e: N, scope: Scope): string | undefined {
    const x = this.val(e, scope);
    if (x?.type === "Literal") return typeof x.value === "string" ? x.value : x.regex ? `/${x.regex.pattern.replace(/^\^?\\?\/?/, "").replace(/\\\//g, "/").replace(/\$$/, "")}` : undefined;
    if (x?.type === "TemplateLiteral") return x.quasis.map((q: N, i: number) => (q.value?.cooked ?? "") + (i < x.expressions.length ? (this.text(x.expressions[i], scope) ?? "[…]") : "")).join("");
    if (x?.type === "BinaryExpression" && x.operator === "+") return (this.text(x.left, scope) ?? "[…]") + (this.text(x.right, scope) ?? "[…]");
    if (x?.type === "Identifier") return `{${x.name}}`;
    if (x?.type === "MemberExpression" && !x.computed && unwrap(x.object)?.type === "Identifier") return `{${unwrap(x.object).name}.${memberName(x.property)}}`;
    return undefined;
  }
  isPath(e: N, scope: Scope): boolean {
    const x = this.val(e, scope);
    return (x?.type === "Literal" && (typeof x.value === "string" || !!x.regex)) || x?.type === "TemplateLiteral" || (x?.type === "BinaryExpression" && x.operator === "+") || (x?.type === "ArrayExpression" && x.elements.length > 0 && x.elements.every((y: N) => y && this.isPath(y, scope)));
  }
  paths(e: N, scope: Scope): string[] {
    const x = this.val(e, scope);
    return x?.type === "ArrayExpression" ? x.elements.flatMap((y: N) => this.text(y, scope) ?? []) : [this.text(x, scope) ?? "[…]"];
  }

  /** The router an expression is (its key), reading the calls made on it on the way. */
  routerOf(e: N, scope: Scope, depth = 0): string | undefined {
    const x = this.val(e, scope);
    if (!x || depth > 60) return undefined;
    if (x.type === "Identifier") {
      const b = this.lookup(x.name, scope);
      if (b?.param) return this.param(b.param);
      if (b?.init) return /^(CallExpression|NewExpression|AwaitExpression|Identifier|MemberExpression|LogicalExpression)$/.test(unwrap(b.init)?.type) ? this.routerOf(b.init, b.scope!, depth + 1) : undefined;
      return b ? undefined : this.imported(x, { local: x.name });
    }
    if (x.type === "LogicalExpression") return this.routerOf(x.left, scope, depth + 1) ?? this.routerOf(x.right, scope, depth + 1);
    if (x.type === "MemberExpression") {
      const o = unwrap(x.object);
      const name = memberName(x.property) ?? "";
      if (o?.type === "ThisExpression") {
        const c = this.classOf(scope);
        const f = c?.fields.get(name);
        if (!f) return undefined;
        if (f.type === "TSTypeAnnotation") return this.typed(f.typeAnnotation) ? this.key(f, { lib: this.typed(f.typeAnnotation) }, "t") : undefined;
        return this.routerOf(f, c!, depth + 1);
      }
      return o?.type === "Identifier" && !x.computed && !this.lookup(o.name, scope) ? this.imported(x, { local: o.name, member: name }) : undefined;
    }
    if (x.type !== "CallExpression" && x.type !== "NewExpression") return undefined;
    if (this.known.has(x)) return this.known.get(x);
    this.known.set(x, undefined);
    const made = this.evaluate(x, scope, depth);
    this.known.set(x, made);
    return made;
  }

  param(p: NonNullable<Binding["param"]>): string {
    const lib = this.typed(p.type) ?? (p.fn.params?.[p.i]?.name === "fastify" ? "fastify" : undefined);
    return this.key(p.fn, { param: p.i, ...(lib ? { lib } : {}) }, `p${p.i}:`);
  }
  typed(t: N): string | undefined {
    const name = t?.type === "TSTypeReference" ? (t.typeName?.type === "Identifier" ? t.typeName.name : memberName(t.typeName?.right)) : undefined;
    if (!name) return undefined;
    // (`Router`, `Application`: whose they are)
    const lib = PACKAGES[this.imports.get(name)?.source ?? this.imports.get(t.typeName?.left?.name)?.source ?? ""];
    return lib ?? TYPES[name];
  }
  imported(n: N, from: CodeRef): string | undefined {
    const i = this.imports.get(from.local);
    // (a package's own: `http.get("/x", …)` from msw, axios)
    return i && this.isLocal(i.source) ? this.keyed(`i:${from.local}.${from.member ?? ""}`, { from }) : undefined;
  }
  keyed(k: string, r: RawRouter): string {
    this.routers[k] ??= r;
    return k;
  }
  isLocal = (source: string) => !PACKAGES[source] && !/^(node:|msw|axios|supertest|nock|lodash|react|vue$|@testing|cypress|@playwright|zod$|jquery|got$|ky$)/.test(source);

  /** A library's own maker: `express()`, `express.Router()`, `new Hono()`, `Fastify()`. */
  libOf(x: N): string | undefined {
    const callee = unwrap(x.callee);
    const name = callee?.type === "Identifier" ? callee.name : callee?.type === "MemberExpression" && unwrap(callee.object)?.type === "Identifier" ? unwrap(callee.object).name : undefined;
    const i = name && this.imports.get(name);
    const lib = i && PACKAGES[i.source];
    if (!lib) return undefined;
    if (callee.type === "Identifier") return /^(default|module\.exports|Router|Hono|OpenAPIHono|Koa|Elysia|express|fastify|Fastify|createServer|PromiseRouter)$/.test(i.imported) ? lib : undefined;
    return /^(Router|fastify|createServer|default|Hono)$/.test(memberName(callee.property) ?? "") ? lib : undefined;
  }

  evaluate(x: N, scope: Scope, depth: number): string | undefined {
    const lib = this.libOf(x);
    if (lib) {
      const options = x.arguments?.find((a: N) => unwrap(a)?.type === "ObjectExpression");
      const prefix = options && this.propOf(options, "prefix");
      return this.key(x, { lib, ...(prefix ? { prefix: this.text(prefix, scope) } : {}) });
    }
    const callee = unwrap(x.callee);
    if (callee?.type === "MemberExpression" && x.type === "CallExpression") {
      const base = this.routerOf(callee.object, scope, depth + 1);
      if (base !== undefined) return this.call(base, memberName(callee.property) ?? "", x, scope);
    }
    // the project's own maker (`createRouter()`)
    const from = this.refOf(callee, scope);
    if (!from || (from.local !== "this" && !this.isOwn(from.local))) return undefined;
    return this.key(x, { from, made: true }, "m");
  }
  isOwn(name: string): boolean {
    const i = this.imports.get(name);
    return i ? this.isLocal(i.source) : this.top.names.has(name) || this.names.has(name);
  }

  /** A name, a member of one, a method of an instance (its class's): what a handler written elsewhere is. */
  refOf(e: N, scope: Scope): CodeRef | undefined {
    const x = this.val(e, scope);
    if (x?.type === "Identifier") return { local: x.name };
    if (x?.type !== "MemberExpression" || x.computed) return undefined;
    const member = memberName(x.property);
    const o = unwrap(x.object);
    const cls = (n: N): string | undefined => {
      const y = unwrap(n);
      if (y?.type === "TSTypeAnnotation") return y.typeAnnotation?.typeName?.name;
      return y?.type === "NewExpression" && unwrap(y.callee)?.type === "Identifier" ? unwrap(y.callee).name : undefined;
    };
    if (o?.type === "Identifier") {
      const b = this.lookup(o.name, scope);
      return { local: cls(b?.init) ?? b?.param?.type?.typeName?.name ?? o.name, member };
    }
    if (o?.type === "NewExpression") return cls(o) ? { local: cls(o)!, member } : undefined;
    if (o?.type === "ThisExpression") {
      const c = this.classOf(scope);
      return c?.node.id ? { local: c.node.id.name, member } : undefined;
    }
    if (o?.type === "MemberExpression" && unwrap(o.object)?.type === "ThisExpression") {
      const c = this.classOf(scope);
      const name = memberName(o.property) ?? "";
      const param = c?.node.body.body.flatMap((m: N) => (m.kind === "constructor" ? m.value.params : [])).find((p: N) => p.type === "TSParameterProperty" && memberName(p.parameter) === name)?.parameter.typeAnnotation;
      const local = cls(c?.fields.get(name)) ?? cls(param);
      return local ? { local, member } : undefined;
    }
    return undefined;
  }

  /** A function written in place becomes a declaration by this name; its place in the code names it. */
  hoist(fn: N, name: string, put: (id: N) => void): CodeRef {
    let local = this.hoisted.get(fn);
    if (!local) {
      local = name;
      for (let i = 2; this.names.has(local); i++) local = `${name} (${i})`;
      this.names.add(local);
      this.hoisted.set(fn, local);
      this.add({ local, fn, kind: "function", wrapped: false });
      put({ type: "Identifier", name: local, start: fn.start, end: fn.end });
    }
    return { local };
  }

  /** What an argument stands for: a function in place, a name, or the names in a call (`asyncHandler(create)`, `validate(schema)`). */
  handler(args: N[], i: number, name: string, scope: Scope): ServerHandler | undefined {
    const x = this.val(args[i], scope);
    if (!x) return undefined;
    if (isFunction(x)) {
      const inPlace = unwrap(args[i]) === x;
      return { refs: [this.hoist(x, name, (id) => inPlace && (args[i] = id))] };
    }
    if (x.type === "CallExpression") {
      const callee = unwrap(x.callee);
      if (callee?.type === "MemberExpression" && /^(bind|call)$/.test(memberName(callee.property) ?? "")) {
        const r = this.refOf(callee.object, scope);
        return r && { refs: [r] };
      }
      const refs: CodeRef[] = [];
      for (let j = 0; j < x.arguments.length; j++) {
        const a = unwrap(x.arguments[j]);
        if (isFunction(a) && a.params.some((p: N) => REQUEST.test(p.name ?? p.left?.name ?? ""))) refs.push(this.hoist(a, name, (id) => (x.arguments[j] = id)));
        else if (a?.type === "Identifier" || a?.type === "MemberExpression") refs.push(...[this.refOf(a, scope)].filter((r) => !!r));
        else if (a?.type === "CallExpression") refs.push(...(this.handler(x.arguments, j, name, scope)?.refs ?? []));
      }
      const maker = this.refOf(callee, scope);
      if (maker) refs.push(maker);
      return refs.length ? { refs } : undefined;
    }
    // a function of the function around it (`handler: onRequest`, written below in the plugin)
    const near = x.type === "Identifier" ? this.lookup(x.name, scope) : undefined;
    if (near?.scope && near.scope !== this.top && isFunction(unwrap(near.init))) return { refs: [this.hoist(unwrap(near.init), name, () => {})] };
    const r = this.refOf(x, scope);
    return r && { refs: [r] };
  }
  /** Arguments, lists among them spread out. */
  flat(args: N[], scope: Scope): { list: N[]; i: number }[] {
    return args.flatMap((a, i) => {
      const x = this.val(a?.type === "SpreadElement" ? a.argument : a, scope);
      return x?.type === "ArrayExpression" ? this.flat(x.elements.filter(Boolean), scope) : a?.type === "SpreadElement" ? (x?.type === "Identifier" ? [{ list: [x], i: 0 }] : []) : [{ list: args, i }];
    });
  }

  at = (n: N) => {
    const c = unwrap(n.callee);
    const l = this.src.loc((c?.type === "MemberExpression" ? c.property : n).start);
    return { line: l.line, col: l.col };
  };

  endpoint(base: string, methods: string[], paths: (string | undefined)[], handlers: { list: N[]; i: number }[], x: N, scope: Scope, spec?: CodeRef): boolean {
    const pathName = this.filled(`${this.under(base)}${paths[0] ?? ""}`) || "/";
    const known = spec && !spec.member ? this.out.server?.specs?.[spec.local] : undefined;
    const name = known ? `${known.methods.join(", ")} ${known.path}` : spec ? (spec.member ?? spec.local) : `${methods.join(", ")} ${pathName}`;
    const found: ServerHandler[] = [];
    handlers.forEach((h, k) => {
      const y = this.val(h.list[h.i], scope);
      if (k === handlers.length - 1 && isFunction(y) && y.params.some((p: N) => REQUEST.test(p.name ?? p.left?.name ?? ""))) this.routers[base]!.serves = true;
      const r = this.handler(h.list, h.i, k === handlers.length - 1 ? name : `${name} middleware`, scope);
      // (the last one is what answers: known or not)
      if (r || k === handlers.length - 1) found.push(r ?? { refs: [] });
    });
    if (!found.some((r) => r.refs.length) && !this.routers[base]!.lib) return false;
    // (not a request the code sends: frameworks/data)
    x.served = true;
    this.calls.push({ on: base, ...this.at(x), methods, paths: paths.filter((p): p is string => p !== undefined), ...(spec ? { spec } : {}), handlers: found });
    return true;
  }
  /** A path with the file's own string constants filled in. */
  filled = (path: string) =>
    path.replace(/\{(\w+)\}/g, (all, name: string) => {
      const v = unwrap(this.top.names.get(name)?.init);
      return v?.type === "Literal" && typeof v.value === "string" ? v.value : all;
    });
  /** The path a sub-router's calls go below, within its own router. */
  under(key: string): string {
    const r = this.routers[key];
    return r?.on !== undefined ? this.under(r.on) + (r.at ?? "") : "";
  }

  /** A call on a router; what it gives back. */
  call(base: string, m: string, x: N, scope: Scope): string | undefined {
    const args: N[] = x.arguments ?? [];
    const first = args.length ? this.val(args[0], scope) : undefined;
    const below = (path: string) => this.key(x, { on: base, at: path }, "s");
    if (VERB.test(m)) {
      const rest = (n: number) => this.flat(args.slice(n), scope).map((h) => ({ ...h, ...(h.list.length && args.includes(h.list[h.i]) ? { list: args, i: args.indexOf(h.list[h.i]) } : {}) }));
      const method = m === "del" ? "DELETE" : m === "any" ? "ALL" : m.toUpperCase();
      const sub = this.routers[base]!.at !== undefined;
      let skip = 0;
      let paths: (string | undefined)[] = [undefined];
      if (first && this.isPath(first, scope)) {
        // (koa-router: a name first)
        skip = args.length > 2 && first.type === "Literal" && !String(first.value).startsWith("/") && this.isPath(args[1], scope) ? 2 : 1;
        paths = this.paths(args[skip - 1], scope);
      } else if (!sub && args.length > 1 && !isFunction(first) && first?.type !== "ObjectExpression") {
        skip = 1;
        paths = [this.text(first, scope) ?? "[…]"];
      } else if (!sub && !isFunction(first)) return base;
      let list = rest(skip);
      // Fastify: `get(path, { preHandler, schema }, handler)`; Elysia: options last
      const options = list.map((h) => this.val(h.list[h.i], scope)).find((y) => y?.type === "ObjectExpression");
      list = list.filter((h) => !/^(ObjectExpression|Literal|TemplateLiteral)$/.test(this.val(h.list[h.i], scope)?.type ?? ""));
      if (options) list = [...this.hooksIn(options, scope), ...list, ...this.handlerIn(options)];
      if (!list.length) return base;
      this.endpoint(base, [method], paths, list, x, scope);
      return base;
    }
    switch (m) {
      case "openapi": {
        const spec = first?.type === "CallExpression" ? this.specIn(first, scope) : undefined;
        const ref = spec ? undefined : this.refOf(first, scope);
        if (!spec && !ref) return base;
        const mw = spec ? this.propOf(unwrap(first.arguments[0]), "middleware") : undefined;
        this.endpoint(base, spec?.methods ?? ["?"], spec ? [spec.path] : [undefined], [...(mw ? this.flat([mw], scope) : []), { list: args, i: 1 }], x, scope, ref);
        return base;
      }
      case "on": {
        const names = first?.type === "ArrayExpression" ? first.elements.map((y: N) => unwrap(y)?.value) : [first?.value];
        if (args.length < 3 || !names.every((y: unknown) => typeof y === "string" && /^[A-Z]+$/.test(y))) return base;
        this.endpoint(base, names, this.paths(args[1], scope), args.slice(2).map((_, i) => ({ list: args, i: i + 2 })), x, scope);
        return base;
      }
      case "route": {
        if (first?.type === "ObjectExpression") {
          const method = this.val(this.propOf(first, "method"), scope);
          const methods = method?.type === "ArrayExpression" ? method.elements.map((y: N) => String(unwrap(y)?.value)) : method?.type === "Literal" ? [String(method.value)] : ["ALL"];
          const url = this.propOf(first, "url") ?? this.propOf(first, "path");
          if (url) this.endpoint(base, methods.map((y: string) => y.toUpperCase()), this.paths(url, scope), [...this.hooksIn(first, scope), ...this.handlerIn(first)], x, scope);
          return base;
        }
        if (args.length === 1) return below(this.text(first, scope) ?? "[…]");
        if (args.length === 2) this.mount(base, args, 1, [this.text(first, scope) ?? "[…]"], x, scope);
        return base;
      }
      case "use": {
        const at = args.length > 1 && this.isPath(first, scope) ? 1 : args.length > 1 && (first?.type === "Identifier" || first?.type === "MemberExpression") && /path|prefix|base|url|route/i.test(this.text(first, scope) ?? "") && this.routerOf(first, scope) === undefined ? 1 : 0;
        const paths = at ? this.paths(first, scope) : [];
        for (const h of this.flat(args.slice(at), scope)) {
          const i = args.indexOf(h.list[h.i]);
          this.mount(base, i >= 0 ? args : h.list, i >= 0 ? i : h.i, paths, x, scope);
        }
        return base;
      }
      case "register": {
        const options = this.val(args[1], scope);
        const prefix = options && this.propOf(options, "prefix");
        this.mount(base, args, 0, prefix ? [this.text(prefix, scope) ?? "[…]"] : [], x, scope, true);
        return base;
      }
      case "group": {
        const fn = this.val(args.at(-1), scope);
        if (isFunction(fn) && fn.params.length) this.calls.push({ on: base, ...this.at(x), paths: args.length > 1 ? this.paths(first, scope) : [], mount: { key: this.param({ fn, i: 0 }) } });
        return base;
      }
      case "basePath":
        return below(this.text(first, scope) ?? "[…]");
      case "prefix":
        if (first) this.routers[base]!.prefix = this.text(first, scope);
        return base;
      case "listen":
      case "then":
        return undefined;
      default:
        return base;
    }
  }

  /** Fastify's hooks in a route's options, in the order they run. */
  hooksIn(o: N, scope: Scope): { list: N[]; i: number }[] {
    return ["onRequest", "preParsing", "preValidation", "preHandler", "beforeHandle"].flatMap((k) => {
      const v = this.propOf(o, k);
      return v ? this.flat([v], scope) : [];
    });
  }
  handlerIn(o: N): { list: N[]; i: number }[] {
    const p = unwrap(o).properties.find((q: N) => q.type === "Property" && memberName(q.key) === "handler");
    if (!p) return [];
    // (the function in place is swapped for its name)
    const holder = [p.value];
    Object.defineProperty(holder, 0, { get: () => p.value, set: (v) => (p.value = v), configurable: true });
    return [{ list: holder, i: 0 }];
  }

  /** `use(path, x)`, `register(x)`: another router, a function that's handed this one, or a middleware. */
  mount(base: string, args: N[], i: number, paths: string[], x: N, scope: Scope, plugin = false): void {
    const y = this.val(args[i], scope);
    const push = (mount: ServerTarget) => void this.calls.push({ on: base, ...this.at(x), paths, mount });
    if (isFunction(y)) {
      if (plugin) push({ key: this.param({ fn: y, i: 0 }) });
      else if (y.params.length < 4) this.calls.push({ on: base, ...this.at(x), paths, uses: this.handler(args, i, paths[0] ? `use ${paths[0]}` : "middleware", scope)! });
      return;
    }
    if (y?.type === "ImportExpression") return void (unwrap(y.source)?.type === "Literal" && push({ file: unwrap(y.source).value, arg: 0 }));
    if (y?.type === "CallExpression") {
      const callee = unwrap(y.callee);
      // koa-mount
      if (callee?.type === "Identifier" && this.imports.get(callee.name)?.source === "koa-mount") return this.mount(base, y.arguments, y.arguments.length - 1, y.arguments.length > 1 ? this.paths(y.arguments[0], scope) : [], x, scope);
      const inner = y.arguments.map(unwrap).find(isFunction);
      if (plugin && inner?.params.length) return push({ key: this.param({ fn: inner, i: 0 }) });
    }
    const router = this.routerOf(y, scope);
    const ref = y?.type === "CallExpression" ? undefined : this.refOf(y, scope);
    const uses = plugin ? undefined : this.handler(args, i, paths[0] ? `use ${paths[0]}` : "middleware", scope);
    if (router === undefined && !ref && !uses) return;
    this.calls.push({ on: base, ...this.at(x), paths, ...(router !== undefined || ref ? { mount: { ...(router !== undefined ? { key: router } : {}), ...(ref ? { ref, arg: 0 } : {}) } } : {}), ...(uses ? { uses } : {}) });
  }

  /** `registerUsers(app)`: a function handed a router adds to it. */
  pass(x: N, scope: Scope) {
    const callee = unwrap(x.callee);
    const ref = this.refOf(callee, scope);
    if (!ref || !(ref.local === "this" || this.isOwn(ref.local))) return;
    (x.arguments ?? []).forEach((a: N, i: number) => {
      const y = unwrap(a);
      const name = y?.type === "Identifier" ? y.name : y?.type === "MemberExpression" ? memberName(y.property) : undefined;
      if (!name) return;
      const b = this.lookup(name, scope);
      const key = b || ROUTER_NAME.test(name) ? this.routerOf(y, scope) : undefined;
      if (key === undefined) return;
      // (nothing says it is a router: only if something else in the file does)
      const sure = !!this.routers[key]!.lib || ROUTER_NAME.test(name);
      (sure ? this.calls : this.maybe).push({ on: key, ...this.at(x), paths: [], mount: { ref, arg: i } });
    });
  }

  /** `createRoute({ method: "get", path: "/{id}" })` (zod-openapi). */
  specIn(call: N, scope: Scope): { methods: string[]; path: string } | undefined {
    const o = unwrap(call?.type === "CallExpression" ? call.arguments?.[0] : undefined);
    const method = o && unwrap(this.propOf(o, "method"));
    const path = o && this.propOf(o, "path");
    return method?.type === "Literal" && path ? { methods: [String(method.value).toUpperCase()], path: this.text(path, scope) ?? "[…]" } : undefined;
  }
  specs(stmt: N) {
    const d = stmt.type === "ExportNamedDeclaration" ? stmt.declaration : stmt;
    if (d?.type !== "VariableDeclaration") return;
    for (const v of d.declarations) {
      const x = unwrap(v.init);
      const spec = x?.type === "CallExpression" && /[rR]oute$/.test(unwrap(x.callee)?.name ?? "") ? this.specIn(x, this.top) : undefined;
      if (spec && v.id?.name) ((this.out.server ??= { routers: {}, calls: [] }).specs ??= {})[v.id.name] = spec;
    }
  }

  finish() {
    const vars: Record<string, string> = {};
    const returns: Record<string, string> = {};
    const params: Record<string, string[]> = {};
    const fnName = (name: string, fn: N) => {
      const s = this.scopes.get(fn);
      if (!s) return;
      const list = (fn.params ?? []).map((_: N, i: number) => `p${i}:${fn.start}`);
      if (list.some((k: string) => this.routers[k])) params[name] = list;
      let ret: N;
      if (fn.body?.type !== "BlockStatement") ret = fn.body;
      else walk(fn.body, (n) => (isFunction(n) ? false : void (n.type === "ReturnStatement" && n.argument && (ret = n.argument))));
      const key = ret && this.routerOf(ret, s);
      if (key !== undefined) returns[name] = key;
    };
    const named = (name: string, e: N, scope: Scope) => {
      const x = unwrap(e);
      if (isFunction(x)) fnName(name, x);
      else if (x?.type === "ClassDeclaration" || x?.type === "ClassExpression") {
        const c = this.scopes.get(x)!;
        for (const [field] of c.fields) {
          const key = this.routerOf({ type: "MemberExpression", object: { type: "ThisExpression" }, property: { type: "Identifier", name: field } }, c);
          if (key !== undefined) vars[`${name}.${field}`] = key;
        }
        for (const m of x.body.body) if (m.type === "MethodDefinition" && isFunction(m.value)) fnName(`${name}.${memberName(m.key)}`, m.value);
      } else {
        const key = this.routerOf(x, scope);
        if (key !== undefined) vars[name] = key;
      }
    };
    for (const s of this.program.body) {
      if (s.type === "ExportDefaultDeclaration") {
        named(s.declaration.id?.name ?? "default", s.declaration, this.top);
        continue;
      }
      const d = s.type === "ExportNamedDeclaration" ? s.declaration : s;
      if (d?.type === "VariableDeclaration") {
        for (const v of d.declarations) if (v.id?.type === "Identifier" && v.init) named(v.id.name, v.init, this.top);
      } else if (d?.id) named(d.id.name, d, this.top);
    }

    // only what is, or may turn out to be, a router: a library's own, one that's called as one, and what those name
    const used = new Set<string>();
    const mark = (k: string | undefined) => {
      if (k === undefined || used.has(k) || !this.routers[k]) return;
      used.add(k);
      mark(this.routers[k]!.on);
    };
    for (const [k, r] of Object.entries(this.routers)) if (r.lib) mark(k);
    for (const c of this.calls) {
      mark(c.on);
      mark(c.mount?.key);
    }
    // (`const api = createApi()`: made by a function here, or by another file's when it's called a router)
    for (const [name, k] of Object.entries(vars)) if (this.routers[k]!.made && (own(returns, this.routers[k]!.from!.local) || ROUTER_NAME.test(name))) mark(k);
    for (const c of this.maybe) if (used.has(c.on)) this.calls.push(c);
    for (const k of Object.values(returns)) if (this.routers[k]!.lib || used.has(k)) mark(k);
    const keep = (r: Record<string, string>) => Object.fromEntries(Object.entries(r).filter(([, k]) => used.has(k)));
    const kept = Object.fromEntries(Object.entries(this.routers).filter(([k]) => used.has(k)));
    if (!Object.keys(kept).length) return;
    for (const [name, list] of Object.entries(params)) if (!list.some((k) => used.has(k))) delete params[name];
    this.out.server = { ...this.out.server, routers: kept, calls: this.calls, vars: keep(vars), returns: keep(returns), params };
  }
}
