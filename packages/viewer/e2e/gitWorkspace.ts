/**
 * The Git workspace (GT1) and its Merge requests tab (GT3) end to end, on the Git panel's fixture
 * (scanner/test/gitFixture.ts, a "GitHub" origin) with the fake gh (PERVIDERE_FAKE_HOST=1) whose world
 * gets more open requests here (mine, a draft, one whose branch isn't here). Own dev server on PORT
 * (default 5611), stopped at the end. Fails on any console error. KEEP=1 leaves server and folder.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/gitWorkspace.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { makeGitFixture } from "../../scanner/test/gitFixture.ts";
import { fixtureLogin, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5611);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-gitws-e2e-")));
const fx = makeGitFixture(join(tmp, "fx"), { template: join(repo, "packages/fixtures/react-app"), bulk: false });
// more open requests: Eve's own (on fix/typo, local only), a draft, one from a branch that isn't here
const world = JSON.parse(readFileSync(fx.worldFile, "utf8"));
world.requests.push(
  { number: 15, title: "Fix the typo in the header", author: "eve", sha: fx.shas.T, headBranch: "fix/typo", baseBranch: "main", state: "open", updatedAt: "2026-01-11T09:00:00Z", checks: [{ name: "build", state: "passed" }], files: [{ path: "src/App.tsx", status: "modified", additions: 1, deletions: 1 }] },
  { number: 18, title: "Draft: try a new layout", author: "carol", sha: fx.shas.X1, headBranch: "exp/layout", baseBranch: "main", state: "open", draft: true, checks: [{ name: "build", state: "running" }], comments: [{ author: "bob", body: "Is this **ready**?" }, { author: "carol", body: "Not yet." }] },
);
writeFileSync(fx.worldFile, JSON.stringify(world, null, 2));
const snapshots = join(tmp, "snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), fx.root, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
  cwd: repo,
  env: { ...process.env, PERVIDERE_FAKE_HOST: "1", PERVIDERE_FAKE_HOST_FILE: fx.worldFile, PERVIDERE_SNAPSHOTS: snapshots },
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
await signIn(server, fx.root);

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page: Page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 2, httpCredentials: fixtureLogin(url) });
// the Details in front: the assistant is on the right by default, and stays beside the Git workspace
await page.addInitScript(() => localStorage.getItem("pervidere.agentOpen") ?? localStorage.setItem("pervidere.agentOpen", "false"));
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
const scans: { diff?: Record<string, unknown> }[] = [];
page.on("request", (r) => {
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
const store = <T,>(read: string) => page.evaluate((r) => new Function("s", `return ${r}`)((window as any).__pv.getState()), read) as Promise<T>;
const menuItems = async (close = true) => {
  await page.getByRole("menu").first().waitFor({ timeout: 3000 });
  const items = (await page.getByRole("menuitem").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
  if (close) await page.keyboard.press("Escape");
  return items;
};
const has = (items: string[], re: RegExp) => items.some((t) => re.test(t));
const shown = async () => (await store<string | undefined>("s.pluginSpace?.view")) === "git";
const mrRow = (n: number) => page.locator(`.pv-mrs__row[data-mr="${n}"]`);
const MOD = process.platform === "darwin" ? "Meta" : "Alt";

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 30000 });
  check((await store<string>("s.snapshot?.rootDir")) === fx.root, "the fixture project is open");

  // ── GT1: its own view ──
  const gitItem = page.getByRole("tab", { name: /^Git \(/ });
  await gitItem.click();
  await page.locator(".pv-gitlog__row").first().waitFor({ timeout: 20000 });
  check(await shown(), "GT1 the activity item enters the Git workspace");
  check((await gitItem.getAttribute("aria-selected")) === "true", "GT1 the item is marked active");
  const box = await page.evaluate(() => {
    const w = document.querySelector('[data-testid="git-workspace"]')!.getBoundingClientRect();
    const bar = document.querySelector("[data-activity-bar]")!.getBoundingClientRect();
    return { left: Math.round(w.left), bar: Math.round(bar.right), width: Math.round(w.width), win: window.innerWidth };
  });
  check(box.left === box.bar && box.width > box.win - box.bar - 2, `GT1 it fills the area right of the activity bar (left ${box.left} = bar ${box.bar}, ${box.width} px wide)`);
  check((await page.locator(".pv-gitlog__body").getAttribute("data-layout")) === "side", "GT1 Branches · Log · Commit side by side in the full-size area");
  check(!(await page.locator(".pv-bpanel").count()) || !(await page.locator('.pv-bpanel [role=tab]', { hasText: /^Git$/ }).count()), "GT1 the bottom panel has no Git tab");
  await page.keyboard.press(`${process.platform === "darwin" ? "Meta" : "Control"}+j`);
  check(!(await page.locator('.pv-bpanel [role=tab]', { hasText: /^Git/ }).count()) && !(await page.getByRole("button", { name: /Maximize the panel/ }).count()), "GT1 ⌘J's panel: no Git tab, no Maximize");
  check(!(await shown()), "GT1 ⌘J shows the panel under the main view: the Git workspace gives way (as Tests does)");
  await page.evaluate(async () => (await import(/* @vite-ignore */ "/src/lib/panel.ts" as string)).hidePanel());
  await gitItem.click();
  check(await shown(), "GT1 the item enters it again");
  await shot("git-workspace-log");
  // Esc in the log leaves; the item enters again; the item again leaves
  await page.locator(".pv-gitlog__grid").focus();
  await page.keyboard.press("Escape");
  check(!(await shown()), "GT1 Esc in the workspace leaves it");
  check((await store<string>("s.treeView")) !== "git", "GT1 back on the side view it was on");
  await gitItem.click();
  check(await shown(), "GT1 the item enters again (kept mounted: the log is there at once)");
  await gitItem.click();
  check(!(await shown()), "GT1 the item again leaves it");
  // ⌘9 / Alt+9 enters with focus in the log; again leaves
  await page.locator("body").click({ position: { x: 800, y: 500 } }).catch(() => {});
  await page.keyboard.press(`${MOD}+9`);
  await page.waitForTimeout(300);
  check(await shown(), "GT1 ⌘9 enters the Git workspace");
  check(await page.evaluate(() => !!document.activeElement?.closest(".pv-gitlog")), "GT1 ⌘9 puts the focus in the log");
  await page.keyboard.press(`${MOD}+9`);
  check(!(await shown()), "GT1 ⌘9 again (focus in it) leaves");
  // the palette's View: Git Log
  await page.evaluate(async () => (await import(/* @vite-ignore */ "/src/lib/commands.ts" as string)).listCommands().find((c: { id: string }) => c.id === "panel.git").run());
  check(await shown(), "GT1 View: Git Log opens the workspace");

  // openGitWorkspace({ commit }) for blame's Show commit
  await page.evaluate(async (sha) => (await import(/* @vite-ignore */ "/src/lib/gitWorkspace.ts" as string)).openGitWorkspace({ commit: sha }), fx.shas.D!);
  await page.waitForFunction((sha) => (window as any).__pvGitLog.getState().selected[0] === sha, fx.shas.D!, { timeout: 10000 }).then(
    () => ok("openGitWorkspace({ commit }) selects that commit in the log"),
    () => fail("openGitWorkspace({ commit }) selects that commit in the log"),
  );
  await page.evaluate(async () => (await import(/* @vite-ignore */ "/src/lib/gitWorkspace.ts" as string)).openGitWorkspace({ commit: "feat/login" }));
  await page.waitForFunction((sha) => (window as any).__pvGitLog.getState().selected[0] === sha, fx.shas.D!, { timeout: 10000 }).then(
    () => ok("openGitWorkspace({ commit: a branch }) goes there through Go to"),
    () => fail("openGitWorkspace({ commit: a branch }) goes there through Go to"),
  );

  // ── GT3: Merge requests ──
  const tabs = page.getByRole("radiogroup", { name: "Git view" });
  await tabs.getByRole("radio", { name: /^Pull requests/ }).click();
  await mrRow(12).waitFor({ timeout: 10000 });
  check((await tabs.getByRole("radio", { name: /^Pull requests/ }).innerText()).includes("3"), "GT3 the tab counts the open requests (3)");
  const filters = page.getByRole("radiogroup", { name: "Which requests" });
  const fl = (await filters.innerText()).replace(/\s+/g, " ");
  check(/Mine 1/.test(fl) && /Review requested 1/.test(fl) && /All 3/.test(fl), `GT3 filters with counts (${fl})`);
  const r12 = (await mrRow(12).innerText()).replace(/\s+/g, " ");
  check(r12.includes("#12") && r12.includes("Search the list") && r12.includes("bob") && r12.includes("feat/search → main") && (await mrRow(12).locator('[data-ci="failed"]').count()) === 1 && (await mrRow(12).locator(".pv-mrs__comments").innerText()).includes("1"), `GT3 a row: number, title, author, branch → target, CI, comments (${r12})`);
  check((await mrRow(18).locator(".pv-mrs__draft").count()) === 1 && (await mrRow(18).locator('[data-ci="running"]').count()) === 1, "GT3 a draft's chip and a running CI");
  await filters.getByRole("radio", { name: /^Mine/ }).click();
  check((await page.locator(".pv-mrs__row").count()) === 1 && (await mrRow(15).count()) === 1, "GT3 Mine: Eve's own only");
  await filters.getByRole("radio", { name: /^Review requested/ }).click();
  check((await page.locator(".pv-mrs__row").count()) === 1 && (await mrRow(12).count()) === 1, "GT3 Review requested: the one Eve is asked to review");
  await filters.getByRole("radio", { name: /^All/ }).click();
  // the preview
  await mrRow(12).click();
  const preview = page.locator('.pv-mrs__preview[data-preview="12"]');
  await preview.locator(".pv-mrs__body").waitFor({ timeout: 10000 });
  check((await preview.locator("strong", { hasText: "search field" }).count()) === 1 && (await preview.locator("li").count()) >= 2, "GT3 the description is rendered as Markdown");
  check((await preview.locator(".pv-mrs__file").count()) === 2 && (await preview.locator('.pv-mrs__check [data-ci="failed"]').count()) === 1 && (await preview.locator(".pv-mrs__comment").count()) === 1, "GT3 files, CI checks and comments in the preview");
  await shot("git-workspace-mrs");
  // keyboard: ↓ picks the next
  await page.locator(".pv-mrs__list").focus();
  await page.keyboard.press("ArrowDown");
  check((await page.evaluate(() => (window as any).__pvMrs.getState().picked)) !== 12, "GT3 ↓ in the list picks the next request");
  await mrRow(12).click();

  // menus
  await mrRow(12).click({ button: "right" });
  let items = await menuItems();
  check(has(items, /^Open in Compare/) && has(items, /^Check out feat\/search…/) && has(items, /^Copy/) && has(items, /^Open in browser/) && has(items, /^Ask Claude to review/), `GT3 the row's menu (${items.join(" · ")})`);
  await mrRow(18).click({ button: "right" });
  items = await menuItems(false);
  check(has(items, /^Show preview/) && has(items, /^Check out branch…/), "GT3 another row's menu: Show preview, Check out (not here: disabled)");
  check((await page.getByRole("menuitem", { name: /^Check out branch/ }).getAttribute("aria-disabled")) === "true" || (await page.getByRole("menuitem", { name: /^Check out branch/ }).getAttribute("data-disabled")) !== null, "GT3 a branch that isn't here: Check out disabled");
  await page.keyboard.press("Escape");
  await preview.locator(".pv-mrs__phead").click({ button: "right", position: { x: 600, y: 10 } });
  items = await menuItems();
  check(has(items, /^Open in Compare/) && !has(items, /^Show preview/), "GT3 the preview's menu");
  await preview.locator(".pv-mrs__file").first().click({ button: "right" });
  items = await menuItems();
  check(has(items, /^Open in Compare at this file/) && has(items, /^Copy/), "GT3 a changed file's menu");
  await preview.locator(".pv-mrs__check").first().click({ button: "right" });
  items = await menuItems();
  check(has(items, /^Open in browser/) && has(items, /^Copy/), "GT3 a check's menu");
  await preview.locator(".pv-mrs__comment").first().click({ button: "right" });
  items = await menuItems();
  check(has(items, /^Ask Claude about this comment/), "GT3 a comment's menu");
  await page.locator(".pv-mrs__bar").click({ button: "right", position: { x: 380, y: 10 } });
  items = await menuItems();
  check(has(items, /^Refresh/) && has(items, /^Review requested/), "GT3 the list bar's menu");
  await tabs.getByRole("radio", { name: /^Log/ }).click({ button: "right" });
  items = await menuItems();
  check(has(items, /^Show Log/) && has(items, /^Leave Git/), "GT3 a workspace tab's menu");
  // copy the number from the row's menu
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: url });
  await mrRow(12).click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Copy/ }).hover();
  await page.getByRole("menuitem", { name: /^Number/ }).click();
  check((await page.evaluate(() => navigator.clipboard.readText())) === "#12", "GT3 Copy ▸ Number");

  // Open in Compare: the existing dialog, the request form
  await preview.getByRole("button", { name: /Open in Compare/ }).click();
  const dialog = page.getByRole("dialog").first();
  await dialog.waitFor({ timeout: 15000 });
  const last = scans.at(-1)?.diff;
  check(last?.request === "refs/pull/12/head" && last?.against === "merge-base", `GT3 Open in Compare sends the request form (${JSON.stringify(last)})`);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  check(await shown(), "GT3 closing Compare leaves you in the Git workspace");
  // Check out branch: the switch dialog (cancelled)
  await mrRow(15).click();
  await page.locator('.pv-mrs__preview[data-preview="15"]').getByRole("button", { name: /Check out branch/ }).click();
  const sw = page.getByRole("dialog").first();
  await sw.waitFor({ timeout: 5000 });
  check((await sw.innerText()).includes("fix/typo"), "GT3 Check out branch opens the switch dialog on its branch");
  await page.keyboard.press("Escape");
  await sw.waitFor({ state: "detached", timeout: 5000 }).catch(() => {});

  // openGitWorkspace({ request })
  await gitItem.click();
  await page.evaluate(async () => (await import(/* @vite-ignore */ "/src/lib/gitWorkspace.ts" as string)).openGitWorkspace({ request: 18 }));
  await page.locator('.pv-mrs__preview[data-preview="18"]').waitFor({ timeout: 10000 }).then(
    () => ok("openGitWorkspace({ request }) shows that request's preview"),
    () => fail("openGitWorkspace({ request }) shows that request's preview"),
  );
  check(await shown(), "openGitWorkspace enters the workspace");

  // gh fails: the list says why
  writeFileSync(fx.worldFile, JSON.stringify({ ...world, gh: "offline" }, null, 2));
  await page.locator(".pv-mrs__bar").getByRole("button", { name: "Refresh the list" }).click();
  await page.locator(".pv-mrs__state", { hasText: "Couldn't read the list" }).waitFor({ timeout: 10000 }).then(
    () => ok("GT3 a CLI failure says why, with Try again"),
    () => fail("GT3 a CLI failure says why, with Try again"),
  );
  writeFileSync(fx.worldFile, JSON.stringify(world, null, 2));
  await shot("git-workspace-mrs-error");
} catch (e) {
  fail(`unexpected: ${(e as Error).message}`);
  await shot("failure");
} finally {
  const real = errors.filter((e) => !/Failed to load resource/.test(e));
  check(real.length === 0, `no console errors${real.length ? `: ${real.join(" | ")}` : ""}`);
  await browser.close();
  if (failures) console.error(`${failures} failed${serverLog.includes("Error") ? `\n${serverLog.slice(-2000)}` : ""}`);
  else console.log("all passed");
  process.exit(process.exitCode ?? 0);
}
