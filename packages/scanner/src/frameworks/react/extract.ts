import type { DeclKind, RawJsxNode, RawRef } from "../../extract/types.ts";
import { calleeName, containsJsx, HOOK_RE, isFunction, type N, type SourceText, unwrap, walk } from "../../extract/util.ts";
import type { ComponentModel, ComponentSession, DeclCandidate, ExtractHooks } from "../extract.ts";
import { JsxAnalyzer } from "./jsx.ts";

/*
 * React's components in a file: function / class / wrapped / factory-made components, hooks, render
 * trees (with the condition stack, jsx.ts), props, the components module-level code renders.
 */

const WRAPPERS = /^(memo|forwardRef|observer|styled|withRouter|connect|cache|unstable_cache)$/;
const COMPONENT_BASES = /^(React\.)?(Component|PureComponent)$/;
const INNER_FN_HOOKS = /^(useCallback|useMemo|useEvent|useEffectEvent)$/;

/** `Object.assign(…)`. */
function isObjectAssign(call: N): boolean {
  const callee = unwrap(call?.callee);
  return callee?.type === "MemberExpression" && unwrap(callee.object)?.name === "Object" && callee.property?.name === "assign";
}

/** A function argument that renders JSX (`createPolymorphicWrapper('Button', (props, ref) => <MantineButton …/>)`). */
const jsxFunctionArg = (call: N): N | undefined => (call?.arguments ?? []).map(unwrap).find((a: N) => isFunction(a) && containsJsx(a.body));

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

function session(src: SourceText): ComponentSession {
  const jsx = new JsxAnalyzer(src);
  return {
    unwrapWrapper: unwrapWrapperCall,
    isFactory(name, init) {
      if (init?.type === "CallExpression") return isFactoryComponent(name, init);
      // const Title = styled.h1`…`
      return init?.type === "TaggedTemplateExpression" && /^[A-Z]/.test(name);
    },
    classify(c: DeclCandidate, directives, fileUseServer): DeclKind {
      const isAsync = !!c.fn?.async;
      const isClassComponent = c.cls && COMPONENT_BASES.test(src.slice(c.cls.superClass ?? null));
      if (c.factory) return "component";
      if (c.obj) return "function";
      if (directives.includes("use server") || (fileUseServer && isAsync)) return "serverAction";
      if (HOOK_RE.test(c.local)) return "hook";
      if (isClassComponent || (c.fn && (c.wrapped || containsJsx(c.fn.body)) && /^[A-Z]|^default$/.test(c.local))) return "component";
      if (c.fn && containsJsx(c.fn.body)) return "component";
      return "function";
    },
    render(c, kind) {
      let tree: RawJsxNode[] = [];
      let renders: RawRef[] = [];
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
        } else if (wrappedElement) tree = [wrappedElement];
      }
      // JSX the tree doesn't reach — in the component's own helpers and callbacks (`const row = (x) => <Row …/>`,
      // `renderItem={() => <Item/>}`), or an object constant's members — still renders.
      for (const ref of jsxRefsIn(c.fn?.body ?? c.cls?.body ?? c.obj)) {
        if (!renders.some((r) => r.local === ref.local && r.member === ref.member)) renders.push({ ...ref, conditions: [] });
      }
      const propsParam = kind === "component" && c.fn?.params[0] ? c.fn.params[0] : factoryFn?.params?.[0];
      return { tree, renders, propsParam };
    },
    isHook: (name) => HOOK_RE.test(name),
    innerFunction(init) {
      if (init?.type !== "CallExpression") return undefined;
      const name = calleeName(init) ?? "";
      if (!INNER_FN_HOOKS.test(name) || name === "useMemo") return undefined;
      const fn = unwrap(init.arguments?.[0]);
      return isFunction(fn) ? fn : undefined;
    },
    loose: (stmts, isDecl) => jsx.analyzeLoose(stmts, isDecl),
  };
}

export const reactComponents: ComponentModel = { id: "react", session };

/** React's own navigation and lazy imports: `<a href="/x">`, `lazy(() => import("./X"))`. */
export const reactExtract: ExtractHooks = {
  id: "react",
  navigation(n, add, pathOf) {
    if (n.type !== "JSXOpeningElement" || n.name?.type !== "JSXIdentifier" || (n.name.name !== "a" && n.name.name !== "A")) return;
    const href = n.attributes?.find((a: N) => a.type === "JSXAttribute" && a.name?.name === "href");
    const v = href?.value;
    add("link", v?.type === "JSXExpressionContainer" ? pathOf(v.expression) : pathOf(v));
  },
  dynamicImport: (callee) => (callee === "lazy" ? "lazy" : undefined),
};
