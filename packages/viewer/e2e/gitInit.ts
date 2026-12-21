/**
 * Initialize Git Repository end to end (owner feedback OF2), in Chromium against the Vite dev
 * server: a copy of packages/fixtures/react-app outside any repository, scanned, served on PORT
 * (default 5249). The Changes view's and the Git panel's "not a git repository" places: their
 * right-click menus (mouse and ⇧F10), the palette's Git: Initialize Repository, then Initialize from
 * the Git panel's menu: the folder becomes a repository and the panel shows it (no commits yet).
 * Stops the server it started (its process group). KEEP=1 leaves server and folder.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun run e2e:git-init [outDir]   (in packages/viewer)
 */
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Locator, type Page } from "playwright-core";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5249);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "rae-gitinit-e2e-")));
const project = join(tmp, "plain-app");
cpSync(join(repo, "packages/fixtures/react-app"), project, { recursive: true });
const snapshots = join(tmp, "snapshots");
mkdirSync(snapshots, { recursive: true });
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), project, "--no-types", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
  cwd: repo,
  env: { ...process.env, RAE_SNAPSHOTS: snapshots, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  detached: true,
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout!.on("data", (d) => (serverLog += d));
server.stderr!.on("data", (d) => (serverLog += d));
const stop = () => {
  if (keep) return console.log(`(KEEP=1: server pid ${server.pid} on ${url}, folder ${tmp})`);
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(tmp, { recursive: true, force: true });
};
process.on("exit", stop);
for (let i = 0; i < 150; i++) {
  try {
    if ((await fetch(`${url}api/snapshots`)).ok) break;
  } catch {
    /* not yet */
  }
  await Bun.sleep(200);
}

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page: Page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
let failed = 0;
const fail = (msg: string) => {
  failed++;
  console.error(`✖ ${msg}`);
};
const ok = (msg: string) => console.log(`✓ ${msg}`);
const menu = page.locator("[role=menu]").last();

/** The open menu's entries (their text), after a right-click or ⇧F10 on `target`. */
async function menuOf(target: Locator, how: "mouse" | "keyboard"): Promise<string[]> {
  if (await menu.isVisible()) await page.keyboard.press("Escape");
  if (how === "mouse") await target.click({ button: "right" });
  else {
    await target.focus();
    await page.keyboard.press("Shift+F10");
  }
  await menu.waitFor({ state: "visible", timeout: 3000 });
  return (await menu.locator("[role=menuitem]").allInnerTexts()).map((t) => t.trim().split("\n")[0]!.trim());
}
const EXPECTED = ["Initialize Git Repository", "Refresh", "Copy", "Ask Claude about setting up git here"];
const same = (got: string[]) => EXPECTED.every((e, i) => got[i]?.startsWith(e)) && got.length === EXPECTED.length;

try {
  await page.goto(url);
  await page.getByRole("tab", { name: /^Explorer/ }).waitFor({ timeout: 20000 });
  await page.waitForTimeout(800);

  // ── the Changes view's note ────────────────────────────────────────────────────────────────
  await page.locator("body").click({ position: { x: 700, y: 400 } });
  await page.keyboard.press("Control+Shift+G");
  const changes = page.locator('[data-norepo="changes"]');
  await changes.waitFor({ timeout: 10000 }).then(() => ok("the Changes view says it's not a git repository"), () => fail("the Changes view should show the no-repository note"));
  const viaMouse = await menuOf(changes, "mouse").catch(() => []);
  if (same(viaMouse)) ok(`right-click on the Changes view's note: ${viaMouse.join(" · ")}`);
  else fail(`the Changes view's note menu: ${viaMouse.join(" · ")}`);
  await page.keyboard.press("Escape");
  const viaKey = await menuOf(changes, "keyboard").catch(() => []);
  if (same(viaKey)) ok("⇧F10 on the note opens the same menu");
  else fail(`⇧F10 on the note: ${viaKey.join(" · ")}`);
  await page.keyboard.press("Escape");
  if (await changes.locator("[data-git-init]").isEnabled()) ok("the note offers Initialize Git Repository");
  else fail("the note's Initialize button should be enabled");

  // ── the palette ────────────────────────────────────────────────────────────────────────────
  await page.locator("body").click({ position: { x: 700, y: 400 } });
  await page.keyboard.press("Control+Shift+P");
  await page.keyboard.type("Initialize");
  await page.locator(".rae-quickopen").getByText("Git: Initialize Repository").first().waitFor({ timeout: 5000 }).then(() => ok("the palette lists Git: Initialize Repository"), () => fail("the palette should list Git: Initialize Repository"));
  await page.keyboard.press("Escape");

  // ── the Git panel's empty state: its menu, then Initialize from it ──────────────────────────
  await page.locator("body").click({ position: { x: 700, y: 400 } });
  await page.keyboard.press("Alt+9");
  const log = page.locator('[data-norepo="gitlog"]');
  await log.waitFor({ timeout: 10000 }).then(() => ok("the Git panel says No git repository"), () => fail("the Git panel should show its no-repository state"));
  if (outDir) {
    mkdirSync(outDir, { recursive: true });
    await page.screenshot({ path: join(outDir, "git-norepo.png") });
  }
  const logMenu = await menuOf(log, "mouse").catch(() => []);
  if (same(logMenu)) ok(`right-click on the Git panel's empty state: ${logMenu.join(" · ")}`);
  else fail(`the Git panel's empty state menu: ${logMenu.join(" · ")}`);
  await menu.getByRole("menuitem", { name: "Initialize Git Repository" }).click();
  await page.locator('.rae-gitlog__state[data-state="No commits yet"]').waitFor({ timeout: 10000 }).then(() => ok("Initialize: the Git panel shows the new repository (no commits yet)"), () => fail("the Git panel should flip to the new repository"));
  const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: project, encoding: "utf8" }).stdout.trim();
  if (top === project) ok("the folder is a git repository on disk");
  else fail(`git rev-parse in the folder: ${top || "not a repository"}`);
  await page.waitForFunction(() => !document.querySelector('[data-norepo="changes"]'), null, { timeout: 10000 }).then(() => ok("the Changes view's note is gone"), () => fail("the Changes view should stop saying it's not a repository"));
  if (outDir) {
    mkdirSync(outDir, { recursive: true });
    await page.screenshot({ path: join(outDir, "git-init.png") });
  }
} catch (e) {
  fail(`crashed: ${(e as Error).stack ?? e}`);
}
for (const e of errors) fail(`page error: ${e}`);
await browser.close();
if (failed) console.error(serverLog.split("\n").slice(-20).join("\n"));
console.log(failed ? `\n${failed} failure(s)` : "\nall git init checks passed");
process.exit(failed ? 1 : 0);
