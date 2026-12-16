/**
 * The Git panel end to end (spec §7.3), on the Git panel's own fixture (scanner/test/gitFixture.ts:
 * merges, an octopus, tags, a gone upstream, PR #12 on an offline "GitHub" origin) built in a temp
 * folder from packages/fixtures/react-app, scanned with --no-merge, and a dev server on PORT (default
 * 5245) with RAE_FAKE_HOST=1 + RAE_FAKE_HOST_FILE (the fake gh / glab) — stopped at the end (its
 * process group). Fails on any console error. KEEP=1 leaves the server and the folder.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/gitLog.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { makeGitFixture } from "../../scanner/test/gitFixture.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5245);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";

// ── Setup: the fixture, its scan, the server ─────────────────────────────────────────────────────
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "rae-gitlog-e2e-")));
const fx = makeGitFixture(join(tmp, "fx"), { template: join(repo, "packages/fixtures/react-app") });
const snapshots = join(tmp, "snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), fx.root, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
  cwd: repo,
  env: { ...process.env, RAE_FAKE_HOST: "1", RAE_FAKE_HOST_FILE: fx.worldFile, RAE_SNAPSHOTS: snapshots },
  detached: true,
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout!.on("data", (d) => (serverLog += d));
server.stderr!.on("data", (d) => (serverLog += d));
const stopServer = () => {
  if (keep) return console.log(`(KEEP=1: server pid ${server.pid} on ${url}, folder ${tmp})`);
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(tmp, { recursive: true, force: true });
};
process.on("exit", stopServer);
for (let i = 0; i < 150; i++) {
  try {
    if ((await fetch(`${url}api/snapshots`)).ok) break;
  } catch {
    /* not yet */
  }
  await Bun.sleep(200);
}

// ── The browser ──────────────────────────────────────────────────────────────────────────────────
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page: Page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
const allowed: RegExp[] = [];
page.on("console", (m) => {
  if (m.type() !== "error") return;
  const i = allowed.findIndex((r) => r.test(m.text()));
  if (i >= 0) allowed.splice(i, 1);
  else errors.push(m.text());
});
const requests: string[] = [];
page.on("request", (r) => requests.push(`${r.method()} ${r.url().replace(url, "/")}`));
let failures = 0;
const fail = (msg: string) => {
  failures++;
  console.error(`✖ ${msg}`);
  process.exitCode = 1;
};
const ok = (msg: string) => console.log(`✓ ${msg}`);
const check = (cond: boolean, msg: string) => (cond ? ok(msg) : fail(msg));
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));
const store = <T,>(read: string) => page.evaluate((r) => new Function("s", `return ${r}`)((window as any).__rae.getState()), read) as Promise<T>;
await page.addInitScript(() => {
  if (!localStorage.getItem("rae.scanMerge")) localStorage.setItem("rae.scanMerge", "false");
});

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__rae?.getState().snapshot, null, { timeout: 30000 });
  check((await store<string>("s.snapshot?.rootDir")) === fx.root, "F0.10 the fixture project is open");
  await shot("open");
  // ── the panel's steps are appended below as the features land ──
} catch (e) {
  fail(`threw: ${(e as Error).stack ?? e}`);
} finally {
  check(errors.length === 0, `no console errors${errors.length ? `: ${errors.slice(0, 5).join(" | ")}` : ""}`);
  await browser.close();
  if (failures) console.error(`\n${failures} failed${process.env.DEBUG ? `\n${serverLog.slice(-3000)}` : ""}`);
  else console.log("\nall passed");
  process.exit(failures ? 1 : 0);
}
