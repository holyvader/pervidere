import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/*
 * Plugins parity (spec Risk 5), behaviourally: the desktop server (packages/server) and the Vite
 * plugin (`bun run dev`) answer the same /api/plugins requests the same way, gates included.
 */
const repoRoot = join(import.meta.dir, "../../..");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-plugins-parity-")));
const fixtures = join(repoRoot, "packages/fixtures/plugins");
const procs: ChildProcess[] = [];
const urls: Record<"desktop" | "vite", string> = { desktop: "", vite: "" };

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
function waitFor(p: ChildProcess, re: RegExp, ms: number): Promise<string> {
  return new Promise((ok, fail) => {
    let out = "";
    const on = (d: Buffer) => {
      out += d;
      const m = re.exec(out.replace(ANSI, ""));
      if (m) ok(m[1]!);
    };
    p.stdout!.on("data", on);
    p.stderr!.on("data", on);
    setTimeout(() => fail(new Error(`server didn't start: ${out.slice(-500)}`)), ms);
  });
}

beforeAll(async () => {
  const env = { ...process.env, PERVIDERE_PLUGINS_DIR: fixtures };
  const desktop = spawn("bun", [join(repoRoot, "packages/server/src/server.ts"), "--port", "0", "--snapshots", join(tmp, "snap-desktop")], { env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  const port = 5500 + Math.floor(Math.random() * 90);
  const vite = spawn("bunx", ["vite", "--port", String(port), "--strictPort"], { cwd: join(repoRoot, "packages/viewer"), env: { ...env, PERVIDERE_SNAPSHOTS: join(tmp, "snap-vite", "index.json") }, stdio: ["ignore", "pipe", "pipe"], detached: true });
  procs.push(desktop, vite);
  [urls.desktop, urls.vite] = await Promise.all([waitFor(desktop, /PERVIDERE_SERVER_URL=(\S+)/, 20000), waitFor(vite, /Local:\s+(http:\/\/\S+?)\/?\s/, 30000)]);
}, 40000);
afterAll(() => {
  for (const p of procs) {
    try {
      process.kill(-p.pid!, "SIGTERM");
    } catch {
      /* gone */
    }
  }
  rmSync(tmp, { recursive: true, force: true });
});

const both = async (path: string, init?: RequestInit) => {
  const out: Record<string, { status: number; body: Record<string, unknown>; cache: string | null }> = {};
  for (const [name, base] of Object.entries(urls)) {
    const res = await fetch(`${base.replace(/\/$/, "")}${path}`, init);
    out[name] = { status: res.status, cache: res.headers.get("cache-control"), body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
  }
  return out as Record<"desktop" | "vite", { status: number; body: Record<string, unknown>; cache: string | null }>;
};

describe("both servers answer /api/plugins alike", () => {
  test("statuses: list, code, bad id, declarative, method, unknown route, forged origins (F1.6)", async () => {
    const cases: [string, RequestInit | undefined, number][] = [
      ["/api/plugins", undefined, 200],
      ["/api/plugins/", undefined, 200],
      ["/api/plugins/code?id=word-count", undefined, 200],
      ["/api/plugins/code?id=aurora-themes", undefined, 404],
      ["/api/plugins/code?id=..%2Fx", undefined, 400],
      ["/api/plugins/code?id=too-new", undefined, 409],
      ["/api/plugins", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }, 405],
      ["/api/plugins/nope", undefined, 404],
      ["/api/plugins", { headers: { Origin: "null" } }, 403],
      ["/api/plugins/code?id=word-count", { headers: { "Sec-Fetch-Site": "cross-site" } }, 403],
      ["/api/plugins/install", { method: "POST", headers: { "Content-Type": "text/plain" }, body: "{}" }, 415],
      ["/api/plugins/install", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: "../x", files: [] }) }, 400],
      ["/api/plugins/install", { method: "POST", headers: { "Content-Type": "application/json" }, body: "x".repeat(2 * 1024 * 1024 + 10) }, 413],
      ["/api/plugins/remove", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: "nope" }) }, 404],
      ["/api/plugins/remove", { method: "POST", headers: { "Content-Type": "application/json", Origin: "null" }, body: JSON.stringify({ id: "word-count" }) }, 403],
    ];
    for (const [path, init, status] of cases) {
      const r = await both(path, init);
      expect([path, r.desktop.status, r.vite.status]).toEqual([path, status, status]);
    }
  });
  test("v2 routes: fetch, secrets, the fake log, git branch (F0.2, F2.11, F5.4)", async () => {
    const list = await both("/api/plugins");
    const wc = (list.desktop.body.plugins as { id: string; integrity: string }[]).find((p) => p.id === "word-count")!;
    const json = (body: unknown, h: Record<string, string> = {}): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json", ...h }, body: typeof body === "string" ? body : JSON.stringify(body) });
    const cases: [string, RequestInit | undefined, number, string?][] = [
      ["/api/plugins/fake-net/log", undefined, 404],
      ["/api/plugins/fetch", undefined, 405],
      ["/api/plugins/fetch", { method: "POST", headers: { "Content-Type": "text/plain" }, body: "{}" }, 415],
      ["/api/plugins/fetch", json("x".repeat(300 * 1024 + 10)), 413],
      ["/api/plugins/fetch", json({ id: "nope", integrity: "x", url: "https://x.test/" }), 404],
      ["/api/plugins/fetch", json({ id: "word-count", integrity: wc.integrity, url: "https://x.test/" }), 403, "denied"],
      ["/api/plugins/fetch", json({ id: "word-count", integrity: "0".repeat(64), url: "https://x.test/" }), 409, "changed"],
      ["/api/plugins/fetch", json({ id: "word-count" }, { Origin: "null" }), 403],
      ["/api/plugins/fetch", json({ id: "word-count" }, { "Sec-Fetch-Site": "cross-site" }), 403],
      ["/api/plugins/secrets?id=word-count", undefined, 200],
      ["/api/plugins/secrets/set", json({ id: "word-count", integrity: wc.integrity, name: "x", value: "v" }), 400],
      ["/api/plugins/secrets/set", json("x".repeat(9000)), 413],
      ["/api/plugins/secrets/delete", json({ id: "word-count", name: "x" }), 200],
      ["/api/git/branch", undefined, 405],
      ["/api/git/branch", { method: "POST", headers: { "Content-Type": "text/plain" }, body: "{}" }, 415],
      ["/api/git/branch", json({ path: tmp, name: "x" }, { Origin: "null" }), 403],
      ["/api/git/branch", json({ path: tmp, name: "pervidere/x" }), 400],
      ["/api/git/branch-issue", json({ path: tmp, branch: "x" }), 400],
    ];
    for (const [path, init, status, code] of cases) {
      const r = await both(path, init);
      expect([path, r.desktop.status, r.vite.status]).toEqual([path, status, status]);
      if (code) expect([path, r.desktop.body.code, r.vite.body.code]).toEqual([path, code, code]);
      if (path.startsWith("/api/plugins/") && status !== 403) expect([path, r.desktop.cache, r.vite.cache]).toEqual([path, "no-store", "no-store"]);
    }
    const sec = await both("/api/plugins/secrets?id=word-count");
    expect(sec.desktop.body.secrets).toEqual([]);
    expect(sec.vite.body.secrets).toEqual([]);
  });
  test("the same list, not cached", async () => {
    const r = await both("/api/plugins");
    expect(r.desktop.cache).toBe("no-store");
    expect(r.vite.cache).toBe("no-store");
    expect(r.desktop.body.plugins).toEqual(r.vite.body.plugins);
  });
  test("both list the repo's plugins/ as built in (from source), serve their code and refuse to remove them", async () => {
    const r = await both("/api/plugins");
    for (const name of ["desktop", "vite"] as const) {
      const ps = r[name].body.plugins as { id: string; builtin?: boolean; errors: string[] }[];
      expect([name, ps.filter((p) => p.builtin).map((p) => p.id)]).toEqual([name, ["claude", "codex", "gemini", "jira", "linear"]]);
      expect([name, r[name].body.builtinDir]).toEqual([name, join(repoRoot, "plugins")]);
    }
    const code = await both("/api/plugins/code?id=linear");
    expect([code.desktop.status, code.vite.status]).toEqual([200, 200]);
    expect(code.desktop.body.integrity).toBe(code.vite.body.integrity);
    const rm = await both("/api/plugins/remove", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: "linear" }) });
    expect([rm.desktop.status, rm.vite.status]).toEqual([400, 400]);
    expect(rm.desktop.body).toEqual(rm.vite.body);
  });
});
