/**
 * A request that goes on into a backend written in Java, end to end, in Chromium against the Vite dev server
 * (PORT, default 5636): a small React app and a Spring server with a Spring Data repository. Adding the backend
 * by its folder, the request unfolding through the controller and its service down to the repository's table,
 * the Java code read-only at the call, right-clicks on the endpoint and the database call.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/languages.ts [outDir]   (KEEP=1 leaves server and folder)
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { chromium, type Locator, type Page } from "playwright-core";
import { JAVA, WEB } from "./backendsFixture.ts";
import { fixtureLogin, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5636);
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";
const url = `http://localhost:${port}/`;
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-languages-e2e-")));
const put = (name: string, files: Record<string, string>, remote: string) => {
  const dir = join(tmp, name);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  for (const a of [["init", "-b", "main"], ["remote", "add", "origin", remote], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-m", "start"]]) execFileSync("git", a, { cwd: dir, stdio: "ignore" });
  return dir;
};
const web = put("shop-web", WEB, "git@github.com:acme/shop-web.git");
put("shop-java", JAVA, "https://github.com/acme/shop-java.git");
const snapshots = join(tmp, "snapshots");
mkdirSync(snapshots, { recursive: true });
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), web, "--no-types", "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });
const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env: { ...process.env, PERVIDERE_SNAPSHOTS: snapshots }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
process.on("exit", () => {
  if (keep) return console.log(`(KEEP=1: server pid ${server.pid} on ${url}, folder ${tmp})`);
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(tmp, { recursive: true, force: true });
});
await signIn(server, web);

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page: Page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 2, httpCredentials: fixtureLogin(url) });
await page.addInitScript(() => localStorage.getItem("pervidere.agentOpen") ?? localStorage.setItem("pervidere.agentOpen", "false"));
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
let failed = 0;
const fail = (msg: string) => {
  failed++;
  console.error(`✖ ${msg}`);
};
const ok = (msg: string) => console.log(`✓ ${msg}`);
const check = (cond: boolean, msg: string, detail?: unknown) => (cond ? ok(msg) : fail(`${msg}${detail === undefined ? "" : ` — got ${JSON.stringify(detail)}`}`));
const menu = page.locator("[role=menu]").last();
const shot = async (name: string) => outDir && (await page.screenshot({ path: join(outDir, `${name}.png`) }));
async function menuOf(target: Locator, how: "mouse" | "keyboard" = "mouse"): Promise<string[]> {
  if (await menu.isVisible()) await page.keyboard.press("Escape");
  if (how === "mouse") await target.click({ button: "right" });
  else {
    await target.focus();
    await page.keyboard.press("Shift+F10");
  }
  await menu.waitFor({ state: "visible", timeout: 3000 });
  await page.waitForFunction(() => document.activeElement?.closest("[role=menu]"), null, { timeout: 3000 });
  return (await menu.locator("[role=menuitem]").allInnerTexts()).map((t) => t.trim().split("\n")[0]!.trim());
}
const has = (got: string[], want: string[]) => want.every((w) => got.some((g) => g.startsWith(w)));
const text = async (l: Locator) => (await l.innerText()).replace(/\s+/g, " ").trim();

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 20000 });
  for (let t = 0, seen = false; t < 60; t++) {
    const phase = await page.evaluate(() => (window as any).__pv.getState().scan?.phase);
    if (phase) seen = true;
    if ((seen && ["typed", "done", "failed", "cancelled"].includes(phase)) || (!seen && t >= 8)) break;
    await page.waitForTimeout(500);
  }
  await page.locator('[role=treeitem][data-id^="dir:src"]').first().click();
  await page.locator('[role=treeitem][data-id="src/Article.tsx"]').first().dblclick();
  await page.evaluate(() => (window as any).__pv.getState().setFileView("calls"));
  await page.locator(".pv-calls").first().waitFor({ timeout: 8000 });
  await page.getByRole("button", { name: "Expand all" }).first().click();
  const get = page.locator('[data-request="GET {API_URL}/articles/{slug}"]').first();
  await get.waitFor({ timeout: 5000 });
  // the backend, by its folder alone
  await menuOf(get);
  await menu.getByRole("menuitem", { name: /Say which backend/ }).click();
  const dialog = page.getByRole("dialog");
  const chooser = dialog.locator("[data-clone-chooser]");
  await chooser.getByRole("button", { name: /^shop-java/ }).click();
  await chooser.getByText(/\/shop-java$/).first().waitFor();
  await dialog.getByRole("button", { name: "Use this folder" }).click();
  await chooser.waitFor({ state: "hidden" });
  await page.waitForFunction(() => [...document.querySelectorAll<HTMLInputElement>("[data-backend-form] input")].some((x) => x.value === "shop-java"));
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  await get.getByText("→ shop-java").waitFor({ timeout: 5000 });
  ok("a Java backend is added by its folder");
  await get.click();
  const endpoint = page.locator('[data-endpoint="GET /articles/:slug"]').first();
  await endpoint.waitFor({ timeout: 20000 });
  check(/shop-java · main · ArticleController\.java/.test(await text(endpoint)), "LANG-1 the request goes on to the Spring endpoint that answers it, with its file", await text(endpoint));
  const calls = await page.locator(".pv-calls__row").allInnerTexts();
  const flat = calls.map((c) => c.replace(/\s+/g, " ").trim());
  check(flat.some((c) => /getArticle/.test(c)) && flat.some((c) => /ArticleService ?\. ?find|find ?\(/.test(c)), "LANG-2 through the controller's method to the service's", flat.filter((c) => /getArticle|find/.test(c)));
  const query = page.locator(".pv-calls__row", { hasText: "findBySlug" }).first();
  await query.waitFor({ timeout: 5000 });
  check(/Article ?\. ?findBySlug ?\(\) ?; ?\/\/ reads .*where slug/.test(await text(query)), "LANG-3 down to the repository's table and what it looks for", await text(query));
  await shot("languages-open");
  const inMenu = await menuOf(endpoint, "keyboard");
  check(has(inMenu, ["Open its code, read-only", "Open shop-java as a project", "Copy", "Ask Claude"]), "the endpoint's menu (⇧F10)", inMenu);
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  const dbMenu = await menuOf(query);
  check(has(dbMenu, ["Open the call, read-only", "Copy what it does"]), "its database call's menu", dbMenu);
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  // a backend row's closed body: `{…}` opens the row, as in the project's own rows, and not its code
  const inner = page.locator('.pv-calls__row[aria-expanded="true"]', { hasText: "getArticle" }).last();
  await inner.focus();
  await page.keyboard.press("ArrowLeft");
  const closed = page.locator('.pv-calls__row[aria-expanded="false"]', { hasText: "getArticle" }).last();
  await closed.locator(".pv-calls__folded").click();
  await page.locator('.pv-calls__row[aria-expanded="true"]', { hasText: "getArticle" }).last().waitFor({ timeout: 3000 });
  check((await page.getByRole("dialog").count()) === 0 && (await page.locator(".pv-calls__row", { hasText: "findBySlug" }).count()) > 0, "CONN-14 {…} on a backend's row opens the row, not its code");
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  // the Java code, at the call
  await query.click();
  const asks = page.getByRole("dialog").filter({ has: page.locator("[data-trust]") });
  if (await asks.waitFor({ timeout: 4000 }).then(() => true, () => false)) await asks.getByRole("button", { name: "Stay in Restricted mode" }).click();
  await asks.waitFor({ state: "hidden" });
  const code = page.locator("[data-backend-code]");
  await code.locator(".cm-activeLine", { hasText: "findBySlug" }).waitFor({ timeout: 8000 });
  check((await dialog.innerText()).includes("shop-web › shop-java · on main") && (await code.innerText()).includes("public class ArticleService"), "the Java file opens in the window at the call");
  await shot("languages-code");
  await page.keyboard.press("Escape");
  check(errors.length === 0, "no page errors", errors);
} catch (e) {
  fail(`stopped: ${(e as Error).message.split("\n")[0]}`);
  await shot("languages-stopped");
}
await browser.close();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
