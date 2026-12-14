import type { ImportType, ParamDef, PropDef, TypeParam, Navigation } from "@rae/schema";
import { parseSync } from "oxc-parser";
import { EXTRACT_HOOKS, type ExtractTools } from "../frameworks/extract.ts";
import { JsxAnalyzer } from "./jsx.ts";
import type {
  DeclExtract,
  DeclKind,
  ExportRecord,
  FileExtract,
  ImportName,
  ImportRecord,
  RawFn,
  RawHook,
  RawJsxNode,
  RawRef,
  Resolved,
} from "./types.ts";
import { codeHash, containsJsx, HOOK_RE, isFunction, memberName, type N, SourceText, unwrap, walk } from "./util.ts";

export type ResolveFn = (fromFile: string, specifier: string) => Resolved;

const WRAPPERS = /^(memo|forwardRef|observer|styled|withRouter|connect|cache|unstable_cache)$/;

/** `Object.assign(…)`. */
function isObjectAssign(call: N): boolean {
  const callee = unwrap(call?.callee);
  return callee?.type === "MemberExpression" && unwrap(callee.object)?.name === "Object" && callee.property?.name === "assign";
}

/** A function argument that renders JSX (`createPolymorphicWrapper('Button', (props, ref) => <MantineButton …/>)`). */
const jsxFunctionArg = (call: N): N | undefined => (call?.arguments ?? []).map(unwrap).find((a: N) => isFunction(a) && containsJsx(a.body));
const COMPONENT_BASES = /^(React\.)?(Component|PureComponent)$/;

function langOf(path: string): "ts" | "tsx" | "jsx" {
  if (path.endsWith(".tsx")) return "tsx";
  if (/\.[mc]?ts$/.test(path)) return "ts";
  return "jsx";
}

interface Candidate {
  local: string;
  fn?: N; // function node
  cls?: N; // class node
  /** An object constant with functions in it (`const api = { get: async () => … }`): its members' code is its. */
  obj?: N;
  /** A component a factory makes (`const Stack = wrapComponent(MantineStack)`, `` styled.div`…` ``): the call. */
  factory?: N;
  nameNode?: N;
  wrapped: boolean;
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
  const tools: ExtractTools = { src };
  const result = parseSync(absPath, text, { lang: langOf(absPath), preserveParens: false });
  const program = result.program as N;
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
    walk(root, (n) => {
      if (n.type === "JSXOpeningElement") {
        const tag = n.name?.type === "JSXIdentifier" ? n.name.name : n.name?.type === "JSXMemberExpression" ? n.name.property?.name : undefined;
        if (tag !== "Link" && tag !== "a" && tag !== "NextLink") return;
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
        else if (name === "fetch") add("fetch", pathOf(arg));
      }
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
        } else if (inner?.type === "CallExpression") {
          const wrapped = unwrapWrapperCall(inner);
          if (wrapped?.type === "Identifier") {
            out.exports.push({ exported: "default", local: wrapped.name });
          } else if (isFunction(wrapped)) {
            const local = wrapped.id?.name ?? "default";
            out.exports.push({ exported: "default", local });
            candidates.push({ local, fn: wrapped, wrapped: true });
          }
        }
        break;
      }
      default:
        collectDecl(stmt);
    }
  }

  /**
   * Whether `const Name = factory(…)` makes a component: a PascalCase name (not ALL_CAPS), and a
   * component-making callee (`wrapComponent`, `createComponent`, `styled`), or `Object.assign` onto
   * a component (`Button = Object.assign(ButtonRoot, { Group })`) — also onto one a call makes
   * (`Menu = Object.assign(wrapComponent(MantineMenu), { Item })`) — or any call handed a function
   * that renders JSX (`createPolymorphicWrapper('Button', (props, ref) => <MantineButton …/>)`).
   * `Object.keys(…)`, `createContext()`, `z.object()` and the like don't.
   */
  function isFactoryComponent(name: string, call: N): boolean {
    if (!/^[A-Z][a-z0-9]*[a-z]/.test(name)) return false;
    const callee = unwrap(call.callee);
    if (isObjectAssign(call)) {
      const arg = unwrap(call.arguments?.[0]);
      return (arg?.type === "Identifier" && /^[A-Z][a-z]/.test(arg.name)) || isFunction(arg) || (arg?.type === "CallExpression" && isFactoryComponent(name, arg));
    }
    if (/component|styled|^wrap/i.test(calleeName(call) ?? "") && !(callee?.type === "MemberExpression" && unwrap(callee.object)?.name === "Object")) return true;
    if (jsxFunctionArg(call)) return true;
    // a wrapper around a function that renders JSX (`forwardRef(memo((p) => <X />))`)
    const wrapped = unwrapWrapperCall(call);
    return isFunction(wrapped) && containsJsx(wrapped.body);
  }

  function unwrapWrapperCall(call: N): N | undefined {
    let cur = call;
    while (cur?.type === "CallExpression") {
      const callee = unwrap(cur.callee);
      const name = callee?.type === "MemberExpression" ? callee.property?.name : callee?.name;
      if (!name || !WRAPPERS.test(name)) return undefined;
      cur = unwrap(cur.arguments?.[0]);
      // connect(mapState)(Component) → callee is itself a call; handled by loop on callee below
    }
    return cur;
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
          const init = unwrap(d.init);
          if (isFunction(init)) {
            candidates.push({ local: d.id.name, fn: init, nameNode: d.id, wrapped: false });
          } else if (init?.type === "ClassExpression") {
            candidates.push({ local: d.id.name, cls: init, nameNode: d.id, wrapped: false });
          } else if (init?.type === "CallExpression") {
            const wrapped = unwrapWrapperCall(init);
            if (wrapped?.type === "Identifier") out.aliases[d.id.name] = wrapped.name;
            else if (isFunction(wrapped)) candidates.push({ local: d.id.name, fn: wrapped, nameNode: d.id, wrapped: true });
            else if (isFactoryComponent(d.id.name, init)) candidates.push({ local: d.id.name, factory: init, nameNode: d.id, wrapped: false });
          } else if (init?.type === "TaggedTemplateExpression" && /^[A-Z]/.test(d.id.name)) {
            // const Title = styled.h1`…`
            candidates.push({ local: d.id.name, factory: init, nameNode: d.id, wrapped: false });
          } else if (init?.type === "ObjectExpression" && init.properties.some((p: N) => p.type === "Property" && (p.method || isFunction(unwrap(p.value))))) {
            candidates.push({ local: d.id.name, obj: init, nameNode: d.id, wrapped: false });
          }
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
  walk(program, (n, anc) => {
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
        if (name === "lazy") type = "lazy";
        else if (name === "dynamic" || name === "loadable") type = "next-dynamic";
        else continue;
        const decl = anc[i - 1];
        if (decl?.type === "VariableDeclarator" && decl.id?.type === "Identifier") bindTo = decl.id.name;
        break;
      }
      if (isFunction(a) && !(anc[i - 1]?.type === "CallExpression")) break;
    }
    addImport(srcNode.value, type, bindTo ? [{ imported: "default", local: bindTo }] : []);
    return false;
  });

  // ---- analyze decl candidates ------------------------------------------------------------
  const jsx = new JsxAnalyzer(src);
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
    let kind: DeclKind;
    let tree: DeclExtract["renderTree"] = [];
    let renders: RawRef[] = [];

    const isClassComponent = c.cls && COMPONENT_BASES.test(src.slice(c.cls.superClass ?? null));
    if (c.factory) kind = "component";
    else if (c.obj) kind = "function";
    else if (directives.includes("use server") || (fileUseServer && isAsync)) kind = "serverAction";
    else if (HOOK_RE.test(c.local)) kind = "hook";
    else if (isClassComponent || (c.fn && (c.wrapped || containsJsx(c.fn.body)) && /^[A-Z]|^default$/.test(c.local))) kind = "component";
    else if (c.fn && containsJsx(c.fn.body)) kind = "component";
    else kind = "function";

    if (kind === "component" && (c.cls || c.fn)) {
      const r = c.cls ? jsx.analyzeClass(c.cls) : jsx.analyzeFunction(c.fn);
      tree = r.tree;
      renders = r.renders;
    }
    // A factory-made component renders what it wraps (`wrapComponent(MantineStack)`), through
    // `Object.assign(…)` and nested calls; a function it's handed that renders JSX is its render
    // (`createPolymorphicWrapper('Button', (props, ref) => <MantineButton …/>)`), its props too.
    let factoryFn: N | undefined;
    let wrappedElement: RawJsxNode | undefined;
    if (c.factory?.type === "CallExpression") {
      const visit = (call: N, depth: number) => {
        if (depth > 4) return;
        const inner = isObjectAssign(call) ? [unwrap(call.arguments?.[0])] : (call.arguments ?? []).map(unwrap);
        const arg = inner[0];
        // what it wraps is also its one element (`wrapComponent(MantineAppShell)` reads as `<MantineAppShell />`):
        // the views name it by that tag, not by its package or file
        const asElement = (tag: string, ref: { local: string; member?: string }) => {
          if (!wrappedElement) wrappedElement = { tag, native: false, ref, props: [], conditions: [], loc: src.loc(arg.start), children: [] };
        };
        if (arg?.type === "Identifier" && /^[A-Z]/.test(arg.name)) {
          renders.push({ local: arg.name, conditions: [] });
          asElement(arg.name, { local: arg.name });
        } else if (arg?.type === "MemberExpression" && !arg.computed && unwrap(arg.object)?.type === "Identifier") {
          renders.push({ local: unwrap(arg.object).name, member: arg.property.name, conditions: [] });
          asElement(`${unwrap(arg.object).name}.${arg.property.name}`, { local: unwrap(arg.object).name, member: arg.property.name });
        }
        for (const a of inner) {
          if (!factoryFn && isFunction(a) && containsJsx(a.body)) factoryFn = a;
          else if (a?.type === "CallExpression") visit(a, depth + 1);
        }
      };
      visit(c.factory, 0);
      if (factoryFn) {
        const r = jsx.analyzeFunction(factoryFn);
        tree = r.tree;
        for (const ref of r.renders) if (!renders.some((x) => x.local === ref.local && x.member === ref.member)) renders.push(ref);
      }
      else if (wrappedElement) tree = [wrappedElement];
    }
    // JSX the tree doesn't reach — in the component's own helpers and callbacks (`const row = (x) => <Row …/>`,
    // `renderItem={() => <Item/>}`), or an object constant's members — still renders.
    for (const ref of jsxRefsIn(c.fn?.body ?? c.cls?.body ?? c.obj)) {
      if (!renders.some((r) => r.local === ref.local && r.member === ref.member)) renders.push({ ...ref, conditions: [] });
    }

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
    if (kind === "component" && c.fn?.params[0]) decl.props = propsOf(c.fn.params[0]);
    else if (factoryFn?.params?.[0]) decl.props = propsOf(factoryFn.params[0]);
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
    collectBody(body, decl, c.fn?.params);
    const navs = navigationsIn(body);
    if (navs.length) decl.navigations = navs;
    for (const h of EXTRACT_HOOKS) h.declBody?.(body, c.fn, decl, tools);
    if (c.cls) decl.functions = classMethods(c.cls);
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
      const fn = m.type === "MethodDefinition" ? m.value : m.type === "PropertyDefinition" && isFunction(m.value) ? m.value : undefined;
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

  function collectBody(body: N, decl: DeclExtract, params?: N[]) {
    if (!body) return;
    const seenCalls = new Set<string>();
    // Inner functions: top-level statements of the body.
    if (body.type === "BlockStatement") {
      for (const s of body.body) {
        if (s.type === "FunctionDeclaration" && s.id) decl.functions.push(innerFn(s.id.name, s, s.id));
        else if (s.type === "VariableDeclaration") {
          for (const d of s.declarations) {
            if (d.id?.type !== "Identifier" || !d.init) continue;
            const init = unwrap(d.init);
            if (isFunction(init)) decl.functions.push(innerFn(d.id.name, init, d.id));
            else if (init?.type === "CallExpression" && /^(useCallback|useMemo|useEvent|useEffectEvent)$/.test(calleeName(init) ?? "")) {
              const fn = unwrap(init.arguments?.[0]);
              if (isFunction(fn) && calleeName(init) !== "useMemo") decl.functions.push(innerFn(d.id.name, fn, d.id));
            }
          }
        }
      }
    }

    // what instances are (syntactically: `x = new Foo()`, `x: Foo`, a class's `foo: Foo` / `foo = new
    // Foo()` field or `constructor(private foo: Foo)`): a call through one (`x.m()`, `this.foo.m()`) is Foo's m
    const instances = instancesIn(body, params);
    // in a class: the method (or field) each call is made from
    const inClass = body.type === "ClassBody";
    const methodOf = (anc: N[]): string | undefined => {
      if (!inClass) return undefined;
      for (let i = anc.length - 1; i >= 0; i--) {
        const a = anc[i];
        if ((a.type === "MethodDefinition" || a.type === "PropertyDefinition") && anc[i - 1] === body) return memberName(a.key);
      }
      return undefined;
    };
    walk(body, (n, anc) => {
      if (n.type === "NewExpression") {
        // new Foo() invokes the Foo declaration.
        const callee = unwrap(n.callee);
        const at = methodOf(anc);
        const key = `${callee?.name}.@${at ?? ""}`;
        if (callee?.type === "Identifier" && !seenCalls.has(key)) {
          seenCalls.add(key);
          decl.calls.push({ local: callee.name, line: src.loc(n.start).line, in: at });
        }
      } else if (n.type === "CallExpression") {
        const callee = unwrap(n.callee);
        let local: string | undefined;
        let member: string | undefined;
        let via: string | undefined;
        if (callee?.type === "Identifier") local = callee.name;
        else if (callee?.type === "MemberExpression" && !callee.computed && callee.property?.type === "Identifier") {
          const obj = unwrap(callee.object);
          member = callee.property.name;
          if (obj?.type === "Identifier") {
            local = obj.name;
            const cls = instances.get(obj.name);
            if (cls) [local, via] = [cls, obj.name];
          } else if (obj?.type === "MemberExpression" && unwrap(obj.object)?.type === "ThisExpression" && !obj.computed && obj.property?.type === "Identifier") {
            const cls = instances.get(`this.${obj.property.name}`);
            if (cls) [local, via] = [cls, `this.${obj.property.name}`];
          }
        }
        if (!local) return;
        const fnName = member ?? local;
        if (HOOK_RE.test(fnName)) {
          decl.hooks.push(hookUsage(n, local, member, anc));
        } else {
          const at = methodOf(anc);
          const key = `${local}.${member ?? ""}@${at ?? ""}`;
          if (!seenCalls.has(key)) {
            seenCalls.add(key);
            decl.calls.push({ local, member, line: src.loc(n.start).line, in: at, via });
          }
        }
      } else if (n.type === "Identifier" && !seenCalls.has(`${n.name}.`)) {
        // a function passed or stored as a value: items.map(format), useReducer(reducer), [a, b], { onDone: done }
        if (isValueUse(n, anc.at(-1))) {
          seenCalls.add(`${n.name}.`);
          decl.calls.push({ local: n.name, line: src.loc(n.start).line });
        }
      } else if (n.type === "JSXAttribute" && n.value?.type === "JSXExpressionContainer") {
        // <form action={addTodo}> / onClick={handler} — direct references count as calls.
        const e = unwrap(n.value.expression);
        if (e?.type === "Identifier" && !seenCalls.has(`${e.name}.`)) {
          seenCalls.add(`${e.name}.`);
          decl.calls.push({ local: e.name, line: src.loc(e.start).line });
        }
      }
    });
  }

  /**
   * Instances in a body, syntactically: a variable or parameter → the class it is (`x = new Foo()`,
   * `x: Foo`), a class's fields as `this.<name>` (`foo: Foo`, `foo = new Foo()`, `constructor(private
   * foo: Foo)`). Only a plain type name counts (`Foo`, not `Foo[]` or `Foo | null`).
   */
  function instancesIn(body: N, params: N[] = []): Map<string, string> {
    const out = new Map<string, string>();
    const typeName = (ann: N | undefined): string | undefined => {
      const t = ann?.typeAnnotation;
      return t?.type === "TSTypeReference" && t.typeName?.type === "Identifier" && !t.typeArguments ? t.typeName.name : undefined;
    };
    const made = (init: N | undefined): string | undefined => {
      const e = unwrap(init);
      return e?.type === "NewExpression" && unwrap(e.callee)?.type === "Identifier" ? unwrap(e.callee).name : undefined;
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
        if (!local || HOOK_RE.test(member ?? local)) return;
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

  /** Every component tag (`<Foo>`, `<Lib.Foo>`) anywhere under `node`, nested functions included. */
  function jsxRefsIn(node: N): RawRef[] {
    const refs: RawRef[] = [];
    if (!node) return refs;
    walk(node, (n) => {
      if (n.type !== "JSXOpeningElement") return;
      const name = n.name;
      if (name?.type === "JSXIdentifier" && /^[A-Z]/.test(name.name)) refs.push({ local: name.name });
      else if (name?.type === "JSXMemberExpression" && name.object?.type === "JSXIdentifier") refs.push({ local: name.object.name, member: name.property.name });
    });
    return refs.filter((r, i) => refs.findIndex((o) => o.local === r.local && o.member === r.member) === i);
  }

  function calleeName(call: N): string | undefined {
    const c = unwrap(call.callee);
    return c?.type === "Identifier" ? c.name : c?.type === "MemberExpression" ? c.property?.name : undefined;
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
    const r = jsx.analyzeLoose(looseJsx, (n) => declarationNodes.has(n));
    if (r.tree.length) {
      out.moduleTree = r.tree;
      out.moduleRenders = r.renders;
    }
  }

  // ---- resolve imports ----------------------------------------------------------------------
  for (const imp of out.imports) imp.resolved = resolve(absPath, imp.specifier);

  return out;
}

export type { FileExtract, ImportRecord, ExportRecord };
