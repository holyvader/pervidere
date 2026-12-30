/**
 * The live preview in its own window end to end, headless on Linux: the real Electron shell (main.cjs from
 * source) on the sidecar from source with the production viewer, and a small React app on vite. Moves
 * the preview out, works in it (a pick, menus, a screenshot, the address), brings it back, closes it, and
 * checks that a previewed app opens no window.
 *
 *   bun packages/desktop/e2e/previewWindow.ts [outDir]     (re-runs itself under `xvfb-run -a` without a display)
 *
 * Needs Electron's binary and xvfb-run, as e2e/menu.ts. VDIST=<dir> reuses a viewer build.
 */
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-preview-window-")));
const children: ChildProcess[] = [];
let failures = 0;
const check = (cond: unknown, msg: string) => (cond ? console.log(`✓ ${msg}`) : (failures++, console.error(`✖ ${msg}`)));
async function until(what: string, fn: () => Promise<unknown>, ms = 10000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(100)) if (await fn().catch(() => false)) return true;
  check(false, `timed out: ${what}`);
  return false;
}

// ── a React app, its scan, its dev server, the sidecar ──────────────────────────────────────────
const proj = join(tmp, "shop");
mkdirSync(proj);
symlinkSync(join(viewer, "node_modules"), join(proj, "node_modules"));
const files: Record<string, string> = {
  "package.json": JSON.stringify({ name: "shop", private: true, type: "module", dependencies: { react: "*", "react-dom": "*" } }),
  "tsconfig.json": JSON.stringify({ compilerOptions: { jsx: "react-jsx", module: "esnext", moduleResolution: "bundler", strict: true }, include: ["src"] }),
  "index.html": '<div id="root"></div><script type="module" src="/src/main.tsx"></script>',
  "src/main.tsx": 'import { createRoot } from "react-dom/client";\nimport { App } from "./App";\ncreateRoot(document.getElementById("root")!).render(<App />);\n',
  "src/Price.tsx": 'import { useState } from "react";\nexport function Price() {\n  const [n, add] = useState(1);\n  return <p style={{ height: 120, background: "#cde", padding: 20 }} onClick={() => add(n + 1)}>{n * 12} zł</p>;\n}\n',
  "src/App.tsx": 'import { Price } from "./Price";\nexport function App() {\n  return (\n    <main>\n      <h1>Shop {location.pathname}</h1>\n      <Price />\n    </main>\n  );\n}\n',
};
for (const [f, text] of Object.entries(files)) {
  mkdirSync(join(proj, f, ".."), { recursive: true });
  writeFileSync(join(proj, f), text);
}
const data = join(tmp, "config");
const snapshots = join(data, "dev.pervidere.app", "snapshots");
mkdirSync(snapshots, { recursive: true });
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), proj, "--no-types", "--out", snapshots], { cwd: repo, stdio: "ignore" });
let vdist = process.env.VDIST;
if (!vdist) {
  vdist = join(tmp, "vdist");
  execFileSync(join(viewer, "node_modules/.bin/vite"), ["build", "--outDir", vdist, "--emptyOutDir"], { cwd: viewer, stdio: "ignore" });
}
const appPort = 5437;
children.push(spawn(join(viewer, "node_modules/.bin/vite"), ["--port", String(appPort), "--strictPort"], { cwd: proj, stdio: "ignore" }));
// the shell starts the sidecar itself, from source, as it starts the packaged one: its pipes are the debugger's
const bin = join(tmp, "sidecar.sh");
writeFileSync(bin, `#!/bin/sh\nexec bun "${join(repo, "packages/server/src/server.ts")}" --static "${vdist}" "$@"\n`, { mode: 0o755 });
await until("the app's dev server", async () => (await fetch(`http://localhost:${appPort}/`)).ok, 30000);

const userData = join(tmp, "electron");
const launch = () => _electron.launch({ executablePath: electronBin, args: ["--no-sandbox", `--user-data-dir=${userData}`, desktop], env: { ...process.env, HOME: tmp, XDG_CONFIG_HOME: data, PERVIDERE_SIDECAR_BIN: bin, PERVIDERE_FAKE_AGENT: "1", ELECTRON_DISABLE_SECURITY_WARNINGS: "1" }, timeout: 30000 });
let app: ElectronApplication | undefined;
const shot = async (p: Page, name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await p.screenshot({ path: join(outDir, `${name}.png`) }));
const wins = () => app!.windows().filter((p) => p.url().endsWith("/preview-window.html"));
const count = () => app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
const errors: string[] = [];

async function start(): Promise<Page> {
  app = await launch();
  const page = await app.firstWindow();
  page.on("pageerror", (e) => errors.push(`${e.message}\n${e.stack}`));
  await until("the window reaches the sidecar", async () => page.url().startsWith("http://127.0.0.1:"), 20000);
  await page.locator(".pv-codev, .react-flow, .pv-rtree").first().waitFor({ timeout: 20000 });
  // asked the first time only: a project stays trusted through a restart (SEC-4)
  const ask = page.getByRole("button", { name: "Trust project", exact: true });
  const trusted = page.getByRole("button", { name: "Trusted", exact: true });
  await ask.or(trusted).first().waitFor();
  if (await ask.isVisible()) await ask.click();
  await trusted.waitFor();
  return page;
}
const frameIn = async (p: Page) => (await (await p.waitForSelector("iframe.pv-preview__frame", { timeout: 20000 })).contentFrame())!;
const items = async (p: Page) => (await p.getByRole("menu").last().waitFor({ timeout: 5000 }), (await p.getByRole("menu").last().getByRole("menuitem").allInnerTexts()).map((t) => t.trim()));
const esc = async (p: Page) => (await p.keyboard.press("Escape"), await until("the menu closes", () => p.evaluate(() => !document.querySelector("[role=menu]")), 3000));
async function moveOut(page: Page): Promise<Page> {
  await page.getByRole("button", { name: "Move the Live preview to a new window" }).click();
  await until("the window opens", async () => wins().length === 1);
  const w = wins()[0]!;
  w.on("pageerror", (e) => errors.push(`${e.message}\n${e.stack}`));
  await w.locator(".pv-preview-window .pv-preview__bar").waitFor({ timeout: 10000 });
  return w;
}

/** ONLY=quit runs just the closing part. */
const all = process.env.ONLY !== "quit";
try {
  let page: Page;
  if (all) {
  page = await start();
  await page.evaluate(([dir, target]) => localStorage.setItem(`pervidere.previewTarget:${dir}`, JSON.stringify(target)), [proj, `http://localhost:${appPort}`]);
  await page.reload();
  await page.locator(".pv-codev, .react-flow, .pv-rtree").first().waitFor({ timeout: 20000 });
  await page.getByRole("button", { name: /^Show the Live preview/ }).click();
  let frame = await frameIn(page);
  await frame.waitForSelector("text=12 zł", { timeout: 20000 });
  await page.getByRole("textbox", { name: "Path" }).or(page.locator(".pv-addr input")).first().waitFor({ timeout: 5000 }).catch(() => {});
  await frame.evaluate(() => (history.pushState({}, "", "/cart"), dispatchEvent(new Event("popstate"))));
  await until("the path is kept", () => page.evaluate((d) => localStorage.getItem(`pervidere.previewPath:${d}`) === '"/cart"', proj));

  // ── a previewed app opens no window, not even under the preview's name ──
  await frame.evaluate((u) => void window.open(u, "pervidere-preview", "popup"), `${new URL(page.url()).origin}/preview-window.html`);
  await Bun.sleep(700);
  check((await count()) === 1, "PW1 a previewed app opens no window");

  // ── out ──
  await page.locator(".pv-preview__bar").click({ button: "right", position: { x: 3, y: 3 } });
  check((await items(page)).includes("Move to a New Window"), "PW2 the preview bar's menu has Move to a New Window");
  await esc(page);
  let w = await moveOut(page);
  frame = await frameIn(w);
  await frame.waitForSelector("text=Shop /cart", { timeout: 20000 });
  check((await count()) === 2 && (await page.locator("iframe.pv-preview__frame").count()) === 0, "PW3 it's in its own window, on the same page, and gone from the main one");
  check((await w.title()) === "Live preview · shop", `PW3 the window's title (${await w.title()})`);
  const look = (p: Page) => p.evaluate(() => [document.documentElement.className, getComputedStyle(document.querySelector(".pv-preview__bar")!).backgroundColor, getComputedStyle(document.querySelector(".pv-preview__bar")!).fontFamily].join("|"));
  const bar = await look(w);
  check(bar.includes("dark") && !bar.includes("rgba(0, 0, 0, 0)") && /Plex/.test(bar), `PW4 it looks like the app (${bar})`);
  await until("the page answers", () => w.locator(".pv-crumbs__url", { hasText: "/cart" }).isVisible());
  await w.waitForTimeout(800);
  await shot(w, "window");
  await shot(page, "main");
  const status = page.locator("[data-preview-out]");
  check(await status.isVisible(), "PW5 the status bar says where it is");
  await status.click({ button: "right" });
  check((await items(page)).join() === "Show Its Window,Bring Live preview Back" && (await w.getByRole("menu").count()) === 0, "PW5 its menu, in the main window only");
  await esc(page);

  // ── working in it ──
  const price = await frame.locator("text=12 zł").boundingBox();
  await w.keyboard.down("Alt");
  await w.mouse.click(price!.x + 40, price!.y + 40);
  await w.keyboard.up("Alt");
  if (await until("the pick reaches the main window", async () => (await w.locator(".pv-crumbs__item[aria-current=true]").innerText()).includes("Price"))) check(await page.getByText("Price", { exact: true }).first().isVisible(), "PW6 ⌥-click picks a component: its details in the main window");
  await w.mouse.click(price!.x + 40, price!.y + 40, { button: "right" });
  const own = await items(w);
  check(own.includes("Inspect") && own.includes("Screenshot") && (await page.getByRole("menu").count()) === 0, `PW7 right-click on a component: its menu, in this window (${own.slice(0, 4).join(", ")}…)`);
  await shot(w, "menu");
  await esc(w);
  await w.locator(".pv-crumbs__item").last().click({ button: "right" });
  check((await items(w)).length > 3 && (await page.getByRole("menu").count()) === 0, "PW7 a crumb's menu too");
  await esc(w);
  await w.locator(".pv-preview__bar").click({ button: "right", position: { x: 3, y: 3 } });
  const barMenu = await items(w);
  check(barMenu.join() === "Back,Forward,Reload,Bring Live preview Back", `PW7 the bar's menu (${barMenu.join(", ")})`);
  await esc(w);
  // the pick's flash fades first
  await Bun.sleep(1500);
  await w.getByRole("button", { name: /^Screenshot/ }).click();
  await w.getByRole("menuitem", { name: "Visible area" }).click();
  const toast = w.locator(".pv-preview__shot");
  await toast.waitFor({ timeout: 15000 }).catch(() => {});
  const said = await toast.innerText().catch(() => "nothing");
  check(/Copied to the clipboard|Screenshot taken/.test(said), `PW8 a screenshot of it (${said.replace(/\n/g, " · ")})`);
  const size = await toast.locator("img").evaluate(async (i: HTMLImageElement) => {
    await i.decode();
    const c = document.createElement("canvas");
    c.width = i.naturalWidth;
    c.height = i.naturalHeight;
    const g = c.getContext("2d")!;
    g.drawImage(i, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let blue = 0;
    for (let k = 0; k < d.length; k += 4) if (Math.abs(d[k]! - 0xcc) < 8 && Math.abs(d[k + 1]! - 0xdd) < 8 && Math.abs(d[k + 2]! - 0xee) < 8) blue++;
    return { w: c.width, h: c.height, blue };
  }).catch(() => ({ w: 0, h: 0, blue: 0 }));
  if (outDir) writeFileSync(join(outDir, "taken.png"), Buffer.from(await toast.locator("img").evaluate(async (i: HTMLImageElement) => [...new Uint8Array(await (await fetch(i.src)).arrayBuffer())])));
  check(size.blue > 20000, `PW8 the picture is of the page (${JSON.stringify(size)})`);

  // the theme changes in both
  await page.evaluate(() => document.documentElement.setAttribute("data-e2e", "x"));
  check(await until("the look follows", () => w.evaluate(() => document.documentElement.getAttribute("data-e2e") === "x"), 2000), "PW9 the theme follows the main window");

  // a breakpoint stops the page in this window, and the steps' buttons are over it
  await w.getByRole("button", { name: /^Debug:/ }).click();
  const paused = w.locator(".pv-pausedbar");
  await page.getByRole("treeitem", { name: /Price/ }).first().dblclick();
  // beside line 4: each click on the price draws it again
  const line = (await page.locator(".cm-lineNumbers .cm-gutterElement").filter({ hasText: /^4$/ }).first().boundingBox())!;
  const gutter = (await page.locator(".cm-pvBpGutter").first().boundingBox())!;
  await page.mouse.click(gutter.x + gutter.width / 2, line.y + line.height / 2);
  await Bun.sleep(1500);
  const again = (await frame.locator("text=12 zł").boundingBox())!;
  // (not awaited: a stopped page answers no click)
  void w.mouse.click(again.x + 300, again.y + 100).catch(() => {});
  check(await until("the page stops", () => paused.isVisible(), 15000), "PW10 a breakpoint stops the page in its window");
  await paused.getByRole("button", { name: /^Resume/ }).click();
  await until("it goes on", async () => !(await paused.isVisible()));
  await page.mouse.click(gutter.x + gutter.width / 2, line.y + line.height / 2);
  await until("the breakpoint is gone", async () => (await page.locator(".cm-pvBp[data-kind=bp]").count()) === 0);
  await w.getByRole("button", { name: /^Debug:/ }).click();

  // ⌘5 / the toggle raises it, never a second one
  await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((b) => !b.webContents.getURL().endsWith("/preview-window.html"))!.focus());
  await Bun.sleep(400);
  const before = await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.webContents.getURL() ?? "none");
  await page.getByRole("button", { name: /^Show the Live preview's window/ }).click();
  await Bun.sleep(1000);
  const focused = await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getFocusedWindow()?.webContents.getURL() ?? "none");
  check((await count()) === 2 && !before.endsWith("/preview-window.html") && focused.endsWith("/preview-window.html"), `PW11 the toggle raises the window (${before.slice(-24)} → ${focused.slice(-24)})`);

  // ── back, from its own button ──
  await w.getByRole("button", { name: "Bring it back into the main window" }).click();
  await until("the window goes", async () => (await count()) === 1);
  frame = await frameIn(page);
  await frame.waitForSelector("text=Shop /cart", { timeout: 20000 });
  check(!(await status.isVisible()), "PW12 back in the main window, on the same page");

  // ── its place is remembered; the red button brings it back too ──
  w = await moveOut(page);
  await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((b) => b.webContents.getURL().endsWith("/preview-window.html"))!.setBounds({ x: 40, y: 60, width: 700, height: 500 }));
  await until("the place is written", async () => existsSync(join(userData, "preview-window.json")) && JSON.parse(readFileSync(join(userData, "preview-window.json"), "utf8")).width === 700);
  await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((b) => b.webContents.getURL().endsWith("/preview-window.html"))!.close());
  await until("closing it brings the preview back", async () => (await count()) === 1 && (await page.locator("iframe.pv-preview__frame").count()) === 1);
  check(true, "PW13 closing the window brings the preview back");
  w = await moveOut(page);
  const at = await app!.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((b) => b.webContents.getURL().endsWith("/preview-window.html"))!.getBounds());
  check(at.width === 700 && Math.abs(at.height - 500) < 40 && Math.abs(at.x - 40) < 20, `PW14 it opens where it was (${JSON.stringify(at)})`);

  // ── the main window loads again: the other goes, the preview is back in the dock ──
  await page.reload();
  await page.locator(".pv-codev, .react-flow, .pv-rtree").first().waitFor({ timeout: 20000 });
  await until("the window goes with a reload", async () => (await count()) === 1);
  check(await until("the preview is in the dock again", () => page.locator("iframe.pv-preview__frame").isVisible(), 15000), "PW15 after a reload the preview is in the main window");

  // ── closing the main window ends both ──
  await moveOut(page);
  await Bun.sleep(500);
  const gone = app!.waitForEvent("close", { timeout: 10000 }).then(() => true, () => false);
  await app!.evaluate(({ BrowserWindow }) => void setTimeout(() => BrowserWindow.getAllWindows().find((b) => !b.webContents.getURL().endsWith("/preview-window.html"))!.close(), 0));
  check(await gone, "PW16 closing the main window closes it too, and the app ends");
  app = undefined;
  }

  // ── closing the app while the page stands on a breakpoint ends it, wherever the preview is ──
  // (REPEAT=5 goes round again: the hang this is about came one time in five)
  const ways = [["in the main window", "close"], ["in its own window", "close"], ["in its own window", "quit"], ["in its own window", "window"]] as const;
  for (const [where, how] of Array.from({ length: Number(process.env.REPEAT ?? 1) }, () => ways).flat()) {
    page = await start();
    // (another port is another origin: what the test wrote there before is gone)
    await page.evaluate(([dir, target]) => localStorage.setItem(`pervidere.previewTarget:${dir}`, JSON.stringify(target)), [proj, `http://localhost:${appPort}`]);
    await page.reload();
    await page.locator(".pv-codev, .react-flow, .pv-rtree").first().waitFor({ timeout: 20000 });
    if (!(await page.locator("iframe.pv-preview__frame").isVisible())) await page.getByRole("button", { name: /^Show the Live preview/ }).click().catch(() => {});
    const at = where === "in its own window" ? await moveOut(page) : page;
    const inside = await frameIn(at);
    // (the breakpoint and Debug are kept: the first render may stop at once)
    const stopped = () => at.locator(".pv-pausedbar").isVisible();
    await until("the page draws or stops", async () => (await stopped()) || (await inside.locator("text=12 zł").isVisible({ timeout: 500 })), 20000);
    await page.keyboard.press("Control+p");
    await page.locator(".pv-quickopen").waitFor({ timeout: 5000 });
    await page.keyboard.type("Price.tsx");
    await Bun.sleep(400);
    await page.keyboard.press("Enter");
    await page.locator(".cm-pvBpGutter").first().waitFor({ timeout: 10000 });
    if (!(await page.locator(".cm-pvBp[data-kind=bp]").count())) {
      const line = (await page.locator(".cm-lineNumbers .cm-gutterElement").filter({ hasText: /^4$/ }).first().boundingBox())!;
      const gutter = (await page.locator(".cm-pvBpGutter").first().boundingBox())!;
      await page.mouse.click(gutter.x + gutter.width / 2, line.y + line.height / 2);
    }
    await at.evaluate(() => document.querySelector<HTMLElement>('[aria-label^="Debug:"][aria-pressed="false"]')?.click());
    await Bun.sleep(2500);
    // (the first click may only pick the component: Debug with nothing selected turns Inspect on)
    for (let i = 0; i < 4 && !(await stopped()); i++) {
      void inside.locator("p").click({ timeout: 1500 }).catch(() => {});
      await Bun.sleep(1500);
    }
    if (!(await until(`the page stops ${where}`, stopped, 15000))) {
      await shot(page, "not-stopped");
      break;
    }
    if (how === "window") {
      // its own red button: the preview comes back, and the app goes on
      await app!.evaluate(({ BrowserWindow }) => void setTimeout(() => BrowserWindow.getAllWindows().find((b) => b.webContents.getURL().endsWith("/preview-window.html"))!.close(), 0));
      check((await until("the window goes", async () => (await count()) === 1)) && (await until("the preview is back", () => page.locator("iframe.pv-preview__frame").isVisible())), "PW17 closing the preview's window with the page on a breakpoint brings it back");
      await app!.close();
      app = undefined;
      continue;
    }
    const pid = app!.process().pid!;
    const alive = () => { try { return process.kill(pid, 0); } catch { return false; } };
    const t = Date.now();
    await app!.evaluate(({ app, BrowserWindow }, how) => void setTimeout(() => (how === "quit" ? app.quit() : BrowserWindow.getAllWindows().find((b) => !b.webContents.getURL().endsWith("/preview-window.html"))!.close()), 0), how);
    while (alive() && Date.now() - t < 10000) await Bun.sleep(100);
    check(!alive(), `PW17 ${how === "quit" ? "Quit" : "closing the app"} with the page on a breakpoint ends it, the preview ${where} (${Date.now() - t} ms)`);
    if (alive()) app!.process().kill("SIGKILL");
    app = undefined;
  }
  check(!errors.length, `no errors on either page${errors.length ? `:\n${errors.join("\n")}` : ""}`);
} catch (e) {
  failures++;
  console.error(`✖ stopped: ${(e as Error).stack ?? e}`);
  if (app) for (const [i, p] of app.windows().entries()) await shot(p, `failure-${i}`).catch(() => {});
  if (errors.length) console.error(errors.join("\n"));
} finally {
  await app?.close().catch(() => {});
  for (const c of children) c.kill("SIGTERM");
  await Bun.sleep(500);
  rmSync(tmp, { recursive: true, force: true });
}
console.log(failures ? `✖ ${failures} failed` : "✔ preview window e2e passed");
process.exit(failures ? 1 : 0);
