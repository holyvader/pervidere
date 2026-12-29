import type { Node } from "./grammars.ts";

/*
 * What a Java, Kotlin or C# file declares, as far as its syntax tells: classes with their annotations,
 * fields and methods, each method's calls by the name they're made on, and the endpoints written as
 * calls (Ktor's `get("/x") { }`, ASP.NET's `app.MapGet("/x", …)`). One shape for the three, so what
 * is an endpoint, a handler or a table is decided once (index.ts).
 */

/** An annotation or attribute: its unnamed values and its named ones, as text (see `textOf`). */
export interface Note {
  name: string;
  args: string[];
  named: Record<string, string[]>;
  line: number;
  col: number;
}

/** `Name<A, B>` */
export interface TypeRef {
  name: string;
  args: string[];
  /** As written, when it names the class it's in too (`Create.Command`). */
  full?: string;
}

export interface Call {
  /** The names it's made on (`this.users.find()` → `["this", "users"]`), none for a bare call; absent when it's made on something else (a call's result). */
  recv?: string[];
  name: string;
  line: number;
  col: number;
  /** Its arguments that are text ("" for the others). */
  args: string[];
  /** The types it names: `<User>`, `User.class`. */
  types: string[];
  /** What its first argument is: a type it makes (`new Create.Command(…)`), or a name (`=command`). */
  made?: string;
}

export interface Fn {
  name: string;
  line: number;
  col: number;
  endLine: number;
  isAsync: boolean;
  params: { name: string; type: TypeRef }[];
  notes: Note[];
  calls: Call[];
  /** Its variables whose type is written. */
  locals: Record<string, TypeRef>;
  /** Kotlin: the type it extends (`fun Route.users()`). */
  receiver?: string;
}

export interface Field {
  name: string;
  type: TypeRef;
  notes: Note[];
  line: number;
  /** What it's set to, when that's a call (`long("id")`). */
  init?: { name: string; args: string[]; types: string[] };
  static?: true;
}

export interface Cls {
  name: string;
  kind: "class" | "interface" | "object";
  line: number;
  col: number;
  endLine: number;
  notes: Note[];
  supers: TypeRef[];
  fields: Field[];
  fns: Fn[];
  /** The class it's written in. */
  outer?: string;
}

/** An endpoint written as a call. */
export interface Served {
  methods: string[];
  path: string;
  line: number;
  col: number;
  endLine: number;
  /** The function it's written in (`Class.method`, or a function's name), none at the top of a file. */
  in?: string;
  /** What its handler written in place calls. */
  calls: Call[];
  locals: Record<string, TypeRef>;
  /** A handler written elsewhere, by its name (`Handlers.Get`). */
  handler?: string[];
}

/** A function that declares endpoints, called under an address (`route("/api") { users() }`). */
export interface Mount {
  name: string;
  prefix: string;
  in?: string;
}

export interface FileModel {
  path: string;
  lang: "java" | "kotlin" | "c_sharp";
  pkg: string;
  imports: string[];
  classes: Cls[];
  fns: Fn[];
  served: Served[];
  mounts: Mount[];
  /** Text constants, by name and `Class.name`. */
  consts: Record<string, string>;
  lines: number;
}

/** A name that stands for text known elsewhere (a constant): kept in the text between these, filled in once every file is read. */
export const REF = "\u0001";
export const ref = (name: string): string => `${REF}${name}${REF}`;

export const kids = (n: Node | null | undefined): Node[] => (n ? (n.namedChildren.filter(Boolean) as Node[]) : []);
export const kid = (n: Node | null | undefined, ...types: string[]): Node | undefined => kids(n).find((c) => types.includes(c.type));
export const field = (n: Node | null | undefined, name: string): Node | undefined => n?.childForFieldName(name) ?? undefined;
export const lineOf = (n: Node): number => n.startPosition.row + 1;
export const colOf = (n: Node): number => n.startPosition.column + 1;
export const endOf = (n: Node): number => n.endPosition.row + 1;
export const last = (dotted: string): string => dotted.split(".").at(-1)!.trim();

/** `java.util.List<Team>?` → List, [Team] */
export function typeRef(text: string | undefined): TypeRef {
  const t = (text ?? "").replace(/\s+/g, "").replace(/\?+$/, "").replace(/(\[\])+$/, "");
  const at = t.indexOf("<");
  const full = (x: string) => (/^[A-Z]\w*\.[A-Z]\w*$/.test(x.split(".").slice(-2).join(".")) ? { full: x.split(".").slice(-2).join(".") } : {});
  if (at < 0) return { name: last(t), args: [], ...full(t) };
  const args: string[] = [];
  let depth = 0;
  let from = at + 1;
  for (let i = at + 1; i < t.length; i++) {
    const c = t[i];
    if (c === "<") depth++;
    else if (c === ">" && depth-- === 0) {
      args.push(t.slice(from, i));
      break;
    } else if (c === "," && depth === 0) {
      args.push(t.slice(from, i));
      from = i + 1;
    }
  }
  return { name: last(t.slice(0, at)), args: args.filter(Boolean).map((a) => typeRef(a.replace(/^(out|in|\?extends|\?super)(?=[A-Z])/, "")).name) };
}

/** Every node under `root` (itself too) for which `stop` isn't true: `stop` keeps a walk out of nested declarations. */
export function walk(root: Node, visit: (n: Node) => boolean | void): void {
  const todo: Node[] = [root];
  while (todo.length) {
    const n = todo.pop()!;
    if (visit(n) === false) continue;
    const c = kids(n);
    for (let i = c.length - 1; i >= 0; i--) todo.push(c[i]!);
  }
}
