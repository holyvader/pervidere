/**
 * Endpoints per route (CT1) end to end, in Chromium against the Vite dev server: a copy of
 * packages/fixtures/endpoints-app, scanned, served on PORT (default 5606). The Routes section's
 * "N requests" and right-click → Show endpoints; the route's Call tree with its Endpoints section
 * (headline, rows, a row unfolded into call paths, a step opening the code); right-clicks on the
 * headline, a row (mouse and ⇧F10) and a step; Find usages across routes; Requests per route (sort,
 * filter, right-click); the Render tree's section; the details' Backend requests line.
 * VIEWER_URL=<url> uses a running server instead (its snapshot must be endpoints-app's).
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/endpoints.ts [outDir]   (KEEP=1 leaves server and folder)
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Locator, type Page } from "playwright-core";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5606);
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";
let url = process.env.VIEWER_URL ?? `http://localhost:${port}/`;
let server: ChildProcess | undefined;
let tmp: string | undefined;

if (!process.env.VIEWER_URL) {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "rae-endpoints-e2e-")));
  const project = join(tmp, "endpoints-app");
  cpSync(join(repo, "packages/fixtures/endpoints-app"), project, { recursive: true, filter: (p) => !p.includes(".explorer") });
  const snapshots = join(tmp, "snapshots");
  mkdirSync(snapshots, { recursive: true });
  execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), project, "--no-types", "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });
  server = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env: { ...process.env, RAE_SNAPSHOTS: snapshots }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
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
  await page.waitForFunction(() => (window as any).__rae?.getState().snapshot, null, { timeout: 20000 });
  // let the start-up refresh settle
  for (let t = 0, seen = false; t < 60; t++) {
    const phase = await page.evaluate(() => (window as any).__rae.getState().scan?.phase);
    if (phase) seen = true;
    if ((seen && ["typed", "done", "failed", "cancelled"].includes(phase)) || (!seen && t >= 8)) break;
    await page.waitForTimeout(500);
  }
  await page.getByRole("tab", { name: /^Explorer/ }).waitFor({ timeout: 20000 });
  const routes = page.locator('[data-xsection="routes"]');
  await routes.waitFor();
  // 1. the route tree: "N requests" per route
  const tripRow = routes.locator('[role=treeitem][data-id="route:/trips/[id]"]');
  await tripRow.waitFor({ timeout: 10000 }).catch(() => {});
  if (!(await tripRow.isVisible())) {
    // (routes nest under the root route: open it)
    await routes.locator('[role=treeitem][data-id="route:/"]').locator(".rae-tree__chev").click();
  }
  await tripRow.waitFor({ timeout: 5000 });
  check((await tripRow.locator(".rae-tree__req").innerText()).trim() === "6 requests", "the Routes section says 6 requests for /trips/[id]", await tripRow.locator(".rae-tree__req").innerText());
  // 2. right-click → Show endpoints
  const routeMenu = await menuOf(tripRow);
  check(has(routeMenu, ["Show details", "Show endpoints (6)"]), "a route's menu has Show endpoints (6)", routeMenu);
  await menu.getByRole("menuitem", { name: /Show endpoints/ }).click();
  const section = page.locator(".rae-calls .rae-endpoints");
  await section.waitFor({ timeout: 8000 });
  const head = section.locator(".rae-endpoints__head");
  check((await head.innerText()).includes("6 backend requests (4 on load, 2 on actions) · 3 server, 4 client"), "the Call tree's Endpoints headline", await head.innerText());
  const rows = section.locator(".rae-endpoints__row");
  check((await rows.count()) === 6, "six endpoint rows", await rows.count());
  const firstRow = await rows.nth(0).innerText();
  check(/GET\s+\/api\/session\s+×1\s+client\s+on load/.test(firstRow.replace(/\n/g, " ")), "a row: method, URL, count, client, on load", firstRow);
  await shot("endpoints-call-tree");
  // 3. unfold a row: the call paths, each step a button
  const byId = section.locator('.rae-endpoints__row[data-key="GET /trips/{}"]');
  await byId.click();
  const paths = section.locator(".rae-endpoints__path");
  check((await paths.count()) === 2, "GET /trips/{id} unfolds into its two call paths", await paths.count());
  const steps = await paths.nth(1).locator(".rae-endpoints__step").allInnerTexts();
  check(steps.join(" → ") === "/trips/[id] → <TripPage />:10 → <BookingPanel />:10 → TripService.get():10", "a path's steps with their lines", steps);
  await shot("endpoints-paths");
  // 4. right-clicks: headline, row (mouse, ⇧F10), step
  const headMenu = await menuOf(head);
  check(has(headMenu, ["Show the route's details", "Show all call sites", "Collapse all", "Copy summary as text", "Copy summary as Markdown table", "Ask Claude about these requests"]), "the headline's menu", headMenu);
  const rowMenu = await menuOf(byId);
  check(has(rowMenu, ["Show call sites (2)", "Open the call", "Find usages of this endpoint across routes", "Copy", "Ask Claude about this endpoint"]), "an endpoint row's menu", rowMenu);
  await menu.getByRole("menuitem", { name: /^Copy/ }).hover();
  await page.waitForTimeout(300);
  const copyItems = (await page.locator("[role=menu]").last().locator("[role=menuitem]").allInnerTexts()).map((t) => t.trim());
  check(has(copyItems, ["URL", "Method and URL", "As curl template", "Call paths"]), "the row's Copy ▸", copyItems);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  const keyMenu = await menuOf(byId, "keyboard");
  check(has(keyMenu, ["Show call sites (2)"]), "⇧F10 on a row opens its menu", keyMenu);
  const step = paths.nth(1).locator(".rae-endpoints__step").nth(2);
  const stepMenu = await menuOf(step);
  check(has(stepMenu, ["Show details", "Open at this call", "Copy path", "Ask Claude"]), "a path step's menu: the element menu with Open at this call", stepMenu);
  await page.keyboard.press("Escape");
  // 5. Find usages across routes
  const session = section.locator('.rae-endpoints__row[data-key="GET /api/session"]');
  await menuOf(session);
  await menu.getByRole("menuitem", { name: /Find usages/ }).click();
  const usages = section.locator(".rae-endpoints__usages .rae-endpoints__step");
  check((await usages.allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim()).join(", ") === "/ ×1, /trips/[id] ×1", "Find usages lists the routes calling it", await usages.allInnerTexts());
  // 6. a step opens its code
  await step.click();
  await page.waitForTimeout(600);
  const code = await page.evaluate(() => (window as any).__rae.getState().codeView?.stack?.[0]);
  check(code?.id === "components/BookingPanel.tsx#BookingPanel" && code?.line === 10, "a step opens its file at the line", code);
  await page.keyboard.press("Escape");
  // 7. Requests per route: sort, filter, right-click
  await routes.locator(".rae-xsection__head").hover();
  await routes.getByRole("button", { name: "Requests per route" }).click();
  const table = routes.locator(".rae-reqs__table");
  await table.waitFor();
  const firstCol = async () => (await table.locator("tbody tr td.rae-reqs__url").allInnerTexts()).map((t) => t.trim());
  check((await firstCol()).join(",") === "/trips/[id],/,/api/session", "Requests per route: most requests first", await firstCol());
  await table.getByRole("button", { name: /^Route/ }).click();
  check((await firstCol()).join(",") === "/,/api/session,/trips/[id]", "sorted by URL", await firstCol());
  await routes.getByLabel("Filter routes").fill("post");
  check((await firstCol()).join(",") === "/trips/[id]", "filtered by an endpoint's text", await firstCol());
  await shot("requests-per-route");
  const trMenu = await menuOf(table.locator("tbody tr").first());
  check(has(trMenu, ["Show details", "Show endpoints (6)"]), "a route row's menu in Requests per route", trMenu);
  await page.keyboard.press("Escape");
  const areaMenu = await menuOf(routes.locator(".rae-reqs__empty, .rae-reqs").first());
  check(has(areaMenu, ["Sort by", "Copy as Markdown table"]), "the list's empty area menu", areaMenu);
  await page.keyboard.press("Escape");
  await routes.getByLabel("Filter routes").fill("");
  await routes.getByRole("button", { name: "Show the route tree" }).click();
  // 8. the Render tree of the page file has the section too
  await page.evaluate(() => {
    const st = (window as any).__rae.getState();
    st.setFileView("tree");
    st.setViewMode("tree");
  });
  const treeSection = page.locator(".rae-rtree .rae-endpoints, [aria-label='Render tree'] ~ .rae-endpoints, .rae-view .rae-endpoints").first();
  await treeSection.waitFor({ timeout: 8000 });
  check((await treeSection.locator(".rae-endpoints__summary").innerText()).startsWith("6 backend requests"), "the Render tree of the route's page shows its endpoints");
  await shot("endpoints-render-tree");
  // 9. the details' Backend requests line
  await page.evaluate(() => (window as any).__rae.getState().inspect?.("route:/trips/[id]"));
  const line = page.locator(".rae-route-reqs");
  await line.waitFor({ timeout: 5000 }).catch(() => {});
  if (await line.isVisible()) {
    check((await line.innerText()).startsWith("6 backend requests"), "the details' Backend requests line");
    const lineMenu = await menuOf(line);
    check(has(lineMenu, ["Show endpoints (6)", "Copy summary as text", "Copy summary as Markdown table", "Ask Claude about these requests"]), "the Backend requests line's menu", lineMenu);
    await page.keyboard.press("Escape");
    await shot("route-details");
  } else fail("the route's details didn't show a Backend requests line");
} catch (e) {
  fail(String(e));
  await shot("endpoints-failure");
}
check(errors.length === 0, "no page errors", errors);
await browser.close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
