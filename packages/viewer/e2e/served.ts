/**
 * A server's endpoints, end to end, in Chromium against the Vite dev server: the scanner tests'
 * "express" app, scanned, served on PORT (default 5625). An endpoint from the Explorer's routes to its
 * Call tree, the file's list of endpoints, one alone and the whole file again, no Render tree and no
 * Live preview, right-clicks (mouse and ⇧F10) on the headline and a row.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/served.ts [outDir]   (KEEP=1 leaves server and folder)
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { chromium, type Locator, type Page } from "playwright-core";
import { BACKEND_PROJECTS } from "../../scanner/test/backendFixtures.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5625);
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";
let url = process.env.VIEWER_URL ?? `http://localhost:${port}/`;
let server: ChildProcess | undefined;
let tmp: string | undefined;

if (!process.env.VIEWER_URL) {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-served-e2e-")));
  const project = join(tmp, "shop-api");
  for (const [path, text] of Object.entries(BACKEND_PROJECTS.express!)) {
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
  const text = async (l: Locator) => (await l.innerText()).replace(/\s+/g, " ").trim();
  const row = page.locator('[data-xsection="routes"] [role=treeitem][data-id="route:GET /api/articles"]');
  await row.waitFor();
  check(/1 table/.test(await text(row)), "the Explorer says how many tables an endpoint uses", await text(row));
  const rowMenu = await menuOf(row);
  check(has(rowMenu, ["Show its calls and database fields"]), "an endpoint's menu in the Explorer", rowMenu);
  await menu.getByRole("menuitem", { name: /Show its calls/ }).click();
  const section = page.getByRole("region", { name: "Endpoints it answers" });
  await section.waitFor({ timeout: 10000 });
  const head = section.locator(".pv-endpoints__head");
  check((await text(head)) === "Answers GET /api/articles, 1 of 3 endpoints", "the file's endpoints, the one asked for picked", await text(head));
  const db = page.getByRole("region", { name: "Database" });
  check((await text(db.locator('[data-table="prisma:Article"]'))) === "Article slug, title reads", "SERVED-1 its own database fields", await text(db));
  const tree = page.locator(".pv-calls__code");
  check(!/\bfind\b/.test(await text(tree)), "the other endpoints' calls aren't in its call tree", await text(tree));
  await shot("served");
  const one = section.locator('[data-route="route:DELETE /api/articles/:slug/comments/:id"]');
  await one.focus();
  await page.keyboard.press("Enter");
  check((await one.getAttribute("aria-selected")) === "true" && /auth/.test(await text(tree)) && /reindex/.test(await text(page.getByRole("region", { name: "Endpoints", exact: true }))), "another one by keyboard: its middleware and the request it sends", await text(tree));
  const oneMenu = await menuOf(one, "keyboard");
  check(has(oneMenu, ["Show the whole file", "Ask Claude"]), "an endpoint's row menu (⇧F10)", oneMenu);
  await menu.getByRole("menuitem", { name: /Show the whole file/ }).click();
  check((await text(head)) === "Answers 3 endpoints", "the whole file again", await text(head));
  const headMenu = await menuOf(head);
  check(has(headMenu, ["Show the whole file", "Copy as text"]), "the headline's menu", headMenu);
  await page.keyboard.press("Escape");
  await shot("served-file");
  check(await page.getByRole("radio", { name: /Render tree/ }).first().isDisabled(), "SERVED-2 no render tree for a server's file");
  check(await page.getByRole("button", { name: /No Live preview/ }).first().isDisabled(), "SERVED-2 no live preview for a server");
  await row.click();
  await page.evaluate(() => (window as any).__pv.getState().setDetailsOpen(true));
  await page.waitForTimeout(500);
  await shot("served-details");
  check(errors.length === 0, "no errors in the page", errors);
} catch (e) {
  fail(String(e));
  await shot("served-failure");
}
check(errors.length === 0, "no page errors", errors);
await browser.close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
