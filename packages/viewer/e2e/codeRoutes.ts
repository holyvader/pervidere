/**
 * Routes written in code, end to end, in Chromium against the Vite dev server: the scanner tests'
 * "router-object" app (a React Router router object), scanned, served on PORT (default 5623). The
 * Routes section's tree, a route opened at the line it's written on, its right-click menu (mouse and
 * ⇧F10).
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/codeRoutes.ts [outDir]   (KEEP=1 leaves server and folder; APP=<folder> takes another app, pictures only)
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { chromium, type Locator, type Page } from "playwright-core";
import { CODE_ROUTE_PROJECTS } from "../../scanner/test/codeRoutesFixtures.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5623);
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";
let url = process.env.VIEWER_URL ?? `http://localhost:${port}/`;
let server: ChildProcess | undefined;
let tmp: string | undefined;

if (!process.env.VIEWER_URL) {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-code-routes-e2e-")));
  const project = join(tmp, "router-app");
  if (process.env.APP) cpSync(process.env.APP, project, { recursive: true });
  else
    for (const [path, text] of Object.entries(CODE_ROUTE_PROJECTS["router-object"]!)) {
      mkdirSync(dirname(join(project, path)), { recursive: true });
      writeFileSync(join(project, path), text);
    }
  const snapshots = join(tmp, "snapshots");
  mkdirSync(snapshots, { recursive: true });
  execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), project, "--no-types", "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });
  server = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env: { ...process.env, PERVIDERE_SNAPSHOTS: snapshots }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  url = `http://localhost:${port}/`;
  process.on("exit", () => {
    if (keep) return console.log(`(KEEP=1: server pid ${server!.pid} on ${url}, folder ${tmp})`);
    try {
      process.kill(-server!.pid!, "SIGTERM");
    } catch {
      /* gone */
    }
    rmSync(tmp!, { recursive: true, force: true });
  });
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(`${url}api/snapshots`)).ok) break;
    } catch {
      /* not yet */
    }
    await Bun.sleep(200);
  }
}

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page: Page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 2 });
// the Details in front: the assistant is on the right by default
await page.addInitScript(() => localStorage.getItem("pervidere.agentOpen") ?? localStorage.setItem("pervidere.agentOpen", "false"));
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
let failed = 0;
const fail = (msg: string) => {
  failed++;
  console.error(`✖ ${msg}`);
};
const ok = (msg: string) => console.log(`✓ ${msg}`);
const check = (cond: boolean, msg: string, detail?: unknown) => (cond ? ok(msg) : fail(`${msg}${detail === undefined ? "" : ` — got ${JSON.stringify(detail)}`}`));
const menu = page.locator("[role=menu]").last();
const shot = async (name: string) => outDir && (await page.screenshot({ path: join(outDir, `${name}.png`) }));

/** The open menu's entries (their text), after a right-click or ⇧F10 on `target`. */
async function menuOf(target: Locator, how: "mouse" | "keyboard" = "mouse"): Promise<string[]> {
  if (await menu.isVisible()) await page.keyboard.press("Escape");
  if (how === "mouse") await target.click({ button: "right" });
  else {
    await target.focus();
    await page.keyboard.press("Shift+F10");
  }
  await menu.waitFor({ state: "visible", timeout: 3000 });
  return (await menu.locator("[role=menuitem]").allInnerTexts()).map((t) => t.trim().split("\n")[0]!.trim());
}

const has = (got: string[], want: string[]) => want.every((w) => got.some((g) => g.startsWith(w)));

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 20000 });
  // let the start-up refresh settle
  for (let t = 0, seen = false; t < 60; t++) {
    const phase = await page.evaluate(() => (window as any).__pv.getState().scan?.phase);
    if (phase) seen = true;
    if ((seen && ["typed", "done", "failed", "cancelled"].includes(phase)) || (!seen && t >= 8)) break;
    await page.waitForTimeout(500);
  }
  await page.getByRole("tab", { name: /^Explorer/ }).waitFor({ timeout: 20000 });
  const routes = page.locator('[data-xsection="routes"]');
  await routes.waitFor();
  const row = (id: string) => routes.locator(`[role=treeitem][data-id="route:${id}"]`);
  await shot("code-routes");
  if (!process.env.APP) {
    await row("/").waitFor({ timeout: 10000 });
    if (!(await row("/users").isVisible())) await row("/").locator(".pv-tree__chev").click();
    await row("/users").waitFor({ timeout: 5000 });
    const names = await routes.locator(".pv-tree__name").allInnerTexts();
    check(["index", "users", "users/:id", "admin/*", "old"].every((n) => names.includes(n)), "the routes nest under their layout, each by its own part", names);
    check((await row("/users").locator(".pv-tree__req").innerText()).trim() === "1 req", "a route object's loader counts as its request");
    const byMouse = await menuOf(row("/users"));
    const byKey = await menuOf(row("/users"), "keyboard");
    check(has(byMouse, ["Show details", "Show code", "Show endpoints (1)"]) && byKey.join() === byMouse.join(), "a route's menu, by the mouse and the keyboard", { byMouse, byKey });
    await page.keyboard.press("Escape");
    await menuOf(row("/users"));
    await menu.getByRole("menuitem", { name: "Show code" }).click();
    const file = page.locator(".cm-content").first();
    await file.waitFor({ timeout: 10000 });
    const at = await page.evaluate(() => ({ cursor: document.querySelector(".cm-activeLine")?.textContent }));
    check(/paths\.users\.list, lazy/.test(at.cursor ?? "") && (await file.innerText()).includes("createBrowserRouter"), "ROUTE-3 opening a route shows the line it's written on", at);
    await shot("code-routes-code");
  }
} catch (e) {
  fail(String(e));
  await shot("code-routes-failure");
}
check(errors.length === 0, "no page errors", errors);
await browser.close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
