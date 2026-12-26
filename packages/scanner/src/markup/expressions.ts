import { parseSync } from "oxc-parser";
import { isFunction, memberName, type N, unwrap, walk } from "../extract/util.ts";

/** Code written in a template: an expression, or (an event's) statements. `start`: its place in the file. */
export interface TemplateCode {
  code: string;
  start: number;
  event?: true;
}

/** What template code calls or names: `save()`, `svc.load(x)`, `store.items`. */
export interface TemplateUse {
  /** The name it starts from, in the component (`this.` left out). */
  root: string;
  /** The members after it (`svc.load` → load; `a.b.c` → b, c). */
  members: string[];
  /** Called, or only read / handed on. */
  call: boolean;
  /** Offset in the file. */
  start: number;
  event?: true;
}

/**
 * Reads every piece of a template's code, in one parse: each a statement of one text, places kept.
 * One that doesn't parse is read alone, so it takes nothing else with it.
 */
export function readTemplateCode(pieces: TemplateCode[], known: (piece: number) => ReadonlySet<string> = () => NONE): TemplateUse[] {
  const uses: TemplateUse[] = [];
  const wrap = (p: TemplateCode) => (p.event ? `()=>{${p.code}\n};` : `(${p.code}\n);`);
  const visit = (root: N, piece: number, shift: number) => {
    const p = pieces[piece]!;
    const locals = new Set(known(piece));
    walk(root, (n) => {
      if (isFunction(n)) for (const q of n.params ?? []) walk(q, (x) => void (x.type === "Identifier" && locals.add(x.name)));
      else if (n.type === "VariableDeclarator" && n.id?.type === "Identifier") locals.add(n.id.name);
    });
    walk(root, (n, anc) => {
      const parent = anc.at(-1);
      if (n.type !== "Identifier" && n.type !== "ThisExpression") return;
      // (a property's own name, an object's key)
      if (parent?.type === "MemberExpression" && parent.property === n && !parent.computed) return;
      if (parent?.type === "Property" && parent.key === n && parent.value !== n && !parent.computed) return;
      const members: string[] = [];
      let cur = n;
      let k = anc.length - 1;
      for (; k >= 0; k--) {
        const a = anc[k];
        if (a.type === "MemberExpression" && unwrap(a.object) === cur && !a.computed) members.push(memberName(a.property) ?? "?");
        else if (a.type !== "TSNonNullExpression" && a.type !== "ChainExpression") break;
        cur = a;
      }
      const name = n.type === "ThisExpression" ? members.shift() : n.name;
      if (!name || locals.has(name) || name === "undefined") return;
      const up = anc[k];
      const call = up?.type === "CallExpression" && unwrap(up.callee) === unwrap(cur);
      uses.push({ root: name, members, call, start: p.start + n.start - shift, ...(p.event ? { event: true as const } : {}) });
    });
  };
  const parse = (text: string): N | undefined => {
    const r = parseSync("template.ts", text, { lang: "ts", preserveParens: false });
    return r.errors.length ? undefined : (r.program as N);
  };
  const all = pieces.map(wrap);
  const program = pieces.length > 1 ? parse(all.join("\n")) : undefined;
  if (program && program.body.length === pieces.length) {
    let at = 0;
    program.body.forEach((st: N, i: number) => {
      visit(st, i, at + (pieces[i]!.event ? 5 : 1));
      at += all[i]!.length + 1;
    });
    return uses;
  }
  pieces.forEach((p, i) => {
    const one = parse(all[i]!);
    for (const st of one?.body ?? []) visit(st, i, p.event ? 5 : 1);
  });
  return uses;
}
const NONE: ReadonlySet<string> = new Set();

/** Names a pattern binds (`{ item, index: i }`, `[a, b]`, `x`), read from its text. */
export function boundNames(pattern: string): string[] {
  const r = parseSync("p.ts", `(${pattern})=>0`, { lang: "ts", preserveParens: false });
  const out: string[] = [];
  const fn = (r.program as N).body[0]?.expression;
  const visit = (p: N) => {
    if (!p) return;
    if (p.type === "Identifier") out.push(p.name);
    else if (p.type === "AssignmentPattern") visit(p.left);
    else if (p.type === "RestElement") visit(p.argument);
    else if (p.type === "ObjectPattern") p.properties.forEach((q: N) => visit(q.type === "Property" ? q.value : q));
    else if (p.type === "ArrayPattern") p.elements.forEach(visit);
  };
  fn?.params?.forEach(visit);
  return out;
}
