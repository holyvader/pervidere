/**
 * The Mac's title bar (contract DESK-7) on Linux, headless: the real Electron shell with
 * PERVIDERE_TITLE_BAR=darwin, so its windows are made as on a Mac. There are no window buttons here: the
 * place they take (74 x 26 px) is checked to be free, and drawn into the pictures.
 *
 *   bun packages/desktop/e2e/titleBar.ts [outDir]     (needs what e2e/previewWindow.ts needs)
 */
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-title-bar-")));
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
const appPort = 5441;
children.push(spawn(join(viewer, "node_modules/.bin/vite"), ["--port", String(appPort), "--strictPort"], { cwd: proj, stdio: "ignore" }));
// the shell starts the sidecar itself, from source, as it starts the packaged one: its pipes are the debugger's
const bin = join(tmp, "sidecar.sh");
writeFileSync(bin, `#!/bin/sh\nexec bun "${join(repo, "packages/server/src/server.ts")}" --static "${vdist}" "$@"\n`, { mode: 0o755 });
await until("the app's dev server", async () => (await fetch(`http://localhost:${appPort}/`)).ok, 30000);

const userData = join(tmp, "electron");
const launch = () => _electron.launch({ executablePath: electronBin, args: ["--no-sandbox", `--user-data-dir=${userData}`, desktop], env: { ...process.env, HOME: tmp, XDG_CONFIG_HOME: data, PERVIDERE_SIDECAR_BIN: bin, PERVIDERE_FAKE_AGENT: "1", PERVIDERE_TITLE_BAR: "darwin", ELECTRON_DISABLE_SECURITY_WARNINGS: "1" }, timeout: 30000 });
let app: ElectronApplication | undefined;
const shot = async (p: Page, name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await p.screenshot({ path: join(outDir, `${name}.png`) }));
const wins = () => app!.windows().filter((p) => p.url().endsWith("/preview-window.html"));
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
async function moveOut(page: Page): Promise<Page> {
  await page.getByRole("button", { name: "Move the Live preview to a new window" }).click();
  await until("the window opens", async () => wins().length === 1);
  const w = wins()[0]!;
  w.on("pageerror", (e) => errors.push(`${e.message}\n${e.stack}`));
  await w.locator(".pv-preview-window .pv-preview__bar").waitFor({ timeout: 10000 });
  return w;
}


/** Where the buttons would be, `mid` px down: what of the app is under them, and drawn for the picture. */
const under = (p: Page, mid: number) =>
  p.evaluate((mid) => {
    const hit = new Set<string>();
    for (let x = 10; x <= 74; x += 4)
      for (const el of document.elementsFromPoint(x, mid)) {
        const r = el.getBoundingClientRect();
        if (r.width < 400) hit.add(el.outerHTML.slice(0, 80));
      }
    const lights = document.createElement("div");
    lights.id = "e2e-lights";
    lights.innerHTML = ["#ff5f57", "#febc2e", "#28c840"].map((c, i) => `<i style="position:fixed;z-index:9999;pointer-events:none;width:14px;height:14px;border-radius:50%;background:${c};top:${mid - 7}px;left:${12 + 23 * i}px"></i>`).join("");
    document.getElementById("e2e-lights")?.remove();
    document.body.append(lights);
    return [...hit];
  }, mid);
/** What can be used in the top `h` px and would move the window instead. */
const dead = (p: Page, h: number) =>
  p.evaluate((h) => {
    const region = (el: Element) => (getComputedStyle(el) as unknown as { webkitAppRegion: string }).webkitAppRegion;
    return [...document.querySelectorAll("button, a, input, [role=button], [role=menuitem]")]
      .filter((el) => ((r) => r.width > 0 && r.top < h && r.bottom > 0)(el.getBoundingClientRect()))
      .filter((el) => { for (let e: Element | null = el; e; e = e.parentElement) if (region(e) === "no-drag") return false; return true; })
      .map((el) => el.getAttribute("aria-label") ?? el.textContent);
  }, h);
const strip = (p: Page) => p.evaluate(() => ((s) => [(s as unknown as { webkitAppRegion: string }).webkitAppRegion, s.height, s.position].join())(getComputedStyle(document.body, "::before")));
const size = (wh: [number, number]) => app!.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]!.setContentSize(w, h), wh);

try {
  const page = await start();
  await page.evaluate(([dir, target]) => localStorage.setItem(`pervidere.previewTarget:${dir}`, JSON.stringify(target)), [proj, `http://localhost:${appPort}`]);
  await page.reload();
  await page.locator(".pv-codev, .react-flow, .pv-rtree").first().waitFor({ timeout: 20000 });
  check((await page.getAttribute("body", "data-window-buttons")) === "app", "DESK-7 the page knows the buttons are over it, after a reload too");
  check((await strip(page)) === "drag,38px,fixed", `DESK-7 the top bar moves the window (${await strip(page)})`);
  for (const wh of [[1600, 1000], [1000, 640]] as [number, number][]) {
    await size(wh);
    await page.waitForTimeout(400);
    const hit = await under(page, 19);
    check(!hit.length, `DESK-7 at ${wh.join(" x ")} nothing is under the buttons ${hit.join(" ")}`);
    const lost = await dead(page, 38);
    check(!lost.length, `DESK-7 at ${wh.join(" x ")} everything in the bar can be pressed ${lost.join(", ")}`);
    check(await page.evaluate(() => ((b) => b.scrollWidth <= b.clientWidth)(document.querySelector("[data-topbar]")!)), `at ${wh.join(" x ")} the bar's content fits`);
    await shot(page, `app-${wh[0]}`);
  }
  await size([1600, 1000]);
  await page.keyboard.press("Control+,");
  const settings = page.getByRole("dialog").first();
  await settings.waitFor();
  await page.waitForTimeout(400);
  check((await settings.boundingBox())!.y >= 38, "DESK-7 Settings opens under the buttons");
  await shot(page, "settings");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: /^Show the Live preview/ }).click();
  await (await frameIn(page)).waitForSelector("text=12 zł", { timeout: 20000 });
  const w = await moveOut(page);
  await until("its page knows too", async () => (await w.getAttribute("body", "data-window-buttons")) === "preview");
  await w.waitForTimeout(800);
  check((await strip(w)) === "drag,32px,fixed", `DESK-7 its strip moves the window (${await strip(w)})`);
  check((await w.locator(".pv-window-title").innerText()) === "Live preview · shop", "DESK-7 the strip has the window's name");
  check((await w.locator(".pv-preview__bar").boundingBox())!.y === 32, "DESK-7 the preview's own bar is under the strip");
  const hit = await under(w, 16);
  check(!hit.length, `DESK-7 nothing is under the buttons ${hit.join(" ")}`);
  const frame = (await w.locator("iframe.pv-preview__frame").boundingBox())!;
  const inner = await w.evaluate(() => innerHeight);
  check(frame.y + frame.height <= inner, `the page isn't cut at the bottom (${frame.y + frame.height} of ${inner})`);
  await shot(w, "preview");

  // full screen: the buttons go, and so does their room
  await app!.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((b) => !b.webContents.getURL().endsWith("/preview-window.html"))!;
    win.isFullScreen = () => true;
    win.emit("enter-full-screen");
  });
  await until("full screen reaches the page", async () => (await page.getAttribute("body", "data-window-buttons")) === null);
  check((await page.evaluate(() => getComputedStyle(document.querySelector("[data-topbar]")!).paddingLeft)) === "12px", "DESK-7 in full screen the bar starts at the edge");
  check((await w.getAttribute("body", "data-window-buttons")) === "preview", "…and the other window keeps its own");
  check(!errors.length, `no errors in the pages ${errors.join("\n")}`);
} catch (e) {
  failures++;
  console.error(e);
} finally {
  await app?.evaluate(({ app }) => app.exit(0)).catch(() => {});
  for (const c of children) c.kill();
  rmSync(tmp, { recursive: true, force: true });
}
console.log(failures ? `${failures} failed` : "all passed");
process.exit(failures ? 1 : 0);
