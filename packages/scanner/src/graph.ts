import { basename, dirname, relative } from "node:path";
import type { ApiCall, Condition, Edge, EdgeCall, EdgeKind, GraphNode, HookUsage, ImportType, JsxNode, NodeId } from "@pervidere/schema";
import type { FileExtract, RawJsxNode, Resolved } from "./extract/types.ts";
import { activeAdapters, roleOf, runGraphPasses, type GraphContext } from "./frameworks/index.ts";
import { BUILT_IN_METHOD } from "./extract/util.ts";
import { WHOLE } from "./extract/commonjs.ts";
import type { ProjectInfo } from "./project.ts";

/** A store's or a set's own methods (`useStore.getState()`): no row of their own in the call tree when the source doesn't show them. */
const STORE_METHOD = /^(getState|setState|getInitialState|subscribe|has)$/;

/**
 * Turns per-file extracts into the snapshot graph: module/decl/external nodes, and
 * imports/declares/renders/usesHook/invokes/invokesAction edges. Symbols are linked
 * syntactically: local binding → import → resolved file → export (following re-exports).
 */
export function buildGraph(files: Map<string, FileExtract>, info: ProjectInfo) {
  const adapters = activeAdapters(info).filter(({ adapter }) => adapter.decl);
  const nodes: Record<NodeId, GraphNode> = {};
  const edges: Edge[] = [];
  const edgeIndex = new Map<string, Edge>();
  const relCache = new Map<string, string>();
  const rel = (p: string) => {
    let r = relCache.get(p);
    if (r === undefined) {
      r = p.startsWith(info.rootDir + "/") ? p.slice(info.rootDir.length + 1) : relative(info.rootDir, p) || basename(p);
      relCache.set(p, r);
    }
    return r;
  };
  const moduleId = (p: string) => rel(p);
  const declId = (p: string, local: string) => `${rel(p)}#${local}`;

  // ---- nodes ---------------------------------------------------------------------------------
  for (const f of files.values()) {
    const id = moduleId(f.absPath);
    nodes[id] = {
      id,
      kind: "module",
      name: basename(f.absPath),
      filePath: rel(f.absPath),
      absPath: f.absPath,
      loc: { line: 1, col: 1 },
      hash: f.hash,
      lines: f.lines,
      role: roleOf(f.absPath, info),
      directives: f.directives.length ? f.directives : undefined,
    };
    const exportNamesByLocal = new Map<string, string[]>();
    for (const e of f.exports) {
      if (!e.local) continue;
      let local = e.local;
      for (let i = 0; i < 5 && Object.hasOwn(f.aliases, local); i++) local = f.aliases[local]!;
      const list = exportNamesByLocal.get(local) ?? [];
      list.push(e.exported);
      exportNamesByLocal.set(local, list);
    }
    // `TestComponent/index.tsx`'s default export is `TestComponent (default)`, not `index (default)`
    const stem = basename(f.absPath).replace(/\.[^.]+$/, "");
    const fileBase = stem === "index" && dirname(f.absPath) !== info.rootDir ? basename(dirname(f.absPath)) : stem;
    for (const d of f.decls) {
      const did = declId(f.absPath, d.local);
      const exportNames = exportNamesByLocal.get(d.local);
      nodes[did] = {
        id: did,
        kind: d.kind,
        name: d.local === "default" ? `${fileBase} (default)` : d.local,
        filePath: rel(f.absPath),
        absPath: f.absPath,
        loc: d.loc,
        endLine: d.endLine,
        hash: d.hash,
        moduleId: id,
        exported: !!exportNames,
        exportNames,
        isAsync: d.isAsync || undefined,
        directives: d.directives.length ? d.directives : undefined,
        role: exportNames?.includes("default") ? nodes[id]!.role : undefined,
        props: d.props,
        signature: d.kind === "type" ? undefined : { params: d.params, returnType: d.returnType, returnWritten: d.returnWritten, returnHash: d.returnHash },
        typeText: d.typeText,
        typeKind: d.typeKind,
        typeParams: d.typeParams,
        extends: d.extends,
        functions: d.functions.length ? d.functions.map(({ pos: _pos, ...fn }) => fn) : undefined,
        apiCalls: d.apiCalls,
        queries: d.queries,
        invalidatesQueries: d.invalidatesQueries,
      };
      for (const { adapter, features } of adapters) adapter.decl!(nodes[did]!, d, f, features);
    }
  }

  /**
   * The node an import points at. Only packages (node_modules, Node built-ins) are external; the
   * project's own non-source files (assets) and files that don't exist (missing) are file nodes in
   * the project tree, flagged so the viewer can say what they are.
   */
  const external = (r: Resolved): NodeId => {
    if (r.kind === "local") return moduleId(r.path);
    if (r.kind === "asset" || r.kind === "missing") {
      const id = moduleId(r.path);
      nodes[id] ??= {
        id,
        kind: "module",
        name: basename(r.path),
        filePath: rel(r.path),
        absPath: r.kind === "asset" ? r.path : undefined,
        ...(r.kind === "asset" ? { asset: true } : { missing: true, specifier: r.specifier }),
      };
      return id;
    }
    const id = `ext:${r.specifier}`;
    nodes[id] ??= { id, kind: "external", name: r.specifier, filePath: r.specifier };
    return id;
  };

  const autoImports = new Map(activeAdapters(info).flatMap(({ adapter, features }) => [...(adapter.autoImports?.(files, features) ?? [])]));

  // ---- symbol resolution --------------------------------------------------------------------
  const exportMemo = new Map<string, NodeId | undefined>();

  /** Resolve export `name` of file `path` to a node id. */
  function resolveExport(path: string, name: string, depth = 0): NodeId | undefined {
    const key = `${path}\0${name}`;
    if (exportMemo.has(key)) return exportMemo.get(key);
    exportMemo.set(key, undefined); // cycle guard
    const f = files.get(path);
    let result: NodeId | undefined;
    if (!f) result = undefined;
    else if (name === "*") result = moduleId(path);
    else if (depth < 20) {
      const direct = indexOf(f).exports.get(name);
      // a re-exported import may be type-only (`import type { X }; export type { X }`)
      if (direct?.local) result = resolveLocal(f, direct.local, depth + 1, true)?.id;
      else if (direct && direct.from !== undefined) {
        const imp = f.imports[direct.from]!;
        result = imp.resolved ? resolveTarget(imp.resolved, direct.imported ?? name, depth + 1) : undefined;
      } else if (name !== "default") {
        // `export * from './a'; export * from './b'`: the one that exports it (resolveExport alone
        // never says "not here": it falls back to the file, so the first one used to win every name)
        for (const e of f.exports) {
          if (e.exported !== "*" || e.from === undefined) continue;
          const r = f.imports[e.from]!.resolved;
          if (r?.kind === "local" && exportsName(r.path, name)) {
            result = resolveExport(r.path, name, depth + 1);
            break;
          }
        }
      }
      result ??= moduleId(path);
    }
    exportMemo.set(key, result);
    return result;
  }

  /**
   * Whether a call that resolved to a file is a use of something it exports that isn't a
   * declaration (`export const dayjsUtc = dayjs.utc`): a named import of another project file. A
   * namespace member that isn't found, or the file itself, isn't.
   */
  function usesExportOf(t: LocalTarget, target: GraphNode, from: NodeId): boolean {
    return !!t.importedName && !t.nsPath && target.id !== from && !target.asset && !target.missing;
  }

  /** Whether a file exports `name`: itself, or through its own `export *`. */
  function exportsName(path: string, name: string, seen = new Set<string>()): boolean {
    if (seen.has(path)) return false;
    seen.add(path);
    const f = files.get(path);
    if (!f) return false;
    if (indexOf(f).exports.has(name)) return true;
    return f.exports.some((e) => {
      if (e.exported !== "*" || e.from === undefined) return false;
      const r = f.imports[e.from]!.resolved;
      return r?.kind === "local" && exportsName(r.path, name, seen);
    });
  }

  function resolveTarget(r: Resolved, imported: string, depth: number): NodeId | undefined {
    if (r.kind === "local") return resolveExport(r.path, imported, depth);
    return external(r);
  }

  interface LocalTarget {
    id: NodeId;
    /** For namespace imports: the file, so members can be resolved. */
    nsPath?: string;
    importedName?: string;
  }

  interface FileIndex {
    decls: Set<string>;
    imports: Map<string, { resolved: Resolved; imported: string; whole?: true }>;
    /** `import type { X }`: only types can come from these, so only type references resolve through them. */
    typeImports: Map<string, { resolved: Resolved; imported: string }>;
    exports: Map<string, FileExtract["exports"][number]>;
  }
  const indexes = new Map<string, FileIndex>();
  const indexOf = (f: FileExtract): FileIndex => {
    let ix = indexes.get(f.absPath);
    if (!ix) {
      ix = { decls: new Set(f.decls.map((d) => d.local)), imports: new Map(), typeImports: new Map(), exports: new Map() };
      for (const imp of f.imports) {
        if (!imp.resolved) continue;
        const into = imp.type === "type-only" ? ix.typeImports : ix.imports;
        for (const n of imp.names) {
          if (into.has(n.local)) continue;
          // `const x = require("./x")`: its default export (`module.exports = …`), or else its names
          const whole = n.imported === WHOLE;
          const g = whole && imp.resolved.kind === "local" ? files.get(imp.resolved.path) : undefined;
          into.set(n.local, { resolved: imp.resolved, imported: whole ? (!g || g.exports.some((e) => e.exported === "default") ? "default" : "*") : n.imported, ...(whole ? { whole } : {}) });
        }
      }
      for (const e of f.exports) if (!ix.exports.has(e.exported)) ix.exports.set(e.exported, e);
      indexes.set(f.absPath, ix);
    }
    return ix;
  };

  /** `types`: a type reference, which may also come through `import type` (values can't). */
  function resolveLocal(f: FileExtract, local: string, depth = 0, types = false): LocalTarget | undefined {
    for (let i = 0; i < 5 && Object.hasOwn(f.aliases, local); i++) local = f.aliases[local]!;
    const ix = indexOf(f);
    if (ix.decls.has(local)) return { id: declId(f.absPath, local) };
    const imp = ix.imports.get(local) ?? (types ? ix.typeImports.get(local) : undefined);
    if (!imp) {
      const auto = autoImports.get(local);
      const id = auto && auto.path !== f.absPath && depth < 5 ? resolveExport(auto.path, auto.name, depth + 1) : undefined;
      return id ? { id, importedName: auto!.name } : undefined;
    }
    if (imp.imported === "*" && imp.resolved.kind === "local") return { id: moduleId(imp.resolved.path), nsPath: imp.resolved.path };
    const id = resolveTarget(imp.resolved, imp.imported, depth);
    return id ? { id, importedName: imp.imported } : undefined;
  }

  function resolveRef(f: FileExtract, local: string, member?: string): LocalTarget | undefined {
    const whole = member ? indexOf(f).imports.get(local) : undefined;
    if (whole?.whole && whole.resolved.kind === "local" && exportsName(whole.resolved.path, member!)) return { id: resolveExport(whole.resolved.path, member!)!, importedName: member };
    const t = resolveLocal(f, local);
    // (`exports.users = require("./users")`: a file by a name of another's)
    if (t && !t.nsPath && member && t.importedName && nodes[t.id]?.kind === "module" && nodes[t.id]!.absPath && exportsName(nodes[t.id]!.absPath!, member)) return { id: resolveExport(nodes[t.id]!.absPath!, member)!, importedName: member };
    if (t?.nsPath && member) {
      const id = resolveExport(t.nsPath, member);
      return id ? { id, importedName: member } : t;
    }
    if (t && member && nodes[t.id]?.kind === "external") return { ...t, importedName: `${local}.${member}` };
    return t;
  }

  /**
   * A URL with its constants filled in (`{API_URL}/x`, `{ENDPOINTS.ONGOING}`): the file's own string
   * constants and ones imported from other project files (FileExtract.consts). What isn't one stays `{name}`.
   */
  function resolveText(f: FileExtract, text: string, depth = 0): string {
    if (depth > 4 || !text.includes("{")) return text;
    return text.replace(/\{([A-Za-z_$][\w$]*)((?:\.[\w$]+)*)\}/g, (all, head: string, rest: string) => constOf(f, head, rest, depth) ?? all);
  }
  function constOf(f: FileExtract, head: string, rest: string, depth: number): string | undefined {
    if (depth > 4) return undefined;
    const key = head + rest;
    if (f.consts && Object.hasOwn(f.consts, key)) return resolveText(f, f.consts[key]!, depth + 1);
    const imp = indexOf(f).imports.get(head);
    const g = imp?.resolved.kind === "local" ? files.get(imp.resolved.path) : undefined;
    if (!imp || !g) return undefined;
    if (imp.imported !== "*") return exportedConst(g, imp.imported, rest, depth + 1);
    const [name, ...more] = rest.slice(1).split(".");
    return name ? exportedConst(g, name, more.map((m) => `.${m}`).join(""), depth + 1) : undefined;
  }
  function exportedConst(g: FileExtract, name: string, rest: string, depth: number): string | undefined {
    if (depth > 4) return undefined;
    const e = indexOf(g).exports.get(name);
    if (e?.local) return constOf(g, e.local, rest, depth + 1);
    const r = e?.from !== undefined ? g.imports[e.from]?.resolved : undefined;
    const h = r?.kind === "local" ? files.get(r.path) : undefined;
    return h ? exportedConst(h, e!.imported ?? name, rest, depth + 1) : undefined;
  }

  /** A class's base class (`extends`), when it's the project's own. */
  const baseOf = (f: FileExtract, d: FileExtract["decls"][number]): GraphNode | undefined => {
    if (!d.superClass) return undefined;
    const t = resolveLocal(f, d.superClass);
    const n = t && nodes[t.id];
    return n?.kind === "function" ? n : undefined;
  };
  const bases = new Map<NodeId, NodeId>();
  for (const f of files.values()) for (const d of f.decls) {
    const b = baseOf(f, d);
    if (b) bases.set(declId(f.absPath, d.local), b.id);
  }
  /** The class (it or a base class) that has method `member`. */
  const ownerOf = (id: NodeId, member: string): GraphNode | undefined => {
    let cur: NodeId | undefined = id;
    for (let i = 0; cur && i < 6; i++, cur = bases.get(cur)) if (nodes[cur]?.functions?.some((fn) => fn.name === member)) return nodes[cur];
    return undefined;
  };

  /** Where a name is written: its file and local name there, through imports and re-exports (`ns`: a whole file, `import * as X` / `export * as X`). */
  function originOf(f: FileExtract, local: string, depth = 0): { f: FileExtract; local: string; ns?: true } | undefined {
    if (depth > 20) return undefined;
    const imp = indexOf(f).imports.get(local);
    if (!imp) return { f, local };
    return imp.resolved.kind === "local" ? exportOrigin(imp.resolved.path, imp.imported, depth + 1) : undefined;
  }
  function exportOrigin(path: string, name: string, depth: number): ReturnType<typeof originOf> {
    const g = files.get(path);
    if (!g || depth > 20) return undefined;
    if (name === "*") return { f: g, local: "*", ns: true };
    const e = indexOf(g).exports.get(name);
    if (e?.local) return originOf(g, e.local, depth + 1);
    const from = e?.from !== undefined ? g.imports[e.from]?.resolved : undefined;
    if (from) return from.kind === "local" ? exportOrigin(from.path, e!.imported ?? name, depth + 1) : undefined;
    for (const x of g.exports) {
      const r = x.exported === "*" && x.from !== undefined ? g.imports[x.from]?.resolved : undefined;
      if (r?.kind === "local" && exportsName(r.path, name)) return exportOrigin(r.path, name, depth + 1);
    }
    return undefined;
  }
  /** `originOf` of a name or of a member of it (`ns.router`, `{ router }`). */
  function placeOf(f: FileExtract, local: string, member?: string): ReturnType<typeof originOf> {
    const imp = member ? indexOf(f).imports.get(local) : undefined;
    if (imp?.whole && imp.resolved.kind === "local" && exportsName(imp.resolved.path, member!)) return exportOrigin(imp.resolved.path, member!, 1);
    const o = originOf(f, local);
    if (!o || !member) return o;
    if (o.ns) return exportOrigin(o.f.absPath, member, 1);
    const members = o.f.members && Object.hasOwn(o.f.members, o.local) ? o.f.members[o.local]! : undefined;
    return members && Object.hasOwn(members, member) ? originOf(o.f, members[member]!) : undefined;
  }
  /**
   * `PaymentService.getStatus()` where the service isn't a class or object of functions as such: its
   * member is another function (`{ getStatus }`), a file's (`export * as PaymentService`), or its class
   * is inside the call that makes it (`withLog(new Impl())`, `Impl.getInstance()`, `createService()`).
   */
  function throughMember(f: FileExtract, local: string, member: string, depth = 0): { id: NodeId; member?: string } | undefined {
    const o = depth < 5 ? originOf(f, local) : undefined;
    if (!o) return undefined;
    if (o.ns) {
      const id = resolveExport(o.f.absPath, member);
      return id && id !== moduleId(o.f.absPath) ? { id } : undefined;
    }
    const own = <T,>(r: Record<string, T> | undefined, key: string): T | undefined => (r && Object.hasOwn(r, key) ? r[key] : undefined);
    const name = own(own(o.f.members, o.local), member);
    const direct = name ? resolveLocal(o.f, name) : undefined;
    if (direct && nodes[direct.id]) return { id: direct.id };
    const maker = own(o.f.madeBy, o.local);
    for (const w of [...(own(o.f.wraps, o.local) ?? []), ...(maker ? [maker] : [])]) {
      const t = resolveLocal(o.f, w);
      const owner = t && nodes[t.id]?.kind === "function" ? ownerOf(t.id, member) : undefined;
      if (owner) return { id: owner.id, member };
      const inner = w !== o.local ? throughMember(o.f, w, member, depth + 1) : undefined;
      if (inner) return inner;
    }
    return undefined;
  }

  const addEdge = (e: Edge, mergeKey = `${e.kind}\0${e.from}\0${e.to}\0${e.importType ?? ""}`) => {
    if (e.from === e.to) return;
    const existing = edgeIndex.get(mergeKey);
    if (!existing) {
      edgeIndex.set(mergeKey, e);
      edges.push(e);
      return;
    }
    if (e.specifiers) existing.specifiers = [...new Set([...(existing.specifiers ?? []), ...e.specifiers])];
    // a callee called on load somewhere counts as on load
    if (existing.event && !e.event) delete existing.event;
    if (e.calls) {
      const calls = (existing.calls ??= []);
      for (const c of e.calls) if (!calls.some((x) => x.member === c.member && x.in === c.in && x.args?.join() === c.args?.join() && JSON.stringify(givenAt.get(x)) === JSON.stringify(givenAt.get(c)))) calls.push(c);
    }
    if (e.kind === "renders") {
      existing.variants ??= [existing.conditions ?? []];
      existing.variants.push(e.conditions ?? []);
    }
  };

  // what a container puts in a class's place (`{ provide: Users, useClass: SqlUsers }`): the class or the token → what's used
  const provided = new Map<string, Set<NodeId>>();
  for (const f of files.values())
    for (const p of f.provides ?? []) {
      const use = resolveLocal(f, p.use)?.id;
      const key = p.token !== undefined ? `"${p.token}"` : p.ref && (resolveLocal(f, p.ref, 0, true)?.id ?? p.ref);
      if (!use || !key || use === key || nodes[use]?.kind !== "function") continue;
      for (const k of new Set([key, ...(p.ref ? [p.ref] : [])])) (provided.get(k) ?? provided.set(k, new Set()).get(k)!).add(use);
    }
  const declOf = new Map<NodeId, { f: FileExtract; d: FileExtract["decls"][number] }>();
  for (const f of files.values()) for (const d of f.decls) if (d.fields || d.superClass) declOf.set(declId(f.absPath, d.local), { f, d });
  /** The class a field is, in the class or in one it extends (`this.users`, declared in BaseService). */
  const fieldOf = (id: NodeId, field: string): LocalTarget | undefined => {
    for (let cur: NodeId | undefined = id, i = 0; cur && i < 6; i++, cur = bases.get(cur)) {
      const x = declOf.get(cur);
      const cls = x?.d.fields && Object.hasOwn(x.d.fields, field) ? x.d.fields[field] : undefined;
      if (cls) return resolveLocal(x!.f, cls);
    }
    return undefined;
  };

  /** What each call hands over that may be part of a request (RawRef.given); settled once every call is known (fillRequests). */
  const givenAt = new Map<EdgeCall, NonNullable<FileExtract["decls"][number]["calls"][number]["given"]>>();
  /** Calls kept only for what they hand over: gone again when nothing of it ends in a request. */
  const forced = new Set<EdgeCall>();
  const handed: { call: EdgeCall; from: NodeId; to: NodeId; f: FileExtract }[] = [];

  // ---- edges ---------------------------------------------------------------------------------
  for (const f of files.values()) {
    const mid = moduleId(f.absPath);
    for (const imp of f.imports) {
      if (!imp.resolved) continue;
      const to = external(imp.resolved);
      addEdge({
        from: mid,
        to,
        kind: "imports",
        importType: imp.type as ImportType,
        specifiers: imp.names.length
          ? imp.names.map((n) => (n.imported === n.local ? n.imported : n.imported === "*" ? `* as ${n.local}` : `${n.imported} as ${n.local}`))
          : undefined,
      });
    }
    // Module-level code invoking declarations (e.g. `export default withAuth(Page)`, `const store = createStore()`).
    for (const c of f.moduleCalls ?? []) {
      const t = resolveRef(f, c.local, c.member);
      const target = t && nodes[t.id];
      if (!target || target.kind === "external" || (target.kind === "module" && !usesExportOf(t, target, mid))) continue;
      // a component called or passed (`createRoot(…).render(App)`, `withAuth(Page)`) is rendered
      addEdge({ from: mid, to: target.id, kind: target.kind === "component" ? "renders" : target.kind === "serverAction" ? "invokesAction" : "invokes" });
    }
    for (const r of f.moduleRenders ?? []) {
      const t = resolveRef(f, r.local, r.member);
      if (t) addEdge({ from: mid, to: t.id, kind: "renders", conditions: r.conditions?.length ? r.conditions : undefined });
    }
    if (f.moduleTree) nodes[mid]!.renderTree = f.moduleTree.map((n) => linkJsx(f, n));

    for (const d of f.decls) {
      const did = declId(f.absPath, d.local);
      const node = nodes[did]!;
      addEdge({ from: mid, to: did, kind: "declares" });
      // type references: link the names to their declarations (through imports), as usesType relations
      if (d.typeRefs?.length) {
        const refs: Record<string, NodeId> = {};
        for (const name of d.typeRefs) {
          const t = resolveLocal(f, name, 0, true);
          if (!t || !nodes[t.id]) continue;
          refs[name] = t.id;
          if (nodes[t.id]!.kind === "type") addEdge({ from: did, to: t.id, kind: "usesType" });
        }
        if (Object.keys(refs).length) node.typeRefs = refs;
      }

      // hooks
      const hooksUsed: HookUsage[] = [];
      for (const h of d.hooks) {
        // a hook on a constant a library's function made (`route.useParams()`, route = getRouteApi(…)): that library's
        const made = !h.member ? undefined : f.madeBy?.[h.local];
        const maker = made ? resolveRef(f, made) : undefined;
        const t = resolveRef(f, h.local, h.member) ?? (maker && nodes[maker.id]?.kind === "external" ? maker : undefined);
        hooksUsed.push({
          hook: h.hook,
          targetId: t?.id,
          args: h.args,
          assignedTo: h.assignedTo,
          returnType: h.returnType,
          loc: h.loc,
        });
        if (t) addEdge({ from: did, to: t.id, kind: "usesHook", specifiers: [h.member ?? t.importedName ?? h.local], line: h.loc?.line, col: h.loc?.col });
      }
      if (hooksUsed.length) node.hooksUsed = hooksUsed;

      // invokes (only scanned decls; calls into libraries are visible via module imports — and listed
      // on the node, for the call tree: `libraryCalls`)
      const libraryCalls: NonNullable<GraphNode["libraryCalls"]> = [];
      if (node.apiCalls) {
        // `TripService.get(id)` read as an HTTP client's get: a class of the project with that method is a call, not an API call
        const projectMethod = (a: ApiCall) => {
          if (a.via !== "http" || !a.client) return false;
          // (`this.articles.delete(slug)`: a service of the project's in a field)
          const t = a.client.startsWith("this.") ? fieldOf(did, a.client.slice(5)) : resolveRef(f, a.client);
          const target = t && nodes[t.id];
          return !!target && target.kind === "function" && [a.method.toLowerCase(), ...(a.method === "DELETE" ? ["del"] : [])].some((name) => ownerOf(target.id, name));
        };
        node.apiCalls = node.apiCalls.filter((a) => !projectMethod(a)).map((a) => {
          // (what the client was made with goes before every path: `axios.create({ baseURL })`)
          const client = a.base === undefined && a.client ? originOf(f, a.client) : undefined;
          const base = a.base ?? (client?.f.clients && Object.hasOwn(client.f.clients, client.local) ? client.f.clients[client.local] : undefined);
          return { ...a, path: a.path.includes("{") ? resolveText(f, a.path) : a.path, ...(base ? { base: resolveText(a.base === undefined ? client!.f : f, base) } : {}) };
        });
        if (!node.apiCalls.length) delete node.apiCalls;
      }
      const selfCalls: EdgeCall[] = [];
      for (const written of d.calls) {
        // (a copy: what's read from the file is kept between scans)
        const c = written.nested ? { ...written } : written;
        let t = c.local.startsWith("this.") ? fieldOf(did, c.local.slice(5)) : resolveRef(f, c.local, c.member);
        // `api.users.list()`: a function of an object in the object, or of one its member names
        if (c.nested) {
          const [mid, last] = c.member!.split(".") as [string, string];
          const own = t && nodes[t.id]?.kind === "function" ? ownerOf(t.id, c.member!) : undefined;
          const via = own ? undefined : throughMember(f, c.local, mid);
          const held = via && !via.member ? ownerOf(via.id, last) : undefined;
          if (!own && !held) continue;
          t = { id: (own ?? held)!.id };
          c.member = own ? c.member : last;
        }
        // an interface or an abstract class: what the container gives for it
        const field = c.via?.startsWith("this.") ? c.via.slice(5) : undefined;
        const token = field && d.injects && Object.hasOwn(d.injects, field) ? d.injects[field] : undefined;
        const impls = c.via ? [...((token && provided.get(token)) || (t && provided.get(t.id)) || (!t && provided.get(c.local)) || [])].flatMap((id) => ownerOf(id, c.member ?? "") ?? []) : [];
        if (impls.length) t = { id: impls[0]!.id };
        let target = t && nodes[t.id];
        let called = c.member;
        const args = c.args?.map((a) => resolveText(f, a));
        // a method a class inherits (`this.get(…)`, `ReservationService.get(…)` defined on BaseService): its base class's
        if (c.member && target?.kind === "function" && target.functions && !target.functions.some((fn) => fn.name === c.member)) target = ownerOf(target.id, c.member) ?? target;
        if (c.member && !c.via && c.col && (!target || (target.kind === "module" && !target.asset && !target.missing) || (target.kind === "function" && !target.functions?.some((fn) => fn.name === c.member)))) {
          const through = throughMember(f, c.local, c.member);
          if (through) {
            target = nodes[through.id];
            t = { id: through.id };
            called = through.member;
          }
        }
        if (target?.id === did) {
          // its own method calling another of its methods (`this.load()`): kept on the node, the call tree follows it
          if (called && c.line && target.functions?.some((fn) => fn.name === called)) {
            const call: EdgeCall = { member: called, in: c.in, line: c.line, ...(c.col ? { col: c.col } : {}), ...(args ? { args } : {}), ...(c.event ? { event: true as const } : {}) };
            selfCalls.push(call);
            if (c.given) (givenAt.set(call, c.given), handed.push({ call, from: did, to: did, f }));
          }
          continue;
        }
        // through an instance (`repo.find()`): only a class's method counts (an interface's isn't code)
        // (a store's hook has its actions as methods)
        if (c.via && target && target.kind !== "function" && target.kind !== "external" && !(target.kind === "hook" && target.functions?.some((fn) => fn.name === c.member && fn.endLine))) continue;
        if (t && target?.kind === "external") {
          const imported = t.importedName === "default" ? c.local : t.importedName;
          const name = c.via ? `${imported ?? c.local}.${c.member}` : (imported ?? (c.member ? `${c.local}.${c.member}` : c.local));
          if (!libraryCalls.some((l) => l.name === name && l.lib === target.id)) libraryCalls.push({ name, lib: target.id, line: c.line });
          continue;
        }
        // a constant's method the source doesn't show (made elsewhere, a file that isn't there): still a call, one that can't be followed
        if (t && target?.kind === "module" && c.col && target.id !== mid && !target.asset && !BUILT_IN_METHOD.test(c.member ?? "") && !STORE_METHOD.test(c.member ?? "")) {
          const name = c.member ? `${c.local}.${c.member}` : c.local;
          if (!libraryCalls.some((l) => l.name === name && l.lib === target!.id)) libraryCalls.push({ name, lib: target.id, line: c.line });
        }
        if (!t || !target || (target.kind === "module" && !usesExportOf(t, target, mid))) continue;
        // a component called (a helper returning JSX: `{markIconOf(x)}`) or passed as a value renders it
        const kind: EdgeKind = target.kind === "component" ? "renders" : target.kind === "serverAction" ? "invokesAction" : "invokes";
        // which method: the target's (when it has one by that name) and the caller's (in a class)
        const member = called && target.functions?.some((fn) => fn.name === called) ? called : undefined;
        const event = c.event && kind !== "renders" ? { event: true as const } : {};
        const calls = kind === "invokes" && c.line && (c.member || c.in || args || c.given) ? [{ member, in: c.in, line: c.line, ...(c.col ? { col: c.col } : {}), ...(args ? { args } : {}), ...event }] : undefined;
        if (calls && !(c.member || c.in || args)) forced.add(calls[0]!);
        if (calls && c.given) (givenAt.set(calls[0]!, c.given), handed.push({ call: calls[0]!, from: did, to: target.id, f }));
        for (const to of impls.length ? impls : [target]) if (to.id !== did) addEdge({ from: did, to: to.id, kind, line: kind === "renders" ? undefined : c.line, ...(kind !== "renders" && c.col ? { col: c.col } : {}), calls, ...event });
      }

      if (libraryCalls.length) node.libraryCalls = libraryCalls;
      if (selfCalls.length) node.selfCalls = selfCalls;

      // renders
      for (const r of d.renders) {
        const t = resolveRef(f, r.local, r.member);
        if (!t) continue;
        const conditions = r.conditions?.length ? r.conditions : undefined;
        addEdge({
          from: did,
          to: t.id,
          kind: "renders",
          conditions,
          specifiers: nodes[t.id]?.kind === "external" ? [t.importedName ?? r.local] : undefined,
        });
      }

      if (d.renderTree.length) node.renderTree = d.renderTree.map((n) => linkJsx(f, n));
    }
  }

  fillRequests();
  handedWhole();
  // what was kept only for that: calls that say no more than their edge, and the same call twice
  const settled = (calls: EdgeCall[]) => {
    const seen = new Set<string>();
    return calls.filter((c) => {
      const said = JSON.stringify([c.member, c.in, c.args, c.named]);
      if (!givenAt.has(c)) return !!seen.add(said);
      return !seen.has(said) && !!seen.add(said);
    });
  };
  for (const e of edges.values()) {
    if (!e.calls?.some((c) => givenAt.has(c))) continue;
    const calls = settled(e.calls).filter((c) => c.named || !forced.has(c));
    if (calls.length) e.calls = calls;
    else delete e.calls;
  }
  for (const n of Object.values(nodes)) if (n.selfCalls) n.selfCalls = settled(n.selfCalls);
  /**
   * A request told where it's handed over (ApiCall.through): gone when the function it's handed to is read
   * to send it (the request is then told there, with what the call names); else it stays, with the base
   * address its class is made with, when every place that makes one gives the same.
   */
  function handedWhole() {
    const named = new Map<NodeId, Set<number>>();
    const note = (from: NodeId, calls: EdgeCall[] | undefined) => {
      for (const c of calls ?? []) if (c.named && c.line) (named.get(from) ?? named.set(from, new Set()).get(from)!).add(c.line);
    };
    for (const e of edges.values()) note(e.from, e.calls);
    for (const n of Object.values(nodes)) note(n.id, n.selfCalls);
    const madeWith = new Map<NodeId, Set<string>>();
    for (const f of files.values())
      for (const d of f.decls)
        for (const [cls, base] of Object.entries(d.bases ?? {})) {
          const t = resolveRef(f, cls);
          if (t) (madeWith.get(t.id) ?? madeWith.set(t.id, new Set()).get(t.id)!).add(resolveText(f, base));
        }
    for (const n of Object.values(nodes)) {
      if (!n.apiCalls?.some((a) => a.through)) continue;
      const bases = madeWith.get(n.id);
      const base = bases?.size === 1 ? [...bases][0] : undefined;
      n.apiCalls = n.apiCalls.filter((a) => !a.through || !named.get(n.id)?.has(a.line)).map((a) => (a.through && base && a.base === undefined ? { ...a, base } : a));
      if (!n.apiCalls.length) delete n.apiCalls;
    }
  }
  /**
   * Keeps of what calls hand over only what ends in a request (EdgeCall.named): `get("articles")`
   * whose `get` puts its `path` in a `fetch`, or hands it on to a function that does.
   */
  function fillRequests() {
    const paramsOf = (id: NodeId, member: string | undefined): string[][] => {
      const n = nodes[id];
      const ps = member ? n?.functions?.find((x) => x.name === member)?.params : n?.signature?.params;
      return (ps ?? []).map((p) => (p.name.startsWith("{") ? p.name.slice(1, -1).split(",").map((x) => x.split(/[:=]/)[0]!.trim()).map((x) => (x.startsWith("...") ? "method" : x)).filter((x) => /^\w+$/.test(x)) : [p.name]));
    };
    const takers = new Map<string, Set<string>>();
    const key = (id: NodeId, member: string | undefined) => `${id}.${member ?? ""}`;
    const take = (id: NodeId, member: string | undefined, name: string): boolean => {
      if (!paramsOf(id, member).flat().includes(name)) return false;
      const k = key(id, member);
      const set = takers.get(k) ?? takers.set(k, new Set()).get(k)!;
      return set.size !== set.add(name).size;
    };
    for (const n of Object.values(nodes))
      for (const c of n.apiCalls ?? []) {
        const at = n.functions?.find((x) => x.endLine && x.loc.line <= c.line && c.line <= x.endLine)?.name;
        for (const name of [...addressParams(c.path), ...(c.methodFrom ? [c.methodFrom] : [])]) (at !== undefined && take(n.id, at, name)) || take(n.id, undefined, name);
      }
    const wanted = (h: (typeof handed)[number]): [string, string][] => {
      const set = takers.get(key(h.to, h.call.member));
      if (!set) return [];
      return paramsOf(h.to, h.call.member).flatMap((names, i): [string, string][] => {
        const g = givenAt.get(h.call)![i];
        if (!g) return [];
        if (typeof g === "string") return names.length === 1 && set.has(names[0]!) && !(h.call.args?.[i]) ? [[names[0]!, g]] : [];
        return names.flatMap((x): [string, string][] => (set.has(x) && Object.hasOwn(g, x) ? [[x, g[x]!]] : []));
      });
    };
    for (let round = 0, more = true; more && round < 8; round++) {
      more = false;
      for (const h of handed) {
        const texts = [...wanted(h).map(([, t]) => t), ...(takers.has(key(h.to, h.call.member)) ? (h.call.args ?? []) : [])];
        for (const t of texts) for (const x of addressParams(t)) if (take(h.from, h.call.in, x)) more = true;
      }
    }
    for (const h of handed) {
      const named = wanted(h).filter(([k, t]) => t !== `{${k}}` || h.call.in !== undefined || nodes[h.from]?.signature?.params.some((p) => p.name.includes(k)));
      if (named.length) h.call.named = Object.fromEntries(named.map(([k, t]) => [k, resolveText(h.f, t)]));
    }
  }

  function linkJsx(f: FileExtract, n: RawJsxNode): JsxNode {
    const targetId = n.ref ? resolveRef(f, n.ref.local, n.ref.member)?.id : undefined;
    return {
      tag: n.tag,
      native: n.native,
      targetId,
      props: n.props,
      conditions: n.conditions,
      loc: n.loc,
      children: n.children.map((c) => linkJsx(f, c)),
      ...(n.slot ? { slot: n.slot } : {}),
    };
  }

  let byFrom: Map<NodeId, Edge[]> | undefined;
  let counted = 0;
  const edgesFrom = (id: NodeId): Edge[] => {
    byFrom ??= new Map();
    for (; counted < edges.length; counted++) {
      const e = edges[counted]!;
      (byFrom.get(e.from) ?? byFrom.set(e.from, []).get(e.from)!).push(e);
    }
    return byFrom.get(id) ?? [];
  };
  const ctx: GraphContext = { files, project: info, nodes, edges, tables: [], endpoints: [], addEdge, rel, moduleId, declId, resolveRef, originOf: placeOf, exportOf: resolveExport, textOf: resolveText, methodOwner: (id, member) => ownerOf(id, member)?.id, edgesFrom, roleOf: (p) => roleOf(p, info) };
  runGraphPasses(ctx);
  return { nodes, edges, tables: ctx.tables };
}

export type { Condition };

/** The parameters in an address that hold (the rest of) an address, not one part of it: `{path}`, `{url}`, `{API}{x}`; not the `{id}` of `/users/{id}`. */
function addressParams(text: string): string[] {
  return [...text.matchAll(/\{(\w+)\}/g)].filter((m) => text[m.index - 1] !== "/" || /url|uri|path|endpoint|route|href|resource/i.test(m[1]!)).map((m) => m[1]!);
}
