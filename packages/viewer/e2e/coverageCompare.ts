/**
 * Headless end-to-end test of comparing two coverage runs (F18) against the fake runner
 * (PERVIDERE_FAKE_TESTS=1, Appendix C). Self-contained: a copy of packages/fixtures/tests-app in a temp
 * folder, scanned, its own dev server on PORT (default 5401), stopped at the end (its process group).
 * Runs: A = all of shop; B = the same after un-skipping `[cov:admin]` in the copy's Badge.test.tsx;
 * C = skipped again; then a price.test.ts-only run (AC 6). No measured source is edited between runs
 * (A36 a: AC 5 is a unit test).
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/coverageCompare.ts [outDir]
 * It fails on any console error. KEEP=1 leaves the server and the folder.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Locator } from "playwright-core";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5401);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";
const t0 = Date.now();

// ── Setup ─────────────────────────────────────────────────────────────────────────────────────────
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-covcmp-e2e-")));
const proj = join(tmp, "tests-app");
cpSync(join(repo, "packages/fixtures/tests-app"), proj, { recursive: true, filter: (src) => !src.includes(".explorer") });
const git = (...args: string[]) => execFileSync("git", args, { cwd: proj, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
writeFileSync(join(proj, ".gitignore"), ".explorer/\nnode_modules/\n");
git("init", "-q", "-b", "main");
git("add", "-A");
git("commit", "-qm", "fixture");
const TEST = join(proj, "packages/shop/src/Badge.test.tsx");
const skipped = readFileSync(TEST, "utf8");
if (!skipped.includes('it.skip("shows the admin mark [cov:admin]"')) throw new Error("the fixture's [cov:admin] test is not skipped");
const snapshots = join(proj, ".explorer", "snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), proj, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env: { ...process.env, PERVIDERE_FAKE_TESTS: "1", PERVIDERE_SNAPSHOTS: snapshots, PERVIDERE_THREADS_DIR: join(tmp, "threads") }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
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
for (let i = 0; i < 150; i++) {
  try {
    if ((await fetch(`${url}api/agent`)).ok) break;
  } catch {
    /* not yet */
  }
  await Bun.sleep(200);
}

// ── Browser and helpers ───────────────────────────────────────────────────────────────────────────
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1700, height: 980 } });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(`${e.message} ${e.stack ?? ""}`.trim()));
page.on("console", (m) => {
  if (m.type() !== "error" || /^Failed to load resource: the server responded with a status of 4\d\d/.test(m.text())) return;
  errors.push(`${m.text()} @ ${m.location().url}:${m.location().lineNumber}`);
});
let failures = 0;
const check = (cond: boolean, msg: string) => (cond ? console.log(`✓ ${msg}`) : (failures++, console.error(`✖ ${msg}`), (process.exitCode = 1)));
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));
await page.addInitScript(() => localStorage.getItem("pervidere.scanMerge") || localStorage.setItem("pervidere.scanMerge", "false"));

const ev = <R,>(read: string) => page.evaluate((r) => new Function("T", "E", "C", "D", `return ${r}`)((window as any).__pvTests, (window as any).__pv, (window as any).__pvCoverage, (window as any).__pvCompare), read) as Promise<R>;
const waitFor = (cond: string, timeout = 15000) => page.waitForFunction((c) => new Function("T", "E", "C", `return ${c}`)((window as any).__pvTests, (window as any).__pv, (window as any).__pvCoverage), cond, { timeout, polling: 100 });
let endedRun = "";
const waitRunEnd = async () => {
  await waitFor(`T.store.getState().run && T.store.getState().run.id !== ${JSON.stringify(endedRun)} && T.store.getState().run.status !== "running"`, 25000);
  endedRun = await ev<string>("T.store.getState().run.id");
};
const menu = page.locator("[role=menu]").last();
async function menuLabels(close = true): Promise<string[]> {
  await menu.waitFor({ timeout: 4000 });
  const labels = await menu.locator("[role=menuitem]").allInnerTexts();
  if (close) {
    await page.waitForFunction(() => document.activeElement?.closest("[role=menu]"), null, { timeout: 1000 }).catch(() => {});
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden", timeout: 3000 }).catch(() => {});
  }
  return labels.map((l) => l.split("\n")[0]!.trim());
}
const labelsOr = (close = true) => menuLabels(close).catch(() => [] as string[]);
const has = (labels: string[], ...want: string[]) => want.every((w) => labels.some((l) => l.startsWith(w)));
const menuInDialog = async () => (await menu.waitFor({ timeout: 4000 }).catch(() => {}), page.evaluate(() => !!document.querySelector("[role=menu]")?.closest("[role=dialog]")));
const shiftF10 = async (target: Locator) => {
  await target.focus();
  await page.keyboard.press("Shift+F10");
  return labelsOr();
};
const pickMenu = async (label: string) => {
  await menu.waitFor({ timeout: 4000 });
  await menu.locator("[role=menuitem]", { hasText: label }).first().click();
  await page.waitForTimeout(300);
};
const P = "packages/shop/src";
const covBar = page.getByRole("region", { name: "Coverage" });
const status = page.locator("[aria-label^='Coverage '][aria-pressed]");
const dlg = page.locator("[role=dialog]").filter({ has: page.locator("[data-act=cmp-window]") });
const deltaLines = (delta: string) => dlg.locator(`section[data-path$="Badge.tsx"] tr[data-delta="${delta}"]`).evaluateAll((rs) => rs.map((r) => Number((r as HTMLElement).dataset.b)));
const runAgain = async () => {
  await covBar.locator("[data-act=cov-run-again]").click();
  await waitRunEnd();
  await page.waitForTimeout(400);
};
/** Opens the window from the Coverage bar's Compare ▾ › Previous run. */
const comparePrevious = async () => {
  await covBar.locator("[data-act=cov-compare]").click();
  const l = await labelsOr(false);
  await pickMenu("Previous run");
  await dlg.waitFor({ timeout: 8000 });
  await dlg.locator("[data-act=cmp-totals]").waitFor({ timeout: 8000 });
  return l;
};
const closeWindow = async () => {
  await page.keyboard.press("Escape");
  await dlg.waitFor({ state: "hidden", timeout: 4000 }).catch(() => {});
};

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot && (window as any).__pvTests && (window as any).__pvCoverage, null, { timeout: 30000 });
  await waitFor("T.store.getState().info?.packages.length > 0");

  // ── run A: all of shop with coverage (the Tests workspace) ──────────────────────────────────────
  await page.getByRole("tab", { name: /^Tests/ }).click();
  await waitFor('E.getState().pluginSpace?.view === "tests"');
  await page.locator("[data-act=run-coverage]").click();
  await waitRunEnd();
  await waitFor('C.getState().summaries["packages/shop"]?.snapshot.scope.key === "all"');
  const runA = await ev<string>('C.getState().summaries["packages/shop"].snapshot.id');
  await page.evaluate(() => (window as any).__pv.getState().leavePluginSpace());
  if ((await ev<string>("C.getState().mode")) === "off") await status.click();
  await waitFor('C.getState().mode === "all"');
  await covBar.waitFor({ timeout: 5000 });

  // with one run only: Previous run is off, Choose a run… too
  await covBar.locator("[data-act=cov-compare]").click();
  const oneL = await menu.locator("[role=menuitem][data-disabled], [role=menuitem][aria-disabled=true]").allInnerTexts().catch(() => []);
  await page.keyboard.press("Escape");
  check(oneL.some((l) => l.startsWith("Previous run")), `one run: Compare ▾ › Previous run is off (${oneL.join(" · ")})`);

  // ── run B: the [cov:admin] test un-skipped ──────────────────────────────────────────────────────
  writeFileSync(TEST, skipped.replace('it.skip("shows the admin mark [cov:admin]"', 'it("shows the admin mark [cov:admin]"'));
  await page.waitForTimeout(600);
  await runAgain();
  await waitFor(`C.getState().summaries["packages/shop"]?.snapshot.id !== ${JSON.stringify(runA)}`);
  const runB = await ev<string>('C.getState().summaries["packages/shop"].snapshot.id');
  const lensBefore = await ev<string>("C.getState().mode");

  // ── AC 1: Compare ▾ › Previous run: the window with source coverage and the totals ──────────────
  const cmpL = await comparePrevious();
  check(has(cmpL, "Previous run", "Choose a run…") && !cmpL.some((l) => l.startsWith("Before the assistant")), `Compare ▾: Previous run · Choose a run… (no Before Claude without a session) (${cmpL.join(" · ")})`);
  check((await dlg.locator("[data-act=cmp-window]").count()) === 1 && (await dlg.getByText("Coverage runs").count()) > 0, "AC 1: the window opens with the coverage runs content");
  const total = async (k: string) => ((await dlg.locator(`[data-total="${k}"]`).innerText()) ?? "").replace(/\s+/g, " ").trim();
  const stT = await total("Statements");
  const brT = await total("Branches");
  check(stT === "Statements 59% → 63.6% ▲", `AC 1 (A28): ${stT}`);
  check(brT === "Branches 63.3% → 73.3% ▲", `AC 1: ${brT}`);
  check((await dlg.locator("[data-act=cmp-run-base]").innerText()).includes("all tests in shop") && (await dlg.locator("[data-act=cmp-run-head]").innerText()).includes("main @"), "the header names both runs (scope · age · branch @ sha)");

  // ── AC 2: the file list ─────────────────────────────────────────────────────────────────────────
  const listed = await dlg.locator(".pv-ccmp-list__row").evaluateAll((rs) => rs.map((r) => `${(r as HTMLElement).dataset.mCmpfile?.split("/").pop()}:${(r as HTMLElement).dataset.flag}`));
  check(JSON.stringify(listed) === '["Badge.tsx:gained"]', `AC 2: only Badge.tsx as changed coverage (${listed.join(", ")})`);
  const badgeRow = dlg.locator(`.pv-ccmp-list__row[data-m-cmpfile="${P}/Badge.tsx"]`);
  const badgeText = (await badgeRow.innerText()).replace(/\s+/g, " ").trim();
  check(badgeText === "▲ Badge.tsx 63.6% → 90.9%", `AC 2: Badge.tsx Branches 63.6% → 90.9% ▲ (${badgeText})`);
  const noChange = dlg.locator("[data-act=cmp-nochange]");
  check((await noChange.innerText()).trim() === "No change (3)", `AC 2: No change (3), folded (${await noChange.innerText()})`);
  await noChange.click();
  const same = await dlg.locator(".pv-ccmp-list__row[data-flag=same]").evaluateAll((rs) => rs.map((r) => (r as HTMLElement).dataset.mCmpfile?.split("/").pop()).sort());
  check(JSON.stringify(same) === '["checkout.ts","fees.ts","price.ts"]' && !(await dlg.locator('[data-m-cmpfile$="Badge.test.tsx"]').count()), `AC 2: price, checkout, fees under No change; no test file (${same.join(", ")})`);
  await noChange.click({ button: "right" });
  const ncL = await labelsOr();
  check(has(ncL, "Fold", "Copy file list"), `the No change group's menu (${ncL.join(" · ")})`);
  await shot("01-window");

  // ── AC 3: the Code tab for Badge.tsx ────────────────────────────────────────────────────────────
  await dlg.getByRole("radio", { name: "Code" }).first().click();
  await badgeRow.click();
  await dlg.locator(`section[data-path$="Badge.tsx"] tr[data-cmp-line]`).first().waitFor({ timeout: 8000 });
  const gainedAB = await deltaLines("gained");
  check(JSON.stringify(gainedAB) === "[6,9,11,12,13,14,15,16]", `AC 3: exactly eight rows gained: 6, 9, 11–16 (${gainedAB})`);
  check((await deltaLines("lost")).length === 0, "AC 3: none lost");
  const r11 = dlg.locator(`section[data-path$="Badge.tsx"] tr[data-b="11"]`).first();
  const cells11 = await r11.locator("td.pv-cdiff__code").evaluateAll((cs) => cs.map((c) => (c as HTMLElement).dataset.cov));
  check(JSON.stringify(cells11) === '["missed","covered"]', `AC 3: line 11 left missed, right covered (${cells11})`);
  const r1to3 = await dlg.locator(`section[data-path$="Badge.tsx"] tr[data-cmp-line]`).evaluateAll((rs) =>
    rs.filter((r) => ["1", "2", "3"].includes((r as HTMLElement).dataset.b ?? "")).map((r) => `${[...r.querySelectorAll<HTMLElement>("td.pv-cdiff__code")].map((c) => c.dataset.cov).join("/")}${r.querySelector(".pv-cdelta")?.textContent}`),
  );
  check(JSON.stringify(r1to3) === '["missed/missed·","missed/missed·","missed/missed·"]', `AC 3: lines 1–3 missed on both sides with · (${r1to3.join(", ")})`);
  check((await r11.locator(".pv-cdelta").innerText()).trim() === "▲", "the delta column shows ▲ on a gained row");
  await shot("02-code-tab");

  // ── AC 9: right-click a gained row: D10's entries, inside the dialog; ⇧F10 on it too ─────────────
  await r11.click({ button: "right" });
  const inDlg = await menuInDialog();
  const rowL = await labelsOr();
  check(inDlg && JSON.stringify(rowL) === JSON.stringify(["Copy line", 'Copy "Badge.tsx:11 gained (0× → 1×)"', "Show in the Render tree tab", "Open in Code with the lens (closes this window)"]), `AC 9 (D10): the gained row's menu, inside the dialog, no Ask Claude (${rowL.join(" · ")})`);
  check(await dlg.isVisible(), "AC 9: the main window opened no menu; the dialog stays");
  const kL = await shiftF10(r11);
  check(has(kL, "Copy line", 'Copy "Badge.tsx:11 gained'), `⇧F10 on a code row (${kL.join(" · ")})`);
  // F7: the next row with a delta
  await r11.focus();
  await page.keyboard.press("F7");
  check((await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.b)) === "12", "F7 in the Code tab: the next row with a delta (12)");
  await page.keyboard.press("Shift+F7");
  check((await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.b)) === "11", "⇧F7: back to 11");
  // a file row's menu
  await badgeRow.click({ button: "right" });
  const fileL = await labelsOr();
  check(has(fileL, "Unpick", "Show the lines", "Show in", "Run its tests with coverage", "Copy", "Copy summary"), `AC 9: the file row's menu (${fileL.join(" · ")})`);
  const fileK = await shiftF10(badgeRow);
  check(has(fileK, "Unpick", "Copy summary"), `⇧F10 on a file row (${fileK.join(" · ")})`);
  // header runs, totals
  await dlg.locator("[data-act=cmp-run-base]").click({ button: "right" });
  const runL = await labelsOr();
  check(has(runL, "Swap sides", "Choose another run…", "Keep as a baseline…"), `the header run's menu (${runL.join(" · ")})`);
  await dlg.locator("[data-act=cmp-totals]").click({ button: "right" });
  check(has(await labelsOr(), "Copy summary"), "the totals' menu: Copy summary");
  check(has(await shiftF10(dlg.locator("[data-act=cmp-totals]")), "Copy summary"), "⇧F10 on the totals");
  // the window's own menu (empty space of the list)
  await dlg.locator(".pv-ccmp-list").click({ button: "right", position: { x: 20, y: 200 } });
  const winL = await labelsOr();
  check(has(winL, "Show every file", "Back", "View", "Files listed", "Swap sides", "Copy summary"), `the window's menu (${winL.join(" · ")})`);
  // Show in the Render tree tab (from line 13: Row's site in Badge)
  const r13 = dlg.locator(`section[data-path$="Badge.tsx"] tr[data-b="13"]`).first();
  await r13.click({ button: "right" });
  await pickMenu("Show in the Render tree tab");

  // ── AC 10: the Render tree tab: Row ▲ (missed → partial) ────────────────────────────────────────
  await dlg.locator(".pv-rtree__list [role=treeitem]").first().waitFor({ timeout: 8000 });
  check((await dlg.getByRole("radio", { name: "Render tree" }).getAttribute("aria-checked")) === "true" || (await dlg.getByRole("radio", { name: "Render tree" }).getAttribute("data-state")) === "checked", "Show in the Render tree tab switched the view");
  const rowTree = dlg.locator(".pv-rtree__list [role=treeitem]", { hasText: /^<Row/ }).first();
  await rowTree.waitFor({ timeout: 8000 });
  await page.waitForFunction(() => document.querySelector("[data-act=cmp-window] .pv-rtree__list [role=treeitem][data-delta]"), null, { timeout: 8000 }).catch(() => {});
  const rowMark = { delta: await rowTree.getAttribute("data-delta"), cov: await rowTree.getAttribute("data-cov"), text: (await rowTree.innerText()).replace(/\s+/g, " ") };
  check(rowMark.delta === "gained" && rowMark.cov === "partial" && rowMark.text.includes("▲"), `AC 10: Row's row ▲ (missed → partial) (${JSON.stringify(rowMark)})`);
  await rowTree.click({ button: "right" });
  const treeL = await labelsOr();
  check(has(treeL, "Pick", "Show in", "Open in Code with the lens", 'Copy "Row rendered here: 0× → 1× (gained)"'), `a tree row's menu copies its own mark (${treeL.join(" · ")})`);
  await shot("03-render-tree");
  // Call tree and Diagram tabs carry marks too
  await dlg.getByRole("radio", { name: "Call tree" }).click();
  await dlg.locator(".pv-calls [role=treeitem][data-cov]").first().waitFor({ timeout: 8000 }).catch(() => {});
  check((await dlg.locator(".pv-calls [role=treeitem][data-cov]").count()) > 0, "the Call tree tab: rows with the newer run's marks");
  await dlg.getByRole("radio", { name: "Diagram" }).click();
  await page.waitForFunction(() => [...document.querySelectorAll("[data-act=cmp-window] .react-flow__node")].some((n) => n.textContent?.includes("→")), null, { timeout: 10000 }).catch(() => {});
  const chips = await dlg.locator(".react-flow__node").evaluateAll((ns) => ns.map((n) => n.textContent ?? "").filter((t) => t.includes("→")).length);
  check(chips > 0, `the Diagram tab: cards' chips read "a → b" (${chips})`);
  const card = dlg.locator(".react-flow__node-card", { hasText: "→" }).first();
  await card.click({ button: "right" });
  const cardIn = await menuInDialog();
  const cardL = await labelsOr();
  check(cardIn && has(cardL, "Show the lines", "Show in", "Open in Code with the lens", "Copy name", 'Copy "Badge: '), `a diagram card's menu (the window's element menu), inside the dialog (${cardL.join(" · ")})`);
  await shot("04-diagram");
  // By element
  await dlg.getByRole("radio", { name: "By element" }).click();
  const elText = (await dlg.locator(".pv-ccmp-list__row[data-m-el]").first().innerText()).replace(/\s+/g, " ").trim();
  check(elText === "▲ Badge 3 / 5 → 4 / 5 statements · 7 / 11 → 10 / 11 branches", `By element: ${elText}`);
  await dlg.locator(".pv-ccmp-list__row[data-m-el]").first().click({ button: "right" });
  const elL = await labelsOr();
  check(has(elL, "Show the lines", "Copy name", 'Copy "Badge'), `an element row's menu (${elL.join(" · ")})`);
  await dlg.getByRole("radio", { name: /^All/ }).click();
  await dlg.getByRole("radio", { name: "Code" }).first().click();

  // ── AC 9: Escape closes; the app's lens is what it was ──────────────────────────────────────────
  await closeWindow();
  check(!(await dlg.isVisible()), "AC 9: Escape closes the window");
  check((await ev<string>("C.getState().mode")) === lensBefore, `AC 9: the lens mode is what it was (${lensBefore})`);

  // ── AC 4: run C (skipped again), compare C with B: the same eight lines lost ────────────────────
  writeFileSync(TEST, skipped);
  await page.waitForTimeout(600);
  await runAgain();
  await waitFor(`C.getState().summaries["packages/shop"]?.snapshot.id !== ${JSON.stringify(runB)}`);
  await comparePrevious();
  check((await dlg.locator("[data-act=cmp-run-base]").getAttribute("title")) !== null, "the window opened on C and B");
  check((await total("Statements")) === "Statements 63.6% → 59% ▼" && (await total("Branches")) === "Branches 73.3% → 63.3% ▼", `AC 4: the totals show ▼ (${await total("Statements")} · ${await total("Branches")})`);
  await dlg.getByRole("radio", { name: /^Lost/ }).click();
  const lostList = await dlg.locator(".pv-ccmp-list__row").evaluateAll((rs) => rs.map((r) => (r as HTMLElement).dataset.mCmpfile?.split("/").pop()));
  check(JSON.stringify(lostList) === '["Badge.tsx"]', `AC 4: the Lost filter holds Badge.tsx (${lostList})`);
  await dlg.locator(`.pv-ccmp-list__row[data-m-cmpfile="${P}/Badge.tsx"]`).click();
  await dlg.locator(`section[data-path$="Badge.tsx"] tr[data-cmp-line]`).first().waitFor({ timeout: 8000 });
  const lostCB = await deltaLines("lost");
  check(JSON.stringify(lostCB) === "[6,9,11,12,13,14,15,16]" && (await deltaLines("gained")).length === 0, `AC 4: the same eight lines lost with ▼ (${lostCB})`);
  check((await dlg.locator(`section[data-path$="Badge.tsx"] tr[data-b="11"] .pv-cdelta`).first().innerText()).trim() === "▼", "AC 4: ▼ in the delta column");
  await dlg.locator(`section[data-path$="Badge.tsx"] tr[data-b="11"]`).first().click({ button: "right" });
  const lostL = await labelsOr();
  check(JSON.stringify(lostL) === JSON.stringify(["Copy line", 'Copy "Badge.tsx:11 lost (1× → 0×)"', "Show in the Render tree tab", "Open in Code with the lens (closes this window)", "Ask Claude why this lost coverage"]), `D10: a lost row's menu ends with Ask Claude why this lost coverage (${lostL.join(" · ")})`);
  // Swap sides: the newer on the left
  await dlg.locator("[data-act=cmp-swap]").click();
  await page.waitForTimeout(600);
  check((await total("Statements")) === "Statements 59% → 63.6% ▲", `Swap sides: the totals turn round (${await total("Statements")})`);
  await shot("05-lost");
  await closeWindow();

  // ── AC 6: a price.test.ts run against all of shop: the banner; Badge.tsx only in the older run ──
  await page.evaluate(() => (window as any).__pv.getState().setViewMode("code"));
  const parts = `${P}/price.ts`.split("/");
  for (let k = 1; k < parts.length; k++) {
    const dir = page.locator(`[role=treeitem][data-id="dir:${parts.slice(0, k).join("/")}"]`).first();
    if (!(await dir.count())) continue;
    if ((await dir.getAttribute("aria-expanded")) !== "true") await dir.click();
    await page.waitForTimeout(150);
  }
  await page.locator(`[role=treeitem][data-id="file:${P}/price.ts"], [role=treeitem][data-id="${P}/price.ts"]`).first().click();
  const bar = page.getByRole("toolbar", { name: "Tests for price.ts" });
  await bar.waitFor({ timeout: 8000 });
  await bar.locator("[data-act=bar-coverage]").click();
  await waitRunEnd();
  await waitFor('C.getState().summaries["packages/shop"]?.snapshot.scope.label === "from price.test.ts"');
  // the run picker: an all-of-shop run's row › Compare with the shown one
  await covBar.locator("[data-act=cov-runs]").click();
  const allRow = page.locator(".pv-covpick__row", { hasText: "all tests in shop" }).first();
  await allRow.waitFor({ timeout: 5000 });
  await allRow.click({ button: "right" });
  await pickMenu("Compare with the shown one");
  await dlg.waitFor({ timeout: 8000 });
  const banner = dlg.locator("[data-act=cmp-banner-scopes]");
  await banner.waitFor({ timeout: 8000 });
  check((await banner.innerText()).trim() === "Different scopes: 'all tests in shop' and 'from price.test.ts'", `AC 6: ${await banner.innerText()}`);
  const badgeOnly = dlg.locator(`.pv-ccmp-list__row[data-m-cmpfile="${P}/Badge.tsx"]`);
  check((await badgeOnly.getAttribute("data-flag")) === "only-old" && (await badgeOnly.innerText()).includes("only in the older run"), `AC 6: Badge.tsx is "only in the older run" (${(await badgeOnly.innerText()).replace(/\s+/g, " ")})`);
  await banner.click({ button: "right" });
  const banL = await labelsOr();
  check(has(banL, "Copy", "Choose another run…"), `A42: the scope banner's menu (${banL.join(" · ")})`);
  check(has(await shiftF10(banner), "Copy", "Choose another run…"), "⇧F10 on the banner");
  // Choose another run…: the chooser lists the package's other runs; right-click a row in it
  await dlg.locator("[data-act=cmp-run-base]").click();
  const chooserRow = page.locator(".pv-ccmp-chooser .pv-covpick__row").first();
  await chooserRow.waitFor({ timeout: 5000 });
  check((await page.locator(".pv-ccmp-chooser .pv-covpick__row").count()) >= 2, "Choose another run: the package's other runs are listed");
  await chooserRow.click({ button: "right" });
  check(has(await labelsOr(), "Use as the older run", "Copy run name"), "a chooser row's menu");
  await page.keyboard.press("Escape");
  await shot("06-scopes");
  await closeWindow();

  // the palette's command opens it too
  await page.keyboard.press("Control+Shift+P");
  await page.keyboard.type("Coverage: Compare with the previous run");
  await page.waitForTimeout(300);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(800);
  // (price.test.ts has no previous run of its own scope: the palette says so instead of opening)
  check(!(await dlg.isVisible()), "the palette: no previous run of the same scope, no window");
  // "Coverage: Compare runs…" (Choose a run…): the window on the shown run with the older side's chooser open
  await page.keyboard.press("Control+Shift+P");
  await page.keyboard.type("Coverage: Compare runs");
  await page.waitForTimeout(300);
  await page.keyboard.press("Enter");
  await dlg.waitFor({ timeout: 8000 });
  await page.locator(".pv-ccmp-chooser .pv-covpick__row").first().waitFor({ timeout: 8000 }).catch(() => {});
  check((await page.locator(".pv-ccmp-chooser .pv-covpick__row").count()) >= 1, "the palette's Compare runs…: the window opens with the run chooser");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  await closeWindow();
  // "Coverage: Keep this run as a baseline…": the app's own name dialog
  await page.keyboard.press("Control+Shift+P");
  await page.keyboard.type("Coverage: Keep this run");
  await page.waitForTimeout(300);
  await page.keyboard.press("Enter");
  const keepDlg = page.locator("[role=dialog]", { hasText: "Keep this run as a baseline" });
  await keepDlg.waitFor({ timeout: 5000 }).catch(() => {});
  check(await keepDlg.isVisible(), "the palette's Keep this run as a baseline… opens the name dialog");
  await page.keyboard.press("Escape");
  await keepDlg.waitFor({ state: "hidden", timeout: 3000 }).catch(() => {});
  check((await ev<string>("C.getState().mode")) === lensBefore, "the lens mode never moved");

  check(errors.length === 0, `no console errors (${errors.slice(0, 3).join(" | ")})`);
} catch (e) {
  failures++;
  process.exitCode = 1;
  console.error("✖ crashed:", e);
  await shot("crash");
  console.error(serverLog.slice(-2000));
} finally {
  await browser.close();
  console.log(failures ? `${failures} check(s) failed` : `all passed (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  process.exit(failures ? 1 : 0);
}
