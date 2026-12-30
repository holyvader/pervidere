/**
 * Headless end-to-end test of Tests (stage 1: the workspace, the test bar, results, debug, the gutter,
 * keys and right-click menus) against the fake runner (PERVIDERE_FAKE_TESTS=1): a real child process with
 * deterministic results (packages/fixtures/tests-app). Self-contained: a copy of the fixture in a temp
 * folder (git repo), scanned, and its own dev server on PORT (default 5247), stopped at the end (its
 * process group). Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/tests.ts [outDir]
 * It fails on any console error or unexpected 4xx. KEEP=1 leaves the server and the folder.
 */
import { closeFilter, openFilter } from "./filterMenu.ts";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { fixtureLogin, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5247);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";
const t0 = Date.now();

// ── Setup ─────────────────────────────────────────────────────────────────────────────────────────
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-tests-e2e-")));
const proj = join(tmp, "tests-app");
cpSync(join(repo, "packages/fixtures/tests-app"), proj, { recursive: true, filter: (src) => !src.includes(".explorer") });
const git = (...args: string[]) => execFileSync("git", args, { cwd: proj, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
writeFileSync(join(proj, ".gitignore"), ".explorer/\nnode_modules/\n");
git("init", "-q");
git("add", "-A");
git("commit", "-qm", "init");
const snapshots = join(proj, ".explorer", "snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), proj, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env: { ...process.env, PERVIDERE_FAKE_TESTS: "1", PERVIDERE_TESTS_WATCH_QUIET_MS: "50", PERVIDERE_SNAPSHOTS: snapshots, PERVIDERE_THREADS_DIR: join(tmp, "threads") }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
let serverLog = "";
server.stdout!.on("data", (d) => (serverLog += d));
server.stderr!.on("data", (d) => (serverLog += d));
process.on("exit", () => {
  if (keep) return console.log(`(KEEP=1: server pid ${server.pid} on ${url}, project ${proj})`);
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(tmp, { recursive: true, force: true });
});
await signIn(server, proj);

// ── Browser and helpers ───────────────────────────────────────────────────────────────────────────
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, httpCredentials: fixtureLogin(url) });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(`${e.message} ${e.stack ?? ""}`.trim()));
page.on("console", async (m) => {
  if (m.type() !== "error" || /^Failed to load resource: the server responded with a status of 4\d\d/.test(m.text())) return;
  errors.push(`${m.text()} @ ${m.location().url}:${m.location().lineNumber}`);
  const i = errors.length - 1;
  // ("%o" and the like: the arguments say what it was)
  const args = await Promise.all(m.args().map((a) => a.evaluate((v) => (v instanceof Error ? v.stack ?? v.message : String(v))).catch(() => "?")));
  errors[i] = `${m.text()} ${args.join(" ")} @ ${m.location().url}:${m.location().lineNumber}`;
});
const bad: string[] = [];
page.on("response", (r) => r.status() >= 400 && bad.push(`${r.status()} ${r.request().method()} ${r.url()}`));
let failures = 0;
const check = (cond: boolean, msg: string) => (cond ? console.log(`✓ ${msg}`) : (failures++, console.error(`✖ ${msg}`), (process.exitCode = 1)));
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));
await page.addInitScript(() => localStorage.getItem("pervidere.scanMerge") || localStorage.setItem("pervidere.scanMerge", "false"));

const T = <R,>(read: string) => page.evaluate((r) => new Function("T", "E", `return ${r}`)((window as any).__pvTests, (window as any).__pv), read) as Promise<R>;
const waitT = (cond: string, timeout = 15000) => page.waitForFunction((c) => new Function("T", "E", `return ${c}`)((window as any).__pvTests, (window as any).__pv), cond, { timeout, polling: 100 });
const runStatus = () => T<string | undefined>("T.store.getState().run?.status");
// the end of a run started after the last one this waited for (not the previous run, still in the store until the new one is)
let endedRun = "";
const waitRunEnd = async () => {
  await waitT(`T.store.getState().run && T.store.getState().run.id !== ${JSON.stringify(endedRun)} && T.store.getState().run.status !== "running"`, 20000);
  endedRun = await T<string>("T.store.getState().run.id");
};
const menu = page.locator("[role=menu]").last();
async function menuLabels(): Promise<string[]> {
  await menu.waitFor({ timeout: 4000 });
  const labels = await menu.locator("[role=menuitem]").allInnerTexts();
  // Escape is the menu's once focus is in it (pressed before, it reaches nothing and the menu stays)
  await page.waitForFunction(() => document.activeElement?.closest("[role=menu]"), null, { timeout: 1000 }).catch(() => {});
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden", timeout: 3000 }).catch(() => {});
  return labels.map((l) => l.split("\n")[0]!.trim());
}
/** The open menu's labels, or none when no menu opened (a step that would otherwise wait and crash). */
const labelsOr = () => menuLabels().catch(() => [] as string[]);
const shiftF10 = async (target: import("playwright-core").Locator) => {
  await target.focus();
  await page.keyboard.press("Shift+F10");
  return labelsOr();
};
/** Opens a file from the Project tree (its folders opened first): `file:<path>` rows, or the file's own id when scanned. */
const openFromTree = async (path: string) => {
  const parts = path.split("/");
  for (let k = 1; k < parts.length; k++) {
    const dir = page.locator(`[role=treeitem][data-id="dir:${parts.slice(0, k).join("/")}"]`).first();
    if (!(await dir.count())) continue;
    if ((await dir.getAttribute("aria-expanded")) !== "true") await dir.click();
    await page.waitForTimeout(150);
  }
  await page.locator(`[role=treeitem][data-id="file:${path}"], [role=treeitem][data-id="${path}"]`).first().click();
  await page.waitForTimeout(800);
};
const has = (labels: string[], ...want: string[]) => want.every((w) => labels.some((l) => l.startsWith(w)));
const row = (key: string) => page.locator(`.pv-tests__row[data-key="${key.replace(/"/g, '\\"')}"]`);
const P = "packages/shop/src";
/** A test / suite row by its title (ids hold \u0000, which CSS selectors can't). */
const testRow = (title: string) => page.getByRole("treeitem", { name: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}, `) }).first();

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot && (window as any).__pvTests, null, { timeout: 30000 });
  await waitT("T.store.getState().info?.packages.length > 0");

  // ── F4 the Tests workspace ──────────────────────────────────────────────────────────────────────
  const rail = page.getByRole("tab", { name: /^Tests/ });
  check(await rail.isVisible(), "the rail shows Tests (the project has test packages)");
  await rail.click();
  await waitT('E.getState().pluginSpace?.view === "tests"');
  check(await page.locator(".pv-tests__banner").innerText().then((t) => t.includes("Test runner: fake")), "the fake runner banner shows");
  check(await page.getByTestId("tests-workspace").isVisible(), "the workspace is drawn over the main column");
  check((await page.locator(".pv-tests__summary").innerText()).includes("Not run yet"), "summary: Not run yet");
  check(await row("pkg:packages/shop").isVisible(), "the shop package row");
  check(await row(`file:${P}/__tests__/Cart.spec.tsx`).isVisible(), "Cart.spec.tsx under __tests__ is listed");
  check(await row("pkg:packages/vt").innerText().then((t) => t.includes("isn't installed here")), "vitest not installed: its sentence");
  check(await row("pkg:packages/pw#playwright").isVisible(), "playwright (fake): its own entry row");
  // B1: Playwright beside a unit runner in one package: two rows of their own, the unit one runs
  check((await row("pkg:packages/mixed").count()) === 1 && (await row("pkg:packages/mixed#playwright").innerText()).includes("isn't installed"), "mixed package: a unit row and a Playwright row (unique keys), @playwright/test not installed");
  check(await row("file:packages/mixed/src/sum.test.ts").isVisible(), "mixed package: its unit test file is listed under the unit row");
  await shot("01-workspace");

  // run one file: price.test.ts (7 results, 1 failed)
  await row(`file:${P}/price.test.ts`).hover();
  await row(`file:${P}/price.test.ts`).getByRole("button", { name: /^Run / }).click();
  await waitRunEnd();
  check((await runStatus()) === "failed", "price.test.ts ran: failed");
  check((await page.locator(".pv-tests__summary").innerText()).startsWith("4 passed · 1 failed · 1 skipped · 1 todo"), "summary: 4 passed · 1 failed · 1 skipped · 1 todo");
  const failedRow = testRow("fails on purpose [fail]");
  check((await failedRow.locator(".pv-tests__st").getAttribute("data-st")) === "failed", "the failing test's row is ✗");
  check((await testRow("multiplies").locator(".pv-tests__st").getAttribute("data-st")) === "passed", "a passing row is ✓");
  check(await testRow("each 1 -> 1 [dynamic:2]").isVisible(), "a template's run-time cases appear under it");
  check((await rail.getAttribute("aria-label")) === "Tests, 1 failed", "the rail says 1 failed");

  // the detail of the failure: Expected / Received, the stack, a snippet
  await failedRow.click();
  const detail = page.locator(".pv-testsws__detail");
  check((await detail.innerText()).includes("expected { a: 25 } to deeply equal { a: 99 }"), "the failure's message");
  check(await page.locator(".pv-testsws__diff").isVisible(), "Expected / Received table");
  const frame = page.locator(".pv-testsws__frame[data-own] .pv-testsws__frame-row").first();
  check((await frame.innerText()).includes(`${P}/price.test.ts:9`), "the own frame: price.test.ts:9");
  check((await detail.innerText()).includes("1 more in node_modules"), "the node_modules frame is folded");
  await page.locator(".pv-testsws__snippet div[data-at]").waitFor({ timeout: 5000 });
  check((await page.locator(".pv-testsws__snippet div[data-at]").innerText()).includes("toEqual"), "the frame's snippet marks the failing line (A18)");
  await shot("02-failure");

  // right-click menus of the workspace (CLAUDE.md)
  await failedRow.click({ button: "right" });
  check(has(await menuLabels(), "Open test", "Run", "Debug", "Copy", "Show in", "Ask Claude to fix"), "test row menu: Open test · Run · Debug │ Copy · Show in │ Ask Claude to fix");
  await row(`file:${P}/price.test.ts`).click({ button: "right" });
  check(has(await menuLabels(), "Open test", "Open source file", "Run", "Debug", "Run failed here", "Copy"), "file row menu");
  await row("pkg:packages/shop").click({ button: "right" });
  check(has(await menuLabels(), "Run", "Debug", "Run failed here", "Show setup", "Copy"), "package row menu");
  await row("pkg:packages/vt").click({ button: "right" });
  check(has(await menuLabels(), "Show setup", "Copy why", "Open package.json"), "not installed row menu");
  await page.locator(".pv-tests__summary").click({ button: "right" });
  const areaLabels = await menuLabels();
  check(has(areaLabels, "Run all", "Run failed", "Stop", "Refresh", "Collapse all", "Clear results") && areaLabels.at(-1) === "Clear results", "summary / empty area menu, Clear results (destructive) last (S6)");
  await (await openFilter(page, page.locator(".pv-filterrow"))).locator("[data-st=failed]").click({ button: "right" });
  check(has(await menuLabels(), "Only this", "Clear filter"), "a status in the Filter menu: its own menu");
  await closeFilter(page);
  await page.locator(".pv-tests__banner").click({ button: "right" });
  check(has(await menuLabels(), "Copy", "Show setup"), "fake banner menu");
  await frame.click({ button: "right" });
  check(has(await menuLabels(), "Open at line", "Hide snippet", "Copy path:line"), "frame menu");
  await page.locator(".pv-testsws__diff").click({ button: "right" });
  check(has(await menuLabels(), "Copy expected", "Copy received", "Copy diff"), "expected / received menu");
  await page.locator(".pv-testsws__head").click({ button: "right" });
  const headLabels = await menuLabels();
  check(has(headLabels, "Run", "Debug", "Open test", "Copy command line", "Ask Claude to fix"), `detail header menu (${headLabels.join(" · ")})`);
  await page.getByRole("tab", { name: "Output" }).click({ button: "right" });
  check(has(await menuLabels(), "Show"), "tab menu");
  // ⇧F10 on a focused row opens its menu (lib/menuKey.ts)
  await failedRow.focus();
  await page.keyboard.press("Shift+F10");
  check(has(await menuLabels(), "Open test", "Run"), "⇧F10 opens the focused row's menu");
  // tester m4: Escape gives focus back to the row (design §5), so the keyboard carries on there
  await page.waitForTimeout(150);
  check(await failedRow.evaluate((e) => e === document.activeElement), "Escape on a row's menu: focus back on the row (m4)");
  await failedRow.click({ button: "right" });
  await menuLabels();
  await page.waitForTimeout(150);
  check(await failedRow.evaluate((e) => e === document.activeElement), "Escape on a right-click menu: focus back on the row (m4)");
  // S9: not installed: Install runs (install) in the Scripts console (not clicked here: it would install)
  check(await row("pkg:packages/vt").locator("[data-act=row-install]").isVisible(), "not installed row: an Install button");
  await row("pkg:packages/vt").click({ button: "right" });
  check(has(await menuLabels(), "Install"), "not installed row menu: Install");
  // S16: the filter row's gaps have the area menu
  await page.locator(".pv-filterrow").click({ button: "right", position: { x: 2, y: 2 } });
  check(has(await menuLabels(), "Run all", "Refresh"), "the filter row's gaps: the area menu (N16)");
  // S7: a row of the detail's result table has its own menu, from the keyboard too
  await row("pkg:packages/shop").click();
  const tableRow = page.locator(`.pv-testsws__table tr[data-key="file:${P}/price.test.ts"]`);
  await tableRow.click({ button: "right" });
  check(has(await menuLabels(), "Open test", "Run", "Run failed here", "Copy"), "result table row: the file's own menu (S7)");
  await tableRow.focus();
  await page.keyboard.press("Shift+F10");
  check(has(await menuLabels(), "Open test", "Run"), "result table row: ⇧F10 opens its menu (S7)");
  await tableRow.press("Enter");
  check((await T<string>("T.store.getState().picked")) === `file:${P}/price.test.ts`, "result table row: Enter picks it (S7)");
  // S8: with nothing picked the tree still has a tab stop (the first row)
  await T("T.store.setState({ picked: undefined })");
  const firstRow = page.locator(".pv-tests__row").first();
  check((await firstRow.getAttribute("tabindex")) === "0" && (await page.locator('.pv-tests__row[tabindex="0"]').count()) === 1, "nothing picked: the first row is the tree's one tab stop (S8)");
  await firstRow.focus();
  await page.keyboard.press("Shift+F10");
  check((await menuLabels()).length > 0, "nothing picked: ⇧F10 on the first row opens its menu (S8)");
  await failedRow.click();

  // filter: Failed only
  await (await openFilter(page, page.locator(".pv-filterrow"))).locator("[data-st=failed]").click();
  const shownRows = await page.locator(".pv-tests__row[data-kind=test]").count();
  check(shownRows === 1, `the Failed filter leaves the failed test only (${shownRows})`);
  // tester m3: packages that can't run here (not installed, unsupported, e2e) have no results: hidden too
  const cantRun = async () => (await row("pkg:packages/vt").count()) + (await row("pkg:packages/jt").count()) + (await row("pkg:packages/pw#playwright").count()) + (await row("pkg:packages/mixed#playwright").count());
  check((await cantRun()) === 0, `the Failed filter hides the packages that can't run here (m3: ${await cantRun()} shown)`);
  await page.getByRole("button", { name: "Stop showing only Failed" }).click();
  await page.getByRole("textbox", { name: "Filter tests and files" }).fill("cart");
  await page.waitForTimeout(200);
  check((await cantRun()) === 0 && (await row(`file:${P}/__tests__/Cart.spec.tsx`).isVisible()), `the text filter "cart": the Cart file, no other package rows (m3: ${await cantRun()} shown)`);
  await page.getByRole("textbox", { name: "Filter tests and files" }).fill("");
  await page.waitForTimeout(200);
  check((await cantRun()) === 4, "no filter: every package row is back");

  // tester m6: the setup popover's own menu (spec F1): Copy evidence line · Copy runner and version │ Open package.json, no Show setup
  await page.locator(".pv-tests__setup").waitFor({ state: "detached", timeout: 100 }).catch(() => {});
  await T('T.store.setState({ setupFor: "pkg:packages/shop" })');
  await page.locator(".pv-tests__setup").waitFor({ timeout: 4000 });
  await page.locator(".pv-tests__setup-line").first().click({ button: "right" });
  const evLabels = await menuLabels();
  check(has(evLabels, "Copy evidence line", "Copy runner and version", "Open package.json"), "setup popover: an evidence line's menu");
  if (!(await page.locator(".pv-tests__setup").isVisible())) await T('T.store.setState({ setupFor: "pkg:packages/shop" })');
  await page.locator(".pv-tests__setup-title").click({ button: "right" });
  const popLabels = await menuLabels();
  check(has(popLabels, "Copy runner and version", "Open package.json") && !popLabels.includes("Show setup"), `setup popover: its menu has no Show setup (m6: ${popLabels.join(" · ")})`);
  await T("T.store.setState({ setupFor: undefined })");

  // themes (owner feedback 09:38): a custom theme's "Failed" seed recolours the ✗ icons; its live
  // sample in the editor shows it, right-click on the sample resets the group; back on Graphite the default returns
  {
    const icon = failedRow.locator(".pv-tests__st");
    const colorOf = () => icon.evaluate((e) => getComputedStyle(e).color);
    const before = await colorOf();
    const dialog = () => page.getByRole("dialog");
    await page.evaluate(() => (window as any).__pv.getState().setSettingsOpen(true, "Appearance"));
    await dialog().getByRole("button", { name: /New theme/ }).click();
    check((await dialog().getByText("Tests & coverage", { exact: true }).count()) === 1 && (await dialog().getByRole("img", { name: "Tests sample" }).count()) === 1, "themes: the editor has a Tests & coverage group and a sample");
    const failedInput = dialog().getByRole("textbox", { name: "Failed", exact: true });
    await failedInput.fill("#ff00aa");
    await failedInput.press("Enter");
    const sampleFailed = dialog().locator('.pv-theme-tests .pv-tests__row[data-st="failed"] .pv-tests__st');
    check((await sampleFailed.evaluate((e) => getComputedStyle(e).color)) !== before, "themes: the sample's ✗ takes the new Failed colour");
    // the Failed row's own menu (a right-click on the sample next replaces it: Escape here would also close the dialog)
    await dialog().locator('[aria-label="Failed colour"]').click({ button: "right", position: { x: 4, y: 8 } });
    check(has(await menuLabels(), "Reset Failed to the default", "Copy"), "themes: the Failed row's menu: Reset Failed to the default │ Copy");
    await dialog().getByRole("img", { name: "Tests sample" }).scrollIntoViewIfNeeded();
    await shot("05-theme-tests");
    await dialog().getByRole("img", { name: "Tests sample" }).click({ button: "right" });
    check(has(await menuLabels(), "Reset Tests & coverage colours", "Copy"), "themes: the Tests sample's menu: Reset Tests & coverage colours │ Copy");
    // the Changes group (main's base-branch seed) keeps its row and gets a sample with the same menus
    await dialog().getByRole("img", { name: "Changes sample" }).click({ button: "right" });
    check(has(await menuLabels(), "Reset Changes colours", "Copy"), "themes: the Changes sample's menu: Reset Changes colours │ Copy");
    // tester L1: a group's title and the "Sample" title: the group's menu, never the browser's
    await dialog().getByText("Tests & coverage", { exact: true }).click({ button: "right" });
    check(has(await labelsOr(), "Reset Tests & coverage colours", "Copy"), "themes: the Tests & coverage title's menu (L1)");
    await dialog().getByText("Interface", { exact: true }).first().click({ button: "right" });
    check(has(await labelsOr(), "Reset Interface colours", "Copy"), "themes: the Interface title's menu (L1)");
    await dialog().getByText("Sample", { exact: true }).click({ button: "right" });
    check(has(await labelsOr(), "Reset Code colours", "Copy"), "themes: the Sample title's menu: the Code group's (L1)");
    await dialog().locator('[aria-label="Base branch (master) colour"]').click({ button: "right", position: { x: 4, y: 8 } });
    check(has(await menuLabels(), "Copy"), "themes: the Base branch row's menu: Copy");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
    await page.keyboard.press("Escape");
    await dialog().waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
    const after = await colorOf();
    check(after !== before && after === "rgb(255, 0, 170)", `themes: the failed test's ✗ follows the theme's Failed colour (${before} → ${after})`);
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("pervidere.customThemes") ?? "[]").at(-1)?.colors ?? {});
    check(stored.testFailed === "#ff00aa" && !("testPassed" in stored), "themes: stored with the theme; unset ones stay unset");
    await page.evaluate(() => (window as any).__pv.getState().setSettingsOpen(true, "Appearance"));
    const done = dialog().getByRole("button", { name: "Done", exact: true });
    if (await done.isVisible().catch(() => false)) await done.click();
    await dialog().getByRole("radio", { name: "Graphite", exact: true }).click();
    await page.keyboard.press("Escape");
    await dialog().waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
    check((await colorOf()) === before, `themes: back on Graphite, the default ✗ colour returns (${await colorOf()})`);
  }

  // Output tab: the run's output, path:line links (A19)
  await page.getByRole("tab", { name: "Output" }).click();
  const log = page.locator(".pv-testsws__output .pv-scripts__log");
  check((await log.innerText()).includes("✗ price > vip (nested) > fails on purpose [fail]"), "Output has the run's lines");
  await log.click({ button: "right" });
  check(has(await menuLabels(), "Copy all output", "Select all", "Clear"), "output menu");
  await page.getByRole("tab", { name: "Result" }).click();

  // a crash: boom.test.ts
  await row(`file:${P}/boom.test.ts`).hover();
  await row(`file:${P}/boom.test.ts`).getByRole("button", { name: /^Run / }).click();
  await waitRunEnd();
  check((await page.locator(".pv-tests__summary").innerText()) === "Run crashed: fake runner: out of memory", "summary: Run crashed: fake runner: out of memory");

  // a file that can't load: a file-level error
  await row(`file:${P}/bad.broken.test.ts`).hover();
  await row(`file:${P}/bad.broken.test.ts`).getByRole("button", { name: /^Run / }).click();
  await waitRunEnd();
  check((await row(`file:${P}/bad.broken.test.ts`).locator(".pv-tests__st").getAttribute("data-st")) === "error", "the broken file shows ! (file-level failure)");

  // B2: describe.each (the fake expands suite templates as vitest does): the cases land under the
  // static tests they expand, and running the template suite alone stores its results
  const sumFile = "packages/mixed/src/sum.test.ts";
  await row(`file:${sumFile}`).hover();
  await row(`file:${sumFile}`).getByRole("button", { name: /^Run / }).click();
  await waitRunEnd();
  check((await T<any>("T.store.getState().run.counts")).total === 5, "mixed: sum.test.ts ran 5 results (describe.each expanded)");
  check(await testRow("case 1 [dynamic:2] › works").isVisible(), "describe.each: a case's test shows under the static test it expands");
  check((await page.locator(".pv-tests__row[data-kind=test]").filter({ hasText: /^.*› works/ }).count()) === 2, "describe.each: no stray rows at the top of the file");
  await testRow("case %i [dynamic:2]").hover();
  await testRow("case %i [dynamic:2]").getByRole("button", { name: /^Run / }).click();
  await waitRunEnd();
  const suiteRun = await T<any>("T.store.getState().run");
  check(suiteRun.counts.total === 4 && !suiteRun.note, `the template suite alone: its 4 expanded results stored (${suiteRun.counts.total}, ${suiteRun.note ?? "no note"})`);

  // S4: a run-time case (found by a run) runs by its own id, alone
  await testRow("case 2 [dynamic:2] › works").hover();
  await testRow("case 2 [dynamic:2] › works").getByRole("button", { name: /^Run / }).click();
  await waitRunEnd();
  const caseRun = await T<any>("T.store.getState().run");
  check(caseRun.status === "passed" && caseRun.counts.total === 1, `a run-time case's ▶ runs that case alone (${caseRun.status}, ${caseRun.counts.total})`);

  // ── F6 the test bar in Code ─────────────────────────────────────────────────────────────────────
  await failedRow.click();
  await page.locator("[data-act=open-test]").click();
  await waitT('E.getState().viewMode === "code" && !E.getState().pluginSpace');
  const bar = page.getByRole("toolbar", { name: "Tests for price.test.ts" });
  await bar.waitFor({ timeout: 10000 });
  const barText = (await bar.innerText()).replace(/\s+/g, " ");
  check(barText.includes("4 passed 1 failed 2 not run"), `the bar: the file's last result, the template's cases counted (7: m5, F5.5: ${barText})`);
  // (the bar is there before the editor has drawn the file)
  await page.locator(".cm-pvTestFail").first().waitFor({ timeout: 8000 }).catch(() => {});
  check(await page.locator('.cm-pvTest[data-line="4"][data-st="passed"]').isVisible(), "gutter: ▶ on a passed test (line 4)");
  check(await page.locator('.cm-pvTest[data-line="8"][data-st="failed"]').isVisible(), "gutter: ✗ on the failed test (line 8)");
  check(await page.locator(".cm-pvTestFail").first().isVisible(), "the failure shows under its line");
  // tester M1: the run key with the caret inside `fails on purpose` (line 9) runs that test alone
  await page.locator(".cm-line", { hasText: "toEqual({ a: 99 })" }).first().click();
  await page.keyboard.press(process.platform === "darwin" ? "Control+Shift+KeyR" : "Control+Shift+F10");
  await waitRunEnd();
  const caretRun = await T<any>("T.store.getState().run");
  check(caretRun.counts.total === 1 && caretRun.label === "fails on purpose [fail]", `the run key in a test file runs the test at the caret (M1: ${caretRun.label}, ${caretRun.counts.total} result(s))`);
  // on a line between tests (line 2, the import): the whole file
  await page.locator(".cm-line", { hasText: 'from "./price"' }).first().click();
  await page.keyboard.press(process.platform === "darwin" ? "Control+Shift+KeyR" : "Control+Shift+F10");
  await waitRunEnd();
  check((await T<string>("T.store.getState().run.label")) === "price.test.ts", "the run key outside every test runs the whole file (M1)");
  await page.locator(".cm-pvTestFail").first().waitFor({ timeout: 5000 }).catch(() => {});
  await page.locator('.cm-pvTest[data-line="4"]').click({ button: "right" });
  check(has(await menuLabels(), "Run multiplies", "Debug multiplies", "Show in Tests", "Copy test name"), "gutter marker menu");
  await page.locator(".cm-pvTestFail").first().click({ button: "right" });
  check(has(await menuLabels(), "Show in Tests", "Debug", "Copy message", "Ask Claude to fix"), "failure widget menu");
  await bar.click({ button: "right", position: { x: 5, y: 10 } });
  check(has(await menuLabels(), "Open source file", "Run", "Debug", "Stop", "Copy", "Show in Tests", "Ask Claude to fix the failing tests", "Ask Claude to write tests"), "test bar menu");
  await shot("03-test-file");

  // tester M2: typing in the file hides the failure widget (spec F6.3); tester m2: after the save the
  // results are stale (D13: dimmed, "Edited since this run")
  await page.evaluate(() => localStorage.setItem("pervidere.formatOnSave", "false"));
  await page.locator(".cm-line", { hasText: "toBe(12)" }).first().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" //x");
  await page.waitForTimeout(300);
  check((await page.locator(".cm-pvTestFail").count()) === 0, `typing in the test file removes the failure widget (M2: ${await page.locator(".cm-pvTestFail").count()} left)`);
  await page.keyboard.press("Control+s");
  await page.waitForTimeout(1500);
  check((await page.locator(".cm-pvTestFail").count()) === 0, "after the save the widget stays away (its result is older than the file, D13)");
  await rail.click();
  await waitT('E.getState().pluginSpace?.view === "tests"');
  const staleIcon = row(`file:${P}/price.test.ts`).locator(".pv-tests__st");
  check(await staleIcon.evaluate((e) => e.hasAttribute("data-stale") && getComputedStyle(e).opacity === "0.5").catch(() => false), "after edit + save the file's results are dimmed (m2, D13)");
  await rail.click();
  await waitT("!E.getState().pluginSpace");
  await bar.waitFor({ timeout: 10000 });

  // a gutter click runs that test alone
  await page.locator('.cm-pvTest[data-line="4"]').click();
  await waitT('T.store.getState().run?.label === "multiplies"');
  await waitRunEnd();
  check((await T<any>("T.store.getState().run.counts")).total === 1, "the gutter ran one test");

  // the source file: price.ts → its test
  await bar.getByRole("button", { name: "price.ts" }).click();
  const srcBar = page.getByRole("toolbar", { name: "Tests for price.ts" });
  await srcBar.waitFor({ timeout: 10000 });
  check((await srcBar.innerText()).includes("price.test.ts"), "the bar on price.ts names price.test.ts");
  await srcBar.locator("[data-act=bar-run]").click();
  await waitRunEnd();
  check((await srcBar.innerText()).replace(/\s+/g, " ").includes("4 passed 1 failed 2 not run"), "Run from the bar: the result in the bar");

  // keys: ⌃⇧R / Ctrl+Shift+F10 runs the file in front
  await page.locator(".cm-content").first().click();
  await page.keyboard.press(process.platform === "darwin" ? "Control+Shift+KeyR" : "Control+Shift+F10");
  await waitT('T.store.getState().run?.status === "running" || T.store.getState().run?.startedAt > Date.now() - 3000', 5000).catch(() => {});
  await waitRunEnd();
  check((await T<string>("T.store.getState().run.label")) === "price.test.ts", "the run key ran the file's tests");

  // Stop: Cart.spec has a 4 s test; meanwhile the other bars and the Run buttons are disabled
  const cartFile = `${P}/__tests__/Cart.spec.tsx`;
  await rail.click();
  await waitT('E.getState().pluginSpace?.view === "tests"');
  await row(`file:${cartFile}`).hover();
  await row(`file:${cartFile}`).getByRole("button", { name: /^Run / }).click();
  await waitT('T.store.getState().run?.status === "running"');
  check(await page.locator("[data-act=run-all]").isDisabled(), "while running: Run all is disabled");
  // the live line changes at most once a second (D9)
  check(await page.waitForFunction(() => document.querySelector(".pv-tests__summary")?.textContent?.startsWith("Running…"), null, { timeout: 2500 }).then(() => true, () => false), "summary: Running…");
  await page.getByRole("tab", { name: /^Tests/ }).click();
  await waitT("!E.getState().pluginSpace");
  const busyBtn = page.getByRole("toolbar", { name: "Tests for price.ts" }).locator("[data-act=bar-run]");
  check((await busyBtn.getAttribute("title")) === "A run is in progress: Stop it in Tests" && (await busyBtn.isDisabled()), "another run: the bar's Run is disabled with its tooltip");
  await page.getByRole("tab", { name: /^Tests/ }).click();
  await page.getByRole("button", { name: "Stop", exact: true }).first().click();
  await waitRunEnd();
  check((await runStatus()) === "stopped", "Stop: the run ends stopped");
  check((await page.locator(".pv-tests__summary").innerText()) === "Stopped · showing the previous result", "summary: Stopped · showing the previous result");
  await page.getByRole("tab", { name: /^Tests/ }).click();
  await waitT("!E.getState().pluginSpace");

  // ── F7 Debug: a breakpoint in the package's code pauses; resume; the run ends (A1, A2, A4) ──────
  await T('T.setBreakpoint("packages/shop/src/debug-me.mjs", 2, { condition: "name === \\"multiplies\\"" })');
  await srcBar.waitFor({ timeout: 5000 }).catch(() => {});
  const anyBar = page.getByRole("toolbar", { name: /^Tests for price/ }).first();
  await anyBar.locator("[data-act=bar-debug]").click();
  await waitT("T.debugger.getState().status?.paused", 15000);
  check((await T<string>("T.store.getState().run.mode")) === "debug" && (await runStatus()) === "running", "a debug run is paused, still running");
  const pausedFrame = await T<any>("T.debugger.getState().status.paused.frames[0]");
  check(pausedFrame?.file === "packages/shop/src/debug-me.mjs" && pausedFrame?.line === 2, `paused at debug-me.mjs:2 (${pausedFrame?.file}:${pausedFrame?.line})`);
  check(await page.getByRole("tab", { name: /Debug/ }).first().isVisible().catch(() => false), "the Debug tab is up");
  await shot("04-debug-paused");
  await rail.click();
  await waitT('E.getState().pluginSpace?.view === "tests"');
  check((await page.locator(".pv-tests__summary").innerText()) === "Paused at debug-me.mjs:2", "summary: Paused at debug-me.mjs:2 (D14)");
  check((await page.locator('.pv-tests__st[data-paused]').count()) > 0, "the running rows show ‖ (D14)");
  await T('T.debugCommand("resume")');
  await waitRunEnd();
  check((await runStatus()) === "failed", "resumed: the debug run ends by itself (A1), failed as price.test.ts does");
  // tester m7: the Debug tab says the test run ended (spec F7, design §2.5), with a menu
  await rail.click();
  await waitT("!E.getState().pluginSpace");
  const ended = page.locator("[data-testrun]");
  check(await ended.waitFor({ timeout: 4000 }).then(async () => (await ended.innerText()).includes("The test run ended"), () => false), "the Debug tab: \"The test run ended\" (m7)");
  if (await ended.isVisible().catch(() => false)) {
    await ended.click({ button: "right" });
    check(has(await menuLabels(), "Show in Tests", "Copy"), "the Debug tab's test run line: its menu");
  }

  // tester m8: no test files at all: the main area says so too (not "Not run yet · Run")
  {
    await rail.click();
    await waitT('E.getState().pluginSpace?.view === "tests"');
    const saved = await T<any>("T.store.getState().info");
    await T('(T.store.setState({ picked: undefined, info: { ...T.store.getState().info, files: [] } }), 1)');
    const ws = page.getByTestId("tests-workspace");
    await page.waitForTimeout(200);
    const wsText = await ws.innerText();
    check(wsText.includes("No test files yet") && !(await ws.locator("[data-act=empty-run]").count()), `no test files: the workspace says "No test files yet", no Run (m8)`);
    await page.evaluate((info) => (window as any).__pvTests.store.setState({ info }), saved);
  }

  // tester m1 (spec F4.13): a reload during a run enters Tests again and follows the run
  {
    await row(`file:${cartFile}`).hover();
    await row(`file:${cartFile}`).getByRole("button", { name: /^Run / }).click();
    await waitT('T.store.getState().run?.status === "running"');
    await page.reload();
    await page.waitForFunction(() => (window as any).__pv?.getState().snapshot && (window as any).__pvTests, null, { timeout: 30000 });
    const back = await waitT('E.getState().pluginSpace?.view === "tests"', 8000).then(() => true, () => false);
    check(back, "a reload during a run: Tests is entered again (m1)");
    check(await waitT('T.store.getState().run?.status === "running"', 5000).then(() => true, () => false), "a reload during a run: the run is followed");
    await T("T.store.getState().run?.status === 'running' && fetch('/api/tests/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: E.getState().snapshot.rootDir, id: T.store.getState().run.id }) })");
    await waitRunEnd();
  }

  // ── fix round 2 (implementation review R1–R3, R7) ─────────────────────────────────────────────
  {
    if (!(await T<boolean>('E.getState().pluginSpace?.view === "tests"'))) {
      await rail.click();
      await waitT('E.getState().pluginSpace?.view === "tests"');
    }
    // R3: the side panel's TESTS bar, its Hide button (right-click and ⇧F10)
    const hide = page.getByRole("button", { name: "Hide the side panel" }).locator("visible=true").first();
    const testsBar = hide.locator("xpath=ancestor::*[.//*[normalize-space(text())='Tests']][1]");
    await testsBar.getByText("Tests", { exact: true }).first().click({ button: "right" });
    check(has(await labelsOr(), "Run all", "Refresh", "Hide the side panel", "Clear results"), "R3: the TESTS bar's menu");
    await hide.click({ button: "right" });
    check(has(await labelsOr(), "Hide the side panel", "Run all"), "R3: the Hide the side panel button's menu");
    check(has(await shiftF10(hide), "Hide the side panel"), "R3: ⇧F10 on the Hide button opens its menu");
    // R3: the Result / Output strip's gap and its Copy button (a run is on screen: its command line)
    const strip = page.getByRole("tablist", { name: "Test detail" });
    const sb = (await strip.boundingBox())!;
    // the last tab (stage 2 added Coverage after Output): the gap is to its right
    const tb = (await strip.getByRole("tab", { name: "Coverage" }).boundingBox())!;
    await page.mouse.click(tb.x + tb.width + 12, sb.y + sb.height / 2, { button: "right" });
    check(has(await labelsOr(), "Show Result", "Show Output", "Show Coverage", "Copy command line"), "R3: the Result / Output strip's gap menu");
    await strip.getByRole("tab", { name: "Output" }).click();
    const copyCmd = page.locator(".pv-testsws__cmd").getByRole("button", { name: "Copy the command line" });
    await copyCmd.click({ button: "right" });
    check(has(await labelsOr(), "Copy command line"), "R3: the Copy the command line button's menu");
    check(has(await shiftF10(copyCmd), "Copy command line"), "R3: ⇧F10 on the Copy button opens its menu");
    await strip.getByRole("tab", { name: "Result" }).click();

    // R1: ⌃⇧R on the diagram with an element of price.ts selected runs price.test.ts
    await rail.click();
    await waitT("!E.getState().pluginSpace");
    // (the Diagram's panel, worked in)
    await page.evaluate(() => (window as any).__pv.getState().setViewMode("diagram"));
    await waitT('E.getState().panels.diagram && E.getState().area === "diagram"');
    await T(`(E.getState().select(Object.values(E.getState().snapshot.nodes).find((n) => n.filePath === "${P}/price.ts" && n.kind !== "file").id), 1)`);
    await page.locator(".react-flow__pane").first().hover().catch(() => {});
    await page.keyboard.press(process.platform === "darwin" ? "Control+Shift+KeyR" : "Control+Shift+F10");
    const r1 = await waitT('T.store.getState().run?.label === "price.test.ts" && T.store.getState().run.id !== ' + JSON.stringify(endedRun), 5000).then(() => true, () => false);
    check(r1, "R1: ⌃⇧R on the diagram runs the selected element's tests (price.test.ts)");
    if (r1) await waitRunEnd();

    // R2: no run markers on a test file whose package can't run (vitest not installed)
    await page.keyboard.press("Control+1");
    await waitT('E.getState().viewMode === "code"');
    await openFromTree("packages/vt/src/v.test.ts");
    const vbar = await page.getByRole("toolbar", { name: "Tests for v.test.ts" }).waitFor({ timeout: 8000 }).then(() => true, () => false);
    check(vbar, "R2: packages/vt/src/v.test.ts is open in Code (its test bar)");
    await page.waitForTimeout(300);
    check((await page.locator(".cm-pvTest").count()) === 0, `R2: no run markers in a test file of a package not installed (${await page.locator(".cm-pvTest").count()})`);

    // R7: the "N test files" popover's rows open their menu from the keyboard (⇧F10)
    // the fixture's sources each have one test file: price.ts gets checkout.test.ts too, for this step
    const savedInfo = await T<any>("T.store.getState().info");
    await T(`(T.store.setState({ info: { ...T.store.getState().info, links: { ...T.store.getState().info.links, "${P}/price.ts": [...T.store.getState().info.links["${P}/price.ts"], { test: "${P}/checkout.test.ts", by: "import" }] } } }), 1)`);
    const multi = `${P}/price.ts`;
    {
      await openFromTree(multi);
      const mbar = page.getByRole("toolbar", { name: `Tests for ${multi.split("/").pop()}` });
      await mbar.waitFor({ timeout: 8000 });
      await mbar.getByRole("button", { name: /^\d+ test files/ }).click();
      const prow = page.locator(".pv-testbar__list-row").first();
      await prow.waitFor({ timeout: 4000 });
      check(has(await shiftF10(prow), "Open test", "Run", "Show in Tests"), "R7: ⇧F10 on a popover row opens its menu");
      await page.keyboard.press("Escape");
    }
    await page.evaluate((info) => (window as any).__pvTests.store.setState({ info }), savedInfo);
  }

  // ── Watch mode (spec test-watch F0–F4): real clicks, keys and saves on disk ─────────────────────
  {
    const W = "packages/watch/src";
    const save = (f: string) => appendFileSync(join(proj, f), `\n// ${Date.now()}\n`);
    const runId = () => T<string | undefined>("T.store.getState().run?.id");
    /** A new watch run after `prev` (its id), or null when none started in `ms`. */
    const nextWatchRun = (prev: string | undefined, ms = 10000) => waitT(`T.store.getState().run && T.store.getState().run.id !== ${JSON.stringify(prev)} && T.store.getState().run.trigger === "watch"`, ms).then(() => T<any>("T.store.getState().run"), () => null);
    const settle = () => waitT('T.store.getState().run?.status !== "running" && !T.store.getState().starting && ["idle", "paused"].includes(T.store.getState().watch.state)', 20000);
    const enterTests = async () => {
      if (!(await T<boolean>('E.getState().pluginSpace?.view === "tests"'))) {
        await rail.click();
        await waitT('E.getState().pluginSpace?.view === "tests"');
      }
    };
    await enterTests();
    // 3.1 the toolbar's toggle; aria-pressed follows
    const watchBtn = page.locator("[data-act=watch]");
    check((await watchBtn.getAttribute("aria-pressed")) === "false" && (await watchBtn.isEnabled()), "Watch: off at first, enabled (a package can run)");
    await watchBtn.click();
    await waitT("T.store.getState().watch.on");
    check((await watchBtn.getAttribute("aria-pressed")) === "true", "Watch: the toggle is pressed");
    check((await page.locator(".pv-tests__watchline").innerText()).startsWith("Watching"), "Watch: the state line says Watching");
    check(await watchBtn.evaluate((e) => { const r = e.getBoundingClientRect(); const p = e.closest(".pv-tests__toolbar")!.getBoundingClientRect(); return r.right <= p.right + 0.5 && r.width > 0; }), "Watch: the button fits in its bar (not cut off)");
    await shot("06-watch-on");
    await page.waitForTimeout(600); // the stream's per-folder watchers in place
    // 2.2 a save of the source: one run of its linked test, labelled Watch
    let prev = await runId();
    save(`${W}/watch-me.ts`);
    const first = await nextWatchRun(prev);
    check(!!first && JSON.stringify(first.files) === JSON.stringify([`${W}/watch-me.test.ts`]) && first.label.startsWith("Watch · "), `Watch: saving watch-me.ts runs watch-me.test.ts, labelled Watch (${first?.label}, ${first?.files})`);
    // 2.3 two saves during that [slow:1500] run: it ends stopped, a new watch run follows
    await page.waitForTimeout(150);
    save(`${W}/watch-me.ts`);
    await page.waitForTimeout(250);
    save(`${W}/watch-me.test.ts`);
    const second = await nextWatchRun(first?.id);
    check(!!second, "Watch: a save during a watch run starts a new run");
    check((await T<string | undefined>(`T.store.getState().runs.find((r) => r.id === ${JSON.stringify(first?.id)})?.status`)) === "stopped", "Watch: the first watch run ended stopped (cancel-and-restart)");
    await settle();
    // 2.6 a source with no linked test: no run (no 4xx either), a note
    prev = await runId();
    save(`${W}/unwatched.ts`);
    await page.waitForTimeout(900);
    check((await runId()) === prev, "Watch: unwatched.ts (no linked test) runs nothing");
    check((await page.locator(".pv-tests__watchline").innerText()).includes("No linked tests for unwatched.ts"), "Watch: the line says no linked tests");
    // 2.7 With coverage (the chevron's menu): a coverage run, its snapshot stored
    await page.locator("[data-act=watch-more]").click();
    await menu.waitFor({ timeout: 4000 });
    await menu.getByRole("menuitem", { name: /^With coverage/ }).click();
    await waitT("T.store.getState().watch.coverage");
    prev = await runId();
    save(`${W}/watch-me.ts`);
    const cov = await nextWatchRun(prev);
    check(cov?.mode === "coverage", `Watch with coverage: the run's mode is coverage (${cov?.mode})`);
    await settle();
    check(!!(await T<string | undefined>("T.store.getState().run?.coverage")), "Watch with coverage: a coverage snapshot is stored");
    check(!!(await watchBtn.getAttribute("aria-label"))?.includes("coverage") && ((await watchBtn.getAttribute("title")) ?? "").includes("coverage"), "Watch with coverage: the button says so");
    await page.locator("[data-act=watch-more]").click();
    await menu.waitFor({ timeout: 4000 });
    await menu.getByRole("menuitem", { name: /^With coverage/ }).click();
    await waitT("!T.store.getState().watch.coverage");
    // 3.4 right-click / ⇧F10: the chip, the status item, the test bar
    await watchBtn.click({ button: "right" });
    const chipLabels = await menuLabels();
    check(has(chipLabels, "Show in Tests", "Turn watch off", "With coverage", "Stop watching", "Copy"), `Watch chip menu (${chipLabels.join(" · ")})`);
    check(has(await shiftF10(watchBtn), "Turn watch off", "Stop watching"), "Watch chip: ⇧F10 opens its menu");
    const statusItem = page.locator(".pv-status__tests:not(.pv-covstatus)").first();
    check((await statusItem.innerText()).includes("Watching"), "status item: eye + Watching");
    await statusItem.click({ button: "right" });
    const stLabels = await menuLabels();
    check(has(stLabels, "Show in Tests", "Run all", "Stop", "Watch", "Watch with coverage", "Copy status"), `status item menu (${stLabels.join(" · ")})`);
    check(has(await shiftF10(statusItem), "Watch", "Watch with coverage"), "status item: ⇧F10 opens its menu");
    await page.locator(".pv-tests__summary").click({ button: "right" });
    check(has(await menuLabels(), "Run all", "Stop", "Watch", "Watch with coverage"), "the tree area's menu lists the Watch entries");
    await rail.click();
    await waitT("!E.getState().pluginSpace");
    await page.keyboard.press("Control+1");
    await waitT('E.getState().viewMode === "code"');
    await openFromTree(`${W}/watch-me.ts`);
    const wbar = page.getByRole("toolbar", { name: "Tests for watch-me.ts" });
    const wbarOk = await wbar.waitFor({ timeout: 8000 }).then(() => true, () => false);
    check(wbarOk && (await wbar.locator("[data-act=bar-watch]").getAttribute("aria-pressed")) === "true", "3.2 the test bar's eye shows the same state (pressed)");
    if (wbarOk) {
      await wbar.click({ button: "right", position: { x: 5, y: 10 } });
      const barLabels = await menuLabels();
      const at = (l: string) => barLabels.indexOf(l);
      check(has(barLabels, "Run", "Debug", "Run with coverage", "Watch", "Watch with coverage") && at("Run") < at("Watch") && at("Watch") < at("Watch with coverage") && at("Watch with coverage") < at("Copy"), `test bar menu: Watch entries after Run · Debug · Coverage, before Copy (${barLabels.join(" · ")})`);
      check(has(await shiftF10(wbar), "Watch", "Watch with coverage"), "test bar: ⇧F10 opens its menu with the Watch entries");
    }
    // 2.5 a debug run holds watch: saves are dropped and counted, nothing runs after it
    await enterTests();
    await row(`file:${cartFile}`).click({ button: "right" });
    await menu.waitFor({ timeout: 4000 });
    await menu.getByRole("menuitem", { name: /^Debug/ }).click();
    await waitT('T.store.getState().run?.mode === "debug" && T.store.getState().run?.status === "running"', 10000);
    const dbg = await runId();
    save(`${W}/watch-me.ts`);
    await waitT("T.store.getState().watch.skipped > 0", 5000).catch(() => {});
    check((await T<string>("T.store.getState().watch.paused")) === "debug" && (await T<number>("T.store.getState().watch.skipped")) > 0, "Watch during a debug run: paused, the change counted as skipped");
    check((await statusItem.innerText()).includes("Watch paused (debug)"), "status item: Watch paused (debug)");
    check((await page.locator(".pv-tests__watchline").innerText()).includes("skipped"), "the state line counts the skipped changes");
    await page.getByRole("button", { name: "Stop", exact: true }).first().click();
    await waitT(`T.store.getState().run?.id === ${JSON.stringify(dbg)} && T.store.getState().run.status !== "running"`, 15000);
    await page.waitForTimeout(800);
    check((await runId()) === dbg, "after the debug run: no watch run for the dropped change");
    save(`${W}/watch-me.ts`);
    check(!!(await nextWatchRun(dbg)), "after the debug run: the next save runs again");
    await settle();
    // 3.3 + 2.8 the palette toggles; a reload keeps watch on for this project
    await page.reload();
    await page.waitForFunction(() => (window as any).__pv?.getState().snapshot && (window as any).__pvTests, null, { timeout: 30000 });
    check(await waitT("T.store.getState().watch.on && T.store.getState().watch.ready", 10000).then(() => true, () => false), "a reload: watch is still on for this project");
    await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+p" : "Control+Shift+p");
    const qo = page.locator(".pv-quickopen input");
    await qo.waitFor({ timeout: 5000 });
    await qo.fill(">Toggle watch");
    await page.waitForTimeout(250);
    const items = await page.locator(".pv-quickopen .pv-codev__palette-item").allInnerTexts();
    check(items.some((t) => t.includes("Tests: Toggle watch")) && items.some((t) => t.includes("Tests: Toggle watch with coverage")), `palette: Tests: Toggle watch / with coverage (${items.length} items)`);
    await page.locator(".pv-quickopen .pv-codev__palette-item", { hasText: /Tests: Toggle watch(?! with)/ }).first().click();
    check(await waitT("!T.store.getState().watch.on", 4000).then(() => true, () => false), "palette: Tests: Toggle watch turns it off");
    // 8 off: a save runs nothing
    prev = await runId();
    save(`${W}/watch-me.ts`);
    await page.waitForTimeout(900);
    check((await runId()) === prev, "watch off: a save runs nothing");
    await shot("06-watch");
  }

  // ── test-more F1: node --test through the fake (pv-fake.json runner: node) ─────────────────────
  {
    await waitT("T.store.getState().run?.status !== 'running'", 20000);
    endedRun = (await T<string | undefined>("T.store.getState().run?.id")) ?? "";
    const nodeRow = row("pkg:packages/node");
    await nodeRow.scrollIntoViewIfNeeded();
    await nodeRow.click({ button: "right" });
    await menu.waitFor({ timeout: 4000 });
    await menu.locator("[role=menuitem]", { hasText: /^Run/ }).first().click();
    await waitRunEnd();
    const counts = await T<{ passed: number; failed: number; skipped: number }>("T.store.getState().run.counts");
    check(counts.passed === 3 && counts.failed === 1 && counts.skipped === 1, `node: Run from the package menu → passed 3 · failed 1 · skipped 1 (${JSON.stringify(counts)})`);
    check((await T<string>("T.store.getState().run.runner")) === "node" && (await T<string>("T.store.getState().run.command")).includes("--test-reporter=junit"), "node: the run is node --test with the junit reporter");
    const nodeLabels = await shiftF10(nodeRow);
    check(has(nodeLabels, "Run", "Debug", "Run with coverage"), `node: ⇧F10 on the package row: the runner menu (${nodeLabels.join(", ")})`);
  }

  // ── test-more F2: Playwright through the fake (pv-fake.json runner: playwright) ───────────────
  {
    const pwRow = row("pkg:packages/pw#playwright");
    await pwRow.scrollIntoViewIfNeeded();
    await pwRow.click({ button: "right" });
    await menu.waitFor({ timeout: 4000 });
    const labels = await menu.locator("[role=menuitem]").allInnerTexts();
    const debugOff = (await menu.locator("[role=menuitem]", { hasText: /^Debug/ }).getAttribute("aria-disabled").catch(() => null)) === "true" || (await menu.locator("[role=menuitem][data-disabled]", { hasText: /^Debug/ }).count()) > 0;
    check(has(labels.map((l) => l.split("\n")[0]!.trim()), "Run", "Show setup", "Browsers") && debugOff, `playwright: right-click: Run · Show setup · Browsers ▸, Debug disabled (${labels.join(", ").replace(/\n/g, " ")})`);
    const debugNote = (await menu.locator("[role=menuitem]", { hasText: /^Debug/ }).locator("[data-menu-note]").innerText().catch(() => "")).trim();
    check(debugNote.length > 0, `playwright: the disabled Debug says why in the menu (${debugNote})`);
    // Browsers ▸ firefox off (chromium stays): the next run passes --project=chromium only (AC2.6)
    const browsersItem = menu.locator("[role=menuitem]", { hasText: /^Browsers/ }).first();
    await browsersItem.hover();
    await browsersItem.click().catch(() => {});
    const ff = page.getByRole("menuitem", { name: /firefox/ }).first();
    await ff.waitFor({ timeout: 5000 });
    check((await page.getByRole("menuitem", { name: /chromium/ }).first().innerText()).startsWith("✓"), "playwright: Browsers ▸ lists the projects, the installed ones ticked");
    await ff.click({ timeout: 5000 });
    await page.keyboard.press("Escape").catch(() => {});
    await page.waitForTimeout(200);
    await pwRow.click({ button: "right" });
    await menu.waitFor({ timeout: 4000 });
    await menu.locator("[role=menuitem]", { hasText: /^Run/ }).first().click();
    await waitRunEnd();
    const cmd = await T<string>("T.store.getState().run.command");
    check(cmd.includes("--project=chromium") && !cmd.includes("--project=firefox"), `playwright: Browsers picker limits --project (${cmd.match(/--project=\S+/g)?.join(" ")})`);
    const hint = await T<{ command: string } | undefined>("T.store.getState().run.installHint");
    check(hint?.command === "bunx playwright install chromium", `playwright: [nobrowser] → the install command, nothing installed (${hint?.command})`);
    const nbStatus = await T<string>("T.store.getState().run.status");
    check(nbStatus === "failed" && !(await page.getByText(/Run crashed|╔|╚/).count()), `playwright: [nobrowser] ends as the browser-missing state, no crash panel (${nbStatus})`);
    const pwLabels = await shiftF10(pwRow);
    check(has(pwLabels, "Run", "Browsers", "Copy"), `playwright: ⇧F10 on the entry row opens its menu (${pwLabels.join(", ")})`);
    // run one file (cart.spec.ts) from its row
    await row("file:packages/pw/e2e/basket.spec.ts").click({ button: "right" });
    await menu.waitFor({ timeout: 4000 });
    await menu.locator("[role=menuitem]", { hasText: /^Run/ }).first().click();
    await waitRunEnd();
    const c2 = await T<{ passed: number; failed: number; skipped: number }>("T.store.getState().run.counts");
    check(c2.passed === 2 && c2.failed === 1 && c2.skipped === 1, `playwright: basket.spec.ts → passed 2 · failed 1 · skipped 1 (${JSON.stringify(c2)})`);
    const flaky = await T<boolean>("Object.values(T.store.getState().results).some((r) => r.flaky && r.status === 'passed')");
    check(flaky, "playwright: the [flaky] test passed with flaky set");

    await shot("07-playwright");
  }

  // the element menu's Tests group (a source element whose file has tests)
  await page.waitForTimeout(300);
  check(errors.length === 0, `no console errors${errors.length ? `: ${errors.slice(0, 3).join(" | ")}` : ""}`);
  const unexpected = bad.filter((b) => !/\/api\/(code|git)\//.test(b));
  check(unexpected.length === 0, `no unexpected 4xx${unexpected.length ? `: ${unexpected.slice(0, 3).join(" | ")}` : ""}`);
} catch (e) {
  failures++;
  process.exitCode = 1;
  console.error("✖ crashed:", (e as Error).message);
  await shot("crash");
  if (process.env.DEBUG) console.error(serverLog.slice(-3000));
} finally {
  await browser.close();
  console.log(`${failures ? `✖ ${failures} failed` : "✓ all passed"} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  process.exit(process.exitCode ?? 0);
}
