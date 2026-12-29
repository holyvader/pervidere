import type { ApiCall, QueryUse } from "@pervidere/schema";
import { isFunction, memberName, type N, runsOnEvent, type SourceText, unwrap, walk } from "../../extract/util.ts";
import type { DeclExtract } from "../../extract/types.ts";
import type { ExtractHooks } from "../extract.ts";

/**
 * Where code talks to an API, and data libraries: `fetch(url, { method })`, a typed RPC client's chain
 * (`api.users[':id'].$get(…)`, Hono), tRPC procedures, HTTP clients (`axios.get('/x')`,
 * `this.http.get(ENDPOINTS.X)`, `axios({ url, method })`), React Query queries / mutations by key and
 * the keys invalidated. Not tied to a UI framework: every project.
 *
 * URLs are kept as written with `{name}` where a name stands (a constant, a parameter, a variable):
 * module-level string constants are recorded (`FileExtract.consts`) and the graph fills them in across
 * files; a parameter is filled in by the call tree from each call site's arguments (`RawRef.args`), so a
 * helper like `fetchWithAuth(url)` shows the URL each caller hands it.
 */
export const dataExtract: ExtractHooks = {
  id: "data",
  navigation(n, add, pathOf) {
    if (n.type !== "CallExpression") return;
    const callee = unwrap(n.callee);
    const name = callee?.type === "MemberExpression" ? callee.property?.name : callee?.name;
    if (name === "fetch") add("fetch", pathOf(n.arguments?.[0]));
  },
  moduleVar(name, init, out) {
    // string constants a URL may be built from: `const API = "/api"`, `ENDPOINTS = { ONGOING: "/x", UPCOMING: (p) => \`/y/${p}\` }`
    const read = urlReader();
    const put = (key: string, v: string | undefined) => {
      if (v !== undefined && v !== "[…]") (out.consts ??= {})[key] = v;
    };
    const visit = (key: string, e: N, depth: number) => {
      const x = unwrap(e);
      if (!x || depth > 3) return;
      if (x.type === "CallExpression" && memberName(unwrap(x.callee)?.property) === "freeze") return visit(key, x.arguments?.[0], depth);
      if (x.type === "ObjectExpression") {
        for (const p of x.properties) {
          const k = p.type === "Property" && !p.computed ? memberName(p.key) : undefined;
          if (k) visit(`${key}.${k}`, p.value, depth + 1);
        }
      } else if (isFunction(x)) {
        // a URL builder: `(id) => \`/x/${id}\`` or a body that only returns one
        const ret = x.body?.type === "BlockStatement" ? (x.body.body.length === 1 && x.body.body[0].type === "ReturnStatement" ? x.body.body[0].argument : undefined) : x.body;
        if (ret && isText(ret)) put(key, read(ret));
      } else if (isText(x)) put(key, read(x));
    };
    visit(name, init, 0);
    const base = baseOf(init, read);
    if (base) (out.clients ??= {})[name] = base;
    return false;
  },
  program(program, out) {
    // `enum Path { Users = "/users" }`, `class Paths { static readonly Users = "/users" }`: constants too
    const read = urlReader();
    for (const st of program.body) {
      const d = st.type === "ExportNamedDeclaration" ? st.declaration : st;
      const members = d?.type === "TSEnumDeclaration" ? (d.body?.members ?? d.members ?? []).map((m: N) => [memberName(m.id), m.initializer]) : d?.type === "ClassDeclaration" ? d.body.body.flatMap((m: N) => (m.type === "PropertyDefinition" && m.static && !m.computed ? [[memberName(m.key), m.value]] : [])) : [];
      for (const [name, value] of members) if (name && d.id && isText(unwrap(value))) (out.consts ??= {})[`${d.id.name}.${name}`] = read(value);
    }
  },
  exportedDecl(decl, out) {
    // `export function draftsPath() { return "/drafts"; }`: the text it stands for
    const only = decl?.type === "FunctionDeclaration" && decl.id && !decl.async && decl.body?.body.length === 1 ? decl.body.body[0] : undefined;
    if (only?.type !== "ReturnStatement" || !isText(unwrap(only.argument))) return;
    const v = urlReader()(only.argument);
    if (v.startsWith("/")) (out.consts ??= {})[decl.id.name] = v;
  },
  declBody(body, fn, decl, { src }) {
    const data = dataCallsIn(body, src, decl, fn?.params);
    if (data.apiCalls.length) decl.apiCalls = data.apiCalls;
    if (Object.keys(data.bases).length) decl.bases = data.bases;
    if (data.queries.length) decl.queries = data.queries;
    if (data.invalidates.length) decl.invalidatesQueries = data.invalidates;
  },
};

/** A string-ish expression: a literal, a template, a concatenation. */
const isText = (x: N): boolean =>
  (x?.type === "Literal" && typeof x.value === "string") || x?.type === "TemplateLiteral" || (x?.type === "BinaryExpression" && x.operator === "+");

/** `ENDPOINTS.UPCOMING`, `process.env.API_URL` → `API_URL`, `this.baseUrl`: a member chain of names, or undefined. */
function nameOf(e: N): string | undefined {
  const x = unwrap(e);
  if (x?.type === "Identifier") return x.name;
  if (x?.type === "ThisExpression") return "this";
  if (x?.type !== "MemberExpression") return undefined;
  const prop = x.computed ? (unwrap(x.property)?.type === "Literal" ? String(unwrap(x.property).value) : undefined) : memberName(x.property);
  const obj = nameOf(x.object);
  if (!prop || !obj) return undefined;
  if (obj === "process.env" || obj === "import.meta.env") return prop;
  return `${obj}.${prop}`;
}

/** What a name in a URL stands for where it's read: a variable's value, a parameter (left as `{name}`), or nothing known. */
type Lookup = (name: string) => N | "param" | undefined;

/** Calls that hand on the URL they're made on or given: `url.toString()`, `path.trim()`; `String(url)`, `encodeURI(path)`. */
const SAME_METHOD = /^(toString|toJSON|valueOf|trim|toLowerCase)$/;
const SAME_FUNCTION = /^(String|Number|encodeURIComponent|encodeURI)$/;

/**
 * Reads a URL as written: literal parts, `{name}` where a name stands (a constant, parameter, `ENDPOINTS.X`,
 * `ENDPOINTS.X(id)`), `[…]` for anything else computed; the query and hash left out. `lookup`: the
 * variables around it, read through (`const url = \`${API}/x\`; fetch(url)`). A URL object is its address:
 * `new URL(path, base)`, `url.toString()`, `url.href`, `new Request(url)`.
 */
function urlReader(lookup: Lookup = () => undefined) {
  // (`/:lang?/about`: an optional parameter of a route, not a query)
  const bare = (t: string) => t.replace(/#.*$/, "").replace(/(?:(?<!:\w+)\?|\?(?!\/|$)).*$/, "");
  const read = (e: N, depth: number): string => {
    const x = unwrap(e);
    if (!x || depth > 12) return "[…]";
    if (x.type === "Literal" && typeof x.value === "string") return x.value;
    if (x.type === "TemplateLiteral") return x.quasis.map((q: N, i: number) => (q.value?.cooked ?? "") + (i < x.expressions.length ? read(x.expressions[i], depth + 1) : "")).join("");
    if (x.type === "BinaryExpression" && x.operator === "+") return read(x.left, depth + 1) + read(x.right, depth + 1);
    if (x.type === "AwaitExpression") return read(x.argument, depth + 1);
    if (x.type === "Identifier") {
      const v = lookup(x.name);
      if (v && v !== "param") {
        const t = read(v, depth + 1);
        // a value that can't be read: its name says more
        return t === "[…]" ? `{${x.name}}` : t;
      }
    }
    if (x.type === "LogicalExpression" || x.type === "ConditionalExpression") {
      // `path ?? "/x"`, `typeof input === "string" ? input : input.href`: the side that can be read, when they don't differ
      const [l, r] = x.type === "LogicalExpression" ? [x.left, x.right] : [x.consequent, x.alternate];
      const [a, b] = [read(l, depth + 1), read(r, depth + 1)];
      if (a === b || b === "[…]" || b === "") return a;
      if (a === "[…]" || a === "") return b;
      return x.type === "LogicalExpression" ? a : "[…]";
    }
    if (x.type === "NewExpression") {
      const cls = unwrap(x.callee)?.name;
      if (cls === "Request" && x.arguments?.length) return read(x.arguments[0], depth + 1);
      if (cls === "URL" && x.arguments?.length) return joinUrl(bare(read(x.arguments[0], depth + 1)), x.arguments[1] && bare(read(x.arguments[1], depth + 1)));
      return "[…]";
    }
    if (x.type === "MemberExpression" && !x.computed && memberName(x.property) === "href" && unwrap(x.object)?.type !== "ThisExpression") return read(x.object, depth + 1);
    if (x.type === "CallExpression") {
      const callee = unwrap(x.callee);
      // `String(id)`, `encodeURIComponent(slug)`: the value itself
      if (callee?.type === "Identifier" && SAME_FUNCTION.test(callee.name) && x.arguments?.length === 1) return read(x.arguments[0], depth + 1);
      if (callee?.type === "MemberExpression" && !callee.computed) {
        const m = memberName(callee.property) ?? "";
        if (SAME_METHOD.test(m)) return read(callee.object, depth + 1);
        // `PATH.replace(":id", id)`
        const from = unwrap(x.arguments?.[0]);
        if (m === "replace" && x.arguments?.length === 2) {
          const t = read(callee.object, depth + 1);
          return from?.type === "Literal" && typeof from.value === "string" && !isFunction(unwrap(x.arguments[1])) ? t.split(from.value).join(read(x.arguments[1], depth + 1)) : t;
        }
      }
    }
    // `ENDPOINTS.UPCOMING(page)`: a URL builder, by its name
    const name = nameOf(x.type === "CallExpression" ? x.callee : x);
    if (name && name !== "this") {
      const v = name.startsWith("this.") ? lookup(name) : undefined;
      const t = v && v !== "param" ? read(v, depth + 1) : undefined;
      return t && t !== "[…]" ? t : `{${name}}`;
    }
    return "[…]";
  };
  return (e: N) => bare(read(e, 0));
}

/** `new URL(path, base)` as text: an absolute path is it alone, `/x` goes on the base's origin, `x` in the base's folder. */
function joinUrl(path: string, base: string | undefined): string {
  if (!base || base === "[…]" || /^[a-z][a-z\d+.-]*:\/\//i.test(path)) return path;
  const origin = /^[a-z][a-z\d+.-]*:\/\/[^/]*/i.exec(base)?.[0];
  if (path.startsWith("/")) return (origin ?? base.replace(/\/+$/, "")) + path;
  if (!path) return base;
  // (`{path}`: whatever it holds, after the base)
  if (path.startsWith("{") || path.startsWith("[…]")) return base.replace(/\/+$/, "") + (base.endsWith("/") ? "/" : "") + path;
  return (origin && base === origin ? `${base}/` : origin || base.includes("/") ? base.replace(/[^/]*$/, "") : `${base}/`) + path.replace(/^\.\//, "");
}

const HTTP = /^(get|post|put|patch|delete|del|head|options)$/i;
/** `axios.create({ baseURL })`, `ky.create({ prefixUrl })`, `ky.extend(…)`, `$fetch.create(…)`, `new HttpClient({ baseUrl })`: the address before every path. */
function baseOf(init: N, read: (e: N) => string): string | undefined {
  const x = unwrap(init);
  if (x?.type !== "CallExpression" && x?.type !== "NewExpression") return undefined;
  const callee = unwrap(x.callee);
  if (x.type === "CallExpression" && !(callee?.type === "MemberExpression" && /^(create|extend)$/.test(memberName(callee.property) ?? ""))) return undefined;
  const o = unwrap(x.arguments?.[0]);
  const p = o?.type === "ObjectExpression" ? o.properties.find((q: N) => q.type === "Property" && /^(baseURL|baseUrl|basePath|prefixUrl|prefix)$/.test(memberName(q.key) ?? "")) : undefined;
  const base = p && read(p.value);
  return base && base !== "[…]" ? base : undefined;
}
/** `new BookingApi(new Configuration({ basePath }))`, `new BookingApi(config)`: the address the configuration it's made with holds. */
function baseThrough(made: N, read: (e: N) => string, lookup: Lookup): string | undefined {
  let cfg = unwrap(made.arguments?.[0]);
  for (let i = 0; cfg?.type === "Identifier" && i < 3; i++) {
    const v = lookup(cfg.name);
    cfg = v && v !== "param" ? unwrap(v) : undefined;
  }
  return cfg?.type === "NewExpression" || cfg?.type === "CallExpression" ? baseOf(cfg, read) : undefined;
}
/** `fetch`, `window.fetch`, `(...args) => fetch(...args)`. */
function isFetch(v: N | "param" | undefined): boolean {
  const x = v && v !== "param" ? unwrap(v) : undefined;
  if (x?.type === "Identifier") return x.name === "fetch";
  if (x?.type === "MemberExpression") return memberName(x.property) === "fetch";
  if (x?.type === "CallExpression" && unwrap(x.callee)?.type === "MemberExpression" && memberName(unwrap(x.callee).property) === "bind") return isFetch(unwrap(x.callee).object);
  const body = x?.type === "ArrowFunctionExpression" ? unwrap(x.body) : undefined;
  return body?.type === "CallExpression" && body.arguments?.[0]?.type === "SpreadElement" && isFetch(body.callee);
}
/** A name that is an HTTP client (`axios`, `apiClient`, `axiosInstance`, `this.http`, `httpService`…). */
const CLIENT = /^(axios|\$axios|superagent|ky|got|api|client|http|https|request|fetcher|instance|\$http|\w*(Api|API|Client|Http|HTTP|Service|Instance|Axios|Request|Fetcher|Rest))$/;
const QUERY = /^(queryOptions|infiniteQueryOptions|useQuery|useSuspenseQuery|useInfiniteQuery|useSuspenseInfiniteQuery|useQueries|prefetchQuery|fetchQuery|ensureQueryData)$/;
const MUTATION = /^(useMutation|mutationOptions)$/;
const INVALIDATE = /^(invalidateQueries|refetchQueries|resetQueries|removeQueries)$/;
/** A parameter a URL comes through, by its name: a call handing it on is kept (`request(path)` in a wrapper). */
const URL_PARAM = /url|uri|path|endpoint|route|href/i;

function dataCallsIn(root: N, src: SourceText, decl?: DeclExtract, rootParams: N[] = []) {
  const apiCalls: ApiCall[] = [];
  const bases: Record<string, string> = {};
  const queries: QueryUse[] = [];
  const invalidates: string[][] = [];
  const lineOf = (n: N) => src.loc(n.start).line;
  // each function's parameters and variables (URLs are read through them): a name is the nearest one's,
  // so two methods' own `url` don't mix. A class's or object's fields are `this.<name>`, for all of it
  const scopes = new Map<N, Map<string, N | "param">>();
  const scopeOf = (fn: N) => scopes.get(fn) ?? scopes.set(fn, new Map()).get(fn)!;
  const paramNames = (p: N): string[] => {
    const b = p?.type === "TSParameterProperty" ? p.parameter : p;
    const id = b?.type === "AssignmentPattern" ? b.left : b;
    // (`send({ method, path })`: each on its own)
    if (id?.type === "ObjectPattern") return id.properties.flatMap((q: N) => (q.type === "Property" ? paramNames(q.value) : []));
    return id?.type === "Identifier" ? [id.name] : [];
  };
  for (const p of rootParams) for (const name of paramNames(p)) scopeOf(root).set(name, "param");
  walk(root, (n, anc) => {
    const own = () => scopeOf(anc.findLast(isFunction) ?? root);
    if (n.type === "VariableDeclarator" && n.id?.type === "Identifier" && n.init && !own().has(n.id.name)) own().set(n.id.name, n.init);
    else if (n.type === "AssignmentExpression" && n.operator === "=" && n.left?.type === "Identifier" && !own().has(n.left.name)) own().set(n.left.name, n.right);
    else if (n.type === "PropertyDefinition" && !n.computed && n.value && anc.at(-1) === root) scopeOf(root).set(`this.${memberName(n.key)}`, n.value);
    else if (isFunction(n)) for (const p of n.params ?? []) for (const name of paramNames(p)) scopeOf(n).set(name, "param");
  });
  let at: N[] = [];
  const lookup: Lookup = (name) => {
    for (let i = at.length - 1; i >= 0; i--) {
      const v = isFunction(at[i]) ? scopes.get(at[i])?.get(name) : undefined;
      if (v) return v;
    }
    return scopes.get(root)?.get(name);
  };
  const urlOf = urlReader(lookup);
  const looksLikePath = (p: string) => p.startsWith("/") || /^https?:\/\//.test(p) || p.startsWith("[…]/") || p.startsWith("{");
  // the member chain under a call's callee: root identifier (`this` too) and the segments after it
  const chainOf = (e: N): { root?: string; segs: string[] } => {
    const segs: string[] = [];
    let cur = unwrap(e);
    while (cur?.type === "MemberExpression") {
      const p = unwrap(cur.property);
      if (!cur.computed && p?.type === "Identifier") segs.unshift(p.name);
      else if (p?.type === "Literal" && typeof p.value === "string") segs.unshift(p.value);
      else segs.unshift("[…]");
      cur = unwrap(cur.object);
    }
    return { root: cur?.type === "Identifier" ? cur.name : cur?.type === "ThisExpression" ? "this" : undefined, segs };
  };
  const keyOf = (e: N): string[] | undefined => {
    const x = unwrap(e);
    if (x?.type !== "ArrayExpression") return undefined;
    return x.elements.map((el: N) => {
      const v = unwrap(el);
      if (v?.type === "Literal" && (typeof v.value === "string" || typeof v.value === "number")) return String(v.value);
      return `{${src.slice(v, 40)}}`;
    });
  };
  const prop = (obj: N, name: string) => (unwrap(obj)?.type === "ObjectExpression" ? unwrap(obj).properties.find((p: N) => p.type === "Property" && memberName(p.key) === name)?.value : undefined);
  /** A request's method: as written, or the parameter it comes from. */
  const methodOf = (cfg: N, fallback = "GET"): Pick<ApiCall, "method" | "methodFrom"> => {
    const read = (e: N, depth: number): Pick<ApiCall, "method" | "methodFrom"> | undefined => {
      const m = unwrap(e);
      if (!m || depth > 5) return undefined;
      if (m.type === "Literal") return typeof m.value === "string" ? { method: m.value.toUpperCase() } : undefined;
      if (m.type === "LogicalExpression") return read(m.left, depth + 1) ?? read(m.right, depth + 1);
      if (m.type === "CallExpression" && unwrap(m.callee)?.type === "MemberExpression") return read(unwrap(m.callee).object, depth + 1);
      if (m.type !== "Identifier") return undefined;
      const v = lookup(m.name);
      return v === "param" ? { method: fallback, methodFrom: m.name } : v ? read(v, depth + 1) : undefined;
    };
    let c = unwrap(cfg);
    for (let i = 0; c?.type === "Identifier" && i < 3; i++) {
      const v = lookup(c.name);
      c = v && v !== "param" ? unwrap(v) : undefined;
    }
    const found = read(prop(c, "method"), 0);
    if (found) return found;
    // `request({ path, ...params })` with `fetch(url, { ...params })`: the method is among the rest
    const rest = c?.type === "ObjectExpression" && !prop(c, "method") && c.properties.some((p: N) => p.type === "SpreadElement");
    const fn = rest ? (at.findLast(isFunction) ?? root) : undefined;
    const takesRest = (fn === root ? rootParams : fn?.params)?.some((p: N) => p?.type === "ObjectPattern" && p.properties.some((q: N) => q.type === "RestElement"));
    return takesRest ? { method: fallback, methodFrom: "method" } : { method: fallback };
  };
  // the arguments a call hands on, as URLs (a wrapper's parameter is filled in from them by the call tree)
  const callsAt = new Map<string, NonNullable<DeclExtract["calls"]>[number]>();
  for (const c of decl?.calls ?? []) if (c.line && c.col) callsAt.set(`${c.line}:${c.col}`, c);
  const argText = (a: N): string | undefined => {
    const x = unwrap(a);
    if (!x || !(isText(x) || x.type === "Identifier" || x.type === "MemberExpression" || x.type === "CallExpression" || x.type === "NewExpression")) return undefined;
    const t = urlOf(x);
    // a path, a constant (`ENDPOINTS.X`, `API_URL`) or a URL parameter handed on (`request(path)`)
    if (t.includes("/") || /\{[A-Z_$][A-Z0-9_$]*[.}]/.test(t) || (/^\{\w+\}$/.test(t) && lookup(t.slice(1, -1)) === "param" && URL_PARAM.test(t))) return t;
    return undefined;
  };

  /** An argument that may be part of a request (RawRef.given): a text, `{name}` for a parameter handed on, an object's address and method. */
  const givenOf = (a: N): string | Record<string, string> => {
    const x = unwrap(a);
    const word = (e: N): string => {
      const y = unwrap(e);
      if (y?.type === "Literal") return typeof y.value === "string" && y.value.length < 160 && !/\s/.test(y.value) ? y.value.replace(/[?#].*$/, "") : "";
      if (y?.type === "Identifier") {
        const v = lookup(y.name);
        return v === "param" ? `{${y.name}}` : v && isText(unwrap(v)) ? urlOf(y) : "";
      }
      const t = isText(y) ? urlOf(y) : "";
      return /\s/.test(t) || t.length > 200 ? "" : t;
    };
    if (x?.type !== "ObjectExpression") return word(x);
    const o: Record<string, string> = {};
    for (const p of x.properties) {
      const key = p.type === "Property" && !p.computed ? memberName(p.key) : undefined;
      const t = key && /^(method|verb|type)$|url|uri|path|endpoint|route|href/i.test(key) ? word(p.value) : "";
      if (t) o[key!] = t;
    }
    return Object.keys(o).length ? o : "";
  };

  // components and hooks: an API call made in an event handler (ApiCall.event)
  const timed = decl?.kind === "component" || decl?.kind === "hook";
  /** Functions of this body that send what they're given (`send("get", "/user")`), with the requests they make. */
  const senders = new Map<N, ApiCall[]>();
  const addCall = (c: ApiCall) => {
    const call = timed && runsOnEvent(at, root) ? { ...c, event: true as const } : c;
    apiCalls.push(call);
    const names = [...[...call.path.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!), ...(call.methodFrom ? [call.methodFrom] : [])];
    const fn = at.findLast((f) => isFunction(f) && f !== root && names.some((x) => scopes.get(f)?.get(x) === "param"));
    if (fn) (senders.get(fn) ?? senders.set(fn, []).get(fn)!).push(call);
  };
  walk(root, (n, anc) => {
    if (n.type === "NewExpression" && unwrap(n.callee)?.type === "Identifier") {
      at = anc;
      const base = baseOf(n, urlOf) ?? baseThrough(n, urlOf, lookup);
      if (base) bases[unwrap(n.callee).name] ??= base;
      return;
    }
    if (n.type !== "CallExpression" || n.served) return;
    at = anc;
    const callee = unwrap(n.callee);
    const name = callee?.type === "MemberExpression" ? memberName(callee.property) : callee?.name;
    const arg = n.arguments?.[0];
    if (!name) return;
    {
      const site = callsAt.get(`${src.loc(n.start).line}:${src.loc(n.start).col}`);
      if (site && n.arguments?.length) {
        const args = n.arguments.slice(0, 4).map(argText);
        if (args.some((a: string | undefined) => a !== undefined)) site.args = args.map((a: string | undefined) => a ?? "");
        const given = n.arguments.slice(0, 4).map(givenOf);
        if (given.some((g: string | Record<string, string>) => g !== "")) site.given = given;
      }
    }
    const chain = callee?.type === "MemberExpression" ? chainOf(callee.object) : undefined;
    // fetch(url, { method }), window.fetch(…)
    if (/^(\$fetch|ofetch|useFetch|useLazyFetch|useCsrfFetch)$/.test(name) && callee?.type === "Identifier" && arg && !isFunction(unwrap(arg))) {
      // Nuxt's: like fetch, with its options
      const path = urlOf(arg);
      if (looksLikePath(path)) {
        addCall({ via: "fetch", ...methodOf(n.arguments?.[1]), path, line: lineOf(n) });
        return;
      }
    }
    // `this.customFetch(url, init)`, a class's own name for fetch; its `fetch(...args)` isn't a request yet
    if (name === "fetch" && arg?.type === "SpreadElement") return;
    if (chain && chain.root === "this" && !chain.segs.length && isFetch(lookup(`this.${name}`))) {
      addCall({ via: "fetch", ...methodOf(n.arguments?.[1]), path: urlOf(arg), line: lineOf(n) });
      return;
    }
    if (name === "fetch" && (callee?.type === "Identifier" || (chain && !chain.segs.length && /^(window|globalThis|self)$/.test(chain.root ?? "")))) {
      // (`fetch(new Request(url, { method }))`)
      const req = unwrap(arg)?.type === "NewExpression" ? unwrap(arg).arguments?.[1] : undefined;
      addCall({ via: "fetch", ...methodOf(n.arguments?.[1] ?? req), path: urlOf(arg), line: lineOf(n) });
      return;
    }
    // axios({ url, method }), ky(url, { method }), request(url)
    if (callee?.type === "Identifier" && /^(axios|ky|got|request|\$http)$/.test(name)) {
      const cfg = unwrap(arg)?.type === "ObjectExpression" ? arg : n.arguments?.[1];
      const url = unwrap(arg)?.type === "ObjectExpression" ? prop(arg, "url") : arg;
      if (url) {
        addCall({ via: "http", ...methodOf(cfg), path: urlOf(url), client: name, line: lineOf(n) });
        return;
      }
    }
    if (chain) {
      const { root: client, segs } = chain;
      // a typed RPC client (Hono): api.users[':id'].$get(…)
      if (/^\$(get|post|put|patch|delete)$/.test(name) && client && client !== "this") {
        const path = "/" + segs.filter((s) => s !== "index").join("/");
        addCall({ via: "rpc", method: name.slice(1).toUpperCase(), path, client, line: lineOf(n) });
        return;
      }
      // tRPC: trpc.user.byId.useQuery() / .query() / .mutate()
      if (client && /^(trpc|api)$/.test(client) && segs.length && /^(useQuery|useSuspenseQuery|useInfiniteQuery|useMutation|useSuspenseInfiniteQuery|queryOptions|infiniteQueryOptions|mutationOptions|query|mutate|mutateAsync|fetch|prefetch)$/.test(name) && !segs.some((s) => s.startsWith("$"))) {
        if (client === "trpc" || segs.length >= 2) {
          addCall({ via: "trpc", method: /mutat/i.test(name) ? "MUTATION" : "QUERY", path: segs.join("."), client, line: lineOf(n) });
          return;
        }
      }
      // an HTTP client: axios.get('/x'), api.post(`/x/${id}`), axiosInstance.get(ENDPOINTS.X), this.http.get(url)
      const clientName = !segs.length ? client : client === "this" && segs.length === 1 ? segs[0] : undefined;
      const shown = !segs.length ? client : `this.${segs[0]}`;
      if (clientName && clientName !== "this" && arg) {
        // `client.request({ url, method })`
        if (name === "request" && CLIENT.test(clientName) && unwrap(arg)?.type === "ObjectExpression") {
          const url = prop(arg, "url");
          if (url) {
            addCall({ via: "http", ...methodOf(arg), path: urlOf(url), client: shown, line: lineOf(n) });
            return;
          }
        }
        if (HTTP.test(name)) {
          const path = urlOf(arg);
          // a path as written goes with any client; a computed one only with a client by its name
          const literal = isText(unwrap(arg)) && looksLikePath(path) && !path.startsWith("{");
          if ((literal && /^\w+$/.test(clientName) && !/^(map|set|cache|params|searchParams|headers|formData|storage|localStorage|sessionStorage|cookies|router)$/i.test(clientName)) || (CLIENT.test(clientName) && looksLikePath(path))) {
            const made = client === "this" ? lookup(`this.${segs[0]}`) : lookup(clientName);
            const base = made && made !== "param" ? baseOf(made, urlOf) : undefined;
            addCall({ via: "http", method: name.toLowerCase() === "del" ? "DELETE" : name.toUpperCase(), path, ...(base ? { base } : {}), client: shown, line: lineOf(n) });
            return;
          }
        }
      }
    }
    // a request handed over whole, to a function whose own sending may not be readable: a generated client's
    // `this.request({ path: "/bookings/{id}", method: "GET" })`, `send({ url: "/x", method: "POST" })`, `client.get({ url: "/x" })`
    const whole = unwrap(arg)?.type === "ObjectExpression" ? arg : undefined;
    const address = whole && (prop(whole, "path") ?? prop(whole, "url"));
    if (address) {
      const m = unwrap(prop(whole, "method"));
      const verb = m?.type === "Literal" && typeof m.value === "string" && HTTP.test(m.value) ? m.value.toUpperCase() : !m && callee?.type === "MemberExpression" && HTTP.test(name) ? (name.toLowerCase() === "del" ? "DELETE" : name.toUpperCase()) : undefined;
      const path = verb ? urlOf(address) : "";
      if (verb && path.startsWith("/")) {
        addCall({ via: "http", method: verb, path, through: name, line: lineOf(n) });
        return;
      }
    }
    // React Query
    if (QUERY.test(name)) {
      const key = keyOf(prop(arg, "queryKey"));
      if (key) queries.push({ kind: "query", key, line: lineOf(n) });
    } else if (MUTATION.test(name)) {
      queries.push({ kind: "mutation", key: keyOf(prop(arg, "mutationKey")), line: lineOf(n) });
    } else if (INVALIDATE.test(name)) {
      const key = keyOf(prop(arg, "queryKey")) ?? keyOf(arg);
      if (key) invalidates.push(key);
    }
  });
  // a function in this body that sends what it's given: a request where it's called, not where it's written
  for (let round = 0; senders.size && round < 4; round++) {
    const now = [...senders];
    senders.clear();
    for (const [fn, calls] of now) {
      const name = fn.id?.name ?? nameOfFn(root, fn);
      if (!name) continue;
      const found: { n: N; anc: N[] }[] = [];
      walk(root, (n, anc) => {
        const c = n.type === "CallExpression" && !n.served ? unwrap(n.callee) : undefined;
        if (c?.type === "Identifier" && c.name === name && !anc.includes(fn)) found.push({ n, anc: [...anc] });
      });
      const sent = found.flatMap(({ n, anc }) => {
        at = anc;
        const given = new Map<string, string>();
        fn.params.forEach((p: N, i: number) => {
          const b = p?.type === "AssignmentPattern" ? p.left : p;
          const v = n.arguments?.[i];
          if (b?.type === "Identifier" && v) given.set(b.name, urlOf(v));
          else if (b?.type === "ObjectPattern") for (const q of b.properties) for (const x of q.type === "Property" ? paramNames(q.value) : []) if (prop(v, memberName(q.key) ?? "")) given.set(x, urlOf(prop(v, memberName(q.key)!)));
        });
        return calls.map((c) => ({ c, n, anc, path: c.path.replace(/\{(\w+)\}/g, (all, x: string) => given.get(x) ?? all), method: c.methodFrom ? given.get(c.methodFrom) : undefined }));
      });
      if (!sent.length) continue;
      for (const c of calls) apiCalls.splice(apiCalls.indexOf(c), 1);
      for (const { c, n, anc, path, method } of sent) {
        at = anc;
        const { methodFrom, event: _event, ...rest } = c;
        const from = method && /^\{(\w+)\}$/.exec(method)?.[1];
        addCall({ ...rest, path, line: lineOf(n), method: method && /^[a-z]+$/i.test(method) ? method.toUpperCase() : rest.method, ...(from ? { methodFrom: from } : methodFrom && !method ? { methodFrom } : {}) });
      }
    }
  }
  apiCalls.sort((a, b) => a.line - b.line);
  return { apiCalls, bases, queries, invalidates };
}

/** `const send = async (…) => …`: the name a function is kept under. */
function nameOfFn(root: N, fn: N): string | undefined {
  let name: string | undefined;
  walk(root, (n) => {
    if (n.type === "VariableDeclarator" && n.id?.type === "Identifier" && unwrap(n.init) === fn) name = n.id.name;
  });
  return name;
}
