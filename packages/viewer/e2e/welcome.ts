/**
 * The Welcome tab and the Diagram's empty start, end to end, in Chromium against the Vite dev server
 * on PORT (default 5617), on a git copy of the next-app fixture that installs and starts for real
 * (its dependencies are folders, its dev script a tiny server: no network). Steps: a project known
 * from before opens without Welcome and with the Diagram closed; New worktree… opens it on Welcome;
 * the right-click menus (tab, page, step, file: mouse and ⇧F10); Do all three; a file takes its
 * place and the tab brings it back; close, Help: Welcome, Settings › Welcome; What's new (its row, menus,
 * Help, after an update); then the Diagram: empty with
 * its hints, Add elements… from the button and from right-click, and empty again after a reload.
 * Stops the server it started (its process group). KEEP=1 leaves server and folder.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun run e2e:welcome [outDir]   (in packages/viewer)
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Locator, type Page } from "playwright-core";
import { fixtureLogin, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5617);
const devPort = port + 100;
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-welcome-e2e-")));
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: gitEnv, stdio: "ignore" });
const app = join(tmp, "web-app");
cpSync(join(repo, "packages/fixtures/next-app"), app, { recursive: true });
const deps = { tiny: "file:./vendor/tiny", next: "file:./vendor/next" };
for (const name of Object.keys(deps)) {
  mkdirSync(join(app, "vendor", name), { recursive: true });
  writeFileSync(join(app, "vendor", name, "package.json"), JSON.stringify({ name, version: "15.1.0" }));
}
writeFileSync(join(app, "package.json"), JSON.stringify({ name: "web-app", version: "3.0.0", scripts: { dev: "node dev-server.cjs" }, dependencies: deps }));
const locked = Object.keys(deps).flatMap((n) => [[`vendor/${n}`, { version: "15.1.0" }], [`node_modules/${n}`, { resolved: `vendor/${n}`, link: true }]]);
writeFileSync(join(app, "package-lock.json"), JSON.stringify({ name: "web-app", version: "3.0.0", lockfileVersion: 3, requires: true, packages: { "": { name: "web-app", version: "3.0.0", dependencies: deps }, ...Object.fromEntries(locked) } }));
writeFileSync(join(app, "dev-server.cjs"), `require("http").createServer((q, r) => (r.setHeader("content-type", "text/html"), r.end("<h1>web-app</h1>"))).listen(${devPort}, () => console.log("ready on http://localhost:${devPort}/"));\n`);
writeFileSync(join(app, "README.md"), "# web-app\n\nThe shop.\n");
writeFileSync(join(app, ".gitignore"), "node_modules\n.env.local\n");
writeFileSync(join(app, ".env.local"), "API_KEY=secret\n");
git(app, "init", "-q", "-b", "main");
git(app, "add", ".");
git(app, "commit", "-qm", "first");
const snapshots = join(tmp, "snapshots");
mkdirSync(snapshots, { recursive: true });
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), app, "--no-types", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
  cwd: repo,
  env: { ...gitEnv, HOME: tmp, PERVIDERE_SNAPSHOTS: snapshots, PERVIDERE_FAKE_AGENT: "1" },
  detached: true,
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout!.on("data", (d) => (serverLog += d));
server.stderr!.on("data", (d) => (serverLog += d));
process.on("exit", () => {
  if (keep) return console.log(`(KEEP=1: server pid ${server.pid} on ${url}, folder ${tmp})`);
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(tmp, { recursive: true, force: true });
});
await signIn(server, app);

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page: Page = await browser.newPage({ viewport: { width: 1500, height: 950 }, deviceScaleFactor: 2, httpCredentials: fixtureLogin(url) });
page.setDefaultTimeout(6000);
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
let failed = 0;
const check = (cond: boolean, what: string, got?: unknown) => {
  if (cond) return console.log(`✓ ${what}`);
  failed++;
  console.error(`✖ ${what}${got === undefined ? "" : `: ${JSON.stringify(got)}`}`);
};
const shot = async (name: string) => {
  if (!outDir) return;
  mkdirSync(outDir, { recursive: true });
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(outDir, `${name}.png`) });
};
const menu = page.locator("[role=menu]").last();
async function menuOf(target: Locator, how: "mouse" | "keyboard" = "mouse", at?: { x: number; y: number }): Promise<string[]> {
  if (how === "mouse") await target.click({ button: "right", position: at });
  else {
    await target.focus();
    await page.keyboard.press("Shift+F10");
  }
  await menu.waitFor({ state: "visible", timeout: 3000 });
  return (await menu.locator("[role=menuitem]").allInnerTexts()).map((t) => t.trim().split("\n")[0]!.trim());
}
const closeMenu = async () => {
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden", timeout: 3000 }).catch(() => {});
};
const has = (got: string[], ...want: string[]) => want.every((w) => got.includes(w));
const welcome = page.locator(".pv-welcome");
const tab = page.locator("[data-welcome-tab]");
const step = (id: string) => page.locator(`[data-step="${id}"]`);
const palette = async (text: string) => {
  await page.keyboard.press("Control+Shift+P");
  await page.keyboard.type(text);
  await page.waitForTimeout(250);
  await page.keyboard.press("Enter");
};

try {
  await page.goto(url);
  await page.getByRole("tab", { name: /^Explorer/ }).waitFor({ timeout: 20000 });
  await page.waitForTimeout(1200);
  check(!(await tab.isVisible()), "a project known from before opens without Welcome");
  check(!(await page.locator(".react-flow").isVisible()), "the Diagram is closed at the start");
  await shot("1-start");

  // ── a new worktree ───────────────────────────────────────────────────────────────────────────
  await palette("Help: Welcome");
  await welcome.waitFor({ timeout: 5000 });
  await welcome.getByText("Read first").waitFor({ timeout: 5000 }).catch(() => {});
  check((await welcome.innerText()).includes("Read first"), "Help: Welcome opens it for the main checkout, with what to read first");
  await shot("2-main-checkout");
  await welcome.getByRole("button", { name: /^New worktree/ }).click();
  await page.locator("[data-worktree-branch]").fill("fix-login");
  await page.locator("[data-worktree-ok]").click();
  // a new worktree is a folder of its own: nothing runs in it before it is trusted
  await page.getByRole("dialog").getByRole("button", { name: "Trust project" }).click();
  await page.getByRole("button", { name: "Restricted", exact: true }).waitFor({ state: "detached", timeout: 10000 });
  await page.locator(".pv-welcome h1", { hasText: "fix-login" }).waitFor({ timeout: 30000 });
  await step("install").waitFor({ timeout: 10000 });
  const text = await welcome.innerText();
  check(text.includes("New worktree of web-app"), "the new worktree opens on Welcome", text.slice(0, 200));
  check(text.includes("no node_modules here yet") && text.includes("The main checkout has it, this worktree does not") && text.includes("then opens the Live preview"), "its three steps say what is missing", text);
  const wt = await page.evaluate(() => (window as unknown as { __pv: { getState: () => { snapshot: { rootDir: string } } } }).__pv.getState().snapshot.rootDir);
  check(!existsSync(join(wt, "node_modules")) && !existsSync(join(wt, ".env.local")), "nothing ran by itself");
  await shot("3-worktree");

  // ── right-click ──────────────────────────────────────────────────────────────────────────────
  let m = await menuOf(tab);
  check(has(m, "Check again what is missing", "Open this tab", "Close", "Close others", "Close all"), "the tab's menu", m);
  await shot("4-tab-menu");
  await closeMenu();
  m = await menuOf(welcome, "mouse", { x: 20, y: 20 });
  check(has(m, "Check again what is missing", "Welcome settings…"), "the page's menu", m);
  await closeMenu();
  m = await menuOf(step("install"));
  check(has(m, "Install", "Run in the Terminal", "Skip this step", "Copy the command"), "a step's menu", m);
  await closeMenu();
  m = await menuOf(step("dev"));
  check(has(m, "Start", "Run in the Terminal"), "the dev server's menu", m);
  await closeMenu();
  const readme = welcome.getByRole("button", { name: /^README\.md/ });
  m = await menuOf(readme, "keyboard");
  check(has(m, "Open", "Open to the side", "Copy"), "a file's menu from the keyboard (⇧F10)", m);
  await closeMenu();
  m = await menuOf(step("env"));
  await menu.getByRole("menuitem", { name: "Skip this step" }).click();
  check((await step("env").getAttribute("data-state")) === "skipped", "a step can be skipped");
  await menuOf(step("env"));
  await menu.getByRole("menuitem", { name: "Don't skip this step" }).click();

  // ── the steps ────────────────────────────────────────────────────────────────────────────────
  await welcome.getByRole("button", { name: "Do all three" }).click();
  for (const id of ["install", "env", "dev"]) await page.locator(`[data-step="${id}"][data-state="done"]`).waitFor({ timeout: 60000 });
  check(existsSync(join(wt, "node_modules/tiny")) && readFileSync(join(wt, ".env.local"), "utf8") === "API_KEY=secret\n", "Do all three installed, copied .env.local and started the dev server");
  const done = await welcome.innerText();
  check(/Installed in \d+ s/.test(done) && done.includes("Copied from the main checkout") && done.includes(`Running at localhost:${devPort}`), "each says how it went", done);
  await page.waitForTimeout(1500);
  check(await page.evaluate(() => (window as unknown as { __pv: { getState: () => { panels: { preview: boolean } } } }).__pv.getState().panels.preview), "the Live preview opened");
  await shot("5-done");

  // ── beside files ─────────────────────────────────────────────────────────────────────────────
  await readme.click();
  await page.getByRole("tab", { name: /README\.md/ }).waitFor({ timeout: 5000 });
  check(!(await welcome.isVisible()) && (await tab.isVisible()), "a file takes its place; its tab stays");
  await tab.getByRole("button", { name: "Welcome", exact: true }).click();
  check(await welcome.isVisible(), "its tab brings it back");
  await page.getByRole("tab", { name: /README\.md/ }).locator(".pv-rtree__tab-open").click();
  check(!(await welcome.isVisible()), "the same file's tab again");
  await page.getByRole("button", { name: "Close README.md" }).click();
  check(await welcome.isVisible(), "the last file closed: Welcome shows");
  await page.reload();
  await welcome.waitFor({ timeout: 20000 });
  check(true, "still open after a reload");
  await tab.getByRole("button", { name: "Close Welcome" }).click();
  check(!(await tab.isVisible()), "closed");
  await page.reload();
  await page.getByRole("tab", { name: /^Explorer/ }).waitFor({ timeout: 20000 });
  await page.waitForTimeout(1200);
  check(!(await tab.isVisible()), "and it stays closed: the worktree is known now");

  // ── the setting ──────────────────────────────────────────────────────────────────────────────
  await page.keyboard.press("Control+,");
  const settings = page.getByRole("dialog");
  await settings.getByRole("button", { name: "Welcome", exact: true }).first().click();
  const afterUpdates = settings.locator('[data-setting="welcome-update"]');
  await afterUpdates.waitFor({ timeout: 5000 });
  m = await menuOf(afterUpdates);
  check(has(m, "Show What's new", "Reset to default", "Copy setting name"), "the setting's menu", m);
  await closeMenu();
  await shot("6-setting");
  await settings.getByRole("switch", { name: "Every time a project opens" }).or(settings.getByRole("checkbox", { name: "Every time a project opens" })).first().press("Space");
  await settings.locator('[data-setting="welcome-now"]').getByRole("button", { name: "Show now" }).click();
  await welcome.waitFor({ timeout: 5000 });
  const footer = welcome.locator("[data-welcome-opens]");
  check((await footer.innerText()).includes("Every time, after updates"), "Settings: Show now, and the footer says what was switched on", await footer.innerText());
  await footer.click();
  await menu.getByRole("menuitem", { name: "Every time a project opens" }).click();
  check((await footer.innerText()).includes("For new checkouts, after updates"), "the footer's menu switches it off again", await footer.innerText());

  // ── What's new ───────────────────────────────────────────────────────────────────────────────
  await welcome.getByRole("button", { name: /^What's new in Pervidere/ }).click();
  const news = page.locator('[data-testid="whats-new"]');
  const change = news.locator("[data-whats-new-row] button").first();
  await change.waitFor({ timeout: 5000 });
  check((await welcome.locator("h1").innerText()) === "What's new in Pervidere", "its row under Look around shows What's new");
  m = await menuOf(change);
  check(has(m, "Show details", "Copy", "Ask Claude about this change"), "a change's menu", m);
  await closeMenu();
  m = await menuOf(news.getByRole("heading", { name: "Changes" }), "mouse");
  check(has(m, "Expand all", "Show commits instead", "Copy all entries", "Welcome settings…", "Don't open after updates"), "the section's menu", m);
  await closeMenu();
  m = await menuOf(change, "keyboard");
  check(has(m, "Show details"), "a change's menu from the keyboard (⇧F10)", m);
  await closeMenu();
  await tab.getByRole("button", { name: "Close Welcome" }).click();
  await palette("Help: Welcome");
  await welcome.waitFor({ timeout: 5000 });
  check((await news.count()) === 0, "closed and opened again: What's new is one row");
  await tab.getByRole("button", { name: "Close Welcome" }).click();
  await palette("Help: What's New");
  await news.waitFor({ timeout: 5000 });
  check(true, "Help: What's New opens it");
  await tab.getByRole("button", { name: "Close Welcome" }).click();

  // the app was updated since the last start: a browser that isn't a test's, with an older version last seen
  const updated = async (open: () => Promise<unknown>, shotName: string) => {
    await page.evaluate(() => sessionStorage.setItem("pv-e2e-updated", "1"));
    await open();
    await news.waitFor({ timeout: 20000 });
    await welcome.getByText("Checking what is missing…").waitFor({ state: "hidden", timeout: 10000 });
    await page.waitForTimeout(800);
    await shot(shotName);
  };
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("pv-e2e-updated")) return;
    sessionStorage.removeItem("pv-e2e-updated");
    Object.defineProperty(navigator, "webdriver", { get: () => false });
    localStorage.setItem("pervidere.lastSeenVersion", JSON.stringify("0.8.21"));
  });
  await updated(() => page.reload(), "11-updated");
  const after = await welcome.innerText();
  check(after.includes("Pervidere was updated") && after.includes("0.8.21 to") && (await news.locator("[data-whats-new-row]").count()) === 5, "after an update Welcome opens with What's new", after.slice(0, 300));
  check((await news.locator("[data-whats-new-row] button").first().getAttribute("aria-expanded")) === "true", "its first change is unfolded");
  await news.getByRole("button", { name: /^Show all \d+/ }).click();
  check((await news.locator("[data-whats-new-row]").count()) > 5, "Show all");
  await welcome.getByRole("button", { name: /^Welcome for/ }).click();
  await step("install").waitFor({ timeout: 10000 }).catch(() => {});
  check((await news.count()) === 0 && (await step("install").count()) === 1, "Welcome for the project: its own page");
  await page.reload();
  await page.getByRole("tab", { name: /^Explorer/ }).waitFor({ timeout: 20000 });
  await page.waitForTimeout(1200);
  check((await news.count()) === 0, "once per version");
  if (await tab.isVisible()) await tab.getByRole("button", { name: "Close Welcome" }).click();

  // the same in a checkout that is new
  await page.evaluate(() => localStorage.setItem("pervidere.knownCheckouts", "[]"));
  await updated(() => page.reload(), "12-updated-new-checkout");
  const both = await welcome.innerText();
  check(both.includes("Get it running") && both.indexOf("What's new in Pervidere") > both.indexOf("Get it running") && (await news.locator("[data-whats-new-row]").count()) === 3, "a new checkout keeps its setup first, three changes under it", both.slice(0, 400));
  await tab.getByRole("button", { name: "Close Welcome" }).click();

  // no project open
  const pv = (fn: string) => page.evaluate(fn);
  await pv("window.__pvSnap = __pv.getState().snapshot; __pv.setState({ snapshot: undefined })");
  await page.locator("[data-no-project]").waitFor({ timeout: 5000 });
  check((await news.count()) === 0, "no project open: nothing new to read");
  // the palette needs a project; the desktop app's Help menu runs this
  await pv("import('/src/lib/welcome.ts').then((m) => m.openWhatsNew())");
  await news.waitFor({ timeout: 5000 });
  m = await menuOf(news.getByRole("heading", { name: "What's new in Pervidere" }));
  check(has(m, "Expand all", "Welcome settings…"), "Help: What's New on the page with no project, and its menu", m);
  await closeMenu();
  await shot("13-no-project");
  await news.getByRole("button", { name: "Hide" }).click();
  check((await news.count()) === 0, "Hide");
  await pv("__pv.setState({ snapshot: window.__pvSnap })");
  await page.waitForTimeout(500);

  // ── the Diagram ──────────────────────────────────────────────────────────────────────────────
  await page.evaluate(() => (window as unknown as { __pv: { getState: () => { setPanel: (p: string, on: boolean) => void } } }).__pv.getState().setPanel("preview", false));
  await page.keyboard.press("Control+4");
  const flow = page.locator(".react-flow");
  await flow.waitFor({ timeout: 10000 });
  const cards = () => page.locator(".react-flow__node").count();
  check((await cards()) === 0, "the Diagram opens empty");
  await shot("7-diagram-empty");
  await page.locator(".pv-watermark").getByRole("button", { name: /Add elements/ }).click();
  const add = page.locator(".pv-add");
  await add.waitFor({ timeout: 5000 });
  await add.getByRole("textbox").or(add.getByRole("searchbox")).first().fill("page");
  await page.waitForTimeout(400);
  const row = add.getByRole("treeitem").filter({ hasText: /page/i }).last();
  await row.click();
  m = await menuOf(row);
  check(has(m, "Untick"), "a row's menu in Add elements", m);
  await closeMenu();
  check(await add.isVisible(), "Escape closed the menu, not Add elements");
  await shot("8-add-elements");
  await add.getByRole("button", { name: /^Add \d+/ }).click();
  for (let i = 0; i < 40 && !(await cards()); i++) await page.waitForTimeout(200);
  await page.waitForTimeout(400);
  const added = await cards();
  check(added > 0, "Add elements puts them on the diagram", added);
  await shot("9-added");
  await page.reload();
  await page.getByRole("tab", { name: /^Explorer/ }).waitFor({ timeout: 20000 });
  await page.waitForTimeout(1200);
  await page.keyboard.press("Control+4");
  await flow.waitFor({ timeout: 10000 });
  check((await cards()) === 0, "empty again after a reload");
  m = await menuOf(page.locator(".react-flow__pane"), "mouse", { x: 60, y: 60 });
  check(has(m, "Bring back last diagram", "Add elements…"), "the empty Diagram's menu", m);
  await shot("10-diagram-menu");
  await menu.getByRole("menuitem", { name: /Bring back last diagram/ }).click();
  await page.waitForTimeout(800);
  check((await cards()) === added, "Bring back last diagram", await cards());
  check(errors.length === 0, "no page errors", errors);
} catch (e) {
  failed++;
  console.error(`✖ stopped: ${(e as Error).message}`);
  await shot("failed");
  if (process.env.DEBUG) console.error(serverLog.slice(-3000));
} finally {
  await browser.close();
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
