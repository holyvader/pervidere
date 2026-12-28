/**
 * Bart 2026-12-23: tickets found by number or words in the Jira and Linear views, and ticket numbers in the
 * Claude chat that open in the app (in the browser once the plugin is off). Against the fake Jira and
 * Linear (PERVIDERE_FAKE_NET=1), an in-memory keychain and the fake agent. Its own copy of
 * packages/fixtures/next-app, scanned, and a dev server on PORT (default 5411), stopped at the end.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/ticketLinks.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { consentHosts } from "../src/lib/pluginRules.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5411);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-tickets-e2e-")));
const proj = join(tmp, "next-app");
cpSync(join(repo, "packages/fixtures/next-app"), proj, { recursive: true, filter: (src) => !src.includes(".explorer") });
const snapshots = join(proj, ".explorer", "snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), proj, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });
const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
  cwd: repo,
  env: { ...process.env, PERVIDERE_FAKE_AGENT: "1", PERVIDERE_FAKE_NET: "1", PERVIDERE_FAKE_KEYCHAIN: "1", PERVIDERE_PLUGINS_DIR: join(tmp, "plugins"), PERVIDERE_SNAPSHOTS: snapshots },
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
for (let i = 0; i < 150; i++) {
  try {
    if ((await fetch(`${url}api/plugins`)).ok) break;
  } catch {
    /* not yet */
  }
  await Bun.sleep(200);
}

let failures = 0;
const check = (cond: unknown, msg: string) => {
  if (cond) return console.log(`✓ ${msg}`);
  failures++;
  console.error(`✖ ${msg}`);
};
const post = (path: string, body: unknown) => fetch(`${url}api/plugins/${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

// both plugins allowed and connected up front (their dialogs are pluginsNet.ts's)
const list = (await (await fetch(`${url}api/plugins`)).json()) as { plugins: { id: string; integrity: string }[] };
const consents: Record<string, unknown> = {};
for (const id of ["jira", "linear"]) {
  const m = JSON.parse(readFileSync(join(repo, "plugins", id, "plugin.json"), "utf8"));
  consents[id] = { on: true, integrity: list.plugins.find((p) => p.id === id)!.integrity, permissions: m.permissions, hosts: consentHosts(m) };
}
const integrity = (id: string) => (consents[id] as { integrity: string }).integrity;
check((await post("secrets/set", { id: "jira", integrity: integrity("jira"), name: "api-token", value: "jira_tok_test", host: "acme.atlassian.net", username: "bart@acme.test" })).ok && (await post("secrets/set", { id: "linear", integrity: integrity("linear"), name: "api-key", value: "lin_api_test" })).ok, "setup: Jira and Linear are connected");

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const context = await browser.newContext({ viewport: { width: 1500, height: 900 }, deviceScaleFactor: 2 });
const page = await context.newPage();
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
const opened = () => page.evaluate(() => (window as any).__opened as string[]);
const box = (name: string) => page.getByRole("textbox", { name: `Search ${name} tickets` });
const rows = (name: string) => page.getByRole("tree", { name }).locator(".pv-pview__row").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.row));
const title = () => page.locator(".pv-pspace .pv-pdoc__title").innerText();
const tab = (name: string) => page.getByRole("tab", { name: `${name} · ${name}` });
const menu = () => page.getByRole("menu").last();
const menuLabels = async () => (await menu().getByRole("menuitem").allInnerTexts()).map((t) => t.split("\n")[0]!.trim());
const panel = () => page.getByRole("complementary", { name: "Claude" });
const log = () => panel().getByRole("log", { name: "Conversation with Claude" });
async function start() {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 30000 });
  await page.waitForTimeout(1500);
}
async function send(text: string) {
  await panel().getByRole("textbox", { name: "Message to Claude" }).click();
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(1500);
  await panel().getByRole("button", { name: "Send (Enter)" }).waitFor({ timeout: 20000 });
}

try {
  await start();
  // ── Jira ─────────────────────────────────────────────────────────────────────────────────────────
  await tab("Jira").click();
  check(await until(async () => (await rows("Jira")).includes("ACME-101")), "Jira's list is loaded");
  const before = await rows("Jira");
  check(!before.includes("ACME-120") && (await box("Jira").isVisible()), "ACME-120 (done) isn't in the list; the search box is above the filters");
  await box("Jira").fill("acme-120");
  check(await until(async () => JSON.stringify(await rows("Jira")) === '["ACME-120"]'), "typing acme-120 finds exactly ACME-120");
  check(!(await page.getByRole("group", { name: "Jira filters" }).isVisible()), "the filters are away while searching");
  await shot("jira-search-number");
  await box("Jira").press("Enter");
  check(await until(async () => (await title()) === "Old login page"), "Enter opens the ticket");
  await box("Jira").fill("https://acme.atlassian.net/browse/MOB-7");
  await box("Jira").press("Enter");
  check(await until(async () => (await title()) === "Offline sync"), "a pasted ticket link + Enter opens that ticket at once");
  await box("Jira").fill("login");
  check(await until(async () => (await rows("Jira")).length === 2), "words search every ticket's text");
  await shot("jira-search-words");
  await box("Jira").press("ArrowDown");
  check(await page.evaluate(() => document.activeElement?.getAttribute("role") === "tree"), "↓ goes to the results");
  await page.getByRole("tree", { name: "Jira" }).locator("[data-row=ACME-101]").click({ button: "right" });
  await menu().waitFor({ timeout: 3000 });
  check(["Open", "Open in browser", "Create Branch", "Copy key", "Copy link"].every(((l) => (x: string) => l.includes(x))(await menuLabels())), `a found ticket's right-click menu (${await menuLabels()})`);
  await page.keyboard.press("Escape");
  await box("Jira").fill("ACME-999");
  check(await until(() => page.getByText("ACME-999 wasn't found").isVisible()), "a number that doesn't exist says so");
  await box("Jira").press("Escape");
  check((await box("Jira").inputValue()) === "" && (await until(async () => JSON.stringify(await rows("Jira")) === JSON.stringify(before))), "Escape clears the box and brings the list back");
  check(await page.getByRole("group", { name: "Jira filters" }).isVisible(), "… with its filters");

  // ── Linear ───────────────────────────────────────────────────────────────────────────────────────
  await tab("Linear").click();
  check(await until(async () => (await rows("Linear")).includes("ENG-101")), "Linear's list is loaded");
  await box("Linear").fill("107");
  check(await until(async () => JSON.stringify(await rows("Linear")) === '["ENG-107"]'), "a bare 107 finds ENG-107");
  await box("Linear").fill("eng 107");
  await box("Linear").press("Enter");
  check(await until(async () => (await title()) === "Cache the session list"), "Linear: eng 107 + Enter opens ENG-107");
  await shot("linear-search");
  await box("Linear").press("Escape");

  // ── The chat, both plugins on ────────────────────────────────────────────────────────────────────
  await page.evaluate(() => (window as any).__pv.getState().leavePluginSpace());
  if (!(await panel().isVisible().catch(() => false))) await page.getByRole("tab", { name: /^(Show )?Claude/ }).first().click();
  await send("[[say Fixed ACME-101 and `ENG-107`, encoded as UTF-8. See https://acme.atlassian.net/browse/ACME-120.]]");
  const link = (text: string) => log().locator('a[data-chat-link="ticket"]', { hasText: text }).last();
  check(await until(() => link("ACME-101").isVisible()), "a ticket number in Claude's reply is a link");
  check((await link("ENG-107").isVisible()) && (await link("browse/ACME-120").isVisible()) && !(await link("UTF-8").isVisible()), "… also as code and as the ticket's address; UTF-8 isn't");
  await link("ACME-101").click();
  check(await until(async () => (await title()) === "Fix login redirect"), "a click opens ACME-101 in the app");
  check((await opened()).length === 0, "… and no browser tab");
  await shot("chat-open-in-app");
  await link("ACME-101").click({ button: "right" });
  await menu().waitFor({ timeout: 3000 });
  check(JSON.stringify(await menuLabels()) === JSON.stringify(["Open in Jira", "Open in browser", "Copy key", "Copy link", "Ask Claude about ACME-101"]), `right-click: Open in Jira and Open in browser (${await menuLabels()})`);
  await shot("chat-menu");
  await menu().getByRole("menuitem", { name: "Open in browser" }).click();
  check(await until(async () => (await opened()).at(-1) === "https://acme.atlassian.net/browse/ACME-101"), "Open in browser opens Jira's page");
  await link("ACME-101").focus();
  await page.keyboard.press("Shift+F10");
  check(await until(() => menu().isVisible()), "⇧F10 on the link opens the same menu");
  await page.keyboard.press("Escape");
  await link("ENG-107").click();
  check(await until(async () => (await title()) === "Cache the session list"), "ENG-107 opens in Linear's workspace");

  // ── The plugins off: the browser ─────────────────────────────────────────────────────────────────
  await page.evaluate(() => {
    const c = JSON.parse(localStorage.getItem("pervidere.plugins")!);
    for (const k of Object.keys(c)) c[k].on = false;
    localStorage.setItem("pervidere.plugins", JSON.stringify(c));
  });
  await start();
  if (!(await panel().isVisible().catch(() => false))) await page.getByRole("tab", { name: /^(Show )?Claude/ }).first().click();
  check(!(await tab("Jira").isVisible().catch(() => false)), "both plugins are off");
  check(await until(() => link("ACME-101").isVisible()), "the number is still a link");
  await link("ACME-101").click();
  await link("ENG-107").click();
  check(JSON.stringify(await opened()) === JSON.stringify(["https://acme.atlassian.net/browse/ACME-101", "https://linear.app/acme/issue/ENG-107"]), `clicks open the tickets' pages in the browser (${await opened()})`);
  await link("ACME-101").click({ button: "right" });
  await menu().waitFor({ timeout: 3000 });
  check((await menuLabels())[0] === "Open in browser", "right-click starts with Open in browser");
  await page.keyboard.press("Escape");

  // ── No plugin ever connected: the links from Settings ────────────────────────────────────────────
  await send("[[say Next is SHOP-12.]]");
  check(!(await link("SHOP-12").isVisible()), "an unknown project's number is plain text");
  await page.evaluate(() => (window as any).__pv.getState().setSettingsOpen(true, "Project"));
  const settings = page.getByRole("dialog", { name: "Settings" });
  const field = settings.getByRole("textbox", { name: "Ticket links" });
  await field.fill("shop.atlassian.net");
  await field.press("Enter");
  check(await until(() => settings.getByText("Not a ticket's link: shop.atlassian.net").isVisible()), "Settings says what isn't a ticket's link");
  await field.fill("https://shop.atlassian.net/browse/SHOP-1");
  await field.press("Enter");
  await field.scrollIntoViewIfNeeded();
  await shot("settings");
  await page.keyboard.press("Escape");
  check(await until(() => link("SHOP-12").isVisible()), "with a link pasted in Settings, SHOP-12 is a link");
  await link("SHOP-12").click();
  check((await opened()).at(-1) === "https://shop.atlassian.net/browse/SHOP-12", "… to its page in the browser");
} catch (e) {
  check(false, `threw: ${(e as Error).stack}`);
  await shot("threw");
}
check(errors.length === 0, `no console errors (${errors.join(" | ").slice(0, 600)})`);
if (failures) console.log(serverLog.split("\n").slice(-20).join("\n"));
await browser.close();
console.log(failures ? `${failures} failed` : "all passed");
process.exit(failures ? 1 : 0);
