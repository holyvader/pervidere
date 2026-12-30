import type { ApiCall, Connector, DbCall, GraphNode, HookUsage, ParamDef, Snapshot } from "@pervidere/schema";
import { contextOfCall, contextUses } from "../lib/contexts.ts";
import { addressOf, addressOpen } from "./address.ts";
import { type ConnectorIndex, placeKey, placeOf, type WayStep } from "./connectors.ts";
import type { GraphIndex } from "./relations.ts";

/**
 * The call tree view (components/views/CallTreeView.tsx): what an element calls — its hooks, the
 * functions and server actions it invokes — down to where it talks to an API, which is a leaf: the
 * API may be another repo, another language, so nothing behind it is followed. React Query data
 * shows on the way: a query's key, what a mutation invalidates and which queries (and their
 * readers) that refreshes; so do the React contexts it reads (`useContext(X)`, `use(XContext)`), with
 * who provides them. Pure: tested in test/callTree.test.ts.
 */
/** Where a call is: the caller (its file; a template's call: the template) and the line. */
export interface CallSite {
  from: string;
  line: number;
  /** 1-based column of the call (snapshots from EXTRACT_VERSION 34): the coverage lens's "did this call run" (F14). */
  col?: number;
}

export type CallRow =
  /** `member`: the class's method called (`Foo.find(…)`); its rows are then that method's own calls. */
  | { kind: "el"; id: string; via: "hook" | "call" | "action"; kids: CallRow[]; site?: CallSite; member?: string; event?: true }
  /** `path`: the call's URL with what the call sites hand in filled in (a helper's `{url}` parameter); else `call.path`. */
  /**
   * `connector`: the code doesn't tell this request, a connector does (`call.method` and `path` are its);
   * `spare`: a connector for it that isn't used, because the code tells it; `way`: the functions gone
   * through to get here, the sender last, when the code doesn't tell it (where a connector can hang).
   */
  | { kind: "api"; call: ApiCall; owner: string; path?: string; connector?: Connector; spare?: Connector; way?: WayStep[]; member?: string }
  /** A call to the database: a leaf, with the tables and fields it reads and writes. */
  | { kind: "db"; call: DbCall; owner: string }
  | { kind: "invalidates"; key: string[]; owner: string; kids: CallRow[] }
  | { kind: "query"; id: string; key: string[]; readers: string[]; line: number }
  | { kind: "context"; name: string; owner: string; providers: string[]; line?: number }
  /** A library's hook or function it calls (`useParams` from the router, `queryOptions`…); `lib`: the package's node, if known. */
  | { kind: "lib"; name: string; lib?: string; via: "hook" | "call"; owner: string; line?: number }
  /** A call the file no longer makes, in its diff only (lib/treeDiff.ts): as it was written. */
  | { kind: "was"; text: string; name: string; owner: string };

/** The relations a call tree follows. */
export const CALLS: Record<string, "hook" | "call" | "action"> = { usesHook: "hook", invokes: "call", invokesAction: "action" };
const MAX_DEPTH = 14;
/** The framework's own: every component uses them, they'd only crowd the tree. */
const COMMON_LIBS = /^(vue|svelte|solid-js(\/web|\/store)?|@angular\/core|react|react-dom|react-dom\/client|react\/jsx-runtime)$/;
const COMMON_HOOKS = new Set(["useState", "useEffect", "useLayoutEffect", "useInsertionEffect", "useMemo", "useCallback", "useRef", "useReducer", "useContext", "useId", "useTransition", "useDeferredValue", "useImperativeHandle", "useSyncExternalStore", "useDebugValue", "useOptimistic", "useActionState", "useFormStatus", "use"]);
const MAX_ROWS = 3000;

/** A library's hook worth a row: not React's own (useState…), not a context read (a CONTEXT row), not the project's (a call). */
function isLibraryHook(s: Snapshot, h: HookUsage): boolean {
  const target = h.targetId ? s.nodes[h.targetId] : undefined;
  if ((target && target.kind !== "external") || contextOfCall(h)) return false;
  if (target && COMMON_LIBS.test(target.name)) return false;
  return !(COMMON_HOOKS.has(h.hook.split(".").pop()!) && !target);
}

/** What can have a call tree: something that calls. */
export const CALLERS = new Set(["component", "hook", "function", "serverAction"]);

/**
 * Whether an element (or a file: any of its declarations, or its module-level code) has a call tree
 * to show — a call, a context read, an API call, an invalidation, a library's hook or function.
 * Cheap: one level, no tree built (the file tree greys out the rest in the call tree view).
 */
export function hasCallTree(s: Snapshot, index: GraphIndex, id: string): boolean {
  const n = s.nodes[id];
  if (!n) return false;
  const own = (x: GraphNode) =>
    calleesOf(s, index, x.id).length > 0 ||
    !!x.apiCalls?.length ||
    !!x.dbCalls?.length ||
    !!x.invalidatesQueries?.length ||
    !!x.hooksUsed?.some((h) => contextOfCall(h) || isLibraryHook(s, h)) ||
    !!x.libraryCalls?.some((c) => !COMMON_LIBS.test(s.nodes[c.lib]?.name ?? ""));
  if (n.kind === "module") return own(n) || (index.out.get(n.id) ?? []).some((e) => e.kind === "declares" && s.nodes[e.to] && CALLERS.has(s.nodes[e.to]!.kind) && own(s.nodes[e.to]!));
  return CALLERS.has(n.kind) && own(n);
}

/**
 * What it calls (the project's own: hooks, functions, server actions; not libraries, not types), in
 * source order: a class's methods each on their own (`member`). `inMember`: only the calls made from
 * that method of it (a class).
 */
export function calleesOf(s: Snapshot, index: GraphIndex, id: string, inMember?: string): Callee[] {
  const seen = new Set<string>();
  const out: Callee[] = [];
  for (const e of index.out.get(id) ?? []) {
    const via = CALLS[e.kind];
    const to = s.nodes[e.to];
    if (!via || !to || to.kind === "external" || to.kind === "type" || to.kind === "module") continue;
    // calls the snapshot tells apart (methods: theirs and the caller's); else the edge as one call
    const calls = e.calls?.filter((c) => inMember === undefined || c.in === inMember) ?? (inMember === undefined || !e.calls ? [{ line: e.line ?? 0, col: e.col, member: undefined, ...(e.event ? { event: true as const } : {}) }] : []);
    for (const c of calls) {
      // (a helper handed different URLs is as many calls)
      const args = "args" in c ? c.args : undefined;
      const named = "named" in c ? c.named : undefined;
      const key = `${e.to}.${c.member ?? ""}${args ? `(${args.join()})` : ""}${named ? JSON.stringify(named) : ""}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ id: e.to, via, ...("file" in c && c.file ? { file: c.file } : {}), line: c.line || e.line, ...(c.line ? (c.col ? { col: c.col } : {}) : e.col ? { col: e.col } : {}), member: c.member, ...(args ? { args } : {}), ...(named ? { named } : {}), ...(c.event ? { event: true as const } : {}) });
    }
  }
  // a class's method calling its own other methods (`this.load()`)
  if (inMember !== undefined) {
    for (const c of s.nodes[id]?.selfCalls ?? []) {
      const key = `${id}.${c.member}${c.args ? `(${c.args.join()})` : ""}${c.named ? JSON.stringify(c.named) : ""}`;
      if (c.in !== inMember || seen.has(key)) continue;
      seen.add(key);
      out.push({ id, via: "call", line: c.line, ...(c.col ? { col: c.col } : {}), member: c.member, ...(c.args ? { args: c.args } : {}), ...(c.named ? { named: c.named } : {}), ...(c.event ? { event: true as const } : {}) });
    }
  }
  return out.sort((a, b) => (a.line ?? Infinity) - (b.line ?? Infinity));
}

/** One thing an element calls: `args`, the arguments that are URLs (EdgeCall.args). */
export interface Callee {
  id: string;
  via: "hook" | "call" | "action";
  line?: number;
  col?: number;
  member?: string;
  args?: string[];
  /** What else it hands over that ends in a request (EdgeCall.named). */
  named?: Record<string, string>;
  /** The file the call is in, when it isn't the caller's own (a template's): its node. */
  file?: string;
  /** Called from an event handler of a component / hook (Edge.event, EdgeCall.event). */
  event?: true;
}

/**
 * A URL with the parameters a call hands in filled in: `{url}` → what the caller passed as `url`.
 * `env`: parameter name → the text the call site gave it.
 */
export function fillUrl(path: string, env: ReadonlyMap<string, string> | undefined): string {
  if (!env?.size || !path.includes("{")) return path;
  return path.replace(/\{([A-Za-z_$][\w$]*)\}/g, (all, name: string) => env.get(name) ?? all);
}

/** The parameters a call fills in: the callee's (method's) parameter names → the call site's URL arguments (themselves filled in from the caller's). */
function argsEnv(n: GraphNode, member: string | undefined, args: string[] | undefined, outer: ReadonlyMap<string, string> | undefined, named?: Record<string, string>): Map<string, string> | undefined {
  if (!args?.length && !named) return undefined;
  const params = signatureOf(n, member)?.params ?? [];
  const env = new Map<string, string>();
  for (const [name, t] of Object.entries(named ?? {})) env.set(name, fillUrl(t, outer));
  args?.forEach((a, i) => {
    const name = params[i]?.name;
    if (a && name && /^[A-Za-z_$][\w$]*$/.test(name)) env.set(name, fillUrl(a, outer));
  });
  return env.size ? env : undefined;
}

/** Within a class's method (its lines), or anywhere when no method is meant. */
function inMethod(n: GraphNode, member: string | undefined): (line: number | undefined) => boolean {
  // a store's hook on its own (Pinia's `useCart()`): what it does by itself, its actions wait to be called
  if (!member && n.kind === "hook") {
    const actions = n.functions?.filter((f) => f.endLine) ?? [];
    if (actions.length) return (line) => line === undefined || !actions.some((f) => f.loc.line <= line && line <= f.endLine!);
  }
  const fn = member ? n.functions?.find((f) => f.name === member) : undefined;
  if (!fn?.endLine) return () => true;
  return (line) => line !== undefined && line >= fn.loc.line && line <= fn.endLine!;
}

/** Who calls it: the elements using it as a hook or invoking it. */
export function callersOf(s: Snapshot, index: GraphIndex, id: string): string[] {
  const seen = new Set<string>();
  for (const e of index.in.get(id) ?? []) if (CALLS[e.kind] && s.nodes[e.from] && s.nodes[e.from]!.kind !== "module" && !seen.has(e.from)) seen.add(e.from);
  return [...seen];
}

/** A key prefix matches a query's key: each part equal, or either a variable (`{x}`). */
export function keyMatches(prefix: string[], key: string[]): boolean {
  if (prefix.length > key.length) return false;
  return prefix.every((p, i) => p === key[i] || p.startsWith("{") || key[i]!.startsWith("{"));
}

/** The queries an invalidated key refreshes, each with the elements reading it (its definer's callers). */
function refreshed(s: Snapshot, index: GraphIndex, key: string[]): CallRow[] {
  const rows: CallRow[] = [];
  for (const n of Object.values(s.nodes)) {
    for (const q of n.queries ?? []) {
      if (q.kind === "query" && q.key && keyMatches(key, q.key)) rows.push({ kind: "query", id: n.id, key: q.key, readers: callersOf(s, index, n.id), line: q.line });
    }
  }
  return rows;
}

const reachesApi = (rows: CallRow[]): boolean => rows.some((r) => r.kind === "api" || r.kind === "db" || (r.kind === "el" && reachesApi(r.kids)));

/** The call tree under an element (`member`: under that method of it). */
export function callTree(s: Snapshot, index: GraphIndex, rootId: string, member?: string, connectors?: ConnectorIndex): { rows: CallRow[]; truncated: boolean } {
  let count = 0;
  let truncated = false;
  const grow = (id: string, path: ReadonlySet<string>, depth: number, member?: string, env?: ReadonlyMap<string, string>, way: readonly WayStep[] = [], over?: ReadonlyMap<string, Connector>): CallRow[] => {
    const n = s.nodes[id];
    const rows: CallRow[] = [];
    const self = `${id}.${member ?? ""}`;
    if (!n || path.has(self) || depth > MAX_DEPTH) return rows;
    const next = new Set(path).add(self);
    const here0 = placeKey(placeOf(n, member));
    const wayHere = [...way, { id, ...(member ? { member } : {}) }];
    // the connectors that hang on it: from here down, the requests they stand for (the nearest one wins)
    const mine = connectors?.get(here0);
    const overHere = mine ? new Map([...(over ?? []), ...mine.map((c): [string, Connector] => [placeKey(c.sends), c])]) : over;
    // a class's method: only what's written in it
    const here = inMethod(n, member);
    // what it reads itself: React contexts (a context read through a hook shows under that hook)
    const read = new Set<string>();
    for (const h of n.hooksUsed ?? []) {
      const name = contextOfCall(h);
      if (!name || read.has(name) || !here(h.loc?.line)) continue;
      read.add(name);
      rows.push({ kind: "context", name, owner: id, providers: contextUses(s).get(name)?.providers ?? [], line: h.loc?.line });
    }
    // what it does with data itself: its API calls (leaves), what it invalidates
    for (const call of n.apiCalls ?? []) {
      if (!here(call.line)) continue;
      // a class only made here (`new BookingApi(config)`): what its methods send is told where they're called
      if (call.through && !member && depth > 0 && n.functions?.some((f) => f.endLine && f.loc.line <= call.line && call.line <= f.endLine)) continue;
      const filled = fillUrl(call.path, env);
      // (`request(method, url)`: the method the call site gives)
      const method = call.methodFrom ? env?.get(call.methodFrom) : undefined;
      const sent = method && /^[a-z]+$/i.test(method) ? { ...call, method: method.toUpperCase() } : call;
      // what the code doesn't tell, a connector may: never where the code tells it
      const open = call.via !== "trpc" && addressOpen(addressOf(sent, filled));
      const c = overHere?.get(here0);
      if (open && c) rows.push({ kind: "api", call: { ...sent, method: c.request.method, base: undefined }, owner: id, path: c.request.path, connector: c, way: wayHere, ...(member ? { member } : {}) });
      else rows.push({ kind: "api", call: sent, owner: id, ...(filled !== call.path ? { path: filled } : {}), ...(c ? { spare: c } : {}), ...(open ? { way: wayHere } : {}), ...(member && (open || c) ? { member } : {}) });
    }
    for (const call of n.dbCalls ?? []) if (here(call.line)) rows.push({ kind: "db", call, owner: id });
    if (!member) for (const key of n.invalidatesQueries ?? []) rows.push({ kind: "invalidates", key, owner: id, kids: refreshed(s, index, key) });
    // libraries' hooks and functions it calls (leaves: a library isn't followed), React's own left out
    const libs = new Set<string>();
    const lib = (name: string, libId: string | undefined, via: "hook" | "call", line?: number) => {
      const pkg = libId ? s.nodes[libId] : undefined;
      if ((pkg && COMMON_LIBS.test(pkg.name)) || libs.has(name)) return;
      libs.add(name);
      rows.push({ kind: "lib", name, lib: libId, via, owner: id, line });
    };
    // (the project's own hooks are calls, rows of their own; a context read is a CONTEXT row)
    for (const h of n.hooksUsed ?? []) if (isLibraryHook(s, h) && here(h.loc?.line)) lib(h.hook, h.targetId, "hook", h.loc?.line);
    // (a library call that is an API call — `axios({ url })`, `ky.get(…)` — is its API row)
    const isApi = (c: { name: string; line?: number }) => !!n.apiCalls?.some((a) => a.line === c.line && a.client && (c.name === a.client || c.name.startsWith(`${a.client}.`)));
    for (const c of n.libraryCalls ?? []) if (here(c.line) && !isApi(c)) lib(c.name, c.lib, "call", c.line);
    const add = (to: string, via: "hook" | "call" | "action", site?: CallSite, called?: string, args?: string[], event?: true, named?: Record<string, string>) => {
      if (++count > MAX_ROWS) {
        truncated = true;
        return;
      }
      const target = s.nodes[to];
      const inner = target ? argsEnv(target, called, args, env, named) : undefined;
      const kids = grow(to, next, depth + 1, called, inner, wayHere, overHere);
      // what builds an API call's URL (`axios({ url: ENDPOINTS.BY_ID(id) })`, `fetch(urlOf(x))`) and calls nothing: in the API row already
      if (!kids.length && site && n.apiCalls?.some((a) => a.line === site.line)) return;
      // called with another URL that leads to no API call: one row is enough
      if ((args || named) && rows.some((r) => r.kind === "el" && r.id === to && r.member === called) && !reachesApi(kids)) return;
      rows.push({ kind: "el", id: to, via, kids, site, member: called, ...(event ? { event } : {}) });
    };
    for (const c of calleesOf(s, index, id, member)) if (member || n.kind !== "hook" || c.file || here(c.line)) add(c.id, c.via, c.line ? { from: c.file ?? id, line: c.line, ...(c.col ? { col: c.col } : {}) } : undefined, c.member, c.args, c.event, c.named);
    // in the order the code is written: a library's call or an API call between the project's own (contexts first, invalidated keys last)
    const order = (r: CallRow) => (r.kind === "context" ? -1 : r.kind === "api" || r.kind === "db" ? r.call.line : r.kind === "lib" ? (r.line ?? Infinity) : r.kind === "el" ? (r.site?.line ?? Infinity) : Infinity);
    return rows.map((r) => ({ r, at: order(r) })).sort((x, y) => (x.at === y.at ? 0 : x.at - y.at)).map((x) => x.r);
  };
  const rows = grow(rootId, new Set(), 0, member);
  return { rows, truncated };
}

/**
 * What a call row's signature is: a class method's (`member`), a function's, hook's or server
 * action's own, a class's constructor (`new Foo(…)`); none for a component (rendered, not called) or
 * a file.
 */
export function signatureOf(n: GraphNode, member?: string): { params: ParamDef[]; returnType?: string } | undefined {
  if (member) return n.functions?.find((f) => f.name === member);
  if (n.kind !== "function" && n.kind !== "hook" && n.kind !== "serverAction") return undefined;
  const ctor = n.functions?.find((f) => f.name === "constructor");
  if (ctor) return { params: ctor.params };
  return n.signature ? { params: n.signature.params, returnType: n.signature.returnType ?? n.signature.returnWritten } : undefined;
}
