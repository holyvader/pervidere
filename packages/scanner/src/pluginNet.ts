import { pluginSent } from "@pervidere/schema/say";
import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import type { LookupFunction } from "node:net";
import { getCACertificates, rootCertificates } from "node:tls";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";
import { anyHost, hasControlChar, type PluginManifest, type PluginSecretDecl, secretHostsOf } from "@pervidere/schema/plugins";

/*
 * Plugin network requests (spec F2, §7.3, review A3–A6): `pervidere.net.fetch` reaches the server, which
 * runs `pluginFetch`. All policy lives here; the outside world is two injected functions (`resolve`,
 * `transport`), real ones below and a fake world in fakeNet.ts (PERVIDERE_FAKE_NET=1). Order, first
 * failure answers: arguments → URL + allow-list → headers → secret → DNS + IP ranges (every
 * address) → one transport hop to the checked address (no redirect is followed, A3) → content
 * type → a capped, streamed read → the secret scrubbed (best effort, A5).
 */

export const NET = {
  concurrent: 4,
  perMinute: 60,
  bodyBytes: 128 * 1024,
  endpointBytes: 300 * 1024,
  responseBytes: 1024 * 1024,
  timeoutMs: 10_000,
  minTimeoutMs: 100,
  maxTimeoutMs: 30_000,
  urlChars: 2048,
  headers: 20,
  headerChars: 2048,
} as const;

export type NetCode = "invalid" | "denied" | "blocked" | "redirect" | "too_large" | "timeout" | "unsupported" | "no_secret" | "network" | "busy" | "changed";
export class NetError extends Error {
  code: NetCode;
  constructor(code: NetCode, message: string) {
    super(message);
    this.code = code;
  }
}
/** The HTTP status the endpoint answers with for each code (spec §7.2). */
export const NET_STATUS: Record<NetCode, number> = { invalid: 400, denied: 403, blocked: 403, no_secret: 422, unsupported: 422, too_large: 422, redirect: 422, busy: 429, timeout: 504, network: 502, changed: 409 };

export interface TransportRequest {
  url: URL;
  /** The name (TLS SNI, Host) and the address it was checked to resolve to. */
  host: string;
  address: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  signal: AbortSignal;
}
export interface TransportResponse {
  status: number;
  /** Lower-case names. */
  headers: Record<string, string>;
  /** Decompressed bytes. */
  body: AsyncIterable<Uint8Array>;
  cancel(): void;
}
export interface NetDeps {
  resolve(host: string, signal: AbortSignal): Promise<string[]>;
  transport(req: TransportRequest): Promise<TransportResponse>;
}
export interface NetResult {
  status: number;
  headers: Record<string, string>;
  body: string;
}

// ── IP ranges (§7.3 + A6) ────────────────────────────────────────────────────────────────────────

const v4 = (s: string): number | undefined => {
  const p = s.split(".");
  if (p.length !== 4 || !p.every((x) => /^\d{1,3}$/.test(x) && Number(x) <= 255)) return undefined;
  return p.reduce((a, x) => a * 256 + Number(x), 0);
};
const V4_BLOCKED: [string, number][] = [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]];
const inV4 = (n: number, base: string, bits: number) => Math.floor(n / 2 ** (32 - bits)) === Math.floor(v4(base)! / 2 ** (32 - bits));
const v4Blocked = (n: number) => V4_BLOCKED.some(([b, bits]) => inV4(n, b, bits));

/** An IPv6 address as 8 numbers (16 bits each), a trailing dotted IPv4 and `%zone` allowed; undefined if not one. */
function v6(s: string): number[] | undefined {
  let a = s.replace(/^\[|\]$/g, "").replace(/%.*$/, "").toLowerCase();
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (tail) {
    const n = v4(tail[1]!);
    if (n === undefined) return undefined;
    a = `${a.slice(0, -tail[1]!.length)}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  if (!/^[0-9a-f:]+$/.test(a) || (a.match(/::/g)?.length ?? 0) > 1) return undefined;
  const [head, rest] = a.includes("::") ? a.split("::") : [a, undefined];
  const hs = head ? head.split(":") : [];
  const rs = rest ? rest.split(":") : [];
  if (rest === undefined && hs.length !== 8) return undefined;
  const fill = 8 - hs.length - rs.length;
  if (fill < (rest === undefined ? 0 : 1)) return undefined;
  const groups = [...hs, ...Array(rest === undefined ? 0 : fill).fill("0"), ...rs];
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return undefined;
  return groups.map((g) => parseInt(g, 16));
}

/** Whether a resolved address is one a plugin may never reach (§7.3, A6). Anything unparseable is blocked. */
export function isBlockedAddress(ip: string): boolean {
  const n4 = v4(ip);
  if (n4 !== undefined) return v4Blocked(n4);
  const g = v6(ip);
  if (!g) return true;
  const zero = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  const embedded = () => v4Blocked(g[6]! * 65536 + g[7]!);
  if (zero(0, 6)) return true; // ::/96 (incl. :: and ::1, IPv4-compatible)
  if (zero(0, 5) && g[5] === 0xffff) return embedded(); // ::ffff:0:0/96
  if (zero(0, 4) && g[4] === 0xffff && g[5] === 0) return embedded(); // ::ffff:0:0:0/96 (IPv4-translated)
  if (g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6)) return embedded(); // 64:ff9b::/96
  if (g[0] === 0x64 && g[1] === 0xff9b && g[2] === 1) return true; // 64:ff9b:1::/48
  if (g[0] === 0x100 && zero(1, 4)) return true; // 100::/64
  if (g[0] === 0x2001 && (g[1]! < 0x200 || g[1] === 0xdb8)) return true; // 2001::/23 (IETF protocol assignments, Teredo, ORCHID), 2001:db8::/32
  if (g[0] === 0x2002) return true; // 6to4
  if ((g[0]! & 0xfe00) === 0xfc00) return true; // fc00::/7
  if ((g[0]! & 0xffc0) === 0xfe80) return true; // fe80::/10
  if ((g[0]! & 0xff00) === 0xff00) return true; // ff00::/8
  return false;
}

// ── Headers ──────────────────────────────────────────────────────────────────────────────────────

const TOKEN = /^[a-z0-9!#$%&'*+.^_`|~-]+$/;
/** A request header a plugin may set (§7.3 step 3). */
export const allowedRequestHeader = (name: string) => ["accept", "accept-language", "content-type"].includes(name) || (name.startsWith("x-") && !name.startsWith("x-forwarded-") && name !== "x-real-ip" && name !== "x-http-method-override");
/** A response header handed back (§7.3 step 9). */
export const returnedHeader = (name: string) => ["content-type", "retry-after", "link", "etag", "last-modified", "x-request-id", "x-complexity", "x-seraph-loginreason"].includes(name) || name.startsWith("x-ratelimit-") || name.startsWith("x-rate-limit-");
export const okContentType = (ct: string | undefined) => !!ct && /^(application\/(json|[a-z0-9.+-]+\+json)|text\/[a-z0-9.+-]+)\s*(;|$)/i.test(ct.trim());

// ── Scrubbing (A5, best effort) ──────────────────────────────────────────────────────────────────

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const b64url = (s: string) => b64(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
/** The forms a secret may come back in: raw, JSON-escaped, URL-encoded, base64 / base64url (of the value and of the header value). */
export function secretForms(value: string, headerValue?: string): string[] {
  const forms = new Set<string>();
  for (const v of [value, headerValue].filter((x): x is string => !!x)) {
    forms.add(v);
    forms.add(JSON.stringify(v).slice(1, -1));
    forms.add(encodeURIComponent(v));
    forms.add(b64(v));
    forms.add(b64(v).replace(/=+$/, ""));
    forms.add(b64url(v));
  }
  return [...forms].filter((f) => f.length >= 4).sort((a, b) => b.length - a.length);
}
export const scrub = (text: string, forms: readonly string[]) => forms.reduce((t, f) => t.split(f).join("[secret]"), text);

/** `Basic base64(utf8(username:token))` (Jira spec §6.3). */
export const basicHeader = (pair: string) => `Basic ${b64(pair)}`;
/**
 * A basic secret's forms (review A8): the token alone, the pair, the Basic payload and the header value,
 * each raw, JSON-escaped, URL-encoded and base64'd. The user name alone is not scrubbed (Jira returns it).
 */
export const basicForms = (token: string, pair: string, headerValue: string) => [...new Set([...secretForms(token), ...secretForms(pair, headerValue)])].sort((a, b) => b.length - a.length);

// ── The pipeline ─────────────────────────────────────────────────────────────────────────────────

export interface FetchPlugin {
  id: string;
  manifest: Pick<PluginManifest, "network" | "secrets">;
  /** The hosts saved for its slot secrets and still valid (keychain savedHosts), by secret id. */
  savedHosts?: Record<string, string>;
}
/** A declared secret's value, if saved for this declaration (A2), else null. */
export type SecretLookup = (decl: PluginSecretDecl) => Promise<string | null>;

const no = (code: NetCode, message: string): never => {
  throw new NetError(code, message);
};

/** The request's arguments, checked (§7.3 step 1). */
function args(raw: unknown, plugin: FetchPlugin) {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r !== "object") return no("invalid", pluginSent("The request", "an object"));
  if (typeof r.url !== "string" || !r.url || r.url.length > NET.urlChars) return no("invalid", pluginSent(`url`, `text up to ${NET.urlChars} characters`));
  const method = r.method === undefined ? "GET" : r.method;
  if (typeof method !== "string" || !["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method)) return no("invalid", `The method ${String(method).slice(0, 10)} isn't allowed (GET, POST, PUT, PATCH, DELETE)`);
  const headers: Record<string, string> = {};
  if (r.headers !== undefined) {
    if (!r.headers || typeof r.headers !== "object" || Array.isArray(r.headers)) return no("invalid", pluginSent("headers", "an object"));
    const entries = Object.entries(r.headers as Record<string, unknown>);
    if (entries.length > NET.headers) return no("invalid", `At most ${NET.headers} headers`);
    for (const [k, v] of entries) {
      const name = k.toLowerCase();
      if (!TOKEN.test(name)) return no("invalid", `The header name ${JSON.stringify(k).slice(0, 40)} isn't valid`);
      if (typeof v !== "string" || v.length > NET.headerChars || hasControlChar(v)) return no("invalid", pluginSent(`The header ${name}`, `one line of text up to ${NET.headerChars} characters`));
      if (!allowedRequestHeader(name)) return no("invalid", `A plugin can't set the ${name} header`);
      headers[name] = v;
    }
  }
  if (r.body !== undefined && typeof r.body !== "string") return no("invalid", pluginSent("body", "text"));
  const body = r.body as string | undefined;
  if (body !== undefined && method === "GET") return no("invalid", "A GET request has no body");
  if (body !== undefined && Buffer.byteLength(body) > NET.bodyBytes) return no("invalid", "The body is larger than 128 KB");
  const timeoutMs = r.timeoutMs === undefined ? NET.timeoutMs : r.timeoutMs;
  if (typeof timeoutMs !== "number" || !Number.isInteger(timeoutMs) || timeoutMs < NET.minTimeoutMs || timeoutMs > NET.maxTimeoutMs) return no("invalid", pluginSent("timeoutMs", "a whole number from 100 to 30,000"));
  let secret: PluginSecretDecl | undefined;
  if (r.secret !== undefined) {
    secret = typeof r.secret === "string" ? plugin.manifest.secrets?.find((s) => s.id === r.secret) : undefined;
    if (!secret) return no("invalid", `${JSON.stringify(r.secret).slice(0, 40)} isn't one of this plugin's secrets`);
  }
  return { url: r.url, method, headers, body, timeoutMs, secret };
}

/** The URL, checked (§7.3 step 2): https, no credentials, no port, lower case, no trailing dot, an allowed host. */
export function checkUrl(raw: string, hosts: readonly string[]): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return no("invalid", "url isn't a URL");
  }
  const host = u.hostname;
  if (u.protocol !== "https:") return no("denied", `Only https: is allowed (not ${u.protocol})`);
  if (u.username || u.password) return no("denied", "A URL can't carry a user name or password");
  if (u.port) return no("denied", `Not an allowed site: ${host}:${u.port} (no ports)`);
  if (!anyHost(hosts, host)) return no("denied", `Not an allowed site: ${host}`);
  u.hash = "";
  return u;
}

const withTimeout = <T,>(p: Promise<T>, signal: AbortSignal): Promise<T> =>
  new Promise<T>((ok, fail) => {
    if (signal.aborted) return fail(new NetError("timeout", "The request timed out"));
    const on = () => fail(new NetError("timeout", "The request timed out"));
    signal.addEventListener("abort", on, { once: true });
    p.then(ok, fail).finally(() => signal.removeEventListener("abort", on));
  });

/** One plugin request, all the way (spec §7.3). Throws NetError; returns the upstream status inside a result. */
export async function pluginFetch(plugin: FetchPlugin, raw: unknown, deps: NetDeps, secretOf: SecretLookup): Promise<NetResult> {
  const a = args(raw, plugin);
  // the effective hosts: the declared ones + the hosts the user saved for its slots (Jira F1.3)
  const hosts = [...(plugin.manifest.network?.hosts ?? []), ...Object.values(plugin.savedHosts ?? {})];
  const url = checkUrl(a.url, hosts);
  const host = url.hostname;
  const headers: Record<string, string> = { ...a.headers, "user-agent": `pervidere-plugin/${plugin.id}`, "accept-encoding": "gzip, br" };
  headers.accept ??= "application/json";
  let forms: string[] = [];
  if (a.secret) {
    const s = a.secret;
    if (!anyHost(secretHostsOf(s, plugin.savedHosts?.[s.id]), host)) return no("denied", `${s.label} isn't sent to ${host}`);
    const name = s.header.toLowerCase();
    if (name in a.headers) return no("invalid", `The ${name} header is the secret's: the plugin can't set it too`);
    const value = await secretOf(s);
    if (value === null) return no("no_secret", `${s.label} isn't set`);
    if (s.scheme === "basic") {
      // the keychain holds `username:token`; split at the first colon (a user name has none, A8)
      const at = value.indexOf(":");
      if (at <= 0) return no("no_secret", `${s.label} isn't set`);
      const headerValue = basicHeader(value);
      headers[name] = headerValue;
      forms = basicForms(value.slice(at + 1), value, headerValue);
    } else {
      // a function replacement: `$&`, `$'`, `` $` `` and `$$` in a token are kept as they are
      const headerValue = (s.format ?? "{secret}").replace("{secret}", () => value);
      headers[name] = headerValue;
      forms = secretForms(value, headerValue);
    }
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), a.timeoutMs);
  try {
    const addresses = await withTimeout(
      deps.resolve(host, ctl.signal).catch((e) => (e instanceof NetError ? Promise.reject(e) : no("network", `Couldn't find ${host}`))),
      ctl.signal,
    );
    if (!addresses.length) return no("network", `Couldn't find ${host}`);
    if (addresses.some(isBlockedAddress)) return no("blocked", `${host} resolves to a private address`);
    // every answer was checked above; try them IPv4 first, moving on only when a connection couldn't be made
    // (a Mac without IPv6 routes gets AAAA answers first from Bun's resolver, and they fail at once)
    const res = await withTimeout(connectAny((r) => deps.transport(r), connectOrder(addresses), (address) => ({ url, host, address, method: a.method, headers, body: a.body, signal: ctl.signal }), ctl.signal, host), ctl.signal);
    if (res.status >= 300 && res.status < 400) {
      res.cancel();
      return no("redirect", `${host} answered with a redirect (${res.status}); redirects aren't followed`);
    }
    if (!okContentType(res.headers["content-type"])) {
      res.cancel();
      return no("unsupported", `${host} answered with ${res.headers["content-type"] ?? "no content type"}: only JSON and text are returned`);
    }
    const chunks: Uint8Array[] = [];
    let n = 0;
    const read = (async () => {
      for await (const c of res.body) {
        n += c.length;
        if (n > NET.responseBytes) {
          res.cancel();
          return no("too_large", "The response is larger than 1 MB");
        }
        chunks.push(c);
      }
    })();
    await withTimeout(read, ctl.signal).catch((e) => {
      res.cancel();
      throw e instanceof NetError ? e : ctl.signal.aborted ? new NetError("timeout", "The request timed out") : new NetError("network", `The connection to ${host} broke`);
    });
    const body = scrub(Buffer.concat(chunks).toString("utf8"), forms);
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(res.headers)) if (returnedHeader(k)) out[k] = scrub(v, forms);
    return { status: res.status, headers: out, body };
  } finally {
    clearTimeout(timer);
  }
}

// ── Per-plugin limits on the server (same numbers as the page's) ─────────────────────────────────

export class NetLimiter {
  private running = new Map<string, number>();
  private recent = new Map<string, number[]>();
  private now: () => number;
  private limits: { concurrent: number; perMinute: number };
  constructor(now: () => number = Date.now, limits: { concurrent: number; perMinute: number } = { concurrent: NET.concurrent, perMinute: NET.perMinute }) {
    this.now = now;
    this.limits = limits;
  }
  /** Takes a slot, or says why not; `done` frees it. */
  take(id: string): { done: () => void } | { busy: string } {
    const t = this.now();
    const r = (this.recent.get(id) ?? []).filter((x) => t - x < 60_000);
    if ((this.running.get(id) ?? 0) >= this.limits.concurrent) return { busy: "Too many requests at once: wait a moment" };
    if (r.length >= this.limits.perMinute) return { busy: "Too many requests: wait a moment" };
    r.push(t);
    this.recent.set(id, r);
    this.running.set(id, (this.running.get(id) ?? 0) + 1);
    let freed = false;
    return { done: () => !freed && ((freed = true), this.running.set(id, (this.running.get(id) ?? 1) - 1)) };
  }
}

/** The checked addresses, IPv4 first (stable within each family), at most 4 tried. */
export const connectOrder = (addresses: string[]): string[] => [...addresses.filter((x) => !x.includes(":")), ...addresses.filter((x) => x.includes(":"))].slice(0, 4);

/** Socket errors that mean no connection was made, so nothing was sent and the next address may be tried. */
const CONNECT_CODES = new Set(["ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH", "EADDRNOTAVAIL", "EAFNOSUPPORT", "ETIMEDOUT", "ECONNRESET", "EPIPE", "ConnectionRefused", "ConnectionClosed", "FailedToOpenSocket"]);
const connectFailed = (e: unknown) => {
  const code = (e as { code?: unknown } | null)?.code;
  return typeof code === "string" && CONNECT_CODES.has(code);
};

/** Tries each address in turn until one connects; the last error decides the answer (`network` / `timeout`). */
export async function connectAny(transport: (req: TransportRequest) => Promise<TransportResponse>, addresses: string[], request: (address: string) => TransportRequest, signal: AbortSignal, host: string): Promise<TransportResponse> {
  let last: unknown;
  for (const [i, address] of addresses.entries()) {
    try {
      return await transport(request(address));
    } catch (e) {
      if (e instanceof NetError) throw e;
      if (signal.aborted) throw new NetError("timeout", "The request timed out");
      last = e;
      if (i < addresses.length - 1 && connectFailed(e)) continue;
      break;
    }
  }
  const err = last as { code?: unknown; message?: string } | undefined;
  const why = [typeof err?.code === "string" ? err.code : "", err?.message ?? ""].filter(Boolean).join(" ");
  throw new NetError("network", `Couldn't reach ${host}: ${why}`.slice(0, 200));
}

// ── The real world ───────────────────────────────────────────────────────────────────────────────

/** DNS: every A and AAAA answer (`dns.lookup(all)`, as the OS resolves). */
export const realResolve = async (host: string): Promise<string[]> => (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

/**
 * A `lookup` that answers only the checked address, in both shapes Node asks for (A6: `all: true`
 * from autoSelectFamily → an array; else `(address, family)`).
 */
export function pinnedLookup(address: string): LookupFunction {
  const family = address.includes(":") ? 6 : 4;
  return ((_host: string, opts: unknown, cb?: unknown) => {
    const done = (typeof opts === "function" ? opts : cb) as (e: Error | null, a: unknown, f?: number) => void;
    const all = typeof opts === "object" && opts !== null && (opts as { all?: boolean }).all;
    if (all) done(null, [{ address, family }]);
    else done(null, address, family);
  }) as LookupFunction;
}

type CaSource = (type: "default" | "system") => readonly string[];

/**
 * Root certificates for plugin requests: the runtime's default list plus the OS store (macOS
 * keychain, Windows store, /etc/ssl). The desktop sidecar is Bun, whose default list is its bundled
 * Mozilla set only, so a site signed by a CA that is trusted in the system (a company's
 * TLS-inspecting proxy, MDM-installed roots) failed with UNABLE_TO_GET_ISSUER_CERT_LOCALLY while the
 * Node dev server worked. A runtime without `getCACertificates`, or a store that can't be read,
 * falls back to the default list. Deduplicated; computed once per process.
 */
export function trustedCAs(source: CaSource | undefined = typeof getCACertificates === "function" ? getCACertificates : undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const add = (list: readonly string[] | undefined) => {
    for (const pem of list ?? []) {
      const key = pem.replace(/\s+/g, "");
      if (!seen.has(key)) {
        seen.add(key);
        out.push(pem);
      }
    }
  };
  const read = (type: "default" | "system") => {
    try {
      return source?.(type);
    } catch {
      return undefined;
    }
  };
  add(read("default") ?? rootCertificates);
  add(read("system"));
  return out;
}

let cachedCAs: string[] | undefined;
const systemCAs = () => {
  cachedCAs ??= trustedCAs();
  return cachedCAs;
};

/** HTTPS to the checked address: SNI and Host = the name, no agent (no shared sockets), no redirects, decompressed. `ca` / `port` for tests. */
export function realTransport(opts: { ca?: string | Buffer; port?: number } = {}) {
  return (req: TransportRequest): Promise<TransportResponse> =>
    new Promise((ok, fail) => {
      const r = httpsRequest(
        {
          host: req.host,
          servername: req.host,
          port: opts.port ?? 443,
          path: `${req.url.pathname}${req.url.search}`,
          method: req.method,
          headers: { ...req.headers, host: req.host, ...(req.body !== undefined ? { "content-length": String(Buffer.byteLength(req.body)) } : {}) },
          lookup: pinnedLookup(req.address),
          agent: false,
          signal: req.signal,
          ca: opts.ca ?? systemCAs(),
        },
        (res) => {
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) headers[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
          const enc = (headers["content-encoding"] ?? "").trim().toLowerCase();
          const stream = enc === "gzip" ? res.pipe(createGunzip()) : enc === "br" ? res.pipe(createBrotliDecompress()) : enc === "deflate" ? res.pipe(createInflate()) : res;
          stream.on("error", () => {});
          ok({
            status: res.statusCode ?? 0,
            headers,
            body: stream as AsyncIterable<Uint8Array>,
            cancel: () => {
              res.destroy();
              if (stream !== res) stream.destroy();
            },
          });
        },
      );
      r.on("error", fail);
      if (req.body !== undefined) r.write(req.body);
      r.end();
    });
}

// ── Media in a ticket (Bart 2026-12-15): pictures, videos and recordings, streamed ───────────────

/**
 * A ticket's pictures, videos and recordings, which the page shows in place (<img>, <video>, <audio>):
 * streamed, never held whole. Same rules as a plugin request (https, the plugin's hosts, checked and
 * pinned addresses, no redirects) plus: GET only, the plugin's secret for that host added by the
 * server, a `Range` passed on so a video can seek, and only bitmap, video and audio types (never SVG,
 * HTML or PDF: they can carry script). Its own, roomier limits: a video asks for many ranges.
 */
export const MEDIA = {
  concurrent: 6,
  perMinute: 240,
  /** Until the answer's headers arrive. */
  headersMs: 15_000,
  maxBytes: 1024 * 1024 * 1024,
} as const;

/** The media types shown in place, as a clean `type/subtype`; undefined for anything else. */
export function okMediaType(ct: string | undefined): string | undefined {
  const m = /^\s*(image\/(?:png|jpeg|gif|webp|avif|bmp)|video\/(?:mp4|webm|ogg|quicktime)|audio\/(?:mpeg|mp4|ogg|wav|x-wav|wave|webm|aac|flac|x-m4a))\s*(?:;|$)/i.exec(ct ?? "");
  return m?.[1]!.toLowerCase();
}
/** A single `bytes=` range (what a <video> asks for); anything else is dropped. */
export const okRange = (range: string | undefined | null) => (range && /^bytes=\d{0,15}-\d{0,15}$/.test(range) && range !== "bytes=-" ? range : undefined);

export interface MediaResult {
  status: number;
  headers: Record<string, string>;
  body: AsyncIterable<Uint8Array>;
  cancel(): void;
}
const nothing = (async function* () {})();

/** Redirects a media request may follow (Jira sends big files on to its media service with a signed link). */
const MEDIA_HOPS = 3;

/** What a file is by its first bytes, for a site that labels it application/octet-stream. */
export function sniffMedia(b: Uint8Array): string | undefined {
  const at = (i: number, ...v: number[]) => v.every((x, k) => b[i + k] === x);
  const ascii = (i: number, t: string) => [...t].every((c, k) => b[i + k] === c.charCodeAt(0));
  if (at(0, 0x89, 0x50, 0x4e, 0x47)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (ascii(0, "GIF8")) return "image/gif";
  if (ascii(0, "RIFF") && ascii(8, "WEBP")) return "image/webp";
  if (ascii(0, "RIFF") && ascii(8, "WAVE")) return "audio/wav";
  if (ascii(4, "ftyp")) return ascii(8, "M4A ") ? "audio/mp4" : ascii(8, "qt  ") ? "video/quicktime" : ascii(8, "avif") ? "image/avif" : "video/mp4";
  if (at(0, 0x1a, 0x45, 0xdf, 0xa3)) return "video/webm";
  if (ascii(0, "OggS")) return "audio/ogg";
  if (ascii(0, "ID3") || at(0, 0xff, 0xfb)) return "audio/mpeg";
  if (ascii(0, "fLaC")) return "audio/flac";
  return undefined;
}
const unlabelled = (ct: string | undefined) => !ct || /^\s*(application|binary)\/octet-stream\s*(;|$)/i.test(ct);

export async function pluginMedia(plugin: FetchPlugin, rawUrl: unknown, range: string | undefined, deps: NetDeps, secretOf: SecretLookup): Promise<MediaResult> {
  if (typeof rawUrl !== "string" || !rawUrl || rawUrl.length > NET.urlChars) return no("invalid", pluginSent(`url`, `text up to ${NET.urlChars} characters`));
  const hosts = [...(plugin.manifest.network?.hosts ?? []), ...Object.values(plugin.savedHosts ?? {})];
  let url = checkUrl(rawUrl, hosts);
  // identity: a range is of the file's own bytes, and the length is the file's. Any Accept: Jira answers 406 to a narrow one
  const base: Record<string, string> = { "user-agent": `pervidere-plugin/${plugin.id}`, accept: "*/*", "accept-encoding": "identity" };
  const r = okRange(range);
  if (r) base.range = r;
  // the plugin's secret for the first host, if it has one (the first bound to it)
  const first = url.hostname;
  const auth: Record<string, string> = {};
  const s = (plugin.manifest.secrets ?? []).find((d) => anyHost(secretHostsOf(d, plugin.savedHosts?.[d.id]), first));
  if (s) {
    const value = await secretOf(s);
    if (value === null) return no("no_secret", `${s.label} isn't set`);
    if (s.scheme === "basic") {
      if (value.indexOf(":") <= 0) return no("no_secret", `${s.label} isn't set`);
      auth[s.header.toLowerCase()] = basicHeader(value);
    } else auth[s.header.toLowerCase()] = (s.format ?? "{secret}").replace("{secret}", () => value);
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), MEDIA.headersMs);
  let res: TransportResponse;
  try {
    for (let hop = 0; ; hop++) {
      const host = url.hostname;
      const target = url;
      // the secret goes only to the host it was given for; a redirect elsewhere (a signed link) goes without it
      const headers = { ...base, ...(host === first ? auth : {}) };
      const addresses = await withTimeout(
        deps.resolve(host, ctl.signal).catch((e) => (e instanceof NetError ? Promise.reject(e) : no("network", `Couldn't find ${host}`))),
        ctl.signal,
      );
      if (!addresses.length) return no("network", `Couldn't find ${host}`);
      if (addresses.some(isBlockedAddress)) return no("blocked", `${host} resolves to a private address`);
      res = await withTimeout(connectAny((t) => deps.transport(t), connectOrder(addresses), (address) => ({ url: target, host, address, method: "GET", headers, signal: ctl.signal }), ctl.signal, host), ctl.signal);
      if (res.status < 300 || res.status >= 400) break;
      res.cancel();
      // a redirect is followed only to the plugin's own sites (https, exact hosts), a few times
      const loc = res.headers.location;
      if (!loc || hop >= MEDIA_HOPS) return no("redirect", `${host} answered with a redirect (${res.status}) the app can't follow`);
      let next: URL;
      try {
        next = new URL(loc, url);
      } catch {
        return no("redirect", `${host} answered with a broken redirect`);
      }
      try {
        url = checkUrl(next.href, hosts);
      } catch {
        return no("redirect", `${host} redirects to ${next.hostname}, which isn't one of the plugin's sites`);
      }
    }
  } finally {
    clearTimeout(timer);
  }
  const host = url.hostname;
  // a failed answer (401, 404, 416…) comes back as its status alone
  if (res.status >= 400) {
    res.cancel();
    return { status: res.status, headers: {}, body: nothing, cancel: () => {} };
  }
  const source = res.body[Symbol.asyncIterator]();
  let head: Uint8Array | undefined;
  let type = okMediaType(res.headers["content-type"]);
  if (!type && unlabelled(res.headers["content-type"])) {
    // a file sent as octet-stream: told by its first bytes
    const n = await source.next();
    head = n.done ? undefined : n.value;
    type = head ? sniffMedia(head) : undefined;
  }
  if (!type) {
    res.cancel();
    return no("unsupported", `${host} answered with ${res.headers["content-type"] ?? "no content type"}: only pictures, videos and recordings are shown`);
  }
  const out: Record<string, string> = { "content-type": type };
  for (const k of ["content-length", "content-range", "accept-ranges", "etag", "last-modified"]) {
    const v = res.headers[k];
    if (v && !hasControlChar(v) && v.length < 200) out[k] = v;
  }
  let sent = 0;
  const done = res;
  const body = (async function* () {
    if (head) {
      sent += head.length;
      yield head;
    }
    for (;;) {
      const n = await source.next();
      if (n.done) return;
      sent += n.value.length;
      if (sent > MEDIA.maxBytes) {
        done.cancel();
        return;
      }
      yield n.value;
    }
  })();
  return { status: res.status === 206 ? 206 : 200, headers: out, body, cancel: () => (done.cancel(), ctl.abort()) };
}
