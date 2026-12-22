import type { MiddlewareMatcher } from "@pervidere/schema";
import { memberName, type N, unwrap, walk } from "../../extract/util.ts";
import type { ExtractHooks } from "../extract.ts";

/**
 * Next.js in a file: middleware `config.matcher`, route segment config (`dynamic`, `revalidate`,
 * `instant`), request-time APIs in a body, "use cache" `cacheLife` / `cacheTag`, `revalidateTag` /
 * `updateTag`.
 */
export const nextExtract: ExtractHooks = {
  id: "next",
  exportedDecl(decl, out) {
    const matcher = matcherOf(decl);
    if (matcher) out.matcher = matcher;
    const config = segmentConfigOf(decl);
    if (config) out.segmentConfig = { ...out.segmentConfig, ...config };
  },
  navigation(n, add, pathOf) {
    if (n.type === "JSXOpeningElement") {
      const tag = n.name?.type === "JSXIdentifier" ? n.name.name : n.name?.type === "JSXMemberExpression" ? n.name.property?.name : undefined;
      if (tag !== "Link" && tag !== "NextLink") return;
      const href = n.attributes?.find((a: N) => a.type === "JSXAttribute" && a.name?.name === "href");
      const v = href?.value;
      add("link", v?.type === "JSXExpressionContainer" ? pathOf(v.expression) : pathOf(v));
    } else if (n.type === "CallExpression") {
      const callee = unwrap(n.callee);
      const name = callee?.type === "MemberExpression" ? callee.property?.name : callee?.name;
      const arg = n.arguments?.[0];
      const owner = callee?.type === "MemberExpression" ? unwrap(callee.object)?.name : undefined;
      // middleware: NextResponse.redirect(new URL("/x", request.url)) / rewrite(…)
      const urlArg = unwrap(arg)?.type === "NewExpression" && unwrap(arg).callee?.name === "URL" ? unwrap(arg).arguments?.[0] : arg;
      if (owner === "NextResponse" && (name === "redirect" || name === "rewrite")) add(name, pathOf(urlArg));
      else if (callee?.type === "MemberExpression" && (name === "push" || name === "replace")) add(name, pathOf(arg));
      else if (name === "redirect" || name === "permanentRedirect") add("redirect", pathOf(arg));
      else if (name === "revalidatePath") add("revalidate", pathOf(arg));
    }
  },
  dynamicImport: (callee) => (callee === "dynamic" || callee === "loadable" ? "next-dynamic" : undefined),
  declBody(body, fn, decl, { src }) {
    const dyn = dynamicApisIn(body, (n, max) => src.slice(n, max));
    const cache = cacheCallsIn(body, (n, max) => src.slice(n, max));
    if (cache.life) decl.cacheLife = cache.life;
    if (cache.tags.length) decl.cacheTags = cache.tags;
    if (cache.invalidates.length) decl.invalidates = cache.invalidates;
    // a page reading `searchParams` renders per request
    if (fn?.params[0] && /\bsearchParams\b/.test(src.slice(fn.params[0], 400))) dyn.push("searchParams");
    if (dyn.length) decl.dynamicApis = [...new Set(dyn)];
  },
};

type Slice = (n: N, max?: number) => string;

/**
 * `export const config = { matcher: "/a/:path*" | ["/a", { source, has, missing }] }` → the
 * matchers as written. String literals only: anything computed is left out.
 */
function matcherOf(decl: N): MiddlewareMatcher[] | undefined {
  if (decl?.type !== "VariableDeclaration") return undefined;
  const d = decl.declarations.find((x: N) => x.id?.name === "config");
  const init = unwrap(d?.init);
  if (init?.type !== "ObjectExpression") return undefined;
  const prop = init.properties.find((p: N) => p.type === "Property" && memberName(p.key) === "matcher");
  if (!prop) return [];
  const str = (n: N) => (n?.type === "Literal" && typeof n.value === "string" ? n.value : undefined);
  const conditions = (n: N): string[] | undefined => {
    if (n?.type !== "ArrayExpression") return undefined;
    const out = n.elements
      .filter((e: N) => e?.type === "ObjectExpression")
      .map((e: N) => {
        const get = (k: string) => str(e.properties.find((p: N) => memberName(p.key) === k)?.value);
        const value = get("value");
        return [get("type"), get("key")].filter(Boolean).join(" ") + (value ? `=${value}` : "");
      });
    return out.length ? out : undefined;
  };
  const entry = (e: N): MiddlewareMatcher | undefined => {
    const s = str(e);
    if (s) return { source: s };
    if (e?.type !== "ObjectExpression") return undefined;
    const get = (k: string) => e.properties.find((p: N) => p.type === "Property" && memberName(p.key) === k)?.value;
    const source = str(get("source"));
    if (!source) return undefined;
    return { source, has: conditions(get("has")), missing: conditions(get("missing")) };
  };
  const v = unwrap(prop.value);
  const list = v?.type === "ArrayExpression" ? v.elements.map(entry) : [entry(v)];
  return list.filter((x: MiddlewareMatcher | undefined): x is MiddlewareMatcher => !!x);
}

/** `export const dynamic = "force-dynamic"`, `export const revalidate = 60 | 0 | false`, `export const instant = false`. */
function segmentConfigOf(decl: N): { dynamic?: string; revalidate?: number | false; instant?: boolean } | undefined {
  if (decl?.type !== "VariableDeclaration") return undefined;
  const out: { dynamic?: string; revalidate?: number | false; instant?: boolean } = {};
  for (const d of decl.declarations) {
    const v = unwrap(d.init);
    if (d.id?.name === "dynamic" && v?.type === "Literal" && typeof v.value === "string") out.dynamic = v.value;
    if (d.id?.name === "revalidate" && v?.type === "Literal" && (typeof v.value === "number" || v.value === false)) out.revalidate = v.value;
    if (d.id?.name === "instant" && v?.type === "Literal" && typeof v.value === "boolean") out.instant = v.value;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * Request-time APIs called in a body: `cookies()`, `headers()`, `draftMode()`, `connection()`,
 * `noStore()` / `unstable_noStore()`, `fetch(…, { cache: "no-store" })` or `{ next: { revalidate: 0 } }`.
 */
const DYNAMIC_CALLS = new Set(["cookies", "headers", "draftMode", "connection", "noStore", "unstable_noStore"]);
function dynamicApisIn(root: N, slice: Slice): string[] {
  const found: string[] = [];
  walk(root, (n) => {
    if (n.type !== "CallExpression") return;
    const callee = unwrap(n.callee);
    if (callee?.type === "Identifier" && DYNAMIC_CALLS.has(callee.name)) found.push(`${callee.name}()`);
    else if (callee?.type === "Identifier" && callee.name === "fetch") {
      const opts = unwrap(n.arguments?.[1]);
      const text = opts ? slice(opts, 300) : "";
      if (/cache:\s*["']no-store["']/.test(text) || /revalidate:\s*0\b/.test(text)) found.push("fetch (no-store)");
      // any uncached fetch is request-time data under Cache Components
      else found.push("fetch()");
    }
  });
  return found;
}

/** cacheLife("hours" | { … }), cacheTag("a", "b") and revalidateTag / updateTag("x") calls in a body. */
function cacheCallsIn(root: N, slice: Slice) {
  let life: string | undefined;
  const tags: string[] = [];
  const invalidates: { via: "revalidateTag" | "updateTag"; tag: string }[] = [];
  walk(root, (n) => {
    if (n.type !== "CallExpression") return;
    const callee = unwrap(n.callee);
    const name = (callee?.type === "Identifier" ? callee.name : undefined)?.replace(/^unstable_/, "");
    const strs = (n.arguments ?? []).map((a: N) => unwrap(a)).filter((a: N) => a?.type === "Literal" && typeof a.value === "string").map((a: N) => a.value as string);
    if (name === "cacheLife" && n.arguments?.[0]) life = strs[0] ?? slice(n.arguments[0], 120);
    else if (name === "cacheTag") tags.push(...strs);
    else if (name === "revalidateTag" || name === "expireTag") strs.slice(0, 1).forEach((tag: string) => invalidates.push({ via: "revalidateTag", tag }));
    else if (name === "updateTag") strs.slice(0, 1).forEach((tag: string) => invalidates.push({ via: "updateTag", tag }));
  });
  return { life, tags: [...new Set(tags)], invalidates };
}
