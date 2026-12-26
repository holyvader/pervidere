import type { ChangeKind, Condition, GraphNode, JsxNode, Snapshot } from "@pervidere/schema";
import { displayName } from "../lib/displayName.ts";
import { isFiltered, type LibraryFilter } from "./packages.ts";
import type { GraphIndex } from "./relations.ts";

/**
 * The render stack (components/views/RenderStackView.tsx): one entry point's render tree as an
 * icicle. An entry is a route with a page (its layouts and templates wrap the page, root first),
 * or — an app without routes — a component nothing in the project renders. What each element
 * renders follows, and the server actions it calls as leaves. Pure: tested in test/views.test.ts.
 *
 * Where it renders is where React renders it: JSX handed to another of the project's components — as
 * `children` or a prop (`<Surface switcher={<ViewSwitch />}>`) — sits under that component, not under
 * the one that wrote it: among that component's own render, where it renders the prop (its `{switcher}`
 * slot, maybe inside another element it renders), marked `handedAs`. Library wrappers
 * (`<Stack><Foo /></Stack>`) don't take it: they'd turn every layout box into a branch.
 */
export interface StackNode {
  id: string;
  /** How its parent holds it: a layout's `{children}`, rendered (maybe conditionally), or a server action called. */
  via: "root" | "children" | "renders" | "calls";
  conditions?: Condition[];
  /** A library's element, or JSX only resolved to a file (`<SomeContext.Provider>`): the tag it's written as; the node is the package / file. */
  tag?: string;
  kids: StackNode[];
  /**
   * A component handed JSX (children, or a prop): its id in this tree. What it was handed sits where
   * it renders it among its own render (`{header}` inside its `<TopBar>`), marked `handedAs` this id;
   * whatever it never renders visibly (passed on in a way the scan can't follow) follows at the end.
   */
  uid?: number;
  /**
   * JSX handed in: the components it was handed to, as which prop, from where it was written inward
   * (`header` to AppShell, then `children` to the TopBar AppShell renders it in). Its badge is the first.
   */
  handedAs?: { uid: number; prop: string }[];
  /** Where the tree stopped at `STACK_LIMIT` elements (the deepest point; one per tree): more are under it than listed. */
  cut?: boolean;
  /** Leaves under it (1 for a leaf): its width in the icicle. */
  leaves: number;
  /**
   * Where its parent's JSX writes it (file, 1-based line and column) and the conditions down to there,
   * with their `at` (the coverage lens: did this render run, F13). None for JSX handed in or written
   * in a helper.
   */
  sites?: { file: string; line: number; col: number; conds: Condition[] }[];
}

export interface StackRoot {
  id: string;
  label: string;
  /** Routes: how the page renders (static, ppr, dynamic…). */
  rendering?: string;
}

/** Most elements one stack draws: a render DAG expands into a tree, and big apps would explode. */
export const STACK_LIMIT = 1500;

const routesOf = (s: Snapshot) => Object.values(s.nodes).filter((n) => n.kind === "route" && n.route);

/** The element that renders for a route file: the file itself (merged scan), or what it declares with that role. */
export function rendererOf(s: Snapshot, index: GraphIndex, id: string | undefined): string | undefined {
  const n = id ? s.nodes[id] : undefined;
  if (!n) return undefined;
  if (n.kind !== "module") return n.id;
  const declared = (index.out.get(n.id) ?? []).filter((e) => e.kind === "declares").map((e) => s.nodes[e.to]).filter((d): d is GraphNode => !!d && d.kind === "component");
  return (declared.find((d) => d.role) ?? declared.find((d) => d.exported) ?? declared[0])?.id;
}

/** The entry points to pick from: routes with a page, else the components nothing renders (the biggest first). */
function computeRoots(s: Snapshot, index: GraphIndex, filter: LibraryFilter): StackRoot[] {
  const pages = routesOf(s).filter((r) => r.route!.files.page && rendererOf(s, index, r.route!.files.page));
  if (pages.length) {
    const roots = pages
      .sort((a, b) => a.route!.url.localeCompare(b.route!.url) || a.id.localeCompare(b.id))
      .map((r) => ({ id: r.id, label: r.route!.url === "/" && r.route!.segment ? `/${r.route!.segment}` : r.route!.url, rendering: r.route!.next?.rendering?.mode ?? undefined }));
    // one URL served twice (an intercepting route in a slot): told apart by the slot
    const seen = new Map<string, number>();
    for (const r of roots) seen.set(r.label, (seen.get(r.label) ?? 0) + 1);
    for (const r of roots) {
      const slot = r.id.split("/").find((part) => part.startsWith("@"));
      if ((seen.get(r.label) ?? 0) > 1 && slot) r.label = `${r.label} (${slot})`;
    }
    return roots;
  }
  return componentRoots(s, index, filter);
}

/** The components nothing in the project renders (an entry file's render() call doesn't count: that's where it starts), the biggest first. */
function componentRoots(s: Snapshot, index: GraphIndex, filter: LibraryFilter): StackRoot[] {
  const rendered = new Set(s.edges.filter((e) => e.kind === "renders" && (s.nodes[e.from]?.kind === "component" || s.nodes[e.from]?.kind === "function")).map((e) => e.to));
  const roots = Object.values(s.nodes).filter((n) => n.kind === "component" && !rendered.has(n.id) && !isFiltered(n, filter) && (index.out.get(n.id) ?? []).some((e) => e.kind === "renders"));
  const size = (id: string) => (index.out.get(id) ?? []).filter((e) => e.kind === "renders").length;
  return roots.sort((a, b) => size(b.id) - size(a.id) || a.name.localeCompare(b.name)).slice(0, 40).map((n) => ({ id: n.id, label: displayName(n) }));
}

/** One entry point's stack: a route's layouts around its page, or a component, and everything under them. */
/**
 * `slots`: what a library element written as a tag holds besides — a router's `<RouterProvider />` its
 * root route, a route component's `<Outlet />` the routes under it (TanStack, `renderForest`).
 */
/** A piece of JSX handed to a component: where it was written (its own slots are its writer's props: `fills`), and the components it went through. */
interface Given {
  p: Placed;
  fills?: Fills;
  via: { uid: number; prop: string }[];
}
/** What a component was handed, by prop, while its render is read; which of them it renders somewhere. */
interface Fills {
  uid: number;
  by: Map<string, Given[]>;
  used: Set<string>;
}

interface StackOptions {
  slots?: (tag: string, libraryId: string) => StackNode[] | undefined;
}

function computeStack(s: Snapshot, index: GraphIndex, rootId: string, filter: LibraryFilter, opts: StackOptions = {}): { tree: StackNode; truncated: boolean } {
  let count = 0;
  let truncated = false;
  const placedMemo = new Map<string, Placed[]>();
  const placedIn = (id: string) => {
    let p = placedMemo.get(id);
    if (!p) placedMemo.set(id, (p = placeJsx(s, s.nodes[id]?.renderTree ?? [])));
    return p;
  };
  // the JSX the functions an element calls render (and the functions they call), not filtered out
  const helperMemo = new Map<string, { to: string; conditions?: Condition[] }[]>();
  const helperRenders = (id: string) => {
    const known = helperMemo.get(id);
    if (known) return known;
    const out: { to: string; conditions?: Condition[] }[] = [];
    const seenFns = new Set<string>();
    const visit = (from: string) => {
      for (const e of index.out.get(from) ?? []) {
        if (e.kind !== "invokes" || seenFns.has(e.to) || s.nodes[e.to]?.kind !== "function") continue;
        seenFns.add(e.to);
        for (const r of index.out.get(e.to) ?? []) {
          const to = s.nodes[r.to];
          if (r.kind === "renders" && to && !isFiltered(to, filter) && to.kind === "component") out.push({ to: r.to, conditions: r.conditions });
        }
        visit(e.to);
      }
    };
    visit(id);
    helperMemo.set(id, out);
    return out;
  };
  let uids = 0;
  /**
   * `passed`: JSX another component wrote inside this one's element (its children, its props); its
   * `{prop}` slots stand for that writer's props (`passedFills`).
   */
  const grow = (id: string, via: StackNode["via"], seen: ReadonlySet<string>, conditions?: Condition[], passed: JsxNode[] = [], tag?: string, passedFills?: Fills, handedAs?: Given["via"]): StackNode => {
    count++;
    const node: StackNode = { id, via, conditions, tag, kids: [], leaves: 1, ...(handedAs?.length ? { handedAs } : {}) };
    // what it was handed, by prop: a slot in it is the writer's own prop handed on, so what the writer
    // was handed as that prop (`<TopBar>{header}</TopBar>` hands TopBar what AppShell got as header)
    const given: Given[] = [];
    for (const p0 of placeJsx(s, passed)) {
      const prop = p0.conds.find((c) => c.kind === "prop")?.expr ?? "children";
      const conds = p0.conds.filter((c) => c.kind !== "prop");
      if (p0.jsx.slot) {
        const fill = passedFills?.by.get(p0.jsx.slot);
        if (!fill || !passedFills) continue;
        passedFills.used.add(p0.jsx.slot);
        for (const g of fill) given.push({ p: { jsx: g.p.jsx, conds: [{ kind: "prop", expr: prop }, ...conds, ...g.p.conds.filter((c) => c.kind !== "prop")] }, fills: g.fills, via: [...g.via, { uid: passedFills.uid, prop: p0.jsx.slot }] });
      } else given.push({ p: { jsx: p0.jsx, conds: [{ kind: "prop", expr: prop }, ...conds] }, fills: passedFills, via: [] });
    }
    // already on the way down: a cycle — unless it's handed JSX (a compound's part, `<AppShell.Main>`
    // inside `<AppShell>`): then only what it was handed, not its own internals again
    const again = seen.has(id);
    if (again && !given.length) return node;
    const next = new Set(seen).add(id);
    const mine = placedIn(id);
    const fills: Fills | undefined = given.length ? { uid: ++uids, by: new Map(), used: new Set() } : undefined;
    if (fills) {
      node.uid = fills.uid;
      for (const g of given) {
        const prop = g.p.conds.find((c) => c.kind === "prop")!.expr;
        (fills.by.get(prop) ?? fills.by.set(prop, []).get(prop)!).push(g);
      }
    }
    // what it writes only inside another of the project's components renders there, not here
    const direct = new Set(mine.map((p) => p.jsx.targetId));
    const handed = new Set<string>();
    const walk = (t: JsxNode[]) => t.forEach((j) => (j.targetId && handed.add(j.targetId), walk(j.children)));
    walk(s.nodes[id]?.renderTree ?? []);
    // where each kid is in its own render (source order), so what it was handed sits where it renders it
    const at = new Map<StackNode, number>();
    const add = (to: string, kind: StackNode["via"], conds?: Condition[], inner?: JsxNode[], tag?: string, innerFills?: Fills, as?: Given["via"]): StackNode | undefined => {
      if (count >= STACK_LIMIT) {
        // (only where it first stopped, the deepest point: the elements above it stop after it in turn)
        if (!truncated) node.cut = true;
        truncated = true;
        return undefined;
      }
      const kid = grow(to, kind, next, conds, inner, tag, innerFills, as);
      node.kids.push(kid);
      return kid;
    };
    // a library (one node for the package), or a file JSX only resolves to (a context's Provider, a
    // constant): one child per tag it's written as, each with its own conditions
    const byTag = (k: string | undefined) => k === "external" || k === "module";
    const addLibrary = (to: string, placed: Placed[], fallback?: Condition[], as?: Given["via"]) => {
      const byTag = new Map<string, Placed>();
      for (const p of placed) if (p.jsx.targetId === to && !byTag.has(p.jsx.tag)) byTag.set(p.jsx.tag, p);
      if (!byTag.size) return add(to, "renders", fallback, undefined, undefined, undefined, as);
      for (const [tag, p] of byTag) {
        const kid = add(to, "renders", p.conds.length ? p.conds : undefined, undefined, tag, undefined, as);
        if (!kid) return false;
        const held = opts.slots?.(tag, to);
        if (held?.length) kid.kids.push(...held);
      }
      return true;
    };
    for (const e of again ? [] : (index.out.get(id) ?? [])) {
      if (e.kind !== "renders" && e.kind !== "invokesAction") continue;
      const to = s.nodes[e.to];
      if (!to || isFiltered(to, filter)) continue;
      if (e.kind === "renders" && handed.has(e.to) && !direct.has(e.to)) continue;
      if (e.kind === "renders" && byTag(to.kind)) {
        if (!addLibrary(e.to, mine, e.conditions)) break;
        continue;
      }
      // (JSX written inside it: its slots are this component's props)
      if (!add(e.to, e.kind === "invokesAction" ? "calls" : "renders", e.conditions, innerOf(mine, e.to, s), undefined, fills)) break;
    }
    // what the functions it calls render for it (render helpers: `sections()` returning JSX), as its own
    const own = new Set(node.kids.map((k) => k.id));
    for (const h of again ? [] : helperRenders(id)) {
      if (own.has(h.to)) continue;
      own.add(h.to);
      if (!add(h.to, "renders", h.conditions)) break;
    }
    // where its JSX writes each kid (the coverage lens asks whether that render ran: F13, A30)
    const file = s.nodes[id]?.filePath;
    for (const k of node.kids) {
      const i = mine.findIndex((p) => p.jsx.targetId === k.id && (!k.tag || p.jsx.tag === k.tag));
      at.set(k, i < 0 ? Infinity : i);
      if (file && !k.handedAs && k.via === "renders") {
        const sites = mine.filter((p) => p.jsx.targetId === k.id && (!k.tag || p.jsx.tag === k.tag)).map((p) => ({ file: p.jsx.file ?? file, line: p.jsx.loc.line, col: p.jsx.loc.col, conds: p.conds }));
        if (sites.length) k.sites = sites;
      }
    }
    // what it was handed: each piece among its own render where it renders that prop, or at the end;
    // a compound's parts (`<AppShell.Header>`, `<AppShell.Main>`: one node) each by their tag
    const part = (p: Placed) => (s.nodes[p.jsx.targetId!]?.kind === "component" && p.jsx.tag.includes(".") ? p.jsx.tag : undefined);
    const keyOfPlaced = (p: Placed) => `${p.jsx.targetId}|${part(p) ?? ""}`;
    const place = (list: Given[], extra: Condition[], prop: string, pos: number) => {
      for (const key of [...new Set(list.map((g) => keyOfPlaced(g.p)))]) {
        const mineOf = list.filter((g) => keyOfPlaced(g.p) === key);
        const first = mineOf[0]!;
        const to = first.p.jsx.targetId!;
        const n = s.nodes[to];
        if (!n || isFiltered(n, filter)) continue;
        const conds = [...extra, ...first.p.conds.filter((c) => c.kind !== "prop")];
        const as = [...first.via, { uid: fills!.uid, prop }];
        const before = node.kids.length;
        if (byTag(n.kind)) {
          if (!addLibrary(to, mineOf.map((g) => ({ ...g.p, conds })), conds.length ? conds : undefined, as)) return false;
        } else {
          const inner = n.kind === "component" ? mineOf.flatMap((g) => g.p.jsx.children) : undefined;
          if (!add(to, "renders", conds.length ? conds : undefined, inner?.length ? inner : undefined, part(first.p), first.fills, as)) return false;
        }
        for (const k of node.kids.slice(before)) at.set(k, pos);
      }
      return true;
    };
    if (fills) {
      let stopped = false;
      // its own `{prop}` slots, in source order
      mine.forEach((p, i) => {
        const slot = p.jsx.slot;
        const list = slot && !again ? fills.by.get(slot) : undefined;
        if (stopped || !list || !slot) return;
        fills.used.add(slot);
        if (!place(list, p.conds.filter((c) => c.kind !== "prop"), slot, i)) stopped = true;
      });
      // (and what it hands on inside its own elements, placed by them, counts as rendered: `used`)
      for (const [prop, list] of fills.by) {
        if (stopped || fills.used.has(prop)) continue;
        if (!place(list, [], prop, Infinity)) stopped = true;
      }
      node.kids.sort((a, b) => (at.get(a) ?? Infinity) - (at.get(b) ?? Infinity));
    }
    return node;
  };
  const root = s.nodes[rootId];
  let tree: StackNode;
  if (root?.kind === "route" && root.route) {
    const page = rendererOf(s, index, root.route.files.page);
    tree = page ? grow(page, "root", new Set()) : { id: rootId, via: "root", kids: [], leaves: 1 };
    // TanStack: a higher-order component around the page (`withViewHeader(WikiView)`) holds it
    if (page && root.route.wrapper && s.nodes[root.route.wrapper]) {
      const around = grow(root.route.wrapper, "root", new Set());
      around.kids.push({ ...tree, via: "renders", conditions: [{ kind: "prop", expr: "component" }] });
      tree = around;
    }
    // the route's ancestors, root first: each layout (and template) wraps what's below it
    const chain: GraphNode[] = [];
    for (let r: GraphNode | undefined = root; r; r = parentRoute(s, index, r.id)) chain.unshift(r);
    for (const r of chain.reverse()) {
      for (const role of ["template", "layout"] as const) {
        const w = rendererOf(s, index, r.route?.files[role]);
        // (a layout that's only the router's <Outlet /> wraps nothing of its own)
        if (!w || w === page || s.nodes[w]?.kind === "external") continue;
        const wrapper = grow(w, "root", new Set());
        tree.via = "children";
        wrapper.kids.push(tree);
        tree = wrapper;
      }
    }
  } else tree = grow(rootId, "root", new Set());
  const measure = (n: StackNode): number => (n.leaves = n.kids.length ? n.kids.reduce((sum, k) => sum + measure(k), 0) : 1);
  measure(tree);
  return { tree, truncated };
}

/** An element with a target in a component's JSX, and the conditions from the top of that JSX down to it. */
interface Placed {
  jsx: JsxNode;
  conds: Condition[];
}

/**
 * The elements a piece of JSX renders itself: down through native elements and libraries, stopping at
 * the project's components — what's inside those is handed to them.
 */
function placeJsx(s: Snapshot, tree: JsxNode[], above: Condition[] = [], out: Placed[] = []): Placed[] {
  for (const j of tree) {
    const conds = [...above, ...j.conditions];
    // (and a component's `{prop}` slots: where what it was handed renders)
    if (j.targetId || j.slot) out.push({ jsx: j, conds });
    if (!(j.targetId && s.nodes[j.targetId]?.kind === "component")) placeJsx(s, j.children, conds, out);
  }
  return out;
}

/** The JSX written inside a component's elements (all of them, if it's written more than once); a library's stays with whoever wrote it. */
const innerOf = (placed: Placed[], id: string, s: Snapshot) => (s.nodes[id]?.kind !== "component" ? undefined : placed.filter((p) => p.jsx.targetId === id && p.jsx.children.length).flatMap((p) => p.jsx.children));

function parentRoute(s: Snapshot, index: GraphIndex, routeId: string): GraphNode | undefined {
  const e = (index.in.get(routeId) ?? []).find((x) => x.kind === "routeChild");
  return e ? s.nodes[e.from] : undefined;
}

/** The entry point to show first: the one with the biggest stack (of the first 60). */
export function biggestRoot(s: Snapshot, index: GraphIndex, roots: StackRoot[], filter: LibraryFilter): StackRoot | undefined {
  return cached(s, `biggest|${roots.map((r) => r.id).join(",")}`, filter, () => {
    let best: StackRoot | undefined;
    let most = -1;
    const count = (n: StackNode): number => 1 + n.kids.reduce((sum, k) => sum + count(k), 0);
    for (const r of roots.slice(0, 60)) {
      const c = count(renderStack(s, index, r.id, filter).tree);
      if (c > most) [best, most] = [r, c];
    }
    return best;
  });
}

/** What a tree row stands for in a stack: an element itself, or a file's declarations (and the file, merged). */
export function targetsOf(s: Snapshot, index: GraphIndex, id: string): Set<string> {
  const n = s.nodes[id];
  const out = new Set([id]);
  if (n?.kind === "module") for (const e of index.out.get(id) ?? []) if (e.kind === "declares") out.add(e.to);
  return out;
}

/**
 * The entry point whose stack holds what a tree row stands for: the route itself (one with a page),
 * else `preferred` when it holds it, else the first that does. Undefined: no stack holds it.
 */
export function rootHolding(s: Snapshot, index: GraphIndex, id: string, filter: LibraryFilter, preferred?: string): string | undefined {
  const roots = stackRoots(s, index, filter);
  if (roots.some((r) => r.id === id)) return id;
  const targets = targetsOf(s, index, id);
  const holds = (rootId: string) => {
    const walk = (n: StackNode): boolean => targets.has(n.id) || n.kids.some(walk);
    return walk(renderStack(s, index, rootId, filter).tree);
  };
  if (preferred && roots.some((r) => r.id === preferred) && holds(preferred)) return preferred;
  return roots.find((r) => r.id !== preferred && holds(r.id))?.id;
}

/** What a block's badges show: the project's functions, types and hooks an element uses, in that order. */
export interface StackBadge {
  id: string;
  kind: "function" | "type" | "hook";
}

const BADGE_EDGES: Record<string, StackBadge["kind"]> = { invokes: "function", usesType: "type", usesHook: "hook" };
const BADGE_ORDER: StackBadge["kind"][] = ["function", "type", "hook"];

function computeBadges(s: Snapshot, index: GraphIndex, id: string, filter: LibraryFilter): StackBadge[] {
  const seen = new Set<string>();
  const out: StackBadge[] = [];
  for (const e of index.out.get(id) ?? []) {
    const kind = BADGE_EDGES[e.kind];
    const to = s.nodes[e.to];
    // the project's own only (a library's hook or type is no element of this app), and the right kind
    if (!kind || !to || to.kind !== kind || seen.has(e.to) || isFiltered(to, filter)) continue;
    seen.add(e.to);
    out.push({ id: e.to, kind });
  }
  return out.sort((a, b) => BADGE_ORDER.indexOf(a.kind) - BADGE_ORDER.indexOf(b.kind) || (s.nodes[a.id]?.name ?? "").localeCompare(s.nodes[b.id]?.name ?? ""));
}

/** Whether the part of an entry point's stack under `path` (the block zoomed into) holds what a tree row stands for. */
export function placeHolds(s: Snapshot, index: GraphIndex, rootId: string, path: readonly number[], id: string, filter: LibraryFilter): boolean {
  let node: StackNode | undefined = renderStack(s, index, rootId, filter).tree;
  for (const i of path) node = node?.kids[i];
  if (!node) return false;
  const targets = targetsOf(s, index, id);
  const walk = (n: StackNode): boolean => targets.has(n.id) || n.kids.some(walk);
  return walk(node);
}

// ---- caches: one per snapshot (and library filter) — a place change, Back, reopening the view or a
// tree click reuses what's been worked out (the index comes with the snapshot)
const caches = new WeakMap<Snapshot, Map<string, unknown>>();
const filterKey = (f: LibraryFilter) => `${[...f.excluded].sort().join(",")}|${f.hideAll ? 1 : 0}|${f.showAssets ? 1 : 0}`;
export function cached<T>(s: Snapshot, key: string, filter: LibraryFilter, make: () => T): T {
  let m = caches.get(s);
  if (!m) caches.set(s, (m = new Map()));
  const k = `${key}|${filterKey(filter)}`;
  if (m.has(k)) return m.get(k) as T;
  const v = make();
  m.set(k, v);
  return v;
}

/** The entry points to pick from: routes with a page, else the components nothing renders (the biggest first). Cached. */
export function stackRoots(s: Snapshot, index: GraphIndex, filter: LibraryFilter): StackRoot[] {
  return cached(s, "roots", filter, () => computeRoots(s, index, filter));
}

/** One entry point's stack: a route's layouts around its page, or a component, and everything under them. Cached. */
/**
 * Every entry point's render tree, side by side (the render tree view): a route app's routes (each
 * one's layouts around its page); else the files that render the project's components without
 * declaring any (`main.tsx`, a router's route files), the ones nothing imports first; with none, the
 * components nothing renders. `rest`: the components nothing renders that none of them reach (a
 * library renders them: a `nodeTypes` map, a router's object), each with its own tree.
 */
export interface RenderForest {
  entries: StackNode[];
  rest: StackNode[];
  truncated: boolean;
  /** The entry points (and the rest) whose tree stopped at `STACK_LIMIT` elements. */
  cut: string[];
}

export function renderForest(s: Snapshot, index: GraphIndex, filter: LibraryFilter): RenderForest {
  return cached(s, "forest", filter, () => {
    let truncated = false;
    const cut: string[] = [];
    const grown = (id: string) => {
      const st = renderStack(s, index, id, filter);
      if (st.truncated) cut.push(id);
      truncated ||= st.truncated;
      return st.tree;
    };
    // routes written in code: a router object's show in its <RouterProvider />; the ones in a component's
    // JSX are in that component's tree already, so the app reads from its entry files as any other
    const inCode = Object.values(s.nodes).filter((n) => n.kind === "route" && n.loc && n.route && n.route.router !== "tanstack");
    const roots = inCode.length ? componentRoots(s, index, filter) : stackRoots(s, index, filter);
    const isRoute = (id: string) => s.nodes[id]?.kind === "route";
    let entries: StackNode[];
    const tanstack = Object.values(s.nodes).filter((n) => n.kind === "route" && n.route?.router === "tanstack");
    if (tanstack.length) return routerForest(s, index, filter, tanstack);
    const objects = inCode.filter((n) => !topOf(s, n).route?.in);
    if (objects.length) return routerForest(s, index, filter, objects);
    if (roots.some((r) => isRoute(r.id))) {
      // a route: its row, its stack under it
      entries = roots.map((r) => {
        const tree = grown(r.id);
        return { id: r.id, via: "root", kids: [{ ...tree, via: "children" }], leaves: tree.leaves };
      });
      return { entries, rest: [], truncated, cut };
    }
    const declaresComponent = (m: string) => (index.out.get(m) ?? []).some((e) => e.kind === "declares" && s.nodes[e.to]?.kind === "component");
    const files = Object.values(s.nodes)
      .filter((n) => n.kind === "module" && !declaresComponent(n.id) && (index.out.get(n.id) ?? []).some((e) => e.kind === "renders" && s.nodes[e.to]?.kind === "component" && !isFiltered(s.nodes[e.to]!, filter)))
      .map((n) => ({ id: n.id, imported: (index.in.get(n.id) ?? []).some((e) => e.kind === "imports") }))
      .sort((a, b) => Number(a.imported) - Number(b.imported) || a.id.localeCompare(b.id));
    if (!files.length) {
      const all = roots.map((r) => grown(r.id));
      return { entries: all, rest: [], truncated, cut };
    }
    entries = files.map((f) => grown(f.id));
    const reached = new Set<string>();
    const mark = (n: StackNode) => (reached.add(n.id), n.kids.forEach(mark));
    entries.forEach(mark);
    const rest = roots.filter((r) => !reached.has(r.id)).map((r) => grown(r.id));
    return { entries, rest, truncated, cut };
  });
}

/** The files a tree draws on, by what the comparison did to them. */
export type FileChanges = Record<ChangeKind, string[]>;

/** Comparing: the changed files an element's tree draws on (its own file and every one under it); none changed: undefined. */
export function treeFileChanges(s: Snapshot, top: StackNode): FileChanges | undefined {
  if (!s.diff) return undefined;
  const files = new Map<string, ChangeKind>();
  const visit = (n: StackNode) => {
    const el = s.nodes[n.id];
    const file = el?.kind === "module" ? el.id : el?.moduleId;
    if (file && !files.has(file)) {
      const c = s.diff!.nodes[file];
      if (c) files.set(file, c);
    }
    n.kids.forEach(visit);
  };
  visit(top);
  if (!files.size) return undefined;
  const by: FileChanges = { added: [], changed: [], removed: [] };
  for (const [f, c] of files) by[c].push(f);
  return by;
}

/** Where a router shows its root routes, and where a route shows the ones in it (Angular's and Vue's tags are both). */
const ROOT_TAG = /^RouterProvider$/;
const NESTED_TAG = /^(Outlet|router-outlet|RouterView|router-view)$/;
/** A library element's tag that a router fills: TanStack's (any router package's) `<RouterProvider />` and `<Outlet />`. */
const routerTag = (s: Snapshot, libraryId: string, tag: string) => (ROOT_TAG.test(tag) || NESTED_TAG.test(tag)) && /router/i.test(s.nodes[libraryId]?.name ?? "");

/** The route a route is nested in at the top (itself: nothing around it). */
function topOf(s: Snapshot, route: GraphNode): GraphNode {
  let cur = route;
  for (let i = 0; i < 40; i++) {
    const up = cur.route?.parent ? s.nodes[cur.route.parent] : undefined;
    if (!up) break;
    cur = up;
  }
  return cur;
}

/**
 * A router's app as one tree (TanStack Router, React Router's router object): the entry files (`main.tsx`) with the root route under their
 * `<RouterProvider />`, each route's row over its component (a higher-order one around it), and the
 * routes under it inside that component's `<Outlet />` — where they render — else straight under the
 * row; its pending / error / not-found components beside, badged by role. No `<RouterProvider />`
 * found: the root routes are entry points themselves. `rest` as for any app.
 */
function routerForest(s: Snapshot, index: GraphIndex, filter: LibraryFilter, routes: GraphNode[]): RenderForest {
  let truncated = false;
  const cut: string[] = [];
  const grownWith = (id: string, owner: string, slots?: StackOptions["slots"]) => {
    const st = computeStack(s, index, id, filter, { slots });
    if (st.truncated && !cut.includes(owner)) cut.push(owner);
    truncated ||= st.truncated;
    return st.tree;
  };
  const byParent = new Map<string | undefined, GraphNode[]>();
  for (const r of routes) (byParent.get(r.route!.parent) ?? byParent.set(r.route!.parent, []).get(r.route!.parent)!).push(r);
  const ROLES: [string, string][] = [["loading", "pendingComponent"], ["error", "errorComponent"], ["not-found", "notFoundComponent"]];
  const routeNode = (r: GraphNode, depth = 0): StackNode => {
    const under = depth > 40 ? [] : (byParent.get(r.id) ?? []).sort((a, b) => a.id.localeCompare(b.id)).map((c) => routeNode(c, depth + 1));
    const info = r.route!;
    const comp = info.files.layout ?? info.files.page;
    const kids: StackNode[] = [];
    let placed = false;
    if (comp && s.nodes[comp] && s.nodes[comp]!.kind !== "external") {
      const slots: StackOptions["slots"] = (tag, lib) => (!placed && NESTED_TAG.test(tag) && routerTag(s, lib, tag) ? ((placed = true), under) : undefined);
      let tree = grownWith(comp, r.id, slots);
      if (info.wrapper && s.nodes[info.wrapper]) {
        const around = grownWith(info.wrapper, r.id);
        around.kids.push({ ...tree, via: "renders", conditions: [{ kind: "prop", expr: "component" }] });
        tree = around;
      }
      kids.push(tree);
    }
    // (no <Outlet /> found: straight under the row — routes, not anyone's children)
    if (!placed) kids.push(...under.map((u) => ({ ...u, via: "renders" as const })));
    for (const [role, prop] of ROLES) {
      const id = info.files[role];
      if (id && s.nodes[id] && s.nodes[id]!.kind !== "external") kids.push({ ...grownWith(id, r.id), via: "renders", conditions: [{ kind: "prop", expr: prop }] });
    }
    return { id: r.id, via: "root", kids, leaves: 1 };
  };
  const tops = (byParent.get(undefined) ?? []).map((r) => routeNode(r));
  // the entry files (not the route files: they're the routes), the root route in their <RouterProvider />
  const routeFiles = new Set(routes.flatMap((r) => (index.out.get(r.id) ?? []).filter((e) => e.kind === "routeFile").map((e) => e.to)));
  const declaresComponent = (m: string) => (index.out.get(m) ?? []).some((e) => e.kind === "declares" && s.nodes[e.to]?.kind === "component");
  const files = Object.values(s.nodes)
    // (anything it renders counts: a main.tsx may render only the router's <RouterProvider />)
    .filter((n) => n.kind === "module" && !routeFiles.has(n.id) && !declaresComponent(n.id) && (index.out.get(n.id) ?? []).some((e) => e.kind === "renders" && s.nodes[e.to] && !isFiltered(s.nodes[e.to]!, filter)))
    .filter((n) => !(index.in.get(n.id) ?? []).some((e) => e.kind === "imports"));
  let held = false;
  const entries = files.map((f) => grownWith(f.id, f.id, (tag, lib) => (!held && (ROOT_TAG.test(tag) || (tag !== "Outlet" && NESTED_TAG.test(tag))) && routerTag(s, lib, tag) ? ((held = true), tops) : undefined)));
  if (!held) entries.push(...tops);
  const reached = new Set<string>();
  const mark = (n: StackNode) => (reached.add(n.id), n.kids.forEach(mark));
  entries.forEach(mark);
  const rest = componentRoots(s, index, filter)
    .filter((r) => !reached.has(r.id))
    .map((r) => {
      const st = renderStack(s, index, r.id, filter);
      truncated ||= st.truncated;
      return st.tree;
    });
  return { entries, rest, truncated, cut };
}

/**
 * A pinned start (the render tree's tabs): the element's tree where the app first renders it — so what
 * its call hands it is there — else (no entry point reaches it) its own render. Undefined: no such element.
 */
export function pinnedTree(s: Snapshot, index: GraphIndex, filter: LibraryFilter, id: string): StackNode | undefined {
  return cached(s, `pinned|${id}`, filter, () => {
    const f = renderForest(s, index, filter);
    const find = (n: StackNode): StackNode | undefined => (n.id === id ? n : n.kids.reduce<StackNode | undefined>((hit, k) => hit ?? find(k), undefined));
    for (const top of [...f.entries, ...f.rest]) {
      const hit = find(top);
      if (hit) return hit;
    }
    return s.nodes[id] ? renderStack(s, index, id, filter).tree : undefined;
  });
}

export function renderStack(s: Snapshot, index: GraphIndex, rootId: string, filter: LibraryFilter): { tree: StackNode; truncated: boolean } {
  return cached(s, `stack|${rootId}`, filter, () => computeStack(s, index, rootId, filter));
}

/** A block's badges (see StackBadge). Cached. */
export function badgesOf(s: Snapshot, index: GraphIndex, id: string, filter: LibraryFilter): StackBadge[] {
  return cached(s, `badges|${id}`, filter, () => computeBadges(s, index, id, filter));
}
