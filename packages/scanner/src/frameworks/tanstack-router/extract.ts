import type { FileExtract } from "../../extract/types.ts";
import { type N, unwrap } from "../../extract/util.ts";
import type { ExtractHooks } from "../extract.ts";

/** TanStack Router in a file: `export const Route = createFileRoute('/a')({ component })` is the file's route, not a declaration. */
export const tanstackRouterExtract: ExtractHooks = {
  id: "tanstack-router",
  moduleVar(name, init, out) {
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
    if (n === "createFileRoute" || n === "createLazyFileRoute") {
      const a = unwrap(outer.arguments?.[0]);
      id = a?.type === "Literal" && typeof a.value === "string" ? a.value : a?.type === "TemplateLiteral" && !a.expressions?.length ? a.quasis?.[0]?.value?.cooked : undefined;
      lazy = n === "createLazyFileRoute";
      if (id === undefined) return undefined;
    } else if (n === "createRootRouteWithContext") root = true;
    else return undefined;
    opts = unwrap(init.arguments?.[0]);
  } else if (nameOf(init) === "createRootRoute") {
    root = true;
    opts = unwrap(init.arguments?.[0]);
  } else return undefined;
  const components: NonNullable<FileExtract["fileRoute"]>["components"] = {};
  let wrapper: string | undefined;
  if (opts?.type === "ObjectExpression")
    for (const p of opts.properties ?? []) {
      if (p.type !== "Property") continue;
      const key = (p.key?.name ?? p.key?.value) as (typeof ROUTE_ROLES)[number];
      if (!ROUTE_ROLES.includes(key)) continue;
      const v = unwrap(p.value);
      if (v?.type === "Identifier") components[key] = v.name;
      // a higher-order component: `withViewHeader(WikiView, …)` — WikiView is the page, withViewHeader around it
      else if (v?.type === "CallExpression" && unwrap(v.callee)?.type === "Identifier") {
        const inner = (v.arguments ?? []).map(unwrap).find((a: N) => a?.type === "Identifier" && /^[A-Z]/.test(a.name));
        if (inner) components[key] = inner.name;
        if (key === "component") wrapper = unwrap(v.callee).name;
      }
    }
  return { id: root ? "__root__" : id!, root, lazy, components, wrapper };
}

