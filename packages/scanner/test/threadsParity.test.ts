import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/*
 * F2.1.h / A23 parity, behaviourally: the desktop server (packages/server) and the Vite plugin
 * (`bun run dev`) answer the same /api/threads requests the same way, a body over the cap included.
 */
const repoRoot = join(import.meta.dir, "../../..");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-parity-")));
const project = join(tmp, "proj");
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
  mkdirSync(project);
  const git = (...a: string[]) => execFileSync("git", a, { cwd: project, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
  git("init", "-q", "-b", "main");
  writeFileSync(join(project, "a.txt"), "a\n");
  git("add", "-A");
  git("commit", "-qm", "init");
  const env = { ...process.env, PERVIDERE_THREADS_DIR: join(tmp, "threads") };
  const desktop = spawn("bun", [join(repoRoot, "packages/server/src/server.ts"), "--port", "0", "--snapshots", join(tmp, "snap-desktop")], { env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  const port = 5400 + Math.floor(Math.random() * 90);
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
  const out: Record<string, { status: number; body: Record<string, unknown> }> = {};
  for (const [name, base] of Object.entries(urls)) {
    const res = await fetch(`${base.replace(/\/$/, "")}${path}`, init);
    out[name] = { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
  }
  return out as Record<"desktop" | "vite", { status: number; body: Record<string, unknown> }>;
};
const json = (body: unknown, type = "application/json"): RequestInit => ({ method: "POST", headers: { "Content-Type": type }, body: typeof body === "string" ? body : JSON.stringify(body) });

describe("both servers answer /api/threads alike (F2.1.h)", () => {
  test("list, trailing slash, method, content type, bad id, unknown route", async () => {
    const q = `?path=${encodeURIComponent(project)}`;
    const cases: [string, RequestInit | undefined, number][] = [
      [`/api/threads${q}`, undefined, 200],
      [`/api/threads/${q}`, undefined, 200],
      [`/api/threads${q}`, { method: "PUT" }, 405],
      ["/api/threads", json({ path: project, title: "x" }, "text/plain"), 415],
      ["/api/threads/finish", json({ path: project, id: "../x", action: "discard" }), 400],
      ["/api/threads/finish", json({ path: project, id: "abcd1234", action: "explode" }), 400],
      ["/api/threads/finish", json({ path: project, id: "abcd1234", action: "discard" }), 404],
      // area 4's screenshot route is not in this PR (S4)
      ["/api/threads/attachment", json({ path: project, id: "main", png: "" }), 404],
    ];
    for (const [path, init, status] of cases) {
      const r = await both(path, init);
      expect([path, r.desktop.status]).toEqual([path, status]);
      expect([path, r.vite.status]).toEqual([path, status]);
      expect(Object.keys(r.vite.body).sort()).toEqual(Object.keys(r.desktop.body).sort());
    }
    const list = await both(`/api/threads${q}`);
    expect((list.vite.body.threads as { id: string }[]).map((t) => t.id)).toEqual(["main"]);
    expect(list.vite.body).toEqual(list.desktop.body);
  }, 20000);

  test("A23 a body over the cap answers 413 in both, and nothing is created", async () => {
    const big = json({ path: project, title: "x", isolated: false, pad: "a".repeat(200 * 1024) });
    const r = await both("/api/threads", big);
    expect(r.desktop.status).toBe(413);
    expect(r.vite.status).toBe(413);
    const list = await both(`/api/threads?path=${encodeURIComponent(project)}`);
    expect((list.desktop.body.threads as unknown[]).length).toBe(1);
  }, 20000);

  test("F1.12 the fork routes answer alike: unknown project 400, lists, bad bodies, finish 404, the cap 413, a cross-site Origin 403", async () => {
    const q = `?path=${encodeURIComponent(project)}`;
    const cases: [string, RequestInit | undefined, number][] = [
      ["/api/threads/fork", json({ path: project, group: "build", lanes: [{ lane: "dev-a" }] }), 400],
      ["/api/threads/fork", json({ path: project, group: "build", lanes: [{ lane: "../x" }] }), 400],
      ["/api/threads/fork", json({ path: project, group: "build", lanes: [] }, "text/plain"), 415],
      [`/api/threads/forks${q}`, undefined, 200],
      ["/api/threads/forks", json({}), 405],
      ["/api/threads/fork/finish", json({ path: project, id: "abcd1234", action: "merge" }), 404],
      ["/api/threads/fork/finish", json({ path: project, id: "abcd1234", action: "explode" }), 400],
      ["/api/threads/fork", json({ path: project, group: "g", lanes: [{ lane: "a" }], pad: "a".repeat(200 * 1024) }), 413],
      ["/api/threads/fork", { ...json({ path: project, group: "g", lanes: [{ lane: "a" }] }), headers: { "Content-Type": "application/json", Origin: "https://evil.example" } }, 403],
    ];
    for (const [path, init, status] of cases) {
      const r = await both(path, init);
      expect([path, r.desktop.status]).toEqual([path, status]);
      expect([path, r.vite.status]).toEqual([path, status]);
    }
    const list = await both(`/api/threads/forks${q}`);
    expect(list.vite.body).toEqual({ forks: [] });
    expect(list.vite.body).toEqual(list.desktop.body);
  }, 20000);
});
