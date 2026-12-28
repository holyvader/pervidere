/**
 * What a route does with the database, end to end, in Chromium against the Vite dev server: the
 * scanner tests' "prisma" app, scanned, served on PORT (default 5624). A route's Call tree with its
 * Database section (tables, fields, badges), a field opening its call, the schema opened in Code,
 * right-clicks (mouse and ⇧F10) on the headline, a table, a field and a database call's row.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/database.ts [outDir]   (KEEP=1 leaves server and folder)
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { chromium, type Locator, type Page } from "playwright-core";
import { DB_PROJECTS } from "../../scanner/test/databaseFixtures.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5624);
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";
let url = process.env.VIEWER_URL ?? `http://localhost:${port}/`;
let server: ChildProcess | undefined;
let tmp: string | undefined;

if (!process.env.VIEWER_URL) {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-database-e2e-")));
  const project = join(tmp, "router-app");
  for (const [path, text] of Object.entries(DB_PROJECTS.prisma!)) {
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
  const row = routes.locator('[role=treeitem][data-id="route:/api/posts/[slug]"]');
  for (const up of ["route:/", "route:/api/posts"]) if (!(await row.isVisible())) await routes.locator(`[role=treeitem][data-id="${up}"]`).locator(".pv-tree__chev").click();
  await row.click();
  const line = page.locator(".pv-route-reqs", { hasText: "reads 3 tables" });
  await line.waitFor({ timeout: 5000 });
  const lineMenu = await menuOf(line, "keyboard");
  check(has(lineMenu, ["Show the tables (3)", "Copy as Markdown table"]), "the details' Database line and its menu (⇧F10)", lineMenu);
  await page.keyboard.press("Escape");
  await line.click();
  const section = page.getByRole("region", { name: "Database" });
  await section.waitFor({ timeout: 10000 });
  const text = async (l: Locator) => (await l.innerText()).replace(/\s+/g, " ").trim();
  check((await text(section.locator(".pv-endpoints__head"))) === "Database reads 3 tables, writes 1 table", "DB-3 the headline says how many tables the route reads and writes", await text(section.locator(".pv-endpoints__head")));
  const post = section.locator('[data-table="prisma:Post"]');
  check((await text(post)) === "Post all 6 fields writes reads", "a table's row: its fields, writes, reads", await text(post));
  await shot("database");
  const user = section.locator('[data-table="prisma:User"]');
  await user.click();
  const fields = section.locator(".pv-db__field");
  check((await fields.allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim()).join(" · ") === "id Int reads · name String? reads", "unfolded: each field with its type", await fields.allInnerTexts());
  const headMenu = await menuOf(section.locator(".pv-endpoints__head"), "keyboard");
  check(has(headMenu, ["Show every table's fields", "Copy as Markdown table", "Ask Claude"]), "the headline's menu (⇧F10)", headMenu);
  const tableMenu = await menuOf(post);
  check(has(tableMenu, ["Show the fields", "Open in the schema", "Routes that use it (3)", "Calls that use it (6)", "Ask Claude"]), "a table's menu", tableMenu);
  const fieldMenu = await menuOf(fields.first(), "keyboard");
  check(has(fieldMenu, ["Open the call", "Open in the schema", "Routes that use it"]), "a field's menu (⇧F10)", fieldMenu);
  await menu.getByRole("menuitem", { name: /Open in the schema/ }).click();
  await page.locator(".cm-content").first().waitFor({ timeout: 10000 });
  await page.waitForFunction(() => /id\s+Int\s+@id/.test(document.querySelector(".cm-activeLine")?.textContent ?? ""), null, { timeout: 5000 }).catch(() => {});
  check(/id\s+Int\s+@id/.test((await page.locator(".cm-activeLine").first().innerText()) ?? ""), "the schema opens at the field", await page.locator(".cm-activeLine").first().innerText());
  await shot("database-schema");
  // a function: its database call is a row of its Call tree
  await page.evaluate(() => (window as any).__pv.getState().setDetailsOpen(true));
  await row.click();
  await line.click();
  await page.getByRole("button", { name: "Expand all" }).first().click().catch(() => {});
  const call = page.locator(".pv-calls__row", { hasText: "findUnique" }).first();
  await call.waitFor({ timeout: 5000 });
  check(/post ?\. ?findUnique ?\(\) ?; ?\/\/ reads all fields \+ author: id, name \+ tags: all fields · where slug/.test(await text(call)), "a database call in the tree, in words", await text(call));
  const callMenu = await menuOf(call);
  check(has(callMenu, ["Open the call", "Open in the schema", "Copy what it does"]), "a database call's menu", callMenu);
  await page.keyboard.press("Escape");
  await shot("database-calls");
} catch (e) {
  fail(String(e));
  await shot("database-failure");
}
check(errors.length === 0, "no page errors", errors);
await browser.close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
