/**
 * Headless end-to-end test of coverage and the lens (stage 2: F8–F15, F10) against the fake runner
 * (PERVIDERE_FAKE_TESTS=1), which writes Appendix C's coverage (covered lines, a partial branch in
 * conditional JSX, never-run call sites; packages/nocov: the provider is missing). Self-contained: a
 * copy of packages/fixtures/tests-app in a temp folder (git repo), scanned, its own dev server on PORT
 * (default 5249), stopped at the end (its process group); coverage is kept under the copy's .explorer.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/coverageLens.ts [outDir]
 * It fails on any console error or unexpected 4xx. KEEP=1 leaves the server and the folder.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { fixtureLogin, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5249);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";
const t0 = Date.now();

// ── Setup ─────────────────────────────────────────────────────────────────────────────────────────
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-cov-e2e-")));
const proj = join(tmp, "tests-app");
cpSync(join(repo, "packages/fixtures/tests-app"), proj, { recursive: true, filter: (src) => !src.includes(".explorer") });
const git = (...args: string[]) => execFileSync("git", args, { cwd: proj, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
writeFileSync(join(proj, ".gitignore"), ".explorer/\nnode_modules/\n");
git("init", "-q");
git("add", "-A");
git("commit", "-qm", "init");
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
await signIn(server, proj);

// ── Browser and helpers ───────────────────────────────────────────────────────────────────────────
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 2, httpCredentials: fixtureLogin(url) });
// the Details in front: the assistant is on the right by default
await page.addInitScript(() => localStorage.getItem("pervidere.agentOpen") ?? localStorage.setItem("pervidere.agentOpen", "false"));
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
/** The trees show the open file (per-file views): it's opened, then its view is picked. */
const openView = async (file: string, view: "tree" | "calls") => {
  await page.evaluate((f) => (window as any).__pvCode.openCode({ file: f, line: 1 }), file);
  await page.evaluate((v) => (window as any).__pv.getState().setFileView(v), view);
};
const has = (labels: string[], ...want: string[]) => want.every((w) => labels.some((l) => l.startsWith(w)));
const P = "packages/shop/src";

const waitC = (cond: string, timeout = 15000) => page.waitForFunction((c) => new Function("C", "E", `return ${c}`)((window as any).__pvCoverage, (window as any).__pv), cond, { timeout, polling: 100 });
const lineStates = () =>
  page.evaluate(() => {
    const out: Record<string, number[]> = {};
    for (const m of document.querySelectorAll<HTMLElement>(".cm-pvCovGutter .cm-pvCov[data-state]")) {
      const el = m.closest(".cm-gutterElement") as HTMLElement;
      const top = el.getBoundingClientRect().top;
      // the line whose number sits at the same height
      const num = [...document.querySelectorAll<HTMLElement>(".cm-lineNumbers .cm-gutterElement")].find((n) => Math.abs(n.getBoundingClientRect().top - top) < 2);
      const l = Number(num?.innerText);
      if (l) (out[m.dataset.state!] ??= []).push(l);
    }
    for (const k of Object.keys(out)) out[k]!.sort((a, b) => a - b);
    return out;
  });
/** The caret's line: the active line's number in the gutter (highlightActiveLineGutter). */
const caretLine = () => page.evaluate(() => Number((document.querySelector(".cm-lineNumbers .cm-activeLineGutter") as HTMLElement | null)?.innerText ?? 0));

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot && (window as any).__pvTests && (window as any).__pvCoverage, null, { timeout: 30000 });
  await waitT("T.store.getState().info?.packages.length > 0");

  // ── F8: a run with coverage from the test bar; the chip ─────────────────────────────────────────
  await page.evaluate(() => (window as any).__pv.getState().setViewMode("code"));
  await openFromTree(`${P}/price.ts`);
  const bar = page.getByRole("toolbar", { name: "Tests for price.ts" });
  await bar.waitFor({ timeout: 8000 });
  check(await bar.locator("[data-act=bar-coverage]").isEnabled(), "the test bar's Coverage button is live");
  await bar.locator("[data-act=bar-coverage]").click();
  await waitRunEnd();
  check((await T<string>("T.store.getState().run.mode")) === "coverage", "the run was a coverage run");
  await waitC('Object.keys(C.getState().summaries).includes("packages/shop")');
  const chip = bar.locator("[data-act=bar-cov-chip]");
  await chip.waitFor({ timeout: 5000 });
  const chipText = await chip.innerText();
  check(/Lines \d+(\.\d)?% · Branches \d+(\.\d)?%/.test(chipText), `the bar's chip: ${chipText}`);
  check((await bar.locator("[data-act=bar-cov-missing]").innerText()) === "4 branches missing", "the bar says 4 branches missing");

  // What's missing popover (F9 AC 4)
  await bar.locator("[data-act=bar-cov-missing]").click();
  const miss = page.locator(".pv-covmiss").last();
  await miss.waitFor({ timeout: 5000 });
  const missText = await miss.innerText();
  check(missText.toLowerCase().includes("lines never run · 4") && missText.toLowerCase().includes("functions never called") && missText.includes("unused · line 17"), `What's missing: lines, branches, functions (${missText.replace(/\n/g, " | ").slice(0, 300)})`);
  await miss.locator(".pv-covmiss__item", { hasText: "default:" }).first().click();
  await page.waitForTimeout(400);
  check((await caretLine()) === 13, `clicking 'line 8 · switch · default:' puts the caret on line 13 (${await caretLine()})`);
  await shot("01-missing");
  await bar.locator("[data-act=bar-cov-missing]").click();
  await page.locator(".pv-covmiss__item", { hasText: "default:" }).first().click({ button: "right" });
  check(has(await menuLabels(), "Go to line", "Copy"), "a missing item's menu");
  await page.keyboard.press("Escape");

  // ── F12: the lens ────────────────────────────────────────────────────────────────────────────────
  await chip.click();
  await waitC('C.getState().mode === "all"');
  const covBar = page.getByRole("region", { name: "Coverage" });
  await covBar.waitFor({ timeout: 5000 });
  check((await covBar.innerText()).includes("Branches"), "the Coverage bar shows totals with branches");
  await page.locator(".cm-pvCov").first().waitFor({ timeout: 8000 });
  const st = await lineStates();
  check(JSON.stringify(st.missed) === "[3,9,10,13,14,17,18,19]", `Code strip: missed on 3, 9, 10, 13, 14, 17, 18, 19 (${st.missed})`);
  check(JSON.stringify(st.partial) === "[2,5]", `Code strip: partial on 2, 5 (${st.partial})`);
  check(JSON.stringify(st.covered) === "[1,4,6,7,8,11,12,15,16]", `Code strip: covered on 1, 4, 6–8, 11, 12, 15, 16 (${st.covered})`);
  check((await page.locator(".cm-pvCovLine[data-state=missed]").count()) === 8, "the same lines carry the tint");
  check((await page.locator(".cm-pvCovMiss").count()) >= 4, "untaken arms are underlined");
  // F7 steps through uncovered lines (AC 6)
  await page.locator(".cm-content .cm-line").first().click();
  const stops: number[] = [];
  for (let i = 0; i < 7; i++) {
    await page.keyboard.press("F7");
    await page.waitForTimeout(120);
    stops.push(await caretLine());
  }
  check(JSON.stringify(stops) === "[2,3,5,9,13,17,2]", `F7: 2, 3, 5, 9, 13, 17, then wraps to 2 (${stops})`);
  await shot("02-code-lens");

  // m2 / m3 (fix round 1): the underline's and the strip's words in the editor's own tooltip, one line, apart from TypeScript's hover
  await page.mouse.move(5, 5);
  const under = page.locator(".cm-pvCovMiss", { hasText: "qty * 9" }).first();
  await under.hover();
  const covTip = page.locator(".cm-tooltip .cm-pvCovTip").first();
  await covTip.waitFor({ timeout: 3000 }).catch(() => {});
  const underTipText = (await covTip.count()) ? (await covTip.innerText()).replace(/\n/g, " ⏎ ") : "";
  check(underTipText === "Never the value when true (qty * 9) (1 of 2 branches taken)", `the underline's tooltip on one line (${underTipText})`);
  const shared = await page.evaluate(() => {
    const t = document.querySelector(".cm-tooltip .cm-pvCovTip")?.closest(".cm-tooltip");
    return t ? t.querySelectorAll(".cm-tooltip-section").length + (t.classList.contains("cm-tooltip-hover") ? 1 : 0) : -1;
  });
  check(shared === 0, `the coverage tooltip is its own, not stacked with TypeScript's hover (${shared})`);
  await page.mouse.move(5, 5);
  await page.waitForTimeout(200);
  const strip6 = await page.evaluate(() => {
    const num = [...document.querySelectorAll<HTMLElement>(".cm-lineNumbers .cm-gutterElement")].find((n) => n.innerText === "6");
    const top = num?.getBoundingClientRect().top ?? -1;
    const g = [...document.querySelectorAll<HTMLElement>(".cm-pvCovGutter .cm-gutterElement")].find((x) => Math.abs(x.getBoundingClientRect().top - top) < 2);
    const r = g?.getBoundingClientRect();
    return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2, title: g!.querySelector(".cm-pvCov")?.getAttribute("title") ?? null } : null;
  });
  check(!!strip6 && strip6.title === null, `the strip has no native title (${JSON.stringify(strip6)})`);
  if (strip6) await page.mouse.move(strip6.x, strip6.y);
  await covTip.waitFor({ timeout: 3000 }).catch(() => {});
  const stripTip = (await covTip.count()) ? await covTip.innerText() : "";
  check(stripTip === "Ran 5 times", `hovering the strip on line 6: the editor's tooltip reads "Ran 5 times" (${stripTip})`);
  await page.mouse.move(5, 5);

  // menus of the strip, the bar, the status item
  await page.locator(".cm-pvCovGutter .cm-gutterElement").nth(3).click({ button: "right" });
  const stripL = await labelsOr();
  check(stripL.length > 2, `the strip's menu (${stripL.join(" · ")})`);
  await covBar.click({ button: "right", position: { x: 5, y: 5 } });
  const barL = await labelsOr();
  check(has(barL, "Coverage", "Run again with coverage", "Keep this run as a baseline", "Copy summary", "Clear coverage"), `the Coverage bar's menu, with Keep this run as a baseline (${barL.join(" · ")})`);
  const barK = await shiftF10(covBar);
  check(has(barK, "Coverage", "Run again with coverage"), `⇧F10 on the Coverage bar (${barK.join(" · ")})`);
  // T2: a 40 px bar whose legend explains the backgrounds under the code (swatch + word), folded to "?" when narrow
  const barH = await covBar.evaluate((el) => el.getBoundingClientRect().height);
  check(barH >= 39.5, `T2 the Coverage bar is 40 px tall (${barH})`);
  const keys = covBar.locator(".pv-covbar__key");
  const words = await keys.locator(".pv-covbar__word").allInnerTexts();
  check(JSON.stringify(words) === JSON.stringify(["Covered", "Partly", "Not covered", "Not measured"]) && (await keys.locator(".pv-cov-swatch").count()) === 4, `T2 the legend: four swatches with their words (${words})`);
  const missedBg = await covBar.locator('.pv-cov-swatch[data-cov="missed"]').evaluate((el) => getComputedStyle(el).backgroundImage);
  check(missedBg.includes("gradient"), `T2 the "Not covered" swatch shows the line background (${missedBg.slice(0, 60)})`);
  await shot("t2-coverage-bar");
  await keys.nth(2).click({ button: "right" });
  const keyL = await labelsOr();
  check(has(keyL, "Copy what it means", "Coverage lens"), `T2 right-click on a legend key (${keyL.join(" · ")})`);
  await page.keyboard.press("Escape");
  await covBar.locator('[data-act="cov-legend-help"]').click();
  const helpRows = page.locator(".pv-covbar__keyrow");
  await helpRows.first().waitFor({ timeout: 3000 }).catch(() => {});
  const helpText = (await helpRows.allInnerTexts()).join(" | ");
  check((await helpRows.count()) === 5 && /Not covered/.test(helpText) && /No background/.test(helpText), `T2 the ? popover lists every background with its words (${helpText.slice(0, 120)}…)`);
  await shot("t2-legend-popover");
  await helpRows.nth(1).click({ button: "right" });
  check(has(await labelsOr(), "Copy what it means"), "T2 right-click on a legend row in the popover");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  const wideVp = page.viewportSize()!;
  await page.setViewportSize({ width: 1000, height: wideVp.height });
  await page.waitForTimeout(300);
  check(!(await keys.locator(".pv-covbar__word").first().isVisible()) && (await keys.locator(".pv-cov-swatch").first().isVisible()), "T2 a narrow bar keeps the swatches and folds the words away (they're in the ? popover)");
  await shot("t2-coverage-bar-narrow");
  await page.setViewportSize(wideVp);
  await page.waitForTimeout(300);

  const status = page.locator("[aria-label^='Coverage '][aria-pressed]");
  check(await status.isVisible(), "the status bar's coverage item");
  await status.click({ button: "right" });
  check((await menuLabels()).length > 0, "the status item's menu");

  // stale: an edit makes the touched line 'not measured', undo brings the mark back
  await page.locator(".cm-content .cm-line").nth(2).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" // edit");
  await page.waitForTimeout(300);
  check((await lineStates()).missed?.includes(3) === false, "an edited line loses its mark");
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(300);
  check((await lineStates()).missed?.includes(3) === true, "undo brings it back");

  // ── F8: run all with coverage from the Tests workspace; the Coverage tab ─────────────────────────
  await page.getByRole("tab", { name: /^Tests/ }).click();
  await waitT('E.getState().pluginSpace?.view === "tests"');
  await page.locator("[data-act=run-coverage]").click();
  await waitRunEnd();
  await waitC('C.getState().summaries["packages/shop"]?.snapshot.scope.key === "all"');
  await page.getByRole("tab", { name: "Coverage" }).click();
  const tab = page.getByTestId("coverage-tab");
  await tab.waitFor({ timeout: 5000 });
  const tabText = await tab.innerText();
  check(tabText.includes("Badge.tsx") && tabText.includes("price.ts") && tabText.includes("fees.ts"), "Coverage tab: the measured files are listed");
  check(/Not measured in this run \(\d+, no test loaded them\): .*main\.tsx/.test(tabText), "Coverage tab: main.tsx is not measured (no test loaded it)");
  // T3: the not-measured line names five files at most (the rest behind "+N more"), right-click: Copy list
  const notMeasured = tab.locator("[data-act=cov-notmeasured]");
  const named = ((await notMeasured.innerText()).split("): ")[1] ?? "").replace(/\s*\+\d+ more$/, "").split(", ").filter(Boolean);
  check(named.length >= 1 && named.length <= 5, `T3 the not-measured line names at most 5 files (${named.join(", ")})`);
  await notMeasured.locator(".pv-covtab__more").hover().catch(() => {});
  await page.waitForTimeout(700);
  await shot("t3-not-measured");
  await notMeasured.click({ button: "right", position: { x: 8, y: 6 } });
  check(has(await labelsOr(), "Copy list", "Copy paths"), "T3 the not-measured line's menu: Copy list, Copy paths");
  const firstRow = tab.locator("tbody tr").first();
  await firstRow.click({ button: "right" });
  check(has(await menuLabels(), "Copy"), "a Coverage table row's menu");
  await tab.locator("th").nth(1).click({ button: "right" });
  check((await labelsOr()).some((l) => l.startsWith("Sort")), "the table header's menu");
  // m1 (fix round 1): the headers sort from the keyboard, aria-sort follows; ⇧F10 on one opens Sort by
  const linesHead = tab.locator("th", { hasText: "Lines" }).first();
  const linesBtn = linesHead.locator("button");
  check((await linesBtn.count()) === 1, "a header is a button (Tab reaches it)");
  if (await linesBtn.count()) {
    await linesBtn.focus();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(100);
    const s1 = await linesHead.getAttribute("aria-sort");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(100);
    const s2 = await linesHead.getAttribute("aria-sort");
    check(s1 === "ascending" && s2 === "descending", `Enter on the Lines header sorts: ${s1}, then ${s2}`);
    const headK = await shiftF10(linesBtn);
    check(has(headK, "Sort by", "Reset sort"), `⇧F10 on a header: Sort by · Reset sort (${headK.join(" · ")})`);
  }
  await shot("03-coverage-tab");

  // ── F13: the Render tree ─────────────────────────────────────────────────────────────────────────
  await page.evaluate((id) => { const s = (window as any).__pv.getState(); s.leavePluginSpace?.(); s.inspect(undefined); s.select(id); }, `${P}/Badge.tsx#Badge`);
  await openView(`${P}/Badge.tsx`, "tree");
  const rtRow = page.locator('.pv-rtree__list [role=treeitem][data-cov="missed"]', { hasText: "Row" }).first();
  await rtRow.waitFor({ timeout: 8000 }).catch(() => {});
  check((await rtRow.count()) > 0 && (await rtRow.innerText()).includes("Row"), "Render tree: Row (never rendered) is marked not covered");
  const pill = page.locator(".pv-rtree__list [data-cov][data-menu]").first();
  check((await pill.count()) > 0, "Render tree: the when-pills carry coverage");
  if (await pill.count()) {
    await pill.click({ button: "right" });
    check((await labelsOr()).length > 0, "a pill's menu");
  }
  // (guarded: a missing row fails its check above instead of ending the run, so the later views are still checked)
  if (await rtRow.count()) {
    await rtRow.click({ button: "right" });
    check(has(await menuLabels(), "Show what's missing in it"), "Render tree row menu: the lens's entries");
    await page.keyboard.press("Escape");
  }
  await shot("03-render-tree");
  // m5 (fix round 1): from main.tsx (in no run): Badge not measured but reads its own 60%; the entry row reads "1 never"
  await page.evaluate((id) => { const s = (window as any).__pv.getState(); s.inspect(undefined); s.select(id); }, `${P}/main.tsx`);
  await openView(`${P}/main.tsx`, "tree");
  check((await page.getByRole("radiogroup", { name: "View of this file" }).getByRole("radio", { checked: true }).innerText()).includes("Render tree"), "IDE-82 main.tsx, which only renders, has a Render tree");
  const badgeRow = page.locator('.pv-rtree__list [role=treeitem][data-cov="none"]', { hasText: "Badge" }).first();
  await badgeRow.waitFor({ timeout: 8000 }).catch(() => {});
  const badgePct = (await badgeRow.count()) ? await badgeRow.locator(".pv-cov-pct").innerText() : "";
  check(badgePct === "60%", `Render tree: Badge (not measured here) reads its own 60% at its right (${badgePct})`);
  const entry = page.locator(".pv-rtree__list .pv-cov-entry").first();
  const entryText = (await entry.count()) ? await entry.innerText() : "";
  check(entryText === "1 never", `Render tree: the entry row reads "1 never" (${entryText})`);
  await page.evaluate((id) => { const s = (window as any).__pv.getState(); s.inspect(undefined); s.select(id); }, `${P}/Badge.tsx#Badge`);

  // ── F14: the Call tree ───────────────────────────────────────────────────────────────────────────
  await page.evaluate((id) => { const s = (window as any).__pv.getState(); s.inspect(undefined); s.select(id); }, `${P}/checkout.ts#checkout`);
  await openView(`${P}/checkout.ts`, "calls");
  await page.locator(".pv-calls [role=treeitem][data-cov]").first().waitFor({ timeout: 8000 }).catch(() => {});
  const auditRow = page.locator(".pv-calls [role=treeitem][data-cov]", { hasText: "audit(msg)" }).first();
  // (the rows' data comes per file: wait for audit's own mark, not just the first row's)
  await page.locator('.pv-calls [role=treeitem][data-cov="missed"]', { hasText: "audit(msg)" }).first().waitFor({ timeout: 8000 }).catch(() => {});
  check((await auditRow.getAttribute("data-cov")) === "missed", "Call tree: audit's first call never ran");
  const feeRow = page.locator(".pv-calls [role=treeitem][data-cov]", { hasText: "fee(n)" }).first();
  check(["covered", "partial"].includes((await feeRow.getAttribute("data-cov")) ?? ""), "Call tree: fee ran");
  // (on its name: its coverage pills have a menu of their own)
  const auditName = auditRow.locator(".pv-calls__tok--fn").first();
  await auditName.click({ button: "right" });
  check(has(await menuLabels(), "Show what's missing in the callee", "Copy coverage line"), "Call tree row menu: the lens's entries");
  await shot("04-call-tree");
  {
    // T1: the lens pills stand out (a rim and the state's tint, 19 px tall)
    const pill = page.locator(".pv-cov-pill").first();
    const pillBox = (await pill.count()) ? await pill.evaluate((el) => ({ h: el.getBoundingClientRect().height, bg: getComputedStyle(el).backgroundColor, rim: getComputedStyle(el).boxShadow })) : null;
    check(!!pillBox && pillBox.h >= 18 && pillBox.rim !== "none", `T1 the Call tree's coverage pill: tall, tinted, with a rim (${JSON.stringify(pillBox)})`);
  }
  // the Callers list: a caller's row stands for the call of the root, and its menu has the lens's entries (code review N3)
  await auditName.dblclick();
  await page.locator(".pv-calls__title", { hasText: "audit" }).waitFor({ timeout: 4000 }).catch(() => {});
  check((await page.locator(".pv-calls__title").innerText()).includes("audit"), "IDE-81 a double-click starts the call tree at audit, in another file");
  await page.locator(".pv-calls").getByText("Callers", { exact: true }).first().click();
  const callerRow = page.locator(".pv-calls__caller[data-cov]").first();
  await callerRow.waitFor({ timeout: 8000 }).catch(() => {});
  check((await callerRow.count()) > 0 && (await callerRow.getAttribute("data-cov")) === "missed", "Call tree › Callers: checkout's call of audit never ran");
  await callerRow.click({ button: "right" });
  const callerL = await menuLabels();
  check(has(callerL, "Show what's missing in the callee", "Copy coverage line"), `Call tree › Callers row menu: the lens's entries (${callerL.join(" · ")})`);
  await page.locator(".pv-calls").getByText("Callees", { exact: true }).first().click();
  await page.locator(".pv-calls .pv-crumbs button", { hasText: "checkout.ts" }).click();
  check((await page.locator(".pv-calls__title").innerText()).includes("checkout"), "IDE-81 the file's name leads back to its own tree");

  // ── F15: the Diagram, Explorer, Details, tooltip ─────────────────────────────────────────────────
  await page.evaluate((ids) => { const s = (window as any).__pv.getState(); s.inspect(undefined); s.setViewMode("diagram"); s.addNodes(ids, { fit: true }); }, [`${P}/Badge.tsx#Badge`, `${P}/Badge.tsx#Row`, `${P}/fees.ts#audit`, `${P}/main.tsx`]);
  await page.locator(".pv-card[data-cov]").first().waitFor({ timeout: 8000 }).catch(() => {});
  // declarations drawn as rows of their file's card; the file frame carries the file's mark
  const mark = (id: string) => page.locator(`.react-flow__node[data-id="${id}"] [data-cov]`).first();
  check((await mark(`${P}/Badge.tsx#Badge`).getAttribute("data-cov")) === "partial" && (await page.locator(`.react-flow__node[data-id="${P}/Badge.tsx#Badge"] .pv-cov`).first().innerText()).includes("60%"), "Diagram: Badge ◐ 60%");
  check((await mark(`${P}/Badge.tsx#Row`).getAttribute("data-cov")) === "missed" && (await page.locator(`.react-flow__node[data-id="${P}/Badge.tsx#Row"] .pv-cov`).first().innerText()).includes("0×"), "Diagram: Row ○ 0×");
  check((await mark(`${P}/fees.ts#audit`).getAttribute("data-cov")) === "missed", "Diagram: audit ○ 0×");
  check((await mark(`${P}/Badge.tsx`).getAttribute("data-cov")) === "partial" && (await page.locator(`.react-flow__node[data-id="${P}/Badge.tsx"] .pv-file__header .pv-cov`).first().innerText()).includes("50%"), "Diagram: the Badge.tsx file ◐ 50%");
  check((await page.locator(`.react-flow__node[data-id="${P}/main.tsx"] [data-cov]`).count()) === 0, "Diagram: main.tsx has no mark");
  // R2 (fix round 2): a selected row keeps its selection bar beside the coverage bar (the bar sits inset)
  await page.evaluate((id) => (window as any).__pv.getState().select(id), `${P}/Badge.tsx#Badge`);
  await page.waitForTimeout(300);
  const rowBars = await page.evaluate((id) => {
    const row = document.querySelector(`.react-flow__node[data-id="${id}"] .pv-row[data-cov]`) as HTMLElement | null;
    const mark = row?.querySelector(".pv-row__mark") as HTMLElement | null;
    if (!row || !mark) return null;
    const after = getComputedStyle(row, "::after");
    const m = getComputedStyle(mark);
    return { markLeft: parseFloat(m.left), markWidth: parseFloat(m.width), markBg: m.backgroundColor, covLeft: parseFloat(after.left), covRight: after.right };
  }, `${P}/Badge.tsx#Badge`);
  check(!!rowBars && rowBars.markBg !== "rgba(0, 0, 0, 0)" && rowBars.covLeft >= rowBars.markLeft + rowBars.markWidth, `a selected row: the coverage bar doesn't cover the selection bar (${JSON.stringify(rowBars)})`);
  await page.evaluate(() => (window as any).__pv.getState().select(undefined));
  await page.locator(`.react-flow__node[data-id="${P}/Badge.tsx#Badge"]`).first().click({ button: "right" });
  const cardL = await menuLabels();
  check(has(cardL, "Show what's missing", "Open in Code with the lens", "Copy coverage"), "a card's menu: the Coverage group");
  await page.locator(".react-flow__pane").click({ button: "right", position: { x: 30, y: 300 } });
  check(has(await menuLabels(), "Coverage lens"), "the empty canvas menu: Coverage lens ▸");
  await shot("05-diagram");

  // N4 (final re-check): a card's "Open in Code with the lens" opens the Code view, where the lens draws
  await page.locator(`.react-flow__node[data-id="${P}/Badge.tsx#Badge"]`).first().click({ button: "right" });
  await menu.locator("[role=menuitem]", { hasText: "Open in Code with the lens" }).first().click();
  await page.waitForFunction(() => (window as any).__pv.getState().viewMode === "code", null, { timeout: 4000 }).catch(() => {});
  await page.locator(".cm-pvCov").first().waitFor({ timeout: 6000 }).catch(() => {});
  const lensOpen = await page.evaluate(() => ({ view: (window as any).__pv.getState().viewMode, dialog: !!(window as any).__pv.getState().codeView, dialogs: document.querySelectorAll("[role=dialog]").length, marks: document.querySelectorAll(".cm-pvCov").length }));
  check(lensOpen.view === "code" && !lensOpen.dialog && lensOpen.dialogs === 0 && lensOpen.marks > 0, `a card's "Open in Code with the lens": the Code view with the lens's marks, no dialog (${JSON.stringify(lensOpen)})`);
  await page.evaluate(() => { const s = (window as any).__pv.getState(); s.showCodeDiff(undefined); s.setViewMode("diagram"); });
  await page.locator(".pv-card[data-cov]").first().waitFor({ timeout: 8000 }).catch(() => {});

  // N3 (final re-check): a custom theme's coverage seeds reach the Diagram's chips (file frames, rows and cards), not only the page outside the canvas
  const openSettings = async () => {
    await page.locator(".react-flow__pane").click({ position: { x: 30, y: 300 } });
    await page.keyboard.press("Control+,");
    const d = page.locator("[role=dialog]").last();
    await d.waitFor({ timeout: 4000 });
    return d;
  };
  let dlg = await openSettings();
  await dlg.getByRole("radiogroup", { name: "Dark themes" }).getByRole("radio").first().click();
  await dlg.getByText("New theme").first().click();
  await page.waitForTimeout(500);
  for (const [name, hex] of [["Covered", "#ff8800"], ["Not covered", "#0088ff"]] as const) {
    const inp = dlg.getByRole("textbox", { name, exact: true });
    await inp.click();
    await inp.press("Control+a");
    await page.keyboard.type(hex);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(200);
  }
  for (let i = 0; i < 3 && (await page.locator("[role=dialog]").count()); i++) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(300);
  const seeds = await page.evaluate(() => {
    // what the page outside the canvas paints for each state's chip
    const page = (st: string) => {
      const x = document.createElement("span");
      x.className = "pv-cov";
      x.setAttribute("data-cov", st);
      document.body.appendChild(x);
      const c = getComputedStyle(x).color + " on " + getComputedStyle(x).backgroundColor;
      x.remove();
      return c;
    };
    const chips = [...document.querySelectorAll<HTMLElement>(".react-flow__node .pv-cov[data-cov]")].filter((c) => c.getAttribute("data-cov") !== "none" && !c.closest("html[data-palette] .pv-card"));
    const where = (c: HTMLElement) => (c.closest(".pv-file__header") ? "frame" : c.closest(".pv-row") ? "row" : c.closest(".pv-card") ? "card" : "other");
    return { theme: document.documentElement.getAttribute("data-theme"), page: { covered: page("covered"), missed: page("missed"), partial: page("partial") } as Record<string, string>, chips: chips.map((c) => ({ where: where(c), st: c.getAttribute("data-cov")!, paint: getComputedStyle(c).color + " on " + getComputedStyle(c).backgroundColor })) };
  });
  const wrong = seeds.chips.filter((c) => c.paint !== seeds.page[c.st]);
  check(!!seeds.theme?.startsWith("custom-") && seeds.chips.some((c) => c.where === "frame") && seeds.chips.some((c) => c.where === "row") && wrong.length === 0, `a custom theme's coverage seeds: every Diagram chip (${[...new Set(seeds.chips.map((c) => c.where))].join(", ")}) paints as the page does (${wrong.length ? JSON.stringify(wrong.slice(0, 3)) + " vs " + JSON.stringify(seeds.page) : seeds.chips.length + " chips"})`);
  await shot("05b-diagram-theme-seeds");
  // back to the built-in theme (the editor may still be open: Done first)
  dlg = await openSettings();
  const done = dlg.getByRole("button", { name: "Done", exact: true });
  if (await done.count()) await done.first().click();
  await dlg.getByRole("radiogroup", { name: "Dark themes" }).getByRole("radio").first().click();
  for (let i = 0; i < 3 && (await page.locator("[role=dialog]").count()); i++) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(250);
  }
  // Details: Tests & coverage
  await page.locator(`.react-flow__node[data-id="${P}/Badge.tsx#Badge"] .pv-name`).first().click();
  await page.waitForTimeout(300);
  if ((await page.evaluate(() => (window as any).__pv.getState().selectedId)) !== `${P}/Badge.tsx#Badge`) await page.evaluate((id) => (window as any).__pv.getState().select(id), `${P}/Badge.tsx#Badge`);
  await page.evaluate(() => (window as any).__pv.getState().setDetailsOpen(true));
  const det = page.locator(".pv-covdetails").first();
  await det.waitFor({ timeout: 6000 }).catch(() => {});
  const detText = (await det.count()) ? await det.innerText() : "";
  check(detText.includes("3 / 5 · 60%") && detText.includes("7 / 11 · 63.6%") && detText.includes("Entered 1×"), `Details: Statements 3 / 5 · 60%, Branches 7 / 11 · 63.6%, Entered 1× (${detText.slice(0, 120).replace(/\n/g, " | ")})`);
  if (await det.count()) {
    await page.locator(".pv-covdetails__row").first().click({ button: "right" });
    check(has(await menuLabels(), "Copy", "Ask Claude to write a test for this"), "a Details coverage row's menu");
  }
  // m6 (fix round 1): the .map callback is "the function at line 13"
  check(detText.includes("the function at line 13") && !detText.includes("anonymous"), "Details: What's missing names the function at line 13");
  // A31: Details' render tree marks each JSX element, natives included
  if (!(await page.locator(".pv-jsxrow").count())) await page.getByRole("button", { name: /^Render tree/ }).last().click();
  await page.locator(".pv-jsxrow").first().waitFor({ timeout: 4000 }).catch(() => {});
  const jsx = async (tag: string) => {
    const r = page.locator(".pv-jsxrow", { has: page.locator(`text="${tag}"`) }).first();
    return (await r.count()) ? await r.getAttribute("data-cov") : null;
  };
  const jsxMarks = { b: await jsx("b"), p: await jsx("p"), span: await jsx("span") };
  check(jsxMarks.b === "missed" && jsxMarks.p === "covered" && jsxMarks.span === "missed", `Details' render tree: b missed, p covered, span missed (${JSON.stringify(jsxMarks)})`);
  const bRow = page.locator(".pv-jsxrow", { has: page.locator('text="b"') }).first();
  check((await bRow.count()) > 0 && (await bRow.innerText()).includes("0 of 1"), "Details' render tree: b's pill reads 0 of 1");
  if (await bRow.count()) {
    await bRow.click({ button: "right" });
    check(has(await menuLabels(), "Copy tag"), "a Details render tree row's menu");
  }
  await shot("06-details");

  // ── Graphite's cards: the card bar and glyphs take the card's own coverage colours (code review S5) ──
  const graphite = await page.evaluate(() => {
    // any card: the marks inside one (bar, glyphs, strips) read the aliases there
    const card = (document.querySelector(".pv-card[data-cov]") ?? document.querySelector(".pv-card")) as HTMLElement | null;
    if (!card) return { cards: document.querySelectorAll(".pv-card").length, marked: [...document.querySelectorAll("[data-cov]")].map((x) => x.className).slice(0, 5) };
    const html = document.documentElement;
    const was = html.getAttribute("data-palette");
    html.setAttribute("data-palette", "graphite");
    const probe = (host: HTMLElement, bg: string) => {
      const x = document.createElement("span");
      x.style.background = bg;
      host.appendChild(x);
      const c = getComputedStyle(x).backgroundColor;
      x.remove();
      return c;
    };
    const out = { alias: probe(card, "var(--cov-missed)"), token: probe(card, "var(--chakra-colors-coverage-missed-solid)"), page: probe(document.body, "var(--cov-missed)"), bar: card.querySelector(".pv-cov-cardbar") ? getComputedStyle(card.querySelector(".pv-cov-cardbar")!).backgroundColor : "" };
    if (was) html.setAttribute("data-palette", was);
    else html.removeAttribute("data-palette");
    return out;
  });
  check("alias" in graphite && graphite.alias === graphite.token && graphite.alias !== graphite.page, `Graphite: a card's --cov-missed is the card's own colour, not the page's (${JSON.stringify(graphite)})`);

  // ── a line added on top of Badge.tsx and saved after the run: every view keeps each mark in its place (code review B1) ──
  const badgeFile = join(proj, "packages/shop/src/Badge.tsx");
  writeFileSync(badgeFile, `// a note\n${readFileSync(badgeFile, "utf8")}`);
  await page.waitForFunction((id) => (window as any).__pv.getState().snapshot?.nodes[id]?.loc?.line === 5, `${P}/Badge.tsx#Badge`, { timeout: 20000 }).catch(() => {});
  await waitC('C.getState().summaries["packages/shop"]?.files.find((f) => f.file.endsWith("src/Badge.tsx"))?.stale === true').catch(() => {});
  await waitC('Object.values(C.getState().files).some((f) => f && f.data.file.endsWith("src/Badge.tsx") && (f.staleLines ?? []).includes(1))').catch(() => {});
  await page.waitForTimeout(500);
  const chipOf = async (id: string) => ((await page.locator(`.react-flow__node[data-id="${id}"] .pv-cov`).count()) ? await page.locator(`.react-flow__node[data-id="${id}"] .pv-cov`).first().innerText() : "");
  check((await chipOf(`${P}/Badge.tsx#Badge`)).includes("60%") && (await chipOf(`${P}/Badge.tsx#Row`)).includes("0×"), `after the save: Badge still ◐ 60%, Row ○ 0× (${await chipOf(`${P}/Badge.tsx#Badge`)}, ${await chipOf(`${P}/Badge.tsx#Row`)})`);
  const det2 = page.locator(".pv-covdetails").first();
  const det2Text = (await det2.count()) ? await det2.innerText() : "";
  check(det2Text.includes("3 / 5 · 60%") && det2Text.includes("partly from before your edits"), `after the save: Details 3 / 5 · 60%, partly from before your edits (${det2Text.slice(0, 160).replace(/\n/g, " | ")})`);
  await page.evaluate((id) => { const s = (window as any).__pv.getState(); s.inspect(undefined); s.select(id); }, `${P}/Badge.tsx#Badge`);
  await openView(`${P}/Badge.tsx`, "tree");
  const rtRow2 = page.locator('.pv-rtree__list [role=treeitem][data-cov="missed"]', { hasText: "Row" }).first();
  await rtRow2.waitFor({ timeout: 8000 }).catch(() => {});
  check((await rtRow2.count()) > 0, "after the save: the Render tree's Row is still marked not covered at its new site");
  await page.evaluate(() => (window as any).__pv.getState().setViewMode("diagram"));

  // ── m4 + rename (fix round 1): keep the shown run from the bar's menu, rename it from the picker, both asked in the app ──
  page.on("dialog", (d) => (errors.push(`a browser dialog opened: ${d.type()}`), void d.dismiss()));
  await page.evaluate(() => (window as any).__pv.getState().setViewMode("code"));
  await openFromTree(`${P}/price.ts`);
  await covBar.waitFor({ timeout: 5000 });
  await covBar.click({ button: "right", position: { x: 5, y: 5 } });
  await menu.locator("[role=menuitem]", { hasText: "Keep this run as a baseline" }).first().click().catch(() => {});
  const nameBox = page.locator("[data-run-name]");
  await nameBox.waitFor({ timeout: 4000 }).catch(() => {});
  check((await nameBox.count()) > 0, "Keep this run as a baseline asks for a name in the app");
  if (await nameBox.count()) {
    await page.locator("[role=dialog]").last().locator("p").first().click({ button: "right" });
    const dlgL = await labelsOr();
    check(has(dlgL, "Keep as a baseline", "Cancel", "Copy the name"), `the name dialog's menu (${dlgL.join(" · ")})`);
    await nameBox.fill("release");
    await page.keyboard.press("Enter");
  }
  await waitC('C.getState().snapshots.some((x) => x.pinned === "release")', 5000).catch(() => {});
  await covBar.locator("[data-act=cov-runs]").click();
  const keptRow = page.locator(".pv-covpick__row", { hasText: "★ release" }).first();
  await keptRow.waitFor({ timeout: 4000 }).catch(() => {});
  check((await keptRow.count()) > 0, "the run picker shows the kept run as ★ release");
  if (await keptRow.count()) {
    await keptRow.click({ button: "right" });
    await menu.locator("[role=menuitem]", { hasText: "Rename the kept run" }).first().click().catch(() => {});
    await nameBox.waitFor({ timeout: 4000 }).catch(() => {});
    if (await nameBox.count()) {
      await nameBox.fill("rc 2");
      await page.keyboard.press("Enter");
    }
  }
  await waitC('C.getState().snapshots.some((x) => x.pinned === "rc 2")', 5000).catch(() => {});
  check(await page.evaluate(() => (window as any).__pvCoverage.getState().snapshots.some((x: any) => x.pinned === "rc 2")), "Rename… renames the kept run to rc 2");
  await page.keyboard.press("Escape");

  // ── F11 / F12: the provider-missing callout (packages/nocov) ─────────────────────────────────────
  await page.evaluate(() => (window as any).__pv.getState().setViewMode("code"));
  await openFromTree("packages/nocov/src/a.ts");
  const nbar = page.getByRole("toolbar", { name: "Tests for a.ts" });
  await nbar.waitFor({ timeout: 8000 });
  await nbar.locator("[data-act=bar-coverage]").click();
  await waitRunEnd();
  const nrun = await T<any>("T.store.getState().run");
  check(nrun.mode === "coverage" && nrun.status === "failed" && /isn't installed/.test(nrun.note ?? ""), `nocov: the coverage run fails with the provider note (${nrun.mode}, ${nrun.status}, ${nrun.note})`);
  const barNote = covBar.getByRole("note", { name: "Coverage can't run" });
  await barNote.waitFor({ timeout: 6000 }).catch(() => {});
  const barNoteText = (await barNote.count()) ? await barNote.innerText() : "";
  check(barNoteText.includes("@vitest/coverage-v8") && barNoteText.includes("packages/nocov"), `the Coverage bar says the provider is missing (${barNoteText.replace(/\n/g, " ")})`);
  if (await barNote.count()) {
    await barNote.click({ button: "right" });
    check(has(await menuLabels(), "Copy"), "the bar's callout menu");
  }
  await page.getByRole("tab", { name: /^Tests/ }).click();
  await waitT('E.getState().pluginSpace?.view === "tests"');
  await page.getByRole("tab", { name: "Coverage" }).click();
  const callout = page.getByTestId("coverage-tab").getByRole("note", { name: "Coverage can't run" });
  await callout.waitFor({ timeout: 6000 }).catch(() => {});
  const calloutText = (await callout.count()) ? await callout.innerText() : "";
  check(calloutText.includes("@vitest/coverage-v8") && calloutText.includes("Then press Coverage again."), `the Coverage tab's provider-missing callout (${calloutText.slice(0, 100).replace(/\n/g, " | ")})`);
  if (await callout.count()) {
    await callout.click({ button: "right" });
    check(has(await menuLabels(), "Copy"), "the callout's menu");
  }
  await shot("07-callout");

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
