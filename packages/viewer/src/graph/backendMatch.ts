import type { ApiCall, Backend, Connector, GraphNode, Snapshot } from "@pervidere/schema";
import { addressOf, templateOf } from "./address.ts";

export { addressOf, addressOpen } from "./address.ts";

/*
 * Which backend answers a request, and with which endpoint. The project says what its addresses start with
 * (`.pervidere/backends.json`, `answers`); what's left of the address is looked up among the backend's
 * endpoints. Nothing is guessed: several that fit are all given back. Pure: tested in test/backendMatch.test.ts.
 */

/** What a request is kept under in the file: `GET {API_URL}/articles/{slug}`. */
export const requestKey = (method: string, address: string) => `${method.toUpperCase()} ${address}`;

/** What follows `start` in an address; undefined: it doesn't start with it (`/api` isn't the start of `/apiary`). */
export function restAfter(address: string, start: string): string | undefined {
  const s = start.trim().replace(/\/+$/, "");
  // (`/`: any address without a server's name)
  if (!s) return start.trim() && address.startsWith("/") ? address : undefined;
  if (!address.toLowerCase().startsWith(s.toLowerCase())) return undefined;
  const rest = address.slice(s.length);
  return !rest || /^[/{[?]/.test(rest) || s.endsWith("}") ? rest : undefined;
}

/** What an address starts with: another server's name, a base only known when the code runs, `/api`, or `/`. */
const leadOf = (address: string) => /^[a-z][a-z\d+.-]*:\/\/[^/{]+/i.exec(address)?.[0] ?? /^\{[^}]*\}/.exec(address)?.[0] ?? (/^\/api(?=\/|$)/.test(address) ? "/api" : address.startsWith("/") ? "/" : undefined);
/** The same, when it says where the request goes; not `{url}`: a function's own parameter, whatever its callers give. */
export function startOf(address: string): string | undefined {
  const lead = leadOf(address);
  return lead && /^\{(url|path|endpoint|uri|route|href|input|request|resource)\}$/i.test(lead) ? undefined : lead;
}
/** In `answers`: every address no other backend takes, but one with another server's name written in it. */
export const REST = "*";
/** A request made with an address given to its function: nothing of it is known here. */
export const addressUnknown = (address: string) => /^\{[^}]*\}$/.test(address) && !startOf(address);

export interface Answering {
  backend: Backend;
  /** The part of `answers` that matched. */
  start: string;
  rest: string;
}

/** The backend a request goes to: the one with the longest start that fits, else the one that takes the rest. */
export function backendFor(backends: readonly Backend[], call: Pick<ApiCall, "via">, address: string): Answering | undefined {
  let best: Answering | undefined;
  let other: Backend | undefined;
  for (const backend of backends)
    for (const start of backend.answers) {
      if (start === REST) {
        other ??= backend;
        continue;
      }
      const rest = restAfter(address, start);
      if (rest !== undefined && (!best || start.length > best.start.length)) best = { backend, start, rest };
    }
  // (a tRPC procedure has no address: the only backend, if there's one)
  if (!best && call.via === "trpc" && backends.length === 1) return { backend: backends[0]!, start: "", rest: address };
  if (!best && other && !/^[a-z][a-z\d+.-]*:\/\//i.test(address)) {
    const start = leadOf(address) ?? "";
    return { backend: other, start, rest: (start && restAfter(address, start)) || (start ? "" : address) };
  }
  return best;
}

const segsOf = (path: string) => path.replace(/[?#].*$/, "").split("/").filter(Boolean);
const open = (seg: string) => /[{[]/.test(seg);
const param = (seg: string) => /^[:*[{]/.test(seg);
const isRest = (seg: string) => /^(\*|\[\[?\.\.\.|:\w+\*)/.test(seg);

export interface EndpointRef {
  id: string;
  method: string;
  url: string;
}
const cache = new WeakMap<Snapshot, EndpointRef[]>();
/** Every endpoint a server has, a method each. */
export function endpointsOf(s: Snapshot): EndpointRef[] {
  let list = cache.get(s);
  if (!list) {
    const answers = (n: GraphNode) => n.kind === "route" && n.route?.kind === "api" && n.route.router !== "electron";
    list = Object.values(s.nodes).flatMap((n) => (answers(n) ? (n.route!.methods?.length ? n.route!.methods : ["ALL"]).map((m) => ({ id: n.id, method: m.toUpperCase(), url: n.route!.url })) : []));
    cache.set(s, list);
  }
  return list;
}
export const endpointKey = (e: EndpointRef) => `${e.method} ${e.url}`;

/** Whether an endpoint's path takes the request's; `loose`: a part only known at run time may be any word of it. */
function fits(endpoint: string[], asked: string[], loose: boolean): boolean {
  for (let i = 0; i < endpoint.length; i++) {
    const e = endpoint[i]!;
    if (isRest(e)) return asked.length > i || e.startsWith("[[");
    const a = asked[i];
    if (a === undefined) return false;
    if (e.toLowerCase() === a.toLowerCase() || param(e)) continue;
    if (!loose || !open(a)) return false;
  }
  return endpoint.length === asked.length;
}

export type Match = { kind: "one"; endpoint: EndpointRef; picked?: true } | { kind: "several"; endpoints: EndpointRef[] } | { kind: "none" };

/** The endpoint that answers `method rest`. A pick kept in the project's file comes first. */
export function matchEndpoint(s: Snapshot, call: Pick<ApiCall, "method" | "via" | "path">, a: Answering, address: string): Match {
  const all = endpointsOf(s);
  const method = call.method.toUpperCase();
  const pick = a.backend.picks?.[requestKey(method, address)];
  const picked = pick ? all.find((e) => endpointKey(e) === pick) : undefined;
  if (picked) return { kind: "one", endpoint: picked, picked: true };
  const ok = all.filter((e) => e.method === method || e.method === "ALL");
  if (call.via === "trpc") {
    const one = ok.find((e) => e.url === call.path);
    return one ? { kind: "one", endpoint: one } : { kind: "none" };
  }
  const starts = segsOf(a.start.replace(/^[a-z][a-z\d+.-]*:\/\/[^/]+/i, "").replace(/^\{[^}]*\}/, ""));
  const rest = segsOf(a.rest);
  // its path as the server has it: without what the address starts with (a proxy takes it off), or with it
  const paths = starts.length ? [[...starts, ...rest], rest] : [rest];
  const settle = (list: EndpointRef[]): Match | undefined => {
    if (!list.length) return undefined;
    // `/articles/feed` before `/articles/:slug`, as a server would choose
    const free = (e: EndpointRef) => segsOf(e.url).filter(param).length + (segsOf(e.url).some(isRest) ? 10 : 0) + (e.method === "ALL" ? 0.5 : 0);
    const least = Math.min(...list.map(free));
    const best = list.filter((e) => free(e) === least);
    return best.length === 1 ? { kind: "one", endpoint: best[0]! } : { kind: "several", endpoints: best };
  };
  for (const p of paths) {
    const m = settle(ok.filter((e) => fits(segsOf(e.url), p, false)));
    if (m) return m;
  }
  // behind an address that stands for more than the server's name: the end of an endpoint's path
  if (rest.some((x) => !open(x))) {
    const ends = ok.filter((e) => {
      const segs = segsOf(e.url);
      const extra = segs.length - rest.length;
      return extra > 0 && extra < 4 && !segs.slice(0, extra).some(param) && fits(segs.slice(extra), rest, false);
    });
    const m = settle(ends);
    if (m) return m;
  }
  // a part of it is only known when the code runs: these could be it, none is chosen
  const loose = rest.some(open) ? ok.filter((e) => paths.some((p) => fits(segsOf(e.url), p, true))) : [];
  return loose.length ? { kind: "several", endpoints: loose } : { kind: "none" };
}

/** What the project's request addresses start with, the most used first: what a new backend could answer. */
export function startsOf(s: Snapshot): { start: string; requests: number }[] {
  const out = new Map<string, number>();
  for (const n of Object.values(s.nodes))
    for (const c of n.apiCalls ?? []) {
      if (c.via === "trpc") continue;
      const start = startOf(addressOf(c));
      if (!start) continue;
      out.set(start, (out.get(start) ?? 0) + 1);
    }
  return [...out].map(([start, requests]) => ({ start, requests })).sort((a, b) => b.requests - a.requests || a.start.localeCompare(b.start));
}

/** The backend and endpoint a connector names, as a request's answer is found ; undefined: it names no backend. */
export function connectorBackend(backends: readonly Backend[], c: Connector): Answering | undefined {
  const backend = c.backend ? backends.find((b) => b.name === c.backend) : undefined;
  return backend ? { backend, start: "", rest: c.request.path } : undefined;
}
/** The endpoint it names, in the backend as read; `none`: the backend hasn't it (any more). */
export function connectorEndpoint(s: Snapshot, c: Connector): Match | undefined {
  if (!c.endpoint) return undefined;
  const endpoint = endpointsOf(s).find((e) => endpointKey(e) === c.endpoint);
  return endpoint ? { kind: "one", endpoint, picked: true } : { kind: "none" };
}
