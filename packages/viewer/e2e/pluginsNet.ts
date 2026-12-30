/**
 * Plugins that talk to issue trackers, end to end (spec F0–F7 with review A1–A16, design §1–§18),
 * driven by the harness: PERVIDERE_FAKE_NET=1 (a fake Linear world behind the real proxy and its checks),
 * PERVIDERE_FAKE_KEYCHAIN=1 (an in-memory keychain), PERVIDERE_FAKE_AGENT=1. It sets everything up itself: a copy
 * of packages/fixtures/next-app in a temp folder made a git repo, the fixtures in
 * packages/fixtures/plugins-net copied to `<tmp>/plugins` (__ORIGIN__ filled in), Linear and Jira as the app's
 * built-in plugins (the repo's plugins/, as `bun run dev` finds them: not copied),
 * a scan, and a dev server on PORT (default 5199) — stopped at the end by its PID (process group).
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/pluginsNet.ts [outDir]
 * KEEP=1 leaves the server and the folder for a look afterwards.
 */
import { closeFilter, openFilter } from "./filterMenu.ts";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { fixtureLogin, sessionFetch, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5199);
const origin = `http://localhost:${port}`;
const url = `${origin}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";

// ── Setup ────────────────────────────────────────────────────────────────────────────────────────
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-plugins-net-e2e-")));
const proj = join(tmp, "next-app");
cpSync(join(repo, "packages/fixtures/next-app"), proj, { recursive: true, filter: (src) => !src.includes(".explorer") });
writeFileSync(join(proj, ".gitignore"), ".explorer\n");
const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.test", ...args], { cwd: proj, encoding: "utf8" }).trim();
git("init", "-q", "-b", "main");
git("add", "-A");
git("commit", "-q", "-m", "init");
const pluginsDir = join(tmp, "plugins");
const copy = (from: string, to: string) => {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    const src = join(from, name);
    const dst = join(to, name);
    if (statSync(src).isDirectory()) copy(src, dst);
    else writeFileSync(dst, readFileSync(src, "utf8").replaceAll("__ORIGIN__", origin));
  }
};
copy(join(repo, "packages/fixtures/plugins-net"), pluginsDir);
// Linear and Jira aren't copied: they are built in (the repo's plugins/), as for a user with a fresh plugins folder
const snapshots = join(proj, ".explorer", "snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), proj, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
  cwd: repo,
  env: { ...process.env, PERVIDERE_SNAPSHOTS: snapshots, PERVIDERE_PLUGINS_DIR: pluginsDir, PERVIDERE_FAKE_NET: "1", PERVIDERE_FAKE_KEYCHAIN: "1", PERVIDERE_FAKE_AGENT: "1" },
  detached: true,
  stdio: ["ignore", "pipe", "pipe"],
});
console.log(`(server pid ${server.pid})`);
let serverLog = "";
server.stdout!.on("data", (d) => (serverLog += d));
server.stderr!.on("data", (d) => (serverLog += d));
const stopServer = () => {
  if (keep) return console.log(`(KEEP=1: server pid ${server.pid} on ${url}, project ${proj})`);
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(tmp, { recursive: true, force: true });
};
process.on("exit", stopServer);
await signIn(server, proj);

let failures = 0;
const fail = (msg: string) => {
  failures++;
  console.error(`✖ ${msg}`);
  process.exitCode = 1;
};
const ok = (msg: string) => console.log(`✓ ${msg}`);
const check = (cond: unknown, msg: string) => (cond ? ok(msg) : fail(msg));

type LogEntry = { host: string; method: string; path: string; headers: string[]; userAgent?: string; key?: string; query?: string; variables?: Record<string, any>; emailOk?: boolean; jql?: string };
const netLog = async () => ((await (await sessionFetch(`${url}api/plugins/fake-net/log`)).json()) as { log: LogEntry[] }).log;
const linearLog = async () => (await netLog()).filter((e) => e.host === "api.linear.app");

// ── The API, from Bun ────────────────────────────────────────────────────────────────────────────
type Info = { id: string; errors: string[]; integrity: string; manifest?: { network?: { hosts: string[] }; links?: string[]; secrets?: { id: string; hosts: string[]; header: string; format?: string }[]; permissions?: string[] } };
const list = (await (await sessionFetch(`${url}api/plugins`)).json()) as { plugins: Info[]; test?: { net?: boolean; keychain?: boolean } };
check(list.test?.net === true && list.test?.keychain === true, "F0 both flags set exactly to 1: the list says test mode for net and keychain");
const byId = new Map(list.plugins.map((p) => [p.id, p]));
check(["linear", "net-hostile", "no-net", "jira"].every((id) => byId.get(id)?.errors.length === 0), "F1 linear, net-hostile, no-net and jira are valid");
const linear = byId.get("linear")!;
const forged = await sessionFetch(`${url}api/plugins/fetch`, { method: "POST", headers: { "Content-Type": "application/json", Origin: "null" }, body: JSON.stringify({ id: "linear", integrity: linear.integrity, url: "https://api.linear.app/graphql" }) });
check(forged.status === 403, "F2.11 /api/plugins/fetch with Origin: null → 403");
const changed = await sessionFetch(`${url}api/plugins/fetch`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: "linear", integrity: "sha256-nope", url: "https://api.linear.app/graphql", method: "POST", body: "{}" }) });
check(changed.status === 409, "F2.11 a wrong integrity → 409 changed");

// ── The browser ──────────────────────────────────────────────────────────────────────────────────
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const context = await browser.newContext({ viewport: { width: 1500, height: 920 }, httpCredentials: fixtureLogin(url) });
const page = await context.newPage();
const errors: string[] = [];
const requests: string[] = [];
context.on("request", (r) => requests.push(r.url()));
page.on("pageerror", (e) => errors.push(e.message));
const CSP_TEXT = /Content Security Policy|Content-Security-Policy|violates the following/i;
page.on("console", (m) => {
  if (m.type() === "error" && !CSP_TEXT.test(m.text()) && !/Failed to load resource/.test(m.text())) errors.push(m.text());
});
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));
// the fixtures are allowed up front (their consent is the existing dialog); Linear goes through the dialog below
const consentKeys = (m: Info["manifest"]) => [...(m?.network?.hosts ?? []).map((h) => `net:${h}`), ...(m?.links ?? []).map((h) => `link:${h}`), ...(m?.secrets ?? []).map((s) => `secret:${s.id}:${s.hosts.join(",")}:${s.header}:${s.format ?? "{secret}"}`)];
const seeded = Object.fromEntries(["net-hostile", "no-net"].map((id) => [id, { on: true, integrity: byId.get(id)!.integrity, permissions: byId.get(id)!.manifest?.permissions ?? [], hosts: consentKeys(byId.get(id)!.manifest) }]));
await page.addInitScript((consents) => {
  try {
    if (!localStorage.getItem("pervidere.scanMerge")) localStorage.setItem("pervidere.scanMerge", "false");
    if (!localStorage.getItem("pervidere.plugins")) localStorage.setItem("pervidere.plugins", JSON.stringify(consents));
    (window as any).__opened = [];
    window.open = ((u: string) => ((window as any).__opened.push(String(u)), null)) as typeof window.open;
  } catch {
    /* a sandboxed frame */
  }
}, seeded);

const store = <T,>(read: string) => page.evaluate((r) => new Function("s", `return ${r}`)((window as any).__pv.getState()), read) as Promise<T>;
async function open() {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 30000 });
  await page.waitForTimeout(1200);
}
const until = async (fn: () => Promise<unknown>, ms = 8000) => {
  for (let t = 0; t < ms; t += 200) {
    if (await fn().catch(() => false)) return true;
    await page.waitForTimeout(200);
  }
  return false;
};
const notices = () => page.locator(".chakra-alert__title").allInnerTexts();
const dialog = () => page.getByRole("dialog", { name: "Settings" });
const row = (name: string) => dialog().getByRole("listitem", { name });
async function palette(text: string) {
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+Shift+P");
  const input = page.locator(".pv-codev__palette-input");
  await input.waitFor({ timeout: 5000 });
  await input.fill(`>${text}`);
  return page.locator(".pv-codev__palette-item");
}
const linearItem = () => page.getByRole("tab", { name: "Linear · Linear" });
const space = () => page.locator("section.pv-pspace");
const tree = () => page.getByRole("tree", { name: "Linear" });
const treeRow = (text: string) => tree().locator(".pv-pview__row", { hasText: text });
const chip = (label: string) => page.getByRole("group", { name: "Linear filters" }).locator(`.pv-pview__chip[aria-label^="${label}: "]`);
const tab = (kicker: string) => space().locator(".pv-pspace__tab", { hasText: kicker });
const title = () => space().locator(".pv-pdoc__title");

await open();
// the main view as it was before the workspace: Code with a file, to check it comes back exactly
await page.evaluate(() => (window as any).__pv.getState().setViewMode("code"));

// ── Settings › Plugins (design §2) ───────────────────────────────────────────────────────────────
const items = await palette("Manage Plugins");
await items.filter({ hasText: "Plugins: Manage Plugins" }).first().click();
await dialog().waitFor({ timeout: 5000 });
await dialog().getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Plugins", exact: true }).click();
await row("Linear").waitFor({ timeout: 8000 });
check(await dialog().getByText("Test mode: plugin network and keychain are simulated.").isVisible(), "F0.4 the test banner on the Plugins page");
const linearRow = await row("Linear").innerText();
check(["Network: 2 sites", "Uses a saved key", "Creates branches", "Starts assistant threads", "1 view", "Linear API key", "Not set"].every((t) => linearRow.includes(t)), `design §2 Linear's row: network chip, permissions, 1 view, its secret line "Not set"`);
for (const name of ["Linear", "Jira"]) check((await row(name).innerText()).includes("Built in") && (await row(name).getByRole("button", { name: "Remove" }).count()) === 0, `built in: ${name} is listed with Built in and no Remove (the plugins folder has neither)`);
check(!readdirSync(pluginsDir).includes("linear") && !readdirSync(pluginsDir).includes("jira"), "built in: neither is in the plugins folder");
await row("Linear").getByRole("switch", { name: "Turn Linear on" }).or(row("Linear").getByRole("checkbox", { name: "Turn Linear on" })).click({ force: true });
const consent = page.getByRole("dialog", { name: "Allow Linear" });
await consent.waitFor({ timeout: 5000 });
const consentText = await consent.innerText();
check(["Runs its own code, isolated from your files and the rest of the app.", "Connect to these sites", "api.linear.app", "Opens links to linear.app in your browser", "Send your Linear API key to api.linear.app, uploads.linear.app (Authorization header)", "uploads.linear.app", "Create a branch and switch to it", "Start an assistant thread"].every((t) => consentText.includes(t)), "F1 / A1 / A2 the consent shows the sites, the links, the key's site and header");
await consent.getByRole("button", { name: "Allow and turn on" }).click();
await page.keyboard.press("Escape");
await dialog().waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});

// ── The side view and the workspace (design §1, §18) ─────────────────────────────────────────────
check(await until(() => linearItem().isVisible()), "F4.3 the activity bar has \"Linear · Linear\"");
check(await until(() => page.getByRole("tab", { name: "Probes · Net Hostile" }).isVisible()), "F4.3 the fixture's view is in the activity bar too");
const before = await store<{ viewMode: string; treeView: string; tabs: number }>("({ viewMode: s.viewMode, treeView: s.treeView })");
await linearItem().click();
check(await until(() => space().isVisible()), "F7.18 the Linear item enters the workspace over the main area");
check(await page.evaluate(() => !!document.querySelector("section.pv-pspace")?.parentElement?.parentElement?.querySelector("[inert]")), "F7.18 the main column under it is inert (kept mounted)");
check(await until(() => page.getByText("Connect Linear").isVisible()), "F3 no key: the view says Connect Linear");
check((await linearLog()).length === 0, "F3 no request without a key");

// the key (design §3)
await page.getByRole("button", { name: "Set API Key" }).click();
const keyDialog = page.getByRole("dialog", { name: "Linear API key" });
await keyDialog.waitFor({ timeout: 5000 });
const keyText = await keyDialog.innerText();
check(keyText.includes("Asked by Linear 0.3.0") && keyText.includes("Sent only to api.linear.app, uploads.linear.app, in the Authorization header.") && keyText.includes("Test mode: the keychain is simulated."), "design §3 the key dialog: who asks, where it goes, test-mode keychain");
check((await keyDialog.locator("input").count()) === 1 && (await keyDialog.getByText("API key", { exact: true }).count()) === 1 && !keyText.includes("Email") && !keyText.includes("site you enter"), "AC 21 / J20 Linear's dialog keeps one field, API key (no site, no email)");
await keyDialog.getByRole("button", { name: "Save" }).click();
check(await until(() => keyDialog.getByText("Paste the key first.").isVisible()), "design §3 empty → Paste the key first.");
await keyDialog.locator('input[type="password"]').fill("lin_api_test");
await keyDialog.getByRole("button", { name: "Save" }).click();
check(await until(() => treeRow("ENG-101 Fix login redirect").isVisible()), "F7.2 with the key the list shows ENG-101 Fix login redirect");
let log = await linearLog();
check(log.length >= 1 && log.every((e) => e.key === "test" && e.headers.includes("authorization") && e.userAgent === "pervidere-plugin/linear"), "F3.4 the server added the key (Authorization) and the plugin user agent");
check(!requests.some((r) => r.includes("linear.app")), "F2 the page itself never contacts linear.app");
check(await tree().locator(".pv-pview__row", { hasText: "In Progress · 2" }).isVisible(), "design §1 group row In Progress · 2");
const chipNames = () => page.getByRole("group", { name: "Linear filters" }).locator(".pv-pview__chip").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")).join("|"));
await openFilter(page, page.locator(".pv-pview"));
const chipsText = await chipNames();
check(chipsText === "Assignee: Me|Author: Anyone|Status: Open", "F7.8 the Filter menu: Assignee: Me, Author: Anyone, Status: Open");
await shot("list");

// filters (design §14)
let n0 = (await linearLog()).length;
await openFilter(page, page.locator(".pv-pview"));
await chip("Status").click();
await page.getByRole("option", { name: "Done" }).click();
check(await until(() => treeRow("ENG-090").isVisible()), "F7.8 Status → Done shows the completed issue");
log = await linearLog();
const doneReq = log.slice(n0);
check(doneReq.length === 1 && doneReq[0]!.variables?.filter?.state?.type?.eq === "completed" && doneReq[0]!.variables?.people === false, "F7.8 exactly one more request, state.type.eq = completed, no users");
await open();
check(await until(() => page.getByRole("button", { name: "Filter: Done" }).isVisible()), "F7.8 after a reload the Filter button says Done");
await openFilter(page, page.locator(".pv-pview"));
check((await chip("Status").innerText()).includes("Done"), "F7.8 the chip still says Status: Done");
n0 = (await linearLog()).length;
// (the reload restored the workspace; let the start settle)
await page.waitForTimeout(800);
const afterReload = (await linearLog()).filter((e) => e.query === "issues");
check(afterReload.at(-1)?.variables?.filter?.state?.type?.eq === "completed", "F7.8 the first request after the reload already carries the saved filter");
n0 = (await linearLog()).length;
await openFilter(page, page.locator(".pv-pview"));
await chip("Assignee").click();
await page.getByRole("option", { name: "Eve Novak" }).click();
check(await until(() => page.getByText("No issues match these filters").isVisible()), "F7.9 a person with no issues: No issues match these filters");
n0 = (await linearLog()).length;
await page.getByRole("button", { name: "Reset filters" }).click();
check(await until(() => treeRow("ENG-115").isVisible()), "F7.9 Reset filters: the open issues show again");
await openFilter(page, page.locator(".pv-pview"));
const chipsAfter = await chipNames();
check(chipsAfter === "Assignee: Me|Author: Anyone|Status: Open" && (await linearLog()).length - n0 === 1, "F7.9 the chips are back at their defaults, one request");
// keyboard: Tab to the Assignee chip, Enter, type, Enter
await openFilter(page, page.locator(".pv-pview"));
await chip("Assignee").focus();
await page.keyboard.press("Enter");
// (five options: no type-to-filter row; typing jumps to the first match, the listbox's type-ahead)
await until(() => page.evaluate(() => !!document.activeElement?.closest(".pv-pfilter__list, .pv-pfilter__input")));
await page.keyboard.type("uns");
await page.keyboard.press("Enter");
await openFilter(page, page.locator(".pv-pview"));
check(await until(async () => (await chip("Assignee").getAttribute("aria-label"))?.startsWith("Assignee: Unassigned")), "F7.10 keyboard: Assignee → Unassigned");
check(await until(() => page.evaluate(() => document.activeElement?.classList.contains("pv-pview__chip"))), "F7.10 focus is back on the chip");
await openFilter(page, page.locator(".pv-pview"));
await page.getByRole("group", { name: "Linear filters" }).waitFor();
await openFilter(page, page.locator(".pv-pview"));
await chip("Assignee").click();
await page.getByRole("option", { name: "Me", exact: true }).click();
await until(() => treeRow("ENG-101").isVisible());
await page.waitForTimeout(1000);

// ── A ticket (design §15–§16) ────────────────────────────────────────────────────────────────────
n0 = (await linearLog()).length;
await closeFilter(page);
await treeRow("ENG-101 Fix login redirect").click();
check(await until(() => title().innerText().then((t) => t === "Fix login redirect")), "F7.11 ENG-101's ticket opens in the workspace");
const doc = await space().innerText();
log = (await linearLog()).slice(n0);
check(log.length === 1 && log[0]!.query === "issue" && log[0]!.variables?.id === "ENG-101", "F7.11 exactly one issue request, id ENG-101");
const missing = ["In Progress", "Assignee", "Bart", "Steps", "sub-issues · 2", "comments · 3"].filter((t) => !doc.toLowerCase().includes(t.toLowerCase()));
check(!missing.length, `F7.11${missing.length ? ` (missing ${missing.join(", ")})` : ""} status, assignee, the description's heading, sub-issues and comments show`);
// Bart (2026-12-15): a picture on Linear's uploads shows in place, loaded through the app with the key; the page never contacts the host
{
  const pic = space().locator(".pv-pdoc__md .pv-pmd__pic img");
  const loaded = await until(() => pic.evaluate((e) => (e as HTMLImageElement).complete && (e as HTMLImageElement).naturalWidth === 480).catch(() => false));
  const src = (await pic.getAttribute("src")) ?? "";
  check(loaded && src.startsWith("/api/plugins/media?") && !requests.some((r) => r.startsWith("https://uploads.linear.app")) && (await netLog()).some((e) => e.host === "uploads.linear.app" && e.key === "test"), `F4.12 Linear's picture shows (480px wide), through the app with the key (${src.slice(0, 40)}…)`);
}
check((await space().locator('.pv-pdoc__md a[href="https://linear.app/acme/doc/auth"]').count()) === 1 && (await space().locator('.pv-pdoc__md a[data-plugin-link][href*="evil.test"]').count()) >= 1, "F4.12 every web link is a link badge (Bart: ticket text is trusted), linear.app and evil.test alike");
check((await space().locator(".pv-pdoc__md b").count()) === 0 && doc.includes("<b>raw html stays text</b>"), "F4.12 raw HTML stays text");
{
  // Bart 2026-12-16: Linear's mentions (a profile link, a bare @name of a listed person) are pills; you twice (description + comment)
  const names = await space().locator(".pv-pdoc__md .pv-pmd__mention").evaluateAll((els) => els.map((e) => `${e.textContent}${e.hasAttribute("data-you") ? "*" : ""}`));
  check(names.join("|") === "@Bart Kowalski*|@dana|@bart*" && (await space().locator(".pv-pdoc__youchip").innerText()).includes("Mentions you · 2"), `Linear mentions: ${names.join(", ")}; Mentions you · 2`);
  await space().locator(".pv-pdoc__md .pv-pmd__mention[data-you]").first().click({ button: "right" });
  const t = (await page.locator("[role=menu]").last().innerText()).replace(/\s+/g, " ");
  check(t.includes("Next mention of you") && t.includes("Previous mention of you") && t.includes("Copy name"), `Linear mentions: right-click with two of you: Next and Previous (${t.slice(0, 120)})`);
  await page.keyboard.press("Escape");
}

check(await tab("ENG-101").isVisible(), "F7.11 the strip has a tab ENG-101");
check((await page.locator(".pv-viewswitch").filter({ visible: true }).count()) === 0, "F7.18 no view switch is visible in the workspace");
n0 = (await linearLog()).length;
await treeRow("ENG-101 Fix login redirect").click();
await page.waitForTimeout(500);
check((await linearLog()).length === n0, "F7.11 clicking it again: no request");
// the link line and the stuck bar (owner binding 3, 4)
const link = space().locator("a.pv-pdoc__link").first();
check((await link.innerText()).includes("Open in browser") && (await link.innerText()).includes("linear.app"), "F7.15 the link line reads Open in browser + linear.app");
await link.click();
check((await page.evaluate(() => (window as any).__opened as string[])).some((u) => u.startsWith("https://linear.app/acme/issue/ENG-101")), "F7.15 the link opens the ticket in a new browser tab (window.open), the app stays");
// (a short window, so the fake ticket is taller than its scroll area)
await page.setViewportSize({ width: 1500, height: 560 });
await page.waitForTimeout(300);
await space().locator(".pv-pdoc__scroll").evaluate((el) => el.scrollTo(0, 400));
const stuckShown = await until(() => space().locator(".pv-pdoc__scroll[data-stuck]").count().then((c) => c === 1));
check(stuckShown, "F7.15 scrolled: the compact bar shows");
const stuck = await space().locator(".pv-pdoc__stuck").innerText();
check(["Status", "In Progress", "Assignee", "Bart", "Priority", "High", "Author", "Dana Kim"].every((t) => stuck.includes(t)) && !stuck.includes("Labels") && !stuck.includes("Fix login redirect"), "F7.15 it holds Status, Assignee, Priority, Author only");
await space().locator(".pv-pdoc__scroll").evaluate((el) => el.scrollTo(0, 0));
check(await until(() => space().locator(".pv-pdoc__scroll[data-stuck]").count().then((c) => c === 0)), "F7.15 back at the top: it's gone");
await page.setViewportSize({ width: 1500, height: 920 });
await shot("ticket");

// tabs and restore (F7.14)
await treeRow("ENG-107").click();
await until(() => title().innerText().then((t) => t === "Cache the session list"));
await treeRow("ENG-112").click();
await until(() => title().innerText().then((t) => t === "Empty state for search"));
await tab("ENG-107").click({ button: "middle" });
check(await until(async () => (await space().locator(".pv-pspace__tab").count()) === 2), "F7.14 middle click closes ENG-107: 2 tabs");
await open();
check(await until(() => space().isVisible()), "F7.14 after a reload the workspace is back");
await until(async () => (await space().locator(".pv-pspace__tab").count()) === 2);
n0 = (await linearLog()).filter((e) => e.query === "issue").length;
check(await until(() => title().innerText().then((t) => t === "Empty state for search")), "F7.14 the shown tab ENG-112 loads");
const issueAfter = (await linearLog()).filter((e) => e.query === "issue");
check(issueAfter.length >= 1 && issueAfter.at(-1)!.variables?.id === "ENG-112", "F7.14 the reload fetched only the shown tab (ENG-112)");
const issuesBefore = issueAfter.length;
await tab("ENG-101").click();
check(await until(() => title().innerText().then((t) => t === "Fix login redirect")), "F7.14 ENG-101's tab loads on first show");
check((await linearLog()).filter((e) => e.query === "issue").length === issuesBefore + 1, "F7.14 one more request");
await tab("ENG-112").click();
await tab("ENG-101").click();
check((await linearLog()).filter((e) => e.query === "issue").length === issuesBefore + 1, "F7.14 back and forth between loaded tabs: none");

// the status bar in the workspace (D54): the hidden view's counts and tools go
const statusText = () => page.getByRole("toolbar", { name: "Status bar" }).innerText();
check(!/\d files · [\d,]+ elements/.test(await statusText()), "D54 inside the workspace the status bar has no file / element counts (fix round 2)");
// the ticket keeps its scroll across leave / enter (D58: the workspace stays mounted, hidden)
await page.setViewportSize({ width: 1500, height: 560 });
await page.waitForTimeout(300);
await space().locator(".pv-pdoc__scroll").evaluate((el) => el.scrollTo(0, 300));
// focus in the main view before entering: leaving by the item puts it back (design §18)
await linearItem().click();
await until(async () => !(await space().isVisible()));
await page.evaluate(() => {
  // the main column: the first child of the box the (now hidden) workspace layer sits in
  const main = document.querySelector("section.pv-pspace")?.closest("[aria-hidden]")?.parentElement?.firstElementChild;
  const b = [...(main?.querySelectorAll<HTMLElement>("button, [tabindex='0'], input") ?? [])].find((e) => e.offsetParent && !e.closest("[inert]"));
  b?.setAttribute("data-e2e-focus", "");
  b?.focus();
});
check(/\d files · [\d,]+ elements/.test(await statusText()), "D54 out of the workspace the counts are back");
await linearItem().click();
check(await until(() => title().isVisible()), "D58 entered again");
check(await until(() => space().locator(".pv-pdoc__scroll").evaluate((el) => Math.abs(el.scrollTop - 300) < 2)), "D58 the ticket kept its scroll position across leave / enter (fix round 2)");
await linearItem().click();
check(await until(() => page.evaluate(() => !!document.activeElement?.hasAttribute("data-e2e-focus"))), "design §18 leaving by the item: focus goes back to the main view's last focused element (fix round 2)");
await page.setViewportSize({ width: 1500, height: 920 });
await linearItem().click();
await until(() => title().isVisible());

// leaving and coming back (design §18)
await page.keyboard.press("Control+1");
check(await until(async () => !(await space().isVisible())), "F7.18 Ctrl+1 leaves the workspace");
const after = await store<{ viewMode: string; treeView: string }>("({ viewMode: s.viewMode, treeView: s.treeView })");
// (⌘1 is the file's Code view: per-file views)
check(after.viewMode === "code" && after.treeView === before.treeView, `F7.18 leaving restores the side panel (${after.treeView}) and the key's view`);
await page.evaluate(() => (window as any).__pv.getState().setViewMode("code"));
await linearItem().click();
check(await until(() => title().innerText().then((t) => t === "Fix login redirect")), "F7.18 coming back shows the last tab");
check((await linearLog()).filter((e) => e.query === "issue").length === issuesBefore + 1, "F7.18 coming back: no request");
await linearItem().click();
const back = await store<{ viewMode: string; treeView: string; space: unknown }>("({ viewMode: s.viewMode, treeView: s.treeView, space: s.pluginSpace })");
check(back.space === null && back.viewMode === "code" && back.treeView === before.treeView, "F7.18 the active item again leaves: Code and the side panel exactly as before");
await linearItem().click();
await until(() => title().isVisible());

// ── Branch from the ticket (design §4, §17) ──────────────────────────────────────────────────────
await space().getByRole("button", { name: "Create Branch" }).click();
const confirm = page.getByRole("dialog", { name: "Create branch?" });
await confirm.waitFor({ timeout: 5000 });
check((await confirm.locator("[data-branch-create]").getAttribute("data-branch-create")) === "worktree", "Projects panel: a ticket's branch goes to a new worktree by default");
await confirm.getByRole("radio", { name: "This checkout" }).click();
const confirmText = await confirm.innerText();
check(confirmText.includes("Linear wants to create") && confirmText.includes("bartek/eng-101-fix-login-redirect") && confirmText.includes("from main") && confirmText.includes("Linked to ENG-101. The app shows it next to the branch."), "F5 / F7.17 Create branch? names the branch, from main, and the link");
await confirm.getByRole("button", { name: "Create branch" }).click();
check(await until(async () => (await notices()).some((t) => t.includes("Switched to a new branch bartek/eng-101-fix-login-redirect"))), "F5 the app says Switched to a new branch …");
check(git("branch", "--show-current") === "bartek/eng-101-fix-login-redirect", "F5 git is on the new branch");
check(JSON.parse(git("config", "--get", "branch.bartek/eng-101-fix-login-redirect.pervidereissue")).kicker === "ENG-101", "F5.7 the link is in git config");
check(await until(() => page.locator("[data-ticket-chip]").isVisible()), "F7.17 the toolbar shows the ticket chip");
check((await page.locator("[data-ticket-chip]").innerText()).includes("ENG-101"), "F7.17 the chip reads ENG-101");
check(await until(() => space().getByText("created from this ticket.").isVisible()), "F7.17 the header: You're on branch …, created from this ticket.");
check((await space().locator(".pv-pdoc__branch").innerText()).includes("You're on branch bartek/eng-101-fix-login-redirect"), "F7.17 the branch line names the branch");
await page.keyboard.press("Control+1");
await until(async () => !(await space().isVisible()));
n0 = (await linearLog()).filter((e) => e.query === "issue").length;
await page.locator("[data-ticket-chip]").click();
check(await until(() => title().innerText().then((t) => t === "Fix login redirect")), "F7.17 the chip enters the workspace on ENG-101");
check((await linearLog()).filter((e) => e.query === "issue").length === n0, "F7.17 no new issue request");

// ── Create Branch again: the branch exists (F5.6; fix round 1, bug 1) ────────────────────────────
await space().getByRole("button", { name: "Create Branch" }).click();
check(await until(() => confirm.getByText("A branch named bartek/eng-101-fix-login-redirect already exists.").isVisible(), 5000), "F5.6 a second Create Branch: the dialog says A branch named … already exists.");
check(await confirm.locator("[data-branch-create]").isDisabled().catch(() => false), "F5.6 … and its Create button is off");
check(!(await confirm.innerText()).includes("wants to create"), "F5.6 … with the error copy only, no \"wants to create … and switch to it\" (fix round 2)");
if (await confirm.isVisible()) await confirm.getByRole("button", { name: "Cancel" }).click();
check(await until(async () => !(await confirm.isVisible())), "F5.6 Cancel closes it");
check(git("branch", "--show-current") === "bartek/eng-101-fix-login-redirect", "F5.6 git stays on the branch");

// ── A switch made outside the app: the chip follows git status (fix round 1, flaky 1) ────────────
const chipCount = () => page.locator("[data-ticket-chip]").count();
git("switch", "-q", "main");
await page.evaluate(() => window.dispatchEvent(new Event("focus")));
check(await until(async () => (await chipCount()) === 0, 5000), "F7.17 git switch main in a terminal + focus: the ticket chip goes");
check(await until(async () => (await space().locator(".pv-pdoc__branch[data-current]").count()) === 0 && (await space().locator(".pv-pdoc__branch").innerText()).includes("was created from this ticket"), 3000), "F7.17 … and the ticket's line says Branch … was created from this ticket (not You're on branch)");
git("switch", "-q", "bartek/eng-101-fix-login-redirect");
await page.evaluate(() => window.dispatchEvent(new Event("focus")));
check(await until(async () => (await chipCount()) === 1, 5000), "F7.17 switched back outside the app: the chip comes back");
await shot("branch");

// ── Start an assistant thread (design §5) ────────────────────────────────────────────────────────────
await space().getByRole("button", { name: "Start Assistant Thread" }).click();
const newThread = page.getByRole("dialog", { name: /New thread/ });
check(await until(() => newThread.isVisible()), "F6 the New thread dialog opens");
const ntText = await newThread.innerText();
const titleValue = await newThread.locator("input").first().inputValue();
const firstValue = await newThread.locator("textarea").first().inputValue();
check(titleValue === "ENG-101 Fix login redirect" && ntText.includes("From Linear") && firstValue.startsWith("Work on ENG-101: Fix login redirect\nhttps://linear.app/"), "F6 prefilled: title, From Linear, the prompt");
await newThread.getByRole("button", { name: "Cancel" }).click();
await newThread.waitFor({ state: "hidden" }).catch(() => {});

// ── Offline and a Linear that never answers (fix round 1: the fake's lin_api_offline / lin_api_slow) ─
const saveKey = (value: string) => page.evaluate(async ([integrity, v]) => (await fetch("/api/plugins/secrets/set", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: "linear", integrity, name: "api-key", value: v }) })).status, [linear.integrity, value] as const);
const refreshList = async () => {
  const items = await palette("Linear: Refresh");
  await items.filter({ hasText: "Linear: Refresh" }).first().click();
};
check((await saveKey("lin_api_offline")) === 200, "harness: the key is now lin_api_offline");
await refreshList();
check(await until(async () => (await page.getByText("Couldn't reach Linear").count()) > 0 && (await page.getByText("Check your connection, then refresh.").count()) > 0), "D5 offline: Couldn't reach Linear / Check your connection, then refresh.");
check((await linearLog()).at(-1)?.key === "offline", "harness: the request reached the fake as offline");
await saveKey("lin_api_test");
await refreshList();
check(await until(() => treeRow("ENG-101 Fix login redirect").isVisible()), "back online: the list is back");
check((await saveKey("lin_api_slow")) === 200, "harness: the key is now lin_api_slow");
const t0 = Date.now();
await refreshList();
await space().locator(".pv-pdoc__toolbar").getByRole("button", { name: "Refresh" }).click();
check(await until(async () => (await page.getByText("Couldn't reach Linear").count()) > 0, 16000), "D5 Linear never answers: after the request's 10 s the list says Couldn't reach Linear");
check(Date.now() - t0 >= 9000 && (await linearLog()).slice(-2).every((e) => e.key === "slow"), "harness: it took the proxy's timeout and both requests reached the fake as slow");
check(await until(() => space().getByText(/Couldn't refresh: Couldn't reach Linear\. Showing what was loaded at/).isVisible(), 6000), "D35 the loaded ticket keeps its content with Couldn't refresh: Couldn't reach Linear. Showing what was loaded at …");
check(await title().innerText().then((t) => t === "Fix login redirect"), "D35 … the ticket's content stays");
await saveKey("lin_api_test");
await refreshList();
check(await until(() => treeRow("ENG-101 Fix login redirect").isVisible()), "the key works again: the list is back");

// ── A key changed in Settings › Plugins refreshes the view, as the view's own Set does (fix round 1) ─
const settingsKey = async (button: "Forget" | "Set…" | "Replace…", value?: string) => {
  await page.evaluate(() => (window as any).__pv.getState().setSettingsOpen(true, "Plugins"));
  await row("Linear").waitFor({ timeout: 5000 });
  await row("Linear").getByRole("button", { name: button }).click();
  if (value !== undefined) {
    const d = page.getByRole("dialog", { name: "Linear API key" });
    await d.waitFor({ timeout: 5000 });
    await d.locator('input[type="password"]').fill(value);
    await d.getByRole("button", { name: button === "Set…" ? "Save" : "Replace" }).click();
    await d.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
  }
  await page.keyboard.press("Escape");
  await dialog().waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
};
await settingsKey("Replace…", "nope");
check(await until(() => page.getByText("Linear didn't accept the key").first().isVisible()), "fix round 1 Settings › Replace… refreshes Linear's view (no Refresh): a bad key says so");
await settingsKey("Forget");
check(await until(() => page.getByText("Connect Linear").first().isVisible()), "fix round 1 Settings › Forget: Linear's view says Connect Linear (no Refresh)");
const nSet = (await linearLog()).length;
await settingsKey("Set…", "lin_api_test");
check(await until(() => treeRow("ENG-101 Fix login redirect").isVisible()), "fix round 1 Settings › Set…: Linear's list is back (no Refresh)");
check(await until(async () => (await linearLog()).slice(nSet).some((e) => e.key === "test")), "fix round 1 … with a request made with the new key");

// ── The fixtures: refusals from inside (F0.5, F2) ────────────────────────────────────────────────
await page.keyboard.press("Control+1");
let report = await palette("Net Hostile: Report");
await report.filter({ hasText: "Net Hostile: Report" }).first().click();
check(
  await until(async () => (await notices()).some((t) => t.startsWith("Net Hostile: net ")), 15000),
  "F0.5 net-hostile reported",
);
const netText = (await notices()).find((t) => t.startsWith("Net Hostile: net "))?.slice("Net Hostile: net ".length) ?? "{}";
const net = JSON.parse(netText) as Record<string, string>;
check(net.und === "denied" && net.red === "redirect" && net.big === "too_large" && net.reb === "blocked" && net.prv === "blocked" && net.v6 === "blocked" && net.slow === "timeout" && net.hdr === "invalid" && net.sec === "no_secret" && net.oth === "denied" && net.fg !== "ok", `F2 each probe refused with its code: ${netText}`);
await page.waitForTimeout(1200);
report = await palette("No Net: Report");
await report.filter({ hasText: "No Net: Report" }).first().click();
check(await until(async () => (await notices()).some((t) => t.startsWith("No Net: nonet "))), "F0.5 no-net reported");
const noNet = JSON.parse((await notices()).find((t) => t.startsWith("No Net: nonet "))!.slice("No Net: nonet ".length)) as Record<string, string>;
check(noNet.net === "denied" && noNet.has === "denied" && noNet.git === "denied" && noNet.branch === "denied" && noNet.thread === "denied" && noNet.view === "invalid", `F0.5 no-net: every v2 call refused (${JSON.stringify(noNet)})`);
// the fixture's side view: HTML in a label stays text, a bad icon falls back, a url off its sites is dropped
await page.getByRole("tab", { name: "Probes · Net Hostile" }).click();
const probes = page.getByRole("tree", { name: "Probes" });
check(await until(() => probes.locator(".pv-pview__row", { hasText: "<img src=x onerror=alert(1)>" }).isVisible()), "F4.1 HTML in a label stays text");
await probes.locator(".pv-pview__row", { hasText: "Second probe" }).click();
check(await until(async () => (await notices()).some((t) => t.includes("ran row-b b"))), "F4 a row's command runs with {view, row}");

await jiraSection();

// ── Turned off (F4.6) ────────────────────────────────────────────────────────────────────────────
await linearItem().click();
await until(() => space().isVisible());
await page.evaluate(() => (window as any).__pv.getState().setSettingsOpen(true, "Plugins"));
await row("Linear").waitFor({ timeout: 5000 });
check((await row("Linear").innerText()).includes("Saved"), "design §2 the secret line says Saved");
await row("Linear").getByRole("switch", { name: "Turn Linear on" }).or(row("Linear").getByRole("checkbox", { name: "Turn Linear on" })).dispatchEvent("click");
await page.keyboard.press("Escape");
check(await until(async () => !(await linearItem().isVisible()) && !(await space().isVisible())), "F4.6 Linear off: its item goes and the workspace is left");
check(await until(async () => (await page.locator("[data-ticket-chip]").count()) === 1), "F7.17 the chip stays (repo data) while Linear is off");

check(errors.length === 0, `no console errors${errors.length ? `: ${errors.slice(0, 5).join(" | ")}` : ""}`);
await browser.close();
if (failures) console.error(`\n${failures} failed\n${serverLog.split("\n").slice(-20).join("\n")}`);
else console.log("\nAll plugin network checks passed");
process.exit(failures ? 1 : 0);

// ── Jira (Jira spec F0–F5, review A1–A15, design J1–J22), with Linear still on beside it ──────────
async function jiraSection() {
  const jira = byId.get("jira")!;
  const jiraLog = async () => (await netLog()).filter((e) => e.host.endsWith(".atlassian.net"));
  const jiraItem = () => page.getByRole("tab", { name: "Jira · Jira" });
  const jtree = () => page.getByRole("tree", { name: "Jira" });
  // design B rows: key + status on one line and the title under it, so match the row's accessible name
  const jrow = (text: string) => jtree().locator(`.pv-pview__row[aria-label*=${JSON.stringify(text)}]`);
  const jchip = (label: string) => page.getByRole("group", { name: "Jira filters" }).locator(`.pv-pview__chip[aria-label^="${label}: "]`);
  const saveJira = (value: string, host = "acme.atlassian.net", username = "bart@acme.test") =>
    page.evaluate(async ([integrity, v, h, u]) => (await fetch("/api/plugins/secrets/set", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: "jira", integrity, name: "api-token", value: v, host: h, username: u }) })).status, [jira.integrity, value, host, username] as const);
  const refreshJira = async () => {
    const items = await palette("Jira: Refresh");
    await items.filter({ hasText: "Jira: Refresh" }).first().click();
  };

  // Settings › Plugins and the consent (J5, J6, A3)
  await page.evaluate(() => (window as any).__pv.getState().setSettingsOpen(true, "Plugins"));
  await row("Jira").waitFor({ timeout: 8000 });
  const jiraRow = await row("Jira").innerText();
  check(["Network: 2 sites", "Uses a saved key", "Creates branches", "Starts assistant threads", "1 view", "Jira API token", "Not set"].every((t) => jiraRow.includes(t)), "J6 Jira's row: Network: 2 sites (yours and Jira's media service), its secret line Not set");
  check(!(await row("Linear").innerText()).includes("Needs review") && (await row("Linear").innerText()).includes("Network: 2 sites"), "A3 / J20 Linear's row is unchanged after the upgrade (no review asked)");
  await row("Jira").getByRole("switch", { name: "Turn Jira on" }).or(row("Jira").getByRole("checkbox", { name: "Turn Jira on" })).click({ force: true });
  const allow = page.getByRole("dialog", { name: "Allow Jira" });
  await allow.waitFor({ timeout: 5000 });
  const allowText = await allow.innerText();
  check(
    ["Connect to these sites", "api.media.atlassian.com", "Connect to a site you choose, ending in .atlassian.net", "You type it with your token. Through the app, over HTTPS. It can reach nothing else.", "Opens links to", "id.atlassian.com", "Send your Jira API token and email to the Jira site you choose (Authorization header)", "The plugin's code never sees them."].every((t) => allowText.includes(t)),
    `J5 / A3 the consent: Jira's media service, the slot row, links + your site, the secret line (${allowText.replace(/\s+/g, " ").slice(0, 400)})`,
  );
  await allow.getByRole("button", { name: "Allow and turn on" }).click();
  await page.keyboard.press("Escape");
  await dialog().waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});

  // two workspace plugins; Connect Jira (J17, D61)
  check(await until(() => jiraItem().isVisible()), "D61 the activity bar has Jira · Jira");
  check(await linearItem().isVisible(), "D61 … and Linear · Linear still");
  await jiraItem().click();
  check(await until(() => page.getByText("Connect Jira").isVisible()), "AC 22 no site, no token: Connect Jira");
  check(await page.getByText("Enter your Jira site, email and an API token.").isVisible(), "AC 22 … Enter your Jira site, email and an API token.");
  check((await jiraLog()).length === 0, "AC 9 no request before a save");

  // the key dialog (J1–J4, AC 16–18)
  await space().getByRole("button", { name: "Set API Token" }).or(page.getByRole("button", { name: "Set API Token" })).first().click();
  const kd = page.getByRole("dialog", { name: "Jira API token" });
  await kd.waitFor({ timeout: 5000 });
  const names = await kd.locator("input").evaluateAll((els) => els.map((e) => (e as HTMLInputElement).name));
  check(names.join(",") === "pv-plugin-site,pv-plugin-username,pv-plugin-secret", `AC 16 / A14 fields in order: site, email, token (${names.join(",")})`);
  const kdText = await kd.innerText();
  check(["Asked by Jira 0.3.0", "Jira site", "Email", "API token", "Use your organization's own Jira address. The token is sent only there.", "The email of your Atlassian account.", "Where do I find this?", "Sent only to the Jira site you enter, in the Authorization header.", "The token is kept in memory."].every((t) => kdText.includes(t)), "J1 / J2 labels, hints, help link and the destination before a site");
  check(await until(() => page.evaluate(() => (document.activeElement as HTMLInputElement | null)?.name === "pv-plugin-site")), "A14 focus starts on the site");
  await kd.getByRole("button", { name: "Save" }).click();
  const kdErr = await kd.innerText();
  check(["Enter your Jira site first.", "Enter your Atlassian email first.", "Paste the token first."].every((t) => kdErr.includes(t)), "AC 18 empty: one error per field");
  await kd.locator('input[name="pv-plugin-site"]').fill("https://Acme.atlassian.net/jira/software/projects");
  check(await until(() => kd.getByText("Sent only to acme.atlassian.net, in the Authorization header.").isVisible()), "AC 17 / J2 the destination follows the normalised site");
  check((await kd.locator('input[name="pv-plugin-site"]').inputValue()) === "https://Acme.atlassian.net/jira/software/projects", "J2 the typed text isn't rewritten");
  await shot("jira-key-dialog");
  await kd.locator('input[name="pv-plugin-site"]').fill("acme.atlassian.net.evil.com");
  check(await until(() => kd.getByText("The address must end in .atlassian.net. Jira Server and Data Center aren't supported yet.").isVisible()), "J3 a look-alike site: must end in .atlassian.net + Server/DC aren't supported");
  await kd.locator('input[name="pv-plugin-site"]').fill("acme.atlassian.net:8443");
  check(await until(() => kd.getByText("Leave out the port. Jira Cloud sites don't use one.").isVisible()), "J3 a port: Leave out the port. Jira Cloud sites don't use one.");
  await kd.locator('input[name="pv-plugin-site"]').fill("acme.atlassian.net");
  await kd.locator('input[name="pv-plugin-username"]').fill("bart@acme.test");
  await kd.locator('input[name="pv-plugin-secret"]').fill("jira_tok_test");
  check((await jiraLog()).length === 0, "AC 18 nothing was sent while the fields were wrong");
  await kd.locator('input[name="pv-plugin-secret"]').press("Enter");
  check(await until(() => jrow("ACME-101 Fix login redirect").isVisible()), "AC 23 Enter saves; the list shows ACME-101 Fix login redirect");

  // the list (AC 23–24, J7–J9)
  let log = await jiraLog();
  check(log.length >= 3 && log.every((e) => e.host === "acme.atlassian.net" && e.method === "GET" && e.key === "test" && e.emailOk === true && e.headers.includes("authorization") && e.userAgent === "pervidere-plugin/jira"), "AC 7 every request: GET to the saved site, the Basic header added by the server (key test, email ok)");
  check(log.some((e) => e.jql === "assignee = currentUser() AND statusCategory != 3 ORDER BY updated DESC" && e.path.includes("maxResults=50") && e.path.includes("fields=summary%2Cstatus") === false && e.path.includes("fields=summary,status,issuetype,priority,project,assignee,reporter")), "AC 24 the default JQL, maxResults=50 and the list fields");
  check(!log.some((e) => e.path.startsWith("/rest/api/3/search?")), "A15 the removed /rest/api/3/search is never called");
  check(!requests.some((r) => r.includes("atlassian.net")), "the page itself never contacts atlassian.net");
  check((await jrow("ACME · Acme Web, 4").getAttribute("data-section")) === "true", "design B no project: one section ACME · Acme Web with 4");
  {
    const line = jrow("ACME-101 Fix login redirect").locator(".pv-pview__line");
    const [statusColor, iconColor] = await Promise.all([line.locator(".pv-pview__status").evaluate((e) => getComputedStyle(e).color), line.locator("svg").first().evaluate((e) => getComputedStyle(e).color)]);
    check(statusColor === iconColor && (await jrow("ACME-101 Fix login redirect").locator(".pv-pview__title2").innerText()) === "Fix login redirect", `design B two lines; the status takes the icon's colour (${statusColor} / ${iconColor})`);
  }
  check((await jrow("ACME-101 Fix login redirect").innerText()).includes("In Review"), "J8 the row's description is the status name (In Review)");
  await openFilter(page, page.locator(".pv-pview"));
  const jchips = await page.getByRole("group", { name: "Jira filters" }).locator(".pv-pview__chip").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")).join("|"));
  check(jchips === "Project: Any project|Assignee: Me|Author: Anyone|Status: Open", `AC 25 the Filter menu: ${jchips}`);
  let n0 = (await jiraLog()).length;
  await openFilter(page, page.locator(".pv-pview"));
  await jchip("Status").click();
  // each project's statuses, under the project's name (owner feedback): GET /rest/api/3/project/{id}/statuses came with the start
  const started = (await jiraLog()).map((e) => e.path);
  check(["/rest/api/3/project/10000/statuses", "/rest/api/3/project/10100/statuses"].every((x) => started.includes(x)) && (await jiraLog()).some((e) => e.jql === "assignee was currentUser() AND updated >= -365d ORDER BY updated DESC") && !started.includes("/rest/api/3/project/10200/statuses"), "statuses: your projects (issues assigned to you now or before) and each one's statuses on start");
  const stOpts = await page.getByRole("listbox", { name: "Status" }).getByRole("option").allInnerTexts();
  // a long name never wraps onto the next option (Bart's screenshot): every option is one row
  const heights = await page.getByRole("listbox", { name: "Status" }).getByRole("option").evaluateAll((els) => els.map((e) => (e as HTMLElement).offsetHeight));
  const nowrap = await page.locator(".pv-pfilter__label").first().evaluate((e) => getComputedStyle(e).whiteSpace + "/" + getComputedStyle(e).textOverflow);
  check(heights.every((h) => h === 30) && nowrap === "nowrap/ellipsis", `filters: one line per option, long names end in … (${nowrap})`);
  check(["Open", "All To Do", "All In Progress", "All Done", "Any status", "Code Review", "QA", "In Review", "Selected for Development"].every((t) => stOpts.includes(t)) && stOpts.filter((t) => t === "In Progress").length === 2, `statuses: the fixed choices and each project's statuses, In Progress once per project (${stOpts.join(", ")})`);
  check((await page.locator(".pv-pfilter__group", { hasText: "Acme Web" }).isVisible()) && (await page.locator(".pv-pfilter__group", { hasText: "Mobile" }).isVisible()), "statuses: grouped under Acme Web and Mobile");
  await page.getByRole("option", { name: "Code Review", exact: true }).click();
  check(await until(async () => (await jrow("ACME-107 Cache the session list").isVisible()) && !(await jrow("ACME-101").isVisible())), "statuses: Status → Code Review lists ACME-107 only");
  log = (await jiraLog()).slice(n0);
  check(log.length === 1 && log[0]!.jql === "project = 10000 AND assignee = currentUser() AND status = 10004 ORDER BY updated DESC", `statuses: a project's status filters by project and status id (${log.map((e) => e.jql).join(" / ")})`);
  await openFilter(page, page.locator(".pv-pview"));
  check((await jchip("Status").getAttribute("aria-label")) === "Status: Code Review, changed", "statuses: the chip reads Status: Code Review");
  await openFilter(page, page.locator(".pv-pview"));
  check((await jchip("Project").getAttribute("aria-label")) === "Project: Acme Web, changed", "projects: picking a project's status picks the project (Project: Acme Web)");
  await openFilter(page, page.locator(".pv-pview"));
  await jchip("Status").click();
  const ownOpts = await page.getByRole("listbox", { name: "Status" }).getByRole("option").allInnerTexts();
  check(ownOpts.filter((t) => t === "In Progress").length === 1 && (await page.locator(".pv-pfilter__group", { hasText: "In Progress" }).isVisible()) && !(await page.locator(".pv-pfilter__group", { hasText: "Mobile" }).count()), "projects: with a project, its statuses under their category");
  await page.keyboard.press("Escape");
  n0 = (await jiraLog()).length;
  await openFilter(page, page.locator(".pv-pview"));
  await jchip("Project").click();
  {
    const projOpts = await page.getByRole("listbox", { name: "Project" }).getByRole("option").allInnerTexts();
    check(projOpts.join("|") === "Any project|Acme Web|Mobile", `projects: only yours, not the long-named project you never worked in (${projOpts.join(", ")})`);
  }
  await page.getByRole("option", { name: "Any project", exact: true }).click();
  await openFilter(page, page.locator(".pv-pview"));
  check(await until(async () => (await jrow("ACME-101 Fix login redirect").isVisible()) && (await jchip("Status").getAttribute("aria-label")) === "Status: Open"), "projects: Any project drops the project's status (Status: Open)");
  log = (await jiraLog()).slice(n0);
  check(log.length === 1 && log[0]!.jql === "assignee = currentUser() AND statusCategory != 3 ORDER BY updated DESC", "projects: Any project, one search");
  n0 = (await jiraLog()).length;
  await openFilter(page, page.locator(".pv-pview"));
  await jchip("Status").click();
  await page.getByRole("option", { name: "All Done", exact: true }).click();
  check(await until(() => jrow("ACME-120 Old login page").isVisible()), "AC 25 Status → All Done shows ACME-120");
  log = (await jiraLog()).slice(n0);
  check(log.length === 1 && log[0]!.jql === "assignee = currentUser() AND statusCategory = 3 ORDER BY updated DESC", "AC 25 a filter pick: one search, statusCategory = 3 (Done's id)");
  await openFilter(page, page.locator(".pv-pview"));
  await jchip("Assignee").click();
  const people = await page.getByRole("option").allInnerTexts();
  check(people.includes("Dana Kim") && people.includes("Eve Novak") && !people.some((t) => /Bart|Automation|Former/.test(t)), "AC 26 People: Dana and Eve only");
  await page.getByRole("option", { name: "Anyone", exact: true }).click();
  await until(() => jrow("ACME-120").isVisible());
  await openFilter(page, page.locator(".pv-pview"));
  await jchip("Status").click();
  await page.getByRole("option", { name: "Any status", exact: true }).click();
  check(await until(() => jrow("Issues updated in the last year").isVisible()), "AC 25 / J9 Anyone + Anyone + Any status: the last-year row");
  check((await jiraLog()).at(-1)?.jql === "updated >= -365d ORDER BY updated DESC", "AC 25 … and the bounded JQL");
  await openFilter(page, page.locator(".pv-pview"));
  await page.getByRole("group", { name: "Jira filters" }).waitFor();
  await openFilter(page, page.locator(".pv-pview"));
  await jchip("Assignee").click();
  await page.getByRole("option", { name: "Me", exact: true }).click();
  await until(() => jrow("ACME-120").isVisible());
  await openFilter(page, page.locator(".pv-pview"));
  await jchip("Status").click();
  await page.getByRole("option", { name: "Open", exact: true }).click();
  await until(async () => !(await jrow("ACME-120").isVisible()) && (await jrow("ACME-101").isVisible()));
  await page.waitForTimeout(600);

  // the ticket (AC 30–35, J13–J16)
  await closeFilter(page);
  n0 = (await jiraLog()).length;
  await jrow("ACME-101 Fix login redirect").click();
  check(await until(() => title().innerText().then((t) => t === "Fix login redirect")), "AC 30 ACME-101 opens in a ticket tab");
  await page.waitForTimeout(300);
  // the ticket's pictures come through the media route: leave them out of the count
  log = (await jiraLog()).slice(n0).filter((e) => !e.path.startsWith("/rest/api/3/attachment/"));
  check(log.length === 2 && log.some((e) => e.path.startsWith("/rest/api/3/issue/ACME-101?fields=")) && log.some((e) => e.path === "/rest/api/3/issue/ACME-101/comment?orderBy=-created&maxResults=30"), "A9 two requests: the issue and its comments");
  const jdoc = await space().innerText();
  const want = ["ACME-101", "In Review", "Bart Kowalski", "High", "Dana Kim", "Bug", "auth", "regression", "Web", "ACME-90 Sign-in rework", "Steps", "Sub-tasks · 2", "Comments · 3", "ACME-102 Keep ?next= on refresh", "I can reproduce it on staging.", "Attachments · 5", "IN REVIEW"];
  const gone = want.filter((t) => !jdoc.toLowerCase().includes(t.toLowerCase()));
  check(!gone.length, `AC 30 / J13 / J14 fields, description, sub-tasks and comments${gone.length ? ` (missing ${gone.join(", ")})` : ""}`);
  // the labels show in capitals (design D), so read their text rather than what the page shows
  const dts = (await space().locator(".pv-pdoc__fields dt").allTextContents()).slice(0, 5);
  check(dts.join(",") === "Status,Assignee,Priority,Author,Type", `AC 30 Status, Assignee, Priority, Author, then Type (${dts.join(", ")})`);
  check((await space().locator('.pv-pdoc__md a[href="https://acme.atlassian.net/wiki/auth"]').count()) === 1 && (await space().locator('.pv-pdoc__md a[data-plugin-link][href="https://evil.test/cdn"]').count()) === 1, "AC 34 every web link in the ticket is a link badge, the site's and evil.test/cdn");
  {
    const before = (await page.evaluate(() => (window as any).__opened as string[])).length;
    await space().locator('.pv-pdoc__md a[href="https://evil.test/cdn"]').click();
    const opened = (await page.evaluate(() => (window as any).__opened as string[])).slice(before);
    check(opened.includes("https://evil.test/cdn"), `AC 34 another site's link opens in the browser too (${opened.join(", ")})`);
  }
  // Bart 2026-12-16 (design D): @mentions are pills, you in amber; the header chip steps to them; menus on both
  {
    const others = space().locator(".pv-pdoc__md .pv-pmd__mention:not([data-you])");
    const you = space().locator(".pv-pdoc__md .pv-pmd__mention[data-you]");
    check((await others.first().innerText()) === "@Dana Kim" && (await you.count()) === 1 && (await you.innerText()) === "@Bart Kowalski", "mentions: @Dana Kim in the description, @Bart Kowalski (you) in a comment");
    const [bgOther, bgYou] = await Promise.all([others.first().evaluate((e) => getComputedStyle(e).backgroundColor), you.evaluate((e) => getComputedStyle(e).backgroundColor)]);
    check(bgOther !== bgYou && bgOther !== "rgba(0, 0, 0, 0)", `mentions: you stand out from others (${bgOther} / ${bgYou})`);
    const chip = space().locator(".pv-pdoc__youchip");
    check((await chip.innerText()).includes("Mentions you · 1"), "mentions: the header says Mentions you · 1");
    check((await space().locator(".pv-pdoc__comment[data-you] .pv-pdoc__youtag").innerText()) === "Mentions you", "mentions: the comment that mentions you is marked");
    await chip.click();
    check(await until(() => you.evaluate((e) => e === document.activeElement)), "mentions: the chip moves to the mention of you");
    const menu = page.locator("[role=menu]").last();
    const menuText = async () => (await menu.innerText()).replace(/\s+/g, " ");
    await page.keyboard.press("Shift+F10");
    check(await until(async () => (await menuText()).includes("Copy @mention")), "mentions: ⇧F10 on the focused mention opens its menu");
    await page.keyboard.press("Escape");
    await others.first().click({ button: "right" });
    await until(() => menu.isVisible());
    const t1 = await menuText();
    check(["Next mention of you", "Copy name", "Copy @mention", "Open in browser", "Copy key"].every((x) => t1.includes(x)) && !t1.includes("Previous mention of you"), `mentions: right-click a mention: steps, copies, the ticket's menu (${t1.slice(0, 160)})`);
    await page.keyboard.press("Escape");
    await chip.click({ button: "right" });
    await until(() => menu.isVisible());
    check((await menuText()).includes("Next mention of you"), "mentions: right-click the chip: Next mention of you");
    await page.keyboard.press("Escape");
    await shot("jira-mentions");
  }
  // Bart: the attached picture shows in place; the Attachments tiles preview pictures, videos and recordings in a dialog
  {
    const pic = space().locator(".pv-pdoc__md .pv-pmd__pic img");
    check(await until(() => pic.evaluate((e) => (e as HTMLImageElement).naturalWidth === 480).catch(() => false)), "attachments: screenshot.png shows in the description (480px wide)");
    const tiles = space().locator(".pv-pdoc__file");
    const names = await tiles.locator(".pv-pdoc__fname").allInnerTexts();
    check(names.join("|") === "screenshot.png|flow.png|repro.mp4|call.m4a|server.log", `attachments: five tiles (${names.join(", ")})`);
    const thumbs = await space().locator(".pv-pdoc__thumb img").evaluateAll((els) => els.map((e) => (e as HTMLImageElement).naturalWidth));
    check(thumbs.length === 2, `attachments: two picture thumbnails (${thumbs.join(", ")})`);
    await tiles.first().scrollIntoViewIfNeeded();
    await shot("jira-attachments");
    await pic.click();
    const dlg = page.getByRole("dialog", { name: "screenshot.png" });
    check(await until(() => dlg.locator(".pv-pmedia img").evaluate((e) => (e as HTMLImageElement).naturalWidth === 480).catch(() => false)), "attachments: a click on the picture previews it in a dialog");
    await page.waitForTimeout(500); // the dialog's open animation
    await shot("jira-media-preview");
    await page.keyboard.press("ArrowRight");
    check(await until(() => page.getByRole("dialog", { name: "flow.png" }).isVisible()), "attachments: → moves to the next file (flow.png)");
    await page.keyboard.press("ArrowRight");
    const vid = page.getByRole("dialog", { name: "repro.mp4" });
    check(await until(() => vid.isVisible()) && (await vid.locator("video[controls]").count()) === 1, "attachments: the video previews in a <video> with controls");
    const src = (await vid.locator("video").getAttribute("src")) ?? "";
    const ranged = await page.evaluate(async (u) => {
      const r = await fetch(u, { headers: { Range: "bytes=0-99" } });
      return [r.status, r.headers.get("content-range"), r.headers.get("content-type"), (await r.arrayBuffer()).byteLength];
    }, src);
    check(JSON.stringify(ranged) === JSON.stringify([206, "bytes 0-99/262144", "video/mp4", 100]), `attachments: the video seeks (a Range comes back 206: ${JSON.stringify(ranged)})`);
    await page.keyboard.press("Escape");
    check(await until(async () => !(await page.getByRole("dialog").count())), "attachments: Escape closes the preview");
    const before = (await page.evaluate(() => (window as any).__opened as string[])).length;
    await tiles.filter({ hasText: "server.log" }).click();
    const opened = (await page.evaluate(() => (window as any).__opened as string[])).slice(before);
    check(opened.includes("https://acme.atlassian.net/rest/api/3/attachment/content/10005"), `attachments: a log file opens in the browser (${opened.join(", ")})`);
    // the media route refuses what isn't the plugin's: another site, a stale integrity
    const refused = await page.evaluate(async (u) => {
      const q = new URL(u, location.href).searchParams;
      const other = new URLSearchParams({ id: "jira", integrity: q.get("integrity")!, url: "https://evil.test/p.png" });
      const stale = new URLSearchParams({ id: "jira", integrity: "x", url: q.get("url")! });
      return [(await fetch(`/api/plugins/media?${other}`)).status, (await fetch(`/api/plugins/media?${stale}`)).status];
    }, src);
    check(JSON.stringify(refused) === "[403,409]", `attachments: another site 403, a stale integrity 409 (${JSON.stringify(refused)})`);
  }
  const jlink = space().locator("a.pv-pdoc__link").first();
  check((await jlink.innerText()).includes("Open in browser") && (await jlink.innerText()).includes("acme.atlassian.net"), "AC 32 the link line: Open in browser + acme.atlassian.net");
  await jlink.click();
  check((await page.evaluate(() => (window as any).__opened as string[])).includes("https://acme.atlassian.net/browse/ACME-101"), "AC 32 Open in browser targets https://acme.atlassian.net/browse/ACME-101");
  await page.setViewportSize({ width: 1500, height: 560 });
  await page.waitForTimeout(300);
  await space().locator(".pv-pdoc__scroll").evaluate((el) => el.scrollTo(0, 500));
  check(await until(() => space().locator(".pv-pdoc__scroll[data-stuck]").count().then((c) => c === 1)), "AC 31 scrolled: the compact bar shows");
  const jstuck = await space().locator(".pv-pdoc__stuck").innerText();
  check(["Status", "In Review", "Assignee", "Bart Kowalski", "Priority", "High", "Author", "Dana Kim"].every((t) => jstuck.includes(t)) && !jstuck.includes("Labels"), "AC 31 it holds Status, Assignee, Priority, Author only");
  await space().locator(".pv-pdoc__scroll").evaluate((el) => el.scrollTo(0, 0));
  await page.setViewportSize({ width: 1500, height: 920 });
  await shot("jira-ticket");
  // design D (Bart): title and fields in one tinted band; the priority a pill in its tone; Sub-tasks under the description after a divider
  {
    const band = space().locator("header.pv-pdoc__band");
    const inBand = (await band.locator(".pv-pdoc__title").count()) === 1 && (await band.locator(".pv-pdoc__fields").count()) === 1;
    const bandBg = await band.evaluate((e) => getComputedStyle(e).borderImageSource);
    const prio = band.locator(".pv-pdoc__field", { hasText: "Priority" }).locator(".pv-pdoc__badge");
    const [prioText, prioTone] = [await prio.innerText(), await prio.getAttribute("data-tone")];
    check(inBand && bandBg.includes("gradient") && prioText === "High" && prioTone === "danger", `design D: the band holds title and fields; Priority is a danger pill (${prioText}/${prioTone})`);
    const order = await space().locator(".pv-pdoc__grid > .pv-pdoc__section").evaluateAll((els) => els.map((e) => [e.textContent!.trim().slice(0, 12).toLowerCase(), getComputedStyle(e).borderTopWidth]));
    check(order[0]![0]!.startsWith("description") && order[1]![0]!.startsWith("attachments") && order[2]![0]!.startsWith("sub-tasks") && order.slice(1).every((o) => o[1] === "1px") && !(await space().locator(".pv-pdoc__aside").count()), `design D: Attachments, then Sub-tasks under the description, each after a divider (${order.map((o) => o.join(" ")).join(" | ")})`);
  }
  // themes restyle the plugin views (Bart 2026-12-15): a custom theme's issue colours reach link badges,
  // the header band, the status badge and the pills; unset ones keep the default look
  {
    const pill = space().locator('.pv-pdoc__md a[data-plugin-link]').first();
    const band = space().locator("header.pv-pdoc__band");
    const urgent = band.locator('.pv-pdoc__badge[data-tone="danger"]').first();
    const look = async () => ({
      link: await pill.evaluate((e) => getComputedStyle(e).color),
      band: await band.evaluate((e) => getComputedStyle(e).borderImageSource),
      urgent: await urgent.evaluate((e) => getComputedStyle(e).color),
    });
    const before = await look();
    await page.evaluate(() => (window as any).__pv.getState().setSettingsOpen(true, "Appearance"));
    await dialog().getByRole("button", { name: /New theme/ }).click();
    const set = async (label: string, hex: string) => {
      const input = dialog().getByRole("textbox", { name: label, exact: true });
      await input.fill(hex);
      await input.press("Enter");
    };
    check((await dialog().getByRole("img", { name: "Issue tracker sample" }).count()) === 1 && (await dialog().getByText("Issue trackers", { exact: true }).count()) === 1, "themes: the editor has an Issue trackers group and a sample");
    await set("Link badges", "#1f9d8b");
    await set("Ticket header", "#203040");
    await set("Urgent & blocked", "#ff5577");
    await set("Status badge", "#c9a227");
    const sample = await dialog().locator(".pv-theme-issue a[data-plugin-link]").evaluate((e) => getComputedStyle(e).color);
    await dialog().locator(".pv-theme-issue").scrollIntoViewIfNeeded();
    await shot("theme-editor");
    await page.waitForTimeout(600);
    await page.keyboard.press("Escape");
    await dialog().waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
    const after = await look();
    check(after.link !== before.link && after.link === sample, `themes: the link badge takes the theme's colour, as in the editor's sample (${before.link} → ${after.link})`);
    check(after.band.includes("rgb(32, 48, 64)"), `themes: the ticket header band is the theme's (${after.band.slice(0, 60)})`);
    check(after.urgent !== before.urgent, `themes: the urgent pill follows the theme (${before.urgent} → ${after.urgent})`);
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("pervidere.customThemes") ?? "[]").at(-1)?.colors ?? {});
    check(stored.issueLink === "#1f9d8b" && stored.issueHeader === "#203040" && !("issueDone" in stored), "themes: stored with the theme; unset ones stay unset");
    await shot("jira-themed");
    // back to the default theme for the rest
    await page.evaluate(() => (window as any).__pv.getState().setSettingsOpen(true, "Appearance"));
    // Settings opens on the theme still being edited: Done goes back to the tiles
    const done = dialog().getByRole("button", { name: "Done", exact: true });
    if (await done.isVisible().catch(() => false)) await done.click();
    await dialog().getByRole("radio", { name: "Graphite", exact: true }).click();
    await page.keyboard.press("Escape");
    await dialog().waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
    check(JSON.stringify(await look()) === JSON.stringify(before), "themes: back on Graphite, the default look returns");
  }
  // the epic is a link that opens it in a new ticket tab here, not in the browser (owner feedback)
  const opened0 = (await page.evaluate(() => (window as any).__opened as string[])).length;
  const epicLink = space().locator(".pv-pdoc__fields").getByRole("link", { name: "ACME-90 Sign-in rework" });
  check((await epicLink.count()) === 1 && (await space().locator(".pv-pdoc__fields dt", { hasText: "Epic" }).count()) === 1, "parent: Epic ACME-90 Sign-in rework is a link in the header fields");
  await epicLink.click();
  check(await until(() => title().innerText().then((t) => t === "Sign-in rework")), "parent: clicking it shows ACME-90 Sign-in rework");
  check((await tab("ACME-90").count()) === 1 && (await tab("ACME-101").count()) === 1, "parent: in a new tab, ACME-101's tab kept");
  check((await page.evaluate(() => (window as any).__opened as string[])).length === opened0, "parent: nothing opened in the browser");
  await jrow("ACME-107 Cache the session list").click();
  check(await until(() => title().innerText().then((t) => t === "Cache the session list")), "ACME-107 opens");
  check(await until(() => space().getByText("More comments in Jira").isVisible()) && (await space().innerText()).toLowerCase().includes("comments · 30"), "AC 35 ACME-107: 30 comments and More comments in Jira");
  await jrow("ACME-112 Empty state for search").click();
  check(await until(() => title().innerText().then((t) => t === "Empty state for search")), "ACME-112 opens");
  const d112 = await space().innerText();
  check(d112.includes("No priority") && d112.includes("No description.") && !/sub-tasks|comments/i.test(d112), "AC 36 ACME-112: No priority, No description., no empty sections");
  await tab("ACME-101").click();
  await until(() => title().innerText().then((t) => t === "Fix login redirect"));

  // branch + chip (AC 39, J18, A4)
  await space().getByRole("button", { name: "Create Branch" }).click();
  const jconfirm = page.getByRole("dialog", { name: "Create branch?" });
  await jconfirm.waitFor({ timeout: 5000 });
  await jconfirm.getByRole("radio", { name: "This checkout" }).click();
  const jcText = await jconfirm.innerText();
  check(jcText.includes("Jira wants to create") && jcText.includes("ACME-101-fix-login-redirect") && jcText.includes("Linked to ACME-101. The app shows it next to the branch."), "AC 39 Create branch? proposes ACME-101-fix-login-redirect, linked to ACME-101");
  await jconfirm.getByRole("button", { name: "Create branch" }).click();
  check(await until(() => Promise.resolve(git("branch", "--show-current") === "ACME-101-fix-login-redirect")), "AC 39 git is on ACME-101-fix-login-redirect");
  check(await until(async () => (await page.locator("[data-ticket-chip]").innerText().catch(() => "")).includes("ACME-101")), "AC 39 the toolbar chip reads ACME-101");
  check(JSON.parse(git("config", "--get", "branch.ACME-101-fix-login-redirect.pervidereissue")).url === "https://acme.atlassian.net/browse/ACME-101", "AC 39 the link stores the /browse/ URL");
  await open();
  check(await until(() => page.locator("[data-ticket-chip]").isVisible()), "A4 after a reload the chip is back");
  check(await until(async () => ((await page.locator("[data-ticket-chip]").getAttribute("title")) ?? "").includes("⌥-click opens acme.atlassian.net")), "A4 … and knows its link before the workspace opens (preload)");
  await page.locator("[data-ticket-chip]").click({ modifiers: ["Alt"] });
  check(await until(async () => (await page.evaluate(() => (window as any).__opened as string[])).includes("https://acme.atlassian.net/browse/ACME-101")), "A4 ⌥-click opens https://acme.atlassian.net/browse/ACME-101");

  // the thread (AC 41, design §8)
  if (!(await space().isVisible())) await jiraItem().click();
  await until(() => title().innerText().then((t) => t === "Fix login redirect"));
  await space().getByRole("button", { name: "Start Assistant Thread" }).click();
  const jthread = page.getByRole("dialog", { name: /New thread/ });
  check(await until(() => jthread.isVisible()), "F5.2 the New thread dialog opens");
  const jtTitle = await jthread.locator("input").first().inputValue();
  const jtFirst = await jthread.locator("textarea").first().inputValue();
  check(jtTitle === "ACME-101 Fix login redirect" && (await jthread.innerText()).includes("From Jira") && jtFirst.startsWith("Work on ACME-101: Fix login redirect\nhttps://acme.atlassian.net/browse/ACME-101\n\n## Steps"), "AC 41 prefilled: title, From Jira, key + summary + URL + the Markdown description");
  await jthread.getByRole("button", { name: "Cancel" }).click();
  await jthread.waitFor({ state: "hidden" }).catch(() => {});

  // Settings line and Replace (J6, J4, AC 19)
  await page.evaluate(() => (window as any).__pv.getState().setSettingsOpen(true, "Plugins"));
  await row("Jira").waitFor({ timeout: 5000 });
  check(await until(async () => /Saved\s*·\s*bart@acme\.test at acme\.atlassian\.net/.test(await row("Jira").innerText())), "J6 the secret line: Saved · bart@acme.test at acme.atlassian.net");
  await row("Jira").getByRole("button", { name: "Replace…" }).click();
  const rd = page.getByRole("dialog", { name: "Jira API token" });
  await rd.waitFor({ timeout: 5000 });
  check((await rd.locator('input[name="pv-plugin-site"]').inputValue()) === "acme.atlassian.net" && (await rd.locator('input[name="pv-plugin-username"]').inputValue()) === "bart@acme.test" && (await rd.locator('input[name="pv-plugin-secret"]').inputValue()) === "", "AC 19 Replace prefills site and email, the token stays empty");
  check(await until(() => page.evaluate(() => (document.activeElement as HTMLInputElement | null)?.name === "pv-plugin-secret")), "A14 Replace: focus on the token");
  check(await rd.getByRole("button", { name: "Replace" }).isVisible(), "Replace: the button says Replace");
  await rd.getByRole("button", { name: "Cancel" }).click();
  await page.keyboard.press("Escape");
  await dialog().waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});

  // errors (AC 28, A10, J15)
  if (!(await space().isVisible())) await jiraItem().click();
  const says = async (token: string, text: string, host?: string) => {
    check((await saveJira(token, host)) === 200, `harness: saved ${token}${host ? ` at ${host}` : ""}`);
    await refreshJira();
    return until(() => page.getByText(text, { exact: false }).first().isVisible());
  };
  check(await says("nope", "Jira didn't accept the email or token"), "AC 28 a bad token: Jira didn't accept the email or token");
  check(await says("jira_tok_anon", "Jira didn't accept the email or token"), "A10 bad credentials treated as anonymous (search 200 empty): still the auth message");
  check(await says("jira_tok_limited", "Try again in 30 s."), "AC 28 rate limited: Try again in 30 s.");
  check(await says("jira_tok_captcha", "Jira asks for a CAPTCHA"), "AC 28 CAPTCHA: Jira asks for a CAPTCHA");
  check(await says("jira_tok_offline", "Couldn't reach Jira"), "AC 28 offline: Couldn't reach Jira");
  check(await says("jira_tok_test", "ACME-101 Fix login redirect"), "back to the working token: the list is back");
  // another site goes through the dialog (the page learns the new site from the save, as a user does it)
  const viaDialog = async (siteText: string, text: string) => {
    await page.evaluate(() => (window as any).__pv.getState().setSettingsOpen(true, "Plugins"));
    await row("Jira").waitFor({ timeout: 5000 });
    await row("Jira").getByRole("button", { name: "Replace…" }).click();
    const d = page.getByRole("dialog", { name: "Jira API token" });
    await d.waitFor({ timeout: 5000 });
    await d.locator('input[name="pv-plugin-site"]').fill(siteText);
    await d.locator('input[name="pv-plugin-secret"]').fill("jira_tok_test");
    await d.getByRole("button", { name: "Replace" }).click();
    await d.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
    await page.keyboard.press("Escape");
    await dialog().waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
    if (!(await space().isVisible())) await jiraItem().click();
    // no Refresh: the save from Settings refreshes the view itself (fix round 1)
    return until(() => page.getByText(text, { exact: false }).first().isVisible());
  };
  const viaSet = async (siteText: string, text: string) => {
    await page.evaluate(() => (window as any).__pv.getState().setSettingsOpen(true, "Plugins"));
    await row("Jira").waitFor({ timeout: 5000 });
    await row("Jira").getByRole("button", { name: "Set…" }).click();
    const d = page.getByRole("dialog", { name: "Jira API token" });
    await d.waitFor({ timeout: 5000 });
    await d.locator('input[name="pv-plugin-site"]').fill(siteText);
    await d.locator('input[name="pv-plugin-username"]').fill("bart@acme.test");
    await d.locator('input[name="pv-plugin-secret"]').fill("jira_tok_test");
    await d.getByRole("button", { name: "Save" }).click();
    await d.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
    await page.keyboard.press("Escape");
    await dialog().waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
    if (!(await space().isVisible())) await jiraItem().click();
    return until(() => page.getByText(text, { exact: false }).first().isVisible());
  };
  const jiraTabsSaved = () => page.evaluate(() => /"row":"ACME-/.test(localStorage.getItem("pervidere.pluginTabs") ?? ""));
  check(await jiraTabsSaved(), "N2 setup: a Jira ticket tab is open (saved in pervidere.pluginTabs)");
  // the app allows a plugin 60 requests a minute and this script has sent about that many in the last one
  // (each start now also asks for the projects and their statuses): let the window pass before the site rounds
  await page.waitForTimeout(60_000);
  check(await viaDialog("nosite.atlassian.net", "No Jira site at nosite.atlassian.net"), "AC 28 a wrong site: No Jira site at nosite.atlassian.net");
  check(await until(async () => !(await jiraTabsSaved())), "impl review N2 another site closes the old site's ticket tabs (none saved any more)");
  check(await viaDialog("https://moved.atlassian.net/", "moved.atlassian.net sent a redirect"), "AC 12 a moved site: moved.atlassian.net sent a redirect");
  check(await viaDialog("inside.atlassian.net", "resolves to a private address"), "AC 12 inside.atlassian.net is refused before transport (private address)");
  check(!(await jiraLog()).some((e) => e.host === "inside.atlassian.net"), "AC 12 … the fake never saw it");
  check(await viaDialog("acme.atlassian.net", "Fix login redirect"), "back on acme.atlassian.net: the list is back");
  // Forget, then Set… in Settings: the view follows without a Refresh (fix round 1)
  await page.evaluate(() => (window as any).__pv.getState().setSettingsOpen(true, "Plugins"));
  await row("Jira").waitFor({ timeout: 5000 });
  await row("Jira").getByRole("button", { name: "Forget" }).click();
  await page.keyboard.press("Escape");
  await dialog().waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
  if (!(await space().isVisible())) await jiraItem().click();
  check(await until(() => page.getByText("Connect Jira").first().isVisible()), "fix round 1 Settings › Forget: the Jira view says Connect Jira (no Refresh)");
  check(await viaSet("acme.atlassian.net", "Fix login redirect"), "fix round 1 Settings › Set… after Forget: the Jira list is back (no Refresh)");

  // Linear beside it (J20, D61)
  await linearItem().click();
  check(await until(() => title().innerText().then((t) => t === "Fix login redirect" || t === "Empty state for search")), "D61 Linear's workspace still opens its own ticket next to Jira");
  check(await until(() => page.getByRole("tree", { name: "Linear" }).locator(".pv-pview__row", { hasText: "ENG-101" }).isVisible()), "J20 Linear's list still works next to Jira");
  check((await space().locator(".pv-pspace__tab", { hasText: "ENG-" }).count()) > 0 && (await space().locator(".pv-pspace__tab", { hasText: "ACME-" }).count()) === 0, "D61 each plugin keeps its own tabs");
  await page.keyboard.press("Control+1");
  await until(async () => !(await space().isVisible()));
}
