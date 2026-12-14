import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { realTransport } from "../src/pluginNet.ts";

/*
 * F2.12 / A12: the real transport against a local TLS server whose certificate names only
 * example.test, signed by a throwaway CA passed through `ca`. Run by pluginTransport.test.ts under
 * Bun, and as a plain script under Node (the dev server's runtime): `node test/tlsProbe.ts`.
 */
export async function probeTransport(): Promise<Record<string, unknown>> {
  const dir = mkdtempSync(join(tmpdir(), "rae-tls-"));
  const ssl = (args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: "ignore" });
  ssl(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.pem", "-days", "1", "-subj", "/CN=rae test ca"]);
  ssl(["req", "-newkey", "rsa:2048", "-nodes", "-keyout", "srv.key", "-out", "srv.csr", "-subj", "/CN=example.test"]);
  writeFileSync(join(dir, "ext.cnf"), "subjectAltName=DNS:example.test\n");
  ssl(["x509", "-req", "-in", "srv.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-out", "srv.pem", "-days", "1", "-extfile", "ext.cnf"]);
  const seen: { host?: string; path?: string }[] = [];
  const server = createServer({ key: readFileSync(join(dir, "srv.key")), cert: readFileSync(join(dir, "srv.pem")) }, (req, res) => {
    seen.push({ host: req.headers.host, path: req.url });
    if (req.url === "/redirect") return void res.writeHead(302, { location: "https://example.test/elsewhere", "content-type": "text/plain" }).end();
    if (req.url === "/big") {
      res.writeHead(200, { "content-type": "text/plain" });
      const chunk = Buffer.alloc(64 * 1024, 97);
      let n = 0;
      const pump = () => {
        while (n < 3 * 1024 * 1024) {
          n += chunk.length;
          if (!res.write(chunk)) return void res.once("drain", pump);
        }
        res.end();
      };
      return pump();
    }
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ ok: true }));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const port = (server.address() as AddressInfo).port;
  const ca = readFileSync(join(dir, "ca.pem"));
  const t = realTransport({ ca, port });
  const out: Record<string, unknown> = {};
  const go = (host: string, path: string) => t({ url: new URL(`https://${host}${path}`), host, address: "127.0.0.1", method: "GET", headers: { accept: "application/json" }, signal: new AbortController().signal });
  const text = async (r: Awaited<ReturnType<typeof t>>) => {
    let s = "";
    for await (const c of r.body) s += Buffer.from(c).toString();
    return s;
  };
  const proxy = process.env.HTTPS_PROXY;
  process.env.HTTPS_PROXY = "http://127.0.0.1:1"; // dead: must be ignored
  try {
    const ok = await go("example.test", "/hello");
    out.okStatus = ok.status;
    out.okBody = await text(ok);
    out.hostHeader = seen[0]?.host;
    out.altname = await go("other.test", "/").then(() => "connected", (e) => (e as NodeJS.ErrnoException).code);
    const red = await go("example.test", "/redirect");
    out.redirectStatus = red.status;
    red.cancel();
    out.followed = seen.some((s) => s.path === "/elsewhere");
    const big = await go("example.test", "/big");
    let n = 0;
    for await (const c of big.body) {
      n += c.length;
      if (n > 1024 * 1024) {
        big.cancel();
        break;
      }
    }
    out.bigStopped = n < 1.2 * 1024 * 1024;
  } finally {
    if (proxy === undefined) delete process.env.HTTPS_PROXY;
    else process.env.HTTPS_PROXY = proxy;
    server.closeAllConnections?.();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
  return out;
}

if (import.meta.main) console.log(JSON.stringify(await probeTransport()));
