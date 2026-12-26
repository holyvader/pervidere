import type { CodeRef, CodeRoute, CodeRouteItem, FileExtract } from "../../extract/types.ts";
import { containsJsx, isFunction, memberName, type N, type SourceText, unwrap, walk } from "../../extract/util.ts";
import type { ExtractHooks } from "../extract.ts";

/**
 * Routes written in code, read as written (`FileExtract.codeRoutes`): React Router as a library
 * (`createBrowserRouter([…])`, `useRoutes([…])`, `<Routes>`, v5's `<Switch>`) and wouter (`<Route>`).
 * The graph (index.ts) links the names, the lists kept in other files and the nesting.
 */
export const codeRoutesExtract: ExtractHooks = {
  id: "code-routes",
  navigation(n, add, pathOf) {
    if (n.type === "JSXOpeningElement") {
      const tag = n.name?.type === "JSXIdentifier" ? n.name.name : undefined;
      if (tag === "Navigate" || tag === "Redirect") add("redirect", pathOf(valueOf(attrOf(n, "to"))));
    } else if (n.type === "CallExpression") {
      const callee = unwrap(n.callee);
      // Vue Router's `router.push({ name: "user" })`, `this.$router.push("/x")`
      const m = callee?.type === "MemberExpression" ? memberName(callee.property) : undefined;
      const to = unwrap(n.arguments?.[0]);
      if ((m === "push" || m === "replace") && /^\$?router$/i.test(nameIn(callee.object) ?? "")) {
        const p = to?.type === "ObjectExpression" ? to.properties.find((q: N) => /^(name|path)$/.test(memberName(q.key) ?? "")) : undefined;
        if (p && memberName(p.key) === "name") {
          const name = unwrap(p.value);
          if (name?.type === "Literal" && typeof name.value === "string") add("push", `name:${name.value}`);
        } else add("push", pathOf(p ? p.value : to));
      }
      // v5's `history.push("/x")`, wouter's `setLocation("/x")`
      const method = callee?.type === "MemberExpression" ? memberName(callee.property) : undefined;
      if ((method === "push" || method === "replace") && nameIn(callee.object) === "history") add("push", pathOf(n.arguments?.[0]));
      else if (callee?.type === "Identifier" && callee.name === "setLocation") add("push", pathOf(n.arguments?.[0]));
    }
  },
  program(program, out, { src }) {
    const router = routerOf(out);
    // (most files have no routes: a word or two of their text says so, without a walk)
    if (!router && !/\b(?:path|index)\s*:/.test(src.text)) return;
    const reader = new RouteReader(src, router ?? "react-router");
    for (const st of program.body) {
      const d = st.type === "ExportNamedDeclaration" ? st.declaration : st;
      if (d?.type === "VariableDeclaration") for (const x of d.declarations) if (x.id?.type === "Identifier" && isFunction(unwrap(x.init)) && unwrap(unwrap(x.init).body)?.type === "ImportExpression") reader.later.set(x.id.name, unwrap(x.init));
    }
    const lists = moduleLists(program, reader);
    const used = router ? routersIn(program, reader, lists) : [];
    if (used.length || Object.keys(lists).length) out.codeRoutes = { used, ...(Object.keys(lists).length ? { lists } : {}) };
  },
};

type Router = "react-router" | "wouter" | "angular" | "vue-router" | "solid-router";
const SOLID_MODULE = /^(@solidjs\/router|solid-app-router)$/;
const VUE_MODULE = /^vue-router(\/|$)/;
const ANGULAR_MODULE = /^@angular\/router$/;
const ROUTER_MODULE = /^react-router(-dom)?(\/|$)/;
const WOUTER_MODULE = /^wouter(-preact)?(\/|$)/;

function routerOf(out: FileExtract): Router | undefined {
  for (const i of out.imports) {
    // (a list may name only its type: `RouteRecordRaw[]`; that's no router of its own)
    if (i.type === "type-only") continue;
    if (ROUTER_MODULE.test(i.specifier)) return "react-router";
    if (WOUTER_MODULE.test(i.specifier)) return "wouter";
    if (ANGULAR_MODULE.test(i.specifier)) return "angular";
    if (VUE_MODULE.test(i.specifier)) return "vue-router";
    if (SOLID_MODULE.test(i.specifier)) return "solid-router";
  }
  return undefined;
}

const attrOf = (el: N, name: string): N | undefined => el.attributes?.find((a: N) => a.type === "JSXAttribute" && a.name?.name === name);
const valueOf = (a: N | undefined): N | undefined => (a?.value?.type === "JSXExpressionContainer" ? unwrap(a.value.expression) : a?.value);
const nameIn = (e: N): string | undefined => {
  const x = unwrap(e);
  return x?.type === "Identifier" ? x.name : x?.type === "MemberExpression" ? memberName(x.property) : undefined;
};
const tagOf = (el: N): CodeRef | undefined => {
  const n = el?.openingElement?.name;
  if (n?.type === "JSXIdentifier") return { local: n.name };
  if (n?.type === "JSXMemberExpression" && n.object?.type === "JSXIdentifier") return { local: n.object.name, member: n.property.name };
  return undefined;
};
const isComponentTag = (t: CodeRef | undefined): t is CodeRef => !!t && (!!t.member || /^[A-Z]/.test(t.local));
/** An element's children without the blank text between them. */
const kidsOf = (el: N): N[] => (el?.children ?? []).filter((c: N) => !(c.type === "JSXText" && !c.value.trim()) && !(c.type === "JSXExpressionContainer" && c.expression?.type === "JSXEmptyExpression"));

const refOf = (e: N): CodeRef | undefined => {
  const x = unwrap(e);
  if (x?.type === "Identifier" && x.name !== "undefined") return { local: x.name };
  // `Scenes.Home.Component`: what a loader keeps its component under
  if (x?.type === "MemberExpression" && memberName(x.property) === "Component" && unwrap(x.object)?.type === "MemberExpression") return refOf(x.object);
  if (x?.type === "MemberExpression" && !x.computed && unwrap(x.object)?.type === "Identifier") return { local: unwrap(x.object).name, member: memberName(x.property) };
  return undefined;
};

class RouteReader {
  constructor(
    readonly src: SourceText,
    readonly router: Router,
  ) {}
  /** Constants that import a component when it's needed: `const Users = () => import("./Users.vue")`. */
  readonly later = new Map<string, N>();

  /** A path as written: its literal parts, `{name}` for a constant's. */
  private text(e: N): string | undefined {
    const x = unwrap(e);
    if (x?.type === "Literal" && typeof x.value === "string") return x.value;
    if (x?.type === "TemplateLiteral") return x.quasis.map((q: N, i: number) => (q.value?.cooked ?? "") + (i < x.expressions.length ? (this.text(x.expressions[i]) ?? "[…]") : "")).join("");
    if (x?.type === "BinaryExpression" && x.operator === "+") return (this.text(x.left) ?? "[…]") + (this.text(x.right) ?? "[…]");
    const chain = (n: N): string | undefined => {
      const y = unwrap(n);
      if (y?.type === "Identifier") return y.name;
      if (y?.type !== "MemberExpression" || y.computed) return undefined;
      const o = chain(y.object);
      return o && `${o}.${memberName(y.property)}`;
    };
    const name = chain(x?.type === "CallExpression" ? x.callee : x);
    return name && `{${name}}`;
  }

  /** The components an element is made of, from the outermost: `<Auth><Users /></Auth>` → Auth, Users. */
  chain(e: N, depth = 0): CodeRef[] {
    const x = unwrap(e);
    if (!x || depth > 12) return [];
    if (isFunction(x)) {
      if (x.body?.type !== "BlockStatement") return this.chain(x.body, depth + 1);
      const ret = x.body.body.findLast((s: N) => s.type === "ReturnStatement");
      return ret ? this.chain(ret.argument, depth + 1) : [];
    }
    if (x.type === "LogicalExpression") return this.chain(x.right, depth + 1);
    if (x.type === "ConditionalExpression") {
      const a = this.chain(x.consequent, depth + 1);
      return a.length ? a : this.chain(x.alternate, depth + 1);
    }
    if (x.type === "JSXExpressionContainer") return this.chain(x.expression, depth + 1);
    if (x.type !== "JSXElement" && x.type !== "JSXFragment") return [];
    const tag = tagOf(x);
    const kids = kidsOf(x);
    const inner = kids.length === 1 ? this.chain(kids[0], depth + 1) : [];
    return isComponentTag(tag) ? [tag, ...inner] : inner;
  }

  /** `component: Users`, `component={withAuth(Users)}`: a component by its name, a higher-order one around it first. */
  component(e: N): CodeRef[] {
    const x = unwrap(e);
    const ref = refOf(x);
    if (ref) return [ref];
    if (x?.type === "CallExpression") {
      const inner = (x.arguments ?? []).map((a: N) => this.component(a)).find((c: CodeRef[]) => c.length && /^[A-Z]/.test(c.at(-1)!.member ?? c.at(-1)!.local));
      const around = refOf(x.callee);
      return inner ? [...(around ? [around] : []), ...inner] : [];
    }
    return containsJsx(x) ? this.chain(x) : [];
  }

  /** Solid's `lazy(() => import("./Users"))`, written where the component goes. */
  private lazyCall(e: N): CodeRoute["lazy"] {
    const x = unwrap(e);
    return this.router === "solid-router" && x?.type === "CallExpression" && nameIn(x.callee) === "lazy" ? this.lazy(x.arguments[0]) : undefined;
  }

  private lazy(e: N): CodeRoute["lazy"] {
    let specifier: string | undefined;
    let name: string | undefined;
    const taken = new Map<string, string>();
    walk(unwrap(e), (n) => {
      if (n.type === "ImportExpression" && n.source?.type === "Literal") specifier ??= n.source.value;
      // const { Users } = await import(…)
      else if (n.type === "VariableDeclarator" && n.id?.type === "ObjectPattern") for (const p of n.id.properties) if (p.type === "Property" && p.value?.type === "Identifier") taken.set(p.value.name, memberName(p.key) ?? p.value.name);
      // `import("./x").then((m) => m.UserComponent)`
      if (n.type === "CallExpression" && unwrap(n.callee)?.type === "MemberExpression" && memberName(unwrap(n.callee).property) === "then") {
        const then = unwrap(n.arguments?.[0]);
        const body = isFunction(then) ? unwrap(then.body) : undefined;
        if (body?.type === "MemberExpression") name ??= memberName(body.property);
        else if (body?.type === "Identifier" && then.params[0]?.type === "ObjectPattern") name ??= memberName(then.params[0].properties[0]?.key);
      }
      if (n.type === "Property" && memberName(n.key) === "Component") {
        const v = unwrap(n.value);
        if (v?.type === "MemberExpression") name = memberName(v.property);
        else if (v?.type === "Identifier") name = taken.get(v.name) ?? name;
      }
    });
    return specifier ? { specifier, ...(name ? { name } : {}) } : undefined;
  }

  /** A route object: `{ path, element, children, … }`. */
  object(x: N): CodeRoute {
    const r: CodeRoute = this.src.loc(x.start) as CodeRoute;
    for (const p of x.properties) {
      if (p.type !== "Property") continue;
      const v = p.value;
      switch (memberName(p.key)) {
        case "path":
          r.path = this.text(v) ?? "[…]";
          break;
        case "index":
          if (unwrap(v)?.value === true) r.index = true;
          break;
        case "element":
          r.chain = this.chain(v);
          break;
        case "Component":
        case "component": {
          // Vue: `component: () => import("./Users.vue")`, or a constant that is one
          const fn = unwrap(v);
          const later = isFunction(fn) ? fn : fn?.type === "Identifier" ? this.later.get(fn.name) : undefined;
          const lazy = (later && this.lazy(later)) || this.lazyCall(fn);
          if (lazy) r.lazy = lazy;
          else r.chain = this.component(v);
          break;
        }
        case "components": {
          // Vue's named views: the main one
          const views = unwrap(v);
          const main = views?.type === "ObjectExpression" ? views.properties.find((q: N) => memberName(q.key) === "default")?.value : undefined;
          const lazy = isFunction(unwrap(main)) ? this.lazy(main) : undefined;
          if (lazy) r.lazy = lazy;
          else if (main) r.chain = this.component(main);
          break;
        }
        case "name":
          if (unwrap(v)?.type === "Literal" && typeof unwrap(v).value === "string") r.name = unwrap(v).value;
          break;
        case "redirect":
          if (this.router === "vue-router") r.redirect = this.text(v) ?? "[…]";
          break;
        case "beforeEnter": {
          const list = unwrap(v);
          const refs = (list?.type === "ArrayExpression" ? list.elements : [v]).flatMap((e: N) => refOf(e) ?? []);
          if (refs.length) (r.guards ??= []).push(...refs);
          break;
        }
        case "lazy":
        case "loadComponent":
          r.lazy = this.lazy(v);
          break;
        case "loadChildren":
          r.below = this.lazy(v);
          break;
        case "redirectTo":
          r.redirect = this.text(v) ?? "[…]";
          break;
        case "canActivate":
        case "canActivateChild":
        case "canMatch":
        case "canDeactivate": {
          const list = unwrap(v);
          const refs = (list?.type === "ArrayExpression" ? list.elements : []).flatMap((e: N) => refOf(unwrap(e)?.type === "CallExpression" ? unwrap(e).callee : e) ?? []);
          if (refs.length) (r.guards ??= []).push(...refs);
          break;
        }
        case "resolve": {
          const o = unwrap(v);
          const refs = (o?.type === "ObjectExpression" ? o.properties : []).flatMap((q: N) => refOf(unwrap(q.value)?.type === "CallExpression" ? unwrap(q.value).callee : q.value) ?? []);
          if (refs.length) r.resolvers = refs;
          break;
        }
        case "errorElement":
          r.error = this.chain(v).at(-1);
          break;
        case "ErrorBoundary":
          r.error = refOf(v);
          break;
        case "hydrateFallbackElement":
          r.loading = this.chain(v).at(-1);
          break;
        case "HydrateFallback":
          r.loading = refOf(v);
          break;
        case "preload":
        case "load":
        case "loader":
        case "action": {
          if (/^(pre)?load$/.test(memberName(p.key)!) && this.router !== "solid-router") break;
          // `loader: usersLoader`, `loader: usersLoader(queryClient)`
          const y = unwrap(v);
          const ref = refOf(y?.type === "CallExpression" ? y.callee : y);
          if (ref) r[memberName(p.key) === "action" ? "action" : "loader"] = ref;
          break;
        }
        case "children":
          r.children = this.list(v);
      }
    }
    return strip(r);
  }

  /** A list of routes: an array, its spreads and names, `createRoutesFromElements(<Route>…)`. */
  list(e: N, depth = 0): CodeRouteItem[] {
    const x = unwrap(e);
    if (!x || depth > 20) return [];
    if (x.type === "ArrayExpression") return x.elements.flatMap((el: N) => (el ? this.list(el.type === "SpreadElement" ? el.argument : el, depth + 1) : []));
    if (x.type === "ObjectExpression") return [this.object(x)];
    if (x.type === "Identifier") return [{ ref: x.name }];
    if (x.type === "LogicalExpression") return this.list(x.right, depth + 1);
    if (x.type === "ConditionalExpression") return [...this.list(x.consequent, depth + 1), ...this.list(x.alternate, depth + 1)];
    if (x.type === "CallExpression") {
      const callee = unwrap(x.callee);
      if (/^createRoutesFrom(Elements|Children)$/.test(nameIn(callee) ?? "")) return this.jsx(x.arguments?.[0], false);
      // `routes.map(…)`, `[…].filter(Boolean)`
      if (callee?.type === "MemberExpression" && /^(map|filter|concat)$/.test(memberName(callee.property) ?? "")) return this.list(callee.object, depth + 1);
    }
    return [];
  }

  /** The routes among JSX: `<Route>`s, a component of the project's that is one (`<PrivateRoute path>`), through fragments and conditions. `first`: only the first that matches shows (`<Switch>`). */
  jsx(e: N, first: boolean, depth = 0): CodeRouteItem[] {
    const x = unwrap(e);
    if (!x || depth > 20) return [];
    if (x.type === "JSXExpressionContainer") return this.jsx(x.expression, first, depth + 1);
    if (x.type === "LogicalExpression") return this.jsx(x.right, first, depth + 1);
    if (x.type === "ConditionalExpression") return [...this.jsx(x.consequent, first, depth + 1), ...this.jsx(x.alternate, first, depth + 1)];
    if (x.type === "ArrayExpression") return x.elements.flatMap((el: N) => this.jsx(el, first, depth + 1));
    if (x.type === "CallExpression") {
      // `{routes.map((r) => <Route path={r.path} element={r.element} />)}`: the list's own
      const callee = unwrap(x.callee);
      const list = callee?.type === "MemberExpression" && memberName(callee.property) === "map" ? refOf(callee.object) : undefined;
      return list && !list.member ? [{ ref: list.local }] : [];
    }
    if (x.type === "JSXFragment") return kidsOf(x).flatMap((k) => this.jsx(k, first, depth + 1));
    if (x.type !== "JSXElement") return [];
    const tag = tagOf(x);
    const name = tag?.member ?? tag?.local ?? "";
    if (/Route$/.test(name)) return this.element(x, name, first);
    return kidsOf(x).flatMap((k) => this.jsx(k, first, depth + 1));
  }

  /** `<Route path element>…</Route>`. */
  element(x: N, name: string, first: boolean): CodeRoute[] {
    const open = x.openingElement;
    const r = this.src.loc(x.start) as CodeRoute;
    const attr = (n: string) => valueOf(attrOf(open, n));
    if (attrOf(open, "index")) r.index = true;
    // (v5: without `exact` it holds every path below its own)
    if (first && this.router === "react-router" && !attrOf(open, "exact")) r.open = true;
    const kids = kidsOf(x);
    const nested = ((this.router === "react-router" || this.router === "solid-router") && !first) || attrOf(open, "nest") ? kids.flatMap((k) => this.jsx(k, first)) : [];
    const element = attr("element");
    const component = attr("component") ?? attr("Component");
    const render = attr("render");
    if (element) r.chain = this.chain(element);
    else if (component && this.lazyCall(component)) r.lazy = this.lazyCall(component);
    else if (component) r.chain = this.component(component);
    else if (render) r.chain = this.chain(render);
    else if (!nested.length) {
      const inside = kids.map((k) => this.chain(k)).filter((c) => c.length);
      if (inside.length === 1) r.chain = inside[0];
    }
    // the project's own kind of route holds the page (`<PrivateRoute path component>`)
    if (name !== "Route" && r.chain?.length) r.chain.unshift(tagOf(x)!);
    if (nested.length) r.children = nested;
    const lazy = attr("lazy");
    if (lazy) r.lazy = this.lazy(lazy);
    const error = attr("errorElement");
    if (error) r.error = this.chain(error).at(-1);
    for (const k of ["loader", "action"] as const) {
      const ref = refOf(attr(k));
      if (ref) r[k] = ref;
    }
    if (this.router === "solid-router") r.loader = refOf(attr("preload") ?? attr("load"));
    const path = attr("path");
    const y = unwrap(path);
    // v5: `path={["/a", "/b"]}` is a route each
    if (y?.type === "ArrayExpression") return y.elements.map((el: N) => strip({ ...r, path: this.text(el) ?? "[…]" }));
    if (path) r.path = this.text(path) ?? "[…]";
    // (`<Switch>` and wouter: one without a path takes what's left)
    else if (first && !r.index) r.path = "*";
    return [strip(r)];
  }
}

function strip(r: CodeRoute): CodeRoute {
  for (const k of Object.keys(r) as (keyof CodeRoute)[]) if (r[k] === undefined || (k === "chain" && !r.chain?.length)) delete r[k];
  return r;
}

const ROUTE_KEY = /^(components|redirect|element|component|Component|lazy|children|loader|errorElement|loadComponent|loadChildren|redirectTo)$/;
/** An object that reads as a route: where it is and what it shows. */
const routeLike = (x: N): boolean => {
  if (x?.type !== "ObjectExpression") return false;
  const keys = x.properties.map((p: N) => (p.type === "Property" ? memberName(p.key) : undefined));
  return keys.some((k: string) => k === "path" || k === "index" || k === "children") && keys.some((k: string) => k && ROUTE_KEY.test(k));
};
const listLike = (e: N): boolean => {
  const x = unwrap(e);
  return x?.type === "ArrayExpression" ? x.elements.some((el: N) => routeLike(unwrap(el)) || (el?.type === "SpreadElement" && listLike(el.argument))) : routeLike(x);
};

function moduleLists(program: N, reader: RouteReader): Record<string, CodeRouteItem[]> {
  const lists: Record<string, CodeRouteItem[]> = {};
  const isElements = (e: N) => /^createRoutesFrom(Elements|Children)$/.test(nameIn(unwrap(unwrap(e)?.callee)) ?? "");
  for (const st of program.body) {
    const decl = st.type === "ExportNamedDeclaration" ? st.declaration : st;
    if (decl?.type === "VariableDeclaration") {
      for (const d of decl.declarations) if (d.id?.type === "Identifier" && d.init && (listLike(d.init) || isElements(d.init) || spreads(d.init))) lists[d.id.name] = reader.list(d.init);
    } else if (st.type === "ExportDefaultDeclaration" && (listLike(st.declaration) || spreads(st.declaration))) lists.default = reader.list(st.declaration);
  }
  return lists;
}
/** `[...adminRoutes, ...userRoutes]`: routes by their names. */
const spreads = (e: N): boolean => {
  const x = unwrap(e);
  return x?.type === "ArrayExpression" && x.elements.length > 0 && x.elements.every((el: N) => /routes?$/i.test(nameIn(el?.type === "SpreadElement" ? el.argument : el) ?? ""));
};

/** `createBrowserRouter`, also under a wrapper's name (`sentryCreateBrowserRouter`). */
const CREATE_ROUTER = /[cC]reate\w*(Browser|Hash|Memory)Router$/;

/** Every place the file hands a router its routes. */
function routersIn(program: N, reader: RouteReader, lists: Record<string, CodeRouteItem[]>) {
  const used: NonNullable<FileExtract["codeRoutes"]>["used"] = [];
  // lists kept in a function (`const routes = […]; return useRoutes(routes)`)
  const local = new Map<string, N>();
  const inlined = (items: CodeRouteItem[], depth = 0): CodeRouteItem[] =>
    items.flatMap((i): CodeRouteItem[] => {
      if (!("ref" in i)) return [i.children ? { ...i, children: inlined(i.children, depth) } : i];
      const init = Object.hasOwn(lists, i.ref) || depth > 6 ? undefined : local.get(i.ref);
      return init ? inlined(reader.list(init), depth + 1) : [i];
    });
  for (const st of program.body) {
    if (st.type === "ImportDeclaration") continue;
    const decl = st.type === "ExportNamedDeclaration" ? st.declaration : st.type === "ExportDefaultDeclaration" ? st.declaration : st;
    const holders: { name?: string; node: N }[] = decl?.type === "VariableDeclaration" ? decl.declarations.map((d: N) => ({ name: d.id?.name, node: d })) : [{ name: decl?.id?.name ?? (st.type === "ExportDefaultDeclaration" ? "default" : undefined), node: decl }];
    for (const { name, node } of holders) {
      const add = (routes: CodeRouteItem[], owned: boolean) => {
        const items = inlined(routes);
        if (items.length) used.push({ router: reader.router, ...(owned ? { in: name ?? "" } : {}), routes: items });
      };
      walk(node, (n, anc) => {
        if (n.type === "VariableDeclarator" && n.id?.type === "Identifier" && n.init && anc.length && listLike(n.init)) local.set(n.id.name, n.init);
        // `createRouter({ routes })`, `new VueRouter({ routes })`
        if (/^(vue|solid)-router$/.test(reader.router) && ((n.type === "CallExpression" && nameIn(n.callee) === "createRouter") || (n.type === "NewExpression" && /Router$/.test(nameIn(n.callee) ?? "")))) {
          const routes = unwrap(n.arguments?.[0])?.properties?.find((p: N) => memberName(p.key) === "routes")?.value;
          if (routes) add(reader.list(routes), false);
          return false;
        }
        if (n.type === "CallExpression") {
          const callee = nameIn(n.callee) ?? "";
          if (reader.router === "react-router" && CREATE_ROUTER.test(callee) && n.arguments?.length) {
            add(reader.list(n.arguments[0]), false);
            return false;
          }
          // `provideRouter(routes)`, `RouterModule.forRoot(routes)`, `forChild(routes)`
          if (reader.router === "angular" && /^(provideRouter|forRoot|forChild)$/.test(callee) && n.arguments?.length) {
            add(reader.list(n.arguments[0]), callee === "forChild");
            return false;
          }
          if (callee === "useRoutes" && reader.router === "react-router") {
            add(reader.list(n.arguments?.[0]), true);
            return false;
          }
        }
        if (n.type !== "JSXElement") return;
        const tag = tagOf(n);
        const tagName = tag?.member ?? tag?.local;
        // Solid's `<Router root={App}>`: its routes, inside what's around them all
        if (reader.router === "solid-router" && /^(Hash|Memory|Static)?Router$/.test(tagName ?? "")) {
          const given = valueOf(attrOf(n.openingElement, "routes"));
          const found = [...(given ? reader.list(given) : []), ...kidsOf(n).flatMap((k) => (k.type === "JSXExpressionContainer" && /^(Identifier|ArrayExpression)$/.test(unwrap(k.expression)?.type) ? reader.list(k.expression) : reader.jsx(k, false)))];
          const root = valueOf(attrOf(n.openingElement, "root"));
          const chain = root ? reader.component(root) : [];
          if (!found.length) return;
          const l = reader.src.loc(n.start);
          add(chain.length ? [{ line: l.line, col: l.col, chain, children: found }] : found, false);
          return false;
        }
        if (reader.router === "solid-router" && tagName !== "Routes") return;
        if (tagName === "Routes" || tagName === "Switch") {
          // (a UI library's `<Switch />` holds no routes)
          const found = kidsOf(n).flatMap((k) => reader.jsx(k, tagName === "Switch"));
          if (!found.length) return;
          add(found, true);
          return false;
        }
        // on its own: v5 and wouter
        if (tagName === "Route" && (attrOf(n.openingElement, "path") || attrOf(n.openingElement, "component"))) {
          add(reader.element(n, "Route", true), true);
          return false;
        }
      });
    }
  }
  return used;
}
