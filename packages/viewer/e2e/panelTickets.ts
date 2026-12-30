/**
 * Jira and Linear tickets in a custom panel, end to end (contracts IDE-140 … IDE-142, IDE-93): a panel that
 * names a plugin's source while the plugin is off, turned on, searched by status in the fake Jira and Linear
 * (PERVIDERE_FAKE_NET=1 behind the real proxy, PERVIDERE_FAKE_KEYCHAIN=1), a ticket row's click and menu, and
 * what the fake assistant (PERVIDERE_FAKE_AGENT=1) is told. Own dev server on PORT (default 5653), an empty
 * plugins folder (Jira and Linear are built in), HOME in the temp folder. KEEP=1 leaves both.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/panelTickets.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { fixtureLogin, sessionFetch, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5653);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-tickets-e2e-")));
const home = join(tmp, "home");
const proj = join(tmp, "proj");
const pluginsDir = join(tmp, "plugins");
mkdirSync(home);
mkdirSync(pluginsDir);
cpSync(join(repo, "packages/fixtures/react-app"), proj, { recursive: true, filter: (src) => !src.includes(".explorer") });
const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.test", ...args], { cwd: proj, encoding: "utf8" }).trim();
git("init", "-q", "-b", "main");
git("add", "-A");
git("commit", "-q", "-m", "init");
const snapshots = join(tmp, "snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), proj, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });
// a panel written before Jira was turned on: tickets in review, and how many of mine are open
const SRC = "plugin:jira/issues";
mkdirSync(join(proj, ".claude/panels"), { recursive: true });
const panelFile = (name: string) => join(proj, ".claude/panels", `${name}.json`);
writeFileSync(
  panelFile("in-review"),
  JSON.stringify({
    name: "in-review",
    title: "In review",
    icon: "ticket",
    blocks: [
      { type: "count", items: [{ label: "Mine, open", source: SRC, where: { mine: true, open: true } }] },
      { type: "list", source: SRC, title: "In review", where: { status: "In Review" }, empty: "Nothing in review" },
      { type: "table", source: SRC, title: "Mine", columns: ["key", "status", "priority", "updated"], where: { mine: true }, limit: 10 },
    ],
  }),
);
// one that names what a plugin's source doesn't have: never drawn
writeFileSync(panelFile("bad-ticket"), JSON.stringify({ name: "bad-ticket", title: "Bad", blocks: [{ type: "table", source: SRC, columns: ["key", "token"] }] }));

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
  cwd: repo,
  env: { ...process.env, HOME: home, PERVIDERE_SNAPSHOTS: snapshots, PERVIDERE_PLUGINS_DIR: pluginsDir, PERVIDERE_FAKE_NET: "1", PERVIDERE_FAKE_KEYCHAIN: "1", PERVIDERE_FAKE_AGENT: "1" },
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
await signIn(server, proj);

type LogEntry = { host: string; path: string; query?: string; variables?: Record<string, any>; jql?: string };
const netLog = async () => ((await (await sessionFetch(`${url}api/plugins/fake-net/log`)).json()) as { log: LogEntry[] }).log;
const plugins = ((await (await sessionFetch(`${url}api/plugins`)).json()) as { plugins: { id: string; integrity: string }[] }).plugins;
const integrity = (id: string) => plugins.find((p) => p.id === id)!.integrity;

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page: Page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: outDir ? 2 : 1, httpCredentials: fixtureLogin(url) });
await page.addInitScript(() => {
  try {
    if (!localStorage.getItem("pervidere.agentOpen")) localStorage.setItem("pervidere.agentOpen", "false");
    (window as any).__opened = [];
    window.open = ((u: string) => ((window as any).__opened.push(String(u)), null)) as typeof window.open;
  } catch {
    /* a plugin's sandboxed frame */
  }
});
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && !/Content Security Policy|violates the following|Failed to load resource/i.test(m.text()) && errors.push(m.text()));
const outward: string[] = [];
const drafts: string[] = [];
page.on("request", (r) => {
  if (!r.url().startsWith(url) && !r.url().startsWith("data:") && !r.url().startsWith("blob:") && !r.url().startsWith("about:")) outward.push(r.url());
  if (r.url().endsWith("/api/panels/draft")) drafts.push(r.postData() ?? "");
});
let failures = 0;
const fail = (msg: string) => {
  failures++;
  console.error(`✖ ${msg}`);
  process.exitCode = 1;
};
const ok = (msg: string) => console.log(`✓ ${msg}`);
const check = (cond: unknown, msg: string) => (cond ? ok(msg) : fail(msg));
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));
const until = async (fn: () => Promise<unknown>, ms = 10000) => {
  for (let t = 0; t < ms; t += 200) {
    if (await fn().catch(() => false)) return true;
    await page.waitForTimeout(200);
  }
  return false;
};
const menuItems = async (close = true) => {
  await page.getByRole("menu").first().waitFor({ timeout: 3000 });
  const items = (await page.getByRole("menuitem").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
  if (close) {
    await page.keyboard.press("Escape");
    await page.getByRole("menu").first().waitFor({ state: "detached", timeout: 3000 }).catch(() => {});
  }
  return items;
};
const has = (items: string[], re: RegExp) => items.some((t) => re.test(t));
const view = (key: string) => page.locator(`.pv-cpanel[data-panel="${key}"]`);
const showPanel = (key: string) => page.evaluate(async (k) => (await import(/* @vite-ignore */ "/src/lib/viewContainers.ts" as string)).revealView(`panel:${k}`), key);
const settings = () => page.getByRole("dialog", { name: "Settings" });
const pluginRow = (name: string) => settings().getByRole("listitem", { name });
const save = (id: string, body: Record<string, string>) =>
  page.evaluate(async ([i, integ, b]) => (await fetch("/api/plugins/secrets/set", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: i, integrity: integ, ...(b as object) }) })).status, [id, integrity(id), body] as const);
async function turn(name: string, on: boolean) {
  await page.evaluate(() => (window as any).__pv.getState().setSettingsOpen(true, "Plugins"));
  await pluginRow(name).waitFor({ timeout: 8000 });
  const label = new RegExp(`^Turn ${name} (on|off)$`);
  await pluginRow(name).scrollIntoViewIfNeeded();
  await pluginRow(name).getByRole("switch", { name: label }).or(pluginRow(name).getByRole("checkbox", { name: label })).first().click({ force: true });
  if (on) {
    const allow = page.getByRole("dialog", { name: `Allow ${name}` });
    await allow.waitFor({ timeout: 5000 });
    await allow.getByRole("button", { name: "Allow and turn on" }).click();
    await allow.waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  }
  await page.keyboard.press("Escape");
  await settings().waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
}
const ask = async (words: string) => {
  await page.evaluate(async () => (await import(/* @vite-ignore */ "/src/lib/panels.ts" as string)).openPanelDialog({ mode: "new" }));
  const dialog = page.getByRole("dialog");
  await dialog.locator("textarea").waitFor({ timeout: 5000 });
  const hint = (await dialog.innerText()).replace(/\s+/g, " ");
  await dialog.locator("textarea").fill(words);
  await dialog.getByRole("button", { name: /Make panel/ }).click();
  return hint;
};

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 30000 });
  await page.waitForFunction(() => document.querySelector('[data-activity-bar] [data-view="panel:project/in-review"]'), null, { timeout: 15000 });

  // ── the plugin is off: the panel is a panel, and says what to do ──
  await showPanel("project/in-review");
  const p = view("project/in-review");
  await p.waitFor({ timeout: 10000 });
  check(await until(async () => (await p.locator('[data-block="list"]').innerText()).includes("Jira is off. Turn it on in Settings › Plugins")), "IDE-141 with Jira off the block says so and where to turn it on");
  check(!(await p.locator('[data-kind="plugin"]').count()) && !(await netLog()).length, "… and nothing was asked of Jira");
  check(!(await page.locator('[data-activity-bar] [data-view="panel:project/bad-ticket"]').count()), "IDE-140 a recipe naming a field the plugin's source doesn't have is not a panel");
  const before = await ask("[[never]] x");
  check(!before.includes("Jira: Tickets") && before.includes("Turn on Jira or Linear"), "the New panel dialog doesn't offer tickets while no tracker is on, and says how to get them");
  await page.getByRole("dialog").getByRole("alert").waitFor({ timeout: 10000 });
  check(drafts.length === 1 && !drafts[0]!.includes("plugin:"), "IDE-142 the assistant isn't told of a plugin that is off");
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "detached", timeout: 5000 }).catch(() => {});

  // ── turned on and connected: the blocks fill by themselves ──
  check((await save("jira", { name: "api-token", value: "jira_tok_test", host: "acme.atlassian.net", username: "bart@acme.test" })) === 200, "the fake Jira's site and token are saved");
  await turn("Jira", true);
  const list = p.locator('[data-block="list"]');
  check(await until(async () => (await list.locator('[data-kind="plugin"]').count()) === 1), "IDE-141 turning Jira on fills the panel without a Refresh");
  const row = list.locator('[data-kind="plugin"]').first();
  const rowText = (await row.innerText()).replace(/\s+/g, " ");
  check((await row.getAttribute("data-row")) === "ACME-101" && rowText.includes("ACME-101") && rowText.includes("In Review") && rowText.includes("Fix login redirect"), `IDE-140 the row is drawn by the app: number, status, title (${rowText})`);
  const jqls = (await netLog()).map((e) => e.jql ?? "");
  check(jqls.some((j) => /^status in \((10002|"In Review")\) ORDER BY updated DESC$/.test(j)), `IDE-141 the status was searched for in Jira itself (${jqls.filter((j) => j.startsWith("status in")).join(" | ")})`);
  check(jqls.includes("assignee = currentUser() AND statusCategory != 3 ORDER BY updated DESC") && jqls.includes("assignee = currentUser() ORDER BY updated DESC"), "… and so were my open tickets and my tickets, each block's own ask");
  const table = p.locator('[data-block="table"]');
  await table.locator('tr[data-kind="plugin"]').first().waitFor({ timeout: 10000 });
  check((await table.locator("th").allInnerTexts()).join("|") === "Number|Status|Priority|Updated", "the table's columns are the plugin's declared names");
  check((await table.locator('tr[data-kind="plugin"]').count()) >= 4, "my tickets are in the table");
  const fit = await table.locator(".pv-cpanel__tablewrap").evaluate((el) => ({ box: el.clientWidth, content: el.scrollWidth, stacked: !!el.querySelector("table[data-stacked]"), right: Math.max(...[...el.querySelectorAll("td, td span")].map((c) => c.getBoundingClientRect().right)), edge: el.getBoundingClientRect().right }));
  check(fit.content <= fit.box && fit.right <= fit.edge + 0.5, `LOOK-R30 the table is not wider than its panel (${fit.content} in ${fit.box})`);
  check(fit.stacked && /Priority\s+High/.test(await table.locator('tr[data-kind="plugin"]').first().innerText()), "LOOK-R30 its columns didn't fit, so each row is stacked with the columns' names");
  const count = (await p.locator(".pv-cpanel__count").first().innerText()).replace(/\s+/g, " ");
  check(/^[1-9]\d* Mine, open/.test(count), `the count says how many of mine are open (${count})`);
  check(!(await p.locator("img, iframe, a[href]").count()), "IDE-140 the panel holds no image, frame or link of the plugin's");
  await shot("tickets-panel");

  // ── a ticket row: its menu, the keyboard, a click ──
  await row.click({ button: "right" });
  const menu = await menuItems();
  check(has(menu, /^Open in Jira/) && has(menu, /^Copy/) && has(menu, /^Open in browser/) && has(menu, /^Ask (Claude|Codex|Gemini) about this ticket/) && !has(menu, /Open in editor/i), `IDE-93 a ticket row has its menu (${menu.join(" · ")})`);
  await row.focus();
  await page.keyboard.press("Shift+F10");
  check(has(await menuItems(), /^Open in Jira/), "IDE-93 ⇧F10 opens the focused ticket's menu");
  await row.click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Open in browser/ }).click();
  check(await until(async () => ((await page.evaluate(() => (window as any).__opened)) as string[]).includes("https://acme.atlassian.net/browse/ACME-101")), "Open in browser goes to the ticket on the saved Jira site, and nowhere else");
  await row.click();
  check(await until(async () => (await page.getByRole("tab", { name: /ACME-101/ }).count()) > 0), "IDE-93 a click opens the ticket's tab in Jira's workspace, inside the app");
  check(await until(async () => (await page.locator(".pv-pdoc, [data-ticket], .pv-pview__doc").first().innerText().catch(() => "")).includes("Fix login redirect") || (await page.getByRole("heading", { name: /Fix login redirect/ }).count()) > 0), "… and the ticket's document loads there");
  // the workspace shows Jira's own list in the left panel's top place, as for a ticket opened from the chat
  check((await page.locator('[data-activity-bar] [data-view="panel:project/in-review"]').count()) === 1, "the panel keeps its icon in the side bar while the ticket is open");
  await shot("tickets-opened");

  // ── asked of an assistant: it is told the names, never a ticket ──
  const hint = await ask('Code review [[tickets]] status "Code Review"');
  check(hint.includes("Jira: Tickets"), "the New panel dialog lists Jira's tickets once Jira is on");
  await view("project/code-review").waitFor({ timeout: 15000 });
  const sent = JSON.parse(drafts.at(-1)!) as { sources?: string[]; hints?: Record<string, Record<string, string[]>> };
  check(sent.sources?.join() === SRC && ["In Review", "Code Review", "QA"].every((n) => sent.hints?.[SRC]?.status?.includes(n)) && sent.hints?.[SRC]?.project?.includes("ACME"), `IDE-142 the assistant is told Jira's source and the names of its statuses and projects (${JSON.stringify(sent.hints?.[SRC]?.status)})`);
  check(!/ACME-1\d\d|Fix login redirect|Cache the session list|bart@acme\.test|jira_tok/.test(drafts.at(-1)!), "IDE-142 … and no ticket, title, email or token");
  const made = JSON.parse(readFileSync(panelFile("code-review"), "utf8"));
  check(made.blocks.length === 1 && made.blocks[0].source === SRC && made.blocks[0].where.status === "Code Review", "the saved recipe names the plugin's source and the status asked for");
  const cr = view("project/code-review");
  check(await until(async () => (await cr.locator('[data-kind="plugin"]').count()) === 1 && (await cr.locator('[data-kind="plugin"]').getAttribute("data-row")) === "ACME-107"), "IDE-141 the new panel lists the ticket in Code Review");

  // ── Linear the same way ──
  check((await save("linear", { name: "api-key", value: "lin_api_test" })) === 200, "the fake Linear's key is saved");
  await turn("Linear", true);
  const both = await ask('All [[tickets]] status "In Progress"');
  check(both.includes("Jira: Tickets") && both.includes("Linear: Tickets"), "with both on, the dialog lists both trackers' tickets");
  await view("project/all").waitFor({ timeout: 15000 });
  const all = view("project/all");
  const lin = all.locator('[data-block="list"][data-source="plugin:linear/issues"]');
  check(await until(async () => (await lin.locator('[data-kind="plugin"]').count()) === 2), "IDE-141 Linear's tickets In Progress are listed (ENG-101, ENG-107)");
  check((await lin.locator('[data-kind="plugin"]').first().innerText()).replace(/\s+/g, " ").includes("ENG-1"), "… drawn the same way: number, status, title");
  const told = JSON.parse(drafts.at(-1)!) as { sources?: string[]; hints?: Record<string, Record<string, string[]>> };
  check(told.sources?.join() === `${SRC},plugin:linear/issues` && told.hints?.["plugin:linear/issues"]?.status?.includes("In Progress"), "IDE-142 the assistant was told both sources and Linear's status names");
  const asked = (await netLog()).filter((e) => e.host === "api.linear.app" && e.query === "issues" && e.variables?.filter?.state?.name);
  check(asked.some((e) => JSON.stringify(e.variables!.filter.state.name) === '{"in":["In Progress"]}'), "IDE-141 Linear was asked for that status by name, as a variable");
  await lin.locator('[data-kind="plugin"]').first().click();
  check(await until(async () => (await page.getByRole("tab", { name: /ENG-10[17]/ }).count()) > 0), "IDE-93 a Linear row opens its tab in Linear's workspace");
  await shot("tickets-both");

  // ── turned off again ──
  await turn("Jira", false);
  await showPanel("project/all");
  await all.waitFor({ timeout: 10000 });
  check(await until(async () => (await all.locator(`[data-block="list"][data-source="${SRC}"]`).innerText({ timeout: 1000 })).includes("Jira is off")), "IDE-141 turning Jira off empties its block, with the reason; Linear's stays");
  check((await lin.locator('[data-kind="plugin"]').count()) === 2, "… Linear's rows are still there");
  check(outward.length === 0, `the page itself asked nothing outside the app${outward.length ? `: ${outward.slice(0, 3).join(" ")}` : ""}`);
} catch (e) {
  fail(`unexpected: ${(e as Error).message}`);
  await shot("failure");
} finally {
  check(errors.length === 0, `no console errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);
  await browser.close();
  if (failures) console.error(`${failures} failed${serverLog.includes("Error") ? `\n${serverLog.slice(-2000)}` : ""}`);
  else console.log("all passed");
  process.exit(process.exitCode ?? 0);
}
