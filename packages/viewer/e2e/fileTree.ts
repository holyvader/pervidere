/**
 * The Files tree's menu for every file and folder: a file the scan didn't model (package.json) has
 * the file actions; New file… / Rename… / Delete… work end to end (a scratch file in the fixture,
 * removed again); "Show all routes" only on a route's file, on the diagram.
 * Starts its own dev server on the next-app fixture; VIEWER_URL + VIEWER_PASSWORD use a running one (e2e/session.ts).
 * Run: bun packages/viewer/e2e/fileTree.ts
 */
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright-core";
import { fixtureLogin, openViewer, sessionFetch } from "./session.ts";

const url = await openViewer();
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page: Page = await browser.newPage({ viewport: { width: 1600, height: 950 }, httpCredentials: fixtureLogin(url) });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
let failed = 0;
const fail = (msg: string) => {
  console.error(`✖ ${msg}`);
  failed++;
  process.exitCode = 1;
};
const ok = (msg: string) => console.log(`✔ ${msg}`);

const list = (await (await sessionFetch(`${url}api/snapshots`)).json()) as { snapshots: { file: string; rootDir?: string; createdAt: string }[] };
const nextApp = list.snapshots.filter((x) => x.rootDir?.endsWith("next-app")).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
if (!nextApp?.rootDir) throw new Error("no next-app snapshot: run `bun run scan packages/fixtures/next-app --no-merge --out packages/fixtures/next-app/.explorer/snapshots` first");
const root = nextApp.rootDir;
const scratch = ["pv-e2e-scratch.md", "pv-e2e-renamed.md"];
for (const f of scratch) rmSync(join(root, f), { force: true });

await page.addInitScript((file) => {
  localStorage.setItem("pervidere.scanMerge", "false");
  localStorage.setItem("pervidere.viewMode", JSON.stringify("diagram"));
  if (!localStorage.getItem("pervidere.lastSnapshot")) localStorage.setItem("pervidere.lastSnapshot", JSON.stringify(file));
}, nextApp.file);
await page.goto(url);
await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 15000 });
await page.getByRole("tab", { name: /^Explorer/ }).waitFor();
await page.waitForTimeout(1500);

const menu = page.locator("[role=menu]").last();
async function menuOf(selector: string): Promise<string> {
  if (await menu.isVisible()) await page.keyboard.press("Escape");
  await page.locator(selector).first().click({ button: "right", timeout: 5000 });
  await menu.waitFor({ state: "visible", timeout: 3000 });
  await page.waitForTimeout(250);
  return (await menu.innerText()).replace(/\s+/g, " ");
}
const close = async () => {
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden", timeout: 2000 }).catch(() => undefined);
};
const row = (path: string) => `[role=treeitem][data-id="file:${path}"]`;

// 1. a .json the scan didn't model: the file actions, no routes
{
  const text = await menuOf(row("package.json"));
  const want = ["Open", "New file…", "New folder…", "Cut", "Copy", "Paste", "Duplicate", "Rename…", "Ask Claude about this file", "Delete…"];
  const missing = want.filter((w) => !text.includes(w));
  if (missing.length) fail(`package.json: menu lacks ${missing.join(", ")} (has: ${text})`);
  else ok("package.json has the file actions");
  if (text.includes("Show all routes")) fail("package.json offers Show all routes");
  else ok("package.json: no routes entry");
  await close();
}

// 2. routes only on a route's file (app/page.tsx), not on another file (components/…), with the Diagram open
{
  await page.evaluate(() => (window as any).__pv.getState().setPanel("diagram", true));
  const pageRow = '[role=treeitem][data-id="app/page.tsx"]';
  if (!(await page.locator(pageRow).count())) await page.locator('[role=treeitem][data-id^="dir:app"]').first().click();
  const text = await menuOf(pageRow);
  if (text.includes("Show all routes")) ok("app/page.tsx (a route's file) offers Show all routes");
  else fail(`app/page.tsx lacks Show all routes (has: ${text})`);
  await close();
  const other = await menuOf('[role=treeitem][data-id="dir:components"]');
  if (other.includes("routes")) fail(`components/ offers routes (has: ${other})`);
  else ok("components/ (no routes in it): no routes entry");
  await close();
}

// 3. New file… from the empty area under the rows (the project's root) → created and in the tree
{
  const body = page.locator('[data-xsection="files"] .pv-xsection__body');
  const box = await body.boundingBox();
  if (!box) fail("files section not on screen");
  else {
    await page.mouse.click(box.x + box.width / 2, box.y + box.height - 8, { button: "right" });
    await menu.waitFor({ state: "visible", timeout: 3000 });
    await page.waitForTimeout(250);
    await menu.getByText("New file…", { exact: true }).click();
    const input = page.locator("[data-file-ask-name]");
    await input.waitFor({ timeout: 3000 });
    await input.fill(scratch[0]!);
    await input.press("Enter");
    await page.locator(row(scratch[0]!)).waitFor({ timeout: 8000 }).then(
      () => ok("New file… created it, and it's in the tree"),
      () => fail("New file…: the new file didn't show up in the tree"),
    );
    if (!existsSync(join(root, scratch[0]!))) fail("New file…: not on disk");
  }
}

// 4. Rename… (F2 on the row) → the new name
{
  await page.locator(row(scratch[0]!)).focus();
  await page.keyboard.press("F2");
  const input = page.locator("[data-file-ask-name]");
  await input.waitFor({ timeout: 3000 });
  await input.fill(scratch[1]!);
  await input.press("Enter");
  await page.locator(row(scratch[1]!)).waitFor({ timeout: 8000 }).then(
    () => ok("F2 renamed it"),
    () => fail("Rename: the renamed file didn't show up"),
  );
}

// 5. Delete… from the menu → gone
{
  await menuOf(row(scratch[1]!));
  await menu.getByText("Delete…", { exact: true }).click();
  await page.locator("[data-file-ask-ok]").click({ timeout: 3000 });
  await page.locator(row(scratch[1]!)).waitFor({ state: "detached", timeout: 8000 }).then(
    () => ok("Delete… removed it"),
    () => fail("Delete: the file is still in the tree"),
  );
  if (existsSync(join(root, scratch[1]!))) fail("Delete: still on disk");
}

// 6. G3: with a row selected, opening another folder doesn't scroll the tree back to the selected row
{
  await page.setViewportSize({ width: 1600, height: 420 });
  const tree = page.locator(".pv-filetree .pv-tree").first();
  const openDir = async (key: string) => {
    const r = page.locator(`[role=treeitem][data-id="${key}"]`).first();
    if ((await r.getAttribute("aria-expanded")) === "false") await r.locator(".pv-tree__chev").click();
  };
  for (const d of ["dir:app", "dir:components", "dir:lib"]) await openDir(d);
  await page.locator('[role=treeitem][data-id="components/Stats.tsx"]').first().click();
  await page.waitForTimeout(300);
  await tree.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await page.waitForTimeout(200);
  const before = await tree.evaluate((el) => el.scrollTop);
  await page.locator('[role=treeitem][data-id="dir:hooks"]').first().scrollIntoViewIfNeeded();
  const at = await tree.evaluate((el) => el.scrollTop);
  await openDir("dir:hooks");
  await page.waitForTimeout(400);
  const after = await tree.evaluate((el) => el.scrollTop);
  if (before > 0 && after >= at - 2) ok(`G3 opening a folder keeps the tree where it was (scrollTop ${at} → ${after})`);
  else fail(`G3 opening a folder moved the tree (scrollTop ${before}/${at} → ${after}): it went back to the selected row`);
  await page.setViewportSize({ width: 1600, height: 950 });
}

for (const f of scratch) rmSync(join(root, f), { force: true });
if (errors.length) fail(`page errors: ${errors.join(" | ")}`);
await browser.close();
console.log(failed ? `${failed} file tree check(s) failed` : "all file tree checks passed");
