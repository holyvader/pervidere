/**
 * What you set is there again at the app's next start (contract IDE-150): the desktop app's server
 * listens on a new port each launch, so the page starts with an empty localStorage and takes the
 * server's copy before anything reads a setting. And a built-in plugin whose files an update changed
 * goes on (IDE-151).
 *
 *   PW_CHROMIUM_PATH=… bun packages/viewer/e2e/settingsKept.ts   (VDIST=<dir> reuses a viewer build)
 *
 * The built viewer on the server from source, started twice on the same data.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { fixtureLogin, waitFor } from "../../scanner/test/localSession.ts";
import { integrityOf } from "../../scanner/src/plugins.ts";
import { consentHosts } from "../src/lib/pluginRules.ts";

const repo = resolve(import.meta.dir, "../../..");
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-settings-kept-")));
let failures = 0;
const check = (cond: unknown, msg: string) => {
  if (!cond) failures++;
  console.log(`${cond ? "✓" : "✖"} ${msg}`);
};
async function until(fn: () => Promise<boolean>, ms = 10_000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(100)) if (await fn().catch(() => false)) return true;
  return false;
}

const project = join(tmp, "app");
cpSync(join(repo, "packages/fixtures/react-app"), project, { recursive: true });
const snapshots = join(tmp, "store", "snapshots");
mkdirSync(snapshots, { recursive: true });
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), project, "--no-types", "--out", snapshots], { cwd: repo, stdio: "ignore" });
const builtin = join(tmp, "builtin-plugins");
cpSync(join(repo, "plugins"), builtin, { recursive: true });
let vdist = process.env.VDIST;
if (!vdist) {
  vdist = join(tmp, "vdist");
  execFileSync(join(repo, "packages/viewer/node_modules/.bin/vite"), ["build", "--outDir", vdist, "--emptyOutDir"], { cwd: join(repo, "packages/viewer"), stdio: "ignore" });
}

// as the app left it when it was last closed: Jira and Codex on, a side panel's width
const file = join(tmp, "store", "viewer-storage.json");
const jira = JSON.parse(readFileSync(join(builtin, "jira/plugin.json"), "utf8"));
const consents = { jira: { on: true, integrity: integrityOf(join(builtin, "jira")), permissions: jira.permissions, hosts: consentHosts(jira) }, codex: { on: true, integrity: "x", permissions: [] } };
const seed = { "pervidere.plugins": JSON.stringify(consents), "pervidere.sidebarWidth": "431", "pervidere.introSeen": "true" };
writeFileSync(file, JSON.stringify(seed));
type Consents = Record<string, { on: boolean; integrity: string }>;
const kept = () => JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
const keptPlugins = () => JSON.parse(kept()["pervidere.plugins"]!) as Consents;

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH || undefined });
/** One launch of the app: its own port and an empty browser profile. */
async function launch(what: string) {
  const server: ChildProcess = spawn("bun", [join(repo, "packages/server/src/server.ts"), "--port", "0", "--snapshots", snapshots, "--static", vdist!, "--builtin-plugins", builtin], { cwd: repo, env: { ...process.env, PERVIDERE_FAKE_AGENT: "1" }, stdio: ["pipe", "pipe", "pipe"] });
  try {
    const url = await waitFor(server, /PERVIDERE_SERVER_URL=(\S+)/, 30_000, project);
    const context = await browser.newContext({ httpCredentials: fixtureLogin(url), viewport: { width: 1600, height: 1000 } });
    const page = await context.newPage();
    await page.goto(url);
    check(await until(async () => (await page.getByLabel(/Jira/).count()) > 0), `${what}: Jira is on`);
    check(await until(async () => (await page.locator('iframe[data-pv-plugin="jira"]').count()) === 1), `${what}: Jira's code runs, with no review asked`);
    check(await until(() => page.evaluate(() => [...document.querySelectorAll("#root *")].some((e) => Math.abs(e.getBoundingClientRect().width - 431) < 2)), 3000), `${what}: the side panel's width is the one you set`);
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${what.replaceAll(" ", "-")}.png` });
    await Bun.sleep(1000);
    check(keptPlugins().codex?.on && keptPlugins().jira?.on, `${what}: both plugins stay on in what the server keeps`);
    // left as a window is (a crash while plugins start pauses them)
    await page.goto("about:blank");
    await Bun.sleep(300);
    await context.close();
  } finally {
    server.kill();
  }
}
try {
  await launch("first start");
  const before = keptPlugins().jira!.integrity;
  // an update of the app brings other files of the plugin
  writeFileSync(join(builtin, "jira/main.js"), `${readFileSync(join(builtin, "jira/main.js"), "utf8")}\n// a newer version\n`);
  await launch("after an update");
  check(keptPlugins().jira!.integrity !== before, "the plugin's new files are the ones allowed now");
} catch (e) {
  failures++;
  console.error((e as Error).message);
} finally {
  await browser.close();
  rmSync(tmp, { recursive: true, force: true });
}
process.exit(failures ? 1 : 0);
