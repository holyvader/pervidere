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
    return false;
  },
  declBody(body, _fn, decl, { src }) {
    const data = dataCallsIn(body, src, decl);
    if (data.apiCalls.length) decl.apiCalls = data.apiCalls;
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

/**
 * Reads a URL as written: literal parts, `{name}` where a name stands (a constant, parameter, `ENDPOINTS.X`,
 * `ENDPOINTS.X(id)`), `[…]` for anything else computed; the query and hash left out. `locals`: variables of
 * the body, read through (`const url = \`${API}/x\`; fetch(url)`); a parameter shadows one.
 */
function urlReader(locals?: Map<string, N>, isParam?: (name: string) => boolean) {
  const read = (e: N, depth: number): string => {
    const x = unwrap(e);
    if (x?.type === "Literal" && typeof x.value === "string") return x.value;
    if (x?.type === "TemplateLiteral") return x.quasis.map((q: N, i: number) => (q.value?.cooked ?? "") + (i < x.expressions.length ? read(x.expressions[i], depth + 1) : "")).join("");
    if (x?.type === "BinaryExpression" && x.operator === "+") return read(x.left, depth + 1) + read(x.right, depth + 1);
    if (x?.type === "Identifier" && locals?.has(x.name) && !isParam?.(x.name) && depth < 4) return read(locals.get(x.name), depth + 1);
    // `String(id)`, `encodeURIComponent(slug)`: the value itself
    if (x?.type === "CallExpression" && unwrap(x.callee)?.type === "Identifier" && /^(String|Number|encodeURIComponent|encodeURI)$/.test(unwrap(x.callee).name) && x.arguments?.length === 1) return read(x.arguments[0], depth + 1);
    // `ENDPOINTS.UPCOMING(page)`: a URL builder, by its name
    const name = nameOf(x?.type === "CallExpression" ? x.callee : x);
    if (name && name !== "this") return `{${name}}`;
    return "[…]";
  };
  return (e: N) => read(e, 0).replace(/[?#].*$/, "");
}

const HTTP = /^(get|post|put|patch|delete|head|options)$/i;
/** A name that is an HTTP client (`axios`, `apiClient`, `axiosInstance`, `this.http`, `httpService`…). */
const CLIENT = /^(axios|ky|got|api|client|http|https|request|fetcher|instance|\$http|\w*(Api|API|Client|Http|HTTP|Service|Instance|Axios|Request|Fetcher|Rest))$/;
const QUERY = /^(queryOptions|infiniteQueryOptions|useQuery|useSuspenseQuery|useInfiniteQuery|useSuspenseInfiniteQuery|useQueries|prefetchQuery|fetchQuery|ensureQueryData)$/;
const MUTATION = /^(useMutation|mutationOptions)$/;
const INVALIDATE = /^(invalidateQueries|refetchQueries|resetQueries|removeQueries)$/;
/** A parameter a URL comes through, by its name: a call handing it on is kept (`request(path)` in a wrapper). */
const URL_PARAM = /url|uri|path|endpoint|route|href/i;

function dataCallsIn(root: N, src: SourceText, decl?: DeclExtract) {
  const apiCalls: ApiCall[] = [];
  const queries: QueryUse[] = [];
  const invalidates: string[][] = [];
  const lineOf = (n: N) => src.loc(n.start).line;
  // the body's variables (read through by URLs) and every function's parameter names
  const locals = new Map<string, N>();
  const params = new Set<string>();
  const paramNames = (p: N): string[] => {
    const b = p?.type === "TSParameterProperty" ? p.parameter : p;
    const id = b?.type === "AssignmentPattern" ? b.left : b;
    return id?.type === "Identifier" ? [id.name] : [];
  };
  walk(root, (n) => {
    if (n.type === "VariableDeclarator" && n.id?.type === "Identifier" && n.init && !locals.has(n.id.name)) locals.set(n.id.name, n.init);
    else if (isFunction(n)) for (const p of n.params ?? []) for (const name of paramNames(p)) params.add(name);
  });
  const urlOf = urlReader(locals, (name) => params.has(name));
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
  const methodOf = (cfg: N, fallback = "GET") => {
    const m = unwrap(prop(cfg, "method"));
    return m?.type === "Literal" && typeof m.value === "string" ? m.value.toUpperCase() : fallback;
  };
  // the arguments a call hands on, as URLs (a wrapper's parameter is filled in from them by the call tree)
  const callsAt = new Map<string, NonNullable<DeclExtract["calls"]>[number]>();
  for (const c of decl?.calls ?? []) if (c.line && c.col) callsAt.set(`${c.line}:${c.col}`, c);
  const argText = (a: N): string | undefined => {
    const x = unwrap(a);
    if (!x || !(isText(x) || x.type === "Identifier" || x.type === "MemberExpression" || x.type === "CallExpression")) return undefined;
    const t = urlOf(x);
    // a path, a constant (`ENDPOINTS.X`, `API_URL`) or a URL parameter handed on (`request(path)`)
    if (t.includes("/") || /\{[A-Z_$][A-Z0-9_$]*[.}]/.test(t) || (x.type === "Identifier" && params.has(x.name) && URL_PARAM.test(x.name))) return t;
    return undefined;
  };

  // components and hooks: an API call made in an event handler (ApiCall.event)
  const timed = decl?.kind === "component" || decl?.kind === "hook";
  let at: N[] = [];
  const addCall = (c: ApiCall) => apiCalls.push(timed && runsOnEvent(at, root) ? { ...c, event: true } : c);
  walk(root, (n, anc) => {
    if (n.type !== "CallExpression") return;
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
      }
    }
    const chain = callee?.type === "MemberExpression" ? chainOf(callee.object) : undefined;
    // fetch(url, { method }), window.fetch(…)
    if (name === "fetch" && (callee?.type === "Identifier" || (chain && !chain.segs.length && /^(window|globalThis|self)$/.test(chain.root ?? "")))) {
      addCall({ via: "fetch", method: methodOf(n.arguments?.[1]), path: urlOf(arg), line: lineOf(n) });
      return;
    }
    // axios({ url, method }), ky(url, { method }), request(url)
    if (callee?.type === "Identifier" && /^(axios|ky|got|request|\$http)$/.test(name)) {
      const cfg = unwrap(arg)?.type === "ObjectExpression" ? arg : n.arguments?.[1];
      const url = unwrap(arg)?.type === "ObjectExpression" ? prop(arg, "url") : arg;
      if (url) {
        addCall({ via: "http", method: methodOf(cfg), path: urlOf(url), client: name, line: lineOf(n) });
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
      if (client && /^(trpc|api)$/.test(client) && segs.length && /^(useQuery|useSuspenseQuery|useInfiniteQuery|useMutation|query|mutate|mutateAsync|fetch|prefetch)$/.test(name) && !segs.some((s) => s.startsWith("$"))) {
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
            addCall({ via: "http", method: methodOf(arg), path: urlOf(url), client: shown, line: lineOf(n) });
            return;
          }
        }
        if (HTTP.test(name)) {
          const path = urlOf(arg);
          // a path as written goes with any client; a computed one only with a client by its name
          const literal = isText(unwrap(arg)) && looksLikePath(path) && !path.startsWith("{");
          if ((literal && /^\w+$/.test(clientName) && !/^(map|set|cache|params|searchParams|headers|formData|storage|localStorage|sessionStorage|cookies|router)$/i.test(clientName)) || (CLIENT.test(clientName) && looksLikePath(path))) {
            addCall({ via: "http", method: name.toUpperCase(), path, client: shown, line: lineOf(n) });
            return;
          }
        }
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
  return { apiCalls, queries, invalidates };
}
