/**
 * Bart 2026-12-23: a Jira or Linear ticket attached to a branch: from the Projects panel's right-click
 * menu, New worktree, New branch, the Welcome tab and the palette; changed, detached, and every new
 * place's menu. Against the fake Jira and Linear (PERVIDERE_FAKE_NET=1). Its own git copy of
 * packages/fixtures/next-app with a worktree (hotfix), and a dev server on PORT (default 5431), stopped at the end.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/attachTicket.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Locator } from "playwright-core";
import { consentHosts } from "../src/lib/pluginRules.ts";
import { fixtureLogin, sessionFetch, waitFor } from "../../scanner/test/localSession.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5431);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-attach-e2e-")));
const web = join(tmp, "web");
const hotfix = join(tmp, "web-hotfix");
const snapshots = join(tmp, "snapshots");
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
cpSync(join(repo, "packages/fixtures/next-app"), web, { recursive: true, filter: (src) => !src.includes(".explorer") });
git(web, "init", "-q", "-b", "main");
git(web, "add", "-A");
git(web, "commit", "-qm", "init");
git(web, "worktree", "add", "-q", "-b", "hotfix", hotfix);
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), web, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });
/** The ticket git keeps on a branch. */
const linked = (branch: string): string | undefined => {
  try {
    return JSON.parse(git(web, "config", "--get", `branch.${branch}.pervidereissue`)).kicker;
  } catch {
    return undefined;
  }
};
const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
  cwd: repo,
  env: { ...process.env, PERVIDERE_FAKE_AGENT: "1", PERVIDERE_FAKE_NET: "1", PERVIDERE_FAKE_KEYCHAIN: "1", PERVIDERE_PLUGINS_DIR: join(tmp, "plugins"), PERVIDERE_SNAPSHOTS: snapshots, PERVIDERE_THREADS_DIR: join(tmp, "threads"), PERVIDERE_WORKTREES_DIR: join(tmp, "worktrees") },
  detached: true,
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout!.on("data", (d) => (serverLog += d));
server.stderr!.on("data", (d) => (serverLog += d));
process.on("exit", () => {
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(tmp, { recursive: true, force: true });
});
// the run's own login, and the project trusted as in Restricted mode ▸ Trust for this session
await waitFor(server, /(http:\/\/localhost:\d+)/, 60000, web);

let failures = 0;
const check = (cond: unknown, msg: string) => {
  if (cond) return console.log(`✓ ${msg}`);
  failures++;
  console.error(`✖ ${msg}`);
};
const post = (path: string, body: unknown) => sessionFetch(`${url}api/plugins/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

// both plugins allowed and connected up front (their dialogs are pluginsNet.ts's)
const list = (await (await sessionFetch(`${url}api/plugins`)).json()) as { plugins: { id: string; integrity: string }[] };
const consents: Record<string, unknown> = {};
for (const id of ["jira", "linear"]) {
  const m = JSON.parse(readFileSync(join(repo, "plugins", id, "plugin.json"), "utf8"));
  consents[id] = { on: true, integrity: list.plugins.find((p) => p.id === id)!.integrity, permissions: m.permissions, hosts: consentHosts(m) };
}
const integrity = (id: string) => (consents[id] as { integrity: string }).integrity;
check((await post("secrets/set", { id: "jira", integrity: integrity("jira"), name: "api-token", value: "jira_tok_test", host: "acme.atlassian.net", username: "bart@acme.test" })).ok && (await post("secrets/set", { id: "linear", integrity: integrity("linear"), name: "api-key", value: "lin_api_test" })).ok, "setup: Jira and Linear are connected");

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const context = await browser.newContext({ httpCredentials: fixtureLogin(url), viewport: { width: 1500, height: 900 }, deviceScaleFactor: 2 });
const page = await context.newPage();
page.setDefaultTimeout(8000);
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && !/Content.Security.Policy|Failed to load resource/i.test(m.text()) && errors.push(m.text()));
await page.addInitScript((c) => {
  try {
    if (!localStorage.getItem("pervidere.plugins")) localStorage.setItem("pervidere.plugins", JSON.stringify(c));
    localStorage.setItem("pervidere.scanMerge", "false");
    (window as any).__opened = [];
    window.open = ((u: string) => ((window as any).__opened.push(String(u)), null)) as typeof window.open;
  } catch {
    /* a sandboxed frame */
  }
}, consents);
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));
const until = async (f: () => Promise<unknown>, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(100)) if (await f().catch(() => false)) return true;
  return false;
};
const menu = () => page.getByRole("menu").last();
const menuLabels = async () => (await menu().getByRole("menuitem").allInnerTexts()).map((t) => t.split("\n")[0]!.trim());
const root = () => page.evaluate(() => (window as any).__pv.getState().snapshot?.rootDir as string | undefined);
const row = (dir: string) => page.locator(`[data-projects-panel] [data-proj-item][data-dir="${dir}"]`);
const picker = page.locator("[role=dialog]", { has: page.locator("[data-ticket-picker]") });
const search = picker.getByRole("combobox", { name: "Search tickets" });
const listed = () => picker.getByRole("option").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.ticket!.split("|")[1]));
const option = (key: string) => picker.locator(`[data-ticket$="|${key}"]`);
const attach = picker.locator("[data-ticket-ok]");
const rightClick = async (l: Locator) => {
  await l.click({ button: "right" });
  await menu().waitFor({ timeout: 3000 });
  return menuLabels();
};
const pickItem = (name: string) => menu().getByRole("menuitem", { name }).click();
/** Shows the Projects panel (its tab hides it when it's shown). */
const projects = async () => {
  const tab = page.locator("[data-activity-bar]").getByRole("tab", { name: "Projects" });
  if ((await tab.getAttribute("aria-selected")) !== "true") await tab.click();
  await page.waitForTimeout(400);
};
const gone = (l: Locator) => until(async () => !(await l.isVisible()));

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 30000 });
  await projects();
  check(await until(() => row(hotfix).isVisible(), 15000), "the Projects panel lists the hotfix worktree");

  // ── Attach, from a row that isn't open ───────────────────────────────────────────────────────────
  const m = await rightClick(row(hotfix));
  check(m.includes("Attach a ticket…") && !m.includes("Detach ticket"), `right-click on a worktree: Attach a ticket… (${m})`);
  await shot("menu-attach");
  await pickItem("Attach a ticket…");
  await picker.waitFor({ timeout: 5000 });
  check((await picker.innerText()).includes("To the branch hotfix in web-hotfix. The branch keeps its name."), "the picker says which branch");
  check(await until(async () => (await listed()).includes("ACME-101") && (await listed()).includes("ENG-101")), `it lists tickets of Jira and Linear (${await listed()})`);
  check((await picker.innerText()).includes("Assigned to you"), "… under Assigned to you");
  check(await search.evaluate((e) => e === document.activeElement), "the search has the focus");
  await shot("picker");
  await picker.getByRole("radio", { name: "Linear" }).click();
  check(await until(async () => (await listed()).every((k) => k!.startsWith("ENG-"))), "Linear: only its tickets");
  await picker.getByRole("radio", { name: "All" }).click();
  await search.fill("acme-120");
  check(await until(async () => (await listed()).includes("ACME-120")), "a number finds a ticket that isn't in the lists");
  await search.fill("https://acme.atlassian.net/browse/MOB-7");
  check(await until(async () => JSON.stringify(await listed()) === '["MOB-7"]'), `a pasted link finds that ticket alone (${await listed()})`);
  await search.fill("ACME-999");
  check(await until(() => picker.getByText("ACME-999 wasn't found").isVisible()), "a number that doesn't exist says so");
  check(await attach.isDisabled().catch(() => false) || (await listed()).length > 0, "nothing found: nothing to attach");
  await search.fill("login");
  check(await until(async () => (await listed()).includes("ACME-101") && (await picker.locator("[role=status]", { hasText: "Reading" }).count()) === 0), "words search every ticket");
  await shot("picker-search");
  const om = await rightClick(option("ACME-101"));
  check(["Open ACME-101 in the browser", "Attach ACME-101", "Clear the search", "Copy ACME-101", "Copy the link", "Cancel"].every((l) => om.includes(l)), `a ticket's right-click menu (${om})`);
  await page.keyboard.press("Escape");
  check((await gone(menu())) && (await picker.isVisible()), "Escape closes the menu, not the picker");
  await picker.getByRole("listbox").focus();
  await page.keyboard.press("Shift+F10");
  check(await until(async () => (await menuLabels()).some((l) => l.startsWith("Attach "))), "⇧F10 on the list opens the picked ticket's menu");
  await page.keyboard.press("Escape");
  await gone(menu());
  const am = await rightClick(picker.locator(".pv-ticket__section").first());
  check(am.join() === "Clear the search,Cancel", `the empty area's menu (${am})`);
  await pickItem("Clear the search");
  check(await until(async () => (await listed()).includes("ENG-101") && (await search.inputValue()) === ""), "Clear the search brings the lists back");
  await option("ACME-101").click();
  check((await attach.innerText()) === "Attach ACME-101", "a click picks it; the button names it");
  await attach.click();
  check((await gone(picker)) && linked("hotfix") === "ACME-101", `attached: git keeps it on hotfix (${linked("hotfix")})`);
  check(await until(async () => (await row(hotfix).locator(".pv-proj__badge").innerText()) === "ACME-101"), "the row has the ticket's badge");
  check(git(hotfix, "branch", "--show-current") === "hotfix", "the branch keeps its name");
  await shot("attached");

  // ── Change and detach ────────────────────────────────────────────────────────────────────────────
  const cm = await rightClick(row(hotfix));
  check(cm.includes("Open ticket ACME-101") && cm.includes("Change ticket…") && cm.includes("Detach ticket") && !cm.includes("Attach a ticket…"), `with a ticket: Change and Detach (${cm})`);
  await shot("menu-change");
  await pickItem("Change ticket…");
  await picker.waitFor({ timeout: 5000 });
  await until(() => option("ACME-101").isVisible());
  check((await option("ACME-101").innerText()).includes("on this branch") && (await option("ACME-101").getAttribute("aria-selected")) === "false", "the picker marks the ticket it has");
  await search.fill("eng 107");
  await until(async () => (await listed()).includes("ENG-107"));
  await option("ENG-107").dblclick();
  check((await gone(picker)) && linked("hotfix") === "ENG-107", "a double-click changes it to ENG-107");
  await until(async () => (await row(hotfix).locator(".pv-proj__badge").innerText()) === "ENG-107");
  const bm = await rightClick(row(hotfix).locator(".pv-proj__badge"));
  check(bm.includes("Change ticket…") && bm.includes("Detach ticket"), `the badge's menu too (${bm})`);
  await pickItem("Detach ticket");
  check(await until(async () => linked("hotfix") === undefined), "Detach ticket removes the link");
  await page.getByRole("button", { name: "Undo" }).last().click();
  check(await until(async () => linked("hotfix") === "ENG-107"), "Undo in the notice puts it back");

  // ── The Jira view's own search is left alone ─────────────────────────────────────────────────────
  await page.getByRole("tab", { name: "Jira · Jira" }).click();
  check(await until(async () => (await page.getByRole("tree", { name: "Jira" }).locator(".pv-pview__row").count()) > 2), "the Jira view shows its own list again");
  check((await page.getByRole("textbox", { name: "Search Jira tickets" }).inputValue()) === "", "… and its search box is empty");
  await page.evaluate(() => (window as any).__pv.getState().leavePluginSpace());
  await projects();

  // ── New worktree with a ticket ───────────────────────────────────────────────────────────────────
  await rightClick(row(web));
  await pickItem("New worktree…");
  const dialog = page.locator("[role=dialog]", { has: page.locator("[data-worktree-dialog]") });
  const branch = dialog.locator("[data-worktree-branch]");
  await dialog.waitFor({ timeout: 5000 });
  const field = dialog.locator("[data-ticket-field]");
  check((await rightClick(field)).join() === "Attach a ticket…", "the Ticket field's right-click menu");
  await page.keyboard.press("Escape");
  await gone(menu());
  await field.click();
  await picker.waitFor({ timeout: 5000 });
  await until(async () => (await listed()).includes("ACME-112"));
  await shot("picker-over-worktree");
  await search.press("Escape");
  check((await gone(picker)) && (await dialog.isVisible()), "Escape closes the picker, not New worktree");
  await field.click();
  await until(() => option("ACME-112").isVisible());
  await option("ACME-112").click();
  await search.press("Enter");
  check((await gone(picker)) && (await field.innerText()).includes("ACME-112"), "Enter attaches the picked ticket");
  check((await branch.inputValue()) === "acme-112-empty-state-for-search" && (await dialog.innerText()).includes("Named from the ticket. Type to change it."), `the branch is named from it (${await branch.inputValue()})`);
  await shot("new-worktree");
  check((await rightClick(field)).join() === "Open ACME-112 in the browser,Change ticket…,Copy ACME-112,Copy the link,Remove the ticket", `the field's menu with a ticket (${await menuLabels()})`);
  await page.keyboard.press("Escape");
  await gone(menu());
  await dialog.getByRole("button", { name: "Remove the ticket" }).click();
  check((await branch.inputValue()) === "" && (await field.innerText()).includes("Attach a ticket…"), "✕ removes the ticket and the name it gave");
  await branch.fill("seats/empty");
  await field.click();
  await until(() => option("ACME-112").isVisible());
  await option("ACME-112").dblclick();
  await gone(picker);
  check((await branch.inputValue()) === "seats/empty", "a typed name stays");
  await dialog.locator("[data-worktree-ok]").click();
  check(await until(async () => ((await root()) ?? "").includes(join(tmp, "worktrees")), 40000), "the worktree is made and opens");
  check(linked("seats/empty") === "ACME-112", "… with its ticket");

  // ── The Welcome tab ──────────────────────────────────────────────────────────────────────────────
  const welcome = page.locator(".pv-welcome");
  const text = welcome.locator(".pv-welcome__text");
  check(await until(() => welcome.getByRole("region", { name: "Start on the ticket" }).isVisible(), 20000), "Welcome: Start on the ticket");
  await row(hotfix).click({ position: { x: 60, y: 10 } });
  await until(async () => (await root()) === hotfix, 40000);
  await until(async () => (await welcome.locator("h1").innerText()) === "Cache the session list", 20000);
  await rightClick(welcome.getByRole("region", { name: "Start on the ticket" }).locator(".pv-welcome__row").first());
  check((await menuLabels()).includes("Change ticket…") && (await menuLabels()).includes("Detach ticket"), `its rows' menu changes and detaches it (${await menuLabels()})`);
  await pickItem("Detach ticket");
  const start = welcome.getByRole("region", { name: "Start on a ticket" });
  check(await until(() => start.isVisible()), "without a ticket: Start on a ticket");
  await shot("welcome-no-ticket");
  check((await rightClick(start.getByRole("button"))).join() === "Attach a ticket…", "its right-click menu");
  await page.keyboard.press("Escape");
  await gone(menu());
  await start.getByRole("button").click();
  await until(() => option("ACME-101").isVisible());
  await option("ACME-101").dblclick();
  await gone(picker);
  check(await until(async () => (await text.innerText()).length > 20), `with ACME-101 the ticket's text is there (${(await text.innerText().catch(() => "")).slice(0, 80)})`);
  const tm = await rightClick(text);
  check(tm.includes("Open the ticket"), `the text's right-click menu (${tm})`);
  await page.keyboard.press("Escape");
  await gone(menu());
  await shot("welcome-ticket");

  // ── The top bar's chip and New branch ────────────────────────────────────────────────────────────
  const chip = page.locator("[data-ticket-chip]");
  check(await until(() => chip.isVisible()), "the top bar shows the ticket");
  const hm = await rightClick(chip);
  check(hm.includes("Change ticket…") && hm.includes("Detach ticket"), `its menu (${hm})`);
  await page.keyboard.press("Escape");
  await gone(menu());
  await page.keyboard.press("ControlOrMeta+Shift+P");
  await page.keyboard.type("Git: New Branch");
  await page.waitForTimeout(500);
  await page.keyboard.press("Enter");
  const nb = page.locator("[role=dialog]", { has: page.locator("[data-git-write=new]") });
  await nb.waitFor({ timeout: 8000 });
  await nb.locator("[data-ticket-field]").click();
  await until(() => option("ENG-101").isVisible());
  await option("ENG-101").dblclick();
  await gone(picker);
  const name = await nb.locator("[data-new-branch-name]").inputValue();
  check(name.startsWith("eng-101-"), `New branch: named from the ticket (${name})`);
  await shot("new-branch");
  await nb.locator("[data-git-write-ok]").click();
  check((await gone(nb)) && linked(name) === "ENG-101", "… made with its ticket");
  await page.keyboard.press("ControlOrMeta+Shift+P");
  await page.keyboard.type("Git: Change Ticket");
  await page.waitForTimeout(500);
  await page.keyboard.press("Enter");
  check(await until(() => picker.isVisible()), "the palette's Git: Change Ticket… opens the picker");
  await search.press("Escape");

  // ── Both plugins off ─────────────────────────────────────────────────────────────────────────────
  await page.evaluate(() => {
    const c = JSON.parse(localStorage.getItem("pervidere.plugins")!);
    for (const k of Object.keys(c)) c[k].on = false;
    localStorage.setItem("pervidere.plugins", JSON.stringify(c));
  });
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 30000 });
  await projects();
  await until(() => row(web).isVisible(), 15000);
  await rightClick(row(web));
  await pickItem("Attach a ticket…");
  check(await until(() => picker.getByText("Jira and Linear are off").isVisible()), "with both plugins off the picker says so");
  await picker.getByRole("button", { name: "Open plugins" }).click();
  check(await until(() => page.getByRole("dialog", { name: "Settings" }).isVisible()), "… and opens their settings");
} catch (e) {
  check(false, `threw: ${(e as Error).stack?.split("\n").filter((l) => !/^\S*\s+- /.test(l)).join("\n")}`);
  await shot("threw");
}
check(errors.length === 0, `no console errors (${errors.join(" | ").slice(0, 600)})`);
if (failures) console.log(serverLog.split("\n").slice(-20).join("\n"));
await browser.close();
console.log(failures ? `${failures} failed` : "all passed");
process.exit(failures ? 1 : 0);
