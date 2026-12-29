/**
 * Group by shared name in the Files tree: off at first, groups closed, headings that stick while their group
 * scrolls, the right-click menu, whole names under a filter, the open file shown in its group.
 * Sets up its own project and dev server on PORT (default 5431), stopped at the end.
 * Run: PW_CHROMIUM_PATH=<chromium> bun packages/viewer/e2e/nameGroups.ts (SHOTS=<dir> keeps pictures)
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { fixtureLogin, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5431);
const url = `http://localhost:${port}/`;
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-names-e2e-")));
const proj = join(tmp, "next-app");
cpSync(join(repo, "packages/fixtures/next-app"), proj, { recursive: true, filter: (src) => !src.includes(".explorer") });
const NAMES = ["FlightsPageDescription", "FlightsSearch", "Gallery", "HomepageAnalytics", "HomepageDynamicComponents", "HomepageMultiroomSearch", "HomepageSearch", "HomepageSearchController", "HomepageTemplate"].map((n) => `Holding${n}`);
for (const n of [...NAMES, "HotelCard", "HotelGallery"]) {
  mkdirSync(join(proj, "components", n));
  writeFileSync(join(proj, "components", n, `${n}.tsx`), `export function ${n}() {\n  return <div>${n}</div>;\n}\n`);
  writeFileSync(join(proj, "components", n, "index.ts"), `export { ${n} } from "./${n}";\n`);
}
const snapshots = join(tmp, "snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), proj, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });
const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env: { ...process.env, PERVIDERE_FAKE_AGENT: "1", PERVIDERE_SNAPSHOTS: snapshots }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
process.on("exit", () => {
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(tmp, { recursive: true, force: true });
});
await signIn(server, proj);

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1400, height: 560 }, deviceScaleFactor: 2, httpCredentials: fixtureLogin(url) });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
const check = (ok: boolean, msg: string) => {
  console[ok ? "log" : "error"](`${ok ? "✔" : "✖"} ${msg}`);
  if (!ok) process.exitCode = 1;
};
const shot = async (name: string) => process.env.SHOTS && void (await page.screenshot({ path: join(process.env.SHOTS, `${name}.png`) }));

await page.goto(url);
await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 15000 });
const tree = page.locator('[data-xsection="files"] .pv-tree');
const row = (id: string) => tree.locator(`[role=treeitem][data-id="${id}"]`);
const holding = row("group:components|Holding");
const homepage = row("group:components|HoldingHomepage");
const names = () => tree.locator(".pv-tree__name").allInnerTexts();
await row("dir:components").waitFor();
await row("dir:components").click();
await row("dir:components/HoldingGallery").waitFor();
check((await holding.count()) === 0, "off at first: whole names, no group");

// on, from the Explorer's bar
await page.getByRole("button", { name: "Group by shared name" }).click();
await holding.waitFor();
check((await holding.getAttribute("aria-expanded")) === "false" && !(await names()).includes("Gallery"), "on: Holding… is there, closed");
check((await names()).includes("HotelCard"), "two alike (Hotel…) stay as they are");
await holding.click();
check((await names()).includes("Gallery") && (await homepage.getAttribute("aria-expanded")) === "false", "opened: short names, Homepage… closed in it");
await homepage.click();
check((await names()).includes("DynamicComponents"), "Homepage… opens the same way");
await shot("open");

// both headings stick, one under the other, and let go where the group ends
const top = async (l: typeof holding) => Math.round((await l.boundingBox())!.y - (await tree.boundingBox())!.y);
await tree.evaluate((el) => el.scrollTo(0, 0));
const into = (await top(homepage)) + 30;
await tree.evaluate((el, y) => el.scrollTo(0, y), into);
await page.waitForTimeout(150);
const rowHeight = (await holding.boundingBox())!.height;
const at = [await top(holding), await top(homepage)];
check(at[0] === 0 && Math.abs(at[1]! - rowHeight) <= 1, `scrolled into Homepage…, both headings stay on top (${at.join(", ")})`);
const covers = await homepage.evaluate((el) => {
  const b = el.getBoundingClientRect();
  return el.contains(document.elementFromPoint(b.x + 60, b.y + b.height / 2));
});
check(covers, "nothing shows through or over the stuck heading");
await shot("stuck");
// a row reached with the keys isn't left under them
await row("dir:components/HoldingHomepageTemplate").focus();
for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowUp");
const reached = await page.evaluate(() => {
  const el = document.activeElement as HTMLElement;
  return { id: el.dataset.id, y: el.getBoundingClientRect().y - el.closest(".pv-tree")!.getBoundingClientRect().y };
});
check(reached.id === "dir:components/HoldingHomepageAnalytics" && reached.y >= rowHeight * 2 - 1, `a row reached with ↑ stops under the headings (${reached.id} at ${Math.round(reached.y)})`);
await tree.evaluate((el) => el.scrollTo(0, el.scrollHeight));
await page.waitForTimeout(150);
check((await top(holding)) < 0 || (await row("dir:components/HotelCard").boundingBox())!.y >= (await holding.boundingBox())!.y + 23, "the headings let go where the group ends");

// closing it from the stuck heading keeps the heading in sight
await tree.evaluate((el, y) => el.scrollTo(0, y), into);
await holding.click();
await page.waitForTimeout(200);
check((await top(holding)) >= 0, "closed from the stuck heading, it stays in sight");

// the right-click menu
const menu = page.locator("[role=menu]").last();
await holding.click({ button: "right" });
await menu.waitFor();
const said = (await menu.innerText()).replace(/\s+/g, " ");
check(["Don't group “Holding”", "Stop grouping by shared name", "Copy", "about these 9"].every((w) => said.includes(w)) && !said.includes("Rename"), `the group's menu: ${said}`);
await shot("menu");
await page.keyboard.press("Escape");

// an opened file shows in its group, opened down to it
await page.evaluate(() => (window as any).__pvCode.openCode({ file: "components/HoldingHomepageSearch/HoldingHomepageSearch.tsx", line: 1 }));
await page.getByRole("button", { name: /^Select the (open file|element shown) in the tree/ }).click();
await row("dir:components/HoldingHomepageSearch").waitFor({ timeout: 5000 }).then(
  () => check(true, "Select the open file opens the groups it's in"),
  () => check(false, "Select the open file opens the groups it's in"),
);

// a filter: whole names, no groups
await page.getByRole("button", { name: "Filter files" }).click();
await page.getByRole("textbox", { name: "Filter files" }).fill("holdinggal");
await page.waitForTimeout(200);
check((await names()).includes("HoldingGallery") && (await holding.count()) === 0, "a filter finds and shows the whole name");
await page.getByRole("button", { name: "Stop filtering" }).click();

// kept after a reload, and off again from the empty area's menu
await page.reload();
await holding.waitFor({ timeout: 15000 });
check(true, "still on after a reload");
await page.locator('[data-xsection="files"] .pv-xsection__toggle').click({ button: "right" });
await menu.getByText("Stop grouping by shared name").click();
await row("dir:components/HoldingGallery").waitFor();
check((await holding.count()) === 0 && (await names()).includes("HoldingGallery"), "off from the section's menu: whole names again");

check(!errors.length, `no page errors ${errors.join(" | ")}`);
await browser.close();
process.exit();
