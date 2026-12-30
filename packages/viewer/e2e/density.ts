/**
 * Density (Settings › Appearance; contracts LOOK-R13 – LOOK-R15) and the filter row, measured in the
 * browser: every bar, row and code line in Comfortable and in Compact, the Explorer's Filter menu, and
 * the search's count in its bar. Sets itself up on packages/fixtures/next-app, its dev server on 5399.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/density.ts [outDir]
 */
import { chromium } from "playwright-core";
import { execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { closeFilter, openFilter } from "./filterMenu.ts";
import { fixtureLogin, signIn } from "./session.ts";
const repo = resolve(import.meta.dir, "../../.."), port = 5399, url = `http://localhost:${port}/`, out = process.argv[2];
if (out) mkdirSync(out, { recursive: true });
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-look-"))), proj = join(tmp, "next-app"), snaps = join(tmp, "s");
cpSync(join(repo, "packages/fixtures/next-app"), proj, { recursive: true });
const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
for (const a of [["init", "-q"], ["add", "-A"], ["commit", "-qm", "i"]]) execFileSync("git", a, { cwd: proj, env });
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), proj, "--no-merge", "--out", snaps], { cwd: repo, stdio: "ignore" });
const server = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env: { ...process.env, PERVIDERE_SNAPSHOTS: snaps, PERVIDERE_FAKE_AGENT: "1" }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
process.on("exit", () => { try { process.kill(-server.pid!, "SIGTERM"); } catch { /* gone */ } rmSync(tmp, { recursive: true, force: true }); });
await signIn(server, proj);
const b = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page = await b.newPage({ viewport: { width: 1440, height: 900 }, httpCredentials: fixtureLogin(url) });
page.setDefaultTimeout(8000);
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && !/^Failed to load resource/.test(m.text()) && errors.push(m.text()));
let failures = 0;
const check = (ok: boolean, what: string) => (ok ? console.log(`✓ ${what}`) : (failures++, console.error(`✖ ${what}`)));
const shot = (name: string) => out && page.screenshot({ path: join(out, `${name}.png`) });
const height = (sel: string) => page.locator(sel).first().evaluate((e) => Math.round(e.getBoundingClientRect().height * 10) / 10);
const is = async (what: string, sel: string, px: number) => {
  const h = await height(sel);
  check(Math.abs(h - px) <= 0.6, `${what}: ${px} px (${h})`);
};
const files = page.getByRole("textbox", { name: "Filter files" });
const tree = page.getByRole("tree", { name: "Files" });
const SIZES = { comfortable: { bar: 42, row: 30, field: 30, line: 24 }, compact: { bar: 36, row: 26, field: 26, line: 22 } };

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 30000 });
  await page.evaluate(() => (window as any).__pvCode.openCode({ file: "app/page.tsx", line: 1 }));
  for (const [density, px] of Object.entries(SIZES)) {
    if (density === "compact") {
      // chosen in Settings: at once, and still there after a reload
      await page.keyboard.press("Control+,");
      const box = page.getByRole("combobox", { name: "Density" });
      check((await box.inputValue()) === "comfortable", "LOOK-R15 Comfortable at first");
      const text = await page.locator(".cm-line").first().evaluate((e) => getComputedStyle(e).fontSize);
      await box.selectOption("compact");
      await page.keyboard.press("Escape");
      await is("LOOK-R15 Compact at once, an open file too", ".cm-line", px.line);
      check((await page.locator(".cm-line").first().evaluate((e) => getComputedStyle(e).fontSize)) === text, `LOOK-R15 the text keeps its size (${text})`);
      await page.reload();
      await page.waitForFunction(() => (window as any).__pv?.getState().snapshot);
    }
    await page.evaluate(() => (window as any).__pv.getState().setTreeView("project"));
    await page.locator(".cm-line").first().waitFor();
    for (const [what, sel] of [["the panel's bar", ".pv-sidetabs"], ["the file tabs", ".pv-rtree__tabs"], ["the file's path", ".pv-codev__path"], ["the filter row", ".pv-filterrow"]] as const) await is(`LOOK-R13 ${density}: ${what}`, sel, px.bar);
    await is(`LOOK-R15 ${density}: a row in Files`, ".pv-filetree .pv-tree__row", px.row);
    await is(`LOOK-R15 ${density}: the field`, ".pv-filterfield", px.field);
    await is(`LOOK-R15 ${density}: a line of code`, ".cm-line", px.line);

    // the Filter menu: one kind is named, two are counted, still one row; the ✕ puts them off
    const all = await tree.getByRole("treeitem").count();
    const menu = await openFilter(page);
    await menu.getByRole("button", { name: "Hooks" }).click();
    check((await page.locator("[data-filter-button]").first().innerText()) === "Hooks", "LOOK-R14 one filter: the button has its name");
    await menu.getByRole("button", { name: "Types" }).click();
    await shot(`files-${density}`);
    await closeFilter(page);
    check((await page.locator("[data-filter-button]").first().innerText()) === "2 filters", "LOOK-R14 two: the button counts them");
    check(await tree.isVisible(), "Escape in the menu shuts only the menu");
    await is(`LOOK-R14 ${density}: still one row`, ".pv-filterrow", px.bar);
    await page.getByRole("button", { name: "Clear all filters" }).click();
    await files.fill("HomePage");
    check((await tree.getByRole("treeitem", { name: /HomePage/ }).count()) > 0, "the field finds by name");
    await files.press("Escape");
    check((await files.inputValue()) === "" && (await tree.getByRole("treeitem").count()) === all, "Escape clears it, and every file is back");
    // the row's right-click: the panel's own menu, as beside the tree
    await page.locator(".pv-filterrow").first().click({ button: "right", position: { x: 2, y: 2 } });
    check(await page.getByRole("menu").first().isVisible(), "right-click on the row opens the Explorer's menu");
    await page.keyboard.press("Escape");

    await page.keyboard.press("Control+Shift+f");
    await page.getByRole("textbox", { name: "Find in files" }).fill("use");
    await page.locator(".pv-viewnote", { hasText: /\d+ in \d+ files/ }).waitFor();
    await is(`LOOK-R15 ${density}: a file in Search`, ".pv-codev__group-file", px.row);
    await (await openFilter(page)).getByRole("textbox", { name: "Only paths containing" }).fill("hooks/");
    await page.locator(".pv-viewnote", { hasText: /in 1 file/ }).waitFor();
    await closeFilter(page);
    check((await page.locator("[data-filter-button]").first().innerText()) === "in hooks/", "Search: the paths are in the Filter menu");
    await shot(`search-${density}`);
    await page.getByRole("button", { name: "Stop showing only in hooks/" }).click();
  }
} catch (e) {
  check(false, `stopped: ${String(e).slice(0, 600)}`);
  await shot("failure");
}
check(!errors.length, `no page errors ${errors.join(" | ")}`);
await b.close();
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
