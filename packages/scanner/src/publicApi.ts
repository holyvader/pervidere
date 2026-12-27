import { createHash } from "node:crypto";
import { extname } from "node:path";
import { parseSync } from "oxc-parser";

/*
 * What a file offers to others: its exports with their shape as written (parameters, types, a class's public
 * members), followed through re-exports. For a flow's event about the public API (flowFiles.ts). It reads
 * syntax, not types: a return type nobody wrote down is unknown, and stays so when it changes.
 */

/** A file's exports before they are followed. */
interface Exports {
  own: Map<string, string>;
  /** `export { a as b } from "x"`, `export * from "x"` (both "*"), and what was imported to be exported. */
  from: { as: string; name: string; specifier: string }[];
}
export interface Api {
  /** Name → its shape. */
  names: Map<string, string>;
  /** Every file the exports come from, itself too. */
  files: Set<string>;
}
/** How a project is read: many files at once, and where an import leads. */
export interface ApiReader {
  read: (files: readonly string[]) => Promise<ReadonlyMap<string, string>>;
  resolve: (from: string, specifier: string) => string | undefined;
}

type Node = { type: string; start: number; end: number; [k: string]: unknown };
const isNode = (v: unknown): v is Node => !!v && typeof v === "object" && typeof (v as Node).type === "string";
const nodes = (v: unknown): Node[] => (Array.isArray(v) ? v.filter(isNode) : []);
const nameOf = (v: unknown): string => (isNode(v) ? String(v.name ?? v.value ?? "") : "");
const LOCAL_MAX = 30;

function read(file: string, text: string): Exports {
  const out: Exports = { own: new Map(), from: [] };
  let body: Node[];
  let code = text;
  try {
    const lang = /\.[cm]?ts$/.test(file) ? "ts" : /\.tsx$/.test(file) ? "tsx" : "jsx";
    const r = parseSync(file, text, { lang });
    body = nodes((r.program as unknown as { body: unknown }).body);
    // positions count UTF-16 units, like the string's own
    for (const c of r.comments) code = code.slice(0, c.start) + " ".repeat(c.end - c.start) + code.slice(c.end);
  } catch {
    return out;
  }
  const src = (n: unknown): string => (isNode(n) ? code.slice(n.start, n.end).replace(/\s+/g, " ").trim() : "");
  /** `: string` → `string`. */
  const type = (n: unknown): string | undefined => (isNode(n) ? src(n).replace(/^:\s*/, "") : undefined);
  const param = (p: Node): string => {
    if (p.type === "TSParameterProperty") return param(p.parameter as Node);
    if (p.type === "RestElement") return `...${type(p.typeAnnotation) ?? "?"}`;
    if (p.type === "AssignmentPattern") return `${param(p.left as Node).replace(/\?$/, "")}?`;
    return `${type(p.typeAnnotation) ?? "any"}${p.optional ? "?" : ""}`;
  };
  const fn = (f: Node): string => `${src(f.typeParameters)}(${nodes(f.params).map(param).join(", ")})${f.returnType ? ` => ${type(f.returnType)}` : ""}`;
  const isFn = (n: unknown): n is Node => isNode(n) && (n.type === "ArrowFunctionExpression" || n.type === "FunctionExpression");
  const member = (m: Node): string | undefined => {
    if (m.type === "StaticBlock" || m.accessibility === "private" || (isNode(m.key) && m.key.type === "PrivateIdentifier")) return undefined;
    if (m.type === "TSIndexSignature") return src(m);
    const key = `${m.static ? "static " : ""}${m.kind === "get" || m.kind === "set" ? `${m.kind} ` : ""}${src(m.key)}${m.optional ? "?" : ""}`;
    if (isFn(m.value) || (isNode(m.value) && m.value.type === "TSEmptyBodyFunctionExpression")) return `${key}${fn(m.value as Node)}`;
    return `${key}: ${type(m.typeAnnotation) ?? "any"}`;
  };
  const shape = (d: Node): string => {
    switch (d.type) {
      case "FunctionDeclaration":
      case "TSDeclareFunction":
      case "ArrowFunctionExpression":
      case "FunctionExpression":
        return fn(d);
      case "ClassDeclaration":
      case "ClassExpression": {
        const inside = nodes((d.body as Node | undefined)?.body).map(member).filter((m) => m !== undefined).sort();
        return `class${src(d.typeParameters)}${d.superClass ? ` extends ${src(d.superClass)}${src(d.superTypeArguments)}` : ""} { ${inside.join("; ")} }`;
      }
      case "VariableDeclarator": {
        const typed = type((d.id as Node).typeAnnotation);
        if (typed) return typed;
        return isFn(d.init) ? fn(d.init) : "value";
      }
      case "TSInterfaceDeclaration": {
        const over = nodes(d.extends).map(src).join(", ");
        return `interface${src(d.typeParameters)}${over ? ` extends ${over}` : ""} { ${nodes((d.body as Node).body).map((m) => src(m).replace(/[;,]$/, "")).sort().join("; ")} }`;
      }
      case "TSTypeAliasDeclaration":
        return `type${src(d.typeParameters)} = ${src(d.typeAnnotation)}`;
      case "TSEnumDeclaration":
        return `enum ${code.slice(d.start, d.end).replace(/\s+/g, " ").replace(/^.*?\{/, "{")}`;
      case "TSModuleDeclaration":
        return src(d);
      default:
        return "value";
    }
  };
  // every declaration of the file by name (overloads one after another), and what was imported
  const local = new Map<string, string>();
  const types = new Set<string>();
  const imported = new Map<string, { name: string; specifier: string }>();
  const declare = (d: Node): string[] => {
    if (d.type === "VariableDeclaration") return nodes(d.declarations).flatMap((v) => {
      const id = v.id as Node;
      if (id.type === "Identifier") return local.set(String(id.name), shape(v)), [String(id.name)];
      // `export const { a, b } = …`
      const names = [...src(id).matchAll(/([A-Za-z_$][\w$]*)\s*(?=[,}\]=]|$)/g)].map((m) => m[1]!);
      for (const n of names) local.set(n, "value");
      return names;
    });
    const name = nameOf(d.id);
    if (!name) return [];
    if (/^TS(?:Interface|TypeAlias|Enum)|^Class/.test(d.type)) types.add(name);
    const was = local.get(name);
    // an overloaded function's body isn't one of its shapes
    if (was === undefined) local.set(name, shape(d));
    else if (d.type !== "FunctionDeclaration") local.set(name, `${was}; ${shape(d)}`);
    return [name];
  };
  const exported = new Map<string, string>();
  for (const n of body) {
    const source = isNode(n.source) ? String(n.source.value) : undefined;
    if (n.type === "ImportDeclaration") {
      for (const s of nodes(n.specifiers)) imported.set(nameOf(s.local), { name: s.type === "ImportDefaultSpecifier" ? "default" : s.type === "ImportNamespaceSpecifier" ? "*" : nameOf(s.imported), specifier: source! });
    } else if (n.type === "ExportAllDeclaration") {
      if (isNode(n.exported)) out.own.set(nameOf(n.exported), `everything of ${source}`);
      else out.from.push({ as: "*", name: "*", specifier: source! });
    } else if (n.type === "ExportNamedDeclaration") {
      if (isNode(n.declaration)) for (const name of declare(n.declaration)) exported.set(name, name);
      for (const s of nodes(n.specifiers)) {
        const [name, as] = [nameOf(s.local), nameOf(s.exported)];
        if (source !== undefined) out.from.push({ as, name, specifier: source });
        else exported.set(as, name);
      }
    } else if (n.type === "ExportDefaultDeclaration") {
      const d = n.declaration as Node;
      if (d.type === "Identifier") exported.set("default", String(d.name));
      else {
        const [name] = declare(d);
        if (name) exported.set("default", name);
        else out.own.set("default", shape(d));
      }
    } else declare(n);
  }
  // the file's own types an export is written with belong to its shape, unless they are exported too
  const open = new Set(exported.values());
  const whole = (name: string): string => {
    const seen = new Set([name]);
    const parts = [local.get(name)!];
    for (let i = 0; i < parts.length && seen.size < LOCAL_MAX; i++)
      for (const [t] of parts[i]!.matchAll(/[A-Za-z_$][\w$]*/g)) {
        if (seen.has(t) || !types.has(t) || open.has(t)) continue;
        seen.add(t);
        parts.push(`${t}: ${local.get(t)!}`);
      }
    return parts.length > 1 ? `${parts[0]}, where ${parts.slice(1).join(", ")}` : parts[0]!;
  };
  for (const [as, name] of exported) {
    const i = imported.get(name);
    if (local.has(name)) out.own.set(as, whole(name));
    else if (i && i.name === "*") out.own.set(as, `everything of ${i.specifier}`);
    else if (i) out.from.push({ as, name: i.name, specifier: i.specifier });
    else out.own.set(as, "value");
  }
  return out;
}

/** Files read, by what is in them: at every turn most of a project is as it was. */
const seenTexts: Map<string, Exports> = ((globalThis as { __pvExports?: Map<string, Exports> }).__pvExports ??= new Map());
const SEEN_MAX = 20_000;
function readOnce(file: string, text: string): Exports {
  const key = `${extname(file)} ${createHash("sha1").update(text).digest("base64")}`;
  let e = seenTexts.get(key);
  if (!e) {
    if (seenTexts.size >= SEEN_MAX) seenTexts.delete(seenTexts.keys().next().value!);
    seenTexts.set(key, (e = read(file, text)));
  }
  return e;
}

/** The API of each file, its re-exports followed through the project's files (a package's are named, not opened). */
export async function apisOf(files: readonly string[], r: ApiReader, isSource: (f: string) => boolean): Promise<Map<string, Api>> {
  const known = new Map<string, Exports>();
  const leads = new Map<string, string | undefined>();
  let next = files.filter(isSource);
  while (next.length) {
    const texts = await r.read(next);
    const found = new Set<string>();
    let busy = 0;
    for (const f of next) {
      // a first read of a big project gives other requests their turn
      if (++busy % 100 === 0) await new Promise((ok) => setImmediate(ok));
      const e = texts.has(f) ? readOnce(f, texts.get(f)!) : { own: new Map<string, string>(), from: [] };
      known.set(f, e);
      for (const { specifier } of e.from) {
        const to = r.resolve(f, specifier);
        leads.set(`${f}\n${specifier}`, to);
        if (to && isSource(to) && !known.has(to)) found.add(to);
      }
    }
    next = [...found].filter((f) => !known.has(f));
  }
  const api = (file: string, open: ReadonlySet<string>): Api => {
    const e = known.get(file);
    const out: Api = { names: new Map(e?.own), files: new Set([file]) };
    const inside = new Set([...open, file]);
    // a name written out goes before one that comes with a star
    for (const x of [...(e?.from ?? [])].sort((a, b) => Number(a.as === "*") - Number(b.as === "*"))) {
      const to = leads.get(`${file}\n${x.specifier}`);
      const other = to !== undefined && known.has(to) && !inside.has(to) ? api(to, inside) : undefined;
      for (const f of other?.files ?? (to ? [to] : [])) out.files.add(f);
      if (x.as !== "*") out.names.set(x.as, other ? (other.names.get(x.name) ?? "missing") : `${x.name === "default" ? "the default" : x.name} of ${to ?? x.specifier}`);
      else if (other) {
        for (const [name, s] of other.names) if (name !== "default" && !out.names.has(name)) out.names.set(name, s);
      } else if (to === undefined || !inside.has(to)) out.names.set(`* from ${x.specifier}`, "everything");
    }
    return out;
  };
  return new Map(files.filter(isSource).map((f) => [f, api(f, new Set())]));
}

/** For comparing: written another way (spaces, commas, quotes) it is the same shape. */
const dense = (s: string) => s.replace(/'/g, '"').replace(/;/g, ",").replace(/\s*([^\w$\s])\s*/g, "$1").replace(/,(?=[}\])>]|$)/g, "").replace(/([=(<{:,])[|&]/g, "$1");
const short = (s: string) => (s.length > 160 ? `${s.slice(0, 159)}…` : s);

export interface ApiChange {
  file: string;
  to: string;
  note: string;
}
/** Exports that are gone or have another shape; a new one breaks nobody. `mine`: the files the change wrote, or took away. */
export function apiChanges(before: ReadonlyMap<string, Api>, now: ReadonlyMap<string, Api>, mine: ReadonlySet<string>): ApiChange[] {
  const out: ApiChange[] = [];
  for (const [file, was] of before) {
    const is = now.get(file);
    if (![...was.files, ...(is?.files ?? [])].some((f) => mine.has(f))) continue;
    if (!is) {
      if (was.names.size) out.push({ file, to: "the whole file", note: `is gone, with ${was.names.size === 1 ? "its export" : `its ${was.names.size} exports`} (${short([...was.names.keys()].join(", "))})` });
      continue;
    }
    for (const [name, shape] of was.names) {
      const s = is.names.get(name);
      // `missing`: the file it comes from doesn't export it any more
      if (s === undefined || (s === "missing" && shape !== "missing")) out.push({ file, to: name, note: "is gone" });
      else if (dense(s) !== dense(shape)) out.push({ file, to: name, note: `was ${short(shape)}, now ${short(s)}` });
    }
  }
  return out;
}
