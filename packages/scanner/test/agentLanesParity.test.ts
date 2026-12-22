import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/*
 * F2.8 / A15 parity, behaviourally: the desktop server (packages/server) and the Vite plugin answer
 * lane requests on POST /api/agent alike (with the fake agent): the 400s, the 409s, the cross-origin 403
 * and the queue's 429.
 */
const repoRoot = join(import.meta.dir, "../../..");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-lanes-parity-")));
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
  mkdirSync(join(project, "src"), { recursive: true });
  const git = (...a: string[]) => execFileSync("git", a, { cwd: project, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
  git("init", "-q", "-b", "main");
  writeFileSync(join(project, "src/a.ts"), "a\n");
  git("add", "-A");
  git("commit", "-qm", "init");
  const env = { ...process.env, PERVIDERE_THREADS_DIR: join(tmp, "threads"), PERVIDERE_FAKE_AGENT: "1" };
  const desktop = spawn("bun", [join(repoRoot, "packages/server/src/server.ts"), "--port", "0", "--snapshots", join(tmp, "snap-desktop")], { env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  // port 0: the system picks a free one (no collision with a dev server or a parallel run); its URL is parsed below
  const vite = spawn("bunx", ["vite", "--port", "0", "--strictPort"], { cwd: join(repoRoot, "packages/viewer"), env: { ...env, PERVIDERE_SNAPSHOTS: join(tmp, "snap-vite", "index.json") }, stdio: ["ignore", "pipe", "pipe"], detached: true });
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

const base = (name: "desktop" | "vite") => urls[name].replace(/\/$/, "");
const post = (name: "desktop" | "vite", body: unknown, headers: Record<string, string> = {}) => fetch(`${base(name)}/api/agent`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
/** A request's status and error (a 200 stream is drained in the background). */
async function answer(res: Response): Promise<{ status: number; error?: string }> {
  if (res.ok) {
    void res.text().catch(() => {});
    return { status: res.status };
  }
  return { status: res.status, error: ((await res.json().catch(() => ({}))) as { error?: string }).error };
}
const stop = (name: "desktop" | "vite") => fetch(`${base(name)}/api/agent/stop`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: project }) });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function cases(name: "desktop" | "vite") {
  const out: { status: number; error?: string }[] = [];
  const ask = { path: project, prompt: "x", mode: "ask" };
  // F2.2
  for (const b of [{ ...ask, lane: "a", mode: "edit" }, { path: project, prompt: "x", scope: ".h/a.md" }, { ...ask, lane: "A b" }, { ...ask, lane: "a", scope: "../x" }, { ...ask, lane: "a", scope: ".git/x" }, { ...ask, lane: "a", scope: "/abs" }]) out.push(await answer(await post(name, b)));
  // F2.3, with lane a running
  out.push(await answer(await post(name, { ...ask, prompt: "[[sleep 8000]]", lane: "a" })));
  await wait(200);
  out.push(await answer(await post(name, { path: project, prompt: "x" })));
  out.push(await answer(await post(name, { ...ask, lane: "a" })));
  out.push(await answer(await post(name, { ...ask, path: join(project, "src"), lane: "b" })));
  // cross-origin: refused before anything else
  out.push(await answer(await post(name, { ...ask, lane: "c" }, { Origin: "http://evil.example" })));
  await stop(name);
  await wait(300);
  return out;
}

describe("both servers answer lane requests alike (F2.8, A15)", () => {
  test("F2.2 / F2.3 statuses and messages, cross-origin 403", async () => {
    const d = await cases("desktop");
    const v = await cases("vite");
    // the 403's wording differs between the servers from before lanes; its status doesn't
    const same = (l: { status: number; error?: string }[]) => l.map((x) => (x.status === 403 ? { status: 403 } : x));
    expect(same(v)).toEqual(same(d));
    expect(d.map((x) => x.status)).toEqual([400, 400, 400, 400, 400, 400, 200, 409, 409, 409, 403]);
    expect(d[7]!.error).toBe("This thread is already working: stop it first");
    expect(d[9]!.error).toContain("Claude is already working in");
  }, 30000);

  test("A15 four concurrent lanes: three streams and one 429, listed with their lanes", async () => {
    for (const name of ["desktop", "vite"] as const) {
      const res = await Promise.all(["a", "b", "c", "d"].map((lane) => post(name, { path: project, prompt: "[[sleep 1500]]", mode: "ask", lane })));
      const got = await Promise.all(res.map(answer));
      expect(got.filter((x) => x.status === 200).length).toBe(3);
      expect(got.filter((x) => x.status === 429)).toEqual([{ status: 429, error: "3 threads are working: wait for one or stop it" }]);
      const status = (await (await fetch(`${base(name)}/api/agent`)).json()) as { running: { lane?: string }[] };
      expect(status.running.length).toBe(3);
      expect(status.running.every((r) => r.lane)).toBe(true);
      await stop(name);
      await wait(300);
    }
  }, 30000);
});
