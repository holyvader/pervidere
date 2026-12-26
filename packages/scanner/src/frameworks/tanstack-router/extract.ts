import type { FileExtract, TanstackCodeRoute } from "../../extract/types.ts";
import { isFunction, memberName, type N, unwrap } from "../../extract/util.ts";
import type { ExtractHooks } from "../extract.ts";

/** TanStack Router in a file: `export const Route = createFileRoute('/a')({ component })` is the file's route, not a declaration. */
export const tanstackRouterExtract: ExtractHooks = {
  id: "tanstack-router",
  moduleVar(name, init, out, { src }) {
    const code = codeRouteOf(unwrap(init), name);
    if (code) (out.tanstackRoutes ??= {})[name] = { ...code, ...src.loc(init.start) };
    if (name !== "Route") return false;
    const route = fileRouteOf(unwrap(init));
    if (!route) return false;
    out.fileRoute = route;
    return true;
  },
};


const ROUTE_ROLES = ["component", "pendingComponent", "errorComponent", "notFoundComponent"] as const;

/**
 * TanStack Router's file route from `Route`'s initializer: `createFileRoute('/a')({ component: A })`,
 * `createLazyFileRoute('/a')({…})`, `createRootRoute({…})`, `createRootRouteWithContext<T>()({…})`.
 */
function fileRouteOf(init: N): FileExtract["fileRoute"] | undefined {
  if (init?.type !== "CallExpression") return undefined;
  const nameOf = (call: N) => {
    const c = unwrap(call?.callee);
    return c?.type === "Identifier" ? c.name : undefined;
  };
  const outer = unwrap(init.callee);
  let id: string | undefined;
  let root = false;
  let lazy = false;
  let opts: N | undefined;
  if (outer?.type === "CallExpression") {
    const n = nameOf(outer);
    if (n === "createFileRoute" || n === "createLazyFileRoute" || n === "createLazyRoute") {
      const a = unwrap(outer.arguments?.[0]);
      id = a?.type === "Literal" && typeof a.value === "string" ? a.value : a?.type === "TemplateLiteral" && !a.expressions?.length ? a.quasis?.[0]?.value?.cooked : undefined;
      lazy = n !== "createFileRoute";
      if (id === undefined) return undefined;
    } else if (n === "createRootRouteWithContext") root = true;
    else return undefined;
    opts = unwrap(init.arguments?.[0]);
  } else if (nameOf(init) === "createRootRoute") {
    root = true;
    opts = unwrap(init.arguments?.[0]);
  } else return undefined;
  const { components, wrapper, lazyComponent } = componentsIn(opts);
  return { id: root ? "__root__" : id!, root, lazy, components, wrapper, ...(lazyComponent ? { lazyComponent } : {}) };
}

const calleeOf = (call: N): string | undefined => {
  const c = unwrap(call?.callee);
  return c?.type === "Identifier" ? c.name : undefined;
};
const textOf = (e: N): string | undefined => {
  const a = unwrap(e);
  return a?.type === "Literal" && typeof a.value === "string" ? a.value : a?.type === "TemplateLiteral" && !a.expressions?.length ? a.quasis?.[0]?.value?.cooked : undefined;
};

/**
 * A route written in code: `createRoute({ getParentRoute: () => rootRoute, path: "/about", component })`,
 * also with `.lazy(…)`, `.update(…)` or `.addChildren(…)` on it; a root route by any name but `Route`
 * (that one is a file route's).
 */
function codeRouteOf(init: N, name: string): Omit<TanstackCodeRoute, "line" | "col"> | undefined {
  let call = init;
  let updated: N | undefined;
  while (call?.type === "CallExpression" && unwrap(call.callee)?.type === "MemberExpression") {
    if (memberName(unwrap(call.callee).property) === "update") updated ??= unwrap(call.arguments?.[0]);
    call = unwrap(unwrap(call.callee).object);
  }
  if (call?.type !== "CallExpression") return undefined;
  const maker = calleeOf(call);
  const root = maker === "createRootRoute" || calleeOf(unwrap(call.callee)) === "createRootRouteWithContext";
  if (root ? name === "Route" : maker !== "createRoute") return undefined;
  const opts = unwrap(call.arguments?.[0]);
  if (!root && opts?.type !== "ObjectExpression") return undefined;
  const prop = (key: string) => (opts?.type === "ObjectExpression" ? opts.properties.find((p: N) => p.type === "Property" && memberName(p.key) === key)?.value : undefined);
  const first = componentsIn(opts);
  const later = componentsIn(updated);
  const components = { ...first.components, ...later.components };
  const wrapper = later.wrapper ?? first.wrapper;
  const lazy = later.lazyComponent ?? first.lazyComponent;
  const inline = !components.component && isFunction(unwrap(prop("component")));
  const common = { components, ...(lazy ? { lazy } : {}), ...(wrapper ? { wrapper } : {}), ...(inline ? { inline: true as const } : {}) };
  if (root) return { root: true, ...common };
  const above = unwrap(prop("getParentRoute"));
  const parent = isFunction(above) ? unwrap(above.body?.type === "BlockStatement" ? above.body.body.find((s: N) => s.type === "ReturnStatement")?.argument : above.body) : undefined;
  if (parent?.type !== "Identifier") return undefined;
  return { parent: parent.name, path: textOf(prop("path")), id: textOf(prop("id")), ...common };
}

/** The components a route's options name, by role, and a higher-order one around the main one. */
function componentsIn(opts: N): { components: NonNullable<FileExtract["fileRoute"]>["components"]; wrapper?: string; lazyComponent?: { specifier: string; name?: string } } {
  const components: NonNullable<FileExtract["fileRoute"]>["components"] = {};
  let wrapper: string | undefined;
  let lazyComponent: { specifier: string; name?: string } | undefined;
  if (opts?.type === "ObjectExpression")
    for (const p of opts.properties ?? []) {
      if (p.type !== "Property") continue;
      const key = (p.key?.name ?? p.key?.value) as (typeof ROUTE_ROLES)[number];
      if (!ROUTE_ROLES.includes(key)) continue;
      const v = unwrap(p.value);
      if (v?.type === "Identifier") components[key] = v.name;
      // a higher-order component: `withViewHeader(WikiView, …)` — WikiView is the page, withViewHeader around it
      else if (calleeOf(v) === "lazyRouteComponent" && key === "component") {
        const from = unwrap(unwrap(v.arguments?.[0])?.body);
        const specifier = from?.type === "ImportExpression" ? textOf(from.source) : undefined;
        if (specifier) lazyComponent = { specifier, name: textOf(v.arguments[1]) };
      } else if (v?.type === "CallExpression" && unwrap(v.callee)?.type === "Identifier") {
        const inner = (v.arguments ?? []).map(unwrap).find((a: N) => a?.type === "Identifier" && /^[A-Z]/.test(a.name));
        if (inner) components[key] = inner.name;
        if (key === "component") wrapper = unwrap(v.callee).name;
      }
    }
  return { components, wrapper, lazyComponent };
}

