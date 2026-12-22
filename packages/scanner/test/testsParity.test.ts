import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type ChildProcess, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/*
 * A15 parity, behaviourally: the desktop server (packages/server) and the Vite plugin answer the same
 * /api/tests requests the same way: every gate, a body over the cap, a fake run and its events.
 */
const repoRoot = join(import.meta.dir, "../../..");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-tests-parity-")));
const projects = { desktop: join(tmp, "proj-d"), vite: join(tmp, "proj-v") };
const procs: ChildProcess[] = [];
const urls: Record<"desktop" | "vite", string> = { desktop: "", vite: "" };
/** A project the app had open whose folder is gone: reading its tests throws (the 500 row). */
const gone = join(tmp, "gone");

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
  for (const [name, dir] of Object.entries(projects)) {
    cpSync(join(repoRoot, "packages/fixtures/tests-app"), dir, { recursive: true });
    symlinkSync("/etc", join(dir, "packages/shop/src/out"));
    const snaps = join(tmp, `snap-${name}`);
    mkdirSync(snaps);
    writeFileSync(join(snaps, "index.json"), JSON.stringify([{ kind: "full", rootDir: dir, file: "x.json", project: "tests-app" }, { kind: "full", rootDir: gone, file: "y.json", project: "gone" }]));
  }
  const env = { ...process.env, PERVIDERE_FAKE_TESTS: "1", PERVIDERE_THREADS_DIR: join(tmp, "threads"), PERVIDERE_TESTS_WATCH_QUIET_MS: "50" };
  const desktop = spawn("bun", [join(repoRoot, "packages/server/src/server.ts"), "--port", "0", "--snapshots", join(tmp, "snap-desktop")], { env, stdio: ["pipe", "pipe", "pipe"], detached: true });
  const port = 5500 + Math.floor(Math.random() * 90);
  const vite = spawn("bunx", ["vite", "--port", String(port), "--strictPort"], { cwd: join(repoRoot, "packages/viewer"), env: { ...env, PERVIDERE_SNAPSHOTS: join(tmp, "snap-vite") }, stdio: ["ignore", "pipe", "pipe"], detached: true });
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

type Name = "desktop" | "vite";
const call = async (name: Name, path: string, init?: RequestInit) => {
  const res = await fetch(`${urls[name].replace(/\/$/, "")}${path.replaceAll("$P", encodeURIComponent(projects[name]))}`, init && typeof init.body === "string" ? { ...init, body: init.body.replaceAll("$P", projects[name]) } : init);
  const text = await res.text();
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text);
  } catch {
    body = { text };
  }
  return { status: res.status, body };
};
const json = (body: unknown, type = "application/json"): RequestInit => ({ method: "POST", headers: { "Content-Type": type }, body: JSON.stringify(body) });

describe("both servers answer /api/tests alike (A15)", () => {
  test("every gate", async () => {
    const cases: [string, RequestInit | undefined, number][] = [
      ["/api/tests?path=$P", undefined, 200],
      ["/api/tests/?path=$P", undefined, 200],
      ["/api/tests/state?path=$P", undefined, 200],
      ["/api/tests?path=$P", { method: "PUT" }, 405],
      ["/api/tests/run", { method: "GET" }, 405],
      ["/api/tests/run", json({ path: "$P" }, "text/plain"), 415],
      ["/api/tests/run", json({ path: "$P", scope: { package: "packages/shop" }, pad: "a".repeat(70 * 1024) }), 413],
      [`/api/tests?path=${encodeURIComponent(tmp)}`, undefined, 403],
      ["/api/tests/run", json({ path: "/", scope: { package: "" } }), 403],
      ["/api/tests/run", json({ path: "$P", scope: { package: "packages/shop", files: ["../x.test.ts"] } }), 400],
      ["/api/tests/run", json({ path: "$P", scope: { package: "packages/shop", files: ["/etc/passwd"] } }), 400],
      ["/api/tests/run", json({ path: "$P", scope: { package: "packages/shop", files: ["packages/shop/src/price.ts"] } }), 400],
      ["/api/tests/run", json({ path: "$P", scope: { package: "packages/shop", tests: Array(201).fill("x") } }), 400],
      ["/api/tests/run", json({ path: "$P", scope: { package: "packages/vt" }, mode: "coverage" }), 400],
      ["/api/tests/nope", json({ path: "$P" }), 404],
      // run-changed (F17 AC 7): the same gates on both servers
      ["/api/tests/run-changed", { method: "GET" }, 405],
      ["/api/tests/run-changed", json({ path: "$P", files: ["../x.ts"] }), 400],
      ["/api/tests/run-changed", json({ path: "$P", files: ["packages/shop/src/lonely.ts"] }), 400],
      ["/api/tests/run-changed", json({ path: "/", files: ["a.ts"] }), 403],
      // coverage routes (F11 AC 8, A37)
      ["/api/tests/coverage/snapshots?path=$P", undefined, 200],
      [`/api/tests/coverage/snapshots?path=${encodeURIComponent(tmp)}`, undefined, 403],
      ["/api/tests/coverage?path=$P&file=packages%2Fshop%2Fsrc%2Fprice.ts", undefined, 404],
      ["/api/tests/coverage?path=$P&file=..%2Fx.ts", undefined, 400],
      ["/api/tests/coverage?path=$P&file=%2Fetc%2Fpasswd", undefined, 400],
      ["/api/tests/coverage/summary?path=$P&snapshot=..%2Fx", undefined, 400],
      ["/api/tests/coverage/summary?path=$P&snapshot=cov-not-this-root", undefined, 400],
      ["/api/tests/coverage/files", json({ path: "$P", files: Array(201).fill("a.ts") }), 400],
      ["/api/tests/coverage/files", json({ path: "$P", files: ["packages/shop/src/price.ts"] }), 200],
      ["/api/tests/coverage/files", json({ path: "$P", files: ["packages/shop/src/price.ts"], raw: 1 }), 400],
      ["/api/tests/coverage/files", json({ path: "$P", files: ["packages/shop/src/price.ts"], raw: true }), 200],
      ["/api/tests/coverage/pin", json({ path: "$P", snapshot: "cov-nope-12345", name: "x" }), 400],
      ["/api/tests/coverage/delete", { method: "GET" }, 405],
      ["/api/tests/coverage/snapshots", json({ path: "$P" }), 405],
      // watch mode's stream (spec test-watch F1 AC 1.5, 1.7): the same gates on both servers
      ["/api/tests/watch", undefined, 400],
      [`/api/tests/watch?path=${encodeURIComponent(join(tmp, "nope"))}`, undefined, 400],
      [`/api/tests/watch?path=${encodeURIComponent(tmp)}`, undefined, 403],
      ["/api/tests/watch?path=$P", json({ path: "$P" }), 405],
      ["/api/tests/run-changed", json({ path: "$P", files: ["packages/watch/src/watch-me.ts"], trigger: "manual" }), 400],
    ];
    for (const [path, init, status] of cases) {
      const d = await call("desktop", path, init);
      const v = await call("vite", path, init);
      expect([path, d.status]).toEqual([path, status]);
      expect([path, v.status]).toEqual([path, status]);
      if (status !== 200) expect([path, v.body]).toEqual([path, d.body]);
    }
    const events = await Promise.all((["desktop", "vite"] as const).map((n) => call(n, "/api/tests/events?id=trun-nope&from=0")));
    for (const e of events) expect(e.body).toEqual({ type: "missing" });
  }, 30000);

  test("trust, a symlink out, the gate order before the body cap, an exception (code review S10, S11, S3)", async () => {
    const big = "a".repeat(70 * 1024);
    const raw = (method: string, type: string, headers: Record<string, string> = {}): RequestInit => ({ method, headers: { "Content-Type": type, ...headers }, body: big });
    const cases: [string, RequestInit | undefined, number, boolean][] = [
      // spec AC 9 (S10): an untrusted origin, a cross-site fetch, a symlink inside the root that points out
      ["/api/tests?path=$P", { headers: { Origin: "http://evil.example" } }, 403, false],
      ["/api/tests?path=$P", { headers: { "sec-fetch-site": "cross-site" } }, 403, false],
      ["/api/tests/run", json({ path: "$P", scope: { package: "packages/shop", files: ["packages/shop/src/out/passwd"] } }), 400, true],
      // A15 order (S11): 405, then 415, then 413
      ["/api/tests/state", raw("POST", "application/json"), 405, true],
      ["/api/tests/run", raw("POST", "text/plain"), 415, true],
      ["/api/tests/nope", raw("POST", "application/json"), 404, true],
      ["/api/tests/run", raw("POST", "application/json"), 413, false],
      // S3: an exception answers 500 on both (the Vite route is guarded)
      [`/api/tests?path=${encodeURIComponent(gone)}`, undefined, 500, true],
    ];
    for (const [path, init, status, sameBody] of cases) {
      const d = await call("desktop", path, init);
      const v = await call("vite", path, init);
      expect([path, d.status]).toEqual([path, status]);
      expect([path, v.status]).toEqual([path, status]);
      if (sameBody) expect([path, v.body]).toEqual([path, d.body]);
    }
  }, 30000);

  test("a run and its events, the same in both", async () => {
    const out: Record<string, string[]> = {};
    for (const name of ["desktop", "vite"] as const) {
      const r = await call(name, "/api/tests/run", json({ path: "$P", scope: { package: "packages/shop", files: ["packages/shop/src/price.test.ts"] }, mode: "run" }));
      expect(r.status).toBe(200);
      const ev = await call(name, `/api/tests/events?id=${r.body.id}&from=0`);
      const lines = String(ev.body.text ?? JSON.stringify(ev.body)).trim().split("\n").map((l) => JSON.parse(l));
      out[name] = lines.filter((l) => l.type === "test").map((l) => `${l.result.status} ${l.result.titles.join(" > ")}`);
      expect(lines.at(-1)).toMatchObject({ type: "exit", run: { status: "failed" } });
    }
    expect(out.desktop!.length).toBe(7);
    expect(out.vite).toEqual(out.desktop);
  }, 30000);

  test("a coverage run: the same snapshot numbers and file data in both, kept in each server's data folder", async () => {
    const got: Record<string, unknown> = {};
    for (const name of ["desktop", "vite"] as const) {
      const r = await call(name, "/api/tests/run", json({ path: "$P", scope: { package: "packages/shop", files: ["packages/shop/src/price.test.ts"] }, mode: "coverage" }));
      expect(r.status).toBe(200);
      const ev = await call(name, `/api/tests/events?id=${r.body.id}&from=0`);
      const lines = String(ev.body.text ?? JSON.stringify(ev.body)).trim().split("\n").map((l) => JSON.parse(l));
      const cov = lines.find((l) => l.type === "coverage");
      expect(cov?.snapshot.scope.label).toBe("from price.test.ts");
      const fc = await call(name, "/api/tests/coverage?path=$P&file=packages%2Fshop%2Fsrc%2Fprice.ts");
      expect(fc.status).toBe(200);
      const pin = await call(name, "/api/tests/coverage/pin", json({ path: "$P", snapshot: cov.snapshot.id, name: "x".repeat(41) }));
      expect(pin.status).toBe(400);
      got[name] = { total: cov.snapshot.total, files: cov.snapshot.files, s: (fc.body.data as { s: unknown }).s, stale: fc.body.stale };
    }
    expect(got.vite).toEqual(got.desktop);
    expect(got.desktop).toMatchObject({ files: 1, stale: false, total: { statements: { total: 10, covered: 6 } } });
  }, 30000);

  test("watch mode: a saved test file comes as one `changed` line, the same in both (spec test-watch F1 AC 1.3, 1.7)", async () => {
    const got: Record<string, unknown[]> = {};
    for (const name of ["desktop", "vite"] as const) {
      const ctl = new AbortController();
      const res = await fetch(`${urls[name].replace(/\/$/, "")}/api/tests/watch?path=${encodeURIComponent(projects[name])}`, { signal: ctl.signal });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("application/x-ndjson");
      const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "";
      const lines: { type: string; files?: string[]; path?: string }[] = [];
      const until = async (pred: () => boolean) => {
        const end = Date.now() + 8000;
        while (!pred() && Date.now() < end) {
          const r = await Promise.race([reader.read(), new Promise<{ done: true; value?: undefined }>((ok) => setTimeout(() => ok({ done: true }), end - Date.now()))]);
          if (r.value) buf += r.value;
          let nl: number;
          while ((nl = buf.indexOf("\n")) >= 0) {
            lines.push(JSON.parse(buf.slice(0, nl)));
            buf = buf.slice(nl + 1);
          }
          if (r.done) break;
        }
      };
      await until(() => lines.some((l) => l.type === "watching"));
      // (the per-folder watchers take a moment to be in place)
      await new Promise((ok) => setTimeout(ok, 300));
      const f = join(projects[name], "packages/watch/src/watch-me.test.ts");
      for (let i = 0; i < 5; i++) writeFileSync(f, `// ${i}\n` + `import { it } from "vitest";\nit("watch slow [slow:1500]", () => {});\n`);
      await until(() => lines.some((l) => l.type === "changed"));
      ctl.abort();
      got[name] = lines.filter((l) => l.type !== "ping").map((l) => (l.type === "watching" ? { type: "watching" } : l));
    }
    expect(got.desktop).toEqual([{ type: "watching" }, { type: "changed", files: ["packages/watch/src/watch-me.test.ts"] }]);
    expect(got.vite).toEqual(got.desktop);
  }, 30000);
});

describe("both servers answer /api/contracts alike", () => {
  test("every gate, a read, a first contract", async () => {
    const cases: [string, RequestInit | undefined, number][] = [
      ["/api/contracts?path=$P", undefined, 200],
      ["/api/contracts/?path=$P", undefined, 200],
      ["/api/contracts?path=$P", { method: "PUT" }, 405],
      ["/api/contracts/known", { method: "GET" }, 405],
      ["/api/contracts/nope", json({ path: "$P" }), 404],
      ["/api/contracts/known", json({ path: "$P" }, "text/plain"), 415],
      ["/api/contracts/known", json({ path: "$P", pad: "a".repeat(20 * 1024) }), 413],
      [`/api/contracts?path=${encodeURIComponent(tmp)}`, undefined, 403],
      ["/api/contracts/create", json({ path: "/", dir: "" }), 403],
      ["/api/contracts/create", json({ path: "$P", dir: "../x" }), 400],
      ["/api/contracts/create", json({ path: "$P", dir: "packages/shop/src/out" }), 400],
      [`/api/contracts?path=${encodeURIComponent(gone)}`, undefined, 500],
      ["/api/contracts/create", json({ path: "$P", dir: "packages/shop" }), 200],
    ];
    for (const [path, init, status] of cases) {
      const [d, v] = await Promise.all([call("desktop", path, init), call("vite", path, init)]);
      expect([path, init?.method, d.status, v.status]).toEqual([path, init?.method, status, status]);
      if (status !== 200) expect(d.body.error).toEqual(v.body.error);
    }
    const [d, v] = await Promise.all([call("desktop", "/api/contracts?path=$P"), call("vite", "/api/contracts?path=$P")]);
    expect(d.body.folders).toMatchObject([{ dir: "packages/shop", files: [{ file: "packages/shop/.contracts/contract.md", title: "Shop", lines: [] }] }]);
    expect(d.body.folders).toEqual(v.body.folders);
  });
});
