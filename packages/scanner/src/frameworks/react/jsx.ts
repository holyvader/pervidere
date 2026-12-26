import type { Condition, JsxProp } from "@pervidere/schema";
import type { RawJsxNode, RawRef } from "../../extract/types.ts";
import { containsJsx, isFunction, type N, type SourceText, unwrap, walk } from "../../extract/util.ts";

const MAP_METHODS = new Set(["map", "flatMap"]);
const FRAGMENTS = new Set(["Fragment", "React.Fragment"]);

interface VarEntry {
  expr: N;
  conds: Condition[];
}
type Vars = Map<string, VarEntry[]>;

/**
 * Builds the render tree of a function body, tracking the conditions that must hold
 * for each element to render (&&, ternaries, early returns, switch cases, .map, ...).
 */
export class JsxAnalyzer {
  /** The component's own props while its body is read: their local names (`{ header: top }` → top), and the props object's name (`props`, `this.props`). */
  private own: { locals: Map<string, string>; obj?: string } = { locals: new Map() };

  /** Solid's own elements are conditions here (`<Show when>`, `<For each>`). */
  private solid: boolean;

  constructor(private src: SourceText) {
    this.solid = /<(?:Show|Match)\s[^>]*?\bwhen=|<(?:For|Index)\s[^>]*?\beach=/.test(src.text);
  }

  analyzeFunction(fn: N, propsObj?: string): { tree: RawJsxNode[]; renders: RawRef[] } {
    const tree: RawJsxNode[] = [];
    const before = this.own;
    this.own = propsObj ? { locals: new Map(), obj: propsObj } : this.propsOf(fn.params?.[0]);
    try {
      this.visitFnBody(fn, [], tree, new Map(), 0);
    } finally {
      this.own = before;
    }
    return { tree, renders: this.collectRenders(tree) };
  }

  /** A component's first parameter: `props`, or `{ header, footer: bottom = null, ...rest }`. */
  private propsOf(param: N): { locals: Map<string, string>; obj?: string } {
    const locals = new Map<string, string>();
    let p = param;
    if (p?.type === "AssignmentPattern") p = p.left;
    if (p?.type === "Identifier") return { locals, obj: p.name };
    if (p?.type !== "ObjectPattern") return { locals };
    let obj: string | undefined;
    for (const prop of p.properties ?? []) {
      if (prop.type === "RestElement" && prop.argument?.type === "Identifier") obj = prop.argument.name;
      if (prop.type !== "Property" || prop.computed) continue;
      const key = prop.key?.type === "Identifier" ? prop.key.name : prop.key?.type === "Literal" ? String(prop.key.value) : undefined;
      let value = prop.value;
      if (value?.type === "AssignmentPattern") value = value.left;
      if (key && value?.type === "Identifier") locals.set(value.name, key);
    }
    return { locals, obj };
  }

  /** The prop of its own an expression is (`header`, `props.header`, `this.props.header`), if it is one. */
  private slotOf(e: N): string | undefined {
    e = unwrap(e);
    if (e?.type === "Identifier") return this.own.locals.get(e.name);
    if (e?.type !== "MemberExpression" || e.computed || e.property?.type !== "Identifier" || !this.own.obj) return undefined;
    const o = unwrap(e.object);
    const objName = o?.type === "Identifier" ? o.name : o?.type === "MemberExpression" && unwrap(o.object)?.type === "ThisExpression" && o.property?.name === "props" ? "this.props" : undefined;
    return objName === this.own.obj ? e.property.name : undefined;
  }

  /** A placeholder for a prop the component renders here (`{header}`). */
  private slotNode(e: N, name: string, conds: Condition[]): RawJsxNode {
    return { tag: `{${name}}`, native: true, props: [], conditions: conds, loc: this.src.loc(e.start), children: [], slot: name };
  }

  /** Module-level JSX (e.g. `createRoot(el).render(<App />)`), outside of any declaration. */
  analyzeLoose(stmts: N[], isDeclaration: (n: N) => boolean = () => false): { tree: RawJsxNode[]; renders: RawRef[] } {
    const tree: RawJsxNode[] = [];
    for (const stmt of stmts) {
      // module-level code, callbacks and IIFEs included (`it(…, () => render(<App />))`), but not a
      // declaration's own code
      walk(stmt, (n) => {
        if (isDeclaration(n) || n.type === "ClassDeclaration" || n.type === "ClassExpression") return false;
        if (n.type === "JSXElement" || n.type === "JSXFragment") {
          this.visitExpr(n, [], tree, new Map(), 0);
          return false;
        }
      });
    }
    return { tree, renders: this.collectRenders(tree) };
  }

  private collectRenders(tree: RawJsxNode[]): RawRef[] {
    const renders: RawRef[] = [];
    const collect = (nodes: RawJsxNode[], acc: Condition[]) => {
      for (const n of nodes) {
        // fresh `{ kind, expr }` copies: `at` / `side` belong to the render tree only, never to edges (review A29)
        const conds = n.conditions.length ? [...acc, ...n.conditions.map((c) => ({ kind: c.kind, expr: c.expr }))] : acc;
        if (n.ref) renders.push({ local: n.ref.local, member: n.ref.member, conditions: conds });
        collect(n.children, conds);
      }
    };
    collect(tree, []);
    return renders;
  }

  /** For class components: analyze the `render()` method. */
  analyzeClass(cls: N): { tree: RawJsxNode[]; renders: RawRef[] } {
    const render = cls.body?.body?.find(
      (m: N) => m.type === "MethodDefinition" && m.key?.name === "render" && isFunction(m.value),
    );
    return render ? this.analyzeFunction(render.value, "this.props") : { tree: [], renders: [] };
  }

  private visitFnBody(fn: N, conds: Condition[], out: RawJsxNode[], vars: Vars, depth: number) {
    const body = fn.body;
    if (!body) return;
    if (body.type !== "BlockStatement") this.visitExpr(body, conds, out, vars, depth);
    else this.walkStatements(body.body, conds, out, new Map(vars), depth, conds.length);
  }

  /** Returns true if the statement list always returns. */
  private walkStatements(
    stmts: N[],
    conds: Condition[],
    out: RawJsxNode[],
    vars: Vars,
    depth: number,
    base: number,
  ): boolean {
    let current = conds;
    for (const stmt of stmts) {
      switch (stmt.type) {
        case "ReturnStatement":
          if (stmt.argument) this.visitExpr(stmt.argument, current, out, vars, depth);
          return true;
        case "IfStatement": {
          const test = this.src.slice(stmt.test);
          const at = this.src.loc(stmt.start);
          const thenReturns = this.walkStatements(
            [stmt.consequent],
            [...current, { kind: "if", expr: test, at, side: 0 }],
            out,
            vars,
            depth, base);
          let elseReturns = false;
          if (stmt.alternate) {
            elseReturns = this.walkStatements(
              [stmt.alternate],
              [...current, { kind: "if", expr: `!(${test})`, at, side: 1 }],
              out,
              vars,
              depth, base);
          }
          if (thenReturns && elseReturns) return true;
          // past an `if` whose then returns, the else arm (1) was taken; past a returning else, the then arm (0)
          if (thenReturns) current = [...current, { kind: "early-return", expr: test, at, side: 1 }];
          else if (elseReturns) current = [...current, { kind: "early-return", expr: `!(${test})`, at, side: 0 }];
          break;
        }
        case "SwitchStatement": {
          const disc = this.src.slice(stmt.discriminant);
          const at = this.src.loc(stmt.start);
          for (const c of stmt.cases) {
            const expr = c.test ? `${disc} === ${this.src.slice(c.test)}` : `default`;
            this.walkStatements(c.consequent, [...current, { kind: "switch-case", expr, at }], out, vars, depth, base);
          }
          break;
        }
        case "BlockStatement":
          if (this.walkStatements(stmt.body, current, out, vars, depth, base)) return true;
          break;
        case "TryStatement":
          if (stmt.block && this.walkStatements(stmt.block.body, current, out, vars, depth, base)) return true;
          break;
        case "VariableDeclaration":
          for (const d of stmt.declarations) {
            if (d.id?.type === "Identifier" && d.init && !isFunction(unwrap(d.init)) && containsJsx(d.init)) {
              vars.set(d.id.name, [{ expr: d.init, conds: [] }]);
            } else if (d.id?.type === "Identifier") {
              vars.delete(d.id.name);
            }
          }
          break;
        case "ExpressionStatement": {
          const e = stmt.expression;
          if (e?.type === "AssignmentExpression" && e.left?.type === "Identifier" && containsJsx(e.right)) {
            const list = vars.get(e.left.name) ?? [];
            // Conditions relative to the function root; stored so they can be re-applied on use.
            list.push({ expr: e.right, conds: current.slice(base) });
            vars.set(e.left.name, list);
          }
          break;
        }
        default:
          break;
      }
    }
    return false;
  }

  private visitExpr(e: N, conds: Condition[], out: RawJsxNode[], vars: Vars, depth: number): void {
    e = unwrap(e);
    if (!e) return;
    switch (e.type) {
      case "JSXElement":
        if (this.solid && this.flow(e, conds, out, vars, depth)) return;
        out.push(this.element(e, conds, vars, depth));
        return;
      case "JSXFragment": {
        const children: RawJsxNode[] = [];
        this.visitChildren(e.children, children, vars, depth);
        out.push({
          tag: "Fragment",
          native: true,
          props: [],
          conditions: conds,
          loc: this.src.loc(e.start),
          children,
        });
        return;
      }
      case "LogicalExpression": {
        const left = this.src.slice(e.left);
        const at = this.src.loc(e.start);
        if (e.operator === "&&") {
          this.visitExpr(e.right, [...conds, { kind: "and", expr: left, at }], out, vars, depth);
        } else {
          this.visitExpr(e.left, conds, out, vars, depth);
          this.visitExpr(e.right, [...conds, { kind: "or", expr: `!(${left})`, at }], out, vars, depth);
        }
        return;
      }
      case "ConditionalExpression": {
        const test = this.src.slice(e.test);
        const at = this.src.loc(e.start);
        this.visitExpr(e.consequent, [...conds, { kind: "ternary-true", expr: test, at }], out, vars, depth);
        this.visitExpr(e.alternate, [...conds, { kind: "ternary-false", expr: test, at }], out, vars, depth);
        return;
      }
      case "CallExpression": {
        const callee = unwrap(e.callee);
        if (callee?.type === "MemberExpression" && MAP_METHODS.has(callee.property?.name)) {
          const cb = unwrap(e.arguments?.[0]);
          if (isFunction(cb)) {
            const params = cb.params.map((p: N) => this.src.slice(p, 40)).join(", ");
            this.visitFnBody(
              cb,
              [...conds, { kind: "map", expr: `${this.src.slice(callee.object, 80)}.${callee.property.name}((${params}) => …)`, at: this.src.loc(cb.start) }],
              out,
              vars,
              depth,
            );
          }
        }
        return;
      }
      case "ArrowFunctionExpression":
      case "FunctionExpression":
        this.visitFnBody(e, [...conds, { kind: "render-prop", expr: this.paramsText(e), at: this.src.loc(e.start) }], out, vars, depth);
        return;
      case "ArrayExpression":
        for (const el of e.elements) if (el) this.visitExpr(el, conds, out, vars, depth);
        return;
      case "Identifier": {
        const entries = depth < 4 ? vars.get(e.name) : undefined;
        if (entries) for (const v of entries) this.visitExpr(v.expr, [...conds, ...v.conds], out, vars, depth + 1);
        else {
          // a prop of its own: what the caller hands as it renders here
          const slot = this.slotOf(e);
          if (slot) out.push(this.slotNode(e, slot, conds));
        }
        return;
      }
      case "MemberExpression": {
        const slot = this.slotOf(e);
        if (slot) out.push(this.slotNode(e, slot, conds));
        return;
      }
      default:
        return;
    }
  }

  private paramsText(fn: N): string {
    return `(${fn.params.map((p: N) => this.src.slice(p, 40)).join(", ")}) => …`;
  }

  private visitChildren(children: N[], out: RawJsxNode[], vars: Vars, depth: number) {
    for (const c of children ?? []) {
      if (c.type === "JSXElement" || c.type === "JSXFragment") this.visitExpr(c, [], out, vars, depth);
      else if (c.type === "JSXExpressionContainer" && c.expression?.type !== "JSXEmptyExpression")
        this.visitExpr(c.expression, [], out, vars, depth);
    }
  }

  /** Solid's control flow: what `<Show>`, `<For>`, `<Index>`, `<Switch>` and `<Match>` hold, with its condition; they aren't elements themselves. */
  private flow(el: N, conds: Condition[], out: RawJsxNode[], vars: Vars, depth: number): boolean {
    const opening = el.openingElement;
    const tag = this.tagName(opening.name);
    if (!/^(Show|For|Index|Switch|Match)$/.test(tag)) return false;
    const attr = (name: string) => {
      const v = opening.attributes.find((a: N) => a.type === "JSXAttribute" && a.name?.name === name)?.value;
      return v?.type === "JSXExpressionContainer" ? unwrap(v.expression) : v;
    };
    const at = this.src.loc(el.start);
    const [when, each, fallback] = [attr("when"), attr("each"), attr("fallback")];
    if (tag === "Switch" && !(el.children ?? []).some((c: N) => /^(Match|For|Show)$/.test(c.type === "JSXElement" ? this.tagName(c.openingElement.name) : ""))) return false;
    if (tag !== "Switch" && !when && !each) return false;
    const inside: Condition[] = tag === "Switch" ? conds : [...conds, each ? { kind: "map", expr: this.src.slice(each, 120), at } : { kind: "if", expr: this.src.slice(when), at, side: 0 }];
    for (const c of el.children ?? []) {
      const x = c.type === "JSXExpressionContainer" ? unwrap(c.expression) : c;
      if (isFunction(x)) this.visitFnBody(x, inside, out, vars, depth);
      else if (x?.type !== "JSXText" && x?.type !== "JSXEmptyExpression") this.visitExpr(x, inside, out, vars, depth);
    }
    if (fallback) this.visitExpr(fallback, [...conds, tag === "Switch" ? { kind: "switch-case", expr: "default", at } : { kind: "if", expr: each ? `!(${this.src.slice(each, 120)}).length` : `!(${this.src.slice(when)})`, at, side: 1 }], out, vars, depth);
    return true;
  }

  private element(el: N, conds: Condition[], vars: Vars, depth: number): RawJsxNode {
    const opening = el.openingElement;
    const tag = this.tagName(opening.name);
    const isFragment = FRAGMENTS.has(tag);
    const native = isFragment || (opening.name.type === "JSXIdentifier" && /^[a-z]/.test(tag)) || opening.name.type === "JSXNamespacedName";
    let ref: RawJsxNode["ref"];
    if (!native) {
      const dot = tag.indexOf(".");
      ref = dot === -1 ? { local: tag } : { local: tag.slice(0, dot), member: tag.slice(dot + 1) };
      // Solid's `<Dynamic component={Card}>`: Card
      const shown = tag === "Dynamic" ? unwrap(opening.attributes.find((a: N) => a.type === "JSXAttribute" && a.name?.name === "component")?.value?.expression) : undefined;
      if (shown?.type === "Identifier" && /^[A-Z]/.test(shown.name)) ref = { local: shown.name };
    }

    const props: JsxProp[] = [];
    const children: RawJsxNode[] = [];
    let fallback: string | undefined;
    for (const attr of opening.attributes) {
      if (attr.type === "JSXSpreadAttribute") {
        props.push({ name: `...${this.src.slice(attr.argument, 60)}`, isSpread: true });
        continue;
      }
      const name = attr.name.type === "JSXNamespacedName" ? `${attr.name.namespace.name}:${attr.name.name.name}` : attr.name.name;
      const v = attr.value;
      if (v == null) {
        props.push({ name, value: "true" });
        continue;
      }
      const valueNode = v.type === "JSXExpressionContainer" ? v.expression : v;
      const text = this.src.slice(valueNode, 120);
      props.push({ name, value: text });
      if (name === "fallback") fallback = text;
      // JSX as a prop, or a prop of its own handed on (`<Bar title={header} />`)
      if (valueNode && valueNode.type !== "JSXEmptyExpression" && (containsJsx(valueNode) || (!native && this.slotOf(valueNode)))) {
        this.visitExpr(valueNode, [{ kind: "prop", expr: name }], children, vars, depth);
      }
    }

    const bodyChildren: RawJsxNode[] = [];
    this.visitChildren(el.children, bodyChildren, vars, depth);
    const wrapper = /(^|\.)Suspense$/.test(tag)
      ? ({ kind: "suspense", expr: fallback ?? "" } as const)
      : /ErrorBoundary$/.test(tag)
        ? ({ kind: "error-boundary", expr: tag } as const)
        : undefined;
    if (wrapper) for (const c of bodyChildren) c.conditions = [wrapper, ...c.conditions];
    children.push(...bodyChildren);

    return { tag, native, ref, props, conditions: conds, loc: this.src.loc(el.start), children };
  }

  private tagName(n: N): string {
    if (n.type === "JSXIdentifier") return n.name;
    if (n.type === "JSXMemberExpression") return `${this.tagName(n.object)}.${n.property.name}`;
    if (n.type === "JSXNamespacedName") return `${n.namespace.name}:${n.name.name}`;
    return "?";
  }
}
