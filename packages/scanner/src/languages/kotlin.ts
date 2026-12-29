import type { Node } from "./grammars.ts";
import { type Call, type Cls, type Field, type FileModel, type Fn, type Note, type TypeRef, colOf, endOf, field, kid, kids, last, lineOf, ref, typeRef } from "./model.ts";

/* A Kotlin file (tree-sitter-kotlin): its classes, objects and functions, and Ktor's endpoints (`get("/x") { }` under `route("/api") { }`). */

const TYPES = new Set(["user_type", "nullable_type", "function_type", "parenthesized_type", "dynamic_type", "non_nullable_type"]);
const typeIn = (n: Node | undefined): Node | undefined => kids(n).find((c) => TYPES.has(c.type));

function textOf(n: Node | undefined): string | undefined {
  if (!n) return undefined;
  switch (n.type) {
    case "string_literal":
    case "multiline_string_literal":
      return kids(n).map((c) => (c.type === "string_content" ? c.text.replace(/\$([A-Za-z_]\w*)/g, (_m, name: string) => ref(name)) : c.type === "interpolation" ? ref((kids(c)[0]?.text ?? c.text.replace(/^\$\{?|\}$/g, "")).replace(/\s+/g, "")) : c.text)).join("");
    case "identifier":
    case "navigation_expression":
      return /^[\w.]+$/.test(n.text) ? ref(n.text) : undefined;
    case "parenthesized_expression":
      return textOf(kids(n)[0]);
    case "additive_expression":
    case "binary_expression": {
      const [a, b] = kids(n).map(textOf);
      return a !== undefined && b !== undefined && n.children.some((c) => c?.type === "+") ? a + b : undefined;
    }
    default:
      return undefined;
  }
}
const listOf = (n: Node | undefined): string[] => (n?.type === "collection_literal" ? kids(n).flatMap((c) => textOf(c) ?? []) : (textOf(n) !== undefined ? [textOf(n)!] : []));

function notesOf(owner: Node | undefined): Note[] {
  const out: Note[] = [];
  for (const a of kids(kid(owner, "modifiers", "parameter_modifiers")).filter((x) => x.type === "annotation")) {
    const made = kid(a, "constructor_invocation");
    const note: Note = { name: last((kid(made ?? a, "user_type") ?? a).text.replace(/^@/, "")), args: [], named: {}, line: lineOf(a), col: colOf(a) };
    for (const v of kids(kid(made, "value_arguments"))) {
      const [first, second] = kids(v);
      if (second && v.children.some((c) => c?.type === "=")) note.named[first!.text] = listOf(second);
      else note.args.push(...listOf(first));
    }
    out.push(note);
  }
  return out;
}

/** Split at the commas that aren't inside brackets or quotes. */
function parts(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quoted = false;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"' && text[i - 1] !== "\\") quoted = !quoted;
    else if (quoted) continue;
    else if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth--;
    else if (c === "," && depth === 0) {
      out.push(text.slice(from, i));
      from = i + 1;
    }
  }
  return [...out, text.slice(from)].map((x) => x.trim()).filter(Boolean);
}
const valueIn = (text: string): string[] => {
  const t = text.trim();
  if (t.startsWith("[") || t.startsWith("arrayOf(")) return parts(t.slice(t.indexOf("[") + 1 || t.indexOf("(") + 1, -1)).flatMap(valueIn);
  if (t.startsWith('"')) return [t.replace(/^"+|"+$/g, "").replace(/\$\{?([A-Za-z_][\w.]*)\}?/g, (_m, name: string) => ref(name))];
  return /^[\w.]+$/.test(t) ? [ref(t)] : [];
};
/**
 * Annotations by their text. The grammar reads the annotations above some declarations as
 * expressions of their own (`@RestController @RequestMapping("/x")` before a class with a body), so
 * those are read from what's written.
 */
function notesIn(n: Node): Note[] {
  const text = n.text;
  const out: Note[] = [];
  for (let m, re = /@(?:\w+:)?([\w.]+)/g; (m = re.exec(text)); ) {
    const before = text.slice(0, m.index).split("\n");
    const note: Note = { name: last(m[1]!), args: [], named: {}, line: lineOf(n) + before.length - 1, col: before.length > 1 ? before.at(-1)!.length + 1 : colOf(n) + m.index };
    out.push(note);
    if (text[re.lastIndex] !== "(") continue;
    let depth = 0;
    let end = re.lastIndex;
    for (let quoted = false; end < text.length; end++) {
      const c = text[end];
      if (c === '"' && text[end - 1] !== "\\") quoted = !quoted;
      else if (!quoted && c === "(") depth++;
      else if (!quoted && c === ")" && --depth === 0) break;
    }
    for (const part of parts(text.slice(re.lastIndex + 1, end))) {
      const named = /^(\w+)\s*=\s*([^=].*)$/s.exec(part);
      if (named) note.named[named[1]!] = valueIn(named[2]!);
      else note.args.push(...valueIn(part));
    }
    re.lastIndex = end;
  }
  return out;
}
/** A declaration's annotations: its own, and those the grammar left just above it. */
const notesAt = (n: Node): Note[] => {
  const above = n.previousNamedSibling;
  return [...(above?.type === "annotated_expression" && !kid(n, "modifiers")?.text.includes("@") ? notesIn(above) : []), ...notesOf(n)];
};

const chain = (n: Node | undefined): string[] | undefined => {
  if (!n) return undefined;
  if (n.type === "identifier") return [n.text];
  if (n.type === "this_expression") return ["this"];
  if (n.type === "navigation_expression") {
    const [on, name] = kids(n);
    const before = chain(on);
    return before && name?.type === "identifier" ? [...before, name.text] : undefined;
  }
  return undefined;
};

/** A call, the one written in two parts as one (`get("/x") { … }`: the call, then its block). */
function callOf(n: Node) {
  let callee = kids(n)[0];
  let args = kid(n, "value_arguments");
  const lambda = kid(n, "annotated_lambda");
  let types = kid(n, "type_arguments");
  let inner: Node | undefined;
  if (callee?.type === "call_expression" && lambda && !args) {
    inner = callee;
    args = kid(inner, "value_arguments");
    types ??= kid(inner, "type_arguments");
    callee = kids(inner)[0];
  }
  const name = callee?.type === "identifier" ? callee : callee?.type === "navigation_expression" ? kids(callee).at(-1) : undefined;
  const recv = callee?.type === "identifier" ? [] : callee?.type === "navigation_expression" ? chain(kids(callee)[0]) : undefined;
  const values = kids(args).map((v) => kids(v).at(-1));
  return { callee, name: name?.type === "identifier" ? name : undefined, recv, values, lambda, inner, types: [...kids(types), ...(callee?.type === "navigation_expression" ? kids(kid(callee, "type_arguments")) : [])].map((t) => typeRef(t.text).name) };
}

const HTTP = new Set(["get", "post", "put", "delete", "patch", "head", "options"]);
interface Into {
  calls: Call[];
  locals: Record<string, TypeRef>;
}

export function readKotlin(root: Node, path: string): FileModel {
  const file: FileModel = { path, lang: "kotlin", pkg: "", imports: [], classes: [], fns: [], served: [], mounts: [], consts: {}, lines: endOf(root) };
  let ktor = false;

  /** What a body calls; Ktor's endpoints in it go to the file's, with the address they're under. */
  const scan = (n: Node, into: Into, prefix: string, inFn: string | undefined): void => {
    if (n.type === "class_declaration" || n.type === "object_declaration") return;
    if (n.type === "property_declaration") {
      const v = kid(n, "variable_declaration");
      const made = kids(n).at(-1);
      const asked = kid(kid(n, "property_delegate"), "call_expression");
      const type = typeIn(v) ? typeRef(typeIn(v)!.text) : made?.type === "call_expression" && /^[A-Z]\w*$/.test(kids(made)[0]?.text ?? "") ? typeRef(kids(made)[0]!.text) : asked && callOf(asked).types[0] ? typeRef(callOf(asked).types[0]) : undefined;
      if (v && type) into.locals[kids(v)[0]!.text] = type;
    }
    if (n.type !== "call_expression") {
      for (const c of kids(n)) scan(c, into, prefix, inFn);
      return;
    }
    const c = callOf(n);
    const text = c.values.map((v) => (v?.type === "string_literal" ? (textOf(v) ?? "") : ""));
    const bare = !!c.name && c.recv?.length === 0;
    const inside = c.lambda ? kids(kid(c.lambda, "lambda_literal")) : [];
    if (ktor && bare && c.lambda && HTTP.has(c.name!.text)) {
      const own: Into = { calls: [], locals: {} };
      for (const x of inside) scan(x, own, prefix, inFn);
      file.served.push({ methods: [c.name!.text.toUpperCase()], path: `${prefix}/${text[0] ?? ""}`, line: lineOf(c.name!), col: colOf(c.name!), endLine: endOf(n), ...(inFn ? { in: inFn } : {}), ...own });
      return;
    }
    if (ktor && bare && c.lambda && c.name!.text === "route") {
      for (const x of inside) scan(x, into, `${prefix}/${text[0] ?? ""}`, inFn);
      return;
    }
    if (ktor && bare && !c.lambda && !text.some(Boolean)) file.mounts.push({ name: c.name!.text, prefix, ...(inFn ? { in: inFn } : {}) });
    if (c.name) into.calls.push({ ...(c.recv ? { recv: c.recv } : {}), name: c.name.text, line: lineOf(c.name), col: colOf(c.name), args: text, types: c.types });
    // what it's made on, its arguments and its block
    for (const x of kids(c.callee?.type === "navigation_expression" ? c.callee : undefined)) scan(x, into, prefix, inFn);
    for (const v of c.values) if (v) scan(v, into, prefix, inFn);
    for (const x of inside) scan(x, into, prefix, inFn);
    if (!c.name && c.callee && c.callee.type !== "navigation_expression") scan(c.callee, into, prefix, inFn);
  };

  const fnOf = (n: Node, owner?: string): Fn => {
    const name = field(n, "name") ?? kid(n, "identifier") ?? n;
    const before = kids(n).filter((c) => c.startIndex < name.startIndex && TYPES.has(c.type)).at(-1);
    const into: Into = { calls: [], locals: {} };
    const fn: Fn = {
      name: name.text,
      line: lineOf(name),
      col: colOf(name),
      endLine: endOf(n),
      isAsync: !!kid(n, "modifiers")?.text.split(/\s+/).includes("suspend"),
      params: kids(kid(n, "function_value_parameters")).filter((p) => p.type === "parameter").map((p) => ({ name: kids(p)[0]?.text ?? "", type: typeRef(typeIn(p)?.text) })),
      notes: notesAt(n),
      ...into,
      ...(before ? { receiver: typeRef(before.text).name } : {}),
    };
    const body = kid(n, "function_body");
    if (body) scan(body, into, "", owner ? `${owner}.${fn.name}` : fn.name);
    return fn;
  };

  const constOf = (p: Node, owner?: string) => {
    const v = kid(p, "variable_declaration");
    const text = textOf(kids(p).at(-1));
    if (v && text !== undefined && kids(p).at(-1)!.type.includes("string")) file.consts[owner ? `${owner}.${kids(v)[0]!.text}` : kids(v)[0]!.text] = text;
  };

  const fieldOf = (p: Node): Field | undefined => {
    const v = kid(p, "variable_declaration");
    if (!v) return undefined;
    const made = kids(p).at(-1);
    const c = made?.type === "call_expression" ? callOf(made) : undefined;
    const init = c?.name ? { name: c.name.text, args: c.values.map((x) => (x?.type === "string_literal" ? (textOf(x) ?? "") : x?.type === "identifier" ? x.text : "")), types: c.types } : undefined;
    // (`by inject<UserService>()`: the type it asks for)
    const asked = kid(kid(p, "property_delegate"), "call_expression");
    const type = typeIn(v) ? typeRef(typeIn(v)!.text) : init && c!.recv?.length === 0 && /^[A-Z]/.test(init.name) ? typeRef(init.name) : typeRef(asked ? callOf(asked).types[0] : "");
    return { name: kids(v)[0]!.text, type, notes: notesAt(p), line: lineOf(v), ...(init ? { init } : {}) };
  };

  const cls = (n: Node) => {
    const name = field(n, "name") ?? kid(n, "identifier");
    if (!name) return;
    const c: Cls = { name: name.text, kind: n.type === "object_declaration" ? "object" : n.children.some((x) => x?.type === "interface") ? "interface" : "class", line: lineOf(name), col: colOf(name), endLine: endOf(n), notes: notesAt(n), supers: [], fields: [], fns: [] };
    for (const s of kids(kid(n, "delegation_specifiers"))) {
      const t = kid(s, "user_type") ?? kid(kid(s, "constructor_invocation"), "user_type") ?? kid(kid(s, "explicit_delegation"), "user_type");
      if (t) c.supers.push(typeRef(t.text));
      // (`object Users : Table("users")`: the table's name)
      const args = kids(kid(kid(s, "constructor_invocation"), "value_arguments")).map((v) => kids(v).at(-1));
      if (args[0]?.type === "string_literal") c.notes.push({ name: `:${typeRef(t?.text).name}`, args: [textOf(args[0]) ?? ""], named: {}, line: c.line, col: c.col });
    }
    for (const p of kids(kid(kid(n, "primary_constructor"), "class_parameters"))) if (p.type === "class_parameter") c.fields.push({ name: kid(p, "identifier")?.text ?? "", type: typeRef(typeIn(p)?.text), notes: notesOf(p), line: lineOf(p) });
    const members = (body: Node | undefined) => {
      for (const m of kids(body)) {
        if (m.type === "function_declaration") c.fns.push(fnOf(m, c.name));
        else if (m.type === "property_declaration") {
          const f = fieldOf(m);
          if (f) c.fields.push(f);
          constOf(m, c.name);
        } else if (m.type === "companion_object") members(kid(m, "class_body"));
        else if (m.type === "class_declaration" || m.type === "object_declaration") cls(m);
      }
    };
    members(kid(n, "class_body"));
    if (!kid(n, "enum_class_body")) file.classes.push(c);
  };

  const top = kids(root);
  for (const n of top) {
    if (n.type === "package_header") file.pkg = kids(n).at(-1)?.text ?? "";
    else if (n.type === "import" || n.type === "import_header") file.imports.push(n.text.replace(/^import\s+/, "").replace(/\s+as\s+\w+$/, "").trim());
    else if (n.type === "import_list") for (const i of kids(n)) file.imports.push(i.text.replace(/^import\s+/, "").replace(/\s+as\s+\w+$/, "").trim());
  }
  ktor = file.imports.some((i) => /^io\.ktor\.(server|routing|application)\b/.test(i));
  for (const n of top) {
    if (n.type === "class_declaration" || n.type === "object_declaration") cls(n);
    else if (n.type === "function_declaration") file.fns.push(fnOf(n));
    else if (n.type === "property_declaration") constOf(n);
  }
  return file;
}
