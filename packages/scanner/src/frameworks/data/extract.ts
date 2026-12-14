import type { ApiCall, QueryUse } from "@rae/schema";
import { memberName, type N, type SourceText, unwrap, walk } from "../../extract/util.ts";
import type { ExtractHooks } from "../extract.ts";

/**
 * Where code talks to an API, and data libraries: `fetch(url, { method })`, a typed RPC client's chain
 * (`api.users[':id'].$get(…)`, Hono), tRPC procedures, HTTP clients (`axios.get('/x')`), React Query
 * queries / mutations by key and the keys invalidated. Not tied to a UI framework: every project.
 */
export const dataExtract: ExtractHooks = {
  id: "data",
  navigation(n, add, pathOf) {
    if (n.type !== "CallExpression") return;
    const callee = unwrap(n.callee);
    const name = callee?.type === "MemberExpression" ? callee.property?.name : callee?.name;
    if (name === "fetch") add("fetch", pathOf(n.arguments?.[0]));
  },
  declBody(body, _fn, decl, { src }) {
    const data = dataCallsIn(body, src);
    if (data.apiCalls.length) decl.apiCalls = data.apiCalls;
    if (data.queries.length) decl.queries = data.queries;
    if (data.invalidates.length) decl.invalidatesQueries = data.invalidates;
  },
};

function dataCallsIn(root: N, src: SourceText) {
  const apiCalls: ApiCall[] = [];
  const queries: QueryUse[] = [];
  const invalidates: string[][] = [];
  const lineOf = (n: N) => src.loc(n.start).line;
  // a URL / path as written; template parts `[…]`; anything computed: `[…]`
  const urlOf = (e: N): string | undefined => {
    const x = unwrap(e);
    if (x?.type === "Literal" && typeof x.value === "string") return x.value.replace(/[?#].*$/, "");
    if (x?.type === "TemplateLiteral") return x.quasis.map((q: N) => q.value?.cooked ?? "").join("[…]").replace(/[?#].*$/, "");
    if (x?.type === "BinaryExpression" && x.operator === "+") return `${urlOf(x.left) ?? "[…]"}${urlOf(x.right) ?? "[…]"}`;
    return undefined;
  };
  const looksLikePath = (p: string | undefined) => !!p && (p.startsWith("/") || /^https?:\/\//.test(p) || p.startsWith("[…]/"));
  // the member chain under a call's callee: root identifier and the segments after it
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
    return { root: cur?.type === "Identifier" ? cur.name : undefined, segs };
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
  const HTTP = /^(get|post|put|patch|delete|head|options)$/i;
  const CLIENT = /^(axios|ky|api|client|http|request|fetcher|\w*(Api|Client|Http|Service))$/;
  const QUERY = /^(queryOptions|infiniteQueryOptions|useQuery|useSuspenseQuery|useInfiniteQuery|useSuspenseInfiniteQuery|useQueries|prefetchQuery|fetchQuery|ensureQueryData)$/;
  const MUTATION = /^(useMutation|mutationOptions)$/;
  const INVALIDATE = /^(invalidateQueries|refetchQueries|resetQueries|removeQueries)$/;
  walk(root, (n) => {
    if (n.type !== "CallExpression") return;
    const callee = unwrap(n.callee);
    const name = callee?.type === "MemberExpression" ? memberName(callee.property) : callee?.name;
    const arg = n.arguments?.[0];
    if (!name) return;
    // fetch(url, { method })
    if (callee?.type === "Identifier" && name === "fetch") {
      const method = urlOf(prop(n.arguments?.[1], "method"))?.toUpperCase() ?? "GET";
      apiCalls.push({ via: "fetch", method, path: urlOf(arg) ?? "[…]", line: lineOf(n) });
      return;
    }
    if (callee?.type === "MemberExpression") {
      const { root: client, segs } = chainOf(callee.object);
      // a typed RPC client (Hono): api.users[':id'].$get(…)
      if (/^\$(get|post|put|patch|delete)$/.test(name) && client) {
        const path = "/" + segs.filter((s) => s !== "index").join("/");
        apiCalls.push({ via: "rpc", method: name.slice(1).toUpperCase(), path, client, line: lineOf(n) });
        return;
      }
      // tRPC: trpc.user.byId.useQuery() / .query() / .mutate()
      if (client && /^(trpc|api)$/.test(client) && segs.length && /^(useQuery|useSuspenseQuery|useInfiniteQuery|useMutation|query|mutate|mutateAsync|fetch|prefetch)$/.test(name) && !segs.some((s) => s.startsWith("$"))) {
        if (client === "trpc" || segs.length >= 2) {
          apiCalls.push({ via: "trpc", method: /mutat/i.test(name) ? "MUTATION" : "QUERY", path: segs.join("."), client, line: lineOf(n) });
          return;
        }
      }
      // an HTTP client: axios.get('/x'), api.post(`/x/${id}`)
      if (HTTP.test(name) && client && !segs.length && CLIENT.test(client)) {
        const path = urlOf(arg);
        if (looksLikePath(path)) {
          apiCalls.push({ via: "http", method: name.toUpperCase(), path: path!, client, line: lineOf(n) });
          return;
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
