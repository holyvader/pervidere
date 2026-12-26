import type { FileExtract, RouteConfigEntry } from "../../extract/types.ts";
import { memberName, type N, unwrap } from "../../extract/util.ts";
import type { ExtractHooks } from "../extract.ts";

/**
 * React Router (framework mode) and Remix in a file: the route config of `app/routes.ts` (`route`,
 * `index`, `layout`, `prefix`, `flatRoutes()`), and navigation: `<Link to>` / `<NavLink to>`,
 * `navigate("/x")`, `<Form action>`, a fetcher's `load` / `submit`.
 */
export const reactRouterExtract: ExtractHooks = {
  id: "react-router",
  program(program, out) {
    const config = routeConfigOf(program);
    if (config) out.routeConfig = config;
  },
  navigation(n, add, pathOf) {
    if (n.type === "JSXOpeningElement") {
      const tag = n.name?.type === "JSXIdentifier" ? n.name.name : n.name?.type === "JSXMemberExpression" ? n.name.property?.name : undefined;
      const attr = (name: string) => {
        const v = n.attributes?.find((a: N) => a.type === "JSXAttribute" && a.name?.name === name)?.value;
        return v?.type === "JSXExpressionContainer" ? pathOf(v.expression) : pathOf(v);
      };
      if (tag === "Link" || tag === "NavLink") add("link", attr("to"));
      else if (tag === "Form") add("fetch", attr("action"));
    } else if (n.type === "CallExpression") {
      const callee = unwrap(n.callee);
      const name = callee?.type === "MemberExpression" ? callee.property?.name : callee?.name;
      const arg = n.arguments?.[0];
      if (callee?.type === "Identifier" && (name === "navigate" || name === "goto" || name === "navigateTo")) add("push", pathOf(arg));
      else if (name === "redirectDocument") add("redirect", pathOf(arg));
      else if (callee?.type === "MemberExpression" && /fetcher/i.test(unwrap(callee.object)?.name ?? "")) {
        if (name === "load") add("fetch", pathOf(arg));
        else if (name === "submit") {
          const opts = unwrap(n.arguments?.[1]);
          const action = opts?.type === "ObjectExpression" ? opts.properties.find((p: N) => p.type === "Property" && memberName(p.key) === "action")?.value : undefined;
          add("fetch", pathOf(action));
        }
      }
    }
  },
};

const CONFIG_MODULES = new Set(["@react-router/dev/routes", "@remix-run/route-config"]);

/** The default export of a route config file, read as written (only literal strings and the helpers). */
function routeConfigOf(program: N): FileExtract["routeConfig"] | undefined {
  const helpers = new Map<string, string>();
  let flatRoutes: string | undefined;
  for (const stmt of program.body) {
    if (stmt.type !== "ImportDeclaration") continue;
    const from = stmt.source?.value;
    for (const s of stmt.specifiers ?? []) {
      if (s.type !== "ImportSpecifier") continue;
      const imported = memberName(s.imported) ?? s.local.name;
      if (CONFIG_MODULES.has(from)) helpers.set(s.local.name, imported);
      else if (from === "@react-router/fs-routes" || from === "@remix-run/fs-routes") if (imported === "flatRoutes") flatRoutes = s.local.name;
    }
  }
  if (!helpers.size && !flatRoutes) return undefined;
  const consts = new Map<string, N>();
  let root: N | undefined;
  for (const stmt of program.body) {
    if (stmt.type === "VariableDeclaration") for (const d of stmt.declarations) if (d.id?.type === "Identifier" && d.init) consts.set(d.id.name, d.init);
    if (stmt.type === "ExportDefaultDeclaration") root = stmt.declaration;
  }
  const str = (n: N): string | undefined => {
    const x = unwrap(n);
    if (x?.type === "Literal" && typeof x.value === "string") return x.value;
    if (x?.type === "TemplateLiteral" && !x.expressions?.length) return x.quasis?.[0]?.value?.cooked;
    return undefined;
  };
  const prop = (obj: N, key: string) => (obj?.type === "ObjectExpression" ? obj.properties.find((p: N) => p.type === "Property" && memberName(p.key) === key)?.value : undefined);
  const file = (n: N) => str(n)?.replace(/^\.\//, "");
  const list = (n: N, depth: number): RouteConfigEntry[] => {
    let x = unwrap(n);
    if (x?.type === "AwaitExpression") x = unwrap(x.argument);
    if (x?.type === "Identifier" && consts.has(x.name) && depth < 8) return list(consts.get(x.name), depth + 1);
    if (x?.type === "ArrayExpression") return x.elements.flatMap((e: N) => (e?.type === "SpreadElement" ? list(e.argument, depth + 1) : entry(e, depth + 1)));
    if (x?.type === "CallExpression") return entry(x, depth + 1);
    return [];
  };
  const entry = (n: N, depth: number): RouteConfigEntry[] => {
    let x = unwrap(n);
    if (x?.type === "AwaitExpression") x = unwrap(x.argument);
    if (x?.type !== "CallExpression" || depth > 30) return x?.type === "Identifier" || x?.type === "ArrayExpression" ? list(x, depth) : [];
    const callee = unwrap(x.callee);
    const name = callee?.type === "Identifier" ? callee.name : undefined;
    const args = (x.arguments ?? []).map(unwrap);
    if (name && name === flatRoutes) {
      const opts = args[0];
      const ignored = prop(opts, "ignoredRouteFiles");
      return [{ kind: "flat", rootDirectory: str(prop(opts, "rootDirectory")), ignored: ignored?.type === "ArrayExpression" ? ignored.elements.map(str).filter(Boolean) : undefined }];
    }
    const helper = name ? helpers.get(name) : undefined;
    // the last array argument holds the children; an object before it the options
    const children = (i: number) => (args[i]?.type === "ArrayExpression" || args[i]?.type === "Identifier" ? list(args[i], depth) : undefined);
    const optsAt = (i: number) => (args[i]?.type === "ObjectExpression" ? args[i] : undefined);
    if (helper === "route") {
      const f = file(args[1]);
      if (f === undefined) return [];
      const opts = optsAt(2);
      return [{ kind: "route", path: str(args[0]), file: f, id: str(prop(opts, "id")), children: children(opts ? 3 : 2) }];
    }
    if (helper === "index") {
      const f = file(args[0]);
      return f === undefined ? [] : [{ kind: "index", file: f, id: str(prop(optsAt(1), "id")) }];
    }
    if (helper === "layout") {
      const f = file(args[0]);
      if (f === undefined) return [];
      const opts = optsAt(1);
      return [{ kind: "layout", file: f, id: str(prop(opts, "id")), children: children(opts ? 2 : 1) }];
    }
    if (helper === "prefix") {
      const p = str(args[0]) ?? "";
      return (children(1) ?? []).map((c) => withPrefix(c, p));
    }
    return [];
  };
  const withPrefix = (c: RouteConfigEntry, p: string): RouteConfigEntry => {
    if (c.kind === "flat") return c;
    if (c.kind === "layout") return { ...c, children: c.children?.map((k) => withPrefix(k, p)) };
    const own = c.path ?? "";
    return { ...c, path: [p, own].filter(Boolean).join("/") };
  };
  if (!root) return undefined;
  const out = list(root, 0);
  return out.length ? out : undefined;
}
