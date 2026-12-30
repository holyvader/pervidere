/**
 * Headless end-to-end test of side by side (F16) and Changed lines (F17) against the fake runner
 * (PERVIDERE_FAKE_TESTS=1, run A of Appendix C). Self-contained: a copy of packages/fixtures/tests-app in a
 * temp folder whose git history holds OLDER versions of checkout.ts, fees.ts and Badge.tsx (spec F17's
 * AC setup), the real files written over them, scanned, its own dev server on PORT (default 5351),
 * stopped at the end (its process group).
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/coverageSplit.ts [outDir]
 * It fails on any console error. KEEP=1 leaves the server and the folder.
 */
import { openFilter } from "./filterMenu.ts";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Locator } from "playwright-core";
import { fixtureLogin, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5351);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";
const t0 = Date.now();

// ── Setup: the older versions committed, the real files over them ────────────────────────────────
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-covsplit-e2e-")));
const proj = join(tmp, "tests-app");
cpSync(join(repo, "packages/fixtures/tests-app"), proj, { recursive: true, filter: (src) => !src.includes(".explorer") });
const git = (...args: string[]) => execFileSync("git", args, { cwd: proj, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
const SRC = join(proj, "packages/shop/src");
const real = Object.fromEntries(["checkout.ts", "fees.ts", "Badge.tsx"].map((f) => [f, readFileSync(join(SRC, f), "utf8")]));
writeFileSync(join(SRC, "checkout.ts"), 'import { fee } from "./fees";\nexport function checkout(net: number, log?: boolean) {\n  const total = net + fee(net);\n  return total;\n}\n');
writeFileSync(join(SRC, "fees.ts"), "export function fee(n: number) {\n  return 5;\n}\n");
writeFileSync(join(SRC, "Badge.tsx"), real["Badge.tsx"]!.replace("      <p>{name}</p>\n", ""));
writeFileSync(join(proj, ".gitignore"), ".explorer/\nnode_modules/\n");
git("init", "-q");
git("add", "-A");
git("commit", "-qm", "older");
for (const [f, t] of Object.entries(real)) writeFileSync(join(SRC, f), t);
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
const page = await browser.newPage({ viewport: { width: 1700, height: 980 }, httpCredentials: fixtureLogin(url) });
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

const ev = <R,>(read: string) => page.evaluate((r) => new Function("T", "E", "C", `return ${r}`)((window as any).__pvTests, (window as any).__pv, (window as any).__pvCoverage), read) as Promise<R>;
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
const P = "packages/shop/src";
const caretLine = () => page.evaluate(() => Number((document.querySelector(".cm-lineNumbers .cm-activeLineGutter") as HTMLElement | null)?.innerText ?? 0));
/** Where a line's cell of a gutter sits (its centre), by the line number at the same height. */
const gutterAt = (gutter: string, line: number) =>
  page.evaluate(
    ([g, l]) => {
      const num = [...document.querySelectorAll<HTMLElement>(".cm-lineNumbers .cm-gutterElement")].find((n) => n.innerText === String(l));
      const top = num?.getBoundingClientRect().top ?? -1;
      const cell = [...document.querySelectorAll<HTMLElement>(`${g} .cm-gutterElement`)].find((x) => Math.abs(x.getBoundingClientRect().top - top) < 2);
      const r = cell?.getBoundingClientRect();
      return r && r.height ? { x: r.left + r.width / 2, y: r.top + r.height / 2, state: cell!.querySelector<HTMLElement>("[data-state]")?.dataset.state ?? null } : null;
    },
    [gutter, line] as const,
  );
const clickStrip = async (line: number) => {
  const at = await gutterAt(".cm-pvCovGutter", line);
  if (at) await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(400);
  return !!at;
};
/** The lines with a strip mark, by state; and the lines with ⚠. */
const lineStates = () =>
  page.evaluate(() => {
    const lineOf = (el: Element) => {
      const top = (el.closest(".cm-gutterElement") as HTMLElement).getBoundingClientRect().top;
      const num = [...document.querySelectorAll<HTMLElement>(".cm-lineNumbers .cm-gutterElement")].find((n) => Math.abs(n.getBoundingClientRect().top - top) < 2);
      return Number(num?.innerText);
    };
    const out: Record<string, number[]> = {};
    for (const m of document.querySelectorAll<HTMLElement>(".cm-pvCovGutter .cm-pvCov[data-state]")) {
      const l = lineOf(m);
      if (l) (out[m.dataset.state!] ??= []).push(l);
    }
    out.risk = [...document.querySelectorAll<HTMLElement>(".cm-pvRiskGutter .cm-gutterElement > *")].map(lineOf).filter(Boolean);
    for (const k of Object.keys(out)) out[k]!.sort((a, b) => a - b);
    return out;
  });
const focusedRows = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>("[role=treeitem][data-cov-focus]")].map((r) => r.innerText.replace(/\s+/g, " ").trim()));
const status = page.locator("[aria-label^='Coverage '][aria-pressed]");
const covBar = page.getByRole("region", { name: "Coverage" });

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot && (window as any).__pvTests && (window as any).__pvCoverage, null, { timeout: 30000 });
  await waitFor("T.store.getState().info?.packages.length > 0");
  // (the right panels are kept between runs: start with them closed, the editor at full width)
  await page.evaluate(() => {
    const e = (window as any).__pv.getState();
    e.setPanel("diagram", false);
    e.setPanel("preview", false);
  });

  // ── run A: all of shop with coverage (the Tests workspace) ──────────────────────────────────────
  await page.getByRole("tab", { name: /^Tests/ }).click();
  await waitFor('E.getState().pluginSpace?.view === "tests"');
  await page.locator("[data-act=run-coverage]").click();
  await waitRunEnd();
  await waitFor('C.getState().summaries["packages/shop"]?.snapshot.scope.key === "all"');
  await page.evaluate(() => (window as any).__pv.getState().leavePluginSpace());

  // ── F16 AC 1: Side by side › Render tree from the Code view (A34: the file stays) ───────────────
  await page.evaluate(() => (window as any).__pv.getState().setViewMode("code"));
  await openFromTree(`${P}/Badge.tsx`);
  if ((await ev<string>("C.getState().mode")) === "off") await status.click();
  await waitFor('C.getState().mode === "all"');
  await page.locator(".cm-pvCov").first().waitFor({ timeout: 8000 });
  await page.locator(".cm-content .cm-line").nth(5).click();
  await covBar.locator("[data-act=cov-split]").click();
  const splitL = await labelsOr(false);
  check(JSON.stringify(splitL) === JSON.stringify(["Render tree", "Call tree", "Diagram", "Close the split"]), `Side by side ▾: ${splitL.join(" · ")}`);
  await pickMenu("Render tree");
  // (per-file views: the editor split, the Render tree in the focused group, Code in the other)
  await waitFor('E.getState().viewMode === "tree" && !!window.__pvCodeStore.getState().other');
  await page.locator(".pv-rtree__list [role=treeitem][data-cov]").first().waitFor({ timeout: 8000 }).catch(() => {});
  check((await page.locator(".pv-rtree__list [role=treeitem][data-cov]").count()) > 0 && (await page.locator(".cm-pvCov").count()) > 0, "AC 1: the Render tree with marks, Code beside with marks");
  check((await ev<string>("Object.values(E.getState().groupViews).sort().join()")) === "code,tree", "AC 1: one group in the Render tree, the other in Code");
  check((await page.evaluate(() => document.querySelector(".cm-editor")?.closest(".pv-codev__group-pane")?.textContent?.includes("Row") ?? true)) && (await ev<string>("E.getState().selectedId ?? E.getState().inspectedId"))?.endsWith("Badge.tsx#Badge"), "A34: entering from Code kept Badge.tsx (Badge shown in the tree)");
  await shot("01-split-tree");

  // ── AC 2: a never-rendered row → its JSX site in Code, flashed ──────────────────────────────────
  const rowRow = page.locator(".pv-rtree__list [role=treeitem]", { hasText: /^<Row/ }).first();
  await rowRow.waitFor({ timeout: 5000 });
  await rowRow.click();
  await page.locator(".cm-pvCovSite").first().waitFor({ timeout: 4000 }).catch(() => {});
  const site = await page.evaluate(() => {
    const s = document.querySelector<HTMLElement>(".cm-pvCovSite");
    return s ? { text: s.textContent, state: s.dataset.state } : null;
  });
  check((await caretLine()) === 13, `AC 2: Code at Badge.tsx line 13 (${await caretLine()})`);
  check(site?.text === "<Row label={i} />" && site.state === "missed", `AC 2: the JSX flashed in the not-covered colour (${JSON.stringify(site)})`);
  check((await ev<string>("E.getState().selectedId ?? E.getState().inspectedId")) === `${P}/Badge.tsx#Row`, "AC 2: the selection is Row (picked as a tree click picks it)");
  check((await ev<number>("C.getState().flash?.seq ?? 0")) > 0, "AC 2 (A33): one site pick");
  await shot("02-site-flash");
  // lens off: today's pick (the declaration, line 1)
  await status.click();
  await waitFor('C.getState().mode === "off"');
  await page.locator(".pv-rtree__list [role=treeitem]", { hasText: /^<Badge/ }).first().click();
  await page.waitForTimeout(300);
  await page.locator(".pv-rtree__list [role=treeitem]", { hasText: /^<Row/ }).first().click();
  await page.waitForTimeout(500);
  check((await caretLine()) === 1, `AC 2: lens off, the Row row opens its declaration (line ${await caretLine()})`);
  await status.click();
  await waitFor('C.getState().mode === "all"');
  await page.locator(".cm-pvCov").first().waitFor({ timeout: 8000 });

  // ── AC 3: strip at line 13 → the Row row marked, selection and Code unchanged; line 9 → Badge ───
  const selBefore = await ev<string>("E.getState().selectedId");
  await page.locator(".cm-content .cm-line").nth(12).scrollIntoViewIfNeeded();
  check(await clickStrip(13), "AC 3: the strip on line 13 is there");
  await page.waitForTimeout(200);
  const f13 = await focusedRows();
  check(f13.some((r) => r.startsWith("<Row")), `AC 3 (A31): the Row row carries data-cov-focus (${f13.join(", ")})`);
  check((await ev<string>("E.getState().selectedId")) === selBefore, "AC 3: the selection has not changed");
  await clickStrip(9);
  const f9 = await focusedRows();
  check(f9.some((r) => r.startsWith("<Badge")), `AC 3 (A31): line 9 falls back to the Badge row (${f9.join(", ")})`);
  await shot("03-focus");

  // ── AC 5: F7 steps, the tree's mark follows ─────────────────────────────────────────────────────
  // (the caret to line 1 by key: the line itself may sit under the sticky header or scrolled sideways in the narrow group)
  await page.locator(".cm-content").focus();
  await page.keyboard.press("Control+Home");
  const steps: string[] = [];
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press("F7");
    await page.waitForTimeout(250);
    steps.push(`${await caretLine()}=${await ev<number>("C.getState().focus?.line ?? 0")}`);
  }
  check(steps.every((s) => s.split("=")[0] === s.split("=")[1] && s !== "0=0"), `AC 5: F7's stops are the focus (${steps.join(", ")})`);

  // ── AC 6: Follow off: nothing marked; the setting is kept ───────────────────────────────────────
  const follow = covBar.locator("[data-act=cov-follow]");
  await follow.click();
  check((await follow.getAttribute("aria-pressed")) === "false", "AC 6: Follow is off");
  await clickStrip(13);
  check((await focusedRows()).length === 0, "AC 6: the strip click marks nothing in the tree");
  check((await page.evaluate(() => localStorage.getItem("pervidere.coverageSync"))) === "false", "AC 6: the setting is stored");
  await follow.click();
  check((await follow.getAttribute("aria-pressed")) === "true", "Follow on again");

  // ── AC 7: a line whose element isn't in the tree → the chip; a click moves the tree ─────────────
  await page.evaluate((f) => (window as any).__pvCode.openCode({ file: f, line: 2 }), `${P}/fees.ts`);
  await page.waitForTimeout(600);
  await clickStrip(2);
  const away = covBar.locator("[data-act=cov-away]");
  await away.waitFor({ timeout: 3000 }).catch(() => {});
  const awayText = (await away.count()) ? await away.innerText() : "";
  check(awayText.replace(/\s+/g, " ") === "Show fee in the tree", `AC 7: the chip "${awayText}"`);
  if (await away.count()) {
    await away.click();
    await page.waitForTimeout(400);
    check((await away.count()) === 0, "AC 7: a click on the chip moves the tree (the chip goes)");
  }

  // ── AC 4: Call tree beside Code, on checkout: audit → the arm flashed; the underline → audit ───
  // (per-file views: the trees show the open file, so checkout.ts is opened first)
  await page.evaluate((f) => (window as any).__pvCode.openCode({ file: f, line: 1 }), `${P}/checkout.ts`);
  await page.evaluate((id) => { const s = (window as any).__pv.getState(); s.inspect(undefined); s.select(id); }, `${P}/checkout.ts#checkout`);
  await covBar.locator("[data-act=cov-split]").click();
  await pickMenu("Call tree");
  await waitFor('E.getState().viewMode === "calls"');
  const auditRow = page.locator(".pv-calls [role=treeitem]", { hasText: "audit(msg)" }).first();
  await page.locator('.pv-calls [role=treeitem][data-cov="missed"]', { hasText: "audit(msg)" }).first().waitFor({ timeout: 8000 }).catch(() => {});
  await auditRow.click();
  await page.locator(".cm-pvCovSite").first().waitFor({ timeout: 4000 }).catch(() => {});
  const arm = await page.evaluate(() => [...document.querySelectorAll(".cm-pvCovSite")].map((s) => s.textContent).join(""));
  check((await caretLine()) === 3 && arm === 'audit("bulk") + net', `AC 4: Code at checkout.ts line 3 with audit("bulk") + net flashed (${await caretLine()}: ${arm})`);
  await page.waitForTimeout(1400);
  const under = page.locator(".cm-pvCovMiss", { hasText: "audit" }).first();
  if (await under.count()) await under.click();
  await page.waitForTimeout(400);
  const f4 = await focusedRows();
  check(f4.some((r) => r.includes("audit(")) && !f4.some((r) => r.includes("fee(")), `AC 4: the underline marks audit, not fee (${f4.join(", ")})`);
  await shot("04-calls");
  check((await covBar.locator("[data-act=cov-away]").count()) === 0, "no chip while the focus is in the tree shown (the hidden diagram doesn't answer)");
  // the Diagram's panel beside the editor: a strip click outlines the card (or names it in the chip)
  await covBar.locator("[data-act=cov-split]").click();
  await pickMenu("Diagram");
  await waitFor('E.getState().panels.diagram');
  await page.waitForTimeout(1200);
  await clickStrip(3);
  await page.waitForTimeout(300);
  const diagFocus = await page.evaluate(() => document.querySelectorAll(".pv-canvas [data-cov-focus]").length);
  const diagAway = await covBar.locator("[data-act=cov-away]").count();
  check(diagFocus > 0 || diagAway > 0, `Diagram beside Code: the strip on line 3 outlines checkout's card (${diagFocus}) or names it (${diagAway})`);

  // menus: the bar (right-click, ⇧F10), the strip's Show this in ▸
  await covBar.click({ button: "right", position: { x: 5, y: 5 } });
  const barL = await labelsOr();
  check(has(barL, "Coverage", "Side by side with", "Follow between the panes", "Run again with coverage", "Run tests for my changes", "Copy summary", "Clear coverage"), `the bar's menu (${barL.join(" · ")})`);
  const barK = await shiftF10(covBar);
  check(has(barK, "Side by side with", "Follow between the panes"), `⇧F10 on the bar (${barK.join(" · ")})`);
  const s3 = await gutterAt(".cm-pvCovGutter", 3);
  if (s3) await page.mouse.click(s3.x, s3.y, { button: "right" });
  check(has(await labelsOr(), "Show this in"), "the strip's menu: Show this in ▸");

  // ── AC 9: Close the split: one pane, the lens on ────────────────────────────────────────────────
  await covBar.locator("[data-act=cov-split]").click();
  await pickMenu("Close the split");
  check(!(await ev<unknown>("window.__pvCodeStore.getState().other")) && (await ev<string>("C.getState().mode")) === "all", "AC 9: one group again, the lens stays on");

  // ── F17 AC 3: All code with the file's diff shown: the merge view's background wins on line 5 ───
  await page.evaluate(() => (window as any).__pv.getState().setViewMode("code"));
  await openFromTree(`${P}/fees.ts`);
  await page.locator(".pv-codev__diff-toggle").first().click();
  await page.locator(".cm-changedLine").first().waitFor({ timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(500);
  const merge = await page.evaluate(() => {
    const lines = [...document.querySelectorAll<HTMLElement>(".cm-content > .cm-line")];
    const bg = (el?: HTMLElement) => (el ? getComputedStyle(el).backgroundColor : "");
    const l5 = lines.find((l) => l.textContent?.includes("msg.length"));
    const l1 = lines.find((l) => l.textContent?.startsWith("export function fee"));
    const tint = getComputedStyle(document.documentElement).getPropertyValue("--cov-tint-missed");
    return {
      l5Changed: !!l5?.classList.contains("cm-changedLine"),
      l5Cov: l5?.dataset.state ?? null,
      l5Bg: bg(l5),
      l1Bg: bg(l1),
      deletedMarked: document.querySelectorAll(".cm-deletedChunk .cm-pvCovLine, .cm-deletedChunk .cm-pvCovMiss").length,
      tint,
    };
  });
  const st5 = await lineStates();
  check(merge.l5Changed && merge.l5Cov === "missed" && merge.l5Bg !== merge.l1Bg && merge.deletedMarked === 0 && (st5.missed ?? []).includes(5), `F17 AC 3: line 5 keeps the merge view's background (no tint), its strip says missed; the deleted chunk has no mark (${JSON.stringify(merge)})`);
  await page.locator(".pv-codev__diff-toggle").first().click();

  // ── F17 AC 2: Changed lines ─────────────────────────────────────────────────────────────────────
  await page.evaluate(() => (window as any).__pv.getState().setViewMode("code"));
  await covBar.getByRole("radio", { name: "Changed lines" }).click();
  await waitFor('C.getState().mode === "changed"');
  const patch = covBar.locator("[data-act=cov-patch]");
  await patch.waitFor({ timeout: 10000 }).catch(() => {});
  await page.waitForFunction(() => /8 changed lines/.test(document.querySelector("[data-act=cov-patch]")?.textContent ?? ""), null, { timeout: 10000 }).catch(() => {});
  const patchText = ((await patch.count()) ? await patch.innerText() : "").replace(/⚠\s*/g, "").replace(/\s+/g, " ").trim();
  // the app's line diff (changedLines, shared with the Changes views) pairs fees.ts's old closing brace with
// the file's last one, so its changed lines are 2–5 (git's diff: 2, 4–6); same count, line 3 (ran) for 6 (none)
check(patchText === "8 changed lines · 2 never ran · 3 partly · 2 ran", `AC 2: the bar reads "${patchText}"`);
  check(((await patch.getAttribute("title").catch(() => "")) ?? "").includes("3 of 4"), "AC 2: the runner's rule in the tooltip");
  await openFromTree(`${P}/fees.ts`);
  await page.waitForTimeout(600);
  const feesSt = await lineStates();
  const marked = [...new Set(["covered", "partial", "missed"].flatMap((k) => feesSt[k] ?? []))].sort((a, b) => a - b);
  check(JSON.stringify(marked) === "[2,3,4,5]" && JSON.stringify(feesSt.risk) === "[2,4,5]" && (feesSt.covered ?? []).join() === "3", `AC 2: fees.ts strips on its changed lines 2–5 only, ⚠ on 2, 4, 5; line 1 and 6 none (${JSON.stringify(feesSt)})`);
  await shot("05-changed-fees");
  const r5 = await gutterAt(".cm-pvRiskGutter", 5);
  if (r5) await page.mouse.click(r5.x, r5.y, { button: "right" });
  check(has(await labelsOr(), "Run the tests for this change"), "the ⚠ mark's menu: Run the tests for this change");
  await openFromTree(`${P}/Badge.tsx`);
  await page.waitForTimeout(600);
  const badgeSt = await lineStates();
  const bMarked = [...new Set(["covered", "partial", "missed"].flatMap((k) => badgeSt[k] ?? []))];
  check(JSON.stringify(bMarked) === "[20]" && !(badgeSt.risk ?? []).length, `AC 2: Badge.tsx a strip on 20 only, no ⚠ (${JSON.stringify(badgeSt)})`);

  // the Coverage tab: Changed files only (on), its column, its menu
  await page.getByRole("tab", { name: /^Tests/ }).click();
  await waitFor('E.getState().pluginSpace?.view === "tests"');
  await page.getByRole("tab", { name: "Coverage" }).click();
  const tab = page.getByTestId("coverage-tab");
  await tab.waitFor({ timeout: 5000 });
  const rowsShown = await tab.locator("tbody tr[data-row]").evaluateAll((rs) => rs.map((r) => (r as HTMLElement).dataset.row!.split("/").pop()).sort());
  check(JSON.stringify(rowsShown) === '["Badge.tsx","checkout.ts","fees.ts"]', `the Coverage tab: changed files only (${rowsShown.join(", ")})`);
  const feesCell = await tab.locator('tr[data-row$="fees.ts"] [data-act=cov-notrun]').innerText().catch(() => "");
  check(feesCell.replace(/\s+/g, " ") === "⚠ 3", `the "Changed lines not run" column: fees.ts ${feesCell}`);
  await (await openFilter(page, tab)).locator("[data-act=cov-changed-only]").click({ button: "right" });
  check(has(await labelsOr(), "Changed files only", "Sort by"), "the Changed files only toggle's menu");

  // ── F17 AC 4: the diagram in Changed lines ──────────────────────────────────────────────────────
  await page.evaluate(() => (window as any).__pv.getState().leavePluginSpace());
  await page.evaluate((ids) => { const s = (window as any).__pv.getState(); s.setViewMode("diagram"); s.addNodes(ids, { focus: ids[0] }); }, [`${P}/fees.ts#audit`, `${P}/Badge.tsx#Row`]);
  await page.waitForTimeout(1500);
  const cards = await page.evaluate(() => {
    const row = (name: string) => [...document.querySelectorAll<HTMLElement>(".pv-canvas .pv-row, .pv-canvas .pv-card")].find((r) => (r.textContent ?? "").replace(/\s+/g, "").startsWith(name));
    const a = row("audit");
    const r = row("<Row");
    return { audit: a?.dataset.cov ?? null, chip: a?.querySelector(".pv-cov")?.textContent ?? null, row: r ? (r.dataset.cov ?? null) : "absent" };
  });
  check(cards.audit === "missed" && (cards.chip ?? "").includes("2 of 2 never ran") && cards.row === null, `AC 4: audit missed with its patch chip "⚠ 2 of 2 never ran", Row (unchanged) unmarked (${JSON.stringify(cards)})`);
  await shot("06-diagram-changed");

  // ── F17 AC 5: the All changes window's Coverage switch ──────────────────────────────────────────
  await page.locator('[data-activity-bar] [aria-label^="Changes"]').first().click();
  await page.locator(".pv-scm__showall").click();
  const dlg = page.getByRole("dialog").first();
  await dlg.waitFor({ timeout: 8000 });
  await dlg.locator(".pv-allch__patch").waitFor({ timeout: 8000 }).catch(() => {});
  const allPatch = ((await dlg.locator(".pv-allch__patch").count()) ? await dlg.locator(".pv-allch__patch").innerText() : "").trim();
  check(allPatch === "8 changed lines · 2 never ran · 3 partly · 2 ran", `AC 5 (A41): the switch starts on with the lens; the header's patch line "${allPatch}"`);
  const risks = await dlg.evaluate((d) => Object.fromEntries([...d.querySelectorAll<HTMLElement>("[data-act=allch-risk]")].map((r) => [r.closest("[data-m-file]")?.getAttribute("data-m-file")?.split("/").pop() ?? r.parentElement?.textContent?.slice(0, 20), r.textContent!.replace(/\s+/g, " ").trim()])));
  check(risks["fees.ts"] === "⚠ 3" && risks["checkout.ts"] === "⚠ 2" && !risks["Badge.tsx"], `AC 5: the file list: ⚠ 3 fees.ts, ⚠ 2 checkout.ts, none Badge.tsx (${JSON.stringify(risks)})`);
  // the code rows of fees.ts
  await dlg.getByRole("radio", { name: "Code" }).first().click().catch(() => {});
  await page.waitForTimeout(300);
  await dlg.locator(`[data-m-file$="fees.ts"]`).first().click();
  const row5 = dlg.locator('section[data-path$="fees.ts"] tr[data-b="5"]').first();
  await row5.waitFor({ timeout: 8000 }).catch(() => {});
  if (!(await row5.count())) await shot("07-no-row");
  check((await row5.getAttribute("data-cov", { timeout: 2000 }).catch(() => null)) === "missed" && (await row5.getAttribute("data-risk", { timeout: 2000 }).catch(() => null)) !== null, "AC 5: fees.ts row 5 carries data-cov=missed and data-risk");
  await shot("07-all-changes");
  await row5.click({ button: "right" });
  const inDialog = await page.evaluate(() => !!document.querySelector("[role=menu]")?.closest("[role=dialog]"));
  const rowL = await labelsOr(false);
  check(inDialog && has(rowL, "Coverage", "Copy line"), `AC 5: the row's menu opens inside the dialog, with Coverage ▸ (${rowL.join(" · ")})`);
  await menu.locator("[role=menuitem]", { hasText: "Coverage" }).first().hover();
  await page.waitForTimeout(400);
  const subL = (await page.locator("[role=menu]").last().locator("[role=menuitem]").allInnerTexts()).map((l) => l.split("\n")[0]!.trim());
  check(has(subL, "Show what's missing in this file", "Run its tests with coverage", 'Copy "fees.ts:5 never ran"', "Ask Claude to write a test"), `AC 5: Coverage ▸ ${subL.join(" · ")}`);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  if (!(await dlg.isVisible())) {
    await page.locator(".pv-scm__showall").click();
    await dlg.waitFor({ timeout: 8000 });
  }
  // the window's own menu (its header's empty space): Coverage, Run tests for my changes
  await dlg.locator(".pv-allch__bar").first().click({ button: "right", position: { x: 2, y: 2 } }).catch(() => {});
  const winL = await labelsOr();
  check(has(winL, "Coverage", "Run tests for my changes"), `the window's menu (${winL.join(" · ")})`);
  // its trees carry the patch marks
  await dlg.getByRole("radio", { name: "Call tree" }).click().catch(() => {});
  await page.waitForTimeout(800);
  const tcov = await dlg.locator(".pv-allch__tcov").count();
  check(tcov > 0, `the window's Call tree: patch marks on the changed rows (${tcov})`);

  // ── F17 AC 6: Run tests for my changes (the window's header) ────────────────────────────────────
  await dlg.locator("[data-act=allch-run]").click();
  await page.getByRole("menuitem", { name: "Run tests for my changes" }).click();
  await waitRunEnd();
  const run = await ev<{ files: string[]; counts: { passed: number; skipped: number; total: number }; label: string }>("T.store.getState().run");
  const names = run.files.map((f) => f.split("/").pop()).sort();
  check(JSON.stringify(names) === '["Badge.test.tsx","checkout.test.ts"]', `AC 6: the run's scope ${names.join(", ")} (${run.label})`);
  check(run.counts.total === 3 && run.counts.passed === 2 && run.counts.skipped === 1, `AC 6: 3 / 3 at the end, 2 passed, 1 skipped (${JSON.stringify(run.counts)})`);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  await page.getByRole("tab", { name: /^Tests/ }).click();
  await waitFor('E.getState().pluginSpace?.view === "tests"');
  const note = page.locator("[data-act=no-linked]");
  await note.waitFor({ timeout: 5000 }).catch(() => {});
  const noteText = (await note.count()) ? (await note.innerText()).replace(/\s+/g, " ").trim() : "";
  check(noteText === "1 changed file has no linked test: fees.ts", `AC 6: the workspace's note "${noteText}"`);
  await note.click({ button: "right" });
  check(has(await labelsOr(), "Open fees.ts in Code", "Ask Claude to write tests for fees.ts"), "the note's menu");
  const noteK = await shiftF10(note);
  check(has(noteK, "Open fees.ts in Code"), "⇧F10 on the note");

  check(errors.length === 0, `no console errors${errors.length ? `: ${errors.slice(0, 5).join(" | ")}` : ""}`);
} catch (e) {
  failures++;
  process.exitCode = 1;
  console.error("✖ crashed:", (e as Error).message);
  await shot("crash");
  if (serverLog && process.env.DEBUG) console.error(serverLog.slice(-3000));
} finally {
  await browser.close();
  console.log(`${failures ? `✖ ${failures} failed` : "✓ all passed"} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  process.exit(process.exitCode ?? 0);
}
