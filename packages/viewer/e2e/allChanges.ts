/**
 * The All changes window: only the changed files are listed (no All files), Add files draws one the
 * change didn't touch on the diagram and takes it off again (IDE-172); Code starts a long file with
 * 300 lines and Show all (IDE-173), collapses files, a lock file from the start (IDE-174); Hide whitespace changes (IDE-205); a project in a folder of its repository (IDE-207). Right-clicks
 * the new places (CLAUDE.md). Fails on any console error. KEEP=1 leaves the server and folder.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/allChanges.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { fixtureLogin, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5257);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";
const ENV = { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Eve", GIT_AUTHOR_EMAIL: "eve@example.com", GIT_COMMITTER_NAME: "Eve", GIT_COMMITTER_EMAIL: "eve@example.com" };

// ── Setup: the app at its first commit, then the working tree's change ───────────────────────────
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-allch-e2e-")));
// the project is a folder of its repository (IDE-207)
const repository = join(tmp, "mono");
const root = join(repository, "app");
const put = (path: string, text: string) => (mkdirSync(dirname(join(root, path)), { recursive: true }), writeFileSync(join(root, path), text));
put("package.json", JSON.stringify({ name: "allch-e2e", private: true, dependencies: { react: "^19.0.0", "react-dom": "^19.0.0" } }, null, 2));
put("tsconfig.json", JSON.stringify({ compilerOptions: { jsx: "react-jsx", module: "esnext", moduleResolution: "bundler", strict: true } }, null, 2));
put("src/main.tsx", `import { createRoot } from "react-dom/client";\nimport { App } from "./App";\n\ncreateRoot(document.getElementById("root")!).render(<App />);\n`);
put("src/Header.tsx", `export function Header() {\n  return <h1>Shop</h1>;\n}\n`);
put("src/App.tsx", `import { Header } from "./Header";\n\nexport function App() {\n  return <Header />;\n}\n`);
put("src/spaces.ts", `export function spaces() {\nreturn 1;\n}\n`);
put("../api/server.ts", "export const port = 1;\n");
put("../README.md", "# Shop\n");
put("src/untouched.ts", `export function untouched() {\n  return 1;\n}\n`);
const lock = (n: number) => JSON.stringify({ name: "allch-e2e", packages: Object.fromEntries(Array.from({ length: n }, (_, i) => [`node_modules/p${i}`, { version: "1.0.0" }])) }, null, 2);
put("package-lock.json", lock(20));
const git = (...args: string[]) => execFileSync("git", ["-c", "init.defaultBranch=main", "-c", "commit.gpgsign=false", ...args], { cwd: repository, encoding: "utf8", env: { ...process.env, ...ENV } }).trim();
git("init", "-q");
git("add", "-A");
git("commit", "-q", "-m", "init");
put("src/Header.tsx", `export function Header() {\n  return <h1>Shop!</h1>;\n}\n`);
put("src/data.ts", `${Array.from({ length: 700 }, (_, i) => `export const v${i} = ${i};`).join("\n")}\n`);
put("package-lock.json", lock(200));
put("../api/server.ts", "export const port = 2;\n");
put("../README.md", "# The shop\n");
put("src/spaces.ts", `export function spaces() {\n  return 1;\n}\n`);
const snapshots = join(tmp, "snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), root, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env: { ...process.env, ...ENV, PERVIDERE_SNAPSHOTS: snapshots }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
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
const menuItems = async () => {
  await page.getByRole("menu").first().waitFor({ timeout: 3000 });
  const items = (await page.getByRole("menuitem").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
  const inDialog = await page.evaluate(() => !!document.querySelector("[role=menu]")?.closest("[role=dialog]"));
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector('[role="menu"]'), null, { timeout: 3000 });
  return { items, inDialog };
};

await page.goto(url);
await page.waitForFunction(() => !!(window as any).__pvCompare, null, { timeout: 60_000 });
await page.locator(".pv-app, [data-app], main").first().waitFor({ timeout: 60_000 }).catch(() => {});
await page.evaluate(() => (window as any).__pvCompare.setState({ open: true, source: "worktree" }));
const win = page.locator(".pv-allch");
await win.locator('[data-m-file="src/data.ts"]').first().waitFor({ timeout: 60_000 });

// ── Only the changes ─────────────────────────────────────────────────────────────────────────────
check((await win.getByText("All files", { exact: true }).count()) === 0, "no All files switch");
check((await win.locator(".pv-allch__tree").innerText()).includes("6 files"), "6 files listed");

const tree = win.locator(".pv-allch__tree");
check((await tree.locator('[data-m-file="../api/server.ts"]').count()) === 1 && (await tree.locator('[data-m-dir=".."]').innerText()).includes("mono"), "files changed above the open folder are listed, their folder by its name");
await tree.locator('[data-m-file="../api/server.ts"]').click();
await win.locator('.pv-allch__file[data-path="../api/server.ts"] tr[data-type=add]').first().waitFor();
ok("and their diff is shown");
await shot("above");
await tree.locator('[data-m-dir=".."]').click({ button: "right" });
check((await menuItems()).items.includes("Copy folder path"), "their folder has its menu");
await win.locator("[data-m-all]").first().click();

// ── Code ─────────────────────────────────────────────────────────────────────────────────────────
await win.getByText("Code", { exact: true }).click();
const file = (p: string) => win.locator(`.pv-allch__file[data-path="${p}"]`);
const rows = (p: string) => file(p).locator("tr[data-type]").count();
await file("src/data.ts").locator("tr[data-type]").first().waitFor();
check((await rows("src/data.ts")) === 300, `a long file starts with 300 lines (${await rows("src/data.ts")})`);
const all = file("src/data.ts").locator(".pv-cdiff__rest button");
check(/Show all · 400 more lines/.test(await all.innerText()), `the rest is counted: ${await all.innerText()}`);
await all.scrollIntoViewIfNeeded();
await shot("show-all");
await all.click();
check((await rows("src/data.ts")) === 700, "Show all shows the rest");
const arrow = (p: string) => file(p).locator(".pv-allch__file-fold");
check((await arrow("package-lock.json").getAttribute("aria-expanded")) === "false" && (await rows("package-lock.json")) === 0, "the lock file starts collapsed");
await win.locator(".pv-allch__code").evaluate((e) => (e.scrollTop = 0));
await shot("code-collapsed");
await arrow("package-lock.json").click();
await file("package-lock.json").locator("tr[data-type]").first().waitFor();
ok("its arrow opens it");
await arrow("package-lock.json").click();
check((await rows("package-lock.json")) === 0, "and collapses it");
await file("package-lock.json").locator(".pv-allch__file-head").click({ button: "right" });
const headMenu = await menuItems();
check(["Expand", "Collapse all files", "Expand all files"].every((l) => headMenu.items.includes(l)) && headMenu.inDialog, `the header's menu: ${headMenu.items.join(", ")}`);
await file("src/Header.tsx").locator(".pv-allch__file-head").click({ button: "right" });
await page.getByRole("menuitem", { name: "Collapse all files" }).click();
await page.waitForFunction(() => !document.querySelector('.pv-allch__file-fold[aria-expanded="true"]'));
ok("Collapse all files");
await win.locator('.pv-allch__tree [data-m-file="package-lock.json"]').click();
await file("package-lock.json").locator("tr[data-type]").first().waitFor();
ok("a pick opens its file");
check((await arrow("src/data.ts").getAttribute("aria-expanded")) === "false", "the others stay collapsed");
await win.getByText("Diagram", { exact: true }).click();
await win.getByText("Code", { exact: true }).click();
check((await arrow("src/data.ts").getAttribute("aria-expanded")) === "false", "kept while another view was shown");

// ── Hide whitespace changes (IDE-205) ────────────────────────────────────────────────────────────
const treeText = () => win.locator(".pv-allch__tree").innerText();
await win.locator('.pv-allch__tree [data-m-file="src/spaces.ts"]').click();
await file("src/spaces.ts").locator("tr[data-type=add]").first().waitFor();
check((await file("src/spaces.ts").locator("tr[data-type=add], tr[data-type=del]").count()) === 2, "a re-indented line is drawn as a change");
await shot("whitespace-shown");
await win.getByText("Hide whitespace changes", { exact: true }).click();
await win.getByText("1 file hidden").waitFor();
check((await treeText()).includes("5 files") && !(await treeText()).includes("spaces.ts") && (await file("src/spaces.ts").count()) === 0, "hidden: its file leaves the list and Code");
await shot("whitespace-hidden");
await win.locator(".pv-allch__bar").click({ button: "right", position: { x: 4, y: 4 } });
await page.getByRole("menuitem", { name: /Hide whitespace changes/ }).click();
await win.locator('.pv-allch__tree [data-m-file="src/spaces.ts"]').waitFor();
ok("the window's menu flips it back");

// ── The diagram's Add files ──────────────────────────────────────────────────────────────────────
await win.locator("[data-m-all]").first().click();
await win.getByText("Diagram", { exact: true }).click();
const card = (text: string) => win.locator(".react-flow__node", { hasText: text });
await card("Header").first().waitFor({ timeout: 20_000 });
check((await card("untouched").count()) === 0, "an unmodified file isn't drawn by itself");
await win.locator('[data-act="allch-add"]').click();
const field = page.getByPlaceholder("Find by name or path");
await field.fill("untouched");
await page.locator(".pv-add [role=treeitem]", { hasText: "untouched.ts" }).first().click();
await shot("add-files");
await page.locator(".pv-add [role=treeitem]").first().click({ button: "right" });
check((await menuItems()).items.some((t) => /to the diagram/.test(t)), "Add files has its menu");
await page.getByRole("button", { name: /^Add \d+ to the diagram$/ }).click();
await card("untouched").first().waitFor({ timeout: 20_000 });
ok("an unmodified file is drawn once added");
check((await win.locator(".pv-allch__tree").innerText()).includes("6 files"), "and isn't counted as changed");
await page.waitForTimeout(600);
await shot("added");
await card("untouched").last().click({ button: "right" });
const cardMenu = page.getByRole("menuitem", { name: "Take off the diagram" });
await cardMenu.waitFor();
await cardMenu.click();
await win.locator(".react-flow__pane").click({ button: "right", position: { x: 30, y: 300 } });
await page.getByRole("menuitem", { name: "Take off the added files" }).waitFor();
if (await page.getByRole("menuitem", { name: "Take off the added files" }).isEnabled()) await page.getByRole("menuitem", { name: "Take off the added files" }).click();
else await page.keyboard.press("Escape");
await page.waitForFunction(() => ![...document.querySelectorAll(".pv-allch .react-flow__node")].some((n) => n.textContent?.includes("untouched")), null, { timeout: 20_000 });
ok("and taken off again");

// ── The Changes list: the project's own files, and how many more changed ─────────────────────────
await win.locator('.pv-allch__tree [data-m-file="../api/server.ts"]').click({ button: "right" });
const above = (await menuItems()).items;
check(above.includes("Show in") && !above.includes("Open in Code"), `a file above the folder has its menu: ${above.join(", ")}`);
await page.evaluate(() => (window as any).__pvCompare.setState({ open: false }));
await win.waitFor({ state: "detached" });
const note = page.locator(".pv-scm__elsewhere");
await page.evaluate(() => (window as any).__pv.getState().setTreeView("diff"));
await note.waitFor();
check((await note.innerText()).startsWith("2 files changed outside this folder"), await note.innerText());
await shot("changes-list");
await note.click();
await win.waitFor();
ok("it opens All changes");

check(errors.length === 0, `no console errors${errors.length ? `: ${errors.slice(0, 3).join(" | ")}` : ""}`);
await browser.close();
process.exit(process.exitCode ?? 0);
