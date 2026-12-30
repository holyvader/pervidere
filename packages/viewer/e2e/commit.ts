/**
 * The Changes panel's Commit dialog end to end: a copy of packages/fixtures/react-app in a temp folder
 * as a git repo with a bare "origin" beside it (pushes stay on disk), three changed files, scanned,
 * and a dev server on PORT (default 5247) with PERVIDERE_FAKE_AGENT=1 (Write with Claude answers without
 * Claude). Right-clicks every place of the dialog (CLAUDE.md), writes the message with the fake,
 * unticks one file, Commit and push → the dialog closes, a notice says so, origin has the commit and
 * the unticked file is still changed; then Commit (no push) of the rest. Fails on any console error.
 * KEEP=1 leaves the server and the folder.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/commit.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { fixtureLogin, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5247);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";
const ENV = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Eve", GIT_AUTHOR_EMAIL: "eve@example.com", GIT_COMMITTER_NAME: "Eve", GIT_COMMITTER_EMAIL: "eve@example.com" };

// ── Setup: the project, its origin, its scan, the server ─────────────────────────────────────────
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-commit-e2e-")));
const root = join(tmp, "app");
const origin = join(tmp, "origin.git");
cpSync(join(repo, "packages/fixtures/react-app"), root, { recursive: true, filter: (p) => !/node_modules|\.explorer/.test(p) });
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "init.defaultBranch=main", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", env: { ...process.env, ...ENV } }).trim();
git(tmp, "init", "-q", "--bare", origin);
git(root, "init", "-q");
git(root, "add", "-A");
git(root, "commit", "-q", "-m", "init");
git(root, "remote", "add", "origin", origin);
const files = git(root, "ls-files").split("\n").filter((f) => /\.(tsx?|jsx?)$/.test(f));
const [f1, f2] = files;
for (const f of [f1!, f2!]) writeFileSync(join(root, f), `${readFileSync(join(root, f), "utf8")}\n// changed for the commit e2e\n`);
mkdirSync(join(root, "src"), { recursive: true });
writeFileSync(join(root, "src", "commitE2e.ts"), "export const fresh = 1;\n");
const snapshots = join(tmp, "snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), root, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
  cwd: repo,
  env: { ...process.env, ...ENV, PERVIDERE_FAKE_AGENT: "1", PERVIDERE_SNAPSHOTS: snapshots },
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
await signIn(server, root);

// ── The browser ──────────────────────────────────────────────────────────────────────────────────
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page: Page = await browser.newPage({ viewport: { width: 1500, height: 920 }, deviceScaleFactor: outDir ? 2 : 1, httpCredentials: fixtureLogin(url) });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
const ok = (msg: string) => console.log(`✓ ${msg}`);
const fail = (msg: string) => {
  console.error(`✖ ${msg}`);
  process.exitCode = 1;
};
const check = (cond: boolean, msg: string) => (cond ? ok(msg) : fail(msg));
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));
const store = <T,>(read: string) => page.evaluate((r) => new Function("s", `return ${r}`)((window as any).__pv.getState()), read) as Promise<T>;
const menuItems = async (close = true) => {
  await page.getByRole("menu").first().waitFor({ timeout: 3000 });
  const items = (await page.getByRole("menuitem").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
  if (close) {
    await page.keyboard.press("Escape");
    // the menu fades out: the next right-click must not read this one
    await page.waitForFunction(() => !document.querySelector('[role="menu"]'), null, { timeout: 3000 });
  }
  return items;
};
const has = (items: string[], re: RegExp) => items.some((t) => re.test(t));
const dialog = page.locator("[data-commit-dialog]");
/** A right-click's menu is inside the dialog (rendered in it), not the panel's behind it. */
const menuInDialog = () => page.locator('[role="dialog"] [role="menu"]').count();

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 30000 });
  check((await store<string>("s.snapshot?.rootDir")) === root, "the fixture project is open");
  await page.evaluate(() => (window as any).__pv.getState().setTreeView("diff"));
  const commitBtn = page.locator('[data-action="scm-commit"]');
  await commitBtn.waitFor({ timeout: 15000 });
  const more = page.locator('[data-action="scm-commit-more"]');
  /** Commit and push…, from the arrow beside Commit. */
  const openWithPush = async () => {
    await more.click();
    await page.getByRole("menuitem", { name: /^Commit.* and push…/ }).click();
  };
  check((await more.count()) === 1 && (await page.locator(".pv-scm__showall").innerText()).trim() === "All changes", "LOOK-R20 one line of buttons: Commit with its arrow, All changes");
  const order = await page.evaluate(() => [".pv-scm__against", ".pv-scm__acts-row", ".pv-scm__bar", ".pv-scm__group"].map((s) => document.querySelector(s)!.getBoundingClientRect().top));
  check(order.every((y, i) => !i || y > order[i - 1]!), "LOOK-R20 the buttons are above the changed files");
  check(await page.locator(".pv-scm__commit, .pv-scm__showall").evaluateAll((els) => els.every((e) => /bevel|superellipse\(0\)/.test(getComputedStyle(e).getPropertyValue("corner-shape")))), "the buttons have the app's cut corners");
  check((await page.locator(".pv-scm__n").innerText()) === "3", "the count is beside the panel's title");
  // one Revert, named after what it puts back
  const revert = page.locator('[data-action="scm-revert"]');
  check((await revert.innerText()).trim() === "Revert all", "with nothing ticked: Revert all");
  await page.locator(".pv-scm__row-check").first().check();
  check((await revert.innerText()).trim() === "Revert 1 file" && (await commitBtn.innerText()).trim() === "Commit 1 file", "ticked: Revert 1 file, Commit 1 file");
  await revert.click();
  check((await revert.innerText()).trim() === "Revert 1 file?", "Revert asks first");
  await page.locator(".pv-scm__row-check").first().uncheck();
  check((await revert.innerText()).trim() === "Revert all", "other files ticked: it no longer asks");
  await page.locator(".pv-scm__against-label").click({ button: "right" });
  const panel = await menuItems();
  check(has(panel, /^Show all changes/) && has(panel, /^Commit and push…/) && has(panel, /^Run tests for my changes/) && has(panel, /^Refresh/), `the panel's own menu (${panel.join(" · ")})`);
  await shot("1-changes-panel");

  // right-click on the buttons' row
  await commitBtn.click({ button: "right" });
  const btnMenu = await menuItems();
  check(has(btnMenu, /^Commit…/) && has(btnMenu, /^Commit and push…/) && has(btnMenu, /^Show all changes/), `the buttons' row has a menu (${btnMenu.join(" · ")})`);

  // ── open from Commit and push: that button is the main one ──
  await openWithPush();
  await dialog.waitFor({ timeout: 5000 });
  await page.locator("[data-commit-file]").first().waitFor({ timeout: 10000 });
  const rows = await page.locator("[data-commit-file]").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.commitFile));
  check(rows.length === 3 && rows.includes("src/commitE2e.ts"), `the dialog lists the 3 changed files (${rows.join(", ")})`);
  check((await page.getByText("All files").count()) === 0, 'no "All files" switch');
  check((await page.locator('[data-action="commit-push"]').getAttribute("class"))!.length > 0, "Commit and push button there");
  check(await page.locator(".pv-allch__file[data-path]").first().isVisible(), "the picked file's diff shows beside the list");
  const status = await page.locator("[data-commit-status]").innerText();
  check(/Write a commit message/.test(status), `with no message, the status says what's missing (${status})`);
  check(await page.locator('[data-action="commit"]').isDisabled(), "buttons are off until there's a message");
  await shot("2-dialog-open");

  // ── right-click every place: file row, folder, list bar, form, diff, empty area ──
  await page.locator(`[data-commit-file="${rows[0]}"]`).click({ button: "right" });
  check((await menuInDialog()) === 1, "a file row's menu opens inside the dialog");
  const fileMenu = await menuItems();
  check(has(fileMenu, /^Show diff/) && has(fileMenu, /^Untick/) && has(fileMenu, /^Tick only this file/) && has(fileMenu, /^Copy/), `file row menu (${fileMenu.join(" · ")})`);
  await page.locator(".pv-commit .pv-allch__folder").first().click({ button: "right" });
  const folderMenu = await menuItems();
  check(has(folderMenu, /^Tick these/) && has(folderMenu, /^Copy paths/), `folder menu (${folderMenu.join(" · ")})`);
  await page.locator(".pv-commit__bar").click({ button: "right", position: { x: 200, y: 10 } });
  const barMenu = await menuItems();
  check(has(barMenu, /^Tick these 3/), `the list bar's menu (${barMenu.join(" · ")})`);
  check(has(barMenu, /^Show as flat list/) && has(barMenu, /^Collapse all/), "…with Tree / Flat and Collapse all");
  // the one dialog frame, the footer, Tree / Flat, a folder that folds, the files' colours
  const head = await page.locator("[data-dialog-head]").first().evaluate((h) => ({ h: h.getBoundingClientRect().height, line: parseFloat(getComputedStyle(h).borderBottomWidth), beside: Math.abs(h.children[0]!.getBoundingClientRect().top - h.children[1]!.getBoundingClientRect().top) < 12 }));
  check(head.h >= 50 && head.h <= 56 && head.line === 1 && head.beside, `LOOK-R36 the title and what it's about on one line, a line under them (${JSON.stringify(head)})`);
  const last = await page.locator(".pv-commit__foot button").last().getAttribute("data-action");
  check(last === "commit-push" && (await page.locator(".pv-commit__form button[data-action='commit']").count()) === 0, "LOOK-R36 the footer ends with the main button, apart from the form");
  const colours = await page.locator("[data-commit-file] .pv-tree__name").evaluateAll((els) => new Set(els.map((e) => getComputedStyle(e).color)).size);
  check(colours >= 2, `the files keep their colours (${colours})`);
  const folderRow = page.locator(".pv-commit .pv-allch__folder").first();
  await folderRow.click();
  check((await page.locator("[data-commit-file]").count()) < 3 && (await folderRow.getAttribute("aria-expanded")) === "false", "a folder folds");
  await folderRow.click();
  await page.locator(".pv-commit__switch").getByText("Flat", { exact: true }).click();
  check((await page.locator(".pv-commit .pv-allch__folder").count()) === 0 && (await page.locator("[data-commit-file]").count()) === 3, "Flat: every file in one list");
  await shot("2b-flat");
  await page.locator(".pv-commit__switch").getByText("Tree", { exact: true }).click();
  await page.locator(".pv-commit__msg-head").click({ button: "right", position: { x: 60, y: 8 } });
  const formMenu = await menuItems();
  check(has(formMenu, /^Commit/) && has(formMenu, /^Commit and push/) && has(formMenu, /^Write the message with Claude/) && has(formMenu, /git hooks/) && has(formMenu, /^Close/), `the window's menu (${formMenu.join(" · ")})`);
  await page.locator(".pv-commit__diff tr[data-type]").first().click({ button: "right" });
  const diffMenu = await menuItems();
  check(has(diffMenu, /^Copy line/), `a diff line's menu (${diffMenu.join(" · ")})`);
  // keyboard: ⇧F10 on a focused row
  await page.locator(`[data-commit-file="${rows[1]}"]`).focus();
  await page.keyboard.press("Shift+F10");
  const keyMenu = await menuItems();
  check(has(keyMenu, /^Show diff/), "⇧F10 opens a focused row's menu");

  // ── Write with Claude (the fake agent) ──
  await page.locator('[data-action="commit-generate"]').click();
  await page.waitForFunction(() => ((document.querySelector("[data-commit-message]") as HTMLTextAreaElement)?.value ?? "").startsWith("Update "), null, { timeout: 10000 });
  const msg = await page.locator("[data-commit-message]").inputValue();
  check(/^Update /.test(msg) && msg.includes("src/commitE2e.ts"), `Claude's message fills the box (${msg.split("\n")[0]})`);
  await page.locator("[data-commit-message]").fill("Commit e2e: two files\n\nWritten by the e2e.");

  // untick the second changed file (it stays changed)
  const untick = rows.find((r) => r !== "src/commitE2e.ts")!;
  await page.locator(".pv-commit__row", { has: page.locator(`[data-commit-file="${untick}"]`) }).locator("input[type=checkbox]").uncheck();
  check((await page.locator('[data-action="commit"]').innerText()).includes("2 files"), "Commit says how many files are ticked");
  await shot("3-ready");

  // ── Commit and push ──
  await page.locator('[data-action="commit-push"]').click();
  await dialog.waitFor({ state: "detached", timeout: 30000 });
  ok("the dialog closes when it's done");
  const notice = await store<string>("s.notice ?? ''");
  check(/^Committed [0-9a-f]{7} “Commit e2e: two files” \(2 files\) and pushed to origin\/main/.test(notice), `the notice says it's done (${notice})`);
  await shot("4-done-notice");
  check(git(origin, "log", "-1", "--format=%s", "main") === "Commit e2e: two files", "origin/main has the commit");
  check(git(root, "status", "--porcelain").split("\n").some((l) => l.endsWith(untick)), `the unticked ${untick} is still changed`);
  check(git(root, "show", "--name-only", "--format=", "HEAD").split("\n").length === 2, "the commit has exactly the 2 ticked files");

  // the poll sees HEAD move, and origin/main has the commit by now
  await page.waitForFunction((sha) => Object.values(localStorage).some((v) => v.includes(sha)), git(root, "rev-parse", "HEAD"), { timeout: 15000 }).catch(() => fail("the app should have seen HEAD move"));
  await page.waitForTimeout(1500);
  check((await page.getByText(/brought \d+ new commit/).count()) === 0, "IDE-130 your own pushed commit isn't announced as news from main");

  // ── Commit (no push) the rest, ⌘↵ in the message box ──
  await page.locator('[data-action="scm-commit"]').waitFor({ timeout: 10000 });
  await page.locator('[data-action="scm-commit"]').click();
  await dialog.waitFor({ timeout: 5000 });
  await page.locator("[data-commit-file]").first().waitFor({ timeout: 10000 });
  check((await page.locator("[data-commit-file]").count()) === 1, "the dialog now lists the 1 file left");
  await page.locator("[data-commit-message]").fill("The rest");
  await page.locator("[data-commit-message]").press("ControlOrMeta+Enter");
  await dialog.waitFor({ state: "detached", timeout: 30000 });
  check(git(root, "log", "-1", "--format=%s") === "The rest" && git(origin, "log", "-1", "--format=%s", "main") === "Commit e2e: two files", "⌘↵ commits without pushing");
  check(git(root, "status", "--porcelain", "--", ".", ":(exclude).explorer") === "", "nothing left to commit");

  check(errors.length === 0, `no console errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);
} catch (e) {
  fail(`crashed: ${(e as Error).stack ?? e}`);
  await shot("crash");
  console.error(serverLog.slice(-3000));
} finally {
  await browser.close();
}
process.exit(process.exitCode ?? 0);
