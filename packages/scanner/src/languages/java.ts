import type { Node } from "./grammars.ts";
import { type Call, type Cls, type Field, type FileModel, type Fn, type Note, type TypeRef, colOf, endOf, field, kid, kids, last, lineOf, ref, typeRef, walk } from "./model.ts";

/* A Java file (tree-sitter-java): its classes, interfaces and records, nested ones too. */

/** A value as text: a string as written, a constant by its name (`ref`), `a + b` joined; undefined for the rest. */
function textOf(n: Node | undefined): string | undefined {
  if (!n) return undefined;
  switch (n.type) {
    case "string_literal":
      return kids(n).map((c) => c.text).join("");
    case "identifier":
    case "field_access":
    case "scoped_identifier":
      return ref(n.text.replace(/\s+/g, ""));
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
const listOf = (n: Node | undefined): string[] => (n?.type === "element_value_array_initializer" ? kids(n).flatMap((c) => textOf(c) ?? []) : (textOf(n) !== undefined ? [textOf(n)!] : []));

function notesOf(owner: Node): Note[] {
  const out: Note[] = [];
  for (const a of kids(kid(owner, "modifiers"))) {
    if (a.type !== "marker_annotation" && a.type !== "annotation") continue;
    const note: Note = { name: last(field(a, "name")?.text ?? ""), args: [], named: {}, line: lineOf(a), col: colOf(a) };
    for (const v of kids(field(a, "arguments"))) {
      if (v.type === "element_value_pair") note.named[field(v, "key")!.text] = listOf(field(v, "value"));
      else note.args.push(...listOf(v));
    }
    out.push(note);
  }
  return out;
}

const chain = (n: Node | undefined): string[] | undefined => {
  if (!n) return [];
  if (n.type === "identifier") return [n.text];
  if (n.type === "this") return ["this"];
  if (n.type === "field_access") {
    const before = chain(field(n, "object"));
    return before && [...before, field(n, "field")!.text];
  }
  return undefined;
};

function bodyOf(body: Node | undefined): { calls: Call[]; locals: Record<string, TypeRef> } {
  const calls: Call[] = [];
  const locals: Record<string, TypeRef> = {};
  if (!body) return { calls, locals };
  walk(body, (n) => {
    if (n.type === "class_declaration" || n.type === "interface_declaration") return false;
    if (n.type === "local_variable_declaration" || n.type === "resource") {
      const type = field(n, "type");
      const names = n.type === "resource" ? [field(n, "name")] : kids(n).filter((c) => c.type === "variable_declarator").map((d) => field(d, "name"));
      if (type && type.text !== "var") for (const name of names) if (name) locals[name.text] = typeRef(type.text);
    }
    if (n.type !== "method_invocation") return;
    const name = field(n, "name")!;
    const args = kids(field(n, "arguments"));
    calls.push({
      recv: chain(field(n, "object")),
      name: name.text,
      line: lineOf(name),
      col: colOf(name),
      args: args.map((a) => (a.type === "string_literal" ? (textOf(a) ?? "") : "")),
      types: [...kids(field(n, "type_arguments")).map((t) => typeRef(t.text).name), ...args.filter((a) => a.type === "class_literal").map((a) => typeRef(kids(a)[0]?.text).name)],
    });
  });
  return { calls, locals };
}

const paramsOf = (list: Node | undefined) => kids(list).filter((p) => p.type === "formal_parameter" || p.type === "spread_parameter").map((p) => ({ name: (field(p, "name") ?? kid(p, "variable_declarator"))?.text ?? "", type: typeRef((field(p, "type") ?? kids(p).find((c) => c.type.endsWith("type") || c.type === "type_identifier"))?.text) }));

function fnOf(n: Node, name: string): Fn {
  const at = field(n, "name") ?? n;
  return { name, line: lineOf(at), col: colOf(at), endLine: endOf(n), isAsync: false, params: paramsOf(field(n, "parameters")), notes: notesOf(n), ...bodyOf(field(n, "body")) };
}

const DECLS = new Set(["class_declaration", "interface_declaration", "record_declaration", "enum_declaration"]);

export function readJava(root: Node, path: string): FileModel {
  const file: FileModel = { path, lang: "java", pkg: "", imports: [], classes: [], fns: [], served: [], mounts: [], consts: {}, lines: endOf(root) };
  const cls = (n: Node) => {
    const name = field(n, "name")!;
    const c: Cls = { name: name.text, kind: n.type === "interface_declaration" ? "interface" : "class", line: lineOf(name), col: colOf(name), endLine: endOf(n), notes: notesOf(n), supers: [], fields: [], fns: [] };
    for (const s of [field(n, "superclass"), field(n, "interfaces"), kid(n, "extends_interfaces")]) {
      if (!s) continue;
      walk(s, (t) => {
        if (t.type === "type_identifier" || t.type === "generic_type" || t.type === "scoped_type_identifier") {
          c.supers.push(typeRef(t.text));
          return false;
        }
      });
    }
    // (a record's parts are its fields)
    if (n.type === "record_declaration") for (const p of paramsOf(field(n, "parameters"))) c.fields.push({ ...p, notes: [], line: c.line });
    for (const m of kids(field(n, "body"))) {
      if (DECLS.has(m.type)) cls(m);
      else if (m.type === "method_declaration") c.fns.push(fnOf(m, field(m, "name")!.text));
      else if (m.type === "constructor_declaration") c.fns.push(fnOf(m, "constructor"));
      else if (m.type === "field_declaration" || m.type === "constant_declaration") {
        const type = typeRef(field(m, "type")?.text);
        const isStatic = !!kid(m, "modifiers")?.children.some((x) => x?.type === "static") || m.type === "constant_declaration";
        for (const d of kids(m).filter((x) => x.type === "variable_declarator")) {
          const f: Field = { name: field(d, "name")!.text, type, notes: notesOf(m), line: lineOf(d), ...(isStatic ? { static: true as const } : {}) };
          c.fields.push(f);
          const text = isStatic && type.name === "String" ? textOf(field(d, "value")) : undefined;
          if (text !== undefined) file.consts[`${c.name}.${f.name}`] = text;
        }
      }
    }
    if (n.type !== "enum_declaration") file.classes.push(c);
  };
  for (const n of kids(root)) {
    if (n.type === "package_declaration") file.pkg = kids(n).at(-1)?.text ?? "";
    else if (n.type === "import_declaration") file.imports.push(n.text.replace(/^import\s+(static\s+)?|;$/g, "").trim());
    else if (DECLS.has(n.type)) cls(n);
  }
  return file;
}
