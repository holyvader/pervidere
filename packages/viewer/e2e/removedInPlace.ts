/**
 * Removed elements in the All changes window's Render tree and Call tree sit where they were, not at
 * the end: a tiny app in a temp git repo (App renders Header, Promo, Footer and calls track() before
 * loadUser()); the working tree deletes Promo.tsx and track() and edits Header and Footer. The Render tree must read
 * App → Header, Promo (D), Footer; the Call tree App → track() (D), loadUser(), and its "renders"
 * list Header, Promo (D), Footer; nothing left in a Removed list at the bottom. Right-clicks a
 * removed row in each (CLAUDE.md). Fails on any console error. KEEP=1 leaves the server and folder.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/removedInPlace.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5251);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";
const ENV = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Eve", GIT_AUTHOR_EMAIL: "eve@example.com", GIT_COMMITTER_NAME: "Eve", GIT_COMMITTER_EMAIL: "eve@example.com" };

// ── Setup: the app at its first commit, then the working tree's change ───────────────────────────
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "rae-removed-e2e-")));
const root = join(tmp, "app");
const put = (path: string, text: string) => (mkdirSync(dirname(join(root, path)), { recursive: true }), writeFileSync(join(root, path), text));
put("package.json", JSON.stringify({ name: "removed-e2e", private: true, dependencies: { react: "^19.0.0", "react-dom": "^19.0.0" } }, null, 2));
put("tsconfig.json", JSON.stringify({ compilerOptions: { jsx: "react-jsx", module: "esnext", moduleResolution: "bundler", strict: true } }, null, 2));
put("src/main.tsx", `import { createRoot } from "react-dom/client";\nimport { App } from "./App";\n\ncreateRoot(document.getElementById("root")!).render(<App />);\n`);
put("src/Header.tsx", `export function Header() {\n  return <h1>Shop</h1>;\n}\n`);
put("src/Footer.tsx", `export function Footer() {\n  return <footer>bye</footer>;\n}\n`);
put("src/Promo.tsx", `export function Promo() {\n  return <p>sale</p>;\n}\n`);
put("src/api.ts", `export function track(event: string) {\n  console.log(event);\n}\n\nexport function loadUser() {\n  return { name: "Ann" };\n}\n`);
const app = (withOld: boolean) =>
  `import { Header } from "./Header";\n${withOld ? 'import { Promo } from "./Promo";\n' : ""}import { Footer } from "./Footer";\nimport { ${withOld ? "track, " : ""}loadUser } from "./api";\n\nexport function App() {\n${withOld ? '  track("app");\n' : ""}  const user = loadUser();\n  return (\n    <main>\n      <Header />\n${withOld ? "      <Promo />\n" : ""}      <p>{user.name}</p>\n      <Footer />\n    </main>\n  );\n}\n`;
put("src/App.tsx", app(true));
const git = (...args: string[]) => execFileSync("git", ["-c", "init.defaultBranch=main", "-c", "commit.gpgsign=false", ...args], { cwd: root, encoding: "utf8", env: { ...process.env, ...ENV } }).trim();
git("init", "-q");
git("add", "-A");
git("commit", "-q", "-m", "init");
put("src/App.tsx", app(false));
unlinkSync(join(root, "src/Promo.tsx"));
// (Header and Footer changed too: the tree is cut down to the changes, so they stay to be next to)
put("src/Header.tsx", `export function Header() {\n  return <h1>Shop!</h1>;\n}\n`);
put("src/Footer.tsx", `export function Footer() {\n  return <footer>bye!</footer>;\n}\n`);
put("src/api.ts", `export function loadUser() {\n  return { name: "Ann" };\n}\n`);
const snapshots = join(tmp, "snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), root, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env: { ...process.env, ...ENV, RAE_SNAPSHOTS: snapshots }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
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
const page: Page = await browser.newPage({ viewport: { width: 1500, height: 920 }, deviceScaleFactor: outDir ? 2 : 1 });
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
const menuItems = async () => {
  await page.getByRole("menu").first().waitFor({ timeout: 3000 });
  const items = (await page.getByRole("menuitem").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
  const inDialog = await page.evaluate(() => !!document.querySelector("[role=menu]")?.closest("[role=dialog]"));
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector('[role="menu"]'), null, { timeout: 3000 });
  return { items, inDialog };
};
/** The tree's rows as read: indent level and text. */
const treeRows = (sel: string) =>
  page.locator(sel).evaluate((t) => [...t.querySelectorAll<HTMLElement>("[role=treeitem]")].map((r) => `${r.getAttribute("aria-level")}:${r.innerText.replace(/\s+/g, " ").trim()}`));

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__rae?.getState().snapshot, null, { timeout: 30000 });
  check((await page.evaluate(() => (window as any).__rae.getState().snapshot.rootDir)) === root, "the fixture app is open");
  await page.evaluate(async () => (await import(/* @vite-ignore */ "/src/lib/compareDialog.ts" as string)).openAllChanges());
  const dlg = page.getByRole("dialog").first();
  await dlg.waitFor({ timeout: 8000 });
  await dlg.locator('[data-m-gone*="Promo"]').first().waitFor({ timeout: 15000 });

  // ── Render tree ──
  await dlg.getByText("Render tree", { exact: true }).first().click();
  await dlg.locator('.rae-rtree [data-m-gone*="Promo"]').first().waitFor({ timeout: 8000 });
  const render = await treeRows('[aria-label="Render tree of the changes"] [role=tree]');
  const names = render.map((r) => r.replace(/^\d+:/, "").split(" ")[0]);
  const at = (n: string) => names.findIndex((x) => x.startsWith(n));
  check(at("<Header") >= 0 && at("<Header") < at("<Promo") && at("<Promo") < at("<Footer"), `Render tree: Promo between Header and Footer (${render.join(" | ")})`);
  check(render[at("<Promo")]!.split(":")[0] === render[at("<Header")]!.split(":")[0], "…at the same depth as its old siblings");
  check((await dlg.locator('[aria-label="Render tree of the changes"] [aria-label=Removed] [data-m-gone*="Promo"]').count()) === 0, "…and not again in a Removed list at the bottom");
  await shot("1-render-tree");
  await dlg.locator('.rae-rtree [data-m-gone*="Promo"]').first().click({ button: "right" });
  const rm = await menuItems();
  check(rm.inDialog && rm.items.some((t) => /^Show its diff/.test(t)), `the removed row's menu, inside the dialog (${rm.items.join(" · ")})`);

  // ── Call tree ──
  await dlg.getByText("Call tree", { exact: true }).first().click();
  const calls = '[aria-label="Call tree of the changes"]';
  await dlg.locator(`${calls} [data-m-gone*="track"]`).first().waitFor({ timeout: 8000 });
  const crow = await treeRows(`${calls} [role=tree]`);
  const ci = (re: RegExp) => crow.findIndex((r) => re.test(r));
  const appAt = ci(/^1:<App \/>/);
  check(appAt >= 0 && ci(/^2:track\(\)/) > appAt && ci(/^2:track\(\)/) < ci(/^2:loadUser\(\)/), `Call tree: track() (removed) before loadUser() under App, as written (${crow.join(" | ")})`);
  const rendersAt = ci(/^2:renders/);
  const sub = crow.slice(rendersAt + 1).filter((r) => r.startsWith("3:"));
  check(rendersAt > 0 && sub.length >= 3 && /Header/.test(sub[0]!) && /Promo/.test(sub[1]!) && /Footer/.test(sub[2]!), `…its renders list: Header, Promo (removed), Footer (${sub.join(" | ")})`);
  check((await dlg.locator(`${calls} [aria-label=Removed]`).count()) === 0, "…no Removed list left at the bottom");
  await shot("2-call-tree");
  await dlg.locator(`${calls} [data-m-gone*="track"]`).first().click({ button: "right" });
  const cm = await menuItems();
  check(cm.inDialog && cm.items.some((t) => /^Show its diff/.test(t)) && cm.items.some((t) => /^Copy/.test(t)), `the removed call's menu, inside the dialog (${cm.items.join(" · ")})`);
  await dlg.locator(`${calls} [data-m-gone*="track"]`).first().click();
  await page.waitForTimeout(400);
  check(await dlg.locator('.rae-allch__crumb[data-gone]').isVisible(), "a click on it shows its diff");
  check(errors.length === 0, `no console errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);
} catch (e) {
  fail(String(e));
  if (!process.exitCode) process.exitCode = 1;
  console.error(serverLog.slice(-2000));
} finally {
  await browser.close();
  process.exit();
}
