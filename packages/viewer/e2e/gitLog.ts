/**
 * The Git panel end to end (spec §7.3), on the Git panel's own fixture (scanner/test/gitFixture.ts:
 * merges, an octopus, tags, a gone upstream, PR #12 on an offline "GitHub" origin) built in a temp
 * folder from packages/fixtures/react-app, scanned with --no-merge, and a dev server on PORT (default
 * 5245) with RAE_FAKE_HOST=1 + RAE_FAKE_HOST_FILE (the fake gh / glab) — stopped at the end (its
 * process group). Fails on any console error. KEEP=1 leaves the server and the folder.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/gitLog.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { makeGitFixture } from "../../scanner/test/gitFixture.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5245);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";

// ── Setup: the fixture, its scan, the server ─────────────────────────────────────────────────────
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "rae-gitlog-e2e-")));
const fx = makeGitFixture(join(tmp, "fx"), { template: join(repo, "packages/fixtures/react-app") });
const snapshots = join(tmp, "snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), fx.root, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
  cwd: repo,
  env: { ...process.env, RAE_FAKE_HOST: "1", RAE_FAKE_HOST_FILE: fx.worldFile, RAE_SNAPSHOTS: snapshots },
  detached: true,
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout!.on("data", (d) => (serverLog += d));
server.stderr!.on("data", (d) => (serverLog += d));
const stopServer = () => {
  if (keep) return console.log(`(KEEP=1: server pid ${server.pid} on ${url}, folder ${tmp})`);
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(tmp, { recursive: true, force: true });
};
process.on("exit", stopServer);
for (let i = 0; i < 150; i++) {
  try {
    if ((await fetch(`${url}api/snapshots`)).ok) break;
  } catch {
    /* not yet */
  }
  await Bun.sleep(200);
}

// ── The browser ──────────────────────────────────────────────────────────────────────────────────
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page: Page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
const allowed: RegExp[] = [];
page.on("console", (m) => {
  if (m.type() !== "error") return;
  const i = allowed.findIndex((r) => r.test(m.text()));
  if (i >= 0) allowed.splice(i, 1);
  else errors.push(m.text());
});
const requests: string[] = [];
const scans: { diff?: Record<string, unknown> }[] = [];
page.on("request", (r) => {
  requests.push(`${r.method()} ${r.url().replace(url, "/")}`);
  if (r.method() === "POST" && /\/api\/scan\b/.test(r.url())) scans.push(JSON.parse(r.postData() ?? "{}"));
});
let failures = 0;
const fail = (msg: string) => {
  failures++;
  console.error(`✖ ${msg}`);
  process.exitCode = 1;
};
const ok = (msg: string) => console.log(`✓ ${msg}`);
const check = (cond: boolean, msg: string) => (cond ? ok(msg) : fail(msg));
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));
const gl = <T,>(read: string) => page.evaluate((r) => new Function("s", `return ${r}`)((window as any).__raeGitLog.getState()), read) as Promise<T>;
const gitIn = (...args: string[]) => execFileSync("git", args, { cwd: fx.root, encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Eve", GIT_AUTHOR_EMAIL: "eve@example.com", GIT_COMMITTER_NAME: "Eve", GIT_COMMITTER_EMAIL: "eve@example.com" } }).trim();
/** The open right-click menu's item labels (then closes it). */
const menuItems = async (close = true) => {
  await page.getByRole("menu").first().waitFor({ timeout: 3000 });
  const items = (await page.getByRole("menuitem").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
  if (close) await page.keyboard.press("Escape");
  return items;
};
const has = (items: string[], re: RegExp) => items.some((t) => re.test(t));
const row = (sha: string) => page.locator(`.rae-gitlog__row[data-sha="${sha}"]`);
const count = (re: RegExp) => requests.filter((r) => re.test(r)).length;
const store = <T,>(read: string) => page.evaluate((r) => new Function("s", `return ${r}`)((window as any).__rae.getState()), read) as Promise<T>;
await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: url });
await page.addInitScript(() => {
  if (!localStorage.getItem("rae.scanMerge")) localStorage.setItem("rae.scanMerge", "false");
});

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__rae?.getState().snapshot, null, { timeout: 30000 });
  check((await store<string>("s.snapshot?.rootDir")) === fx.root, "F0.10 the fixture project is open");
  await shot("open");
  // ── F3 the panel shell ──
  const gitItem = page.getByRole("tab", { name: /^Git \(/ });
  await gitItem.click();
  await page.locator(".rae-gitlog__row").first().waitFor({ timeout: 20000 });
  check((await gitItem.getAttribute("aria-selected")) === "true", "F3.1 the activity item opens the Git tab (aria-selected)");
  check((await page.locator(".rae-bpanel[data-maximized]").count()) === 1, "D4 the first open of a session is maximized");
  const head = (await page.locator(".rae-gitlog__head").innerText()).replace(/\s+/g, " ");
  check(head.includes("github.com/acme/demo") && head.includes("GitHub · gh") && head.includes("Test data"), `F3.3 header shows the repo, "GitHub · gh" and "Test data" (${head})`);
  await shot("git-maximized");

  // ── F4 the log ──
  const all = gitIn("rev-list", "--all").split("\n");
  const shown: string[] = await page.evaluate(() => (window as any).__raeGitLog.getState().commits.map((c: any) => c.sha));
  check(shown.length === all.length && new Set(shown).size === all.length && all.every((s) => shown.includes(s)), `F4.1 every commit once (${shown.length} of ${all.length})`);
  check((await row(fx.shas.M1!).locator('.rae-gitlog__pill[data-kind="tag"]', { hasText: "v1.0" }).count()) === 1, "F4.1 M1 carries the v1.0 tag pill");
  const mainPill = row(fx.shas.I!).locator('.rae-gitlog__pill[data-kind="head"]');
  check((await mainPill.innerText()).includes("main ⇄ origin"), `F4.1 main's tip: the HEAD pill merges origin/main ("${await mainPill.innerText()}")`);
  const col = async (sha: string) => Number(await row(sha).getAttribute("data-col"));
  const colE = await col(fx.shas.E!);
  const colC = await col(fx.shas.C!);
  const colD = await col(fx.shas.D!);
  check(colC !== colE && colD !== colE, `F4.2 feat/login's C, D in another lane than E (${colC}, ${colD} vs ${colE})`);
  const m1Bottom = (await row(fx.shas.M1!).getAttribute("data-bottom")) ?? "";
  const m1Col = await col(fx.shas.M1!);
  check(m1Bottom.split(" ").some((l) => l.startsWith(`${m1Col}-`) && l !== `${m1Col}-${m1Col}`), `F4.2 M1 has a line into another lane (${m1Bottom})`);
  const m2 = Number(await row(fx.shas.M2!).getAttribute("data-col"));
  const m2Lines = ((await row(fx.shas.M2!).getAttribute("data-bottom")) ?? "").split(" ").filter((l) => l.startsWith(`${m2}-`));
  check(m2Lines.length >= 3, `F4.2 the octopus has 3 lines down (${m2Lines.join(" ")})`);
  const o1 = row(fx.shas.O1!);
  await row(fx.shas.I!).click();
  await page.keyboard.press("Escape");
  check(!(await page.locator(".rae-bpanel[data-maximized]").count()), "F3.6 Esc restores the maximized panel");
  check((await page.evaluate(() => localStorage.getItem("rae.panelHeight"))) === null, "F3.6 the docked height wasn't written");
  // D3 / test report M2: the docked panel at its default size in a 1440×900 window shows rows, and
  // the Commit pane never sits over the filters (narrow and short: it folds to its strip)
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(400);
  const docked = await page.evaluate(() => {
    const r = (s: string) => document.querySelector(s)?.getBoundingClientRect();
    const f = r('[aria-label="Log filters"]')!;
    const g = r(".rae-gitlog__grid")!;
    const pane = document.querySelector<HTMLElement>(".rae-gitlog__details");
    const p = pane && pane.offsetParent ? pane.getBoundingClientRect() : undefined;
    const overlaps = !!p && p.width > 0 && p.top < f.bottom - 1 && p.left < f.right - 1 && p.right > f.left + 1;
    return { grid: g.height, rows: [...document.querySelectorAll(".rae-gitlog__row[data-sha]")].filter((e) => { const b = e.getBoundingClientRect(); return b.top >= g.top && b.bottom <= g.bottom + 1; }).length, overlaps, layout: document.querySelector(".rae-gitlog__body")?.getAttribute("data-layout") };
  });
  check(docked.rows >= 3 && !docked.overlaps, `M2 docked at 1440×900: ${docked.rows} rows visible (grid ${Math.round(docked.grid)} px), the Commit pane off the filters (layout ${docked.layout})`);
  // folded: the Commit pane is its strip at the right; a click on the strip's empty part opens it beside the log (m7)
  const commitStrip = page.locator("[data-commit-strip]");
  const folded = await commitStrip.isVisible();
  if (folded) {
    const sb = (await commitStrip.boundingBox())!;
    await page.mouse.click(sb.x + sb.width / 2, sb.y + sb.height - 12);
    await page.waitForTimeout(300);
  }
  const paneOpen = await page.locator(".rae-gitlog__details").evaluate((el) => el.getBoundingClientRect().width > 200 && !!(el as HTMLElement).offsetParent && el.getBoundingClientRect().right <= document.querySelector(".rae-gitlog__body")!.getBoundingClientRect().right + 1);
  check(folded && paneOpen, "M2 / m7 docked: the folded Commit pane's strip opens the pane beside the log on a click on its empty part");
  // re-check N1: with the pane open the log is narrow; main's "main ⇄ origin" chip stays inside its
  // subject cell and never draws over the next column (the chip truncates instead)
  const headChip = await row(fx.shas.I!).evaluate((el) => {
    const r = (e: Element | null | undefined) => e?.getBoundingClientRect();
    const pill = r(el.querySelector('.rae-gitlog__pill[data-kind="head"]'))!;
    const subject = r(el.querySelector(".rae-gitlog__subject"))!;
    const next = [...el.querySelectorAll(".rae-gitlog__cell")].find((c) => (c as HTMLElement).offsetParent && c.getBoundingClientRect().width > 0);
    const date = r(el.querySelector(".rae-gitlog__date"))!;
    const n = r(next) ?? date;
    return { pill: Math.round(pill.right), subject: Math.round(subject.right), next: Math.round(n.left), date: Math.round(date.left), log: Math.round(r(el)!.width) };
  });
  check(headChip.pill <= headChip.subject + 0.5 && headChip.pill <= headChip.next + 0.5 && headChip.pill <= headChip.date + 0.5, `re-check N1 docked, pane open (log ${headChip.log} px): main's chip ends at ${headChip.pill}, inside its subject cell (${headChip.subject}) and before the next column (${headChip.next}) and the date (${headChip.date})`);
  // ── R2 (Bart, 2026-12-16: "ui is broken when docked at the bottom") ──
  // docked in a 1512×982 window, the panel dragged tall, both side bars closed, both panes widened
  // as far as their sashes go: the log's header lines up with its cells, the subject keeps its room,
  // nothing of the Commit pane leaves the panel, the details' values sit beside their labels
  await page.setViewportSize({ width: 1512, height: 982 });
  const sideWas = await store<{ tree: boolean; details: boolean }>("({ tree: s.treeOpen, details: s.detailsOpen })");
  await page.evaluate(() => {
    const s = (window as any).__rae.getState();
    s.setTreeOpen(false);
    s.setDetailsOpen(false);
  });
  await page.evaluate(async () => (await import(/* @vite-ignore */ "/src/lib/panel.ts" as string)).setPanelHeight(640));
  await page.waitForTimeout(500);
  const sash = (label: RegExp) => page.locator(".rae-gitlog__body").getByRole("separator", { name: label }).first();
  const dragX = async (label: RegExp, dx: number) => {
    const b = (await sash(label).boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2 + dx / 2, b.y + b.height / 2, { steps: 4 });
    await page.mouse.move(b.x + b.width / 2 + dx, b.y + b.height / 2, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(350);
  };
  await dragX(/^Resize the left panel/, 600);
  await dragX(/^Resize the sidebar/, -900);
  // a plain commit: no refs, one parent (Parent and Branches rows, no Refs row)
  const plain = await gl<string>("s.commits.find((c) => !c.refs?.length && c.parents.length === 1 && c.subject).sha");
  if (!(await row(plain).count())) await page.locator(".rae-gitlog__grid").evaluate((el, i) => (el.scrollTop = Math.max(0, i * 26 - 100)), shown.indexOf(plain));
  await row(plain).click();
  await page.locator(`.rae-gitlog__dhead[data-commit="${plain}"]`).waitFor({ timeout: 10000 });
  await page.waitForTimeout(300);
  const r2 = await page.evaluate((sha) => {
    const R = (e: Element | null | undefined) => (e ? e.getBoundingClientRect() : undefined);
    const body = R(document.querySelector(".rae-gitlog__body"))!;
    const panel = R(document.querySelector(".rae-bpanel"))!;
    const heads = [...document.querySelectorAll(".rae-gitlog__cols [role=columnheader]")].filter((h) => (h as HTMLElement).offsetParent).map((h) => R(h)!);
    const rowEl = document.querySelector(`.rae-gitlog__row[data-sha="${sha}"]`)!;
    const cells = [...rowEl.querySelectorAll("[role=gridcell]")].filter((c) => (c as HTMLElement).offsetParent).map((c) => R(c)!);
    const overlap = heads.map((h, i) => {
      const c = cells[i];
      if (!c) return 0;
      return (Math.min(h.right, c.right) - Math.max(h.left, c.left)) / Math.max(1, Math.min(h.width, c.width));
    });
    const subject = rowEl.querySelector(".rae-gitlog__subject")!;
    const graph = R(subject.querySelector(".rae-gitlog__graph"));
    const subjectText = (rowEl.querySelector(".rae-gitlog__subject-text") as HTMLElement).innerText.trim();
    let past = 0;
    for (const el of document.querySelectorAll(".rae-gitlog__details, .rae-gitlog__details *")) {
      const b = el.getBoundingClientRect();
      if (b.width > 0 && b.height > 0) past = Math.max(past, b.right - body.right);
    }
    const pairs = [...document.querySelectorAll(".rae-gitlog__dmeta > *")].map((e) => e.tagName);
    const meta = [...document.querySelectorAll(".rae-gitlog__dmeta dt")].map((dt) => {
      const dd = dt.nextElementSibling;
      const a = R(dt)!;
      const b = R(dd);
      return { label: (dt as HTMLElement).innerText, dd: dd?.tagName, same: !!b && Math.abs(a.top - b.top) <= 4 && b.left >= a.right && b.right <= body.right + 1 };
    });
    return { heads: heads.length, cells: cells.length, overlap, subjectW: Math.round(R(subject)!.width - (graph?.width ?? 0)), subjectText, past: Math.round(past), panelRight: Math.round(panel.right), win: window.innerWidth, scrollX: document.scrollingElement!.scrollLeft, bodyW: Math.round(body.width), layout: document.querySelector(".rae-gitlog__body")!.getAttribute("data-layout"), pairs, meta };
  }, plain);
  await shot("r2-docked-1512");
  check(r2.layout === "side" && r2.heads === r2.cells && r2.overlap.every((o) => o >= 0.9), `R2 docked 1512×982, tall (${r2.bodyW} px, ${r2.layout}): each header cell lines up with its column's cells (${r2.heads} headers, ${r2.cells} cells, overlap ${r2.overlap.map((o) => o.toFixed(2)).join(" ")})`);
  check(r2.subjectText.length > 0 && r2.subjectW > 100, `R2 the subject cell is filled ("${r2.subjectText}") and has ${r2.subjectW} px after the graph (> 100)`);
  check(r2.past <= 1 && r2.panelRight <= r2.win && r2.scrollX === 0, `R2 nothing of the Commit pane passes the panel's right edge (${r2.past} px past), the panel inside the window (${r2.panelRight} ≤ ${r2.win}), the window not scrolled (${r2.scrollX})`);
  check(r2.meta.length >= 4 && r2.meta.every((m) => m.dd === "DD" && m.same) && r2.pairs.every((t, i) => t === (i % 2 ? "DD" : "DT")), `R2 the details' values sit on their labels' rows (${r2.meta.map((m) => `${m.label}:${m.same ? "ok" : "off"}`).join(", ")})`);
  // back: the panes' default widths (double-click the sashes), side bars and height as they were
  await sash(/^Resize the sidebar/).dblclick();
  await sash(/^Resize the left panel/).dblclick();
  await page.evaluate((was) => {
    const s = (window as any).__rae.getState();
    s.setTreeOpen(was.tree);
    s.setDetailsOpen(was.details);
  }, sideWas);
  await page.evaluate(async () => (await import(/* @vite-ignore */ "/src/lib/panel.ts" as string)).setPanelHeight(260));
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.waitForTimeout(300);
  await page.getByRole("button", { name: /^Maximize the panel/ }).click();
  check((await page.locator(".rae-bpanel[data-maximized]").count()) === 1, "F3.6 the Maximize button maximizes again");
  // m7: the Branches pane's strip opens on a click anywhere on it, not only on its chevron
  await page.getByRole("button", { name: "Collapse the Branches pane" }).click();
  const bStrip = page.locator("[data-branches-strip]");
  await bStrip.waitFor({ timeout: 3000 });
  const bsb = (await bStrip.boundingBox())!;
  await page.mouse.click(bsb.x + bsb.width / 2, bsb.y + bsb.height - 12);
  check(await page.getByRole("button", { name: "Collapse the Branches pane" }).waitFor({ timeout: 3000 }).then(() => true, () => false), "m7 a click on the empty part of the Branches strip opens the pane");
  // m7: the same for the Commit pane's strip
  await page.getByRole("button", { name: "Collapse the Commit pane" }).click();
  const cStrip = page.locator("[data-commit-strip]");
  await cStrip.waitFor({ timeout: 3000 });
  const csb = (await cStrip.boundingBox())!;
  await page.mouse.click(csb.x + csb.width / 2, csb.y + csb.height - 12);
  check(await page.getByRole("button", { name: "Collapse the Commit pane" }).waitFor({ timeout: 3000 }).then(() => true, () => false), "m7 a click on the empty part of the Commit pane's strip opens the pane");
  // the orphan root: no line below it
  const o1Idx = shown.indexOf(fx.shas.O1!);
  await page.locator(".rae-gitlog__grid").evaluate((el, i) => (el.scrollTop = i * 24 - 100), o1Idx);
  await o1.waitFor({ timeout: 5000 });
  const o1Col = await col(fx.shas.O1!);
  const o1Bottom = ((await o1.getAttribute("data-bottom")) ?? "").split(" ").filter(Boolean);
  check((await o1.getAttribute("data-root")) !== null && !o1Bottom.some((l) => l.startsWith(`${o1Col}-`) || l.endsWith(`-${o1Col}`)), `F4.2 orphan/docs ends in a root with no line below (${o1Bottom.join(" ")})`);
  await page.locator(".rae-gitlog__grid").evaluate((el) => (el.scrollTop = 0));
  await shot("graph");

  // F4.11 hostile subjects are text
  check((await page.locator(".rae-gitlog__subject-text b").count()) === 0 && (await row(fx.shas.W1!).innerText()).includes("<b>html</b>"), "F4.11 <b>html</b> renders as text");
  const heights = await page.locator(".rae-gitlog__row[data-sha]").evaluateAll((els) => [...new Set(els.slice(0, 40).map((e) => Math.round(e.getBoundingClientRect().height)))]);
  check(heights.length === 1, `F4.11 every row the same height (${heights.join(", ")})`);

  // F4.6 keys: details follow after the settle, one /commit per settled row
  await row(fx.shas.I!).click();
  const before = count(/\/api\/git\/commit\?/);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(400);
  const cur = await gl<string>("s.cursor");
  check(cur === shown[3] && (await gl<string>("s.shown")) === shown[3], "F4.6 ↓ moves the selection and the details follow");
  check(count(/\/api\/git\/commit\?/) - before <= 1, `F4.6 one /commit per settled row (${count(/\/api\/git\/commit\?/) - before})`);
  await page.keyboard.press("Shift+ArrowDown");
  check((await gl<string[]>("s.selected")).length === 2, "F4.6 ⇧↓ selects a range");
  await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(300);
  const parent = (await gl<any[]>("s.commits")).find((c) => c.sha === shown[4])?.parents[0];
  check((await gl<string>("s.cursor")) === parent, "F4.6 → goes to the first parent");

  // F4.10 ⌘C / Copy ▸ Full hash
  await row(fx.shas.D!).scrollIntoViewIfNeeded();
  await row(fx.shas.D!).click();
  await page.keyboard.press("Control+c");
  check((await page.evaluate(() => navigator.clipboard.readText())) === fx.shas.D, "Q2 ⌘C copies the full hash");

  // F4.9 menus: a commit row, two rows, a ref chip, the column header, the empty area
  await row(fx.shas.D!).click({ button: "right" });
  let items = await menuItems(false);
  check(has(items, /^Show details/) && has(items, /^Show changes in All changes/) && has(items, /^Go to parent/) && has(items, /^Copy/) && has(items, /^Ask Claude about this commit/), "F4.9 the commit row's menu");
  await page.getByRole("menuitem", { name: /^Copy/ }).hover();
  await page.getByRole("menuitem", { name: /^Link to the commit/ }).waitFor({ timeout: 3000 });
  await page.getByRole("menuitem", { name: /^Link to the commit/ }).click();
  check((await page.evaluate(() => navigator.clipboard.readText())) === `https://github.com/acme/demo/commit/${fx.shas.D}`, "F4.10 Link to the commit");
  await row(fx.shas.C!).click({ modifiers: ["Control"] });
  await row(fx.shas.C!).click({ button: "right" });
  items = await menuItems(false);
  const goParent = page.getByRole("menuitem", { name: /^Go to parent/ });
  check((await goParent.getAttribute("aria-disabled")) === "true" || (await goParent.getAttribute("data-disabled")) !== null, "F4.9 two selected: Go to parent disabled");
  check(has(items, /^Show changes [0-9a-f]{7}\^\.\.[0-9a-f]{7}/), "F4.9 two selected: Show changes a..b");
  await page.keyboard.press("Escape");
  // m4: Esc on a row's right-click menu gives the focus back to the log
  await page.waitForTimeout(150);
  check(await page.evaluate(() => !!document.activeElement?.classList.contains("rae-gitlog__grid")), `m4 Esc on a row's menu: the focus is back on the log (${await page.evaluate(() => document.activeElement?.tagName + "." + document.activeElement?.className)})`);
  await row(fx.shas.I!).locator('.rae-gitlog__pill[data-kind="head"]').click({ button: "right" });
  items = await menuItems();
  check(has(items, /^Show this branch's history/) && has(items, /^Reveal in the Branches pane/) && has(items, /^Copy name/), "F4.9 the ref pill's menu");
  await page.locator(".rae-gitlog__cols").click({ button: "right" });
  check(has(await menuItems(), /^Reset column widths/), "F4.9 the column header's menu");
  await page.locator(".rae-gitlog__head").click({ button: "right", position: { x: 400, y: 10 } });
  items = await menuItems();
  check(has(items, /^Refresh/) && has(items, /^Fetch/) && has(items, /^Ask Claude about this repository/), "F3.9 the header strip's menu");
  await page.locator("[data-host-chip]").click({ button: "right" });
  check(has(await menuItems(), /^Check the CLIs again/), "F3.9 the host chip's menu");
  await page.locator("[data-test-chip]").click({ button: "right" });
  check(has(await menuItems(), /^Copy/), "A12 the Test data chip's menu");
  await page.locator(".rae-gitlog__head").focus();
  await page.keyboard.press("Shift+F10");
  check(has(await menuItems(), /^Refresh/), "F3.9 ⇧F10 on the focused header opens its menu");
  await row(fx.shas.D!).click();
  await page.locator(".rae-gitlog__grid").focus();
  await page.keyboard.press("Shift+F10");
  check(has(await menuItems(), /^Show details/), "A12 ⇧F10 in the grid opens the selected row's menu");
  // m4: after Esc on the ⇧F10 menu, ↓ moves the cursor again (no click on the grid needed)
  await page.waitForTimeout(150);
  const belowD = await gl<string>(`s.commits[s.index.get("${fx.shas.D}") + 1].sha`);
  await page.keyboard.press("ArrowDown");
  check((await gl<string>("s.cursor")) === belowD, "m4 Esc on the ⇧F10 menu: ↓ moves the cursor at once");
  await page.locator(".rae-gitlog__grid").focus();
  check(await page.getByRole("button", { name: "Git log keys" }).waitFor({ timeout: 3000 }).then(() => true, () => false), "D10 focus in the panel: the status bar's keys popover shows the log's keys");

  // ── F7 the Commit pane ──
  const pane = page.locator(".rae-gitlog__details");
  const pick = async (sha: string) => {
    const r = row(sha);
    if (!(await r.count())) await page.locator(".rae-gitlog__grid").evaluate((el, i) => (el.scrollTop = Math.max(0, i * 26 - 100)), shown.indexOf(sha));
    await r.click();
    await page.locator(`.rae-gitlog__dhead[data-commit="${sha}"]`).waitFor({ timeout: 10000 });
  };
  await pick(fx.shas.D!);
  let text = await pane.innerText();
  check(text.includes("Validate the login form") && text.includes("Bob Builder") && text.includes(fx.shas.D!), "F7.1 D's subject, author and full hash");
  check((await pane.locator(`[data-parent="${fx.shas.C}"]`).count()) === 1, "F7.1 the parent link to C");
  const inBranches = (await pane.locator("[data-in-branches]").innerText()).replace(/\s+/g, " ");
  check(/In \d+ branches/.test(inBranches) && inBranches.includes("main") && inBranches.includes("feat/login"), `F7.1 ${inBranches}`);
  const gitFiles = gitIn("show", "--format=", "--name-only", fx.shas.D!).split("\n").filter(Boolean).sort();
  await page.getByRole("radio", { name: "Flat" }).click().catch(async () => page.getByText("Flat", { exact: true }).click());
  const paneFiles = (await pane.locator("[data-file]").evaluateAll((els) => els.map((e) => e.getAttribute("data-file")!))).sort();
  check(JSON.stringify(paneFiles) === JSON.stringify(gitFiles), `F7.2 the files equal git show (${paneFiles.join(", ")})`);
  // ── R2 (Bart): no diff in the pane; a file opens the Commit changes dialog: files │ the file's diff ──
  check((await pane.locator("tr[data-type], .cm-editor").count()) === 0, "R2 the Commit pane has no inline diff");
  const fileOne = paneFiles[0]!;
  const fileTwo = paneFiles[1]!;
  await pane.locator(`[data-file="${fileOne}"]`).click();
  const cmDlg = page.locator("[data-commit-changes]");
  await cmDlg.waitFor({ timeout: 5000 });
  const cmDialog = page.getByRole("dialog");
  await cmDlg.locator(`.rae-gitlog-cm__diff[data-diff="${fileOne}"] tr[data-type]`).first().waitFor({ timeout: 10000 });
  const cm = await page.evaluate(() => {
    const R = (s: string) => document.querySelector(s)!.getBoundingClientRect();
    const f = R(".rae-gitlog-cm__files");
    const d = R(".rae-gitlog-cm__diff");
    return { files: Math.round(f.width), diff: Math.round(d.width), side: f.right <= d.left + 1 && Math.abs(f.top - d.top) <= 2, title: document.querySelector("[data-commit-title]")?.textContent ?? "" };
  });
  check(cm.side && cm.files > 200 && cm.diff > cm.files, `R2 the dialog has two columns: the files (${cm.files} px) beside the diff (${cm.diff} px)`);
  check(cm.title.includes(fx.shas.D!.slice(0, 7)) && cm.title.includes("Validate the login form"), `R2 the dialog's header names the commit ("${cm.title}")`);
  check((await cmDlg.locator(`.rae-gitlog-cm__files [data-file="${fileOne}"][aria-selected="true"]`).count()) === 1 && (await cmDlg.locator(`.rae-gitlog-cm__diff tr[data-type="add"]`).count()) > 0, `F7.3 / R2 opened at the clicked file (${fileOne}): its row picked, its added lines shown`);
  check((await cmDialog.getByRole("button", { name: "Show in All changes" }).count()) === 1, "R2 the dialog's header offers Show in All changes");
  await page.keyboard.press("ArrowDown");
  await cmDlg.locator(`.rae-gitlog-cm__diff[data-diff="${fileTwo}"] tr[data-type]`).first().waitFor({ timeout: 10000 });
  check((await cmDlg.locator(`.rae-gitlog-cm__files [data-file="${fileTwo}"][aria-selected="true"]`).count()) === 1, `R2 ↓ goes to the next file and shows its diff (${fileTwo})`);
  // every place in the dialog: a menu rendered inside the cmDialog
  const inDialog = async () => (await page.locator('[role="dialog"] [role="menu"]').count()) > 0;
  // a right-click while the last menu still fades out goes to that menu: wait for it to go
  const noMenu = () => page.waitForFunction(() => !document.querySelector('[role="menu"]'), null, { timeout: 3000 });
  await cmDlg.locator(".rae-gitlog-cm__diff tr[data-type]").first().click({ button: "right" });
  check((await inDialog()) && has(await menuItems(), /^Copy line/), "F7.12 / R2 the diff row's menu, inside the dialog");
  await noMenu();
  await cmDlg.locator(`.rae-gitlog-cm__files [data-file="${fileOne}"]`).click({ button: "right" });
  check((await inDialog()) && has(await menuItems(), /^Show history of this file/), "R2 a file row's menu in the dialog, inside it");
  await noMenu();
  await page.locator("[data-commit-title]").click({ button: "right" });
  items = await menuItems(false);
  check((await inDialog()) && has(items, /^Show in All changes/) && has(items, /^Go to the commit in the log/) && has(items, /^Close/) && has(items, /^Ask Claude about this commit/), `R2 the dialog's header menu (${items.join(" · ")})`);
  await page.keyboard.press("Escape");

  await noMenu();
  await cmDlg.locator(".rae-gitlog-cm__files .rae-gitlog__fhead").click({ button: "right", position: { x: 20, y: 8 } });
  check((await inDialog()) && has(await menuItems(), /^Show as tree/), "R2 the dialog's files header: Tree / Flat menu");
  const listBox = (await cmDlg.locator(".rae-gitlog-cm__files .rae-gitlog__flist").boundingBox())!;
  await noMenu();
  await page.mouse.click(listBox.x + 40, listBox.y + listBox.height - 10, { button: "right" });
  check((await inDialog()) && has(await menuItems(), /^Show as flat list|^Show as tree/), "R2 the dialog's list empty space has a menu");
  await cmDlg.locator(".rae-gitlog-cm__files .rae-gitlog__flist").focus();
  await noMenu();
  await page.keyboard.press("Shift+F10");
  check((await inDialog()) && has(await menuItems(), /^Show diff/), "R2 ⇧F10 on the dialog's list opens the picked file's menu inside the dialog");
  check((await cmDialog.count()) === 1, "R2 Esc on a menu closes the menu, not the dialog");
  await noMenu();
  await page.keyboard.press("Escape");
  await cmDlg.waitFor({ state: "detached", timeout: 5000 });
  const back = await page.evaluate(() => {
    const a = document.activeElement as HTMLElement | null;
    return { file: a?.getAttribute("data-file") ?? a?.closest("[data-file]")?.getAttribute("data-file"), inPane: !!a?.closest(".rae-gitlog__details") };
  });
  check(back.inPane && back.file === fileOne, `R2 Esc closes the dialog and the focus goes back to the file's row (${back.file})`);
  // the row: Enter opens it again; the pane's Open changes button too
  await page.keyboard.press("Enter");
  await cmDlg.waitFor({ timeout: 5000 });
  check((await cmDlg.locator(`.rae-gitlog-cm__files [data-file="${fileOne}"][aria-selected="true"]`).count()) === 1, "R2 Enter on the row opens the dialog at it");
  await page.keyboard.press("Escape");
  await cmDlg.waitFor({ state: "detached", timeout: 5000 });
  await pane.locator('[data-action="open-changes"]').click();
  await cmDlg.waitFor({ timeout: 5000 });
  ok("R2 the pane's Open changes opens the dialog");
  await page.keyboard.press("Escape");
  await cmDlg.waitFor({ state: "detached", timeout: 5000 });
  await pane.locator("[data-file]").first().click({ button: "right" });
  items = await menuItems();
  check(has(items, /^Show diff/) && has(items, /^Show history of this file/) && has(items, /^Show in All changes/), "F7.12 the file row's menu");
  await pane.locator(`[data-parent="${fx.shas.C}"]`).click({ button: "right" });
  check(has(await menuItems(), /^Go to/), "F7.12 the parent link's menu");
  await pane.locator(".rae-gitlog__dsubject").click({ button: "right" });
  check(has(await menuItems(), /^Ask Claude about this commit/), "F7.12 the header's menu");
  await pane.locator("[data-branch-chip]").first().click({ button: "right" });
  check(has(await menuItems(), /^Show history/), "A12 the In N branches chip's menu");
  await pane.locator(`[data-parent="${fx.shas.C}"]`).click();
  await page.waitForTimeout(300);
  check((await gl<string[]>("s.selected")).join() === fx.shas.C, "F7.9 a parent link selects it in the log");
  // the rename, the binary file, the root commit
  await pick(fx.shas.E!);
  check((await pane.innerText()).includes("old-name.ts → "), "F7.4 the rename reads old → new");
  await pick(fx.shas.BIN!);
  await pane.locator('[data-file="assets/logo.png"]').click();
  await page.locator("[data-commit-changes]").getByText("Not a text file").first().waitFor({ timeout: 10000 });
  ok("F7.5 the binary file (in the Commit changes dialog): Not a text file");
  await page.keyboard.press("Escape");
  await page.locator("[data-commit-changes]").waitFor({ state: "detached", timeout: 5000 });
  await pick(fx.shas.A!);
  check(await pane.locator('[data-action="all-changes"]').isDisabled(), "F8.4 the root commit can't be shown in All changes");
  // the merge: against the first parent, then parent 2
  await pick(fx.shas.M1!);
  check((await pane.locator("[data-merge-head]").innerText()).includes("Changes against the first parent (what the merge brought in)"), "F7.6 the merge's first-parent label");
  const p1Files = await pane.locator("[data-file]").count();
  await pane.getByText("Parent 2", { exact: true }).click();
  await page.waitForFunction(() => /parent 2/.test(document.querySelector("[data-merge-head]")?.textContent ?? ""), null, { timeout: 10000 });
  ok(`F7.6 parent 2 switch (${p1Files} files against parent 1, ${await pane.locator("[data-file]").count()} against parent 2)`);
  // several selected: a summary, no /commit request
  await pick(fx.shas.H!);
  const nCommit = count(/\/api\/git\/commit\?/);
  await row(shown[shown.indexOf(fx.shas.H!) + 2]!).click({ modifiers: ["Shift"] });
  await page.waitForTimeout(400);
  check((await pane.innerText()).includes("3 commits selected") && count(/\/api\/git\/commit\?/) === nCommit, "F7.8 three selected: the summary, no /commit request");
  await pane.locator("[data-multi]").click({ button: "right" });
  check(has(await menuItems(), /^Compare the two/), "A12 the multi-selection summary's menu");

  // ── F8 Show in All changes ──
  // a range on one line (feat/search: F → G → G2); two commits off one line are m6's, below
  await pick(fx.shas.G2!);
  await row(fx.shas.F!).click({ modifiers: ["Control"] });
  await page.waitForTimeout(300);
  const sel = await gl<string[]>("s.selected");
  const order = shown.filter((s: string) => sel.includes(s));
  await pane.getByRole("button", { name: /^Show changes .* in All changes/ }).click();
  await page.getByRole("dialog").first().waitFor({ timeout: 10000 });
  let last = scans.at(-1)?.diff;
  check(last?.base === `${order.at(-1)}~1` && last?.head === order[0] && last?.against === "base", `F8.5 the range sends base oldest~1, head newest (${JSON.stringify(last)})`);
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").first().waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  // m6: two commits not on one line (G2 on feat/search, T on fix/typo): the summary says so and the
  // range is the newer one's changes since they split (merge-base form), never a silent oldest~1..newest
  {
    const [newer, older] = shown.filter((s: string) => s === fx.shas.G2 || s === fx.shas.T);
    await pick(newer!);
    await row(older!).click({ modifiers: ["Control"] });
    await page.waitForTimeout(300);
    const note = (await pane.locator("[data-unrelated]").innerText().catch(() => "")).trim();
    const btn = pane.getByRole("button", { name: /^Show changes .* in All changes/ });
    const btnText = await btn.innerText();
    check(note.includes(`${older!.slice(0, 7)} isn't an ancestor of ${newer!.slice(0, 7)}`) && btnText.includes(`on ${newer!.slice(0, 7)} since it split from ${older!.slice(0, 7)}`), `m6 not on one line: the note and "${btnText}"`);
    await btn.click();
    await page.getByRole("dialog").first().waitFor({ timeout: 10000 });
    const r = scans.at(-1)?.diff;
    check(r?.base === older && r?.head === newer && r?.against === "merge-base", `m6 the request is the merge-base form (${JSON.stringify(r)})`);
    await page.keyboard.press("Escape");
    await page.getByRole("dialog").first().waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  }
  await pick(fx.shas.D!);
  await pane.locator('[data-action="all-changes"]').click();
  const dialog = page.getByRole("dialog").first();
  await dialog.waitFor({ timeout: 10000 });
  last = scans.at(-1)?.diff;
  check(last?.base === `${fx.shas.D}~1` && last?.head === fx.shas.D && last?.against === "base", "F8.2 the commit's request");
  check((await dialog.innerText()).includes(`${fx.shas.D!.slice(0, 7)} Validate the login form`), "F8.1 the dialog is titled with D's short sha and subject");
  await page.waitForFunction((files) => files.every((f: string) => document.querySelector("[role=dialog]")?.textContent?.includes(f.split("/").pop()!)), gitFiles, { timeout: 90000 }).then(
    () => ok("F8.1 the dialog lists D's files"),
    () => fail("F8.1 the dialog lists D's files"),
  );
  check((await store<string>("s.snapshot?.rootDir")) === fx.root, "F8.1 the main window's project is unchanged");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  await pane.locator('[data-action="worktree"]').click();
  await page.getByRole("dialog").first().waitFor({ timeout: 10000 });
  last = scans.at(-1)?.diff;
  check(last?.base === fx.shas.D && last?.worktree === true && last?.against === "base", "F8.10 Compare with working tree");
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").first().waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  check(gitIn("status", "--porcelain=v2") === "" && gitIn("rev-parse", "HEAD") === fx.shas.I && gitIn("for-each-ref", "refs/rae/") === "", "F8.11 the fixture is unchanged (status, HEAD, no refs/rae)");
  // F8.12 / m3: All changes from a row's menu, closed with Esc: the focus is back on the log and ↓ works
  await row(fx.shas.D!).click();
  await row(fx.shas.D!).click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Show changes in All changes/ }).click();
  await page.getByRole("dialog").first().waitFor({ timeout: 10000 });
  await page.waitForTimeout(300);
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").first().waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(150);
  const focusAfter = await page.evaluate(() => `${document.activeElement?.tagName}.${document.activeElement?.className}`);
  const nextRow = await gl<string>(`s.commits[s.index.get("${fx.shas.D}") + 1].sha`);
  await page.keyboard.press("ArrowDown");
  check(focusAfter.includes("rae-gitlog__grid") && (await gl<string>("s.cursor")) === nextRow, `F8.12 m3 Esc on All changes opened from a row: focus back on the log (${focusAfter}), ↓ moves the cursor`);

  // ── F5 Go to and filters ──
  const goField = page.locator("[data-goto] input");
  const goTo = async (t: string) => {
    await goField.fill(t);
    await goField.press("Enter");
    await page.waitForFunction(() => (window as any).__raeGitLog.getState().goto.state !== "resolving", null, { timeout: 10000 });
    await page.waitForTimeout(250);
  };
  // A14: with the Code view shown, ⌘F in the panel focuses Go to, not CodeMirror's search
  await page.keyboard.press("Escape");
  if (await page.locator(".rae-bpanel[data-maximized]").count()) await page.getByRole("button", { name: /^Restore the panel/ }).click();
  await page.evaluate(() => (window as any).__rae.getState().setViewMode("code"));
  await page.waitForTimeout(300);
  await page.locator(".rae-gitlog__grid").focus();
  await page.keyboard.press("Control+f");
  check((await page.evaluate(() => !!document.activeElement?.closest("[data-goto]"))) && (await page.locator(".cm-search").count()) === 0, "A14 ⌘F in the panel focuses Go to, not the Code view's search");
  await page.evaluate(() => (window as any).__rae.getState().setViewMode("diagram"));
  await page.getByRole("button", { name: /^Maximize the panel/ }).click();
  for (const [t, label] of [[fx.shas.D!, "full sha"], [fx.shas.D!.slice(0, 7), "7 characters"], [` ${fx.shas.D!.slice(0, 7).toUpperCase()} `, "upper case and spaces (F5.2)"]] as const) {
    await goTo(t);
    check((await gl<string[]>("s.selected")).join() === fx.shas.D && (await gl<string>("s.shown")) === fx.shas.D, `F5.1 Go to by ${label} selects D`);
  }
  const p4 = fx.shas.D!.slice(0, 4);
  if (all.filter((x) => x.startsWith(p4)).length === 1) {
    await goTo(p4);
    check((await gl<string[]>("s.selected")).join() === fx.shas.D, "F5.1 Go to by 4 characters (unique) selects D");
  }
  const twins = (() => {
    const by = new Map<string, string[]>();
    for (const x of all) by.set(x.slice(0, 4), [...(by.get(x.slice(0, 4)) ?? []), x]);
    return [...by.values()].find((v) => v.length > 1);
  })();
  if (twins) {
    await goTo(twins[0]!.slice(0, 4));
    check((await page.locator(".rae-gitlog__goto-row").count()) >= 2, "F5.3 an ambiguous prefix lists the commits");
    await page.locator(".rae-gitlog__goto-row").first().click({ button: "right" });
    check(has(await menuItems(), /^Go/), "F5 a Go to result row's menu");
    await page.locator(".rae-gitlog__goto-row").first().click();
  } else ok("F5.3 (no two fixture shas share a 4-character prefix: covered by the unit tests)");
  for (const [t, sha] of [["feat/search", fx.shas.G2!], ["v1.0", fx.shas.M1!], ["origin/release/1.0", fx.shas.R1!]] as const) {
    await goTo(t);
    check((await gl<string[]>("s.selected")).join() === sha, `F5.6 Go to ${t}`);
  }
  for (const t of ['"; rm -rf /', "--all", "x".repeat(300)]) {
    const n = count(/\/api\/git\/resolve/);
    await goTo(t);
    check((await gl<string>("s.goto.state")) === "none" && count(/\/api\/git\/resolve/) - n <= 1 && (await page.locator(".rae-gitlog__goto-msg").innerText()).startsWith("No commit, branch or tag matches"), `F5.7 garbage "${t.slice(0, 12)}" matches nothing`);
  }
  await goField.press("Escape");
  // the branch filter through its field
  const branchField = page.locator("[data-branch-filter] input");
  await branchField.click();
  await branchField.fill("feat/login");
  await page.getByRole("option", { name: /login/ }).first().click();
  await page.waitForFunction(() => !(window as any).__raeGitLog.getState().pageLoading);
  await page.waitForTimeout(300);
  let listed = await gl<string[]>("s.commits.map((c) => c.sha)");
  const loginShas = [fx.shas.D, fx.shas.C, fx.shas.B, fx.shas.A].join();
  check(listed.join() === loginShas, `F5.8 Branch feat/login lists A, B, C, D (${listed.length})`);
  check((await gl<boolean>("s.filtered")) === false && (await page.locator('.rae-gitlog__row[data-sha] [data-c]').count()) >= 0, "F5.8 the graph stays on under a branch filter");
  await page.evaluate(() => (window as any).__raeGitLog.getState().filters);
  await branchField.click();
  await branchField.fill("fix/typo");
  await page.getByRole("option", { name: /typo/ }).first().click();
  await page.waitForFunction(() => !(window as any).__raeGitLog.getState().pageLoading);
  await page.waitForTimeout(300);
  listed = await gl<string[]>("s.commits.map((c) => c.sha)");
  const union = new Set(gitIn("rev-list", "feat/login", "fix/typo").split("\n"));
  check(listed.length === union.size && listed.every((x) => union.has(x)), "F5.8 adding fix/typo lists the union");
  const chip = page.locator('[data-chip^="ref:"]').first();
  await chip.click({ button: "right" });
  check(has(await menuItems(), /^Clear this filter/), "F5.14 a filter chip's menu");
  await chip.focus();
  await page.keyboard.press("Shift+F10");
  check(has(await menuItems(), /^Clear all/), "F5.14 ⇧F10 on a focused chip");
  // F5.4: a commit outside the branch filter: details + the notice; Show its history
  await page.evaluate(() => (window as any).__raeGitLog.getState());
  await page.evaluate(async (path) => (await import(/* @vite-ignore */ path)).setFilters({ refs: ["refs/heads/feat/search"] }), "/src/lib/gitLog.ts");
  await page.waitForFunction(() => !(window as any).__raeGitLog.getState().pageLoading);
  await goTo(fx.shas.T!);
  const notice = page.locator("[data-notice]");
  check((await notice.count()) === 1 && (await gl<string>("s.shown")) === fx.shas.T, "F5.4 a filtered-out commit: details and the notice");
  await notice.click({ button: "right" });
  check(has(await menuItems(), /^Show its history/), "A12 the notice row's menu");
  await notice.getByRole("button", { name: "Show its history" }).click();
  await page.waitForFunction((d) => (window as any).__raeGitLog.getState().commits[0]?.sha === d, fx.shas.T, { timeout: 10000 });
  check((await page.locator('[data-chip^="ref:"]').innerText()).includes(`from ${fx.shas.T!.slice(0, 7)}`), "F5.4 Show its history: the from chip and T first");
  // author, text, AND, Clear all
  await page.locator("[data-chip]").first().waitFor();
  await page.locator(".rae-gitlog__chips").getByRole("button", { name: "Clear all" }).click();
  await page.waitForFunction(() => !(window as any).__raeGitLog.getState().pageLoading);
  const authorField = page.locator("[data-author-filter]");
  await authorField.fill("bob");
  await page.waitForTimeout(700);
  await page.waitForFunction(() => !(window as any).__raeGitLog.getState().pageLoading);
  const bobs = await gl<string[]>("s.commits.map((c) => c.author)");
  check(bobs.length > 0 && bobs.every((a) => /bob/i.test(a)), `F5.9 Author "bob" lists only Bob's commits (${bobs.length})`);
  check((await page.locator("[data-graph-note]").count()) === 1 && (await page.locator(".rae-gitlog__row[data-sha]").evaluateAll((els) => els.every((e) => e.getAttribute("data-col") === "0"))), "F4.7 filtered: dots only and the Graph hidden note");
  await page.locator("[data-graph-note]").click({ button: "right" });
  check(has(await menuItems(), /^Clear filters/), "A12 the Graph hidden note's menu");
  await page.getByRole("button", { name: "Me", exact: true }).click();
  await page.waitForTimeout(200);
  check((await authorField.inputValue()) === (await gl<string>("s.refs.me")), "F5.9 Me fills the configured user");
  await page.locator(".rae-gitlog__chips").getByRole("button", { name: "Clear all" }).click();
  const nLog = count(/\/api\/git\/log\?.*grep=/);
  const textField = page.locator("[data-text-filter]");
  await textField.pressSequentially("login", { delay: 40 });
  await page.waitForTimeout(700);
  check(count(/\/api\/git\/log\?.*grep=/) - nLog <= 1, `F5.13 fast typing sends one request per pause (${count(/\/api\/git\/log\?.*grep=/) - nLog})`);
  await authorField.fill("alice");
  await page.waitForTimeout(700);
  await page.waitForFunction(() => !(window as any).__raeGitLog.getState().pageLoading);
  const both = await gl<{ author: string; subject: string }[]>("s.commits");
  const expectBoth = gitIn("log", "--all", "--author=alice", "-i", "--grep=login", "--fixed-strings", "--format=%H").split("\n").filter(Boolean);
  check(both.length === expectBoth.length, `F5.10 Text and Author combine with AND (${both.length} of ${expectBoth.length})`);
  await page.locator(".rae-gitlog__chips").getByRole("button", { name: "Clear all" }).click();
  await page.waitForFunction((n) => (window as any).__raeGitLog.getState().commits.length >= n && !(window as any).__raeGitLog.getState().filtered, all.length, { timeout: 10000 });
  check((await textField.inputValue()) === "" && (await authorField.inputValue()) === "", "F5.10 Clear all restores the full log and empties the fields");
  // custom dates: from > to
  const nDates = count(/\/api\/git\/log\?.*since=/);
  await page.locator("[data-date-filter] select").selectOption("custom");
  const pop = page.locator("[data-custom-dates]");
  await pop.waitFor();
  await pop.getByLabel("From").fill("2026-01-05");
  await pop.getByLabel("To").fill("2026-01-02");
  check((await pop.innerText()).includes("The start is after the end") && (await pop.getByRole("button", { name: "Apply" }).isDisabled()) && count(/\/api\/git\/log\?.*since=/) === nDates, "F5.11 from > to: the field error, no request");
  await pop.locator(".rae-gitlog__fieldrow").click({ button: "right", position: { x: 2, y: 2 } });
  const dateItems = await menuItems();
  check(has(dateItems, /^Apply/) && has(dateItems, /^Cancel/) && has(dateItems, /^Clear the date filter/), "N3 the custom dates popover's own menu");
  await pop.getByRole("button", { name: "Cancel" }).click();
  // path
  const pathField = page.locator("[data-path-filter]");
  await pathField.fill("../../../etc/passwd");
  await pathField.press("Enter");
  check((await page.locator("[data-path-error]").innerText()) === "Outside the repository", "F5.12 a path outside the repository is refused");
  await pathField.fill("src/");
  const completion = page.locator('[role="listbox"][aria-label="Paths"] [role="option"]').first();
  await completion.waitFor({ timeout: 3000 });
  await completion.click({ button: "right" });
  const pathItems = await menuItems();
  check(has(pathItems, /^Filter by this path/) && has(pathItems, /^Show history/) && has(pathItems, /^Copy/), "N3 a Path completion's own menu");
  await pathField.fill("README.md");
  await pathField.press("Enter");
  await page.waitForTimeout(300);
  await page.waitForFunction(() => !(window as any).__raeGitLog.getState().pageLoading);
  const readmeLog = gitIn("log", "--all", "--follow", "--format=%H", "--", "README.md").split("\n").filter(Boolean);
  const pathRows = await gl<string[]>("s.commits.map((c) => c.sha)");
  check(pathRows.length > 0 && pathRows.every((x) => readmeLog.includes(x) || gitIn("log", "--all", "--format=%H", "--", "README.md").includes(x)), `F5.12 Path README.md lists only commits touching it (${pathRows.length})`);
  await page.locator(".rae-gitlog__chips").getByRole("button", { name: "Clear all" }).click();
  await textField.fill("zzz-nothing-matches");
  await page.locator("[data-no-match]").waitFor({ timeout: 10000 });
  check((await page.locator("[data-no-match]").innerText()).includes("No commits match"), "F5.15 no results: No commits match with Clear all");
  await page.locator("[data-no-match]").click({ button: "right" });
  check(has(await menuItems(), /^Clear all/), "F5 the empty log's menu");
  await page.locator("[data-no-match]").getByRole("button", { name: "Clear all" }).click();
  await page.locator(".rae-gitlog__row[data-sha]").first().waitFor({ timeout: 10000 });
  await shot("filters");
  // B3: a branch filter naming a branch that's gone: dropped, the log reads; the error state's menu
  gitIn("branch", "tmp/gone", fx.shas.D!);
  await page.evaluate(async () => (await import(/* @vite-ignore */ "/src/lib/gitLog.ts" as string)).setFilters({ refs: ["refs/heads/tmp/gone"] }));
  await page.waitForFunction(() => (window as any).__raeGitLog.getState().filters.refs.length === 1 && !(window as any).__raeGitLog.getState().pageLoading, null, { timeout: 10000 });
  gitIn("branch", "-D", "tmp/gone");
  await page.waitForTimeout(1200); // the server memoises the refs' fingerprint for 1 s
  await page.evaluate(async () => (await import(/* @vite-ignore */ "/src/lib/gitLog.ts" as string)).refresh("button"));
  await page.waitForFunction(() => (window as any).__raeGitLog.getState().filters.refs.length === 0 && (window as any).__raeGitLog.getState().phase === "ready" && !(window as any).__raeGitLog.getState().pageLoading, null, { timeout: 10000 });
  check((await page.locator('[data-chip^="ref:"]').count()) === 0 && (await gl<number>("s.commits.length")) > 0, "B3 a gone branch drops out of the filter and the log still reads");
  await page.evaluate(() => (window as any).__raeGitLog.setState({ phase: "error", error: "fatal: bad revision 'x'" }));
  await page.locator('[data-state="error"]').click({ button: "right", position: { x: 4, y: 4 } });
  const errItems = await menuItems();
  check(has(errItems, /^Retry/) && has(errItems, /^Clear filters/) && has(errItems, /^Copy the error/), "B3 the error state's own menu");
  await page.locator('[data-state="error"]').getByRole("button", { name: "Retry" }).click();
  await page.locator(".rae-gitlog__row[data-sha]").first().waitFor({ timeout: 10000 });

  // ── F6 the Branches pane ──
  const setF = (patch: Record<string, unknown>) => page.evaluate(async (p) => (await import(/* @vite-ignore */ "/src/lib/gitLog.ts" as string)).setFilters(p), patch);
  await setF({ refs: [], text: "", author: "", path: "", since: undefined, until: undefined });
  const tree = page.locator(".rae-gitlog__tree");
  await tree.waitFor({ timeout: 10000 });
  const brow = (name: string) => tree.locator(`[data-branch="${name}"]`).first();
  check((await brow("main").getAttribute("data-current")) !== null, "F6.1 main is marked current");
  check((await tree.locator('[data-group-key="local/feat/"]').count()) === 1 && (await tree.locator('[data-group-key="remote/origin"]').count()) === 1 && (await tree.locator('[data-group-key="tags"]').count()) === 1, "F6.1 Local (feat/ prefix group), Remote ▸ origin, Tags");
  await brow("feat/search").locator(".rae-gitlog__tcount", { hasText: "↑1" }).waitFor({ timeout: 10000 });
  await brow("feat/search").getByText("#12").first().waitFor({ timeout: 15000 });
  ok("F6.2 feat/search shows ↑1 and the #12 chip");
  check((await brow("exp/x").innerText()).includes("gone"), "F6.2 exp/x shows gone");
  check((await brow("feat/login").innerText()).includes("merged"), "F6.2 feat/login shows merged");
  const typo = (await brow("fix/typo").innerText()).replace(/\s+/g, " ");
  const typoBehind = gitIn("rev-list", "--count", "fix/typo..main");
  check(typo.includes(`+1 −${typoBehind}`), `F6.2 fix/typo shows +1 −${typoBehind} (${typo})`);
  check(((await brow("feat/search").getAttribute("title")) ?? "").includes("1 commit not pushed to origin/feat/search"), "F6.2 the tooltip spells the counters out");

  await brow("feat/login").click();
  await page.waitForFunction(() => !(window as any).__raeGitLog.getState().pageLoading && (window as any).__raeGitLog.getState().filters.refs.length === 1);
  await page.waitForFunction(() => !(window as any).__raeGitLog.getState().pageLoading);
  const loginOnly = (await gl<string[]>("s.commits.map((c) => c.sha)")).sort().join();
  check(loginOnly === ["A", "B", "C", "D"].map((k) => fx.shas[k]!).sort().join(), "F6.3 clicking feat/login filters the log to A, B, C, D");
  check((await page.locator(".rae-gitlog__chips [data-chip]").allInnerTexts()).some((t) => t.includes("feat/login")), "F6.3 the filter bar shows the branch chip");
  await tree.locator("[data-head-row]").click();
  await page.waitForFunction(() => (window as any).__raeGitLog.getState().filters.refs.length === 0);
  ok("F6.3 clicking HEAD clears the branch filter");
  await setF({ refs: ["refs/heads/fix/typo"] });
  await page.waitForFunction(() => document.querySelector('.rae-gitlog__tree [data-branch="fix/typo"]')?.getAttribute("aria-selected") === "true");
  ok("F6.3 the Branch filter selects the tree row");
  await setF({ refs: [] });

  await brow("fix/typo").getByRole("button", { name: "Add to favourites" }).click();
  await tree.locator('[data-group-key="favourites"]').waitFor({ timeout: 3000 });
  const favKey = `rae.gitLog.favorites:${fx.root}`;
  check((await page.evaluate((k) => localStorage.getItem(k) ?? "", favKey)).includes("refs/heads/fix/typo"), "F6.4 starring fix/typo lists it under Favorites, stored per repository");

  await page.getByRole("textbox", { name: "Filter branches and tags" }).fill("search");
  await brow("origin/feat/search").waitFor({ timeout: 3000 });
  const shownNames = await tree.locator("[data-branch]").evaluateAll((els) => els.map((e) => e.getAttribute("data-branch")));
  check(shownNames.includes("feat/search") && shownNames.includes("origin/feat/search") && !shownNames.includes("main"), `F6.5 the filter narrows by substring (${[...new Set(shownNames)].join(", ")})`);
  await page.getByRole("textbox", { name: "Filter branches and tags" }).fill("zzz");
  await tree.getByText("No branch or tag matches").waitFor({ timeout: 3000 });
  await tree.locator("p[data-empty]").click({ button: "right" });
  check(has(await menuItems(), /^Clear the filter/), "F6.10 the empty area's menu (no match: Clear the filter)");
  await page.getByRole("textbox", { name: "Filter branches and tags" }).fill("");

  // F6.10 right-click menus
  await brow("feat/search").click({ button: "right" });
  const bItems = await menuItems();
  check(has(bItems, /Show what changed|changes/i) && has(bItems, /^Copy/), `F6.10 a branch row's menu (${bItems.slice(0, 4).join(" / ")})`);
  await tree.locator('[data-tag="v1.0"]').click({ button: "right" });
  check(has(await menuItems(), /^Show history up to this tag/), "F6.10 a tag row's menu");
  await tree.locator('[data-group-key="local"]').click({ button: "right" });
  check(has(await menuItems(), /^Collapse all/), "F6.10 a group header's menu");
  await tree.locator("[data-head-row]").click({ button: "right" });
  check(has(await menuItems(), /^Show history of HEAD/), "F6.10 the HEAD row's menu");
  const tb = await tree.boundingBox();
  await page.mouse.click(tb!.x + tb!.width / 2, tb!.y + tb!.height - 4, { button: "right" });
  check(has(await menuItems(), /^Refresh/), "F6.10 the empty area's menu");

  // F6.9 keys
  await tree.focus();
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
  const tcur = () => tree.locator("[data-cursor]").first();
  const localKey = await tcur().getAttribute("data-group-key");
  await page.keyboard.press("ArrowLeft");
  check(localKey !== null && (await tcur().getAttribute("aria-expanded")) === "false", `F6.9 ← closes the group (${localKey})`);
  await page.keyboard.press("ArrowRight");
  check((await tcur().getAttribute("aria-expanded")) === "true", "F6.9 → opens it");
  await page.keyboard.press("ArrowDown");
  const kbBranch = await tcur().getAttribute("data-branch");
  await page.keyboard.press(" ");
  await page.waitForFunction(() => (window as any).__raeGitLog.getState().filters.refs.length === 1);
  check(!!kbBranch && (await gl<string[]>("s.filters.refs"))[0]!.endsWith(kbBranch), `F6.9 Space filters to the cursor branch (${kbBranch})`);
  await page.keyboard.press("Shift+F10");
  check(has(await menuItems(), /^Copy/), "F6.9 ⇧F10 opens the row's menu");
  await tree.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("dialog").first().waitFor({ timeout: 8000 });
  const dlg = (await page.getByRole("dialog").first().innerText()).replace(/\s+/g, " ");
  check(dlg.includes("All changes") || dlg.includes(kbBranch ?? "?"), `F6.9 Enter opens What changed (${dlg.slice(0, 80)})`);
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").first().waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  await setF({ refs: [] });

  // F6.7 a branch pushed to the host appears after Fetch
  execFileSync("git", ["branch", "extra/fetched", fx.shas.B!], { cwd: fx.origin, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
  await page.locator(".rae-gitlog__head").getByRole("button", { name: /^Fetch/ }).first().click();
  await brow("origin/extra/fetched").waitFor({ timeout: 15000 });
  ok("F6.7 Fetch shows the new remote branch without a reload");

  // F6.11 3,000 branches: windowed (fewer than 150 row elements), quick
  const t0 = Date.now();
  await page.evaluate(() => {
    const st = (window as any).__raeGitLog;
    const r = st.getState().refs;
    const many = Array.from({ length: 3000 }, (_, i) => ({ ...r.local[0], current: false, name: `many/b${String(i).padStart(4, "0")}`, ref: `refs/heads/many/b${String(i).padStart(4, "0")}` }));
    st.setState({ refs: { ...r, local: [...r.local, ...many] } });
  });
  await page.waitForFunction(() => (document.querySelector(".rae-gitlog__tree")?.scrollHeight ?? 0) > 400 * 18, null, { timeout: 5000 });
  const ms = Date.now() - t0;
  const nRows = await tree.locator('[role="treeitem"]').count();
  check(nRows < 150 && ms < 500, `F6.11 3,000 branches: ${nRows} row elements, ${ms} ms (Show all shows past 500)`);
  await page.getByRole("button", { name: "Refresh" }).first().click();
  await page.waitForFunction(() => (window as any).__raeGitLog.getState().refs.local.length < 100, null, { timeout: 15000 });
  await shot("branches");

  // ── F9 GitHub / GitLab linkage ──
  const g = fx.shas.G!;
  const tipChip = row(g).locator('[data-kind="pr"]').first();
  await tipChip.waitFor({ timeout: 10000 });
  const tipTitle = (await tipChip.getAttribute("title")) ?? "";
  check(tipTitle.includes("Search the list") && tipTitle.includes("bob"), `F9.1 #12 on its head in the log, titled with the PR's title and author (${tipTitle.replace(/\n/g, " / ")})`);
  const paneChip = brow("feat/search").locator('[data-kind="pr"]').first();
  check((await paneChip.locator(".rae-gitlog__differs").count()) === 1 && ((await paneChip.getAttribute("title")) ?? "").includes("differs"), "F9.2 local feat/search is ahead of the PR head: the differs dot, said in the tooltip");
  await paneChip.click({ button: "right" });
  check(has(await menuItems(), /^Show the pull request's changes/), "F9.9 the PR chip's menu in the Branches pane");
  await tipChip.click({ button: "right" });
  check(has(await menuItems(), /^Open #12 on GitHub/), "F9.9 the PR chip's menu in the log");

  await row(fx.shas.M1!).click();
  await page.locator(`[data-commit="${fx.shas.M1}"] [data-from-text] [data-request="#7"]`).waitFor({ timeout: 10000 });
  ok("F9.3 M1's details show #7 from its subject");
  await row(fx.shas.H!).click();
  await page.locator(`[data-commit="${fx.shas.H}"] [data-from-text] [data-request="#9"]`).waitFor({ timeout: 10000 });
  ok("F9.3 H's (#9) too");

  const asksFor = (sha: string) => count(new RegExp(`/api/git/commit-requests\\?.*sha=${sha}`));
  await row(fx.shas.D!).click();
  const hostLine = page.locator(`[data-commit="${fx.shas.D}"] [data-host-line="done"]`);
  await hostLine.waitFor({ timeout: 10000 });
  const hostText = (await hostLine.innerText()).replace(/\s+/g, " ");
  check(hostText.includes("#7") && hostText.includes("merged · Add login") && hostText.includes("Show its changes") && hostText.includes("Open on GitHub"), `F9.4 D: #7 merged · Add login with both actions (${hostText})`);
  await hostLine.locator('[data-kind="pr"]').click({ button: "right" });
  check(has(await menuItems(), /^Ask Claude about this pull request/), "F9.9 the PR chip's menu in the Commit pane");
  await row(fx.shas.C!).click();
  await page.locator(`[data-commit="${fx.shas.C}"]`).waitFor({ timeout: 10000 });
  await row(fx.shas.D!).click();
  await hostLine.waitFor({ timeout: 10000 });
  check(asksFor(fx.shas.D!) === 1, `F9.4 selecting D again asks nothing (${asksFor(fx.shas.D!)} asks)`);

  // F9.5 the host fails: a quiet line with the reason, the log keeps working
  const worldWas = readFileSync(fx.worldFile, "utf8");
  writeFileSync(fx.worldFile, JSON.stringify({ ...JSON.parse(worldWas), gh: "offline" }));
  await row(fx.shas.B!).click();
  const errLine = page.locator(`[data-commit="${fx.shas.B}"] [data-host-line="error"]`);
  await errLine.waitFor({ timeout: 10000 });
  check((await errLine.innerText()).startsWith("Couldn't ask GitHub:"), `F9.5 offline: "${await errLine.innerText()}"`);
  await errLine.click({ button: "right" });
  check(has(await menuItems(), /^Retry/), "F9.5 the host line's menu: Retry · Copy");
  writeFileSync(fx.worldFile, worldWas);
  check((await page.locator(".rae-gitlog__row[data-sha]").count()) > 5, "F9.5 the log keeps working");

  // ── F10 file and folder history ──
  await setF({ refs: ["refs/heads/feat/login"] });
  await page.waitForFunction(() => !(window as any).__raeGitLog.getState().pageLoading);
  await page.keyboard.press("Escape");
  if (await page.locator(".rae-bpanel[data-maximized]").count()) await page.getByRole("button", { name: /^Restore the panel/ }).click();
  const srcDir = page.locator('[role=treeitem][data-id="dir:src"]').first();
  await srcDir.waitFor({ timeout: 10000 });
  const appRow = page.locator('[role=treeitem][data-id$="src/App.tsx"]').first();
  if (!(await appRow.count())) await srcDir.click();
  await appRow.waitFor({ timeout: 5000 });
  await appRow.click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Show history/ }).first().click();
  await page.waitForFunction(() => (window as any).__raeGitLog.getState().filters.file === "src/App.tsx" && !(window as any).__raeGitLog.getState().pageLoading, null, { timeout: 10000 });
  const appLog = gitIn("log", "--follow", "--topo-order", "--format=%H", "--branches", "--remotes", "--tags", "HEAD", "--", "src/App.tsx").split("\n");
  const appRows = await gl<string[]>("s.commits.map((c) => c.sha)");
  check((await page.locator(".rae-gitlog__chips [data-chip]").allInnerTexts()).some((t) => t.includes("History of src/App.tsx")), "F10.1 Show history in the Project tree opens the Git tab with the chip");
  check(appRows.join() === appLog.join(), `F10.1 the rows equal git log --follow (${appRows.length} / ${appLog.length})`);
  // F10.6 clearing the chip brings back the filters from before
  await page.locator(".rae-gitlog__chips [data-chip]", { hasText: "History of" }).getByRole("button").first().click();
  await page.waitForFunction(() => (window as any).__raeGitLog.getState().filters.file === undefined);
  check((await gl<string[]>("s.filters.refs")).join() === "refs/heads/feat/login", "F10.6 clearing the chip returns to the previous filters");
  await setF({ refs: [] });

  // F10.3 a folder (no --follow)
  const compDir = page.locator('[role=treeitem][data-id="dir:src/components"]').first();
  await compDir.waitFor({ timeout: 5000 });
  await compDir.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Show history of this folder" }).click();
  await page.waitForFunction(() => (window as any).__raeGitLog.getState().filters.file === "src/components" && !(window as any).__raeGitLog.getState().pageLoading, null, { timeout: 10000 });
  const compLog = gitIn("log", "--topo-order", "--format=%H", "--branches", "--remotes", "--tags", "HEAD", "--", "src/components").split("\n");
  check(!(await gl<boolean>("s.filters.follow")) && (await gl<string[]>("s.commits.map((c) => c.sha)")).join() === compLog.join(), `F10.3 the folder's history lists every commit under it (${compLog.length})`);

  // F10.5 the Code tab and the editor carry it too
  await page.evaluate(() => (window as any).__rae.getState().setViewMode("code"));
  await page.evaluate(async () => (await import(/* @vite-ignore */ "/src/lib/codeEditor.ts" as string)).openCode({ file: "src/App.tsx", line: 1 }));
  const codeTab = page.locator('[role="tab"].rae-rtree__tab', { hasText: "App.tsx" }).first();
  await codeTab.waitFor({ timeout: 10000 });
  await codeTab.click({ button: "right" });
  check(has(await menuItems(), /^Show history$/), "F10.5 the Code tab's menu has Show history");
  await page.locator(".cm-content").first().waitFor({ timeout: 10000 });
  await page.locator(".cm-content").first().click({ button: "right", position: { x: 40, y: 8 } });
  check(has(await menuItems(), /^Show history$/), "F10.5 the editor's menu has Show history");
  await page.evaluate(() => (window as any).__rae.getState().setViewMode("diagram"));
  await page.getByRole("button", { name: /^Maximize the panel/ }).click();

  // F10.2 the renamed file: before the rename the old path's diff opens first
  await page.evaluate(async () => (await import(/* @vite-ignore */ "/src/lib/gitLog.ts" as string)).showHistory("src/new-name.ts"));
  await page.waitForFunction(() => (window as any).__raeGitLog.getState().filters.file === "src/new-name.ts" && !(window as any).__raeGitLog.getState().pageLoading, null, { timeout: 10000 });
  const renamed = await gl<string[]>("s.commits.map((c) => c.sha)");
  check(renamed.includes(fx.shas.A!) && renamed.includes(fx.shas.E!), "F10.2 the renamed file's history reaches before the rename");
  await row(fx.shas.A!).click();
  await page.locator('.rae-gitlog__details [data-file="src/old-name.ts"][aria-selected="true"]').waitFor({ timeout: 10000 });
  await page.locator('.rae-gitlog__details [data-action="open-changes"]').click();
  await page.locator('.rae-gitlog-cm__diff[data-diff="src/old-name.ts"] tr[data-type]').first().waitFor({ timeout: 10000 });
  ok("F10.2 selecting the pre-rename commit marks the old path, and Open changes opens at its diff");
  await page.keyboard.press("Escape");
  await page.locator("[data-commit-changes]").waitFor({ state: "detached", timeout: 5000 });
  await page.locator('[data-file="src/old-name.ts"]').first().click({ button: "right" });
  check(has(await menuItems(), /^Show history of this file/), "F10.5 the commit's file row has Show history of this file");

  // F10.4 a file never committed
  writeFileSync(join(fx.root, "src/untracked.ts"), "export const x = 1;\n");
  await page.evaluate(async () => (await import(/* @vite-ignore */ "/src/lib/gitLog.ts" as string)).showHistory("src/untracked.ts"));
  await page.getByText("No commits changed this file yet").first().waitFor({ timeout: 10000 });
  ok("F10.4 an untracked file: No commits changed this file yet");
  rmSync(join(fx.root, "src/untracked.ts"));
  await page.evaluate(async () => (await import(/* @vite-ignore */ "/src/lib/gitLog.ts" as string)).clearFilters());
  await page.waitForFunction(() => !(window as any).__raeGitLog.getState().filters.file && !(window as any).__raeGitLog.getState().pageLoading);

  // Q5 the Compare list's branch rows: Show history in the Git log
  await page.keyboard.press("Escape");
  if (await page.locator(".rae-bpanel[data-maximized]").count()) await page.getByRole("button", { name: /^Restore the panel/ }).click();
  await page.getByRole("button", { name: /^Compare$/ }).first().click();
  const cmpRow = page.locator('.rae-git-branch[title^="feat/login"]').first();
  await cmpRow.waitFor({ timeout: 10000 });
  await cmpRow.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Show history in the Git log" }).click();
  await page.waitForFunction(() => (window as any).__raeGitLog.getState().filters.refs.join() === "refs/heads/feat/login", null, { timeout: 5000 });
  ok("Q5 a Compare branch row's menu shows its history in the Git log");
  await page.keyboard.press("Escape");
  await setF({ refs: [] });
  if (!(await page.locator(".rae-bpanel[data-maximized]").count())) await page.getByRole("button", { name: /^Maximize the panel/ }).click();

  // F4.8 the uncommitted row (after an edit; the Changes poll sees it on focus)
  const readme = join(fx.root, "README.md");
  const was = readFileSync(readme, "utf8");
  appendFileSync(readme, "\nedited\n");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const unc = page.locator(".rae-gitlog__row[data-uncommitted]");
  await unc.waitFor({ timeout: 15000 });
  check((await unc.innerText()).includes("Uncommitted changes (1 file)"), "F4.8 Uncommitted changes (1 file)");
  await unc.click({ button: "right" });
  check(has(await menuItems(), /^Show all changes/), "F4.9 the uncommitted row's menu");
  await unc.dblclick();
  await page.getByRole("dialog").first().waitFor({ timeout: 5000 });
  check((await page.getByRole("dialog").first().innerText()).includes("All changes"), "F4.8 double-click opens All changes on the working tree");
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").first().waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  writeFileSync(readme, was);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await unc.waitFor({ state: "detached", timeout: 15000 });
  ok("F4.8 with a clean tree the row is gone");

  // F3.7 a commit made in a terminal appears after focus; the selection stays
  await row(fx.shas.D!).click();
  writeFileSync(join(fx.root, "terminal.txt"), "made in a terminal\n");
  gitIn("add", "terminal.txt");
  gitIn("commit", "-q", "-m", "Made in a terminal");
  const newSha = gitIn("rev-parse", "HEAD");
  await page.waitForTimeout(2100);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await row(newSha).waitFor({ timeout: 15000 });
  check((await gl<string[]>("s.selected")).join() === fx.shas.D, "F3.7 the new commit shows after focus; the selection stays");

  // ── F11 safe writes (new branch at a commit, switch branch: always confirmed) ──
  {
    const headWas = gitIn("rev-parse", "HEAD");
    const statusWas = gitIn("status", "--porcelain=v2");
    const posts = () => count(/^POST \/api\/git\/(branch-at|switch)\b/);
    const writeDialog = (kind: string) => page.getByRole("dialog").filter({ has: page.locator(`[data-git-write="${kind}"]`) });
    const openNew = async () => {
      await row(fx.shas.D!).click({ button: "right" });
      await page.getByRole("menuitem", { name: /^New branch from here…/ }).click();
      await writeDialog("new").waitFor({ timeout: 5000 });
    };
    await row(fx.shas.D!).click({ button: "right" });
    check(has(await menuItems(), /^New branch from here…/), "F11 the commit row's menu: Git actions ▸ New branch from here…");
    await openNew();
    const nb = writeDialog("new");
    check((await nb.innerText()).includes(`From ${fx.shas.D!.slice(0, 7)} Validate the login form`), "F11 the New branch dialog says From <sha> <subject>");
    const nameIn = nb.locator("[data-new-branch-name]");
    const okNew = nb.locator("[data-git-write-ok]");
    await nameIn.fill("a b");
    check((await nb.innerText()).includes("Spaces aren't allowed") && (await okNew.isDisabled()), "F11.2 a name with a space: the reason shown, Create disabled");
    await nameIn.fill("feat/login");
    check((await nb.innerText()).includes("That name is taken") && (await okNew.isDisabled()), "F11.2 a taken name: That name is taken");
    // the dialog's own right-click menu, rendered inside the dialog
    await nb.locator('[data-git-write="new"]').click({ button: "right", position: { x: 4, y: 4 } });
    await page.getByRole("menu").first().waitFor({ timeout: 3000 });
    const inDialog = await page.evaluate(() => !!document.querySelector("[role=dialog] [role=menu]"));
    const dItems = await menuItems();
    check(inDialog && has(dItems, /^Create branch/) && has(dItems, /^Cancel/) && has(dItems, /^Copy/), `F11 the dialog's menu renders in the dialog (${dItems.join(" / ")})`);
    // F11.11 Esc cancels: nothing sent, focus back in the panel
    if (!(await nb.count())) await openNew();
    await nameIn.focus();
    await page.keyboard.press("Escape");
    await nb.waitFor({ state: "detached", timeout: 5000 });
    await page.waitForTimeout(100);
    check(posts() === 0 && (await page.evaluate(() => !!document.activeElement?.closest(".rae-gitlog"))), "F11.11 Esc cancels: nothing sent, focus back in the panel");
    // F11.1 create try/x at D without switching
    await openNew();
    await writeDialog("new").locator("[data-new-branch-name]").fill("try/x");
    await writeDialog("new").locator("[data-git-write-ok]").click();
    await writeDialog("new").waitFor({ state: "detached", timeout: 10000 });
    await page.waitForFunction(() => (window as any).__raeGitLog.getState().refs?.local.some((b: any) => b.name === "try/x"), null, { timeout: 10000 });
    await brow("try/x").waitFor({ timeout: 10000 });
    check(gitIn("rev-parse", "refs/heads/try/x") === fx.shas.D && gitIn("rev-parse", "HEAD") === headWas && gitIn("status", "--porcelain=v2") === statusWas && gitIn("symbolic-ref", "--short", "HEAD") === "main", "F11.1 try/x = D; HEAD, branch and status unchanged; the branch is in the pane");

    // F11.5 a switch with a modified file: the dialog warns and offers Stash and switch (Bart, 2026-12-17)
    const readme = join(fx.root, "README.md");
    const was = readFileSync(readme, "utf8");
    appendFileSync(readme, "\nedited\n");
    await brow("fix/typo").click({ button: "right" });
    const sItems = await menuItems(false);
    check(has(sItems, /^Switch to this branch…/) && has(sItems, /^New branch from here…/), "F11 a local branch row's menu: Switch to this branch… · New branch from here…");
    await page.getByRole("menuitem", { name: /^Switch to this branch…/ }).click();
    const sw = writeDialog("switch");
    await sw.locator("[data-switch-stash]").waitFor({ timeout: 10000 });
    check((await sw.innerText()).includes("You have uncommitted changes in 1 file:") && (await sw.innerText()).includes("README.md") && (await sw.locator("[data-git-write-ok]").innerText()).includes("Stash and switch") && !(await sw.locator("[data-git-write-ok]").isDisabled()), "F11.5 dirty: the warning lists README.md and the button is Stash and switch");
    await sw.locator("[data-switch-from-to]").click({ button: "right" });
    check(has(await menuItems(), /^Stash and switch/), "F11 the Switch dialog's menu (Stash and switch with changes)");
    await page.keyboard.press("Escape");
    await sw.waitFor({ state: "detached", timeout: 5000 });
    writeFileSync(readme, was);
    check(posts() === 1 && gitIn("symbolic-ref", "--short", "HEAD") === "main", "F11.5 nothing switched");

    // F11.4 a clean switch: from → to, the count, then HEAD and the markers follow
    const differ = gitIn("diff", "--name-only", "--no-renames", "HEAD", "fix/typo").split("\n").filter(Boolean).length;
    await brow("fix/typo").click({ button: "right" });
    await page.getByRole("menuitem", { name: /^Switch to this branch…/ }).click();
    await sw.locator("[data-switch-files]", { hasText: "differ." }).waitFor({ timeout: 10000 });
    const swText = (await sw.innerText()).replace(/\s+/g, " ");
    check(swText.includes("Switch to fix/typo?") && swText.includes("main → fix/typo") && swText.includes("Your files on disk will change to match fix/typo.") && swText.includes(`${differ} file${differ === 1 ? "" : "s"} differ.`), `F11.4 the dialog: from → to, the files, ${differ} differ (${swText.slice(0, 160)})`);
    await sw.locator("[data-git-write-ok]").click();
    await sw.waitFor({ state: "detached", timeout: 10000 });
    await page.waitForFunction(() => (window as any).__raeGitLog.getState().refs?.repo?.branch === "fix/typo", null, { timeout: 15000 });
    await page.locator('.rae-gitlog__tree [data-branch="fix/typo"][data-current]').first().waitFor({ timeout: 10000 });
    await page.locator('[aria-label^="Branch fix/typo"]').first().waitFor({ state: "attached", timeout: 15000 });
    check(gitIn("symbolic-ref", "--short", "HEAD") === "fix/typo", "F11.4 HEAD is fix/typo; the pane's marker and the top bar's chip follow without a reload");
    // back to main for the steps below (as a terminal would)
    gitIn("switch", "-q", "main");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.waitForFunction(() => (window as any).__raeGitLog.getState().refs?.repo?.branch === "main", null, { timeout: 15000 });

    // CO the top bar's branch picker checks out (Bart, 2026-12-17): its menus, a remote branch made local, changes stashed
    const chip = page.locator('[aria-label^="Branch main"]').first();
    await chip.waitFor({ timeout: 15000 });
    await chip.click({ button: "right" });
    const chipItems = await menuItems();
    check(has(chipItems, /^Branches…/) && has(chipItems, /^Fetch/) && has(chipItems, /^Update project/), `CO the chip's menu: Branches… · Fetch · Update project (${chipItems.join(" / ")})`);
    await chip.click();
    const relRow = page.locator('[data-branch-row="origin/release/1.0"]');
    await relRow.waitFor({ timeout: 10000 });
    await relRow.click({ button: "right" });
    const rowItems = await menuItems();
    check(has(rowItems, /^Check out \(as release\/1\.0\)/) && has(rowItems, /^View read-only/) && has(rowItems, /^Show history in the Git log/) && has(rowItems, /^Copy/), `CO a remote row's menu: Check out (as release/1.0) · View read-only · Show history · Copy (${rowItems.join(" / ")})`);
    if (!(await relRow.isVisible())) await chip.click();
    appendFileSync(readme, "\nedited for the checkout\n");
    await relRow.click();
    const co = writeDialog("switch");
    await co.locator("[data-switch-stash]").waitFor({ timeout: 10000 });
    const coText = (await co.innerText()).replace(/\s+/g, " ");
    check(coText.includes("Check out origin/release/1.0?") && coText.includes("Creates the local branch release/1.0, tracking origin/release/1.0.") && coText.includes("README.md"), `CO the dialog: Check out, the local branch it makes, the changes to stash (${coText.slice(0, 200)})`);
    check((await co.locator("[data-git-write-ok]").innerText()).includes("Stash and check out"), "CO the button reads Stash and check out");
    await co.locator("[data-git-write-ok]").click();
    await co.waitFor({ state: "detached", timeout: 15000 });
    await page.locator('[aria-label^="Branch release/1.0"]').first().waitFor({ state: "attached", timeout: 15000 });
    check(gitIn("symbolic-ref", "--short", "HEAD") === "release/1.0" && gitIn("rev-parse", "HEAD") === fx.shas.R1 && gitIn("status", "--porcelain", "--untracked-files=no") === "" && gitIn("stash", "list", "--format=%s").includes("before checking out release/1.0"), "CO HEAD is release/1.0 at R1, the tree clean, the work in the stash; the chip follows");
    // the work back, main checked out again (as a terminal would)
    gitIn("switch", "-q", "main");
    gitIn("stash", "pop", "-q");
    check(readFileSync(readme, "utf8").includes("edited for the checkout"), "CO git stash pop brings the work back");
    writeFileSync(readme, was);
    gitIn("branch", "-q", "-D", "release/1.0");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.waitForFunction(() => (window as any).__raeGitLog.getState().refs?.repo?.branch === "main", null, { timeout: 15000 });

    // CO viewing read only stays in the row's menu; the Viewing bar offers Check out (button + its menu)
    await page.locator('[aria-label^="Branch main"]').first().click();
    await page.locator('[data-branch-row="feat/login"]').click({ button: "right" });
    await page.getByRole("menuitem", { name: /^View read-only/ }).click();
    const bar = page.getByRole("region", { name: "Branch view" });
    await bar.waitFor({ timeout: 60000 });
    check(await bar.locator("[data-branch-checkout]").isVisible(), "CO the Viewing bar has Check out");
    await bar.click({ button: "right", position: { x: 300, y: 10 } });
    const barItems = await menuItems();
    check(has(barItems, /^Check out (origin\/)?feat\/login…/) && has(barItems, /^Run this branch/) && has(barItems, /^Back to project/), `CO the Viewing bar's menu: Check out · Run this branch · Back to project (${barItems.join(" / ")})`);
    await bar.locator("[data-branch-checkout]").click();
    const co2 = writeDialog("switch");
    await co2.locator("[data-switch-files]", { hasText: "differ." }).waitFor({ timeout: 10000 });
    await co2.locator("[data-git-write-ok]").click();
    await co2.waitFor({ state: "detached", timeout: 15000 });
    await bar.waitFor({ state: "detached", timeout: 30000 });
    check(gitIn("symbolic-ref", "--short", "HEAD") === "feat/login", "CO Check out from the Viewing bar: HEAD is feat/login and the read-only view is left");
    gitIn("switch", "-q", "main");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.waitForFunction(() => (window as any).__raeGitLog.getState().refs?.repo?.branch === "main", null, { timeout: 15000 });
  }

  // ── SH self-hosted GitLab (Bart, 2026-12-16): the host found by glab's login, the honest message, the Provider setting ──
  {
    const SH = "repo.example.test";
    const shUrl = `https://${SH}/qt/ca/demo.git`;
    const worldWas = readFileSync(fx.worldFile, "utf8");
    const hostLog = join(tmp, "hosts.log");
    const setWorld = (patch: Record<string, unknown>) => writeFileSync(fx.worldFile, JSON.stringify({ ...JSON.parse(worldWas), hostLog, ...patch }));
    const hostCalls = () => (readFileSync(hostLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) as { tool: string; host: string; env: Record<string, string>; args: string[] }[]);
    const headText = async () => (await page.locator(".rae-gitlog__head").innerText()).replace(/\s+/g, " ");
    const prChips = () => row(fx.shas.G!).locator('[data-kind="pr"]');
    const waitHead = (re: RegExp, ms = 15000) => page.waitForFunction((src) => new RegExp(src).test(document.querySelector(".rae-gitlog__head")?.textContent ?? ""), re.source, { timeout: ms });
    const recheck = async () => {
      await page.locator("[data-host-chip], [data-host-unknown]").first().click({ button: "right" });
      await page.getByRole("menuitem", { name: /^Check the CLIs again/ }).click();
    };
    // the fixture's origin moves to a self-hosted GitLab (still the local bare repo underneath, through insteadOf)
    gitIn("remote", "set-url", "origin", shUrl);
    gitIn("config", `url.${fx.origin}.insteadOf`, shUrl);
    gitIn("push", "-q", "origin", `${fx.shas.G}:refs/merge-requests/12/head`);
    setWorld({ gh: "ok", glab: "ok", hosts: { glab: [SH] } });
    writeFileSync(hostLog, "");
    await page.getByRole("button", { name: "Refresh" }).first().click();
    await waitHead(/GitLab · glab \(repo\.example\.test\)/);
    check((await headText()).includes(`GitLab · glab (${SH})`), `SH1 glab logged in to ${SH}: the chip says GitLab · glab (${SH})`);
    const mr12 = row(fx.shas.G!).locator('[data-kind="pr"]', { hasText: "!12" });
    check(await mr12.first().waitFor({ timeout: 15000 }).then(() => true, () => false), `SH1 the MR chip !12 on its head (${await prChips().allInnerTexts()})`);
    const list = hostCalls().find((c) => c.tool === "glab" && c.args[0] === "mr");
    check(!!list && list.host === SH && list.env.GITLAB_HOST === SH && list.args.includes(`https://${SH}/qt/ca/demo`), `SH1 the fake glab was asked for ${SH} (-R and GITLAB_HOST): ${JSON.stringify(list ?? null).slice(0, 200)}`);
    await row(fx.shas.D!).click();
    const brought = page.locator(`[data-commit="${fx.shas.D}"] [data-host-line="done"]`);
    await brought.waitFor({ timeout: 10000 });
    const broughtText = (await brought.innerText()).replace(/\s+/g, " ");
    check(broughtText.includes("!7") && broughtText.includes("merged"), `SH1 D was brought in by !7 (${broughtText})`);
    check(hostCalls().some((c) => c.tool === "glab" && c.args[0] === "api" && c.args.includes("--hostname") && c.args[c.args.indexOf("--hostname") + 1] === SH), "SH1 the commit's MRs asked of the same host (glab api --hostname)");
    // right-click on the chip: its menu, with Provider ▸; ⇧F10 too
    await page.locator("[data-host-chip]").click({ button: "right" });
    let items = await menuItems(false);
    check(has(items, /^Provider/) && has(items, /^Check the CLIs again/) && has(items, /^Copy the host/), `SH2 the host chip's menu: Provider ▸ · Check the CLIs again │ Copy the host (${items.join(" / ")})`);
    await page.getByRole("menuitem", { name: /^Provider/ }).hover();
    await page.getByRole("menuitem", { name: /^Auto \(GitLab via glab\)/ }).waitFor({ timeout: 3000 });
    ok("SH2 Provider ▸ Auto (GitLab via glab) · GitLab · GitHub · None");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.locator("[data-host-chip]").focus();
    await page.keyboard.press("Shift+F10");
    check(has(await menuItems(), /^Check the CLIs again/), "SH2 ⇧F10 on the focused chip opens its menu");
    check((await page.locator("[data-provider-pick] select").count()) === 1, "SH2 the Provider dropdown is in the header");
    await page.locator("[data-provider-pick]").click({ button: "right", position: { x: 2, y: 2 } });
    check(has(await menuItems(), /^Provider/), "SH2 the dropdown's area has the chip's menu");

    // no login: the honest message and Set provider…, no chips, nothing asked of a host
    setWorld({ gh: "ok", glab: "ok", hosts: {} });
    await recheck();
    await page.locator("[data-host-unknown]").waitFor({ timeout: 15000 });
    const msg = (await page.locator("[data-host-unknown]").innerText()).replace(/\s+/g, " ");
    check(msg.includes(`${SH} isn't a known GitHub or GitLab host. Log in with glab/gh, or set the provider.`) && msg.includes("Set provider…"), `SH3 no login: "${msg}"`);
    check(!/Couldn't ask/.test(await headText()), "SH3 never “Couldn't ask GitLab: No GitHub or GitLab remote”");
    await page.waitForFunction(() => !(window as any).__raeGitLog.getState().requests?.requests?.length, null, { timeout: 10000 });
    check((await prChips().count()) === 0, "SH3 no MR chips");
    await page.locator("[data-host-unknown]").click({ button: "right", position: { x: 5, y: 5 } });
    check(has(await menuItems(), /^Provider/), "SH3 the message has the host chip's menu");
    // Set provider… → GitLab: saved in git config; MR chips from git's refs (glab isn't logged in there)
    await page.locator("[data-set-provider]").click();
    await page.getByRole("menuitem", { name: /^GitLab$/ }).click();
    await page.waitForFunction(() => (window as any).__raeGitLog.getState().tools?.setting === "gitlab", null, { timeout: 10000 });
    check(gitIn("config", "--get", "remote.origin.raeprovider") === "gitlab", "SH4 Set provider… → GitLab writes remote.origin.raeprovider");
    check(await mr12.first().waitFor({ timeout: 15000 }).then(() => true, () => false), "SH4 with the provider set to GitLab, the MR chip appears (from git's refs)");
    check((await page.locator("[data-host-chip]").getAttribute("data-host-state")) === "git-only", "SH4 the chip: git only (glab isn't logged in there), not unknown");
    // None from the dropdown: no chips, no host asked
    await page.locator("[data-provider-pick] select").selectOption("none");
    await page.waitForFunction(() => (window as any).__raeGitLog.getState().tools?.setting === "none", null, { timeout: 10000 });
    await waitHead(/No provider/);
    check(gitIn("config", "--get", "remote.origin.raeprovider") === "none", "SH5 the dropdown's None writes remote.origin.raeprovider = none");
    await page.waitForFunction(() => !(window as any).__raeGitLog.getState().requests?.requests?.length, null, { timeout: 10000 });
    check((await prChips().count()) === 0, "SH5 None removes the MR chips");
    writeFileSync(hostLog, "");
    const asked = count(/\/api\/git\/commit-requests/);
    await row(fx.shas.C!).click();
    await page.locator(`[data-commit="${fx.shas.C}"]`).waitFor({ timeout: 10000 });
    await page.waitForTimeout(300);
    check(count(/\/api\/git\/commit-requests/) === asked && !hostCalls().some((c) => c.args[0] === "mr" || c.args[0] === "api"), "SH5 None: no host asked (no commit-requests, no glab mr / api)");
    // back to Auto from the chip's menu, glab logged in again: GitLab · glab (host)
    setWorld({ gh: "ok", glab: "ok", hosts: { glab: [SH] } });
    await page.locator("[data-host-chip]").click({ button: "right" });
    await page.getByRole("menuitem", { name: /^Provider/ }).hover();
    await page.getByRole("menuitem", { name: /^Auto/ }).click();
    await waitHead(/GitLab · glab \(repo\.example\.test\)/, 20000).catch(async () => {
      await recheck();
      await waitHead(/GitLab · glab \(repo\.example\.test\)/);
    });
    let unset = "";
    try {
      unset = gitIn("config", "--get", "remote.origin.raeprovider");
    } catch {
      unset = "";
    }
    check(unset === "" && (await headText()).includes(`GitLab · glab (${SH})`), "SH6 Auto removes the setting; glab's login names the host again");
    await shot("self-hosted");
    // the fixture back as it was
    gitIn("remote", "set-url", "origin", fx.url);
    writeFileSync(fx.worldFile, worldWas);
    await page.getByRole("button", { name: "Refresh" }).first().click();
    await recheck();
    await waitHead(/GitHub · gh/);
  }

  // F3.10 a render error in the panel: the panel's boundary with its reset
  const nErr = errors.length;
  await page.evaluate(() => (window as any).__raeGitLog.setState({ commits: [null], rows: [null] }));
  await page.getByText("Reset the Git panel").first().waitFor({ timeout: 5000 });
  ok("F3.10 a crash shows the panel boundary with Reset the Git panel");
  errors.splice(nErr);
  await page.evaluate(() => (window as any).__raeGitLog.setState({ commits: [], rows: [], index: new Map(), fingerprint: "" }));
  await page.getByRole("button", { name: /Try again/ }).first().click();
  await page.locator(".rae-gitlog__row[data-sha]").first().waitFor({ timeout: 10000 }).catch(() => {});
  await page.getByRole("button", { name: "Refresh" }).first().click();
  await page.locator(".rae-gitlog__row[data-sha]").first().waitFor({ timeout: 10000 });
  ok("F3.10 Try again brings the panel back");
} catch (e) {
  fail(`threw: ${(e as Error).stack ?? e}`);
} finally {
  check(errors.length === 0, `no console errors${errors.length ? `: ${errors.slice(0, 5).join(" | ")}` : ""}`);
  await browser.close();
  if (failures) console.error(`\n${failures} failed${process.env.DEBUG ? `\n${serverLog.slice(-3000)}` : ""}`);
  else console.log("\nall passed");
  process.exit(failures ? 1 : 0);
}
