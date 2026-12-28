/**
 * The app stays usable however many of its streams are open (terminals, running scripts, assistants'
 * turns, the file watcher): Chromium gives a page six connections to one server, and each stream keeps
 * one. With all six taken nothing else got through: the strip "Can't reach the app's server" stayed,
 * saving waited for good, and so did pasting into the terminal and the file tree.
 *
 *   bun packages/desktop/e2e/connections.ts   (re-runs itself under `xvfb-run -a` without a display)
 *
 * The real shell (main.cjs from source) on the real sidecar from source. Needs Electron's binary
 * (`node install.js` in node_modules/electron once). VDIST=<dir> reuses a viewer build.
 */
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron, type ElectronApplication } from "playwright-core";

const desktop = resolve(import.meta.dir, "..");
const repo = resolve(desktop, "../..");
if (process.platform === "linux" && !process.env.DISPLAY && !process.env.PERVIDERE_E2E_XVFB) {
  const r = spawnSync("xvfb-run", ["-a", "bun", import.meta.path, ...process.argv.slice(2)], { stdio: "inherit", env: { ...process.env, PERVIDERE_E2E_XVFB: "1" } });
  process.exit(r.status ?? 1);
}

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-connections-e2e-")));
let failures = 0;
const check = (cond: unknown, msg: string) => {
  if (!cond) failures++;
  console.log(`${cond ? "✓" : "✖"} ${msg}`);
};
async function until(fn: () => unknown, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(100)) if (await Promise.resolve(fn()).catch(() => false)) return true;
  return false;
}

const project = join(tmp, "app");
cpSync(join(repo, "packages/fixtures/react-app"), project, { recursive: true });
writeFileSync(join(project, "package.json"), JSON.stringify({ name: "app", private: true, dependencies: { react: "*", "react-dom": "*" } }));
const file = join(project, "src/App.tsx");
const snapshots = join(tmp, "store", "snapshots");
mkdirSync(snapshots, { recursive: true });
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), project, "--no-types", "--out", snapshots], { cwd: repo, stdio: "ignore" });
let vdist = process.env.VDIST;
if (!vdist) {
  vdist = join(tmp, "vdist");
  execFileSync(join(repo, "packages/viewer/node_modules/.bin/vite"), ["build", "--outDir", vdist, "--emptyOutDir"], { cwd: join(repo, "packages/viewer"), stdio: "ignore" });
}

let server: ChildProcess | undefined;
let app: ElectronApplication | undefined;
try {
  server = spawn("bun", [join(repo, "packages/server/src/server.ts"), "--port", "0", "--snapshots", snapshots, "--static", vdist], { cwd: repo, env: { ...process.env, PERVIDERE_FAKE_AGENT: "1" }, stdio: ["pipe", "pipe", "ignore"] });
  const url = await new Promise<string>((ok, no) => {
    let out = "";
    setTimeout(() => no(new Error("the server didn't start")), 30_000);
    server!.stdout!.on("data", (d) => {
      const m = /PERVIDERE_SERVER_URL=(\S+)/.exec((out += d));
      if (m) ok(m[1]!);
    });
  });
  app = await _electron.launch({
    executablePath: createRequire(join(desktop, "package.json"))("electron") as unknown as string,
    args: ["--no-sandbox", `--user-data-dir=${join(tmp, "electron")}`, desktop],
    env: { ...process.env, PERVIDERE_SIDECAR_URL: url, ELECTRON_DISABLE_SECURITY_WARNINGS: "1" },
  });
  const page = await app.firstWindow();
  await page.waitForURL((u) => u.href.startsWith(url));
  await page.waitForLoadState();
  await page.locator(".pv-codev, .pv-ftree, [role=treeitem]").first().waitFor();
  await Bun.sleep(1500);
  await page.keyboard.press("Control+p");
  await page.keyboard.type("App.tsx", { delay: 30 });
  await Bun.sleep(600);
  await page.keyboard.press("Enter");
  const editor = page.locator(".pv-codev .cm-content").first();
  await editor.waitFor({ timeout: 10_000 });
  await Bun.sleep(1500);

  // a shell of its own, as opened from View > New Terminal
  await app.evaluate(({ Menu, BrowserWindow }) => {
    const it = Menu.getApplicationMenu()!.getMenuItemById("terminal.new")!;
    (it.click as (e?: unknown, w?: unknown) => void)(undefined, BrowserWindow.getAllWindows()[0]);
  });
  const shell = page.locator(".xterm-helper-textarea").first();
  await shell.waitFor({ state: "attached", timeout: 10_000 });
  await Bun.sleep(1500);
  const opened = Date.now();

  // eight streams that stay open, as terminals, scripts, turns and watchers keep them
  await page.evaluate(() => {
    (window as unknown as { held: unknown[] }).held = Array.from({ length: 8 }, () => fetch("/api/terminal/events"));
  });
  await Bun.sleep(500);
  const answered = await page.evaluate(() => fetch("/", { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(4000) }).then(() => true, () => false));
  check(answered, "DESK-5 the server is reached with eight streams open");

  const copied = (text: string) => app!.evaluate(({ clipboard }, text) => clipboard.writeText(text), text);
  // Edit > Paste of the menu bar, as ⌘V on a Mac
  const paste = () => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.paste());

  await shell.focus();
  await copied("touch from-terminal");
  await paste();
  await page.keyboard.press("Enter");
  check(await until(() => existsSync(join(project, "from-terminal")), 5000), "DESK-5 text is pasted into the terminal and runs");

  await editor.click();
  await page.keyboard.press("Control+Home");
  await copied("// pasted\n");
  await paste();
  check(await until(async () => (await editor.innerText()).includes("// pasted"), 3000), "text is pasted into the editor");
  await copied("// from the menu\n");
  await editor.click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Paste/ }).click();
  check(await until(async () => (await editor.innerText()).includes("// from the menu"), 3000), "the editor's right-click Paste works");
  await page.keyboard.press("Control+s");
  check(await until(() => readFileSync(file, "utf8").includes("// from the menu"), 6000), "DESK-5 what was pasted is saved to disk");
  // the app asks its server every 15 s, and a miss takes 5 s twice
  await Bun.sleep(Math.max(0, 26_000 - (Date.now() - opened)));
  check((await page.locator(".pv-serverdown").count()) === 0, "DESK-5 no strip says the server is gone");
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
} catch (e) {
  failures++;
  console.error((e as Error).message);
  if (process.env.SHOT) await app?.windows()[0]?.screenshot({ path: process.env.SHOT }).catch(() => {});
} finally {
  await app?.close().catch(() => {});
  server?.kill();
  if (process.env.KEEP !== "1") rmSync(tmp, { recursive: true, force: true });
}
process.exit(failures ? 1 : 0);
