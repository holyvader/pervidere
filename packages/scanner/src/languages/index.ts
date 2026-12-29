import { readFileSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type { DbCall, DbTable, Edge, EdgeCall, FnDef, GraphNode, RouteInfo, Snapshot } from "@pervidere/schema";
import { projectFiles } from "../codeNav.ts";
import { readCSharp } from "./csharp.ts";
import { LANG_OF, type Lang, parserFor } from "./grammars.ts";
import { readJava } from "./java.ts";
import { readKotlin } from "./kotlin.ts";
import { type Call, type Cls, type Field, type FileModel, type Fn, type Note, REF, type TypeRef, last } from "./model.ts";

/*
 * A backend written in Java, Kotlin or C#, read by its syntax (tree-sitter): its endpoints (Spring,
 * JAX-RS, Micronaut, Ktor, ASP.NET controllers and minimal APIs), the method that answers each, what
 * that method calls in the project (by the declared type of what it calls on, a MediatR message by the
 * class that handles its type) and the tables it reaches (Spring Data repositories, JPA entities,
 * Exposed tables, EF Core sets, one repository class for every table by the type it's written with). Added to the
 * folder's snapshot in the shapes the TypeScript scan gives, so the Call tree needs nothing new.
 * Only what's reachable from an endpoint becomes a node. Nothing is guessed: a call on something
 * whose type isn't written, or on a name several classes share with no import to tell them apart,
 * is left out.
 */

const TESTS = /(^|\/)(test|tests|androidTest|testFixtures|obj|bin|target)\/|[.\w]Tests?\//;
const FILE_MAX = 1_000_000;
const FILES_MAX = 20_000;
const READERS: Record<Lang, typeof readJava> = { java: readJava, kotlin: readKotlin, c_sharp: readCSharp };

/** The Java, Kotlin and C# files of a folder, read. */
export async function readLanguages(dir: string, files?: string[]): Promise<FileModel[]> {
  const mine = (files ?? (await projectFiles(dir))).filter((f) => LANG_OF[extname(f).slice(1)] && !TESTS.test(f)).sort().slice(0, FILES_MAX);
  const out: FileModel[] = [];
  let n = 0;
  for (const path of mine) {
    const lang = LANG_OF[extname(path).slice(1)]!;
    const parser = await parserFor(lang);
    if (!parser) continue;
    try {
      if (statSync(join(dir, path)).size > FILE_MAX) continue;
      const tree = parser.parse(readFileSync(join(dir, path), "utf8"));
      if (!tree) continue;
      try {
        out.push(READERS[lang](tree.rootNode, path));
      } finally {
        tree.delete();
      }
    } catch {
      // a file that can't be read or parsed isn't the backend's whole story: the rest is still told
    }
    // (the server answers other requests meanwhile)
    if (++n % 40 === 0) await new Promise((done) => setImmediate(done));
  }
  return out;
}

interface Known {
  cls: Cls;
  file: FileModel;
  id: string;
}
interface Place {
  /** The class it's in, if any. */
  k?: Known;
  file: FileModel;
  fn: Pick<Fn, "calls" | "locals" | "params">;
  /** The node the calls are written in, and its method there. */
  id: string;
  member?: string;
}

const SPRING: Record<string, string | undefined> = { GetMapping: "GET", PostMapping: "POST", PutMapping: "PUT", DeleteMapping: "DELETE", PatchMapping: "PATCH", RequestMapping: undefined };
const MICRONAUT: Record<string, string> = { Get: "GET", Post: "POST", Put: "PUT", Delete: "DELETE", Patch: "PATCH", Head: "HEAD", Options: "OPTIONS" };
const JAXRS = new Set(["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"]);
const ASPNET = /^Http(Get|Post|Put|Delete|Patch|Head|Options)$/;
const REPOSITORY = /^(Repository|(Jpa|Crud|ListCrud|PagingAndSorting|ListPagingAndSorting|Mongo|Reactive\w*|Coroutine\w*|R2dbc|Panache|Elasticsearch|Cassandra)Repository(Base)?)$/;
const EXPOSED = /^(Table|IdTable|IntIdTable|LongIdTable|UUIDTable|CompositeIdTable)$/;
const RAW = /^(JdbcTemplate|NamedParameterJdbcTemplate|JdbcClient|EntityManager|DSLContext|DatabaseClient|IDbConnection|DbConnection|SqlConnection|NpgsqlConnection|MySqlConnection)$/;
const MEDIATOR = /^(IMediator|ISender|IPublisher|Mediator)$/;
const HANDLER = /^I(Request|Notification|StreamRequest)Handler$/;
const RELATES = new Set(["ManyToOne", "OneToMany", "OneToOne", "ManyToMany"]);
const WRITES = /^(save|insert|update|upsert|persist|merge|add|create|put|store|replace|batchInsert|attach)/i;
const DELETES = /^(delete|remove|truncate|drop)/i;
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** The folder's snapshot with what its Java, Kotlin and C# code serves. */
export async function withLanguages(s: Snapshot, dir: string, files?: string[]): Promise<Snapshot> {
  const read = await readLanguages(dir, files);
  if (!read.length) return s;
  const added = build(read, dir);
  if (!Object.keys(added.nodes).length) return s;
  const tables = [...(s.tables ?? []), ...added.tables];
  return { ...s, nodes: { ...s.nodes, ...added.nodes }, edges: [...s.edges, ...added.edges], ...(tables.length ? { tables } : {}) };
}

export function build(read: FileModel[], dir: string): { nodes: Record<string, GraphNode>; edges: Edge[]; tables: DbTable[] } {
  const nodes: Record<string, GraphNode> = {};
  const edges: Edge[] = [];
  const byName = new Map<string, Known[]>();
  const fns = new Map<string, { fn: Fn; file: FileModel }[]>();
  const consts = new Map<string, Set<string>>();
  for (const file of read) {
    for (const cls of file.classes) byName.set(cls.name, [...(byName.get(cls.name) ?? []), { cls, file, id: `${file.path}#${cls.name}` }]);
    for (const fn of file.fns) fns.set(fn.name, [...(fns.get(fn.name) ?? []), { fn, file }]);
    for (const [name, text] of Object.entries(file.consts)) for (const key of new Set([name, last(name)])) consts.set(key, (consts.get(key) ?? new Set()).add(text));
  }

  // ── names ────────────────────────────────────────────────────────────────────────────────────
  /** The class a name stands for in a file: the only one of that name, else the one in its package, else the one it imports. */
  const resolve = (name: string | undefined, from: FileModel): Known | undefined => {
    const all = name ? byName.get(name) : undefined;
    if (!all?.length) return undefined;
    if (all.length === 1) return all[0];
    const near = all.filter((k) => k.file === from);
    if (near.length === 1) return near[0];
    const same = all.filter((k) => k.file.pkg === from.pkg);
    if (same.length === 1) return same[0];
    const imported = all.filter((k) => from.imports.some((i) => i === `${k.file.pkg}.${name}` || i === `${k.file.pkg}.*` || i === k.file.pkg));
    return imported.length === 1 ? imported[0] : undefined;
  };
  /** `Create.Command`: the class of that name written in the other. */
  const resolveIn = (full: string | undefined, from: FileModel): Known | undefined => {
    const [outer, name] = full?.includes(".") ? full.split(".").slice(-2) : [undefined, full];
    const inside = outer ? (byName.get(name!) ?? []).filter((k) => k.cls.outer === outer) : [];
    if (inside.length <= 1) return inside[0] ?? resolve(name, from);
    // (`Delete.Command` in several features: the one of the caller's own namespace, else the one it imports)
    const near = inside.filter((k) => k.file.pkg === from.pkg);
    const imported = inside.filter((k) => from.imports.includes(k.file.pkg));
    return near.length === 1 ? near[0] : near.length === 0 && imported.length === 1 ? imported[0] : undefined;
  };
  const supersOf = (k: Known, seen = new Set<Known>()): Known[] => {
    if (seen.has(k)) return [];
    seen.add(k);
    return k.cls.supers.flatMap((t) => {
      const up = resolve(t.name, k.file);
      return up ? [up, ...supersOf(up, seen)] : [];
    });
  };
  const fieldOf = (k: Known, name: string): Field | undefined => [k, ...supersOf(k)].flatMap((x) => x.cls.fields.filter((f) => f.name === name))[0];
  const ownerOf = (k: Known, method: string): Known | undefined => [k, ...supersOf(k)].find((x) => x.cls.fns.some((f) => f.name === method));
  const implementers = new Map<Known, Known[]>();
  for (const list of byName.values()) for (const k of list) for (const t of k.cls.supers) {
    const up = resolve(t.name, k.file);
    if (up) implementers.set(up, [...(implementers.get(up) ?? []), k]);
  }
  /** MediatR: a message's class → the classes that handle it (`IRequestHandler<Command, Result>`). */
  const handlers = new Map<Known, Known[]>();
  for (const list of byName.values()) for (const k of list) for (const t of k.cls.supers) {
    const message = HANDLER.test(t.name) ? ((k.cls.outer ? (byName.get(t.args[0] ?? "") ?? []).find((x) => x.file === k.file && x.cls.outer === k.cls.outer) : undefined) ?? resolve(t.args[0], k.file)) : undefined;
    if (message) handlers.set(message, [...(handlers.get(message) ?? []), k]);
  }
  /** The class that runs when a method is called on a type: the type's only implementation when it's an interface. */
  const runs = (k: Known): Known => {
    const impl = k.cls.kind === "interface" ? (implementers.get(k) ?? []).filter((x) => x.cls.kind !== "interface") : [];
    return impl.length === 1 ? impl[0]! : k;
  };

  /** Text with its constants filled in; one that isn't known stays as `{NAME}`. */
  const fill = (text: string, from: FileModel, owner?: string, depth = 0): string =>
    text.replace(new RegExp(`${REF}([^${REF}]*)${REF}`, "g"), (_m, name: string) => {
      const short = name.split(".").slice(-2).join(".");
      const own = from.consts[owner ? `${owner}.${name}` : name] ?? from.consts[name] ?? from.consts[short];
      const found = own ?? [consts.get(short), consts.get(last(name))].map((set) => (set?.size === 1 ? [...set][0] : undefined)).find((x) => x !== undefined);
      return found !== undefined && depth < 4 ? fill(found, from, owner, depth + 1) : `${REF}${last(name)}${REF}`;
    });
  /** An address's parts: `{id}` → `:id`, a rest → `*`, a constant that isn't known → `{NAME}`. */
  const segsOf = (path: string, from: FileModel, owner?: string): string[] =>
    fill(path, from, owner)
      .replace(/\{\s*(\*{1,2}|\.\.\.)\s*\w*\s*\}|\{\s*\w+\s*\.\.\.\s*\}|\*\*/g, "*")
      .replace(/\{\s*(\w+)\s*([:?=][^{}]*(\{[^{}]*\}[^{}]*)*)?\}/g, ":$1")
      .replace(new RegExp(`${REF}([^${REF}]*)${REF}`, "g"), "{$1}")
      .split("/")
      .filter(Boolean);
  const plain = (text: string) => last(text.replaceAll(REF, ""));

  // ── endpoints ────────────────────────────────────────────────────────────────────────────────
  interface Found {
    router: string;
    methods: string[];
    segs: string[];
    file: FileModel;
    line: number;
    col: number;
    /** The class and method that answer, or the code written in place. */
    handler?: { k: Known; member: string };
    inline?: { endLine: number; calls: Call[]; locals: Record<string, TypeRef>; in?: string };
  }
  const found: Found[] = [];
  const imports = (f: FileModel, re: RegExp) => f.imports.some((i) => re.test(i));
  const paths = (n: Note | undefined, ...names: string[]): string[] => {
    const all = n ? [...n.args, ...names.flatMap((x) => n.named[x] ?? [])] : [];
    return all.length ? all : [""];
  };
  for (const list of byName.values()) {
    for (const k of list) {
      const { cls, file } = k;
      const note = (name: string) => cls.notes.find((n) => n.name === name);
      // the class that answers: the one that implements an interface whose methods carry the addresses (a generated API)
      const at = runs(k);
      const noteAt = (name: string) => note(name) ?? at.cls.notes.find((n) => n.name === name);
      const answer = (fn: Fn) => ({ k: at.cls.fns.some((f) => f.name === fn.name) ? at : k, member: fn.name });
      const spring = imports(file, /^org\.springframework\.web\.bind\.annotation\b/) && !note("FeignClient");
      const jaxrs = imports(file, /^(jakarta|javax)\.ws\.rs\b/) && !note("RegisterRestClient");
      const micronaut = imports(file, /^io\.micronaut\.http\.annotation\b/) && !note("Client");
      const aspnet = file.lang === "c_sharp" && (!!note("ApiController") || !!note("Route") || cls.supers.some((t) => /^Controller(Base)?$/.test(t.name)) || cls.name.endsWith("Controller"));
      for (const fn of cls.fns) {
        const add = (router: string, methods: string[], prefixes: string[], own: string[], n: Note) => {
          for (const prefix of prefixes) for (const path of own) found.push({ router, methods, segs: [...segsOf(prefix, at.file, at.cls.name), ...segsOf(path, file, cls.name)], file, line: n.line, col: n.col, handler: answer(fn) });
        };
        for (const n of fn.notes) {
          if (spring && n.name in SPRING) {
            const methods = SPRING[n.name] ? [SPRING[n.name]!] : (n.named.method ?? []).map(plain);
            add("spring", methods.length ? methods : ["ALL"], paths(noteAt("RequestMapping"), "value", "path"), paths(n, "value", "path"), n);
          } else if (jaxrs && JAXRS.has(n.name)) {
            add("jax-rs", [n.name], paths(noteAt("Path")), paths(fn.notes.find((x) => x.name === "Path")), n);
          } else if (micronaut && MICRONAUT[n.name]) {
            add("micronaut", [MICRONAUT[n.name]!], paths(noteAt("Controller"), "value"), paths(n, "value", "uri"), n);
          } else if (aspnet && ASPNET.test(n.name)) {
            const token = (t: string) => t.replace(/\[controller\]/gi, cls.name.replace(/Controller$/, "").toLowerCase()).replace(/\[action\]/gi, fn.name.toLowerCase());
            const routes = cls.notes.filter((x) => x.name === "Route").flatMap((x) => paths(x, "Template"));
            const own = n.args.length || n.named.Template ? paths(n, "Template") : paths(fn.notes.find((x) => x.name === "Route"), "Template");
            for (const path of own) {
              // (`/x` and `~/x` start again at the root)
              const rooted = /^~?\//.test(path);
              add("aspnet", [n.name.slice(4).toUpperCase()], rooted || !routes.length ? [""] : routes.map(token), [token(path.replace(/^~/, ""))], n);
            }
          }
        }
      }
    }
  }
  // written as calls (Ktor, minimal APIs), under the addresses their function is called under
  const mountsOf = (fn: string | undefined, seen: string[] = []): string[] => {
    const name = fn ? last(fn) : undefined;
    if (!name || seen.includes(name) || seen.length > 5) return [""];
    const at = read.flatMap((f) => f.mounts.filter((m) => m.name === name).flatMap((m) => mountsOf(m.in, [...seen, name]).map((p) => `${p}/${fill(m.prefix, f)}`)));
    return at.length ? [...new Set(at)].slice(0, 4) : [""];
  };
  for (const file of read) {
    for (const e of file.served) {
      const owner = e.in?.includes(".") ? resolve(e.in.split(".")[0], file) : undefined;
      const by = e.handler;
      const target = by && by.length === 2 ? resolve(by[0], file) : by?.length === 1 ? owner : undefined;
      const handler = target && by && target.cls.fns.some((f) => f.name === by.at(-1)) ? { k: target, member: by.at(-1)! } : undefined;
      for (const prefix of mountsOf(e.in)) {
        found.push({ router: file.lang === "kotlin" ? "ktor" : "aspnet", methods: e.methods, segs: [...segsOf(prefix, file), ...segsOf(e.path, file, owner?.cls.name)], file, line: e.line, col: e.col, ...(handler ? { handler } : by ? {} : { inline: { endLine: e.endLine, calls: e.calls, locals: e.locals, ...(e.in ? { in: e.in } : {}) } }) });
      }
    }
  }
  if (!found.length) return { nodes, edges, tables: [] };

  // ── tables ───────────────────────────────────────────────────────────────────────────────────
  const tables = new Map<Known, DbTable>();
  const typeText = (t: TypeRef) => `${t.name}${t.args.length ? `<${t.args.join(", ")}>` : ""}`;
  const tableOf = (k: Known, via: string, name = k.cls.name): DbTable => {
    let t = tables.get(k);
    if (!t) {
      const twice = (byName.get(k.cls.name)?.length ?? 0) > 1;
      const own = [...supersOf(k).reverse(), k].flatMap((x) => x.cls.fields).filter((f) => !f.static && !f.notes.some((n) => n.name === "Transient" || n.name === "NotMapped"));
      t = { id: `model:${k.cls.name}${twice ? `@${k.file.path}` : ""}`, name, via, file: k.file.path, line: k.cls.line, fields: [] };
      tables.set(k, t);
      t.fields = own.map((f) => {
        if (via === "exposed") {
          const to = /^(reference|optReference)$/.test(f.init?.name ?? "") ? resolve(f.init!.args[1], k.file) : undefined;
          return { name: f.name, type: f.init?.name ?? typeText(f.type), line: f.line, ...(to && exposedName(to) ? { relation: tableOf(to, "exposed", exposedName(to)).id } : {}) };
        }
        const to = via !== "ef" && !f.notes.some((n) => RELATES.has(n.name)) ? undefined : resolve(f.type.args.at(-1) ?? f.type.name, k.file);
        const other = to && (via === "ef" ? efEntities.get(to) : entityVia(to)) ? tableOf(to, via) : undefined;
        return { name: f.name, type: typeText(f.type), line: f.line, ...(other ? { relation: other.id } : {}) };
      });
    }
    return t;
  };
  const entityVia = (k: Known): string | undefined => (k.cls.notes.some((n) => n.name === "Entity") ? "jpa" : k.cls.notes.some((n) => n.name === "Document" || n.name === "Table") ? "spring-data" : undefined);
  const exposedName = (k: Known): string | undefined => (k.cls.kind === "object" && k.cls.supers.some((t) => EXPOSED.test(t.name)) ? (k.cls.notes.find((n) => n.name.startsWith(":"))?.args[0] ?? k.cls.name) : undefined);
  /** EF Core: an entity → the name of its set in a context (`DbSet<User> Users`). */
  const efEntities = new Map<Known, string>();
  const contexts = new Set<Known>();
  for (const list of byName.values()) for (const k of list) {
    if (k.file.lang !== "c_sharp" || ![k.cls, ...supersOf(k).map((x) => x.cls)].some((c) => c.supers.some((t) => /DbContext$/.test(t.name)))) continue;
    contexts.add(k);
    for (const f of k.cls.fields) {
      const entity = f.type.name === "DbSet" ? resolve(f.type.args[0], k.file) : undefined;
      if (entity && !efEntities.has(entity)) efEntities.set(entity, f.name);
    }
  }
  /** A Spring Data repository: the entity it keeps. */
  const kept = (k: Known): string | undefined => {
    if (k.cls.kind !== "interface" && !k.cls.supers.some((t) => /^Panache/.test(t.name))) return undefined;
    for (const x of [k, ...supersOf(k)]) for (const t of x.cls.supers) if (REPOSITORY.test(t.name) && t.args[0]) return t.args[0];
    return undefined;
  };

  // ── nodes and calls, from the endpoints down ─────────────────────────────────────────────────
  const fnDef = (f: Fn): FnDef => ({ name: f.name, isAsync: f.isAsync, params: f.params.map((p) => ({ name: p.name, ...(p.type.name ? { type: typeText(p.type), written: typeText(p.type) } : {}), optional: false })), loc: { line: f.line, col: f.col }, endLine: f.endLine });
  const moduleOf = (file: FileModel): string => {
    nodes[file.path] ??= { id: file.path, kind: "module", name: basename(file.path), filePath: file.path, absPath: join(dir, file.path), loc: { line: 1, col: 1 }, lines: file.lines, moduleType: "server" };
    return file.path;
  };
  const declare = (id: string, file: FileModel, n: Omit<GraphNode, "id" | "kind" | "filePath" | "absPath" | "moduleId" | "moduleType">) => {
    nodes[id] = { id, kind: "function", filePath: file.path, absPath: join(dir, file.path), moduleId: moduleOf(file), moduleType: "server", ...n };
    edges.push({ from: file.path, to: id, kind: "declares" });
  };
  const todo: Place[] = [];
  const classNode = (k: Known): string => {
    if (!nodes[k.id]) {
      declare(k.id, k.file, { name: k.cls.outer ? `${k.cls.outer}.${k.cls.name}` : k.cls.name, loc: { line: k.cls.line, col: k.cls.col }, endLine: k.cls.endLine, exported: true, functions: k.cls.fns.map(fnDef) });
      for (const fn of k.cls.fns) todo.push({ k, file: k.file, fn, id: k.id, member: fn.name });
    }
    return k.id;
  };
  const fnNode = (x: { fn: Fn; file: FileModel }): string => {
    const id = `${x.file.path}#${x.fn.name}`;
    if (!nodes[id]) {
      declare(id, x.file, { name: x.fn.name, loc: { line: x.fn.line, col: x.fn.col }, endLine: x.fn.endLine, exported: true, signature: { params: fnDef(x.fn).params } });
      todo.push({ file: x.file, fn: x.fn, id });
    }
    return id;
  };

  const taken = new Set<string>();
  for (const e of found) {
    const how = e.methods.join(", ");
    const url = `/${e.segs.join("/")}`;
    let id = `route:${how} ${url}`;
    if (taken.has(id)) {
      id = `${id} ${e.file.path}`;
      for (let n = 2, b = id; taken.has(id); n++) id = `${b}:${n}`;
    }
    taken.add(id);
    let runsId: string;
    if (e.handler) runsId = classNode(e.handler.k);
    else {
      // code written in place: a function of its own, so its calls aren't the whole file's
      runsId = `${e.file.path}#${how} ${url}${nodes[`${e.file.path}#${how} ${url}`] ? `:${e.line}` : ""}`;
      declare(runsId, e.file, { name: `${how} ${url}`, loc: { line: e.line, col: e.col }, endLine: e.inline?.endLine ?? e.line });
      const owner = e.inline?.in?.includes(".") ? resolve(e.inline.in.split(".")[0], e.file) : undefined;
      const outer = owner ? owner.cls.fns.find((f) => f.name === last(e.inline!.in!)) : e.file.fns.find((f) => f.name === e.inline?.in);
      if (e.inline) todo.push({ ...(owner ? { k: owner } : {}), file: e.file, fn: { calls: e.inline.calls, locals: { ...outer?.locals, ...e.inline.locals }, params: outer?.params ?? [] }, id: runsId });
    }
    const route: RouteInfo = { router: e.router, url, segment: "", segmentKind: "static", params: e.segs.flatMap((x) => (x === "*" ? ["*"] : [...x.matchAll(/:(\w+)/g)].map((m) => m[1]!))), kind: "api", files: { route: runsId }, methods: e.methods, ...(e.handler ? { member: e.handler.member } : {}) };
    nodes[id] = { id, kind: "route", name: `${how} ${url}`, filePath: e.file.path, absPath: join(dir, e.file.path), loc: { line: e.line, col: e.col }, route };
    edges.push({ from: id, to: moduleOf(e.file), kind: "routeFile" });
  }

  const calls = new Map<string, Edge>();
  const link = (from: Place, to: string, c: Call, member?: string) => {
    const at: EdgeCall = { ...(member ? { member } : {}), ...(from.member ? { in: from.member } : {}), line: c.line, col: c.col };
    if (to === from.id) {
      // (a class's method calling another of its own)
      if (member && from.member && member !== from.member) {
        const list = (nodes[to]!.selfCalls ??= []);
        if (!list.some((x) => x.in === at.in && x.member === member)) list.push(at);
      }
      return;
    }
    let e = calls.get(`${from.id}\0${to}`);
    if (!e) {
      e = { from: from.id, to, kind: "invokes", line: c.line, col: c.col, calls: [] };
      calls.set(`${from.id}\0${to}`, e);
      edges.push(e);
    }
    if (!e.calls!.some((x) => x.in === at.in && x.member === at.member)) e.calls!.push(at);
  };
  const db = (from: Place, call: Omit<DbCall, "line" | "col">, c: Call) => {
    (nodes[from.id]!.dbCalls ??= []).push({ ...call, line: c.line, col: c.col });
  };
  const fieldsOf = (t: DbTable, op: string): Pick<DbCall, "reads" | "writes" | "filters"> => {
    const all = [{ table: t.id, fields: t.fields.filter((f) => !f.relation).map((f) => f.name), all: true as const }];
    // (Spring Data's names: `findByEmailAndTeamId`)
    const by = /^(?:find|read|get|query|search|stream|count|exists|delete|remove)\w*?By([A-Z]\w*)$/.exec(op)?.[1]?.split("OrderBy")[0];
    const asked = (by?.split(/And|Or(?=[A-Z])/) ?? []).map((x) => lower(x.replace(/(IgnoreCase|GreaterThanEqual|LessThanEqual|GreaterThan|LessThan|Containing|Contains|StartingWith|EndingWith|Between|NotIn|In|NotLike|Like|IsNull|IsNotNull|NotNull|Not|Before|After|Equals|True|False)$/, ""))).filter((x) => t.fields.some((f) => f.name === x));
    return { ...(DELETES.test(op) ? {} : WRITES.test(op) ? { writes: all } : { reads: all }), ...(asked.length ? { filters: [{ table: t.id, fields: asked }] } : {}) };
  };

  for (let from = todo.shift(); from; from = todo.shift()) {
    const { k, file, fn } = from;
    const typeOf = (name: string): TypeRef | undefined => fn.locals[name] ?? fn.params.find((p) => p.name === name)?.type ?? (k ? fieldOf(k, name)?.type : undefined);
    for (const c of fn.calls) {
      if (!c.recv) continue;
      const names = c.recv[0] === "this" ? c.recv.slice(1) : c.recv;
      if (!names.length) {
        // its own method, one it inherits, or a function of the project
        const owner = k ? ownerOf(k, c.name) : undefined;
        if (owner) link(from, classNode(owner), c, c.name);
        else {
          const all = fns.get(c.name) ?? [];
          const one = all.length === 1 ? all[0] : all.find((x) => x.file === file);
          if (one && c.recv.length === 0) link(from, fnNode(one), c);
        }
        continue;
      }
      let type = typeOf(names[0]!);
      let on = type?.name ? resolve(type.name, file) : c.recv[0] !== "this" && /^[A-Z]/.test(names[0]!) ? resolve(names[0], file) : undefined;
      if (!type?.name && !on) continue;
      let set: string | undefined;
      for (const name of names.slice(1)) {
        const f: Field | undefined = on ? fieldOf(on, name) : undefined;
        // (EF Core: a set of the context is its table)
        if (on && contexts.has(on) && f?.type.name === "DbSet") set = name;
        type = f?.type;
        on = f?.type.name ? resolve(f.type.args[0] && f.type.name === "DbSet" ? f.type.args[0] : f.type.name, on!.file) : undefined;
        if (!f) break;
      }
      if (set && on) {
        const t = tableOf(on, "ef");
        db(from, { via: "ef", op: c.name.replace(/Async$/, ""), table: t.id, name: set, ...fieldsOf(t, c.name) }, c);
        continue;
      }
      const entity = on ? kept(on) : undefined;
      if (on && entity) {
        const e = resolve(entity, on.file);
        const t = e ? tableOf(e, entityVia(e) ?? "spring-data") : undefined;
        db(from, { via: t?.via ?? "spring-data", op: c.name, ...(t ? { table: t.id, ...fieldsOf(t, c.name) } : { unknown: true as const }), name: entity }, c);
        continue;
      }
      if (on && exposedName(on)) {
        const t = tableOf(on, "exposed", exposedName(on));
        db(from, { via: "exposed", op: c.name, table: t.id, name: on.cls.name, ...fieldsOf(t, c.name) }, c);
        continue;
      }
      // a message sent through MediatR: the class that handles its type runs
      if (type && MEDIATOR.test(type.name) && /^(Send|Publish|CreateStream)(Async)?$/.test(c.name) && c.made) {
        const message = c.made.startsWith("=") ? resolveIn(typeOf(c.made.slice(1))?.full ?? typeOf(c.made.slice(1))?.name, file) : resolveIn(c.made, file);
        for (const h of (message && handlers.get(message)) ?? []) link(from, classNode(h), c, h.cls.fns.find((f) => /^Handle(Async)?$/.test(f.name))?.name ?? "Handle");
        continue;
      }
      // one repository class for every table (`IRepository<Order>`): the table is the type it's written with
      const row = type && /Repository/.test(type.name) && type.args.length === 1 ? resolve(type.args[0], file) : undefined;
      const rowVia = row ? (efEntities.has(row) ? "ef" : entityVia(row)) : undefined;
      if (row && rowVia) {
        const t = tableOf(row, rowVia);
        db(from, { via: rowVia, op: c.name.replace(/Async$/, ""), table: t.id, name: efEntities.get(row) ?? row.cls.name, ...fieldsOf(t, c.name) }, c);
        continue;
      }
      if (!on && type && RAW.test(type.name)) {
        const e = resolve(c.types[0], file);
        const t = e && entityVia(e) ? tableOf(e, entityVia(e)!) : undefined;
        db(from, { via: t?.via ?? "sql", op: c.name, ...(t ? { table: t.id, ...fieldsOf(t, c.name) } : { unknown: true as const }), name: t?.name ?? names.at(-1)! }, c);
        continue;
      }
      if (!on) continue;
      const target = runs(on);
      const owner = ownerOf(target, c.name) ?? (target !== on ? ownerOf(on, c.name) : undefined);
      // (reading a field of a record or an entity through its accessor isn't a step of the work)
      const accessor = /^(get|set|is)[A-Z]/.test(c.name) && owner && fieldOf(owner, lower(c.name.replace(/^(get|set|is)/, "")));
      if (owner && !accessor) link(from, classNode(owner), c, c.name);
    }
  }
  return { nodes, edges, tables: [...tables.values()] };
}
