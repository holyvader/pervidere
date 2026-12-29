import type { ImportType, ParamDef, PropDef, TypeParam, Navigation } from "@pervidere/schema";
import { parseSync } from "oxc-parser";
import { componentFileOf } from "../frameworks/componentFiles.ts";
import { COMPONENT_MODEL, type DeclCandidate, EXTRACT_HOOKS, type ExtractTools } from "../frameworks/extract.ts";
import type {
  DeclExtract,
  ExportRecord,
  FileExtract,
  ImportName,
  ImportRecord,
  RawFn,
  RawHook,
  RawRef,
  Resolved,
} from "./types.ts";
import { readCommonJs } from "./commonjs.ts";
import { SOURCE_EXT, TEMPLATE_EXT } from "./sources.ts";
import { CALLED_THROUGH, codeHash, heldFunction, isFunction, loadedFunctions, memberName, type N, runsOnEvent, SourceText, unwrap, walk } from "./util.ts";

export type ResolveFn = (fromFile: string, specifier: string) => Resolved;

function langOf(path: string): "ts" | "tsx" | "jsx" {
  if (path.endsWith(".tsx")) return "tsx";
  if (/\.[mc]?ts$/.test(path)) return "ts";
  return "jsx";
}

type Candidate = DeclCandidate;

/** A constant named like a service or a namespace (`PaymentService`, `bookingApi`): what a call makes for it is read as its code. */
const SERVICE_NAME = /^[A-Z][A-Z0-9]*[a-z]\w*$|(Service|Api|API|Client|Repository|Repo|Gateway)$/;

/** A helper by such a name sends a request: called with other arguments it's another call. */
const SENDS = /^(get|post|put|patch|del|delete|request|send|http|call|query|fetch\w*|api\w*|\w*(Fetch|Fetcher|Request))$/;

/** What makes a handler of a function (Nuxt, Nitro): the file's default export is that function. */
const HANDLER_MAKER = /^(define\w*|event|cachedEvent|lazyEvent)Handler$|^define(Nuxt|Nitro)\w+$/;

/** A Pinia store's setup function, or its actions and getters as one object. */
function storeOf(init: N): N | undefined {
  if (init?.type !== "CallExpression" || unwrap(init.callee)?.name !== "defineStore") return undefined;
  const last = unwrap(init.arguments?.at(-1));
  const options = init.arguments.map(unwrap).find((a: N) => a?.type === "ObjectExpression");
  if (isFunction(last) || !options) return isFunction(last) ? last : options && undefined;
  const parts = options.properties.filter((p: N) => /^(actions|getters)$/.test(memberName(p.key) ?? "")).flatMap((p: N) => unwrap(p.value)?.properties ?? []);
  return { ...options, properties: parts };
}

interface TypeMember {
  name: string;
  type?: string;
  optional: boolean;
}

/** Lines in a text, as an editor numbers them (a final newline doesn't start another). */
export const lineCount = (text: string) => (text ? text.split("\n").length - (text.endsWith("\n") ? 1 : 0) : 0);

export function extractFile(absPath: string, text: string, stamp: string, resolve: ResolveFn): FileExtract {
  const src = new SourceText(text);
  const ui = COMPONENT_MODEL.session(src);
  const sfc = componentFileOf(absPath, text);
  if (!sfc && !SOURCE_EXT.test(absPath)) {
    const other: FileExtract = { absPath, stamp, hash: codeHash(text), lines: lineCount(text), directives: [], serverOnly: false, clientOnly: false, imports: [], exports: [], decls: [], aliases: {}, errors: [] };
    EXTRACT_HOOKS.some((h) => h.otherFile?.(absPath, text, other, src));
    for (const imp of other.imports) imp.resolved = resolve(absPath, imp.specifier);
    return other;
  }
  const result = parseSync(sfc ? `${absPath}.ts` : absPath, sfc?.code ?? text, { lang: sfc?.lang ?? langOf(absPath), preserveParens: false });
  const program = result.program as N;
  sfc?.shape(program);
  const errors = result.errors.slice(0, 5).map((e) => e.message);

  const out: FileExtract = {
    absPath,
    stamp,
    hash: codeHash(text),
    lines: lineCount(text),
    directives: [],
    serverOnly: false,
    clientOnly: false,
    imports: [],
    exports: [],
    decls: [],
    aliases: {},
    errors,
  };

  // ---- directives -------------------------------------------------------------------------
  for (const stmt of program.body) {
    if (stmt.type === "ExpressionStatement" && typeof stmt.directive === "string") out.directives.push(stmt.directive);
    else break;
  }
  const fileUseServer = out.directives.includes("use server");

  // ---- imports / exports ------------------------------------------------------------------
  const importIndex = new Map<string, number>();
  const addImport = (specifier: string, type: ImportType, names: ImportName[]): number => {
    const key = `${type}\0${specifier}`;
    let idx = importIndex.get(key);
    if (idx === undefined) {
      idx = out.imports.length;
      out.imports.push({ specifier, type, names: [] });
      importIndex.set(key, idx);
    }
    out.imports[idx]!.names.push(...names);
    return idx;
  };

  const tools: ExtractTools = {
    src,
    addImport(specifier, template) {
      const at = addImport(specifier, "static", []);
      if (template) out.imports[at]!.template = true;
    },
    instancesOf: (body) => instancesIn(body),
  };

  let returnedBy: Map<string, string | Record<string, string>> | undefined;
  const types = new Map<string, TypeMember[]>();
  const candidates: Candidate[] = [];
  /** The nodes declarations are made of (their code is theirs, not the module's). */
  const declarationNodes = new Set<N>();

  /**
   * Names of the types referred to inside some type positions: `Foo`, `Foo<Bar>`, `ns.Foo` (→ `ns`),
   * `typeof x`, `interface A extends B`. Generic parameters (`T`) and the declaration itself are left out.
   */
  const typeRefsIn = (roots: N[], self?: string): string[] => {
    const found = new Set<string>();
    const params = new Set<string>();
    const leftmost = (n: N): string | undefined => (n?.type === "Identifier" ? n.name : n?.type === "TSQualifiedName" || n?.type === "MemberExpression" ? leftmost(n.left ?? n.object) : undefined);
    // roots may hold arrays (`extends`, params): walk() only takes single nodes
    for (const root of roots.flat()) {
      walk(root, (n) => {
        if (n.type === "TSTypeParameter" && n.name) params.add(typeof n.name === "string" ? n.name : n.name.name);
        else if (n.type === "TSTypeReference") {
          const name = leftmost(n.typeName);
          if (name) found.add(name);
        } else if (n.type === "TSTypeQuery") {
          const name = leftmost(n.exprName);
          if (name) found.add(name);
        } else if (n.type === "TSInterfaceHeritage" || n.type === "TSClassImplements") {
          const name = leftmost(n.expression);
          if (name) found.add(name);
        }
      });
    }
    for (const p of params) found.delete(p);
    if (self) found.delete(self);
    return [...found];
  };

  /** `<T extends Item = Item, K>` → [{ name: "T", constraint: "Item", default: "Item" }, { name: "K" }]. */
  const typeParamsOf = (tp: N): TypeParam[] | undefined => {
    const params = (tp?.params ?? []).map((p: N) => ({
      name: typeof p.name === "string" ? p.name : p.name?.name,
      constraint: p.constraint ? src.slice(p.constraint, 300) : undefined,
      default: p.default ? src.slice(p.default, 300) : undefined,
    }));
    return params.length ? params : undefined;
  };

  /**
   * Where code sends the user or a request: `<Link href>` / `<a href>`, `router.push/replace`,
   * `redirect` / `permanentRedirect`, `fetch`, `revalidatePath`. In-app paths only ("/…"); template
   * parts become `[…]`, query strings and hashes are dropped.
   */
  const navigationsIn = (root: N): { via: Navigation["via"]; href: string }[] => {
    const found = new Map<string, { via: Navigation["via"]; href: string }>();
    const pathOf = (e: N): string | undefined => {
      const x = unwrap(e);
      let s: string | undefined;
      if (x?.type === "Literal" && typeof x.value === "string") s = x.value;
      else if (x?.type === "TemplateLiteral") s = x.quasis.map((q: N) => q.value?.cooked ?? "").join("[…]");
      else if (x?.type === "ObjectExpression") {
        const p = x.properties.find((p: N) => p.type === "Property" && memberName(p.key) === "pathname");
        return p ? pathOf(p.value) : undefined;
      }
      if (!s || !s.startsWith("/") || s.startsWith("//")) return undefined;
      return s.replace(/[?#].*$/, "") || "/";
    };
    const add = (via: Navigation["via"], href: string | undefined) => {
      if (href) found.set(`${via}\0${href}`, { via, href });
    };
    const readers = EXTRACT_HOOKS.filter((h) => h.navigation);
    walk(root, (n) => {
      for (const h of readers) h.navigation!(n, add, pathOf);
    });
    return [...found.values()];
  };

  /**
   * Where code talks to an API, and its React Query data: `fetch(url, { method })`; a typed RPC
   * client's chain (`api.changes[':change'].$put(…)`, Hono: the segments are the path); an HTTP
   * client's method (`axios.get('/x')`, `api.post(\`/x/${id}\`)` — a client by its name, a string
   * path); a tRPC procedure (`trpc.user.byId.useQuery()`). The API itself is never followed: it
   * may be another repo, another language. And `queryOptions` / `useQuery` / `useMutation` (their
   * keys), `invalidateQueries` / `refetchQueries` / `resetQueries` (theirs).
   */
  const declNames = (decl: N): string[] => {
    if (!decl) return [];
    if (decl.id?.type === "Identifier") return [decl.id.name];
    if (decl.type === "VariableDeclaration") {
      return decl.declarations.flatMap((d: N) => (d.id?.type === "Identifier" ? [d.id.name] : []));
    }
    return [];
  };

  /** Functions taken out of their place (a route's handler): no longer under `program`. */
  const moved: N[] = [];
  readCommonJs(program, src.text);
  for (const h of EXTRACT_HOOKS) h.prepare?.(program, out, tools, (c) => {
    candidates.push(c);
    moved.push(c.fn);
  });
  for (const stmt of program.body) {
    switch (stmt.type) {
      case "ImportDeclaration": {
        const spec = stmt.source.value as string;
        if (spec === "server-only") out.serverOnly = true;
        if (spec === "client-only") out.clientOnly = true;
        const names: ImportName[] = [];
        let allTypes = stmt.importKind === "type";
        let anyValue = false;
        for (const s of stmt.specifiers ?? []) {
          if (s.type === "ImportDefaultSpecifier") names.push({ imported: "default", local: s.local.name });
          else if (s.type === "ImportNamespaceSpecifier") names.push({ imported: "*", local: s.local.name });
          else names.push({ imported: memberName(s.imported) ?? s.local.name, local: s.local.name });
          if (s.importKind !== "type" && stmt.importKind !== "type") anyValue = true;
        }
        if (stmt.specifiers?.length && !anyValue) allTypes = true;
        addImport(spec, allTypes ? "type-only" : "static", names);
        break;
      }
      case "ExportAllDeclaration": {
        const idx = addImport(stmt.source.value, "reexport", []);
        out.exports.push({ exported: stmt.exported ? memberName(stmt.exported)! : "*", from: idx, imported: "*" });
        break;
      }
      case "ExportNamedDeclaration": {
        if (stmt.source) {
          const typeOnly = stmt.exportKind === "type";
          const idx = addImport(stmt.source.value, typeOnly ? "type-only" : "reexport", []);
          for (const s of stmt.specifiers) {
            out.exports.push({ exported: memberName(s.exported)!, from: idx, imported: memberName(s.local)! });
          }
        } else if (stmt.declaration) {
          for (const name of declNames(stmt.declaration)) out.exports.push({ exported: name, local: name });
          for (const h of EXTRACT_HOOKS) h.exportedDecl?.(stmt.declaration, out, tools);
          collectDecl(stmt.declaration);
        } else {
          for (const s of stmt.specifiers) {
            out.exports.push({ exported: memberName(s.exported)!, local: memberName(s.local)! });
          }
        }
        break;
      }
      case "ExportDefaultDeclaration": {
        const d = stmt.declaration;
        const inner = unwrap(d);
        if ((d.type === "FunctionDeclaration" || d.type === "ClassDeclaration") && d.id) {
          out.exports.push({ exported: "default", local: d.id.name });
          collectDecl(d);
        } else if (isFunction(inner) || inner?.type === "ClassDeclaration" || inner?.type === "ClassExpression") {
          out.exports.push({ exported: "default", local: "default" });
          if (isFunction(inner)) candidates.push({ local: "default", fn: inner, wrapped: false });
          else candidates.push({ local: "default", cls: inner, wrapped: false });
        } else if (inner?.type === "Identifier") {
          out.exports.push({ exported: "default", local: inner.name });
        } else if (inner?.type === "NewExpression" && unwrap(inner.callee)?.type === "Identifier") {
          // `export default new ReservationService()`: the class's methods
          out.exports.push({ exported: "default", local: unwrap(inner.callee).name });
        } else if (frozen(inner)?.type === "ObjectExpression") {
          // `export default { getStatus, async cancel() { … } }`
          out.exports.push({ exported: "default", local: "default" });
          collectObject("default", frozen(inner));
        } else if (inner?.type === "CallExpression") {
          const wrapped = ui.unwrapWrapper(inner);
          if (wrapped?.type === "Identifier") {
            out.exports.push({ exported: "default", local: wrapped.name });
          } else if (isFunction(wrapped)) {
            const local = wrapped.id?.name ?? "default";
            out.exports.push({ exported: "default", local });
            candidates.push({ local, fn: wrapped, wrapped: true });
          } else if (HANDLER_MAKER.test(unwrap(inner.callee)?.name ?? "") && inner.arguments.some((a: N) => isFunction(unwrap(a)))) {
            // `export default defineEventHandler(async (event) => …)`: the handler
            out.exports.push({ exported: "default", local: "default" });
            candidates.push({ local: "default", fn: inner.arguments.map(unwrap).find(isFunction), wrapped: false });
          } else {
            out.exports.push({ exported: "default", local: "default" });
            collectWraps("default", inner);
          }
        }
        break;
      }
      default:
        collectDecl(stmt);
    }
  }

  function collectDecl(decl: N) {
    if (!decl) return;
    switch (decl.type) {
      case "FunctionDeclaration":
        if (decl.id) candidates.push({ local: decl.id.name, fn: decl, nameNode: decl.id, wrapped: false });
        break;
      case "ClassDeclaration":
        if (decl.id) candidates.push({ local: decl.id.name, cls: decl, nameNode: decl.id, wrapped: false });
        break;
      case "VariableDeclaration":
        for (const d of decl.declarations) {
          if (d.id?.type !== "Identifier" || !d.init) continue;
          // made by a call (`const route = getRouteApi('/x')`, curried `createFileRoute('/x')({…})`): by which function
          {
            let call = unwrap(d.init);
            while (call?.type === "CallExpression" && unwrap(call.callee)?.type === "CallExpression") call = unwrap(call.callee);
            const callee = call?.type === "CallExpression" ? unwrap(call.callee) : undefined;
            if (callee?.type === "Identifier") (out.madeBy ??= {})[d.id.name] = callee.name;
          }
          // an adapter's (TanStack Router's file `Route`): not a declaration of its own
          if (EXTRACT_HOOKS.some((h) => h.moduleVar?.(d.id.name, d.init, out, tools))) continue;
          const init = frozen(d.init);
          if (isFunction(init)) {
            candidates.push({ local: d.id.name, fn: init, nameNode: d.id, wrapped: false });
          } else if (init?.type === "ClassExpression") {
            candidates.push({ local: d.id.name, cls: init, nameNode: d.id, wrapped: false });
          } else if (init?.type === "NewExpression" && unwrap(init.callee)?.type === "Identifier") {
            // an instance (`export const reservationService = new ReservationService()`): calls through it are the class's methods
            out.aliases[d.id.name] = unwrap(init.callee).name;
          } else if (storeOf(init)) {
            // Pinia: `const useCart = defineStore("cart", () => { … })`, or with `{ actions: { … } }`
            const store = storeOf(init);
            candidates.push(isFunction(store) ? { local: d.id.name, fn: store, nameNode: d.id, wrapped: false, store: true } : { local: d.id.name, obj: store, nameNode: d.id, wrapped: false, store: true });
          } else if (init?.type === "CallExpression") {
            const wrapped = ui.unwrapWrapper(init);
            if (wrapped?.type === "Identifier") out.aliases[d.id.name] = wrapped.name;
            else if (isFunction(wrapped)) candidates.push({ local: d.id.name, fn: wrapped, nameNode: d.id, wrapped: true });
            else if (ui.isFactory(d.id.name, init)) candidates.push({ local: d.id.name, factory: init, nameNode: d.id, wrapped: false });
            else {
              collectWraps(d.id.name, init);
              if (SERVICE_NAME.test(d.id.name)) {
                // `const Payments = (() => { …; return { getStatus } })()`, `const Payments = withLog({ async getStatus() { … } })`
                const obj = (init.arguments ?? []).map(unwrap).find((a: N) => a?.type === "ObjectExpression" && a.properties.some((p: N) => p.type === "Property" && isFunction(unwrap(p.value))));
                if (isFunction(unwrap(init.callee))) candidates.push({ local: d.id.name, fn: unwrap(init.callee), nameNode: d.id, wrapped: false });
                else if (obj) collectObject(d.id.name, obj, d.id);
              }
            }
          } else if (init?.type === "TaggedTemplateExpression" && ui.isFactory(d.id.name, init)) {
            // const Title = styled.h1`…`
            candidates.push({ local: d.id.name, factory: init, nameNode: d.id, wrapped: false });
          } else if (init?.type === "ObjectExpression") collectObject(d.id.name, init, d.id);
        }
        break;
      case "TSInterfaceDeclaration":
        types.set(decl.id.name, typeMembers(decl.body?.body ?? []));
        typeDecl(decl, "interface");
        break;
      case "TSTypeAliasDeclaration":
        if (decl.typeAnnotation?.type === "TSTypeLiteral") types.set(decl.id.name, typeMembers(decl.typeAnnotation.members));
        typeDecl(decl, "type");
        break;
      case "TSEnumDeclaration":
        typeDecl(decl, "enum");
        break;
      default:
        break;
    }
  }

  /** An object constant: a declaration when it holds functions; its members that are only names (`{ getStatus }`) are kept (`FileExtract.members`). */
  function collectObject(name: string, obj: N, nameNode?: N) {
    const refs: Record<string, string> = {};
    for (const p of obj.properties) {
      const key = p.type === "Property" && !p.computed ? memberName(p.key) : undefined;
      const v = key ? unwrap(p.value) : undefined;
      if (v?.type === "Identifier") refs[key!] = v.name;
    }
    if (Object.keys(refs).length) (out.members ??= {})[name] = refs;
    if (objectFns(obj).length) candidates.push({ local: name, obj, nameNode, wrapped: false });
  }

  /** What a constant's call is about: the names handed to it, instances made for it, the class whose static method it is (`FileExtract.wraps`). */
  function collectWraps(name: string, call: N) {
    const found: string[] = [];
    const visit = (c: N, depth: number) => {
      const callee = unwrap(c.callee);
      const owner = callee?.type === "MemberExpression" ? unwrap(callee.object) : undefined;
      if (owner?.type === "Identifier" && owner.name !== "Object") found.push(owner.name);
      for (const raw of c.arguments ?? []) {
        const a = unwrap(raw);
        if (a?.type === "Identifier") found.push(a.name);
        else if (a?.type === "NewExpression" && unwrap(a.callee)?.type === "Identifier") found.push(unwrap(a.callee).name);
        else if (a?.type === "CallExpression" && depth < 3) visit(a, depth + 1);
      }
      if (callee?.type === "CallExpression" && depth < 3) visit(callee, depth + 1);
    };
    visit(call, 0);
    if (found.length) (out.wraps ??= {})[name] = found;
  }

  /** `Object.freeze(x)` / `Object.seal(x)`: x. */
  function frozen(e: N): N {
    const x = unwrap(e);
    const callee = x?.type === "CallExpression" ? unwrap(x.callee) : undefined;
    return callee?.type === "MemberExpression" && unwrap(callee.object)?.name === "Object" && /^(freeze|seal)$/.test(memberName(callee.property) ?? "") ? unwrap(x.arguments?.[0]) : x;
  }

  /** An object's methods: functions, and ones a call wraps (`{ getStatus: cache(async (id) => …) }`). */
  function objectFns(obj: N): RawFn[] {
    return obj.properties.flatMap((p: N) => {
      const fn = p.type === "Property" && !p.computed ? heldFunction(p.value) : undefined;
      const name = p.type === "Property" && !p.computed ? memberName(p.key) : undefined;
      if (!name) return [];
      return fn ? [{ ...innerFn(name, fn, p.key), endLine: src.loc(p.end).line }] : nestedFns(p.value, name);
    });
  }

  /** The functions of an object kept in an object or a class (`users = { list: () => … }`), as `users.list`. */
  function nestedFns(value: N, name: string): RawFn[] {
    const o = unwrap(value);
    if (o?.type !== "ObjectExpression") return [];
    return o.properties.flatMap((p: N) => {
      const fn = p.type === "Property" && !p.computed ? heldFunction(p.value) : undefined;
      const key = fn ? memberName(p.key) : undefined;
      return key ? [{ ...innerFn(`${name}.${key}`, fn, p.key), endLine: src.loc(p.end).line }] : [];
    });
  }

  /** The object a function hands back (`() => ({ getStatus() { … } })`, a body that returns one), or undefined. */
  function returnedObject(fn: N): N | undefined {
    const ret = fn.body?.type === "BlockStatement" ? fn.body.body.find((s: N) => s.type === "ReturnStatement")?.argument : fn.body;
    const x = frozen(ret);
    return x?.type === "ObjectExpression" ? x : undefined;
  }

  /** A type declaration becomes a declaration of kind "type": its text is the preview, its refs link to other types. */
  function typeDecl(decl: N, typeKind: "interface" | "type" | "enum") {
    if (!decl.id?.name) return;
    out.decls.push({
      local: decl.id.name,
      kind: "type",
      isAsync: false,
      loc: src.loc(decl.id.start),
      pos: decl.id.start,
      ...src.extent(decl.start, decl.end),
      params: [],
      hooks: [],
      functions: [],
      calls: [],
      renders: [],
      renderTree: [],
      directives: [],
      typeText: src.raw(decl),
      typeKind,
      typeRefs: typeRefsIn([decl.typeAnnotation, decl.body, decl.extends, decl.typeParameters], decl.id.name),
      typeParams: typeParamsOf(decl.typeParameters),
      extends: decl.extends?.length ? decl.extends.map((h: N) => src.slice(h, 300)) : undefined,
    });
  }

  function typeMembers(members: N[]): TypeMember[] {
    const res: TypeMember[] = [];
    for (const m of members) {
      if (m.type !== "TSPropertySignature" && m.type !== "TSMethodSignature") continue;
      const name = memberName(m.key);
      if (!name) continue;
      res.push({
        name,
        type: m.typeAnnotation ? src.slice(m.typeAnnotation.typeAnnotation, 120) : m.type === "TSMethodSignature" ? src.slice(m, 120) : undefined,
        optional: !!m.optional,
      });
    }
    return res;
  }

  // ---- dynamic / lazy imports (anywhere in the file) --------------------------------------
  for (const root of [program, ...moved]) walk(root, (n, anc) => {
    if (n.type !== "ImportExpression") return;
    const srcNode = n.source;
    if (srcNode?.type !== "Literal" || typeof srcNode.value !== "string") return;
    // Find enclosing call: lazy(() => import()) / dynamic(() => import())
    let type: ImportType = "dynamic";
    let bindTo: string | undefined;
    for (let i = anc.length - 1; i >= 0; i--) {
      const a = anc[i];
      if (a.type === "CallExpression" && a !== n) {
        const callee = unwrap(a.callee);
        const name = callee?.type === "MemberExpression" ? callee.property?.name : callee?.name;
        const t = name ? EXTRACT_HOOKS.map((h) => h.dynamicImport?.(name)).find(Boolean) : undefined;
        if (t) type = t;
        else continue;
        const decl = anc[i - 1];
        if (decl?.type === "VariableDeclarator" && decl.id?.type === "Identifier") bindTo = decl.id.name;
        break;
      }
      if (isFunction(a) && !(anc[i - 1]?.type === "CallExpression")) break;
    }
    // `const { getHandler } = await import("./get")`, `const mod = await import("./get")`
    const names: ImportName[] = bindTo ? [{ imported: "default", local: bindTo }] : [];
    const holder = anc.at(-1)?.type === "AwaitExpression" ? anc.at(-2) : undefined;
    if (holder?.type === "VariableDeclarator") {
      if (holder.id?.type === "Identifier") names.push({ imported: "*", local: holder.id.name });
      else if (holder.id?.type === "ObjectPattern") for (const p of holder.id.properties) if (p.type === "Property" && p.value?.type === "Identifier") names.push({ imported: memberName(p.key) ?? p.value.name, local: p.value.name });
    }
    // (a name that means two things in the file is neither's)
    const known = new Set([...out.imports.flatMap((i) => i.names.map((x) => x.local)), ...candidates.map((c) => c.local)]);
    addImport(srcNode.value, type, names.filter((x) => x.local === bindTo || !known.has(x.local)));
    return false;
  });

  // ---- analyze decl candidates ------------------------------------------------------------
  for (const c of candidates) declarationNodes.add(c.fn ?? c.cls ?? c.obj ?? c.factory);
  for (const c of candidates) {
    const decl = analyzeCandidate(c);
    if (decl) out.decls.push(decl);
  }

  function analyzeCandidate(c: Candidate): DeclExtract | undefined {
    const node = c.fn ?? c.cls ?? c.obj ?? c.factory;
    const directives: string[] = [];
    if (c.fn?.body?.type === "BlockStatement") {
      for (const s of c.fn.body.body) {
        if (s.type === "ExpressionStatement" && typeof s.directive === "string") directives.push(s.directive);
        else break;
      }
    }
    const isAsync = !!c.fn?.async;
    const said = c.kind ? c.kind : c.store ? "hook" : node.component ? "component" : c.cls ? EXTRACT_HOOKS.map((h) => h.classKind?.(c.cls)).find(Boolean) : undefined;
    const kind = said ?? ui.classify(c, directives, fileUseServer);
    const { tree, renders, propsParam } = ui.render(c, kind);

    const params: ParamDef[] = c.fn ? c.fn.params.map(paramDef) : [];
    const decl: DeclExtract = {
      local: c.local,
      kind,
      isAsync,
      loc: src.loc((c.nameNode ?? node).start),
      pos: (c.nameNode ?? node).start,
      ...src.extent(Math.min((c.nameNode ?? node).start, node.start), node.end),
      params,
      returnType: c.fn?.returnType ? src.slice(c.fn.returnType.typeAnnotation, 160) : undefined,
      returnWritten: c.fn?.returnType ? src.slice(c.fn.returnType.typeAnnotation, 160) : undefined,
      hooks: [],
      functions: [],
      calls: [],
      renders,
      renderTree: tree,
      directives,
    };
    if (propsParam) decl.props = propsOf(propsParam);
    if (c.cls && unwrap(c.cls.superClass)?.type === "Identifier") decl.superClass = unwrap(c.cls.superClass).name;
    if (c.cls) {
      // its methods' parameter and return types (the call tree writes a method's signature with them)
      const parts = (c.cls.body?.body ?? []).flatMap((m: N) => {
        const fn = m.type === "MethodDefinition" ? m.value : m.type === "PropertyDefinition" && isFunction(m.value) ? m.value : undefined;
        return fn ? [...fn.params, fn.returnType] : [];
      });
      const refs = typeRefsIn(parts);
      if (refs.length) decl.typeRefs = refs;
    }
    if (c.fn) {
      const refs = typeRefsIn([...c.fn.params, c.fn.returnType, c.fn.typeParameters]);
      if (refs.length) decl.typeRefs = refs;
      decl.typeParams = typeParamsOf(c.fn.typeParameters);
    }

    const body = c.fn ? c.fn.body : (c.cls?.body ?? c.obj ?? c.factory);
    if (c.fn) decl.returnHash = returnHashOf(c.fn);
    const made = c.fn && (kind === "function" || c.store) ? returnedObject(c.fn) : undefined;
    const madeFns = made ? objectFns(made) : [];
    // (the functions in its body it hands back by name too: `return { getStatus }`)
    collectBody(body, decl, c.fn?.params, made);
    const navs = navigationsIn(body);
    if (navs.length) decl.navigations = navs;
    for (const h of EXTRACT_HOOKS) h.declBody?.(body, c.fn, decl, tools);
    if (c.cls) decl.functions = classMethods(c.cls);
    if (c.cls) {
      const fields = [...instancesIn(c.cls.body)].flatMap(([k, v]) => (k.startsWith("this.") ? [[k.slice(5), v]] : []));
      if (fields.length) decl.fields = Object.fromEntries(fields);
      const injects = tokensOf(c.cls);
      if (injects) decl.injects = injects;
    }
    if (c.cls) for (const h of EXTRACT_HOOKS) h.classDecl?.(c.cls, decl, tools);
    if (c.obj) decl.functions = objectFns(c.obj);
    for (const fn of madeFns) if (!decl.functions.some((x) => x.name === fn.name)) decl.functions.push(fn);
    return decl;
  }

  function paramDef(p: N): ParamDef {
    let def: string | undefined;
    // a constructor's parameter property (`private repo: Repo`): the parameter inside it
    if (p.type === "TSParameterProperty") p = p.parameter;
    if (p.type === "AssignmentPattern") {
      def = src.slice(p.right, 60);
      p = p.left;
    }
    const type = p.typeAnnotation ? src.slice(p.typeAnnotation.typeAnnotation, 160) : undefined;
    let name: string;
    if (p.type === "Identifier") name = p.name;
    else if (p.type === "RestElement") name = `...${src.slice(p.argument, 40)}`;
    else if (p.type === "ObjectPattern" || p.type === "ArrayPattern") {
      // slice without the type annotation
      const end = p.typeAnnotation ? p.typeAnnotation.start : p.end;
      name = src.slice({ start: p.start, end }, 80).replace(/:\s*$/, "");
    } else name = src.slice(p, 40);
    return { name, type, written: type, optional: !!p.optional || def !== undefined, default: def };
  }

  /**
   * A hash of what a function returns: its `return` statements (not nested functions'), or an arrow's
   * expression body. Changes when the returned code does, even if the return type stays the same.
   */
  function returnHashOf(fn: N): string | undefined {
    if (fn.body && fn.body.type !== "BlockStatement") return codeHash(src.text.slice(fn.body.start, fn.body.end));
    const parts: string[] = [];
    walk(fn.body, (n) => {
      if (isFunction(n)) return false;
      if (n.type === "ReturnStatement") parts.push(src.text.slice(n.start, n.end));
    });
    return parts.length ? codeHash(parts.join("\n")) : undefined;
  }

  function propsOf(param: N): PropDef[] | undefined {
    let p = param;
    if (p.type === "AssignmentPattern") p = p.left;
    const members = new Map<string, PropDef>();
    const ann = p.typeAnnotation?.typeAnnotation;
    const fromType = (t: N) => {
      if (!t) return;
      if (t.type === "TSTypeLiteral") for (const m of typeMembers(t.members)) members.set(m.name, { ...m, written: m.type });
      else if (t.type === "TSTypeReference" && t.typeName?.type === "Identifier") {
        const local = types.get(t.typeName.name);
        if (local) for (const m of local) members.set(m.name, { ...m, written: m.type });
      } else if (t.type === "TSIntersectionType") t.types.forEach(fromType);
    };
    fromType(ann);
    if (p.type === "ObjectPattern") {
      for (const prop of p.properties) {
        if (prop.type === "RestElement") {
          members.set(`...${src.slice(prop.argument, 40)}`, { name: `...${src.slice(prop.argument, 40)}`, optional: true });
          continue;
        }
        const name = memberName(prop.key);
        if (!name) continue;
        const existing = members.get(name) ?? { name, optional: false };
        if (prop.value?.type === "AssignmentPattern") {
          existing.default = src.slice(prop.value.right, 60);
          existing.optional = true;
        }
        members.set(name, existing);
      }
    }
    return members.size ? [...members.values()] : undefined;
  }

  function classMethods(cls: N): RawFn[] {
    const fns: RawFn[] = [];
    for (const m of cls.body?.body ?? []) {
      const fn = m.type === "MethodDefinition" ? m.value : m.type === "PropertyDefinition" ? heldFunction(m.value) : undefined;
      if (!fn && m.type === "PropertyDefinition" && !m.computed && memberName(m.key)) fns.push(...nestedFns(m.value, memberName(m.key)!));
      if (!fn) continue;
      const name = memberName(m.key) ?? "?";
      if (name === "render") continue;
      fns.push({
        name,
        isAsync: !!fn.async,
        params: fn.params.map(paramDef),
        returnType: fn.returnType ? src.slice(fn.returnType.typeAnnotation, 160) : undefined,
        loc: src.loc(m.key.start),
        endLine: src.loc(m.end).line,
        pos: m.key.start,
      });
    }
    return fns;
  }

  /** `made`: the object a function hands back (a service's factory): its methods are told apart like a class's. */
  function collectBody(body: N, decl: DeclExtract, params?: N[], made?: N) {
    if (!body) return;
    const seenCalls = new Set<string>();
    // components and hooks: whether each call runs on an event (a handler, useCallback…) rather than
    // on load; a callee called both ways counts as on load (RawRef.event)
    if (decl.kind === "hook" && made) CALLED_THROUGH.add(body);
    const timed = decl.kind === "component" || decl.kind === "hook";
    if (sfc && timed) loadedFunctions(body, sfc.called(out));
    const byKey = new Map<string, RawRef>();
    const record = (key: string, ref: RawRef, anc: N[], self?: N) => {
      const event = timed && runsOnEvent(anc, body, self);
      const known = byKey.get(key);
      if (known) {
        if (!event) delete known.event;
        return;
      }
      seenCalls.add(key);
      if (event) ref.event = true;
      byKey.set(key, ref);
      decl.calls.push(ref);
    };
    // (a method of what's handed back: where it ends, so its calls are told apart)
    const ranged = (fn: RawFn, n: N): RawFn => (made ? { ...fn, endLine: src.loc(n.end).line } : fn);
    // Inner functions: top-level statements of the body.
    if (body.type === "BlockStatement") {
      for (const s of body.body) {
        if (s.type === "FunctionDeclaration" && s.id) decl.functions.push(ranged(innerFn(s.id.name, s, s.id), s));
        else if (s.type === "VariableDeclaration") {
          for (const d of s.declarations) {
            if (d.id?.type !== "Identifier" || !d.init) continue;
            const init = unwrap(d.init);
            if (isFunction(init)) decl.functions.push(ranged(innerFn(d.id.name, init, d.id), d));
            else {
              // a function a hook holds (`useCallback(fn)`)
              const fn = ui.innerFunction(init);
              if (fn) decl.functions.push(innerFn(d.id.name, fn, d.id));
            }
          }
        }
      }
    }

    // what instances are (syntactically: `x = new Foo()`, `x: Foo`, a class's `foo: Foo` / `foo = new
    // Foo()` field or `constructor(private foo: Foo)`): a call through one (`x.m()`, `this.foo.m()`) is Foo's m
    const instances = instancesIn(body, params, decl.local);
    // in a class: the method (or field) each call is made from
    // (an object's member too)
    const inClass = body.type === "ClassBody" || body.type === "ObjectExpression";
    const methodOf = (anc: N[]): string | undefined => {
      if (made) {
        for (let i = anc.length - 1; i > 0; i--) {
          const a = anc[i];
          if (a.type === "Property" && anc[i - 1] === made) return memberName(a.key);
          if (a.type === "FunctionDeclaration" && anc[i - 1] === body) return a.id?.name;
          if (a.type === "VariableDeclarator" && anc[i - 2] === body && isFunction(unwrap(a.init))) return memberName(a.id);
        }
      }
      if (!inClass) return undefined;
      for (let i = anc.length - 1; i >= 0; i--) {
        const a = anc[i];
        if ((a.type === "MethodDefinition" || a.type === "PropertyDefinition" || a.type === "Property") && anc[i - 1] === body) {
          // (a function of an object in it: `users.list`)
          const inner = unwrap(a.value)?.type === "ObjectExpression" ? anc.slice(i + 1).find((x) => x.type === "Property" && heldFunction(x.value)) : undefined;
          return inner && !inner.computed ? `${memberName(a.key)}.${memberName(inner.key)}` : memberName(a.key);
        }
      }
      return undefined;
    };
    walk(body, (n, anc) => {
      if (n.type === "NewExpression") {
        // new Foo() invokes the Foo declaration.
        const callee = unwrap(n.callee);
        const at = methodOf(anc);
        const key = `${callee?.name}.@${at ?? ""}`;
        if (callee?.type === "Identifier") {
          const l = src.loc(n.start);
          record(key, { local: callee.name, line: l.line, col: l.col, in: at }, anc);
        }
      } else if (n.type === "CallExpression") {
        const callee = unwrap(n.callee);
        let local: string | undefined;
        let member: string | undefined;
        let via: string | undefined;
        let nested: true | undefined;
        if (callee?.type === "Identifier") local = callee.name;
        else if (callee?.type === "MemberExpression" && !callee.computed && callee.property?.type === "Identifier") {
          const obj = unwrap(callee.object);
          member = callee.property.name;
          if (obj?.type === "Identifier") {
            local = obj.name;
            const cls = instances.get(obj.name);
            if (cls) [local, via] = [cls, obj.name];
          } else if (inClass && (obj?.type === "ThisExpression" || obj?.type === "Super")) {
            // its own method (`this.get(…)`; static ones too) or its base class's (`super.get(…)`)
            local = obj.type === "Super" ? decl.superClass : decl.local;
          } else if (injected(obj)) {
            // `inject(Foo).load()`
            [local, via] = [injected(obj), "inject"];
          } else if (obj?.type === "MemberExpression" && unwrap(obj.object)?.type === "ThisExpression" && !obj.computed && obj.property?.type === "Identifier") {
            const cls = instances.get(`this.${obj.property.name}`);
            if (cls) [local, via] = [cls, `this.${obj.property.name}`];
            // (a field of the class it extends: the graph knows which)
            else if (decl.superClass) [local, via] = [`this.${obj.property.name}`, `this.${obj.property.name}`];
          } else if (obj?.type === "MemberExpression" && !obj.computed && obj.property?.type === "Identifier" && unwrap(obj.object)?.type === "Identifier") {
            // `api.users.list()`: the graph knows whether there's such a function
            const root = unwrap(obj.object).name;
            // (`apis.bookingApi.cancel()`, with `apis` what a function of this file gave back)
            const held = instances.get(`${root}.${obj.property.name}`);
            if (held) [local, via] = [held, `${root}.${obj.property.name}`];
            else [local, member, nested] = [instances.get(root) ?? root, `${obj.property.name}.${member}`, true];
          }
        }
        if (!local) return;
        const fnName = member ?? local;
        if (ui.isHook(fnName)) {
          decl.hooks.push(hookUsage(n, local, member, anc));
        } else {
          const at = methodOf(anc);
          // a helper called with different URLs is as many calls (`request("/a")`, `request(ENDPOINTS.B)`)
          const url = (n.arguments ?? []).find(isUrlArg) ?? (SENDS.test(fnName) ? (n.arguments ?? []).find((a: N) => /^(Literal|TemplateLiteral|ObjectExpression)$/.test(unwrap(a)?.type)) : undefined);
          const key = `${local}.${member ?? ""}@${at ?? ""}${url ? `(${src.slice(url)})` : ""}`;
          const l = src.loc(n.start);
          record(key, { local, member, line: l.line, col: l.col, in: at, via, ...(nested ? { nested } : {}) }, anc);
        }
      } else if (n.type === "Identifier") {
        // a function passed or stored as a value: items.map(format), useReducer(reducer), [a, b], { onDone: done }
        if (isValueUse(n, anc.at(-1))) record(`${n.name}.`, { local: n.name, line: src.loc(n.start).line }, anc, n);
      } else if (n.type === "JSXAttribute" && n.value?.type === "JSXExpressionContainer") {
        // <form action={addTodo}> / onClick={handler} — direct references count as calls.
        const e = unwrap(n.value.expression);
        if (e?.type === "Identifier") record(`${e.name}.`, { local: e.name, line: src.loc(e.start).line }, [...anc, n, n.value], e);
      }
    });
  }

  /**
   * Instances in a body, syntactically: a variable or parameter → the class it is (`x = new Foo()`,
   * `x: Foo`), a class's fields as `this.<name>` (`foo: Foo`, `foo = new Foo()`, `constructor(private
   * foo: Foo)`). Only a plain type name counts (`Foo`, not `Foo[]` or `Foo | null`).
   */
  function instancesIn(body: N, params: N[] = [], self?: string): Map<string, string> {
    const out = new Map<string, string>();
    /** What a call gives back, when its function is written in this file: `await Api.connect()`, `this.connect()`, `connect()`. */
    const given = (init: N | undefined): string | Record<string, string> | undefined => {
      let e = unwrap(init);
      if (e?.type === "AwaitExpression") e = unwrap(e.argument);
      if (e?.type === "MemberExpression" && !e.computed && e.property?.type === "Identifier") {
        const all = given(e.object);
        return all && typeof all !== "string" && Object.hasOwn(all, e.property.name) ? all[e.property.name] : undefined;
      }
      if (e?.type !== "CallExpression") return undefined;
      const c = unwrap(e.callee);
      if (c?.type === "Identifier") return returned().get(c.name);
      if (c?.type !== "MemberExpression" || c.computed || c.property?.type !== "Identifier") return undefined;
      const o = unwrap(c.object);
      const owner = o?.type === "ThisExpression" ? self : o?.type === "Identifier" ? o.name : undefined;
      return owner ? returned().get(`${owner}.${c.property.name}`) : undefined;
    };
    const typeName = (ann: N | undefined): string | undefined => {
      const t = ann?.typeAnnotation;
      return t?.type === "TSTypeReference" && t.typeName?.type === "Identifier" && !t.typeArguments ? t.typeName.name : undefined;
    };
    const made = (init: N | undefined): string | undefined => {
      const e = unwrap(init);
      if (e?.type === "NewExpression" && unwrap(e.callee)?.type === "Identifier") return unwrap(e.callee).name;
      // `const cart = useCartStore()` (Pinia): its actions are the store's
      if (e?.type === "CallExpression" && /^use\w*Store$/.test(unwrap(e.callee)?.name ?? "")) return unwrap(e.callee).name;
      // Angular's `inject(Foo)`
      return injected(e);
    };
    const binding = (p: N): N | undefined => (p?.type === "AssignmentPattern" ? p.left : p);
    // the declaration's own parameters (`function useIt(repo: Repo)`)
    for (const raw of params) {
      const p = binding(raw);
      const cls = p?.type === "Identifier" ? typeName(p.typeAnnotation) : undefined;
      if (cls) out.set(p.name, cls);
    }
    walk(body, (n) => {
      if (n.type === "VariableDeclarator" && n.id?.type === "Identifier") {
        const cls = typeName(n.id.typeAnnotation) ?? made(n.init);
        if (cls) out.set(n.id.name, cls);
        else {
          // `const apis = await this.connect()`: what that function gives back, one or several by name
          const got = given(n.init);
          if (typeof got === "string") out.set(n.id.name, got);
          else if (got) for (const [k, v] of Object.entries(got)) out.set(`${n.id.name}.${k}`, v);
        }
      } else if (n.type === "VariableDeclarator" && n.id?.type === "ObjectPattern") {
        // `const { bookingApi } = await this.connect()`
        const got = given(n.init);
        if (got && typeof got !== "string")
          for (const p of n.id.properties) {
            const k = p.type === "Property" && !p.computed ? memberName(p.key) : undefined;
            const v = p.type === "Property" ? (p.value?.type === "AssignmentPattern" ? p.value.left : p.value) : undefined;
            if (k && v?.type === "Identifier" && Object.hasOwn(got, k)) out.set(v.name, got[k]!);
          }
      } else if (n.type === "PropertyDefinition" && !n.computed && n.key?.type === "Identifier") {
        const cls = typeName(n.typeAnnotation) ?? made(n.value);
        if (cls) out.set(`this.${n.key.name}`, cls);
      } else if (n.type === "TSParameterProperty") {
        const p = binding(n.parameter);
        const cls = p?.type === "Identifier" ? typeName(p.typeAnnotation) : undefined;
        if (cls) out.set(`this.${p.name}`, cls);
      } else if (isFunction(n)) {
        for (const raw of n.params ?? []) {
          const p = binding(raw);
          const cls = p?.type === "Identifier" ? typeName(p.typeAnnotation) : undefined;
          if (cls && !out.has(p.name)) out.set(p.name, cls);
        }
      }
    });
    return out;
  }

  /**
   * What this file's functions give back, when it's an instance or an object of instances (`return new Foo(cfg)`,
   * `return { a: new A(cfg), b }`): by the function's name, a class's method as `Class.method`. Syntactic,
   * as instancesIn is; a function of another file isn't looked at.
   */
  function returned(): Map<string, string | Record<string, string>> {
    if (returnedBy) return returnedBy;
    const out = (returnedBy = new Map<string, string | Record<string, string>>());
    const read = (name: string, fn: N, self?: string) => {
      if (!isFunction(fn) || !fn.body) return;
      let local: Map<string, string> | undefined;
      const cls = (e: N): string | undefined => {
        const x = unwrap(e);
        if (x?.type === "NewExpression" && unwrap(x.callee)?.type === "Identifier") return unwrap(x.callee).name;
        return x?.type === "Identifier" ? (local ??= instancesIn(fn.body, fn.params, self)).get(x.name) : undefined;
      };
      const of = (e: N): string | Record<string, string> | undefined => {
        let x = unwrap(e);
        if (x?.type === "AwaitExpression") x = unwrap(x.argument);
        if (x?.type !== "ObjectExpression") return cls(x);
        const o: Record<string, string> = {};
        for (const p of x.properties) {
          const k = p.type === "Property" && !p.computed ? memberName(p.key) : undefined;
          const c = k && cls(p.value);
          if (c) o[k!] = c;
        }
        return Object.keys(o).length ? o : undefined;
      };
      if (fn.body.type !== "BlockStatement") {
        const got = of(fn.body);
        if (got) out.set(name, got);
        return;
      }
      walk(fn.body, (n) => {
        if (isFunction(n)) return false;
        if (n.type !== "ReturnStatement" || out.has(name)) return;
        const got = of(n.argument);
        if (got) out.set(name, got);
      });
    };
    for (const st of program.body) {
      const d = st.type === "ExportNamedDeclaration" || st.type === "ExportDefaultDeclaration" ? st.declaration : st;
      if (d?.type === "FunctionDeclaration" && d.id) read(d.id.name, d);
      else if (d?.type === "VariableDeclaration") {
        for (const v of d.declarations) if (v.id?.type === "Identifier" && isFunction(unwrap(v.init))) read(v.id.name, unwrap(v.init));
      } else if (d?.type === "ClassDeclaration" && d.id) {
        for (const m of d.body.body) {
          const key = !m.computed ? memberName(m.key) : undefined;
          const fn = unwrap(m.value);
          if (key && key !== "constructor" && (m.type === "MethodDefinition" || m.type === "PropertyDefinition") && isFunction(fn)) read(`${d.id.name}.${key}`, fn, d.id.name);
        }
      }
    }
    return out;
  }

  /** `@Inject("USERS") private users: Users`: the token each field asks for. */
  function tokensOf(cls: N): Record<string, string> | undefined {
    const out: Record<string, string> = {};
    const read = (holder: N, name: string | undefined) => {
      for (const d of holder.decorators ?? []) {
        const call = unwrap(d.expression);
        const token = call?.type === "CallExpression" && unwrap(call.callee)?.name === "Inject" ? unwrap(call.arguments?.[0]) : undefined;
        if (name && token) out[name] = token.type === "Literal" ? `"${token.value}"` : token.type === "Identifier" ? token.name : "";
      }
    };
    for (const m of cls.body?.body ?? []) {
      if (m.type === "PropertyDefinition") read(m, memberName(m.key));
      else if (m.kind === "constructor") for (const p of m.value.params ?? []) if (p.type === "TSParameterProperty") read(p, memberName(p.parameter?.left ?? p.parameter));
    }
    return Object.keys(out).length ? out : undefined;
  }

  /** `inject(Foo)` (Angular): the class asked for. */
  function injected(e: N | undefined): string | undefined {
    const x = unwrap(e);
    const arg = x?.type === "CallExpression" && unwrap(x.callee)?.name === "inject" ? unwrap(x.arguments?.[0]) : undefined;
    return arg?.type === "Identifier" && /^[A-Z][a-z]/.test(arg.name) ? arg.name : undefined;
  }

  /** An argument written as a URL: `"/trips"`, `` `${API}/trips` ``, `ENDPOINTS.TRIPS`, `new URL(…)`. */
  function isUrlArg(e: N): boolean {
    const x = unwrap(e);
    if (x?.type === "Literal") return typeof x.value === "string" && /^(\/|https?:\/\/)/.test(x.value);
    if (x?.type === "TemplateLiteral") return /^(\/|https?:\/\/)/.test(x.quasis[0]?.value?.cooked || x.quasis[1]?.value?.cooked || "");
    if (x?.type === "NewExpression") return unwrap(x.callee)?.name === "URL";
    const o = x?.type === "CallExpression" ? unwrap(x.callee) : x;
    return o?.type === "MemberExpression" && /^[A-Z][A-Z0-9_]+$/.test(unwrap(o.object)?.name ?? "");
  }

  /** Calls / `new` made by module-level code (not inside functions, which are declarations or callbacks). */
  function moduleInvocations(stmts: N[]): RawRef[] {
    const refs: RawRef[] = [];
    const seen = new Set<string>();
    for (const stmt of stmts) {
      // Module-level code is the module's, callbacks and IIFEs included (`(async () => { … })()`,
      // `describe(…, () => …)`, `createFileRoute(…)({ loader: () => … })`, `columns = [{ render: … }]`);
      // the code of a declaration (a function, class, object or factory constant) is its own.
      walk(stmt, (n, anc) => {
        if (declarationNodes.has(n) || n.type === "ClassExpression") return false;
        if (n.type === "Identifier") {
          // a registry or a call's argument: `export const repo = { listTags, createTag }`, `[a, b]`, `app.use(handler)`
          if (isValueUse(n, anc.at(-1)) && !seen.has(`${n.name}.`)) {
            seen.add(`${n.name}.`);
            refs.push({ local: n.name });
          }
          return;
        }
        if (n.type !== "CallExpression" && n.type !== "NewExpression") return;
        const callee = unwrap(n.callee);
        let local: string | undefined;
        let member: string | undefined;
        if (callee?.type === "Identifier") local = callee.name;
        else if (callee?.type === "MemberExpression" && unwrap(callee.object)?.type === "Identifier" && !callee.computed) {
          local = unwrap(callee.object).name;
          member = callee.property.name;
        }
        if (!local || ui.isHook(member ?? local)) return;
        const key = `${local}.${member ?? ""}`;
        if (seen.has(key)) return;
        seen.add(key);
        refs.push({ local, member });
      });
    }
    return refs;
  }

  /**
   * Whether an identifier is a value used where it stands — a function or component passed, stored or
   * returned: a call's argument, in an array or object, a variable's or assignment's value, a
   * condition's branch, a returned value, a JSX attribute or child.
   */
  function isValueUse(n: N, parent: N | undefined): boolean {
    if (!parent) return false;
    switch (parent.type) {
      case "CallExpression":
      case "NewExpression":
        return parent.arguments?.includes(n);
      case "ArrayExpression":
      case "JSXExpressionContainer":
        return true;
      case "Property":
        return parent.value === n;
      case "VariableDeclarator":
        return parent.init === n;
      case "AssignmentExpression":
        return parent.right === n;
      case "ConditionalExpression":
        return parent.consequent === n || parent.alternate === n;
      case "LogicalExpression":
      case "ReturnStatement":
        return true;
      default:
        return false;
    }
  }

  function innerFn(name: string, fn: N, nameNode: N): RawFn {
    return {
      name,
      isAsync: !!fn.async,
      params: fn.params.map(paramDef),
      returnType: fn.returnType ? src.slice(fn.returnType.typeAnnotation, 160) : undefined,
      loc: src.loc(nameNode.start),
      pos: nameNode.start,
    };
  }

  function hookUsage(call: N, local: string, member: string | undefined, anc: N[]): RawHook {
    let assignedTo: string | undefined;
    const bindingPositions: number[] = [];
    const bindingNames: string[] = [];
    let arrayPattern = false;
    let i = anc.length - 1;
    while (i >= 0 && (anc[i].type === "AwaitExpression" || anc[i].type === "TSAsExpression" || anc[i].type === "TSNonNullExpression")) i--;
    const parent = anc[i];
    if (parent?.type === "VariableDeclarator" && parent.id) {
      assignedTo = src.slice(parent.id, 80);
      const id = parent.id;
      if (id.type === "Identifier") {
        bindingPositions.push(id.start);
        bindingNames.push(id.name);
      }
      else {
        arrayPattern = id.type === "ArrayPattern";
        walk(id, (b, a) => {
          // Only binding identifiers (values), not object keys.
          const p = a[a.length - 1];
          if (p?.type === "AssignmentPattern" && p.right === b) return false;
          if (b.type === "Identifier" && !(p?.type === "Property" && p.key === b)) {
            bindingPositions.push(b.start);
            bindingNames.push(b.name);
          }
          if (b.type === "TSTypeAnnotation") return false;
        });
      }
    }
    return {
      hook: member ? `${local}.${member}` : local,
      local,
      member,
      args: (call.arguments ?? []).map((a: N) => src.slice(a, 80)),
      assignedTo,
      loc: src.loc(call.start),
      bindingPositions,
      bindingNames,
      arrayPattern,
      calleePos: unwrap(call.callee).type === "MemberExpression" ? unwrap(call.callee).property.start : unwrap(call.callee).start,
    };
  }

  // a component file: its declaration's props and template
  if (sfc) {
    const own = out.exports.find((e) => e.exported === "default")?.local;
    const decl = out.decls.find((d) => d.local === own && d.kind !== "type");
    if (decl) sfc.finish(decl, out, { src, propsOfType: (type) => propsOf({ type: "Identifier", typeAnnotation: { typeAnnotation: type } }) });
  }

  // ---- module-level JSX ------------------------------------------------------------------
  const loose = program.body.filter(
    (s: N) =>
      s.type === "ExpressionStatement" ||
      (s.type === "VariableDeclaration" && s.declarations.some((d: N) => d.init && !isFunction(unwrap(d.init)))),
  );
  if (loose.length || program.body.some((s: N) => s.type === "ExportDefaultDeclaration" || s.type === "ExportNamedDeclaration")) {
    const exported = program.body.flatMap((s: N) => {
      if (s.type === "ExportDefaultDeclaration") return isFunction(unwrap(s.declaration)) || s.declaration?.type === "ClassDeclaration" ? [] : [s.declaration];
      // export const store = createStore();  (function-valued exports are declarations, skipped by the walker)
      if (s.type === "ExportNamedDeclaration" && s.declaration?.type === "VariableDeclaration") return [s.declaration];
      return [];
    });
    out.moduleCalls = moduleInvocations([...loose, ...exported]);
    if (!out.moduleCalls.length) delete out.moduleCalls;
  }
  const looseJsx = [
    ...loose,
    ...program.body.filter((st: N) => st.type === "ExportNamedDeclaration" && st.declaration?.type === "VariableDeclaration").map((st: N) => st.declaration),
  ];
  if (looseJsx.length) {
    const r = ui.loose(looseJsx, (n) => declarationNodes.has(n));
    if (r.tree.length) {
      out.moduleTree = r.tree;
      out.moduleRenders = r.renders;
    }
  }

  for (const h of EXTRACT_HOOKS) h.program?.(program, out, tools);

  // ---- resolve imports ----------------------------------------------------------------------
  for (const imp of out.imports) {
    imp.resolved = resolve(absPath, imp.specifier);
    if (imp.template && imp.resolved.kind === "asset" && TEMPLATE_EXT.test(imp.resolved.path)) imp.resolved = { kind: "local", path: imp.resolved.path };
  }

  return out;
}

export type { FileExtract, ImportRecord, ExportRecord };
