import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { createServer, request as httpRequest, type IncomingMessage, type RequestOptions, type Server, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect, isIP } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { createResolver, type GetText, type Resolver } from "./frames.ts";
import { pvPreviewHook } from "./hook.ts";

/*
 * The live preview's proxy: the app's dev server at another port, the same in every way (paths,
 * cookies, websockets for HMR) except that each HTML page gets the preview script first in <head>
 * (`/__pv_preview/hook.js`), and `/__pv_preview/resolve` turns stack frames into source lines.
 * Whatever the bundler (Vite, webpack, Turbopack, Rspack…): nothing of the app is changed on disk.
 *
 * One proxy per dev server, started on demand (`startPreview`) and kept while the server runs. Node's
 * http only, so the Vite plugin (Node) and the desktop sidecar (Bun) share it.
 */

const HOOK_PATH = "/__pv_preview/hook.js";
const RESOLVE_PATH = "/__pv_preview/resolve";
/** POST from the preview's own page: expires every cookie the page sent (HttpOnly ones too), for "Clear cookies and storage". */
const CLEAR_PATH = "/__pv_preview/clear";
/** POST from the preview's own page: a saved login, for the one-time ticket the viewer was given (previewLogins.ts). */
const LOGIN_PATH = "/__pv_preview/login";
const TAG = `<script src="${HOOK_PATH}"></script>`;

/** A dev server's origin: http(s), a host name or address, a port; nothing else. */
const ORIGIN = /^https?:\/\/(?:[a-z0-9.-]+|\[[0-9a-f:.]+\])(?::\d+)?$/i;

/**
 * A dev server's cookie as the preview's page can keep it. The page runs on another site than the
 * viewer framing it (so the debugger pausing it never freezes the viewer): Chromium refuses and
 * never sends a cookie that isn't `SameSite=None` in such a frame, and Lax is the default. So every
 * cookie becomes `SameSite=None; Secure; Partitioned` (the proxy is on localhost / 127.0.0.1, a
 * secure context: Secure is accepted over http; Partitioned keeps it working where third-party
 * cookies are blocked), and loses its `Domain` (the page is on the proxy's address, not the dev
 * server's name).
 */
export function previewCookie(cookie: string): string {
  const parts = cookie.split(";");
  const kept = parts.slice(1).filter((p) => !/^\s*(domain|samesite|secure|partitioned)\s*(=|$)/i.test(p));
  return [parts[0]!.trim(), ...kept.map((p) => p.trim()).filter(Boolean), "SameSite=None", "Secure", "Partitioned"].join("; ");
}

/**
 * Rewrites a text stream's mentions of the dev server's own origin (`http://app.test:3000`, also
 * JSON-escaped `http:\/\/app.test:3000`) to the preview's, so absolute links and fetches a page
 * builds from its Host / X-Forwarded-Host stay in the preview instead of going cross-origin.
 * `push` takes chunks and returns what can be written now; `end` the rest (a mention cut between
 * two chunks is held back until the next one).
 */
export function originRewriter(from: string | string[], to: string): { push: (chunk: string) => string; end: () => string } {
  const pairs = new Map<string, string>(
    (Array.isArray(from) ? from : [from]).flatMap((f): [string, string][] => [
      [f.toLowerCase(), to],
      [f.replace(/\//g, "\\/").toLowerCase(), to.replace(/\//g, "\\/")],
    ]),
  );
  const longest = Math.max(...[...pairs.keys()].map((k) => k.length));
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  // a mention followed by more of a host name or port (`:30001`, `.evil`) is someone else's origin
  const re = new RegExp(`(?:${[...pairs.keys()].map(esc).join("|")})(?![\\w.:-])`, "gi");
  let tail = "";
  const run = (s: string, final: boolean) => {
    // a mention starting at or after `limit` may be cut by the chunk's end (or lack the character after it): held back
    let limit = final ? s.length : Math.max(0, s.length - longest - 1);
    let out = "";
    let i = 0;
    for (const m of s.matchAll(re)) {
      if (m.index >= limit) break;
      out += s.slice(i, m.index) + pairs.get(m[0].toLowerCase());
      i = m.index + m[0].length;
    }
    limit = Math.max(limit, i);
    tail = s.slice(limit);
    return out + s.slice(i, limit);
  };
  return {
    push: (chunk) => run(tail + chunk, false),
    end: () => run(tail, true),
  };
}

/** Content types whose text is rewritten (originRewriter): pages, React Server Components payloads, JSON. */
const REWRITTEN = /text\/html|text\/x-component|application\/(?:[\w.+-]*\+)?json/i;

/**
 * Addresses a dev server may be at: this machine (loopback) or a private network (a container, a VM,
 * another machine of the LAN: RFC 1918, carrier-grade NAT, link-local, IPv6 unique-local). A public
 * address is refused: the preview isn't a way to reach the internet.
 */
export function devAddress(ip: string): "loopback" | "private" | undefined {
  const v4 = /^(?:::ffff:)?(\d+)\.(\d+)\.(\d+)\.(\d+)$/i.exec(ip);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 127) return "loopback";
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)) return "private";
    return undefined;
  }
  const v6 = ip.toLowerCase();
  if (v6 === "::1") return "loopback";
  if (/^f[cd][0-9a-f]{2}:/.test(v6) || /^fe[89ab][0-9a-f]:/.test(v6)) return "private";
  return undefined;
}

/**
 * Where a dev server's host name points, checked once and kept: every connection then goes to that
 * address (the name stays in `Host` and TLS), so a name that later resolves elsewhere changes nothing.
 * Custom names from /etc/hosts (`myapp.test → 127.0.0.1`) work like localhost. Of a name's addresses
 * (localhost: ::1 and 127.0.0.1) the one the dev server answers on is kept (Vite may listen on ::1 only).
 */
async function pin(host: string, port: number): Promise<{ address: string; kind: "loopback" | "private" } | { error: string }> {
  const bare = host.replace(/^\[|\]$/g, "");
  const name = bare === "0.0.0.0" ? "localhost" : bare;
  const all = isIP(name) ? [{ address: name }] : await lookup(name, { all: true }).catch(() => []);
  if (!all.length) return { error: `${host} doesn't resolve to an address (is it in /etc/hosts?)` };
  const kinds = all.map((a) => devAddress(a.address));
  if (kinds.some((k) => !k)) return { error: `${host} points outside this machine and its private network (${all.map((a) => a.address).join(", ")}): only a dev server can be previewed` };
  const answers = await Promise.all(all.map((a) => reachable(a.address, port)));
  const i = Math.max(0, answers.indexOf(true));
  return { address: all[i]!.address, kind: kinds[i]! };
}

/** Whether something accepts connections at an address and port (within a second). */
function reachable(address: string, port: number): Promise<boolean> {
  return new Promise((ok) => {
    const sock = connect({ host: address, port, timeout: 1000 });
    const done = (yes: boolean) => {
      sock.destroy();
      ok(yes);
    };
    sock.once("connect", () => done(true));
    sock.once("timeout", () => done(false));
    sock.once("error", () => done(false));
  });
}

interface Running {
  server: Server;
  url: string;
  root: string;
  /** The viewers (origins) that asked for this proxy: the only ones allowed to frame its pages and talk to them. */
  viewers: Set<string>;
}
/*
 * On globalThis, as the script runs are (scripts.ts): a host loading this module again (Vite
 * restarting) closes the proxies the previous copy started instead of leaving them listening; pages
 * framing one reconnect through a new one on their next request for it.
 */
/** The running previews by their own origin (the page's): the debugger maps the page's scripts through them. */
// on globalThis too: a host loading this module again (Vite restarting) keeps one registry
type PreviewEntry = { self: string; upstream: string; root: string; resolver: Resolver };
export const previews: Map<string, PreviewEntry> = ((globalThis as { __pvPreviews?: Map<string, PreviewEntry> }).__pvPreviews ??= new Map());

type LoginTicket = { self: string; value: { username: string; password: string } };
const tickets: Map<string, LoginTicket> = ((globalThis as { __pvLoginTickets?: Map<string, LoginTicket> }).__pvLoginTickets ??= new Map());
/** A ticket for a login, good once, for 10 seconds, at the proxy `self` only. */
export function loginTicket(self: string, value: LoginTicket["value"]): string {
  const id = randomUUID();
  tickets.set(id, { self, value });
  setTimeout(() => tickets.delete(id), 10_000).unref();
  return id;
}

const PROXIES = "__pvPreviewProxies";
const g = globalThis as { [PROXIES]?: Map<string, Promise<Running>> };
for (const p of g[PROXIES]?.values() ?? []) void p.then((r) => (r.server.close(), r.server.closeAllConnections()), () => {});
const proxies = (g[PROXIES] = new Map<string, Promise<Running>>());

/** A typed origin as the proxy keys it: no trailing slash, 0.0.0.0 → localhost, lower case; undefined if it isn't one. */
function cleanOrigin(o: string): string | undefined {
  const origin = o.trim().replace(/\/$/, "").replace("://0.0.0.0", "://localhost").toLowerCase();
  return ORIGIN.test(origin) ? origin : undefined;
}

const portOf = (u: URL) => Number(u.port || (u.protocol === "https:" ? 443 : 80));

/**
 * Where an address leads, for the address editor: the address a name resolves to (the one a proxy
 * would pin), whether it's this machine or the private network, and whether something answers on
 * the port. `connect`: as in startPreview (resolve that one; the target's name is only sent).
 */
export async function checkTarget(target: string, connect?: string): Promise<{ host: string; address: string; kind: "loopback" | "private"; answers: boolean } | { error: string }> {
  const origin = cleanOrigin(target);
  if (!origin) return { error: "Not a dev server's address (http(s)://host:port)" };
  const via = connect?.trim() ? cleanOrigin(connect) : undefined;
  if (connect?.trim() && !via) return { error: `Not an address to connect to (http(s)://host:port): ${connect}` };
  const c = new URL(via ?? origin);
  const at = await pin(c.hostname, portOf(c));
  if ("error" in at) return at;
  return { host: c.hostname, address: at.address, kind: at.kind, answers: await reachable(at.address, portOf(c)) };
}

/**
 * The proxy for a dev server (`target`: its origin) of the project at `root`, started if needed.
 * `viewer`: the origin of the page asking (the viewer): it alone (with any earlier ones) may frame
 * the proxy's pages and exchange messages with them. `connect` (optional): where to connect instead
 * (`http://localhost:3000`), the target's name still sent as `Host`: a multi-tenant app's tenant
 * without an /etc/hosts entry for it.
 */
export async function startPreview(target: string, root: string, viewer: string, connect?: string): Promise<{ url: string } | { error: string }> {
  if (!/^https?:\/\/[^/]+$/.test(viewer)) return { error: "Unknown viewer origin" };
  const origin = cleanOrigin(target);
  if (!origin) return { error: "Not a dev server's address (http(s)://host:port)" };
  const via = connect?.trim() ? cleanOrigin(connect) : undefined;
  if (connect?.trim() && !via) return { error: `Not an address to connect to (http(s)://host:port): ${connect}` };
  const key = `${origin}|${via ?? ""}|${root}`;
  let p = proxies.get(key);
  if (!p) {
    const c = new URL(via ?? origin);
    const at = await pin(c.hostname, portOf(c));
    if ("error" in at) return at;
    p = listen(origin, root, new Set(), at, new URL(viewer).hostname, via);
    proxies.set(key, p);
    p.catch(() => proxies.delete(key));
  }
  try {
    const r = await p;
    r.viewers.add(viewer);
    return { url: r.url };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

function listen(upstream: string, root: string, viewers: Set<string>, pinned: { address: string; kind: "loopback" | "private" }, viewerHost: string, via?: string): Promise<Running> {
  let at = pinned;
  // `up`: the name the app is asked as (Host, redirects, links); `conn`: where the connection goes (the same unless `via`)
  const up = new URL(upstream);
  const conn = new URL(via ?? upstream);
  const tls = conn.protocol === "https:";
  const port = portOf(conn);
  const servername = isIP(up.hostname.replace(/^\[|\]$/g, "")) ? undefined : up.hostname;
  // a dev server's certificate on this machine is often its own (self-signed, mkcert): accepted
  // there; on another machine of the network it must be valid
  const tlsOptions = () => ({ servername, rejectUnauthorized: at.kind !== "loopback" });
  // refused at the pinned address (the dev server wasn't up when it was pinned, and came up on the
  // name's other address: ::1 / 127.0.0.1): the name's addresses are checked again for the next request
  let repinning = false;
  const repin = (e: Error) => {
    if ((e as NodeJS.ErrnoException).code !== "ECONNREFUSED" || repinning) return;
    repinning = true;
    void pin(conn.hostname, port)
      .then((next) => {
        if (!("error" in next)) at = next;
      })
      .finally(() => (repinning = false));
  };
  /** A request to the dev server, at the pinned address. */
  const upstreamRequest = (opts: RequestOptions, cb: (res: IncomingMessage) => void) =>
    tls ? httpsRequest({ ...opts, host: at.address, port, ...tlsOptions() }, cb) : httpRequest({ ...opts, host: at.address, port }, cb);
  /** Text of a dev server URL (source maps, scripts), through the same pinned address. */
  const getText: GetText = (url) =>
    new Promise((ok) => {
      const u = new URL(url);
      const out = upstreamRequest({ method: "GET", path: u.pathname + u.search, headers: { host: up.host, "accept-encoding": "identity" } }, (res) => {
        if ((res.statusCode ?? 500) >= 400) {
          res.resume();
          return ok(undefined);
        }
        let s = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => {
          s += c;
          if (s.length > 50_000_000) res.destroy();
        });
        res.on("end", () => ok(s));
        res.on("error", () => ok(undefined));
      });
      out.on("error", () => ok(undefined));
      out.end();
    });
  let self = "";
  let resolver: ReturnType<typeof createResolver>;
  const hookFn = pvPreviewHook.toString();

  // only requests addressed to this proxy itself: a page on another name that resolves here (DNS
  // rebinding) has another Host and is refused, so no site can read the dev app through it
  const ownHost = (req: IncomingMessage) => {
    const port = self.slice(self.lastIndexOf(":") + 1);
    const host = (req.headers.host ?? "").toLowerCase();
    return !!port && (host === `127.0.0.1:${port}` || host === `localhost:${port}` || host === `[::1]:${port}`);
  };
  const server = createServer((req, res) => {
    if (!ownHost(req)) {
      res.writeHead(403, { "content-type": "text/plain" });
      res.end("Not this proxy's address");
      return;
    }
    const path = (req.url ?? "/").split("?")[0];
    if (path === HOOK_PATH) {
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
      res.end(`(${hookFn})(${JSON.stringify([...viewers])});`);
      return;
    }
    if (path === RESOLVE_PATH && req.method === "POST") {
      // the preview script on the proxy's own pages only: another site's page can't make it read files
      const site = req.headers["sec-fetch-site"];
      if (site && site !== "same-origin") {
        res.writeHead(403, { "content-type": "text/plain" });
        res.end("Only the preview's own pages");
        return;
      }
      void readBody(req).then(async (body) => {
        let frames: string[] = [];
        try {
          const parsed = JSON.parse(body) as { frames?: unknown };
          if (Array.isArray(parsed.frames)) frames = parsed.frames.filter((f): f is string => typeof f === "string").slice(0, 2000);
        } catch {
          /* empty answer */
        }
        const sites = await resolver.resolve(frames);
        res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify(sites));
      });
      return;
    }
    if (path === LOGIN_PATH && req.method === "POST") {
      if (req.headers["sec-fetch-site"] !== "same-origin") {
        res.writeHead(403, { "content-type": "text/plain" });
        res.end("Only the preview's own pages");
        return;
      }
      void readBody(req, 1000).then((id) => {
        const t = tickets.get(id);
        const ok = t?.self === self;
        if (ok) tickets.delete(id);
        res.writeHead(ok ? 200 : 404, { "content-type": "application/json", "cache-control": "no-store" });
        res.end(JSON.stringify(ok ? t!.value : {}));
      });
      return;
    }
    if (path === CLEAR_PATH && req.method === "POST") {
      const site = req.headers["sec-fetch-site"];
      if (site && site !== "same-origin") {
        res.writeHead(403, { "content-type": "text/plain" });
        res.end("Only the preview's own pages");
        return;
      }
      const names = [...new Set((req.headers.cookie ?? "").split(";").map((c) => c.split("=")[0]!.trim()).filter(Boolean))];
      res.writeHead(200, {
        "content-type": "application/json",
        "cache-control": "no-store",
        "set-cookie": names.map((n) => `${n}=; Path=/; Max-Age=0; SameSite=None; Secure; Partitioned`),
      });
      res.end(JSON.stringify({ cleared: names.length }));
      return;
    }
    forward(req, res);
  });

  const headersFor = (req: IncomingMessage) => {
    const h: Record<string, string | string[]> = {};
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined) h[k] = v;
    h.host = up.host;
    const swap = (v: string) => (self && v.startsWith(self) ? upstream + v.slice(self.length) : v);
    if (typeof h.origin === "string") h.origin = swap(h.origin);
    if (typeof h.referer === "string") h.referer = swap(h.referer);
    return h;
  };

  const forward = (req: IncomingMessage, res: ServerResponse) => {
    const headers = headersFor(req);
    // pages are rewritten: ask for them uncompressed
    headers["accept-encoding"] = "identity";
    const out = upstreamRequest({ method: req.method, path: req.url, headers }, (upRes) => {
      const h: Record<string, string | string[]> = {};
      for (const [k, v] of Object.entries(upRes.headers)) if (v !== undefined) h[k] = v;
      // framed by the viewer, and only by it: the page's own framing rules and CSP give way to that
      delete h["x-frame-options"];
      delete h["content-security-policy"];
      delete h["content-security-policy-report-only"];
      h["content-security-policy"] = `frame-ancestors 'self' ${[...viewers].join(" ")}`;
      // a redirect to the dev server's own address stays in the preview
      if (typeof h.location === "string") {
        try {
          const loc = new URL(h.location);
          if (loc.origin === up.origin || loc.origin === conn.origin) h.location = self + loc.pathname + loc.search + loc.hash;
        } catch {
          /* relative: as it is */
        }
      }
      // the page is on the proxy's address, framed by another site: see previewCookie
      const cookies = h["set-cookie"];
      if (Array.isArray(cookies)) h["set-cookie"] = cookies.map(previewCookie);
      const type = String(h["content-type"] ?? "");
      const html = type.includes("text/html");
      // compressed answers (the dev server ignored identity) pass as they are
      if (!REWRITTEN.test(type) || (h["content-encoding"] && h["content-encoding"] !== "identity")) {
        res.writeHead(upRes.statusCode ?? 502, upRes.statusMessage, h);
        upRes.pipe(res);
        return;
      }
      delete h["content-length"];
      delete h.etag;
      if (html) h["cache-control"] = "no-store";
      res.writeHead(upRes.statusCode ?? 200, upRes.statusMessage, h);
      // absolute links to the dev server (its name, or the address connected to) stay in the preview
      const links = originRewriter([up.origin, conn.origin], self);
      // streamed pages (Next's, with Suspense) keep streaming: the tag goes in as soon as <head> has come
      let pending = "";
      let done = !html;
      upRes.setEncoding("utf8");
      upRes.on("data", (raw: string) => {
        const chunk = links.push(raw);
        if (done) return void res.write(chunk);
        pending += chunk;
        const at = injectAt(pending);
        if (at >= 0 || pending.length > 16_384) {
          const i = at >= 0 ? at : 0;
          res.write(pending.slice(0, i) + TAG + pending.slice(i));
          pending = "";
          done = true;
        }
      });
      upRes.on("end", () => {
        const rest = links.end();
        if (!done) {
          pending += rest;
          const at = injectAt(pending);
          const i = at >= 0 ? at : 0;
          res.write(pending.slice(0, i) + TAG + pending.slice(i));
        } else if (rest) res.write(rest);
        res.end();
      });
      upRes.on("error", () => res.destroy());
    });
    out.on("error", (e) => {
      repin(e);
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
      res.end(`The dev server at ${upstream} didn't answer: ${e.message}`);
    });
    req.pipe(out);
  };

  // websockets (HMR): the request handed over as it came, then bytes both ways
  server.on("upgrade", (req: IncomingMessage, socket, head: Buffer) => {
    if (!ownHost(req)) {
      socket.destroy();
      return;
    }
    const onOpen = () => {
      const headers = headersFor(req);
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (const [k, v] of Object.entries(headers)) for (const one of Array.isArray(v) ? v : [v]) lines.push(`${k}: ${one}`);
      upstreamSocket.write(lines.join("\r\n") + "\r\n\r\n");
      if (head.length) upstreamSocket.write(head);
      upstreamSocket.pipe(socket);
      socket.pipe(upstreamSocket);
    };
    const upstreamSocket = tls ? tlsConnect({ host: at.address, port, ...tlsOptions() }, onOpen) : connect(port, at.address, onOpen);
    const close = () => {
      upstreamSocket.destroy();
      socket.destroy();
    };
    upstreamSocket.on("error", (e) => {
      repin(e);
      close();
    });
    socket.on("error", close);
    socket.on("close", () => upstreamSocket.destroy());
    upstreamSocket.on("close", () => socket.destroy());
  });

  return new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      // another site than the viewer's (127.0.0.1 and localhost are two sites): the browser runs the
      // page in a process of its own, so the debugger pausing it never freezes the viewer
      self = `http://${viewerHost === "127.0.0.1" ? "localhost" : "127.0.0.1"}:${port}`;
      resolver = createResolver(upstream, self, root, getText);
      previews.set(self, { self, upstream, root, resolver });
      server.once("close", () => previews.delete(self));
      ok({ server, url: self, root, viewers });
    });
  });
}

/** Where the script goes: right after `<head …>`, else before the first `<script`, else -1 (not yet seen). */
function injectAt(html: string): number {
  const head = /<head(\s[^>]*)?>/i.exec(html);
  if (head) return head.index + head[0].length;
  const script = /<script[\s>]/i.exec(html);
  if (script) return script.index;
  const body = /<body(\s[^>]*)?>/i.exec(html);
  return body ? body.index + body[0].length : -1;
}

function readBody(req: IncomingMessage, limit = 2_000_000): Promise<string> {
  return new Promise((ok) => {
    let s = "";
    req.setEncoding("utf8");
    req.on("data", (c: string) => {
      s += c;
      if (s.length > limit) req.destroy();
    });
    req.on("end", () => ok(s));
    req.on("error", () => ok(""));
  });
}
