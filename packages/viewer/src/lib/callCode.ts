import type { GraphNode } from "@pervidere/schema";
import type { CallRow } from "../graph/callTree.ts";

/* How a call tree's rows read as code: which colour each piece has, and the line numbers beside them. Pure: tested in test/callCode.test.ts. */

/** The editor's colours a row's pieces take (views.css `.pv-calls__tok--*`). */
export type TokenKind = "kw" | "const" | "fn" | "type" | "var" | "param" | "global" | "prop" | "str" | "num" | "op" | "punct" | "cmt";
export interface Bit {
  k: TokenKind;
  t: string;
}

const PIECES = /(\s+)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|(\d[\w.]*)|([A-Za-z_$][\w$]*)|(\.\.\.|=>|\?\?|\|\||&&|[=+\-*/%<>!|&?]+)|([\s\S])/g;
const CONSTANTS = new Set(["true", "false", "null", "undefined", "this", "NaN", "Infinity"]);
const KEYWORDS = new Set(["new", "as", "typeof", "in", "of", "void", "async", "await", "function"]);

/** A parameter as written: `id`, or a pattern with its defaults, `{ token, off = false }`. */
export function paramBits(written: string): Bit[] {
  const text = written.replace(/\s+/g, " ").replace(/,(\s*[}\]])/g, "$1").trim();
  const out: Bit[] = [];
  // whether what's read is a default's value, at each depth of brackets
  const value = [false];
  for (const m of text.matchAll(PIECES)) {
    const t = m[0];
    const inValue = value[value.length - 1]!;
    const rest = text.slice(m.index + t.length);
    if (m[1]) out.push({ k: "punct", t });
    else if (m[2]) out.push({ k: "str", t });
    else if (m[3]) out.push({ k: "num", t });
    else if (m[4]) out.push({ k: CONSTANTS.has(t) ? "const" : inValue && KEYWORDS.has(t) ? "kw" : /^\s*:/.test(rest) ? "prop" : inValue ? (/^\s*\(/.test(rest) ? "fn" : "var") : "param", t });
    else if (m[5]) {
      if (t === "=") value[value.length - 1] = true;
      out.push({ k: "op", t });
    } else {
      if ("{[(".includes(t)) value.push(inValue);
      else if ("}])".includes(t) && value.length > 1) value.pop();
      // (a call's arguments and an object in a default stay its value)
      else if (t === ",") value[value.length - 1] = value.length > 1 && value[value.length - 2]!;
      out.push({ k: "punct", t });
    }
  }
  return out;
}

/** A request's address: text, with the parts filled in when it runs (`{id}`) told apart. */
export function urlBits(url: string): Bit[] {
  return url
    .split(/(\{[^{}]*\})/)
    .filter(Boolean)
    .flatMap((part): Bit[] => (/^\{.+\}$/.test(part) ? [{ k: "op", t: "{" }, { k: "param", t: part.slice(1, -1) }, { k: "op", t: "}" }] : [{ k: "str", t: part }]));
}

/** What's before the dot of a call: a class (`UserService.find`) or a value of a module (`logger.info`). */
export const ownerKind = (name: string): TokenKind => (/^[A-Z][A-Z\d_]*$/.test(name) && name.length > 1 ? "global" : /^[A-Z]/.test(name) ? "type" : "global");

/** A class, called to make one of it: `new Foo(…)`. */
export const isClass = (n: GraphNode): boolean => n.kind === "function" && (!!n.extends?.length || !!n.functions?.some((f) => f.name === "constructor"));

/** The line in the gutter: where the call is written, in the caller's file. */
export function rowLine(row: CallRow): number | undefined {
  if (row.kind === "el") return row.site?.line;
  if (row.kind === "api" || row.kind === "db") return row.call.line;
  return row.kind === "invalidates" || row.kind === "was" ? undefined : row.line;
}

/**
 * How many digits the line numbers' column holds, one width for the whole tree (LOOK-R12): its longest
 * number's, folded rows too, so opening one moves nothing. Four with a request in it: a backend's lines
 * come later (a longer one still fits, in the column's own margin).
 */
export function gutterDigits(rows: readonly CallRow[]): number {
  let most = 2;
  for (const r of rows) most = Math.max(most, r.kind === "api" ? 4 : 0, String(rowLine(r) ?? "").length);
  return most;
}

/** Where what's called is written: the method's line for a method, else its own. */
export const declaredLine = (n: GraphNode, member?: string): number | undefined => (member && n.functions?.find((f) => f.name === member)?.loc.line) || n.loc?.line;
