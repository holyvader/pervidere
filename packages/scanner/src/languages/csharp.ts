import type { Node } from "./grammars.ts";
import { type Call, type Cls, type FileModel, type Fn, type Note, type TypeRef, colOf, endOf, field, kid, kids, last, lineOf, ref, typeRef } from "./model.ts";

/* A C# file (tree-sitter-c-sharp): its classes, interfaces and records, and the endpoints of a minimal API (`app.MapGet("/x", …)`, under `MapGroup("/api")`). */

function textOf(n: Node | undefined): string | undefined {
  if (!n) return undefined;
  switch (n.type) {
    case "string_literal":
      return kids(n).map((c) => c.text).join("");
    case "verbatim_string_literal":
    case "raw_string_literal":
      return n.text.replace(/^@?"+|"+$/g, "");
    case "interpolated_string_expression":
      return kids(n).map((c) => (c.type === "interpolation" ? ref((kids(c).find((x) => x.type !== "interpolation_brace")?.text ?? "").replace(/\s+/g, "")) : c.type === "string_content" || c.type === "escape_sequence" ? c.text : "")).join("");
    case "identifier":
    case "member_access_expression":
      return /^[\w.]+$/.test(n.text) ? ref(n.text) : undefined;
    case "parenthesized_expression":
      return textOf(kids(n)[0]);
    case "binary_expression": {
      const [a, b] = [textOf(field(n, "left")), textOf(field(n, "right"))];
      return a !== undefined && b !== undefined && n.children.some((c) => c?.type === "+") ? a + b : undefined;
    }
    default:
      return undefined;
  }
}

function notesOf(owner: Node): Note[] {
  const out: Note[] = [];
  for (const list of kids(owner).filter((x) => x.type === "attribute_list")) {
    for (const a of kids(list).filter((x) => x.type === "attribute")) {
      const note: Note = { name: last(field(a, "name")?.text ?? "").replace(/Attribute$/, ""), args: [], named: {}, line: lineOf(a), col: colOf(a) };
      for (const v of kids(kid(a, "attribute_argument_list"))) {
        const text = textOf(kids(v).at(-1));
        const name = field(v, "name")?.text ?? kid(v, "name_equals", "name_colon")?.text.replace(/[\s=:]/g, "");
        if (text === undefined) continue;
        if (name) note.named[name] = [text];
        else note.args.push(text);
      }
      out.push(note);
    }
  }
  return out;
}

const chain = (n: Node | undefined): string[] | undefined => {
  if (!n) return undefined;
  if (n.type === "identifier") return [n.text];
  if (n.type === "this_expression" || n.type === "this") return ["this"];
  if (n.type === "member_access_expression") {
    const before = chain(field(n, "expression"));
    const name = field(n, "name");
    return before && name?.type === "identifier" ? [...before, name.text] : undefined;
  }
  return undefined;
};

const MAPS = /^Map(Get|Post|Put|Delete|Patch)$/;
interface Into {
  calls: Call[];
  locals: Record<string, TypeRef>;
}
const paramsOf = (list: Node | undefined) => kids(list).filter((p) => p.type === "parameter").map((p) => ({ name: field(p, "name")?.text ?? "", type: typeRef(field(p, "type")?.text) }));

export function readCSharp(root: Node, path: string): FileModel {
  const file: FileModel = { path, lang: "c_sharp", pkg: "", imports: [], classes: [], fns: [], served: [], mounts: [], consts: {}, lines: endOf(root) };
  /** The addresses a variable's endpoints are under (`var api = app.MapGroup("/api")`). */
  const groups = new Map<string, string>();
  const prefixOf = (n: Node | undefined): string => {
    if (n?.type === "identifier") return groups.get(n.text) ?? "";
    if (n?.type !== "invocation_expression") return "";
    const fn = field(n, "function");
    if (fn?.type !== "member_access_expression") return "";
    const under = prefixOf(field(fn, "expression"));
    const first = kids(kids(field(n, "arguments"))[0]).at(-1);
    return field(fn, "name")?.text === "MapGroup" ? `${under}/${textOf(first) ?? ""}` : under;
  };

  const scan = (n: Node, into: Into, inFn: string | undefined): void => {
    if (n.type === "class_declaration" || n.type === "interface_declaration" || n.type === "record_declaration" || n.type === "struct_declaration") return;
    if (n.type === "variable_declaration") {
      const type = field(n, "type");
      for (const d of kids(n).filter((x) => x.type === "variable_declarator")) {
        const name = field(d, "name")?.text;
        const made = kids(d).at(-1);
        if (!name) continue;
        if (type && type.type !== "implicit_type") into.locals[name] = typeRef(type.text);
        else if (made?.type === "object_creation_expression") into.locals[name] = typeRef(field(made, "type")?.text);
        if (made?.type === "invocation_expression" && prefixOf(made)) groups.set(name, prefixOf(made));
      }
    }
    if (n.type !== "invocation_expression") {
      for (const c of kids(n)) scan(c, into, inFn);
      return;
    }
    const fn = field(n, "function");
    const named = fn?.type === "member_access_expression" ? field(fn, "name") : fn;
    const name = named?.type === "generic_name" ? kid(named, "identifier") : named?.type === "identifier" ? named : undefined;
    const recv = fn?.type === "member_access_expression" ? chain(field(fn, "expression")) : name ? [] : undefined;
    const args = kids(field(n, "arguments")).map((a) => kids(a).at(-1));
    const text = args.map((a) => (a && /string/.test(a.type) ? (textOf(a) ?? "") : ""));
    const on = fn?.type === "member_access_expression" ? field(fn, "expression") : undefined;
    if (name && on && MAPS.test(name.text) && text[0] !== undefined && args[0] && /string/.test(args[0].type)) {
      const own: Into = { calls: [], locals: {} };
      const handler = args[1];
      const written = handler?.type === "lambda_expression" || handler?.type === "anonymous_method_expression";
      if (written) {
        for (const p of paramsOf(field(handler, "parameters"))) own.locals[p.name] = p.type;
        const body = field(handler, "body");
        if (body) scan(body, own, inFn);
      }
      const by = written ? undefined : chain(handler);
      file.served.push({ methods: [name.text.slice(3).toUpperCase()], path: `${prefixOf(on)}/${text[0]}`, line: lineOf(name), col: colOf(name), endLine: endOf(n), ...(inFn ? { in: inFn } : {}), ...own, ...(by ? { handler: by } : {}) });
      scan(on, into, inFn);
      return;
    }
    // (`app.MapGroup("/api").MapUsers()`: a function of the project that declares endpoints, under that address)
    if (name && on && /^Map[A-Z]/.test(name.text) && name.text !== "MapGroup" && !text.some(Boolean)) file.mounts.push({ name: name.text, prefix: prefixOf(on), ...(inFn ? { in: inFn } : {}) });
    // (what is handed over first: MediatR finds the class that handles a message by the message's type)
    const first = args[0]?.type === "object_creation_expression" ? field(args[0], "type")?.text.replace(/\s+|<.*$/g, "") : args[0]?.type === "identifier" ? `=${args[0].text}` : undefined;
    if (name) into.calls.push({ ...(recv ? { recv } : {}), name: name.text, line: lineOf(name), col: colOf(name), args: text, types: kids(kid(named, "type_argument_list")).map((t) => typeRef(t.text).name), ...(first ? { made: first } : {}) });
    for (const c of kids(n)) scan(c, into, inFn);
  };

  const fnOf = (n: Node, name: string, owner: string): Fn => {
    const at = field(n, "name") ?? n;
    const into: Into = { calls: [], locals: {} };
    const body = field(n, "body") ?? kid(n, "arrow_expression_clause", "block");
    if (body) scan(body, into, `${owner}.${name}`);
    return { name, line: lineOf(at), col: colOf(at), endLine: endOf(n), isAsync: kids(n).some((m) => m.type === "modifier" && m.text === "async"), params: paramsOf(field(n, "parameters") ?? kid(n, "parameter_list")), notes: notesOf(n), ...into };
  };

  const DECLS = new Set(["class_declaration", "interface_declaration", "record_declaration", "struct_declaration"]);
  const cls = (n: Node, outer?: string) => {
    const name = field(n, "name")!;
    const c: Cls = { ...(outer ? { outer } : {}), name: name.text, kind: n.type === "interface_declaration" ? "interface" : "class", line: lineOf(name), col: colOf(name), endLine: endOf(n), notes: notesOf(n), supers: kids(kid(n, "base_list")).map((b) => typeRef((b.type === "primary_constructor_base_type" ? kids(b)[0] : b)?.text)), fields: [], fns: [] };
    // (`class UsersController(IUserService users)`: what it's given is its to call)
    for (const p of paramsOf(kid(n, "parameter_list"))) c.fields.push({ ...p, notes: [], line: c.line });
    for (const m of kids(field(n, "body") ?? kid(n, "declaration_list"))) {
      if (DECLS.has(m.type)) cls(m, c.name);
      else if (m.type === "method_declaration") c.fns.push(fnOf(m, field(m, "name")!.text, c.name));
      else if (m.type === "constructor_declaration") c.fns.push(fnOf(m, "constructor", c.name));
      else if (m.type === "property_declaration") c.fields.push({ name: field(m, "name")!.text, type: typeRef(field(m, "type")?.text), notes: notesOf(m), line: lineOf(m) });
      else if (m.type === "field_declaration") {
        const v = kid(m, "variable_declaration");
        const fixed = kids(m).some((x) => x.type === "modifier" && (x.text === "const" || x.text === "static"));
        for (const d of kids(v).filter((x) => x.type === "variable_declarator")) {
          const f = field(d, "name")!.text;
          c.fields.push({ name: f, type: typeRef(field(v, "type")?.text), notes: notesOf(m), line: lineOf(d), ...(fixed ? { static: true as const } : {}) });
          const text = fixed && kids(d).length > 1 ? textOf(kids(d).at(-1)) : undefined;
          if (text !== undefined && /string/.test(kids(d).at(-1)!.type)) file.consts[`${c.name}.${f}`] = text;
        }
      }
    }
    file.classes.push(c);
  };

  const decls = (list: Node[]) => {
    for (const n of list) {
      if (n.type === "using_directive") file.imports.push(n.text.replace(/^(global\s+)?using\s+(static\s+)?|;$/g, "").trim());
      else if (n.type === "namespace_declaration" || n.type === "file_scoped_namespace_declaration") {
        file.pkg ||= field(n, "name")?.text ?? "";
        decls(kids(field(n, "body") ?? n));
      } else if (DECLS.has(n.type)) cls(n);
      else if (n.type === "global_statement") scan(n, { calls: [], locals: {} }, undefined);
    }
  };
  decls(kids(root));
  return file;
}
