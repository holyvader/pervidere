/**
 * Headless end-to-end test of debugging the dev server's code (Debug option C). It sets everything
 * up itself: a small Node server in a temp folder (`dev`: `node server.js`, which calls lib/users.js
 * per request), scanned, and the viewer's dev server on PORT (default 5395); all stopped at the end.
 * With real clicks and keys: a breakpoint in the Code view's gutter on lib/users.js, the Debug tab's
 * hint under it, "Start dev with debugger", a request that pauses in getUser (status, Scope), the
 * console evaluating in the paused frame, F10 stepping, F8 resuming (the request answers), the
 * server's console line with its badge, then "Restart without debugger" (requests no longer pause).
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/serverDebug.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { fixtureLogin, sessionFetch, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5395);
const appPort = Number(process.env.APP_PORT ?? 5394);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];

// ── Setup: the app, its scan, the viewer ─────────────────────────────────────────────────────────
const app = realpathSync(mkdtempSync(join(tmpdir(), "pervidere-server-debug-")));
const files: Record<string, string> = {
  "package.json": JSON.stringify({ name: "server-debug-app", private: true, type: "module", scripts: { dev: `PORT=${appPort} node server.js` } }),
  "package-lock.json": "{}",
  "lib/users.js": [
    'const USERS = [{ id: 1, name: "Ada" }];',
    "export function getUser(id) {",
    "  const found = USERS.find((u) => u.id === id);",
    '  console.log("getUser", id);',
    "  return found;",
    "}",
    "",
  ].join("\n"),
  "server.js": [
    'import { createServer } from "node:http";',
    'import { getUser } from "./lib/users.js";',
    "const port = Number(process.env.PORT);",
    "createServer((req, res) => {",
    "  const user = getUser(1);",
    "  res.end(`Hello ${user?.name}`);",
    "}).listen(port, () => console.log(`Local: http://localhost:${port}/`));",
    "",
  ].join("\n"),
};
for (const [f, text] of Object.entries(files)) {
  mkdirSync(join(app, f, ".."), { recursive: true });
  writeFileSync(join(app, f), text);
}
const snapshots = join(app, ".explorer/snapshots");
execFileSync("bun", ["run", "scan", app, "--out", snapshots, "--no-merge"], { cwd: repo, stdio: "ignore" });
const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env: { ...process.env, PERVIDERE_SNAPSHOTS: snapshots }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
const stop = () => {
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(app, { recursive: true, force: true });
};
process.on("exit", stop);
await signIn(server, app);

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page = await (await browser.newContext({ viewport: { width: 1500, height: 900 }, httpCredentials: fixtureLogin(url) })).newPage();
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
const fail = async (why: string): Promise<never> => {
  if (outDir) await page.screenshot({ path: join(outDir, "server-debug-fail.png") }).catch(() => {});
  console.error(`FAIL: ${why}`);
  // nothing left paused (the app's process goes with the viewer's)
  await sessionFetch(`${url}api/debug`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op: "resume", root: app }) }).catch(() => {});
  process.exit(1);
};
const step = (s: string) => console.log(`✓ ${s}`);
const statusText = () => page.locator(".pv-dbg__status").textContent();
/** The dev script runs (with the debugger, or not) and printed its address (no request: it would pause). */
const listening = async (debug: boolean) => {
  for (let i = 0; i < 100; i++) {
    const r = (await sessionFetch(`${url}api/scripts?path=${encodeURIComponent(app)}`).then((x) => x.json())) as { runs: { script: string; status: string; url: string | null; debug?: boolean }[] };
    if (r.runs.some((x) => x.script === "dev" && x.status === "running" && x.url && !!x.debug === debug)) return;
    await Bun.sleep(200);
  }
  await fail(`dev didn't start ${debug ? "with" : "without"} the debugger`);
};
const request = () => fetch(`http://localhost:${appPort}/`).then((r) => r.text(), (e) => `error ${e}`);

await page.goto(url);
await page.waitForFunction(() => (window as unknown as { __pv?: { getState(): { snapshot?: unknown } } }).__pv?.getState().snapshot, null, { timeout: 30_000 });

// ── A breakpoint on the server's code ────────────────────────────────────────────────────────────
type Dev = { __pv: { getState(): { setViewMode(v: string): void } }; __pvCode: { openCode(at: { file: string; line: number }): void } };
await page.evaluate(() => {
  const w = window as unknown as Dev;
  w.__pv.getState().setViewMode("code");
  w.__pvCode.openCode({ file: "lib/users.js", line: 1 });
});
await page.locator(".cm-pvBpGutter").waitFor({ timeout: 10_000 }).catch(() => fail("no breakpoint gutter in the Code view"));
const g = (await page.locator(".cm-pvBpGutter").boundingBox())!;
const n = (await page.locator(".cm-lineNumbers .cm-gutterElement", { hasText: /^3$/ }).boundingBox())!;
await page.mouse.click(g.x + g.width / 2, n.y + n.height / 2);
await page.locator('.cm-pvBp[data-kind="bp"]').waitFor({ timeout: 3000 }).catch(() => fail("no breakpoint mark after a click in the gutter"));
await page.keyboard.press("Control+j");
await page.getByRole("tab", { name: /^Debug/ }).first().click();
await page.locator(".pv-dbg__server").waitFor({ timeout: 5000 }).catch(() => fail("no server line in the Debug tab"));
step("breakpoint set on lib/users.js:3; the Debug tab offers to debug the server");

// ── Start dev with the debugger ──────────────────────────────────────────────────────────────────
await page.locator(".pv-dbg__server button", { hasText: /with debugger/ }).click();
await page.waitForFunction(() => /runs with the debugger/.test(document.querySelector(".pv-dbg__server")?.textContent ?? ""), null, { timeout: 20_000 }).catch(() => fail("the server line doesn't say dev runs with the debugger"));
if (!(await page.getByRole("tab", { name: /^Debug/ }).first().getAttribute("aria-selected"))?.includes("true")) await fail("starting dev took the Debug tab away");
await listening(true);
step("Start dev with debugger: the Debug tab stays, dev runs with the debugger");

// ── A request pauses in getUser ──────────────────────────────────────────────────────────────────
// (the request answers once resumed: not awaited now)
const answered = request();
await page.waitForFunction(() => /Server paused on a breakpoint in getUser \(users\.js:3\)/.test(document.querySelector(".pv-dbg__status")?.textContent ?? ""), null, { timeout: 15_000 }).catch(async () => fail(`no server pause shown (status: ${await statusText()})`));
await page.getByText(/^id$/).first().waitFor({ timeout: 3000 }).catch(() => fail("Scope doesn't show id"));
step("a request pauses: Server paused on a breakpoint in getUser (users.js:3), Scope shows id");

const prompt = page.locator(".pv-dbg__prompt");
await prompt.click();
await page.keyboard.type("id * 10");
await page.keyboard.press("Enter");
await page.waitForFunction(() => /› id \* 10\s*10/.test(document.querySelector(".pv-dbg__log")?.textContent ?? ""), null, { timeout: 5000 }).catch(() => fail("the console didn't evaluate id * 10 in the paused frame"));
step("the console evaluates in the server's paused frame");

await page.locator(".pv-dbg__toolbar").click({ position: { x: 300, y: 10 } });
await page.keyboard.press("F10");
await page.waitForFunction(() => /after a step in getUser \(users\.js:4\)/.test(document.querySelector(".pv-dbg__status")?.textContent ?? ""), null, { timeout: 5000 }).catch(async () => fail(`F10 didn't step to users.js:4 (status: ${await statusText()})`));
await page.keyboard.press("F8");
const body = await Promise.race([answered, Bun.sleep(8000).then(() => "timeout")]);
if (body !== "Hello Ada") await fail(`the request didn't answer after F8 (${body})`);
await page.waitForFunction(() => [...document.querySelectorAll(".pv-dbg__entry")].some((e) => e.querySelector(".pv-dbg__srvbadge") && /getUser\s*1/.test(e.textContent ?? "")), null, { timeout: 5000 }).catch(() => fail("no server console line with its badge"));
step("F10 steps, F8 resumes (the request answers); the server's console.log shows with its badge");

// ── Restart without the debugger ─────────────────────────────────────────────────────────────────
await page.locator(".pv-dbg__server button", { hasText: /without debugger/ }).click();
await page.waitForFunction(() => /with debugger/.test(document.querySelector(".pv-dbg__server button")?.textContent ?? ""), null, { timeout: 20_000 }).catch(() => fail("Restart without debugger didn't come back to the offer"));
await listening(false);
const plain = await Promise.race([request(), Bun.sleep(5000).then(() => "timeout")]);
if (plain !== "Hello Ada") await fail(`with the debugger off the request still waits (${plain})`);
step("Restart without debugger: requests don't pause");

if (errors.length) await fail(`page errors: ${errors.join("; ")}`);
await browser.close();
console.log("server debug e2e passed");
process.exit(0);
