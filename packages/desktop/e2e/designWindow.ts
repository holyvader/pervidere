/**
 * claude.ai designs in a window of their own (DESK-3, DESK-6), headless on Linux: the real Electron shell
 * (main.cjs from source) on the sidecar from source with the production viewer. claude.ai is never
 * reached: a stand-in answers for it inside the window's own session.
 *
 *   bun packages/desktop/e2e/designWindow.ts [outDir]     (re-runs itself under `xvfb-run -a` without a display)
 *
 * Needs Electron's binary and xvfb-run, as e2e/menu.ts. VDIST=<dir> reuses a viewer build.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron, type ElectronApplication, type Page } from "playwright-core";

const desktop = resolve(import.meta.dir, "..");
const repo = resolve(desktop, "../..");
const viewer = join(repo, "packages/viewer");
if (process.platform === "linux" && !process.env.DISPLAY && !process.env.PERVIDERE_E2E_XVFB) {
  const r = spawnSync("xvfb-run", ["-a", "-s", "-screen 0 2000x1300x24", "bun", import.meta.path, ...process.argv.slice(2)], { stdio: "inherit", env: { ...process.env, PERVIDERE_E2E_XVFB: "1" } });
  process.exit(r.status ?? 1);
}
const outDir = process.argv[2];
const electronBin = createRequire(join(desktop, "package.json"))("electron") as unknown as string;
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-design-window-")));
let failures = 0;
const check = (cond: unknown, msg: string) => (cond ? console.log(`✓ ${msg}`) : (failures++, console.error(`✖ ${msg}`)));
async function until(what: string, fn: () => Promise<unknown>, ms = 10000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(100)) if (await fn().catch(() => false)) return true;
  check(false, `timed out: ${what}`);
  return false;
}

const proj = join(tmp, "next-app");
cpSync(join(repo, "packages/fixtures/next-app"), proj, { recursive: true, filter: (src) => !src.includes(".explorer") });
const data = join(tmp, "config");
const snapshots = join(data, "dev.pervidere.app", "snapshots");
mkdirSync(snapshots, { recursive: true });
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), proj, "--no-types", "--out", snapshots], { cwd: repo, stdio: "ignore" });
let vdist = process.env.VDIST;
if (!vdist) {
  vdist = join(tmp, "vdist");
  execFileSync(join(viewer, "node_modules/.bin/vite"), ["build", "--outDir", vdist, "--emptyOutDir"], { cwd: viewer, stdio: "ignore" });
}
const bin = join(tmp, "sidecar.sh");
writeFileSync(bin, `#!/bin/sh\nexec bun "${join(repo, "packages/server/src/server.ts")}" --static "${vdist}" "$@"\n`, { mode: 0o755 });

const A = "https://claude.ai/artifact/AAAAAAAAAAAAAAAAAAAAAA";
const B = "https://claude.ai/artifact/BBBBBBBBBBBBBBBBBBBBBB";
let app: ElectronApplication | undefined;
const urls = () => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map((w) => w.webContents.getURL()));
const designs = async () => (await urls()).filter((u) => !u.startsWith("http://127.0.0.1:"));
/** What went to the system's browser. */
const outside = () => app!.evaluate(() => (globalThis as unknown as { outside: string[] }).outside);
const errors: string[] = [];
const stranger = Bun.serve({ port: 0, fetch: () => new Response("<p>a previewed app", { headers: { "content-type": "text/html" } }) });
try {
  app = await _electron.launch({ executablePath: electronBin, args: ["--no-sandbox", `--user-data-dir=${join(tmp, "electron")}`, desktop], env: { ...process.env, HOME: tmp, XDG_CONFIG_HOME: data, PERVIDERE_SIDECAR_BIN: bin, PERVIDERE_FAKE_AGENT: "1", ELECTRON_DISABLE_SECURITY_WARNINGS: "1" }, timeout: 30000 });
  await app.evaluate(({ session, shell }) => {
    const g = globalThis as unknown as { outside: string[] };
    g.outside = [];
    shell.openExternal = async (url: string) => void g.outside.push(url);
    session.fromPartition("persist:claude-ai").protocol.handle("https", (r) => new Response(`<title>${new URL(r.url).pathname}</title><h1>${r.url}</h1><a id="out" href="https://example.com/">out</a><a id="new" target="_blank" href="https://example.com/new">new</a>`, { headers: { "content-type": "text/html" } }));
  });
  const page = await app.firstWindow();
  page.on("pageerror", (e) => errors.push(e.message));
  await until("the window reaches the sidecar", async () => page.url().startsWith("http://127.0.0.1:"), 20000);
  await page.locator(".pv-codev, .react-flow, .pv-rtree").first().waitFor({ timeout: 20000 });
  await page.getByRole("button", { name: "Trust project", exact: true }).click();
  await page.getByRole("button", { name: "Trusted", exact: true }).waitFor();
  const panel = page.getByRole("complementary", { name: "Claude" });
  if (!(await panel.isVisible().catch(() => false))) await page.getByRole("tab", { name: /^(Show )?Claude/ }).first().click();
  const box = panel.getByRole("textbox", { name: "Message to Claude" });
  await box.click();
  await page.keyboard.type(`like ${A} or ${B}`);
  await page.keyboard.press("Enter");
  const link = (url: string) => panel.locator(`a[data-chat-link="design"][href="${url}"]`).first();
  await link(B).waitFor({ timeout: 15000 });

  await link(A).click();
  await until("a design's window opens", async () => (await designs())[0] === A);
  check((await outside()).length === 0, "DESK-3 a design's link opens a window of the app, not the browser");
  await link(A).click();
  await Bun.sleep(600);
  check((await designs()).length === 1, "the same link again: the window it has");
  await link(B).click();
  check(await until("the second design's window", async () => (await designs()).length === 2), "another design has a window of its own");

  const win = (url: string) => app!.windows().find((p) => p.url().startsWith(url)) as Page;
  const inside = await win(A).evaluate(() => ({ opener: !!window.opener, node: "require" in window, cookies: document.cookie }));
  check(!inside.opener && !inside.node, `DESK-6 its page has no way to the app (${JSON.stringify(inside)})`);
  if (outDir) (mkdirSync(outDir, { recursive: true }), await win(A).screenshot({ path: join(outDir, "design-window.png") }));
  for (const id of ["new", "out"]) await win(A).evaluate((i) => document.getElementById(i)!.click(), id);
  await until("links leave for the browser", async () => (await outside()).length === 2);
  check((await designs()).includes(A) && JSON.stringify((await outside()).toSorted()) === '["https://example.com/","https://example.com/new"]', "DESK-6 other links in it open in the browser, and it stays");
  // signing in: it follows, and comes back
  await win(A).evaluate(() => void (location.href = "https://claude.ai/login"));
  await until("the sign-in", async () => (await designs()).includes("https://claude.ai/login"));
  await win("https://claude.ai/login").evaluate(() => void (location.href = "https://sso.acme.test/start"));
  check(await until("a company's sign-in", async () => (await designs()).includes("https://sso.acme.test/start")), "DESK-6 a sign-in may lead to another site");

  // a previewed app asks for one, telling who it is
  await page.evaluate((src) => {
    const f = document.createElement("iframe");
    f.src = src;
    document.body.append(f);
  }, `http://localhost:${stranger.port}/`);
  await until("the previewed app", async () => page.frames().some((f) => f.url().includes(`:${stranger.port}/`)));
  await page.frames().find((f) => f.url().includes(`:${stranger.port}/`))!.evaluate(() => {
    const a = document.createElement("a");
    Object.assign(a, { href: "https://claude.ai/artifact/CCCCCCCCCCCCCCCCCCCCCC", target: "pervidere-design", referrerPolicy: "origin" });
    a.click();
  });
  check(await until("it goes to the browser", async () => (await outside()).some((u) => u.includes("CCCC"))), "a previewed app's link to a design goes to the browser");
  await Bun.sleep(600);
  check(!(await designs()).some((u) => u.includes("CCCC")), "DESK-3 …and opens no window");

  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes("BBBB"))!;
    w.focus();
    w.webContents.sendInputEvent({ type: "keyDown", keyCode: "W", modifiers: [process.platform === "darwin" ? "meta" : "control"] });
  });
  check(await until("Ctrl+W closes it", async () => (await designs()).length === 1), "⌘W / Ctrl+W closes that window only");
  const pid = app.process().pid!;
  await app.evaluate(({ BrowserWindow }) => void setTimeout(() => BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith("http://127.0.0.1:"))!.close(), 0));
  const alive = () => { try { return process.kill(pid, 0); } catch { return false; } };
  for (const end = Date.now() + 8000; alive() && Date.now() < end; ) await Bun.sleep(100);
  check(!alive(), "closing the app closes the designs with it");
  if (!alive()) app = undefined;
  check(!errors.length, `no errors on the page ${errors.join("\n")}`);
} catch (e) {
  failures++;
  console.error(`✖ stopped: ${(e as Error).stack ?? e}`);
} finally {
  await app?.close().catch(() => {});
  stranger.stop(true);
  rmSync(tmp, { recursive: true, force: true });
}
console.log(failures ? `✖ ${failures} failed` : "✔ design window e2e passed");
process.exit(failures ? 1 : 0);
