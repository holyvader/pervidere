import type { Condition, GraphNode, JsxNode, NodeId } from "@pervidere/schema";
import type { DeclExtract, FileExtract, RawJsxNode, TemplateExtract } from "../../extract/types.ts";
import { addCodeRoutes } from "../code-routes/index.ts";
import type { FrameworkAdapter, GraphContext } from "../types.ts";

/**
 * Angular: components and directives with their templates (`templateUrl` files or inline), linked by
 * their selectors; what a template calls; the router's routes (code-routes/). Services and pipes are
 * classes as any others: `inject(Foo)` and constructor parameters are read by the core.
 * Always active: a template is wherever a component names one (a monorepo's package too).
 */
export const angularAdapter: FrameworkAdapter<{ declared: boolean }> = {
  id: "angular",
  name: "Angular",
  version: 1,
  // (an app in a monorepo often leaves its dependencies to the root)
  detect: (p) => ({ declared: !!p.deps["@angular/core"] || (!p.deps.react && !!p.above["@angular/core"]) }),
  listed: (f) => f.declared,
  label: (f) => (f.declared ? "angular" : undefined),
  graph: (ctx) => {
    const links = addTemplates(ctx);
    addCodeRoutes(ctx, "angular", links);
  },
};

const ROUTER = "@angular/router";
/** What Angular runs by itself while a component shows; the rest of its methods run when something calls them. */
const LIFECYCLE = /^(constructor|ng(OnInit|OnChanges|DoCheck|AfterContentInit|AfterContentChecked|AfterViewInit|AfterViewChecked))$/;

interface Selector {
  tag?: string;
  attrs: { name: string; value?: string }[];
  classes: string[];
  not: Selector[];
}

/** `app-user, button[appSave]:not([disabled])` as its alternatives. */
export function parseSelector(text: string): Selector[] {
  const out: Selector[] = [];
  for (const one of text.split(/,(?![^([]*[)\]])/)) {
    const s: Selector = { attrs: [], classes: [], not: [] };
    const rest = one.trim().replace(/:not\(([^)]*)\)/g, (_, inner: string) => (s.not.push(...parseSelector(inner)), ""));
    for (const m of rest.matchAll(/\[\s*([^\]=\s]+)\s*(?:=\s*["']?([^\]"']*)["']?)?\s*\]|\.([\w-]+)|([\w-]+)/g)) {
      if (m[1]) s.attrs.push({ name: m[1].replace(/\\/g, ""), ...(m[2] ? { value: m[2] } : {}) });
      else if (m[3]) s.classes.push(m[3]);
      else if (m[4]) s.tag = m[4];
    }
    if (s.tag || s.attrs.length || s.classes.length) out.push(s);
  }
  return out;
}

const textValue = (v: string | undefined) => (v?.startsWith('"') ? v.slice(1, -1) : undefined);
export function selects(s: Selector, el: Pick<RawJsxNode, "tag" | "props">): boolean {
  if (s.tag && s.tag !== "*" && s.tag !== el.tag) return false;
  for (const a of s.attrs) {
    const p = el.props.find((x) => x.name === a.name);
    if (!p || (a.value !== undefined && textValue(p.value) !== a.value)) return false;
  }
  if (s.classes.length) {
    const own = textValue(el.props.find((p) => p.name === "class")?.value)?.split(/\s+/) ?? [];
    if (!s.classes.every((c) => own.includes(c))) return false;
  }
  return !s.not.some((n) => selects(n, el));
}

interface Selected {
  id: NodeId;
  f: FileExtract;
  directive: boolean;
  s: Selector;
}

function addTemplates(ctx: GraphContext): Map<NodeId, { via: "link"; href: string }[]> {
  const { files, nodes, declId, rel, addEdge, moduleId } = ctx;
  const byTag = new Map<string, Selected[]>();
  const byAttr = new Map<string, Selected[]>();
  const byClass: Selected[] = [];
  const pipes = new Map<string, NodeId>();
  const own: { f: FileExtract; d: DeclExtract; id: NodeId }[] = [];
  const modules = new Map<NodeId, NodeId[]>();
  for (const f of files.values())
    for (const d of f.decls) {
      const a = d.angular;
      if (!a) continue;
      const id = declId(f.absPath, d.local);
      if (a.type === "component" || a.type === "directive") {
        own.push({ f, d, id });
        for (const s of parseSelector(a.selector ?? "")) {
          const it: Selected = { id, f, directive: a.type === "directive", s };
          const [into, key] = s.tag ? [byTag, s.tag] : [byAttr, s.attrs[0]?.name];
          if (key) (into.get(key) ?? into.set(key, []).get(key)!).push(it);
          else byClass.push(it);
        }
      } else if (a.type === "pipe" && a.selector) pipes.set(a.selector, id);
      else if (a.type === "module" && a.bootstrap) modules.set(id, a.bootstrap.flatMap((n) => ctx.resolveRef(f, n)?.id ?? []));
    }
  const links = new Map<NodeId, { via: "link"; href: string }[]>();
  if (!own.length) return links;

  // `bootstrapModule(AppModule)`: the file renders what the module starts
  for (const e of [...ctx.edges]) {
    const started = e.kind === "invokes" && nodes[e.from]?.kind === "module" ? modules.get(e.to) : undefined;
    for (const id of started ?? []) addEdge({ from: e.from, to: id, kind: "renders" });
  }

  /** The project's components and directives on an element; of several with one selector, the one its file knows or the nearest. */
  const matching = (el: Pick<RawJsxNode, "tag" | "props">, f: FileExtract): Selected[] => {
    const found = [...(byTag.get(el.tag) ?? []), ...el.props.flatMap((p) => byAttr.get(p.name) ?? []), ...byClass].filter((x) => selects(x.s, el));
    const seen = new Map<NodeId, Selected>();
    for (const x of found) seen.set(x.id, x);
    const list = [...seen.values()];
    const components = list.filter((x) => !x.directive);
    if (components.length > 1) {
      const known = (x: Selected) => (f.imports.some((i) => i.resolved?.kind === "local" && i.resolved.path === x.f.absPath) ? 1e6 : 0) + common(x.f.absPath, f.absPath);
      const best = components.reduce((a, b) => (known(b) > known(a) ? b : a));
      return [best, ...list.filter((x) => x.directive)];
    }
    return [...components, ...list.filter((x) => x.directive)];
  };

  for (const { f, d, id } of own) {
    const node = nodes[id]!;
    const a = d.angular!;
    const html = a.templateUrl ? f.imports.find((i) => i.specifier === a.templateUrl && i.template)?.resolved : undefined;
    const from = html?.kind === "local" ? files.get(html.path) : undefined;
    const t: TemplateExtract | undefined = a.template ?? from?.template;
    const file = from ? rel(from.absPath) : undefined;
    const loads = new Set<string>();
    if (t) {
      const own = (el: RawJsxNode, above: Condition[]): JsxNode[] => {
        const kids = (list: RawJsxNode[], conds: Condition[]) => list.flatMap((c) => own(c, conds));
        const bare = (list: Condition[]) => list.map((c) => ({ kind: c.kind, expr: c.expr }));
        const here = [...above, ...bare(el.conditions)];
        if (el.tag.startsWith("*")) {
          const dir = matching(el, f).find((x) => x.directive);
          if (!dir) {
            // a library's: the element itself, on its condition
            const c: Condition = { kind: "if", expr: `${el.tag}${el.props[0]?.value ? `="${el.props[0].value}"` : ""}`, at: el.loc };
            return kids(el.children, [...here, ...bare([c])]).map((k) => ({ ...k, conditions: [...el.conditions, c, ...k.conditions] }));
          }
          addEdge({ from: id, to: dir.id, kind: "renders", ...(here.length ? { conditions: here } : {}) });
          return [{ tag: el.tag, native: false, targetId: dir.id, props: el.props, conditions: el.conditions, loc: el.loc, ...(file ? { file } : {}), children: kids(el.children, here) }];
        }
        const on = el.slot ? [] : matching(el, f);
        for (const x of on) addEdge({ from: id, to: x.id, kind: "renders", ...(here.length ? { conditions: here } : {}) });
        // (a directive that is a tag of its own, `bit-hint`, is that element)
        let targetId = (on.find((x) => !x.directive) ?? on.find((x) => x.s.tag === el.tag))?.id;
        if (!targetId && el.tag === "router-outlet") {
          targetId = `ext:${ROUTER}`;
          nodes[targetId] ??= { id: targetId, kind: "external", name: ROUTER, filePath: ROUTER };
          addEdge({ from: id, to: targetId, kind: "renders", specifiers: ["RouterOutlet"], ...(here.length ? { conditions: here } : {}) });
        }
        return [{ tag: el.tag, native: (el.native || el.tag === "ng-container") && !targetId, ...(targetId ? { targetId } : {}), props: el.props, conditions: el.conditions, loc: el.loc, ...(file ? { file } : {}), children: kids(el.children, here), ...(el.slot ? { slot: el.slot } : {}) }];
      };
      const tree = t.tree.flatMap((el) => own(el, []));
      if (tree.length) node.renderTree = tree;
      if (t.links?.length) links.set(id, t.links.map((href) => ({ via: "link", href })));

      // what it calls: a service's method through a field, a method of its own, a pipe
      for (const u of t.uses) {
        const [member] = u.members;
        if (!member) {
          if (!u.event) loads.add(u.root);
          continue;
        }
        const cls = u.call && u.members.length === 1 && Object.hasOwn(a.fields, u.root) ? a.fields[u.root] : undefined;
        const target = cls ? ctx.resolveRef(f, cls)?.id : undefined;
        const owner = target && ctx.methodOwner(target, member);
        if (!owner) continue;
        addEdge({ from: id, to: owner, kind: "invokes", line: u.line, col: u.col, calls: [{ member, line: u.line, col: u.col, ...(from ? { file: moduleId(from.absPath) } : {}), ...(u.event ? { event: true as const } : {}) }], ...(u.event ? { event: true as const } : {}) });
      }
      for (const name of t.pipes ?? []) if (pipes.has(name)) addEdge({ from: id, to: pipes.get(name)!, kind: "invokes", specifiers: [name] });
    }
    timing(ctx, node, loads);
  }
  return links;
}

/** How much of two paths is the same folder. */
function common(a: string, b: string): number {
  const [x, y] = [a.split("/"), b.split("/")];
  let i = 0;
  while (i < x.length && x[i] === y[i]) i++;
  return i;
}

/**
 * Which of a component's calls run while it shows: those in its lifecycle methods, fields and getters,
 * in the methods its template reads (`loads`), and in the methods these call. The rest wait for an event.
 */
function timing(ctx: GraphContext, node: GraphNode, loads: Set<string>) {
  const run = new Set([...loads, ...(node.functions ?? []).map((f) => f.name).filter((n) => LIFECYCLE.test(n))]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const c of node.selfCalls ?? [])
      if (c.member && c.in && run.has(c.in) && !run.has(c.member)) {
        run.add(c.member);
        grew = true;
      }
  }
  for (const c of node.selfCalls ?? []) if (c.in && run.has(c.in)) delete c.event;
  for (const e of ctx.edgesFrom(node.id)) {
    if (!e.calls) continue;
    for (const c of e.calls) if (c.in && run.has(c.in)) delete c.event;
    if (e.event && e.calls.some((c) => !c.event)) delete e.event;
  }
  if (!node.apiCalls?.some((c) => c.event)) return;
  const at = (line: number) => node.functions?.find((f) => f.endLine && f.loc.line <= line && line <= f.endLine)?.name;
  node.apiCalls = node.apiCalls.map((c) => {
    const name = c.event && at(c.line);
    if (!name || !run.has(name)) return c;
    const { event: _, ...rest } = c;
    return rest;
  });
}
