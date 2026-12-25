import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkTarget, devAddress, originRewriter, previewCookie, startPreview } from "../src/preview/proxy.ts";

const VIEWER = "http://localhost:5199";
const page = "<html><head><title>x</title></head><body>app</body></html>";
const servers: Server[] = [];
const dir = mkdtempSync(join(tmpdir(), "pv-proxy-"));
afterAll(() => {
  for (const s of servers) s.close();
  rmSync(dir, { recursive: true, force: true });
});

/** A dev server: an HTML page, a redirect to its own absolute address, a cookie for its name. */
function app(s: Server, host: string, self: () => string, port = 0) {
  s.on("request", (q, r) => {
    if (q.url === "/go") return void r.writeHead(302, { location: `${self()}/there?x=1` }).end();
    r.writeHead(200, { "content-type": "text/html", "set-cookie": "sid=1; Domain=myapp.test; Path=/; HttpOnly" });
    r.end(page);
  });
  return new Promise<number>((ok) => s.listen(port, host, () => ok((s.address() as { port: number }).port)));
}
/** What the proxy answers: status, body, headers (redirects not followed). */
async function through(proxy: string, path = "/") {
  const res = await fetch(proxy + path, { redirect: "manual" });
  return { status: res.status, body: await res.text(), location: res.headers.get("location"), cookie: res.headers.get("set-cookie") };
}

/** Whether this machine has IPv6 at all (a container may not): without it nothing can listen on ::1. */
const ipv6 = await new Promise<boolean>((ok) => {
  const s = createServer();
  s.once("error", () => ok(false));
  s.listen(0, "::1", () => s.close(() => ok(true)));
});

describe("preview proxy targets", () => {
  test("addresses: this machine and private networks only", () => {
    expect(["127.0.0.1", "127.1.2.3", "::1", "::ffff:127.0.0.1"].map(devAddress)).toEqual(["loopback", "loopback", "loopback", "loopback"]);
    expect(["10.0.0.5", "172.16.0.1", "172.31.255.255", "192.168.1.20", "100.64.0.1", "169.254.1.1", "fd12:3456::1", "fe80::1"].map(devAddress).every((k) => k === "private")).toBe(true);
    expect(["8.8.8.8", "172.32.0.1", "192.169.0.1", "100.128.0.1", "2001:4860::8888", "0.0.0.0"].map(devAddress)).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
  });

  test("a public address is refused", async () => {
    expect(await startPreview("http://8.8.8.8:80", dir, VIEWER)).toHaveProperty("error");
    expect(await startPreview("http://user@127.0.0.1:80", dir, VIEWER)).toHaveProperty("error");
  });

  test.skipIf(!ipv6)("localhost reaches a dev server listening on ::1 only; redirects and cookies stay with the preview", async () => {
    const s = createServer();
    servers.push(s);
    let port = 0;
    port = await app(s, "::1", () => `http://localhost:${port}`);
    const r = await startPreview(`http://localhost:${port}`, dir, VIEWER);
    if (!("url" in r)) throw new Error(r.error);
    const got = await through(r.url);
    expect(got.status).toBe(200);
    expect(got.body).toContain('<head><script src="/__pv_preview/hook.js"></script>');
    expect(got.cookie).toBe("sid=1; Path=/; HttpOnly; SameSite=None; Secure; Partitioned");
    expect((await through(r.url, "/go")).location).toBe(`${r.url}/there?x=1`);
  });

  test("an https dev server with its own certificate (on this machine)", async () => {
    try {
      execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=localhost", "-days", "1", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem")], { stdio: "ignore" });
    } catch {
      return; // no openssl: nothing to test with
    }
    const s = createHttpsServer({ key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")) });
    servers.push(s as unknown as Server);
    let port = 0;
    port = await app(s as unknown as Server, "127.0.0.1", () => `https://localhost:${port}`);
    const r = await startPreview(`https://localhost:${port}`, dir, VIEWER);
    if (!("url" in r)) throw new Error(r.error);
    const got = await through(r.url);
    expect(got.status).toBe(200);
    expect(got.body).toContain("/__pv_preview/hook.js");
    expect((await through(r.url, "/go")).location).toBe(`${r.url}/there?x=1`);
  });
  test("a dev server that comes up after the preview, on the name's other address, is found on the next request", async () => {
    // a free port: listen, note it, close
    const probe = createServer();
    const port = await new Promise<number>((ok) => probe.listen(0, "127.0.0.1", () => ok((probe.address() as { port: number }).port)));
    await new Promise((ok) => probe.close(ok));
    const r = await startPreview(`http://localhost:${port}`, dir, VIEWER);
    if (!("url" in r)) throw new Error(r.error);
    const s = createServer();
    servers.push(s);
    await app(s, "127.0.0.1", () => `http://localhost:${port}`, port);
    let status = (await through(r.url)).status;
    for (let i = 0; i < 20 && status !== 200; i++) {
      await Bun.sleep(100);
      status = (await through(r.url)).status;
    }
    expect(status).toBe(200);
  });

  test("the frame resolver only answers the preview's own pages", async () => {
    const s = createServer();
    servers.push(s);
    const port = await app(s, "127.0.0.1", () => `http://127.0.0.1:${port}`);
    const r = await startPreview(`http://127.0.0.1:${port}`, dir, VIEWER);
    if ("error" in r) throw new Error(r.error);
    const ask = (site?: string) =>
      fetch(`${r.url}/__pv_preview/resolve`, { method: "POST", headers: { "content-type": "application/json", ...(site ? { "sec-fetch-site": site } : {}) }, body: JSON.stringify({ frames: [] }) }).then((res) => res.status);
    expect(await ask("same-origin")).toBe(200);
    expect(await ask()).toBe(200);
    expect(await ask("cross-site")).toBe(403);
    expect(await ask("same-site")).toBe(403);
  });

  test("a tenant's name without /etc/hosts: connect to 127.0.0.1, ask as tenant.test; its absolute links and cookies stay in the preview", async () => {
    const s = createServer((q, r) => {
      const host = q.headers.host ?? "";
      if (q.url === "/api") {
        r.writeHead(200, { "content-type": "application/json" });
        return void r.end(JSON.stringify({ next: `http://${host}/api/2`, other: `http://${host}0/x` }).replace(/\//g, "\\/"));
      }
      if (q.url === "/script.js") {
        r.writeHead(200, { "content-type": "text/javascript" });
        return void r.end(`fetch("http://${host}/api")`);
      }
      r.writeHead(200, { "content-type": "text/html; charset=utf-8", "set-cookie": ["tenant=pl; Path=/; SameSite=Lax", "sid=2; Domain=tenant.test; Secure; HttpOnly"] });
      r.end(`<html><head></head><body>${host}<a href="http://${host}/offers">x</a><a href="http://${host}.evil/">y</a></body></html>`);
    });
    servers.push(s);
    const port = await new Promise<number>((ok) => s.listen(0, "127.0.0.1", () => ok((s.address() as { port: number }).port)));
    const r = await startPreview(`http://tenant.test:${port}`, dir, VIEWER, `http://127.0.0.1:${port}`);
    if (!("url" in r)) throw new Error(r.error);
    const res = await fetch(r.url + "/");
    const body = await res.text();
    expect(body).toContain(`<body>tenant.test:${port}<a href="${r.url}/offers">`);
    expect(body).toContain(`http://tenant.test:${port}.evil/`);
    expect(res.headers.getSetCookie()).toEqual(["tenant=pl; Path=/; SameSite=None; Secure; Partitioned", "sid=2; HttpOnly; SameSite=None; Secure; Partitioned"]);
    const api = await (await fetch(r.url + "/api")).json();
    expect(api).toEqual({ next: `${r.url}/api/2`, other: `http://tenant.test:${port}0/x` });
    // scripts pass as they are
    expect(await (await fetch(r.url + "/script.js")).text()).toBe(`fetch("http://tenant.test:${port}/api")`);
    expect(await checkTarget(`http://tenant.test:${port}`, `http://127.0.0.1:${port}`)).toEqual({ host: "127.0.0.1", address: "127.0.0.1", kind: "loopback", answers: true });
    expect(await startPreview(`http://tenant.test:${port}`, dir, VIEWER, "ftp://x")).toHaveProperty("error");
  });

  test("Clear cookies: the proxy expires every cookie the page sent, for its own pages only", async () => {
    const s = createServer();
    servers.push(s);
    const port = await app(s, "127.0.0.1", () => `http://127.0.0.1:${port}`);
    const r = await startPreview(`http://127.0.0.1:${port}`, dir, VIEWER);
    if ("error" in r) throw new Error(r.error);
    const res = await fetch(`${r.url}/__pv_preview/clear`, { method: "POST", headers: { cookie: "a=1; b=2; a=3", "sec-fetch-site": "same-origin" } });
    expect(await res.json()).toEqual({ cleared: 2 });
    expect(res.headers.getSetCookie()).toEqual(["a=; Path=/; Max-Age=0; SameSite=None; Secure; Partitioned", "b=; Path=/; Max-Age=0; SameSite=None; Secure; Partitioned"]);
    expect((await fetch(`${r.url}/__pv_preview/clear`, { method: "POST", headers: { "sec-fetch-site": "cross-site" } })).status).toBe(403);
  });
});

describe("preview cookies and links", () => {
  test("cookies become SameSite=None; Secure; Partitioned without a Domain", () => {
    expect(previewCookie("a=1")).toBe("a=1; SameSite=None; Secure; Partitioned");
    expect(previewCookie("a=1; Domain=.x.test; Path=/; SameSite=Strict; secure; Partitioned; Max-Age=60")).toBe("a=1; Path=/; Max-Age=60; SameSite=None; Secure; Partitioned");
    expect(previewCookie("samesite=1; Path=/")).toBe("samesite=1; Path=/; SameSite=None; Secure; Partitioned");
  });

  test("the origin rewriter swaps mentions cut anywhere between chunks, and only whole origins", () => {
    const text = 'a http://app.test:3000/x "http:\\/\\/APP.test:3000\\/y" http://app.test:30001/z http://app.test:3000.evil b http://app.test:3000';
    const want = 'a http://localhost:9/x "http:\\/\\/localhost:9\\/y" http://app.test:30001/z http://app.test:3000.evil b http://localhost:9';
    for (let size = 1; size <= text.length; size++) {
      const rw = originRewriter("http://app.test:3000", "http://localhost:9");
      let out = "";
      for (let i = 0; i < text.length; i += size) out += rw.push(text.slice(i, i + size));
      out += rw.end();
      expect(out).toBe(want);
    }
  });
});
