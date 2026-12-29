/**
 * Clone repository… end to end (G2), in Chromium against the Vite dev server on PORT (default 5606),
 * with the fake gh / glab (PERVIDERE_FAKE_HOST=1): github.com, gitlab.com, a self-hosted GitLab
 * (git.corp.test) and a GitHub Enterprise host whose sign-in expired (ghe.old.test). acme/shop on
 * github.com clones from a local bare repository (a file:// URL: no network). Steps: the palette's
 * Git: Clone…, the hosts and the signed-out host's hint, search, a host filter, keyboard selection,
 * right-click menus (row: mouse and ⇧F10, host chip, dialog area, Projects panel area), Paste URL's
 * check, the clone itself and the project it opens, then "already exists" for the same folder.
 * Stops the server it started (its process group). KEEP=1 leaves server and folder.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun run e2e:clone [outDir]   (in packages/viewer)
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Locator, type Page } from "playwright-core";
import { fixtureLogin, sessionFetch, signIn, trustWhenAsked } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5606);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-clone-e2e-")));
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, env: gitEnv, stdio: "ignore" });
// the "hosted" repository: the react-app fixture, committed, as a bare repository
const src = join(tmp, "src");
cpSync(join(repo, "packages/fixtures/react-app"), src, { recursive: true });
git(src, "init", "-q", "-b", "main");
git(src, "add", ".");
git(src, "commit", "-qm", "first");
const bare = join(tmp, "hosted", "shop.git");
mkdirSync(join(tmp, "hosted"));
git(tmp, "clone", "-q", "--bare", src, bare);
const clones = join(tmp, "clones");
mkdirSync(clones);

// a project already open (so the Projects panel and its menu are there)
const opened = join(tmp, "open-app");
cpSync(join(repo, "packages/fixtures/react-app"), opened, { recursive: true });
const snapshots = join(tmp, "snapshots");
mkdirSync(snapshots, { recursive: true });
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), opened, "--no-types", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const world = join(tmp, "world.json");
writeFileSync(
  world,
  JSON.stringify({
    gh: "ok",
    glab: "ok",
    hosts: { glab: ["git.corp.test"] },
    configured: { gh: ["ghe.old.test"] },
    protocols: { "gitlab.com": "ssh", "git.corp.test": "ssh" },
    accounts: { "git.corp.test": "bart.k" },
    repos: {
      "github.com": [
        { path: "acme/shop", description: "The shop front end", visibility: "private", updatedAt: "2026-12-20T09:00:00Z", cloneUrl: `file://${bare}` },
        { path: "acme/design-tokens", description: "Colours and type", visibility: "public", updatedAt: "2026-12-02T09:00:00Z" },
        { path: "bart/dotfiles", visibility: "public", updatedAt: "2025-03-02T09:00:00Z", archived: true },
      ],
      "gitlab.com": [{ path: "bart/notes", description: "Notes", updatedAt: "2026-11-11T09:00:00Z" }],
      "git.corp.test": [
        { path: "qt/ca/demo", description: "Payments demo", visibility: "internal", updatedAt: "2026-12-19T09:00:00Z" },
        { path: "qt/ca/backend", description: "Booking API", visibility: "private", updatedAt: "2026-12-15T09:00:00Z" },
      ],
    },
  }),
);

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
  cwd: repo,
  env: { ...gitEnv, PERVIDERE_SNAPSHOTS: snapshots, PERVIDERE_FAKE_HOST: "1", PERVIDERE_FAKE_HOST_FILE: world },
  detached: true,
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout!.on("data", (d) => (serverLog += d));
server.stderr!.on("data", (d) => (serverLog += d));
const stop = () => {
  if (keep) return console.log(`(KEEP=1: server pid ${server.pid} on ${url}, folder ${tmp})`);
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(tmp, { recursive: true, force: true });
};
process.on("exit", stop);
await signIn(server, opened);

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page: Page = await browser.newPage({ viewport: { width: 1500, height: 950 }, deviceScaleFactor: 2, httpCredentials: fixtureLogin(url) });
await trustWhenAsked(page);
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
let failed = 0;
const fail = (msg: string) => {
  failed++;
  console.error(`✖ ${msg}`);
};
const ok = (msg: string) => console.log(`✓ ${msg}`);
const check = (cond: boolean, yes: string, no: string) => (cond ? ok(yes) : fail(no));
const menu = page.locator("[role=menu]").last();
const shot = async (name: string) => {
  if (!outDir) return;
  mkdirSync(outDir, { recursive: true });
  await page.screenshot({ path: join(outDir, name) });
};

/** The open menu's entries (their text), after a right-click or ⇧F10 on `target`. */
async function menuOf(target: Locator, how: "mouse" | "keyboard" = "mouse"): Promise<string[]> {
  if (await menu.isVisible()) await page.keyboard.press("Escape");
  if (how === "mouse") await target.click({ button: "right" });
  else {
    await target.focus();
    await page.keyboard.press("Shift+F10");
  }
  await menu.waitFor({ state: "visible", timeout: 3000 });
  return (await menu.locator("[role=menuitem]").allInnerTexts()).map((t) => t.trim().split("\n")[0]!.trim());
}

try {
  await page.goto(url);
  await page.getByRole("tab", { name: /^Explorer/ }).waitFor({ timeout: 20000 });
  await page.waitForTimeout(800);

  // ── the Projects panel offers it: its button and its area menu ───────────────────────────────
  await page.getByRole("tab", { name: "Projects" }).click();
  const panel = page.locator("[data-projects-panel]");
  await panel.waitFor({ timeout: 5000 });
  const areaItems = await menuOf(panel.locator(".pv-proj__list"));
  check(areaItems.includes("Clone repository…"), `the Projects panel's menu: ${areaItems.slice(0, 3).join(" · ")}`, `the Projects panel's menu should offer Clone repository…: ${areaItems.join(" · ")}`);
  await page.keyboard.press("Escape");
  check(await panel.getByRole("button", { name: "Clone repository…" }).isVisible(), "the Projects panel has a Clone repository… button", "the Projects panel should have a Clone repository… button");

  // ── the palette's Git: Clone… opens the dialog ───────────────────────────────────────────────
  await page.locator("body").click({ position: { x: 800, y: 400 } });
  await page.keyboard.press("Control+Shift+P");
  await page.keyboard.type("Git: Clone");
  await page.locator(".pv-quickopen").getByText("Git: Clone…").first().click();
  const dialog = page.getByRole("dialog", { name: "Clone repository" });
  await dialog.waitFor({ timeout: 5000 }).then(() => ok("Git: Clone… opens the dialog"), () => fail("Git: Clone… should open the Clone repository dialog"));
  const rows = dialog.locator("[data-repo]");
  await rows.first().waitFor({ timeout: 10000 });
  check((await rows.count()) === 6, "every host's repositories are listed (6)", `expected 6 repositories, got ${await rows.count()}`);
  check((await rows.first().getAttribute("data-repo")) === "github.com/acme/shop", "newest first (acme/shop)", `the first row: ${await rows.first().getAttribute("data-repo")}`);
  const chips = await dialog.locator(".pv-clone__host").allInnerTexts();
  check(["github.com", "gitlab.com", "git.corp.test", "ghe.old.test"].every((h) => chips.some((c) => c.includes(h))), `host chips: ${chips.map((c) => c.replace(/\s+/g, " ")).join(" | ")}`, `host chips should name every host: ${chips.join(" | ")}`);
  check(await dialog.locator('.pv-clone__host[data-host="ghe.old.test"][data-state="signed-out"]').isVisible(), "the expired GitHub Enterprise host shows as signed out", "ghe.old.test should be signed out");
  const notes = await dialog.locator(".pv-clone__note").allInnerTexts();
  check(notes.some((n) => n.includes("gh auth login --hostname ghe.old.test")), "the signed-out host says how to sign in", `the note should say gh auth login --hostname ghe.old.test: ${notes.join(" | ")}`);
  await shot("clone-dialog.png");

  // ── search and the host filter ───────────────────────────────────────────────────────────────
  const search = dialog.locator("[data-clone-search]");
  await search.fill("payments");
  await page.waitForTimeout(150);
  check((await rows.count()) === 1 && (await rows.first().getAttribute("data-repo")) === "git.corp.test/qt/ca/demo", "search by description finds the self-hosted GitLab project", `search "payments": ${await rows.count()} rows`);
  await search.fill("");
  await dialog.locator('.pv-clone__host[data-host="git.corp.test"]').click();
  check((await rows.count()) === 2, "the git.corp.test chip shows only its 2 projects", `git.corp.test filter: ${await rows.count()} rows`);
  await shot("clone-selfhosted.png");
  const hostItems = await menuOf(dialog.locator('.pv-clone__host[data-host="git.corp.test"]'));
  check(hostItems[0] === "Open git.corp.test" && hostItems.includes("Show all hosts"), `right-click on a host chip: ${hostItems.join(" · ")}`, `host chip menu: ${hostItems.join(" · ")}`);
  await page.keyboard.press("Escape");
  await dialog.locator(".pv-clone__host").first().click();

  // ── keyboard: ↓ from the search box selects the first row; the folder name follows ───────────
  await search.focus();
  await page.keyboard.press("ArrowDown");
  check((await dialog.locator('[data-repo][aria-selected="true"]').getAttribute("data-repo")) === "github.com/acme/shop", "↓ in the search box selects the first repository", "↓ should select acme/shop");
  check((await dialog.locator("[data-clone-name]").inputValue()) === "shop", "the folder name defaults to the repository's name", `folder name: ${await dialog.locator("[data-clone-name]").inputValue()}`);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");

  // ── right-click a row (mouse and ⇧F10), the dialog's area ────────────────────────────────────
  const shop = dialog.locator('[data-repo="github.com/acme/shop"]');
  const rowItems = await menuOf(shop);
  check(JSON.stringify(rowItems) === JSON.stringify(["Open on github.com", "Clone shop", "Clone with SSH", "Copy"]), `right-click on a repository: ${rowItems.join(" · ")}`, `row menu: ${rowItems.join(" · ")}`);
  check((await menu.evaluate((m) => !!m.closest("[role=dialog]"))) === true, "the menu renders inside the dialog", "the row menu should render inside the dialog");
  await menu.getByRole("menuitem", { name: "Copy" }).hover();
  await page.waitForTimeout(300);
  const copyItems = (await page.locator("[role=menu]").last().locator("[role=menuitem]").allInnerTexts()).map((t) => t.trim());
  check(copyItems.includes("HTTPS clone URL") && copyItems.includes("SSH clone URL"), `Copy ▸ ${copyItems.join(" · ")}`, `Copy submenu: ${copyItems.join(" · ")}`);
  await shot("clone-row-menu.png");
  // Escape closes the submenu and the menu, never the dialog behind them while a menu is open
  for (let i = 0; i < 3 && (await page.locator("[role=menu]:visible").count()); i++) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
  }
  check(await dialog.isVisible(), "Escape closes the menus, the dialog stays", "Escape on the menu closed the dialog");
  const keyItems = await menuOf(shop, "keyboard").catch(() => [] as string[]);
  check(keyItems[1] === "Clone shop", "⇧F10 on a row opens the same menu", `⇧F10 on a row: ${keyItems.join(" · ")}`);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  check(await dialog.isVisible(), "Escape on that menu leaves the dialog open", "Escape on the ⇧F10 menu closed the dialog");
  const areaMenu = await menuOf(dialog.getByText("Folder name", { exact: true }));
  check(areaMenu.includes("Paste a URL instead") && areaMenu.includes("Choose folder…"), `right-click on the dialog: ${areaMenu.join(" · ")}`, `dialog area menu: ${areaMenu.join(" · ")}`);
  await page.keyboard.press("Escape");

  // ── Paste URL: the address is checked before Clone ───────────────────────────────────────────
  await dialog.getByText("Paste URL").click();
  const urlField = dialog.locator("[data-clone-url]");
  await urlField.fill("ext::sh -c touch% /tmp/x");
  await dialog.locator("[data-clone-problem]").waitFor({ timeout: 3000 }).then(
    async () => ok(`a bad address is refused before Clone: ${await dialog.locator("[data-clone-problem]").innerText()}`),
    () => fail("a bad address should be refused"),
  );
  check(await dialog.locator("[data-clone-go]").isDisabled(), "Clone stays off for it", "Clone should be disabled for a bad address");
  await urlField.fill("");
  await dialog.getByText("My repositories").click();

  // ── clone acme/shop into the clones folder; the project opens ────────────────────────────────
  await shop.click();
  await dialog.locator("[data-clone-parent]").fill(clones);
  await page.waitForTimeout(400);
  await shot("clone-ready.png");
  await dialog.locator("[data-clone-go]").click();
  await dialog.waitFor({ state: "hidden", timeout: 20000 }).then(() => ok("the dialog closes when the clone is done"), () => fail("the dialog should close after the clone"));
  const dest = join(clones, "shop");
  check(existsSync(join(dest, "package.json")) && existsSync(join(dest, ".git")), "the repository is on disk (with .git)", "the clone should be on disk");
  let listed = false;
  for (let i = 0; i < 100 && !listed; i++) {
    listed = JSON.stringify(await (await sessionFetch(`${url}api/snapshots`)).json()).includes(dest);
    if (!listed) await Bun.sleep(200);
  }
  check(listed, "the clone was opened (read as a project)", "the clone should be read as a project");
  await page.waitForTimeout(1500);
  await shot("clone-opened.png");

  // ── the same folder again: "already exists" ──────────────────────────────────────────────────
  await page.locator("body").click({ position: { x: 800, y: 400 } });
  await page.keyboard.press("Control+Shift+P");
  await page.keyboard.type("Git: Clone");
  await page.locator(".pv-quickopen").getByText("Git: Clone…").first().click();
  await dialog.waitFor({ timeout: 5000 });
  await dialog.locator('[data-repo="github.com/acme/shop"]').click();
  check((await dialog.locator("[data-clone-parent]").inputValue()) === clones, "the destination folder is remembered", `parent: ${await dialog.locator("[data-clone-parent]").inputValue()}`);
  await dialog.locator("[data-clone-problem]").waitFor({ timeout: 3000 }).then(
    async () => ok(`cloning into the same folder again is refused: ${await dialog.locator("[data-clone-problem]").innerText()}`),
    () => fail("the existing folder should be flagged"),
  );
  await page.keyboard.press("Escape");
} catch (e) {
  fail(`crashed: ${(e as Error).message}`);
  await shot("clone-crash.png").catch(() => {});
}
for (const e of errors) fail(`page error: ${e}`);
await browser.close();
if (failed) console.error(serverLog.split("\n").slice(-30).join("\n"));
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
