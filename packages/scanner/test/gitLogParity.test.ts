import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeGitFixture } from "./gitFixture.ts";

/*
 * Git panel parity (spec F1.15, R2; review A15, A17): the desktop server (packages/server) and the
 * Vite plugin (`bun run dev`) answer the Git panel's routes the same way — valid and hostile
 * requests, the gates, no-store — and a pair started with PERVIDERE_FAKE_NO_GIT=1 says git is missing.
 */
const repoRoot = join(import.meta.dir, "../../..");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-gitlog-parity-")));
const fx = makeGitFixture(join(tmp, "fx"), { bulk: false });
const S = fx.shas;
const procs: ChildProcess[] = [];
type Name = "desktop" | "vite" | "desktopNoGit" | "viteNoGit";
const urls: Record<Name, string> = { desktop: "", vite: "", desktopNoGit: "", viteNoGit: "" };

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

function start(extra: Record<string, string>, tag: string): [Promise<string>, Promise<string>] {
  const env = { ...process.env, PERVIDERE_FAKE_HOST: "1", PERVIDERE_FAKE_HOST_FILE: fx.worldFile, ...extra };
  const desktop = spawn("bun", [join(repoRoot, "packages/server/src/server.ts"), "--port", "0", "--snapshots", join(tmp, `snap-desktop-${tag}`)], { env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  const port = 5600 + Math.floor(Math.random() * 300);
  const vite = spawn("bunx", ["vite", "--port", String(port), "--strictPort"], { cwd: join(repoRoot, "packages/viewer"), env: { ...env, PERVIDERE_SNAPSHOTS: join(tmp, `snap-vite-${tag}`, "index.json") }, stdio: ["ignore", "pipe", "pipe"], detached: true });
  procs.push(desktop, vite);
  return [waitFor(desktop, /PERVIDERE_SERVER_URL=(\S+)/, 30000), waitFor(vite, /Local:\s+(http:\/\/\S+?)\/?\s/, 40000)];
}

/*
 * Shared setup (test report m9): the servers start and answer a first request of each kind here, in
 * the hook's 120 s, not inside the first test's 5 s. A cold Vite (no dependency cache, a machine busy
 * with other test files) spends seconds on its first requests; a test timing out made bun kill the
 * spawned servers ("killed N dangling processes"), and every later test failed with ECONNREFUSED.
 * Each test has its own realistic timeout too (TEST_MS).
 */
const TEST_MS = 30_000;
beforeAll(async () => {
  const a = start({}, "a");
  const b = start({ PERVIDERE_FAKE_NO_GIT: "1" }, "b");
  [urls.desktop, urls.vite, urls.desktopNoGit, urls.viteNoGit] = await Promise.all([...a, ...b]);
  const P0 = `path=${encodeURIComponent(fx.root)}`;
  await Promise.all(
    (Object.keys(urls) as Name[]).map(async (name) => {
      for (const path of [`/api/git/refs?${P0}`, `/api/git/log?${P0}&limit=1`, `/api/git/switch-check?${P0}&branch=main`]) await fetch(`${urls[name].replace(/\/$/, "")}${path}`).then((r) => r.arrayBuffer());
    }),
  );
}, 120_000);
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

type Res = { status: number; body: Record<string, unknown>; cache: string | null };
async function both(path: string, init?: RequestInit, pair: [Name, Name] = ["desktop", "vite"]): Promise<[Res, Res]> {
  const out: Res[] = [];
  for (const name of pair) {
    const res = await fetch(`${urls[name].replace(/\/$/, "")}${path}`, init);
    out.push({ status: res.status, cache: res.headers.get("cache-control"), body: (await res.json().catch(() => ({}))) as Record<string, unknown> });
  }
  return out as [Res, Res];
}
const P = `path=${encodeURIComponent(fx.root)}`;

describe("both servers answer the Git panel's routes alike", () => {
  test("F1.15 a table of valid and hostile requests: same status, same body, no-store", async () => {
    const cases: [string, number][] = [
      [`/api/git/refs?${P}`, 200],
      [`/api/git/log?${P}&limit=7`, 200],
      [`/api/git/log?${P}&limit=5&skip=5`, 200],
      [`/api/git/log?${P}&ref=refs/heads/feat/login`, 200],
      [`/api/git/log?${P}&author=bob&grep=login`, 200],
      [`/api/git/log?${P}&file=src/new-name.ts&follow=1`, 200],
      [`/api/git/log?${P}&since=2026-01-03&until=2026-01-05`, 200],
      [`/api/git/commit?${P}&sha=${S.M1}`, 200],
      [`/api/git/commit?${P}&sha=${S.A}`, 200],
      [`/api/git/resolve?${P}&q=${S.D!.slice(0, 7)}`, 200],
      [`/api/git/resolve?${P}&q=v1.0`, 200],
      [`/api/git/resolve?${P}&q=${encodeURIComponent("; rm -rf /")}`, 200],
      [`/api/git/locate?${P}&sha=${S.D}`, 200],
      [`/api/git/branch-flow?${P}&ref=refs/heads/feat/login`, 200],
      [`/api/git/commit-requests?${P}&sha=${S.D}`, 200],
      [`/api/git/commit-requests?${P}&sha=${S.T}`, 200],
      [`/api/git/log`, 400],
      [`/api/git/log?${P}&ref=--output=/tmp/x`, 400],
      [`/api/git/log?${P}&ref=main..x`, 400],
      [`/api/git/log?${P}&limit=0`, 400],
      [`/api/git/log?${P}&skip=-1`, 400],
      [`/api/git/log?${P}&file=/etc/passwd`, 400],
      [`/api/git/log?${P}&file=../../outside`, 400],
      [`/api/git/log?${P}&file=a%0Ab`, 400],
      [`/api/git/commit?${P}&sha=--all`, 400],
      [`/api/git/commit?${P}&sha=${S.M1}&against=main`, 400],
      [`/api/git/locate?${P}&sha=g123`, 400],
      [`/api/git/branch-flow?${P}&ref=main`, 400],
      [`/api/git/commit-requests?${P}&sha=--help`, 400],
      [`/api/git/commit-requests?${P}&sha=HEAD`, 400],
    ];
    for (const [path, status] of cases) {
      const [d, v] = await both(path);
      expect([path, d.status, v.status]).toEqual([path, status, status]);
      expect([path, d.body]).toEqual([path, v.body]);
      expect([path, d.cache, v.cache]).toEqual([path, "no-store", "no-store"]);
    }
  }, TEST_MS);
  test("A17 the reads refuse cross-site requests and foreign origins on both servers", async () => {
    for (const sub of ["log", "refs", "commit", "resolve", "locate", "branch-flow", "commit-requests", "switch-check", "branch-at", "switch", "init", "provider", "tools"]) {
      for (const h of [{ "Sec-Fetch-Site": "cross-site" }, { Origin: "https://evil.example" }] as Record<string, string>[]) {
        const [d, v] = await both(`/api/git/${sub}?${P}&sha=${S.D}&q=main&ref=HEAD`, { headers: h });
        expect([sub, d.status, v.status]).toEqual([sub, 403, 403]);
      }
    }
  }, TEST_MS);
  test("F9.10 /commit-requests: ok and unauthed answer alike", async () => {
    const [d, v] = await both(`/api/git/commit-requests?${P}&sha=${S.D}`);
    expect((d.body.requests as { number: number }[]).map((r) => r.number)).toEqual([7]);
    expect(d.body).toEqual(v.body);
    const was = readFileSync(fx.worldFile, "utf8");
    writeFileSync(fx.worldFile, JSON.stringify({ ...JSON.parse(was), gh: "unauthed" }));
    try {
      const [d2, v2] = await both(`/api/git/commit-requests?${P}&sha=${S.C}`);
      expect([d2.status, v2.status]).toEqual([200, 200]);
      expect(d2.body.requests).toEqual([]);
      expect(d2.body).toEqual(v2.body);
    } finally {
      writeFileSync(fx.worldFile, was);
    }
  }, TEST_MS);
  test("F11.8 the writes' gates and /switch-check answer alike (405 / 415 / 413, a path the app hasn't read)", async () => {
    const json = (body: string, type = "application/json"): RequestInit => ({ method: "POST", headers: { "content-type": type }, body });
    const cases: [string, RequestInit | undefined, number][] = [
      [`/api/git/switch-check?${P}&branch=feat/login`, undefined, 200],
      [`/api/git/switch-check?${P}&branch=--force`, undefined, 400],
      [`/api/git/switch-check?${P}`, undefined, 400],
      ["/api/git/switch-check", json("{}"), 405],
    ];
    for (const sub of ["branch-at", "switch", "init"]) {
      cases.push(
        [`/api/git/${sub}`, undefined, 405],
        [`/api/git/${sub}`, json(JSON.stringify({ path: fx.root }), "text/plain"), 415],
        [`/api/git/${sub}`, json(JSON.stringify({ path: fx.root, name: "x".repeat(5000) })), 413],
        [`/api/git/${sub}`, json("not json"), 400],
        // the fixture isn't one of the servers' read projects: refused before git runs
        [`/api/git/${sub}`, json(JSON.stringify({ path: fx.root, name: "try/x", branch: "feat/login", sha: S.D })), 400],
      );
    }
    for (const [path, init, status] of cases) {
      const [d, v] = await both(path, init);
      expect([path, init?.method, d.status, v.status]).toEqual([path, init?.method, status, status]);
      if (status !== 413) expect([path, d.body]).toEqual([path, v.body]);
      expect([path, d.cache, v.cache]).toEqual([path, "no-store", "no-store"]);
    }
    const [d] = await both(`/api/git/switch-check?${P}&branch=feat/login`);
    expect(d.body).toMatchObject({ dirty: [], clobber: [] });
    expect(d.body.files).toBeGreaterThan(0);
  }, TEST_MS);
  test("self-hosted (Bart, 2026-12-16): /tools alike; POST /provider's gates, values and remote names alike", async () => {
    const [t1, t2] = await both(`/api/git/tools?${P}`);
    expect([t1.status, t2.status]).toEqual([200, 200]);
    expect(t1.body).toEqual(t2.body);
    expect(t1.body).toMatchObject({ host: "github.com", provider: "github", providerFrom: "url", remote: "origin" });
    const json = (body: string, type = "application/json"): RequestInit => ({ method: "POST", headers: { "content-type": type }, body });
    const ok = { path: fx.root, remote: "origin", provider: "gitlab" };
    const cases: [RequestInit | undefined, number][] = [
      [undefined, 405],
      [json(JSON.stringify(ok), "text/plain"), 415],
      [json(JSON.stringify({ ...ok, pad: "x".repeat(5000) })), 413],
      [json("not json"), 400],
      [json(JSON.stringify({ ...ok, provider: "bitbucket" })), 400],
      [json(JSON.stringify({ ...ok, provider: "GitLab" })), 400],
      [json(JSON.stringify({ ...ok, remote: "--add" })), 400],
      [json(JSON.stringify({ ...ok, remote: "a..b" })), 400],
      [json(JSON.stringify({ ...ok, remote: "a/b" })), 400],
      // the fixture isn't one of the servers' read projects: refused before git runs
      [json(JSON.stringify(ok)), 400],
    ];
    for (const [init, status] of cases) {
      const [d, v] = await both("/api/git/provider", init);
      expect([init?.body, d.status, v.status]).toEqual([init?.body, status, status]);
      if (status !== 413) expect([init?.body, d.body]).toEqual([init?.body, v.body]);
      expect([d.cache, v.cache]).toEqual(["no-store", "no-store"]);
    }
    const [d] = await both("/api/git/provider", json(JSON.stringify(ok)));
    expect(String(d.body.error)).toContain("Not a project the app has read");
  }, TEST_MS);
  test("review #3 no commit yet (a fresh git init): /status lists every file as new, alike on both servers", async () => {
    const fresh = join(tmp, "unborn");
    mkdirSync(join(fresh, "src"), { recursive: true });
    writeFileSync(join(fresh, "src", "App.tsx"), "export const App = 1;\n");
    execFileSync("git", ["-c", "init.defaultBranch=main", "init", "-q"], { cwd: fresh });
    const q = `path=${encodeURIComponent(fresh)}`;
    const [d, v] = await both(`/api/git/status?${q}`);
    expect([d.status, v.status]).toEqual([200, 200]);
    expect(d.body).toEqual(v.body);
    expect(d.body.compared).toEqual({ ref: "HEAD", sha: "4b825dc642cb6eb9a060e54bf8d69288fbee4904", unborn: true });
    expect(d.body.files).toEqual([{ path: "src/App.tsx", status: "untracked", additions: 1, deletions: 0 }]);
    const [db, vb] = await both(`/api/git/status?${q}&against=base`);
    expect(db.body).toEqual(vb.body);
    expect(String(db.body.error)).toContain("no commit yet");
  }, TEST_MS);
  test("A15 a pair started with PERVIDERE_FAKE_NO_GIT=1 says git is missing", async () => {
    const [d, v] = await both(`/api/git/refs?${P}`, undefined, ["desktopNoGit", "viteNoGit"]);
    expect([d.status, v.status]).toEqual([200, 200]);
    expect(d.body).toEqual(v.body);
    expect(String(d.body.error)).toContain("git isn't installed");
    expect(d.body.repo).toBeNull();
  }, TEST_MS);
});
