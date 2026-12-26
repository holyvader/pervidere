import { readFileSync, realpathSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import type { ApiField, GraphNode, OpenApiInfo, Snapshot } from "@pervidere/schema";
import { isMap, isScalar, LineCounter, type Node, parseDocument } from "yaml";

/*
 * A server in another language (Python, Go, Java…): its OpenAPI file, JSON or YAML, version 2 or 3, gives its
 * endpoints and the fields they take and answer with. No code behind them and no database: the file doesn't
 * say. Only the repository's own file is read; an address in it is never fetched.
 */

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_DEPTH = 3;
const MAX_FIELDS = 100;
const METHODS = ["get", "post", "put", "patch", "delete", "head", "options"];
/** Where the file usually is, when the backend's entry doesn't say. */
const PLACES = ["", "docs/", "doc/", "api/", "spec/", "openapi/", "swagger/", "static/", "public/"].flatMap((d) => ["openapi", "swagger"].flatMap((n) => ["json", "yaml", "yml"].map((x) => `${d}${n}.${x}`)));

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const obj = (v: unknown): Obj => (isObj(v) ? v : {});
const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);

/** A file of the folder, never one a link leads to outside it. */
function inside(dir: string, file: string): string | undefined {
  const at = join(dir, file);
  if (!statSync(at, { throwIfNoEntry: false })?.isFile()) return undefined;
  const real = realpathSync(at);
  return real.startsWith(realpathSync(dir) + sep) ? real : undefined;
}
/** The folder's OpenAPI file, by its usual names. */
export const findOpenApi = (dir: string): string | undefined => PLACES.find((p) => inside(dir, p));

/** Its endpoints as routes of a graph; throws when the file can't be read as one. */
export function openApiNodes(dir: string, file: string): GraphNode[] {
  const at = inside(dir, file);
  if (!at) throw new Error(`The repository has no file ${file}`);
  if (statSync(at).size > MAX_BYTES) throw new Error(`${file} is larger than 10 MB`);
  const lines = new LineCounter();
  // (JSON is YAML too: one reader, and each endpoint's line)
  const doc = parseDocument(readFileSync(at, "utf8"), { lineCounter: lines, uniqueKeys: false });
  if (doc.errors.length) throw new Error(`${file}: ${doc.errors[0]!.message.split("\n")[0]}`);
  const root = obj(doc.toJS({ maxAliasCount: 1000 }));
  if (!root.openapi && !root.swagger) throw new Error(`${file} isn't an OpenAPI file`);
  const lineOf = (path: string[]): number => {
    let cur: unknown = doc.contents;
    let line = 1;
    for (const key of path) {
      const pair = isMap(cur) ? cur.items.find((p) => isScalar(p.key) && String(p.key.value) === key) : undefined;
      if (!pair) break;
      const start = (pair.key as Node).range?.[0];
      if (start !== undefined) line = lines.linePos(start).line;
      cur = pair.value;
    }
    return line;
  };
  /** `#/components/schemas/User` → what's there; nothing outside this file. */
  const follow = (v: unknown, depth = 0): Obj => {
    const o = obj(v);
    const ref = str(o.$ref);
    if (!ref || depth > 10) return o;
    if (!ref.startsWith("#/")) return { title: ref.split("/").pop() };
    let cur: unknown = root;
    for (const part of ref.slice(2).split("/")) {
      const key = decodeURIComponent(part).replace(/~1/g, "/").replace(/~0/g, "~");
      cur = isObj(cur) && Object.hasOwn(cur, key) ? cur[key] : undefined;
    }
    return { title: ref.split("/").pop(), ...follow(cur, depth + 1) };
  };
  /** `allOf` as one; `anyOf` / `oneOf` without null, when one is left. */
  const whole = (v: unknown, depth = 0): Obj => {
    const s = follow(v);
    if (depth > 6) return s;
    if (Array.isArray(s.allOf)) {
      const parts = s.allOf.map((x) => whole(x, depth + 1));
      return { ...s, type: s.type ?? "object", properties: Object.assign({}, ...parts.map((p) => obj(p.properties)), obj(s.properties)), required: [...parts, s].flatMap((p) => (Array.isArray(p.required) ? p.required : [])) };
    }
    const some = [s.anyOf, s.oneOf].find(Array.isArray) as unknown[] | undefined;
    const left = some?.filter((x) => obj(x).type !== "null");
    if (left?.length !== 1) return s;
    const { anyOf: _any, oneOf: _one, ...rest } = s;
    return { ...rest, ...whole(left[0], depth + 1), ...(some!.length > 1 ? { nullable: true } : {}) };
  };
  const nameOf = (s: Obj): string => {
    const types = (Array.isArray(s.type) ? s.type : [s.type]).filter((t): t is string => typeof t === "string" && t !== "null");
    if (s.items !== undefined || types[0] === "array") return `${nameOf(whole(s.items))}[]`;
    if (Array.isArray(s.enum) && s.enum.length && s.enum.length <= 6) return s.enum.map((e) => JSON.stringify(e)).join(" | ");
    const some = [s.anyOf, s.oneOf].find(Array.isArray) as unknown[] | undefined;
    if (some) return some.slice(0, 5).map((x) => (obj(x).type === "null" ? "null" : nameOf(whole(x)))).join(" | ");
    if (types[0] === "object" || s.properties) return str(s.title) ?? "object";
    return types.length ? `${types.join(" | ")}${str(s.format) ? ` (${str(s.format)})` : ""}` : (str(s.title) ?? "any");
  };
  const fieldsOf = (v: unknown, depth = 0, seen: readonly string[] = []): ApiField[] => {
    let s = whole(v);
    while (s.items !== undefined) s = whole(s.items);
    const title = str(s.title);
    // (a tree: a comment with its replies)
    if (depth >= MAX_DEPTH || (title && seen.includes(title))) return [];
    const required = Array.isArray(s.required) ? s.required : [];
    return Object.entries(obj(s.properties)).slice(0, MAX_FIELDS).map(([name, x]) => {
      const f = whole(x);
      const fields = fieldsOf(f, depth + 1, title ? [...seen, title] : seen);
      return { name, type: `${nameOf(f)}${f.nullable === true || (Array.isArray(f.type) && f.type.includes("null")) ? " | null" : ""}`, ...(required.includes(name) ? {} : { optional: true as const }), ...(fields.length ? { fields } : {}) };
    });
  };
  const content = (v: Obj): unknown => {
    const c = obj(v.content);
    return v.schema ?? obj(c["application/json"] ?? c[Object.keys(c).find((k) => /json/.test(k)) ?? Object.keys(c)[0] ?? ""]).schema;
  };
  const shape = (schema: unknown) => (schema === undefined ? undefined : { type: nameOf(whole(schema)), fields: fieldsOf(schema) });
  // what every path starts with: `basePath` (2), the first server's path (3)
  const server = str(root.basePath) ?? str(obj(Array.isArray(root.servers) ? root.servers[0] : undefined).url) ?? "";
  const base = server.replace(/^[a-z][a-z\d+.-]*:\/\/[^/]*/i, "").replace(/\/+$/, "");
  const out: GraphNode[] = [];
  for (const [path, v] of Object.entries(obj(root.paths))) {
    if (!path.startsWith("/")) continue;
    const item = follow(v);
    for (const m of METHODS) {
      if (!isObj(item[m])) continue;
      const op = item[m];
      const url = `${/^\{/.test(base.slice(1)) ? "" : base}${path.replace(/\{([^}]+)\}/g, (_, n: string) => `:${n.replace(/\W/g, "_")}`)}`;
      const responses = obj(op.responses);
      const status = Object.keys(responses).find((k) => /^2/.test(k)) ?? (responses.default ? "default" : undefined);
      const params = [...(Array.isArray(item.parameters) ? item.parameters : []), ...(Array.isArray(op.parameters) ? op.parameters : [])].map((p) => follow(p));
      const query = params.filter((p) => p.in === "query" && str(p.name)).map((p): ApiField => ({ name: str(p.name)!, type: nameOf(whole(p.schema ?? p)), ...(p.required === true ? {} : { optional: true }) }));
      const takes = shape(op.requestBody ? content(follow(op.requestBody)) : params.find((p) => p.in === "body")?.schema);
      const answer = status ? shape(content(follow(responses[status]))) : undefined;
      const summary = str(op.summary) ?? str(op.operationId);
      const info: OpenApiInfo = { ...(summary ? { summary } : {}), ...(query.length ? { query } : {}), ...(takes ? { takes } : {}), ...(answer ? { answers: { status: status!, ...answer } } : {}) };
      out.push({
        id: `openapi:${m.toUpperCase()} ${url}`,
        kind: "route",
        name: `${m.toUpperCase()} ${url}`,
        filePath: file,
        loc: { line: lineOf(["paths", path, m]), col: 1 },
        route: { router: "openapi", url, segment: "", segmentKind: "static", params: [...url.matchAll(/:(\w+)/g)].map((x) => x[1]!), kind: "api", files: {}, methods: [m.toUpperCase()], openapi: info },
      } as unknown as GraphNode);
    }
  }
  return out;
}

/** A backend's graph with the endpoints of its OpenAPI file: the ones its code doesn't show already. */
export function withOpenApi(s: Snapshot, dir: string, file?: string): Snapshot {
  const has = Object.values(s.nodes).filter((n) => n.route?.kind === "api");
  const from = file ?? (has.length ? undefined : findOpenApi(dir));
  if (!from) return s;
  const key = (m: string, url: string) => `${m} ${url.replace(/:\w+|\[[^\]]+\]|\{[^}]+\}/g, ":")}`;
  const known = new Set(has.flatMap((n) => (n.route!.methods ?? []).map((m) => key(m, n.route!.url))));
  const nodes = { ...s.nodes };
  for (const n of openApiNodes(dir, from)) if (!known.has(key(n.route!.methods![0]!, n.route!.url))) nodes[n.id] = n;
  return { ...s, nodes };
}
