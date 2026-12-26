import type { CodeRef, TrpcItem } from "../../extract/types.ts";
import { isFunction, memberName, type N, unwrap, walk } from "../../extract/util.ts";
import type { ExtractHooks } from "../extract.ts";

/**
 * tRPC's routers as written: `router({ list: publicProcedure.query(fn), posts: postsRouter })`,
 * `mergeRouters(a, b)`, procedures kept in constants, and what a procedure runs first (`.use(fn)`).
 * A resolver written in place becomes a declaration (`QUERY list`). The graph (index.ts) joins them.
 */
const KIND: Record<string, "QUERY" | "MUTATION" | "SUBSCRIPTION"> = { query: "QUERY", mutation: "MUTATION", subscription: "SUBSCRIPTION" };

const nameOf = (e: N): string | undefined => {
  const x = unwrap(e);
  return x?.type === "Identifier" ? x.name : x?.type === "MemberExpression" ? memberName(x.property) : undefined;
};
const refOf = (e: N): CodeRef | undefined => {
  const x = unwrap(e);
  if (x?.type === "Identifier") return { local: x.name };
  return x?.type === "MemberExpression" && !x.computed && unwrap(x.object)?.type === "Identifier" ? { local: unwrap(x.object).name, member: memberName(x.property) } : undefined;
};

export const trpcExtract: ExtractHooks = {
  id: "trpc",
  prepare(program, out, { src }, add) {
    if (!/[pP]rocedure\b|\bmergeRouters\(|\b(router|createTRPCRouter)\(/.test(src.text)) return;
    const names = new Set<string>();
    const consts: Record<string, TrpcItem> = {};
    for (const s of program.body) {
      const d = s.type === "ExportNamedDeclaration" ? s.declaration : s;
      if (d?.id?.name) names.add(d.id.name);
      if (d?.type === "VariableDeclaration") for (const v of d.declarations) if (v.id?.name) names.add(v.id.name);
    }
    const declare = (fn: N, wanted: string, put: (id: N) => void): CodeRef => {
      let local = wanted;
      for (let i = 2; names.has(local); i++) local = `${wanted} (${i})`;
      names.add(local);
      add({ local, fn, kind: "function", wrapped: false });
      put({ type: "Identifier", name: local, start: fn.start, end: fn.end });
      return { local };
    };
    const handed = (args: N[], name: string): CodeRef | undefined => {
      const x = unwrap(args[0]);
      if (isFunction(x)) return declare(x, name, (id) => (args[0] = id));
      if (x?.type === "CallExpression") {
        const i = x.arguments.findIndex((a: N) => isFunction(unwrap(a)));
        return i >= 0 ? declare(unwrap(x.arguments[i]), name, (id) => (x.arguments[i] = id)) : refOf(x.callee);
      }
      return refOf(x);
    };
    /** A procedure's chain: what it's built on and what it runs first. */
    const chainOf = (e: N, name: string): Pick<Extract<TrpcItem, { base?: CodeRef }>, "base" | "uses"> | undefined => {
      const uses: CodeRef[] = [];
      let x = unwrap(e);
      while (x?.type === "CallExpression" && unwrap(x.callee)?.type === "MemberExpression") {
        const callee = unwrap(x.callee);
        if (memberName(callee.property) === "use") {
          const ref = handed(x.arguments, `${name} middleware`);
          if (ref) uses.unshift(ref);
        }
        x = unwrap(callee.object);
      }
      const at = nameOf(x?.type === "CallExpression" ? x.callee : x);
      if (!/procedure$/i.test(at ?? "")) return undefined;
      const base = refOf(x?.type === "CallExpression" ? x.callee : x);
      return { ...(base && base.member !== "procedure" ? { base } : {}), ...(uses.length ? { uses } : {}) };
    };
    const isProcedure = (e: N): boolean => {
      let x = unwrap(e);
      while (x?.type === "CallExpression" && unwrap(x.callee)?.type === "MemberExpression") x = unwrap(unwrap(x.callee).object);
      return /procedure$/i.test(nameOf(x?.type === "CallExpression" ? x.callee : x) ?? "");
    };
    const isRouter = (x: N) => x?.type === "CallExpression" && /^(router|createTRPCRouter|createRouter|createCallerFactory|\w*[rR]outer)$/.test(nameOf(x.callee) ?? "") && unwrap(x.arguments[0])?.type === "ObjectExpression";

    const item = (e: N, name: string, depth = 0): TrpcItem | undefined => {
      const x = unwrap(e);
      if (!x || depth > 8) return undefined;
      const ref = refOf(x);
      if (ref) return { ref };
      const callee = x.type === "CallExpression" ? unwrap(x.callee) : undefined;
      const op = callee?.type === "MemberExpression" ? (memberName(callee.property) ?? "") : "";
      if (callee && Object.hasOwn(KIND, op) && isProcedure(callee.object)) {
        const l = src.loc(callee.property.start);
        const handler = handed(x.arguments, `${KIND[op]!} ${name}`);
        return { kind: KIND[op]!, ...(handler ? { handler } : {}), ...chainOf(callee.object, name), line: l.line, col: l.col };
      }
      if (isRouter(x)) return items(unwrap(x.arguments[0]), depth);
      if (callee && nameOf(callee) === "mergeRouters") return { items: {}, spread: x.arguments.flatMap((a: N) => item(a, name, depth + 1) ?? []) };
      // (a plain object among a router's: the routers it holds)
      if (x.type === "ObjectExpression" && depth > 0) return items(x, depth);
      return undefined;
    };
    const items = (o: N, depth: number): TrpcItem => {
      const found: Record<string, TrpcItem> = {};
      const spread: TrpcItem[] = [];
      for (const p of o.properties) {
        const key = p.type === "Property" && !p.computed ? memberName(p.key) : undefined;
        const v = item(p.type === "SpreadElement" ? p.argument : p.value, key ?? "", depth + 1);
        if (v && key) found[key] = v;
        else if (v && p.type === "SpreadElement") spread.push(v);
      }
      return { items: found, ...(spread.length ? { spread } : {}) };
    };
    const holds = (i: TrpcItem | undefined): boolean => !!i && ("kind" in i || ("items" in i && (Object.values(i.items).some((x) => holds(x) || "ref" in x) || !!i.spread?.length)));
    const top = (name: string, init: N) => {
      const x = unwrap(init);
      if (x?.type !== "CallExpression") return;
      const i = item(x, name);
      if (i && holds(i)) consts[name] = i;
      else if (isProcedure(x)) {
        const c = chainOf(x, name);
        if (c && (c.base || c.uses)) consts[name] = { procedure: true, ...c };
      }
    };
    for (const s of program.body) {
      if (s.type === "ExportDefaultDeclaration") top("default", s.declaration);
      const d = s.type === "ExportNamedDeclaration" ? s.declaration : s;
      if (d?.type === "VariableDeclaration") for (const v of d.declarations) if (v.id?.name && v.init) top(v.id.name, v.init);
    }
    // (only a file that has procedures, or a router of others')
    let any = false;
    walk(program, (n) => (any ? false : void (n.type === "Identifier" && /procedure$/i.test(n.name) && (any = true))));
    if (Object.keys(consts).length && (any || /trpc/i.test(src.text))) out.trpc = consts;
  },
};
