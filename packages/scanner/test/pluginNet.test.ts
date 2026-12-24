import { describe, expect, test } from "bun:test";
import { hostPatternError, isHostPattern, matchHost, pluginBranchError, gitBranchName, allowedUrl, webUrl } from "@pervidere/schema/plugins";
import { fakeNet, fakeNetOn } from "../src/fakeNet.ts";
import { fakeKeychainOn } from "../src/keychain.ts";
import { isBranchName } from "../src/git.ts";
import { checkUrl, isBlockedAddress, NET, type NetDeps, NetError, NetLimiter, okContentType, pinnedLookup, pluginFetch, scrub, secretForms, trustedCAs } from "../src/pluginNet.ts";

/* The plugin network pipeline (spec F2, F3.3–F3.6, §7.3 with review A3–A6), with the fake world's deps. */

const decl = { id: "token", label: "Echo token", hosts: ["echo.test"], header: "Authorization", format: "Bearer {secret}" };
const plugin = { id: "net-hostile", manifest: { network: { hosts: ["echo.test", "hop.test", "big.test", "slow.test", "rebind.test", "private.test", "v6.test", "api.linear.app"] }, secrets: [decl, { id: "api-key", label: "Linear API key", hosts: ["api.linear.app"], header: "Authorization" }] } };
const noSecret = async () => null;
const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return "ok";
  } catch (e) {
    return e instanceof NetError ? e.code : `throw ${(e as Error).message}`;
  }
};
/** Deps that record what reached them. */
function world() {
  const w = fakeNet();
  const calls = { resolve: [] as string[], transport: [] as { host: string; address: string }[] };
  const deps: NetDeps = {
    resolve: (h, s) => (calls.resolve.push(h), w.deps.resolve(h, s)),
    transport: (r) => (calls.transport.push({ host: r.host, address: r.address }), w.deps.transport(r)),
  };
  return { ...w, deps, calls };
}

describe("flags (F0.1)", () => {
  test("exactly '1'", () => {
    for (const v of [undefined, "0", "true", "1 ", " 1", "yes"]) {
      expect(fakeNetOn({ PERVIDERE_FAKE_NET: v })).toBe(false);
      expect(fakeKeychainOn({ PERVIDERE_FAKE_KEYCHAIN: v })).toBe(false);
    }
    expect(fakeNetOn({ PERVIDERE_FAKE_NET: "1" })).toBe(true);
    expect(fakeKeychainOn({ PERVIDERE_FAKE_KEYCHAIN: "1" })).toBe(true);
  });
});

describe("host patterns (§7.3, A4 exact only)", () => {
  test("valid and matching", () => {
    expect(isHostPattern("api.linear.app")).toBe(true);
    expect(matchHost("api.linear.app", "api.linear.app")).toBe(true);
    expect(matchHost("api.linear.app", "evilapi.linear.app")).toBe(false);
    expect(matchHost("api.linear.app", "x.api.linear.app")).toBe(false);
  });
  test.each(["*.atlassian.net", "*.net", "*", "*.*.net", "a.*.net", "api.*", "localhost", "intranet", "127.0.0.1", "[::1]", "10.0.0.1", "0x7f.1", "2130706433", "API.linear.app", "api.linear.app.", "api.linear.app:443", "https://api.linear.app", "api.linear.app/graphql", "xn--pple-43d.com", `${"a".repeat(64)}.com`, `${"a.".repeat(127)}com`, "a_b.com", "-a.com", "a-.com", ""])("invalid: %p", (p) => {
    expect(hostPatternError(p)).toBeString();
  });
  test("wildcards say they come later", () => expect(hostPatternError("*.atlassian.net")).toContain("wildcards come later"));
});

describe("branch names (spec §3.4, one table for the page and the server)", () => {
  test.each(["feature/x", "bartek/eng-101-fix-login-redirect", "ENG-1"])("allowed %p", (n) => {
    expect(pluginBranchError(n)).toBeUndefined();
    expect(gitBranchName(n)).toBe(isBranchName(n));
  });
  test.each(["pervidere/x", "pervidere", "-x", "a..b", "HEAD", "refs/heads/x", "a".repeat(101), "a b", "a~b", "a^b", "a:b", "x.lock", "x/", "", ".x"])("refused %p", (n) => {
    expect(pluginBranchError(n)).toBeString();
  });
  test("gitBranchName is the scanner's isBranchName", () => {
    for (const n of ["a", "a/b", "a..b", "@", "a@{b", "a//b", "a.", "x.lock", "ü/ok", "a\tb", "a*"]) expect(gitBranchName(n)).toBe(isBranchName(n));
  });
});

describe("links (A1)", () => {
  test("only https to an allowed host", () => {
    expect(allowedUrl("https://linear.app/acme/issue/ENG-1", ["linear.app"])).toBe("https://linear.app/acme/issue/ENG-1");
    for (const u of ["http://linear.app/x", "https://evil.test/x", "https://linear.app:444/x", "https://u:p@linear.app/", "javascript:alert(1)", "https://xlinear.app/"]) expect(allowedUrl(u, ["linear.app"])).toBeUndefined();
    // any web link from ticket text (Bart 2026-12-15): http(s) on any host and port, never a user name, never another scheme
    for (const u of ["https://evil.test/x", "http://intranet.local:8080/wiki", "https://linear.app/x"]) expect(webUrl(u)).toBe(new URL(u).href);
    for (const u of ["https://u:p@linear.app/", "https://u@x.test/", "javascript:alert(1)", "file:///etc/passwd", "mailto:a@b.c", "vscode://x", "x".repeat(10), `https://a.test/${"x".repeat(2100)}`, 7]) expect(webUrl(u)).toBeUndefined();
  });
});

describe("IP ranges (§7.3 + A6)", () => {
  test.each(["0.1.2.3", "10.0.0.5", "100.64.0.1", "100.127.255.255", "127.0.0.1", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.0.0.1", "192.0.2.1", "192.88.99.1", "192.168.1.1", "198.18.0.1", "198.19.255.255", "198.51.100.1", "203.0.113.9", "224.0.0.1", "239.1.1.1", "240.0.0.1", "255.255.255.255", "::", "::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:7f00:1", "64:ff9b::a00:1", "64:ff9b::7f00:1", "::127.0.0.1", "::7f00:1", "2002:c000:0201::1", "2001::1", "2001:0:4136:e378::1", "64:ff9b:1::1", "100::1", "2001:db8::1", "fc00::1", "fd12:3456::1", "fe80::1", "fe80::1%eth0", "ff02::1", "not-an-ip", "1.2.3", "::ffff:999.1.1.1", "::ffff:0:7f00:1", "::ffff:0:a00:1", "2001:10::1", "2001:20::1", "2001:1ff::1"])("blocked %p", (ip) => {
    expect(isBlockedAddress(ip)).toBe(true);
  });
  test.each(["93.184.216.10", "8.8.8.8", "172.32.0.1", "100.128.0.1", "198.20.0.1", "::ffff:93.184.216.10", "64:ff9b::808:808", "2606:4700::1111", "2a00:1450:4001::1"])("allowed %p", (ip) => {
    expect(isBlockedAddress(ip)).toBe(false);
  });
});

describe("SEC-2 URLs (F2.2)", () => {
  test.each([
    ["https://evil.test/x", "denied"],
    ["http://echo.test/", "denied"],
    ["https://echo.test:8443/", "denied"],
    ["https://u:p@echo.test/", "denied"],
    ["https://127.0.0.1/", "denied"],
    ["https://[::1]/", "denied"],
    ["https://localhost/", "denied"],
    ["https://echo.test./", "denied"],
    ["https://evilecho.test/", "denied"],
    ["not a url", "invalid"],
  ])("%p → %p", async (url, code) => {
    const w = world();
    expect(await codeOf(pluginFetch(plugin, { url }, w.deps, noSecret))).toBe(code);
    expect(w.calls.transport).toEqual([]);
  });
  test("a fragment is dropped; the host is lower-cased", () => expect(checkUrl("https://ECHO.test/a#b", ["echo.test"]).href).toBe("https://echo.test/a"));
});

describe("the pipeline", () => {
  test("F2.1 a declared host: status, ok body, only allowed headers, no set-cookie", async () => {
    const w = world();
    const r = await pluginFetch(plugin, { url: "https://echo.test/hi", method: "POST", headers: { "Content-Type": "application/json", "X-Atlassian-Token": "no-check", "accept-language": "en" }, body: "{}" }, w.deps, noSecret);
    expect(r.status).toBe(200);
    expect(Object.keys(r.headers)).toEqual(["content-type"]);
    const echoed = JSON.parse(r.body);
    expect(echoed.headers["user-agent"]).toBe("pervidere-plugin/net-hostile");
    expect(echoed.headers.cookie).toBeUndefined();
    expect(echoed.headers.origin).toBeUndefined();
    expect(echoed.headers.referer).toBeUndefined();
    expect(echoed.headers["x-atlassian-token"]).toBe("no-check");
    expect(echoed.headers.accept).toBe("application/json");
  });
  test("SEC-2 F2.3 private answers are blocked before transport", async () => {
    for (const h of ["rebind.test", "private.test", "v6.test"]) {
      const w = world();
      const e = await pluginFetch(plugin, { url: `https://${h}/` }, w.deps, noSecret).catch((x) => x);
      expect([h, e.code, e.message]).toEqual([h, "blocked", `${h} resolves to a private address`]);
      expect(w.calls.transport).toEqual([]);
    }
  });
  test("F2.4 transport gets the checked address and the name; resolve once", async () => {
    const w = world();
    await pluginFetch(plugin, { url: "https://echo.test/" }, w.deps, noSecret);
    expect(w.calls.resolve).toEqual(["echo.test"]);
    expect(w.calls.transport).toEqual([{ host: "echo.test", address: "93.184.216.11" }]);
  });
  test("SEC-2 F2.5 / A3 a redirect is never followed; evil.test sees nothing", async () => {
    const w = world();
    expect(await codeOf(pluginFetch(plugin, { url: "https://hop.test/to-evil" }, w.deps, noSecret))).toBe("redirect");
    expect(await codeOf(pluginFetch(plugin, { url: "https://hop.test/to-echo" }, w.deps, noSecret))).toBe("redirect");
    expect(await codeOf(pluginFetch(plugin, { url: "https://hop.test/x", method: "POST", body: "{}" }, w.deps, noSecret))).toBe("redirect");
    expect(w.log.map((l) => l.host)).toEqual(["hop.test", "hop.test", "hop.test"]);
  });
  test("F2.6 over 1 MB → too_large, the reader stops early", async () => {
    for (const path of ["/", "/gzip"]) {
      const w = world();
      expect(await codeOf(pluginFetch(plugin, { url: `https://big.test${path}` }, w.deps, noSecret))).toBe("too_large");
      expect(w.stats.pulled).toBeLessThan(1.1 * 1024 * 1024);
    }
  });
  test("F2.7 a slow host → timeout within 1 s; bad timeouts → invalid", async () => {
    const t = Date.now();
    expect(await codeOf(pluginFetch(plugin, { url: "https://slow.test/", timeoutMs: 200 }, world().deps, noSecret))).toBe("timeout");
    expect(Date.now() - t).toBeLessThan(1000);
    for (const timeoutMs of [99, 30_001, 1.5, "100"]) expect(await codeOf(pluginFetch(plugin, { url: "https://echo.test/", timeoutMs }, world().deps, noSecret))).toBe("invalid");
  });
  test("A6 a slow DNS answer is inside the timeout", async () => {
    const deps: NetDeps = { resolve: () => new Promise(() => {}), transport: async () => Promise.reject(new Error("no")) };
    expect(await codeOf(pluginFetch(plugin, { url: "https://echo.test/", timeoutMs: 150 }, deps, noSecret))).toBe("timeout");
  });
  test("F2.8 header rules", async () => {
    for (const h of ["authorization", "cookie", "host", "origin", "referer", "user-agent", "content-length", "connection", "proxy-authorization", "x-forwarded-for", "sec-fetch-site", "x-real-ip", "x-http-method-override"]) {
      const e = await pluginFetch(plugin, { url: "https://echo.test/", headers: { [h]: "x" } }, world().deps, noSecret).catch((x) => x);
      expect([h, e.code]).toEqual([h, "invalid"]);
      expect(e.message).toContain(h);
    }
    expect(await codeOf(pluginFetch(plugin, { url: "https://echo.test/", headers: { accept: "a\r\nb" } }, world().deps, noSecret))).toBe("invalid");
    const many = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`x-h${i}`, "1"]));
    expect(await codeOf(pluginFetch(plugin, { url: "https://echo.test/", headers: many }, world().deps, noSecret))).toBe("invalid");
  });
  test("F2.9 methods and bodies", async () => {
    for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) expect(await codeOf(pluginFetch(plugin, { url: "https://echo.test/", method }, world().deps, noSecret))).toBe("ok");
    for (const method of ["HEAD", "OPTIONS", "CONNECT", "TRACE", "get"]) expect(await codeOf(pluginFetch(plugin, { url: "https://echo.test/", method }, world().deps, noSecret))).toBe("invalid");
    expect(await codeOf(pluginFetch(plugin, { url: "https://echo.test/", body: "x" }, world().deps, noSecret))).toBe("invalid");
    expect(await codeOf(pluginFetch(plugin, { url: "https://echo.test/", method: "POST", body: "x".repeat(NET.bodyBytes + 1) }, world().deps, noSecret))).toBe("invalid");
  });
  test("F2.10 content types", () => {
    for (const ct of ["application/json", "application/json; charset=utf-8", "application/vnd.api+json", "text/plain", "text/html; charset=x"]) expect(okContentType(ct)).toBe(true);
    for (const ct of [undefined, "", "image/png", "application/octet-stream", "application/jsonx", "multipart/form-data"]) expect(okContentType(ct)).toBe(false);
  });
});

describe("secrets in the pipeline (F3.3–F3.6, A2, A5)", () => {
  test("F3.3 substituted into the declared header, with its format", async () => {
    const w = world();
    const r = await pluginFetch(plugin, { url: "https://api.linear.app/graphql", method: "POST", body: "{}", headers: { "content-type": "application/json" }, secret: "api-key" }, w.deps, async () => "lin_api_test");
    expect(w.log[0]!.key).toBe("test");
    expect(r.status).toBe(200);
    const e = await pluginFetch(plugin, { url: "https://echo.test/", secret: "token" }, world().deps, async () => "abc123");
    expect(JSON.parse(e.body).headers.authorization).toBe("[secret]");
  });
  test("code review S2: `$` patterns in the value are sent as they are (no replace() specials)", async () => {
    for (const v of ["ab$'cd$&ef", "x$`y", "p$$q", "$1$<n>"]) {
      const w = fakeNet();
      let sent: Record<string, string> = {};
      const deps: NetDeps = { resolve: w.deps.resolve, transport: (r) => ((sent = r.headers), w.deps.transport(r)) };
      await pluginFetch(plugin, { url: "https://echo.test/", secret: "token" }, deps, async () => v);
      expect(sent.authorization).toBe(`Bearer ${v}`);
    }
  });
  test("fix round 1: the fake Linear's switches — lin_api_offline → network, lin_api_slow → timeout (logged as such)", async () => {
    const gql = { url: "https://api.linear.app/graphql", method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query: "query { viewer { id } }" }), secret: "api-key" };
    const off = world();
    expect(await codeOf(pluginFetch(plugin, gql, off.deps, async () => "lin_api_offline"))).toBe("network");
    expect(off.log.map((e) => e.key)).toEqual(["offline"]);
    const slow = world();
    const t = Date.now();
    expect(await codeOf(pluginFetch(plugin, { ...gql, timeoutMs: 200 }, slow.deps, async () => "lin_api_slow"))).toBe("timeout");
    expect(Date.now() - t).toBeLessThan(1000);
    expect(slow.log.map((e) => e.key)).toEqual(["slow"]);
  });
  test("SEC-3 F3.4 a declared network host outside the secret's hosts → denied, nothing sent", async () => {
    const w = world();
    expect(await codeOf(pluginFetch(plugin, { url: "https://hop.test/x", secret: "token" }, w.deps, async () => "abc123"))).toBe("denied");
    expect(w.calls.transport).toEqual([]);
  });
  test("F3.5 another plugin's secret can't be named; a missing one → no_secret", async () => {
    for (const secret of ["linear/api-key", "../linear/api-key", "nope", 1]) expect(await codeOf(pluginFetch(plugin, { url: "https://echo.test/", secret }, world().deps, async () => "x"))).toBe("invalid");
    expect(await codeOf(pluginFetch(plugin, { url: "https://echo.test/", secret: "token" }, world().deps, noSecret))).toBe("no_secret");
  });
  test("A2 the plugin can't set the secret's header too", async () => {
    const p2 = { ...plugin, manifest: { ...plugin.manifest, secrets: [{ ...decl, header: "X-Token" }] } };
    expect(await codeOf(pluginFetch(p2, { url: "https://echo.test/", secret: "token", headers: { "x-token": "mine" } }, world().deps, async () => "abcd"))).toBe("invalid");
  });
  test("SEC-3 F3.6 / A5 echoed forms are scrubbed (raw, JSON, URL-encoded, base64) from body and headers", async () => {
    const v = 'k"e y/+=1';
    const forms = secretForms(v, `Bearer ${v}`);
    const text = [v, JSON.stringify(v).slice(1, -1), encodeURIComponent(v), Buffer.from(v).toString("base64"), Buffer.from(v).toString("base64url"), Buffer.from(`Bearer ${v}`).toString("base64")].join(" | ");
    expect(scrub(text, forms)).not.toContain(v);
    expect(scrub(text, forms).split("[secret]").length).toBe(7);
    const r = await pluginFetch(plugin, { url: "https://echo.test/", method: "POST", body: JSON.stringify({ leak: v }), secret: "token" }, world().deps, async () => v);
    expect(r.body).not.toContain(v);
    expect(r.body).not.toContain(JSON.stringify(v).slice(1, -1));
  });
});

describe("limits (F2.13 server side)", () => {
  test("4 at once, 60 a minute", () => {
    let t = 0;
    const l = new NetLimiter(() => t);
    const slots = [1, 2, 3, 4].map(() => l.take("p"));
    expect(slots.every((s) => "done" in s)).toBe(true);
    expect("busy" in l.take("p")).toBe(true);
    expect("done" in l.take("other")).toBe(true);
    for (const s of slots) (s as { done: () => void }).done();
    for (let i = 4; i < 60; i++) (l.take("p") as { done: () => void }).done();
    expect(l.take("p")).toEqual({ busy: "Too many requests: wait a moment" });
    t = 61_000;
    expect("done" in l.take("p")).toBe(true);
  });
});

describe("A6 the pinned lookup answers both shapes", () => {
  test("all → array; else (address, family)", () => {
    const l = pinnedLookup("93.184.216.10") as unknown as (h: string, o: unknown, cb?: unknown) => void;
    let got: unknown[] = [];
    l("x", { all: true }, (...a: unknown[]) => (got = a));
    expect(got).toEqual([null, [{ address: "93.184.216.10", family: 4 }]]);
    l("x", {}, (...a: unknown[]) => (got = a));
    expect(got).toEqual([null, "93.184.216.10", 4]);
    l("x", (...a: unknown[]) => (got = a));
    expect(got).toEqual([null, "93.184.216.10", 4]);
  });
});

describe("connecting: IPv4 first, the next checked address when one can't connect (desktop on a Mac without IPv6)", () => {
  const v6 = "2606:4700::6810:1";
  const v4a = "104.16.1.1";
  const v4b = "104.16.1.2";
  const refused = (code: string) => Object.assign(new Error(`connect ${code}`), { code });
  /** Deps answering AAAA first, like Bun's resolver can; `fails` maps an address to the error its socket gets. */
  function dual(fails: Record<string, Error>) {
    const w = fakeNet();
    const tried: string[] = [];
    const deps: NetDeps = {
      resolve: async () => [v6, v4a, v4b],
      transport: (r) => {
        tried.push(r.address);
        const e = fails[r.address];
        return e ? Promise.reject(e) : w.deps.transport({ ...r, host: "echo.test", url: new URL("https://echo.test/hi") });
      },
    };
    return { deps, tried };
  }
  test("IPv4 answers are tried before IPv6 ones", async () => {
    const d = dual({});
    const r = await pluginFetch(plugin, { url: "https://api.linear.app/graphql" }, d.deps, noSecret);
    expect(r.status).toBe(200);
    expect(d.tried).toEqual([v4a]);
  });
  test("a refused or unreachable address moves on to the next checked one", async () => {
    const d = dual({ [v4a]: refused("EHOSTUNREACH") });
    const r = await pluginFetch(plugin, { url: "https://api.linear.app/graphql" }, d.deps, noSecret);
    expect(r.status).toBe(200);
    expect(d.tried).toEqual([v4a, v4b]);
  });
  test("all failing: network, with the socket's code in the message", async () => {
    const d = dual({ [v4a]: refused("ECONNREFUSED"), [v4b]: refused("ETIMEDOUT"), [v6]: refused("ENETUNREACH") });
    const e = await pluginFetch(plugin, { url: "https://api.linear.app/graphql" }, d.deps, noSecret).catch((x) => x);
    expect(e.code).toBe("network");
    expect(e.message).toContain("ENETUNREACH");
    expect(d.tried).toEqual([v4a, v4b, v6]);
  });
  test("an error that isn't a connect failure (e.g. TLS) doesn't try another address", async () => {
    const d = dual({ [v4a]: refused("CERT_HAS_EXPIRED") });
    const e = await pluginFetch(plugin, { url: "https://api.linear.app/graphql" }, d.deps, noSecret).catch((x) => x);
    expect(e.code).toBe("network");
    expect(d.tried).toEqual([v4a]);
  });
});

describe("trustedCAs (desktop Bun sidecar trusts the OS store)", () => {
  const A = "-----BEGIN CERTIFICATE-----\nAAA\n-----END CERTIFICATE-----";
  const B = "-----BEGIN CERTIFICATE-----\nBBB\n-----END CERTIFICATE-----";
  const C = "-----BEGIN CERTIFICATE-----\nCCC\n-----END CERTIFICATE-----\n";
  test("default roots plus system roots, deduplicated, default first", () => {
    expect(trustedCAs((t) => (t === "default" ? [A, B] : [B.replace(/\n/g, "\r\n"), C]))).toEqual([A, B, C]);
  });
  test("a system store that throws keeps the default list", () => {
    expect(trustedCAs((t) => { if (t === "system") throw new Error("no keychain"); return [A]; })).toEqual([A]);
  });
  test("a runtime without getCACertificates falls back to the bundled roots", () => {
    const list = trustedCAs(undefined);
    expect(list.length).toBeGreaterThan(50);
  });
  test("the real runtime list includes every default root", async () => {
    const tls = await import("node:tls");
    const all = new Set(trustedCAs().map((p) => p.replace(/\s+/g, "")));
    for (const p of tls.getCACertificates("default")) expect(all.has(p.replace(/\s+/g, ""))).toBe(true);
    for (const p of tls.getCACertificates("system")) expect(all.has(p.replace(/\s+/g, ""))).toBe(true);
  });
});
