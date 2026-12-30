/**
 * Headless end-to-end test of scripts that ask (IDE-76). It sets everything up itself: a project whose
 * `init` asks as inquirer does (scanner/test/fixtures/prompt), and the viewer's dev server on PORT (default
 * 5397). With real clicks and keys: ▶ opens the script's screen with the keyboard in it, a name and a list
 * are answered, the log and back, its right-click menu, a script that only prints stays a log, one that
 * waits while another is shown says so; then the same questions in the Terminal tab.
 * APP=<folder> runs its `init` instead (a project with the real inquirer: the same two questions).
 * Run: bun packages/viewer/e2e/interactive.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { fixtureLogin, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5397);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];

const app = realpathSync(mkdtempSync(join(tmpdir(), "pervidere-interactive-")));
if (process.env.APP) cpSync(process.env.APP, app, { recursive: true });
else {
  cpSync(join(repo, "packages/scanner/test/fixtures/prompt"), app, { recursive: true });
  writeFileSync(join(app, "package.json"), JSON.stringify({ name: "asks", private: true, type: "module", scripts: { hello: "echo hello there", init: "node ask.mjs" } }));
  writeFileSync(join(app, "package-lock.json"), "{}");
}
writeFileSync(join(app, "index.tsx"), "export const App = () => <p>hi</p>;\n");
const snapshots = mkdtempSync(join(tmpdir(), "pervidere-interactive-snap-"));
execFileSync("bun", ["run", "scan", app, "--out", snapshots, "--no-merge"], { cwd: repo, stdio: "ignore" });
const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env: { ...process.env, PERVIDERE_SNAPSHOTS: snapshots }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
process.on("exit", () => {
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  for (const d of [app, snapshots]) rmSync(d, { recursive: true, force: true });
});
await signIn(server, app);

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page = await (await browser.newContext({ viewport: { width: 1400, height: 860 }, deviceScaleFactor: 2, httpCredentials: fixtureLogin(url) })).newPage();
page.setDefaultTimeout(10_000);
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
const shot = (name: string) => (outDir ? page.screenshot({ path: join(outDir, `${name}.png`) }) : undefined);
const fail = async (why: string): Promise<never> => {
  await shot("interactive-fail");
  console.error(`FAIL: ${why}`);
  process.exit(1);
};
const step = (s: string) => console.log(`✓ ${s}`);
const rows = page.locator(".pv-term .xterm-rows");
const reads = (text: string | RegExp, what: string) => rows.filter({ hasText: text }).waitFor({ timeout: 15_000 }).catch(() => fail(what));

await page.goto(url);
await page.waitForFunction(() => (window as unknown as { __pv?: { getState(): { snapshot?: unknown } } }).__pv?.getState().snapshot, null, { timeout: 30_000 });

// ── The Scripts tab ──────────────────────────────────────────────────────────────────────────────
await page.locator("footer, .pv-status").getByRole("button", { name: "Scripts", exact: true }).first().click();
await page.getByRole("button", { name: "Run hello", exact: true }).click();
await page.locator(".pv-log", { hasText: "hello there" }).waitFor({ timeout: 15_000 }).catch(() => fail("a script that prints must stay a log"));
step("a script that only prints shows its log");

await page.locator(".pv-scripts__row", { hasText: "init" }).hover();
await page.getByRole("button", { name: "Run init", exact: true }).click();
await reads("Project name?", "the question isn't on the script's screen");
await page.locator(".pv-logbar__asks").waitFor({ timeout: 5000 }).catch(() => fail("the toolbar doesn't say it waits"));
await page.locator('.pv-scripts__row[data-on] .pv-scripts__asks').waitFor({ timeout: 2000 }).catch(() => fail("the row doesn't say it asks"));
await page.waitForFunction(() => document.activeElement?.closest(".pv-term"), null, { timeout: 5000 }).catch(() => fail("the screen didn't take the keyboard"));
step("the question opens the script's screen, with the keyboard in it");
await page.keyboard.type("demo");
await page.keyboard.press("Enter");
await reads(/❯ ?react/, "the list isn't there after the name");
await page.keyboard.press("ArrowDown");
await reads(/❯ ?vue/, "the arrow didn't move in the list");
await shot("scripts-list");

// another script on screen: the waiting one still says so
await page.locator(".pv-scripts__pick", { hasText: "hello" }).click();
await page.locator(".pv-scripts__row", { hasText: "init" }).locator(".pv-scripts__asks").waitFor({ timeout: 5000 }).catch(() => fail("a waiting script in the back must say so"));
await page.locator(".pv-scripts__pick", { hasText: "init" }).click();
await reads(/❯ ?vue/, "the screen must be as it was left");
step("a waiting script says so while another is shown, and its screen is kept");

// a reload: the question is still there
await page.reload();
await page.locator("footer, .pv-status").getByRole("button", { name: "init" }).first().click({ timeout: 30_000 });
await reads(/❯ ?vue/, "the question is lost by a reload");
await page.locator(".pv-term__box").click();

await page.locator(".pv-term__box").click({ button: "right" });
await page.getByRole("menuitem", { name: "Show as a log" }).click();
await page.locator(".pv-log", { hasText: "Framework?" }).waitFor({ timeout: 5000 }).catch(() => fail("Show as a log doesn't show the log"));
if (((await page.locator(".pv-log").textContent()) ?? "").split("Framework?").length !== 2) await fail("the log has the question more than once");
await page.getByRole("button", { name: "Waiting for your answer", exact: true }).click();
await page.waitForFunction(() => document.activeElement?.closest(".pv-term"), null, { timeout: 5000 }).catch(() => fail("back on the screen, it has no keyboard"));
await page.keyboard.press("Enter");
await reads("made demo with vue", "the script didn't get the answer");
await page.locator(".pv-scripts", { hasText: "done ·" }).waitFor({ timeout: 5000 }).catch(() => fail("the run isn't done"));
await shot("scripts-done");
step("log and back, answered after a reload: the script got both answers");

// ── The Terminal tab ─────────────────────────────────────────────────────────────────────────────
await page.keyboard.press("Control+`");
await page.locator("[data-terminal]").first().waitFor({ timeout: 10_000 }).catch(() => fail("no shell in the Terminal tab"));
if ((await page.locator("[data-terminal]").count()) !== 1) await fail("a script's terminal must not be a tab here");
await page.waitForFunction(() => document.activeElement?.closest(".pv-term"), null, { timeout: 5000 });
await page.waitForTimeout(800);
await page.keyboard.type("npm run init\n");
await reads("Project name?", "no question in the Terminal");
await page.keyboard.type("shell");
await page.keyboard.press("Enter");
await reads(/❯ ?react/, "no list in the Terminal");
await page.keyboard.press("ArrowDown");
await reads(/❯ ?vue/, "the arrow didn't move in the Terminal");
await shot("terminal-list");
await page.keyboard.press("Enter");
await reads("made shell with vue", "the Terminal's script didn't get the answer");
step("the same questions are answered in the Terminal tab");

if (errors.length) await fail(`page errors: ${errors.join("; ")}`);
await browser.close();
process.exit(0);
