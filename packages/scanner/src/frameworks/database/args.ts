import type { DbArg } from "../../extract/types.ts";
import { isFunction, memberName, type N, unwrap } from "../../extract/util.ts";

/** An argument as plain data. */
export function argOf(e: N, vars?: ReadonlyMap<string, N>, depth = 0): DbArg {
  const x = unwrap(e);
  if (!x || depth > 14) return "?";
  if (x.type === "Literal") return x.value !== false && x.value !== null;
  if (x.type === "Identifier") {
    if (x.name === "undefined") return false;
    const local = vars?.get(x.name);
    if (local) return argOf(local, vars, depth + 1);
    return { ref: x.name };
  }
  if (x.type === "ObjectExpression") {
    const o: Record<string, DbArg> = {};
    const spread: DbArg[] = [];
    for (const p of x.properties) {
      if (p.type === "SpreadElement") {
        const s = argOf(p.argument, vars, depth + 1);
        // `...(q && { title: q })`: may be there
        spread.push(s);
      } else {
        const k = p.computed ? undefined : memberName(p.key);
        if (k === undefined) spread.push("?");
        else o[k] = argOf(p.value, vars, depth + 1);
      }
    }
    return { o, ...(spread.length ? { spread } : {}) };
  }
  if (x.type === "ArrayExpression") return { list: x.elements.map((i: N) => (unwrap(i)?.type === "Literal" && typeof unwrap(i).value === "string" ? { text: unwrap(i).value } : i ? argOf(i.type === "SpreadElement" ? i.argument : i, vars, depth + 1) : false)) };
  if (x.type === "LogicalExpression") return argOf(x.right, vars, depth + 1);
  if (x.type === "ConditionalExpression") {
    const [a, b] = [argOf(x.consequent, vars, depth + 1), argOf(x.alternate, vars, depth + 1)];
    return typeof a === "object" && typeof b === "object" ? { o: {}, spread: [a, b] } : typeof a === "object" ? a : typeof b === "object" ? b : a || b;
  }
  // `Prisma.validator<…>()({ … })`
  if (x.type === "CallExpression" && /validator/.test(memberName(unwrap(unwrap(unwrap(x.callee)?.callee))?.property) ?? "")) return argOf(x.arguments?.[0], vars, depth + 1);
  // (`items.map((i) => ({ sku: i.sku }))`: each of the list is that)
  if (x.type === "CallExpression" && memberName(unwrap(x.callee)?.property) === "map") {
    const fn = unwrap(x.arguments?.[0]);
    const ret = isFunction(fn) ? (fn.body?.type === "BlockStatement" ? fn.body.body.findLast((s: N) => s.type === "ReturnStatement")?.argument : fn.body) : undefined;
    if (ret) return { list: [argOf(ret, vars, depth + 1)] };
  }
  return "?";
}
