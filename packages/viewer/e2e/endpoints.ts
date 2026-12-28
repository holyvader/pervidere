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
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-endpoints-e2e-")));
  const project = join(tmp, "endpoints-app");
  cpSync(join(repo, "packages/fixtures/endpoints-app"), project, { recursive: true, filter: (p) => !p.includes(".explorer") });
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
  // 1. the route tree: "N requests" per route
  const tripRow = routes.locator('[role=treeitem][data-id="route:/trips/[id]"]');
  await tripRow.waitFor({ timeout: 10000 }).catch(() => {});
  if (!(await tripRow.isVisible())) {
    // (routes nest under the root route: open it)
    await routes.locator('[role=treeitem][data-id="route:/"]').locator(".pv-tree__chev").click();
  }
  await tripRow.waitFor({ timeout: 5000 });
  check((await tripRow.locator(".pv-tree__req").innerText()).trim() === "6 req", "the Routes section says 6 req for /trips/[id]", await tripRow.locator(".pv-tree__req").innerText());
  check((await tripRow.locator(".pv-tree__name").innerText()) === "trips/[id]", "a route shows only its part below its parent", await tripRow.locator(".pv-tree__name").innerText());
  // the section's top edge resizes it: drag, keyboard, right-click; kept over a reload
  const sash = routes.locator(".pv-xsection__sash");
  const height = async () => Math.round((await routes.boundingBox())!.height);
  const h0 = await height();
  const at = (await sash.boundingBox())!;
  await page.mouse.move(at.x + 60, at.y + at.height / 2);
  await page.mouse.down();
  await page.mouse.move(at.x + 60, at.y + at.height / 2 - 150, { steps: 5 });
  await page.mouse.up();
  const h1 = await height();
  check(Math.abs(h1 - h0 - 150) <= 2, "dragging the Routes edge up 150 px makes it 150 px taller", [h0, h1]);
  await shot("routes-resized");
  await sash.focus();
  await page.keyboard.press("ArrowDown");
  check(Math.abs(h1 - (await height()) - 24) <= 2, "↓ on the edge makes it 24 px shorter", await height());
  const h2 = await height();
  await page.reload();
  await tripRow.waitFor({ timeout: 20000 });
  check(Math.abs((await height()) - h2) <= 2, "the height is kept over a reload", [h2, await height()]);
  // Files closed: nothing above to share with, and Routes takes the room
  const files = page.locator('[data-xsection="files"] .pv-xsection__toggle');
  await files.click();
  check(!(await sash.isVisible()), "no edge to drag with the section above closed");
  await files.click();
  const sashMenu = await menuOf(sash, "keyboard");
  check(has(sashMenu, ["Reset the heights"]), "the edge's menu", sashMenu);
  await menu.getByRole("menuitem", { name: /Reset the heights/ }).click();
  check(Math.abs((await height()) - h0) <= 2, "Reset the heights", [h0, await height()]);
  // Libraries, once open, has its own edge
  const libraries = page.locator('[data-xsection="libraries"]');
  check(!(await libraries.locator(".pv-xsection__sash").isVisible()), "a closed last section has no edge to drag");
  await libraries.locator(".pv-xsection__toggle").click();
  const l0 = (await libraries.boundingBox())!;
  await page.mouse.move(l0.x + 60, l0.y);
  await page.mouse.down();
  await page.mouse.move(l0.x + 60, l0.y - 60, { steps: 3 });
  await page.mouse.up();
  check(Math.abs((await libraries.boundingBox())!.height - l0.height - 60) <= 2, "dragging the Libraries edge up 60 px makes it 60 px taller", [l0.height, (await libraries.boundingBox())!.height]);
  await shot("libraries-resized");
  await libraries.locator(".pv-xsection__sash").dblclick();
  check(Math.abs((await libraries.boundingBox())!.height - l0.height) <= 2, "a double-click resets it");
  await libraries.locator(".pv-xsection__toggle").click();
  // 2. right-click → Show endpoints
  const routeMenu = await menuOf(tripRow);
  check(has(routeMenu, ["Show details", "Show endpoints (6)"]), "a route's menu has Show endpoints (6)", routeMenu);
  await menu.getByRole("menuitem", { name: /Show endpoints/ }).click();
  const section = page.locator(".pv-calls .pv-endpoints");
  await section.waitFor({ timeout: 8000 });
  const head = section.locator(".pv-endpoints__head");
  check((await head.innerText()).includes("6 backend requests (4 on load, 2 on actions) · 3 server, 4 client"), "the Call tree's Endpoints headline", await head.innerText());
  const rows = section.locator(".pv-endpoints__row");
  check((await rows.count()) === 6, "six endpoint rows", await rows.count());
  const firstRow = await rows.nth(0).innerText();
  check(/GET\s+\/api\/session\s+from NavBar\s+client\s+on load/.test(firstRow.replace(/\n/g, " ")), "a row: method, URL, where it starts, client, on load", firstRow);
  await shot("endpoints-call-tree");
  // 3. unfold a row: a line per call under the component that starts it; a line unfolds into its steps
  const byId = section.locator('.pv-endpoints__row[data-key="GET /trips/{}"]');
  await byId.click();
  const groups = section.locator(".pv-endpoints__group");
  check((await groups.count()) === 2, "GET /trips/{id} starts in two components", await groups.count());
  const booking = groups.nth(1);
  const flat = async (l: Locator) => (await l.innerText()).replace(/\s+/g, " ").trim();
  check((await flat(booking)) === "Starts in <BookingPanel /> inside 1 component TripService.get() sends it at line 10 client on action", "one line per call, the start component once", await flat(booking));
  await booking.locator("button.pv-endpoints__chip").click();
  check((await flat(booking.locator(".pv-endpoints__around"))) === "<TripPage />", "the chip lists the components around it", await flat(booking));
  await booking.locator("button.pv-endpoints__chip").click();
  const way = booking.locator(".pv-endpoints__way");
  await way.focus();
  await page.keyboard.press("Enter");
  const steps = await booking.locator(".pv-endpoints__trace .pv-endpoints__step").allInnerTexts();
  check(steps.map((t) => t.replace(/\s+/g, " ")).join(" → ") === "<BookingPanel /> BookingPanel.tsx:10 → TripService.get() api.ts:10", "a line's steps with their files and lines", steps);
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
  const wayMenu = await menuOf(way);
  check(has(wayMenu, ["Hide the steps", "Open the call", "Copy call path", "Ask Claude about this call"]), "a call line's menu", wayMenu);
  const wayKeyMenu = await menuOf(way, "keyboard");
  check(has(wayKeyMenu, ["Hide the steps"]), "⇧F10 on a call line opens its menu", wayKeyMenu);
  const chipMenu = await menuOf(booking.locator("button.pv-endpoints__chip"));
  check(has(chipMenu, ["Show details", "Copy path"]), "the start component's line has its menu", chipMenu);
  const step = booking.locator(".pv-endpoints__trace .pv-endpoints__step").first();
  const stepMenu = await menuOf(step);
  check(has(stepMenu, ["Show details", "Open at this call", "Copy path", "Ask Claude"]), "a path step's menu: the element menu with Open at this call", stepMenu);
  await page.keyboard.press("Escape");
  // 5. Find usages across routes
  const session = section.locator('.pv-endpoints__row[data-key="GET /api/session"]');
  await menuOf(session);
  await menu.getByRole("menuitem", { name: /Find usages/ }).click();
  const usages = section.locator(".pv-endpoints__usages .pv-endpoints__step");
  check((await usages.allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim()).join(", ") === "/ ×1, /trips/[id] ×1", "Find usages lists the routes calling it", await usages.allInnerTexts());
  // 6. a step opens its code
  await step.click();
  await page.waitForTimeout(600);
  const code = await page.evaluate(() => { const c = (window as any).__pvCode.useCodeEditor.getState(); return { file: c.active, line: c.caret[c.active]?.line, dialogs: document.querySelectorAll("[role=dialog]").length }; });
  check(code.file === "components/BookingPanel.tsx" && code.line === 10 && code.dialogs === 0, "a step opens its file at the line, in the Code view", code);
  // 6b. quick open: a path with its line opens the file there
  await page.keyboard.press("Control+p");
  const quick = page.locator(".pv-quickopen input");
  await quick.fill("components/BookingPanel.tsx:7");
  const hit = page.locator(".pv-quickopen [role=option]").first();
  check(/BookingPanel\.tsx[\s\S]*line 7/.test(await hit.innerText()), "quick open says the line it goes to", await hit.innerText());
  await shot("quick-open-line");
  await quick.press("Enter");
  await page.waitForTimeout(600);
  const gutter = page.locator(".pv-codev .cm-lineNumbers .cm-activeLineGutter");
  check((await gutter.first().innerText().catch(() => "")) === "7", "components/BookingPanel.tsx:7 opens at line 7", await gutter.allInnerTexts());
  await page.evaluate(() => (window as any).__pv.getState().inspect?.("route:/trips/[id]"));
  // 7. Requests per route: sort, filter, right-click
  await routes.locator(".pv-xsection__head").hover();
  await routes.getByRole("button", { name: "Requests per route" }).click();
  const table = routes.locator(".pv-reqs__table");
  await table.waitFor();
  const firstCol = async () => (await table.locator("tbody tr td.pv-reqs__url").allInnerTexts()).map((t) => t.trim());
  check((await firstCol()).join(",") === "/trips/[id],/,/api/session", "Requests per route: most requests first", await firstCol());
  await table.getByRole("button", { name: /^Route/ }).click();
  check((await firstCol()).join(",") === "/,/api/session,/trips/[id]", "sorted by URL", await firstCol());
  await routes.getByLabel("Filter routes").fill("post");
  check((await firstCol()).join(",") === "/trips/[id]", "filtered by an endpoint's text", await firstCol());
  await shot("requests-per-route");
  const trMenu = await menuOf(table.locator("tbody tr").first());
  check(has(trMenu, ["Show details", "Show endpoints (6)"]), "a route row's menu in Requests per route", trMenu);
  await page.keyboard.press("Escape");
  const areaMenu = await menuOf(routes.locator(".pv-reqs__empty, .pv-reqs").first());
  check(has(areaMenu, ["Sort by", "Copy as Markdown table"]), "the list's empty area menu", areaMenu);
  await page.keyboard.press("Escape");
  await routes.getByLabel("Filter routes").fill("");
  await routes.getByRole("button", { name: "Show the route tree" }).click();
  await menuOf(tripRow);
  await menu.getByRole("menuitem", { name: /Show endpoints/ }).click();
  await section.waitFor({ timeout: 8000 });
  // 8. the Render tree of the page file has the section too
  await page.evaluate(() => {
    const st = (window as any).__pv.getState();
    st.setPanel("diagram", false);
    st.setFileView("tree");
    st.setViewMode("tree");
  });
  const treeSection = page.locator(".pv-rtree .pv-endpoints, [aria-label='Render tree'] ~ .pv-endpoints, .pv-view .pv-endpoints").first();
  await treeSection.waitFor({ timeout: 8000 });
  check((await treeSection.locator(".pv-endpoints__summary").innerText()).startsWith("6 backend requests"), "the Render tree of the route's page shows its endpoints");
  await treeSection.locator('.pv-endpoints__row[data-key="DELETE {}/trips/{}"], .pv-endpoints__row[data-key="GET /trips/{}"]').first().click();
  for (const w of await treeSection.locator(".pv-endpoints__way").all()) await w.click();
  await shot("endpoints-render-tree");
  // 9. the details' Backend requests line
  await page.evaluate(() => (window as any).__pv.getState().inspect?.("route:/trips/[id]"));
  const line = page.locator(".pv-route-reqs");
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
