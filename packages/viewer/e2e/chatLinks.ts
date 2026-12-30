/**
 * PR 3 of Bart's feedback (2026-12-21), end to end against the fake agent (PERVIDERE_FAKE_AGENT=1):
 *  AI1  a file a Bash command changed is in Claude's changed-files list (git since the baseline);
 *  IDE-61  a long path is cut in its middle to fit its line, whole in its tooltip and when copied;
 *  AI5  links in Claude's replies: a bare URL is a link (trailing punctuation left out), the project's own
 *       pull request link opens in the Compare dialog, the right-click menus (web link and request link).
 * Its own copy of packages/fixtures/next-app (git repo with a GitHub origin, never fetched), scanned, and a
 * dev server on PORT (default 5399), stopped at the end.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/chatLinks.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { fixtureLogin, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5399);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-chatlinks-e2e-")));
const proj = join(tmp, "next-app");
cpSync(join(repo, "packages/fixtures/next-app"), proj, { recursive: true, filter: (src) => !src.includes(".explorer") });
const git = (...args: string[]) => execFileSync("git", args, { cwd: proj, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
writeFileSync(join(proj, ".gitignore"), ".explorer/\n");
git("init", "-q", "-b", "main");
git("add", "-A");
git("commit", "-qm", "init");
git("remote", "add", "origin", "https://github.com/acme/shop.git");
// pull request 12, fetched from a bare repository on disk (git's insteadOf; the app sees the GitHub address)
const bare = join(tmp, "origin.git");
git("checkout", "-qb", "pr");
writeFileSync(join(proj, "components/Header.tsx"), `${readFileSync(join(proj, "components/Header.tsx"), "utf8")}\nexport const PR_ONLY = 12;\n`);
git("commit", "-qam", "pr");
git("init", "-q", "--bare", bare);
git("push", "-q", bare, "main:refs/heads/main", "pr:refs/pull/12/head");
git("config", `url.${bare}.insteadOf`, "https://github.com/acme/shop.git");
git("checkout", "-q", "main");
git("branch", "-qD", "pr");
const snapshots = join(proj, ".explorer", "snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), proj, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
  cwd: repo,
  env: { ...process.env, PERVIDERE_FAKE_AGENT: "1", PERVIDERE_SNAPSHOTS: snapshots },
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
await signIn(server, proj);

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const context = await browser.newContext({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 2, httpCredentials: fixtureLogin(url) });
const page = await context.newPage();
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
const popups: string[] = [];
context.on("page", (p) => popups.push(p.url()));
let failures = 0;
const check = (cond: boolean, msg: string) => {
  if (cond) console.log(`✓ ${msg}`);
  else {
    failures++;
    console.error(`✖ ${msg}`);
    process.exitCode = 1;
  }
};
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));
const until = async (f: () => Promise<boolean>, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(150)) if (await f().catch(() => false)) return true;
  return false;
};

await page.addInitScript(() => {
  localStorage.setItem("pervidere.scanMerge", "false");
});
const panel = () => page.getByRole("complementary", { name: "Claude" });
const log = () => panel().getByRole("log", { name: "Conversation with Claude" });
const box = () => panel().getByRole("textbox", { name: "Message to Claude" });
const menu = () => page.getByRole("menu").last();
const menuLabels = async () => (await menu().getByRole("menuitem").allInnerTexts()).map((t) => t.split("\n")[0]!.trim());

async function send(text: string) {
  await box().click();
  await page.keyboard.type(text, { delay: 1 });
  await page.keyboard.press("Enter");
  await panel().getByRole("button", { name: /^Stop/ }).waitFor({ timeout: 5000 }).catch(() => {});
  // a Bash command asks first (Accept edits): allowed
  for (let i = 0; i < 40; i++) {
    const allow = panel().getByRole("button", { name: /^Allow/ }).first();
    if (await allow.isVisible().catch(() => false)) await allow.click().catch(() => {});
    if (await panel().getByRole("button", { name: "Send (Enter)" }).isVisible().catch(() => false)) break;
    await page.waitForTimeout(250);
  }
  await panel().getByRole("button", { name: "Send (Enter)" }).waitFor({ timeout: 30000 });
  await page.waitForTimeout(300);
}

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 20000 });
  await page.waitForTimeout(2500);
  if (!(await panel().isVisible().catch(() => false))) await page.getByRole("tab", { name: /^(Show )?Claude/ }).first().click();
  await box().waitFor({ timeout: 10000 });

  // ── AI1: a Bash command's file is counted ──────────────────────────────────────────────────────
  await send("[[write components/Header.tsx]] [[shput docs/notes.md made by a command]] [[shput lib/gen.ts export const g = 1;]]");
  const filesCard = log().getByRole("group", { name: "3 files changed" });
  const rows = async () => (await filesCard.locator(".pv-ai-file").allInnerTexts()).join(" | ");
  check(await until(async () => /notes\.md/.test(await rows()) && /gen\.ts/.test(await rows()) && /Header\.tsx/.test(await rows()), 10000), `AI1 the changed-files card has the edit tool's file and both files the Bash command wrote (${await rows().catch(() => "")})`);
  check(readFileSync(join(proj, "docs/notes.md"), "utf8") === "made by a command\n", "AI1 …the fake Bash command really wrote docs/notes.md");
  check(await log().getByRole("button", { name: /docs\/notes\.md$/ }).first().isVisible().catch(() => false), "AI1 the conversation says which file changed outside the edit tools");
  await shot("ai1-changed-files");

  // ── IDE-61: long paths ─────────────────────────────────────────────────────────────────────────
  const long = "packages/core/offers/src/containers/ProductDetails/containers/shared/requests/ProductCustomerRequest.tsx:60";
  const deep = "packages/core/offers/src/containers/ProductDetails/containers/shared/requests/deep.ts";
  await send(`[[shput ${deep} export {}]] [[say The logic is in \`${long}\` (legacy), ${long} and \`components/Header.tsx\`.]]`);
  const paths = log().locator("[data-path-cut]", { hasText: "ProductCustomerRequest" });
  const bubble = log().locator(".pv-ai-bubble", { hasText: "(legacy)" }).last();
  check(await until(async () => (await paths.count()) === 2), `IDE-61 a long path is cut, as code and in prose (${await paths.count()})`);
  const fitted = async () => (await paths.evaluateAll((els) => els.map((el) => ({ lines: new Set([...el.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.bottom / 8))).size, right: el.getBoundingClientRect().right, room: el.closest(".pv-ai-bubble")!.getBoundingClientRect().right, gone: el.querySelector(".pv-path__gone")!.textContent!.length }))));
  const narrow = await fitted();
  check(narrow.every((p) => p.lines === 1 && p.right <= p.room), `IDE-61 …on one line inside its bubble (${JSON.stringify(narrow)})`);
  check((await paths.first().getAttribute("title")) === long, "IDE-61 …with the whole path as its tooltip");
  check((await bubble.locator("button", { hasText: "Header.tsx" }).getAttribute("title")) === "components/Header.tsx\nShow on the diagram", "IDE-61 a linked path's tooltip has the path and what a click does");
  const copied = await bubble.evaluate((el) => (getSelection()!.selectAllChildren(el), getSelection()!.toString()));
  check(copied.split(long).length === 3 && !copied.includes("..."), `IDE-61 copying the text gives the whole path (${copied})`);
  await page.evaluate(() => getSelection()!.removeAllRanges());
  const heights = await bubble.evaluate((el) => {
    const gone = [...el.querySelectorAll<HTMLElement>(".pv-path__gone")];
    const before = el.getBoundingClientRect().height;
    gone.forEach((g) => (g.style.display = "none"));
    const without = el.getBoundingClientRect().height;
    gone.forEach((g) => (g.style.display = ""));
    return [before, without];
  });
  check(heights[0] === heights[1], `IDE-61 what is left out moves nothing up or down (${heights})`);
  const dir = log().locator('.pv-ai-file[aria-label$="deep.ts"]').first();
  check((await dir.locator("[data-path-cut]").count()) === 1, "IDE-61 the changed file's folder is cut in its middle too");
  await shot("ide61-long-paths");
  // a wider conversation brings folders back, and its first width takes them again
  const widen = (w: string) => page.evaluate((w) => { (document.querySelector("[data-ai-log]") as HTMLElement).style.width = w; }, w);
  await widen("620px");
  check(await until(async () => { const now = await fitted(); return now.length === 2 && now.every((p, i) => p.gone < narrow[i]!.gone && p.lines === 1 && p.right <= p.room); }), `IDE-61 a wider conversation brings folders back (${JSON.stringify(await fitted())})`);
  await widen("");
  check(await until(async () => JSON.stringify((await fitted()).map((p) => p.gone)) === JSON.stringify(narrow.map((p) => p.gone))), "IDE-61 …and its first width leaves them out again");

  // ── AI5: links ─────────────────────────────────────────────────────────────────────────────────
  await send("[[say See https://example.com/docs/page. and the PR https://github.com/acme/shop/pull/12, or (https://github.com/other/repo/pull/3).]]");
  const web = log().locator('a[data-chat-link="web"]', { hasText: "https://example.com/docs/page" });
  check((await web.count()) === 1 && (await web.getAttribute("href")) === "https://example.com/docs/page", "AI5 a bare URL is a link, its trailing period left out");
  const other = log().locator('a[data-chat-link="web"]', { hasText: "https://github.com/other/repo/pull/3" });
  check((await other.count()) === 1, "AI5 another repository's pull request is a plain web link (closing bracket left out)");
  const pr = log().locator('a[data-chat-link="request"]', { hasText: "https://github.com/acme/shop/pull/12" });
  check(await until(async () => (await pr.count()) === 1, 6000), "AI5 the project's own pull request link is a request link (opens in Compare)");
  // …and has a card under the bubble, with the same menu
  const card = log().getByRole("group", { name: "Pull request #12" });
  check((await card.count()) === 1 && (await card.getByRole("button", { name: "Open #12" }).isVisible()), "AI5 the project's own request has a card with Open; the other repository's hasn't");
  await card.click({ button: "right", position: { x: 80, y: 20 } });
  await menu().waitFor({ timeout: 3000 }).catch(() => {});
  check((await menuLabels()).some((l) => /^Open #12 in Compare/.test(l)), `AI5 right-click on the card: the request's menu (${(await menuLabels()).join(", ")})`);
  await page.keyboard.press("Escape");
  await shot("ai5-links");

  // the web link's menu
  await web.click({ button: "right" });
  await menu().waitFor({ timeout: 3000 });
  check(JSON.stringify(await menuLabels()) === JSON.stringify(["Open in browser", "Copy link"]), `AI5 right-click on a web link: Open in browser, Copy link (${await menuLabels()})`);
  await shot("ai5-web-link-menu");
  await page.keyboard.press("Escape");

  // ⇧F10 on the focused link opens the same menu
  await web.focus();
  await page.keyboard.press("Shift+F10");
  check(await menu().isVisible().catch(() => false), "AI5 ⇧F10 on a focused chat link opens its menu");
  await page.keyboard.press("Escape");

  // the request link's menu
  await pr.click({ button: "right" });
  await menu().waitFor({ timeout: 3000 });
  const prLabels = await menuLabels();
  check(prLabels[0] === "Open #12 in Compare" && prLabels.includes("Open in browser") && prLabels.includes("Copy link") && prLabels.includes("Ask Claude about this pull request"), `AI5 right-click on a pull request link: Open #12 in Compare, Open in browser, Copy link, Ask Claude (${prLabels})`);
  await shot("ai5-request-link-menu");
  await page.keyboard.press("Escape");

  // ── IDE-100: a claude.ai design (claude.ai itself is never reached here) ────────────────────────
  const design = "https://claude.ai/artifact/W811Jbk5oEZNTxXqzwkcnN";
  await context.route("https://claude.ai/**", (r) => r.fulfill({ contentType: "text/html", body: "<title>Design</title>" }));
  await send(`[[say The canvas is at ${design}#artboard-Main.]] like ${design}`);
  const said = log().locator('a[data-chat-link="design"]', { hasText: "#artboard-Main" }).last();
  const mine = log().locator(`a[data-chat-link="design"][href="${design}"]`);
  check((await said.getAttribute("href")) === `${design}#artboard-Main`, "IDE-100 a design in a reply is a design link, its artboard kept");
  check(await until(async () => (await mine.count()) >= 1), "IDE-100 …and so is one in your own message");
  const [win] = await Promise.all([context.waitForEvent("page", { timeout: 5000 }), said.click()]);
  await win.waitForURL(/claude\.ai/, { timeout: 5000 }).catch(() => {});
  check(win.url() === `${design}#artboard-Main`, `IDE-100 a click opens it in a window of its own (${win.url()})`);
  await win.close();
  await said.click({ button: "right" });
  await menu().waitFor({ timeout: 3000 });
  check(JSON.stringify(await menuLabels()) === JSON.stringify(["Open in its own window", "Open in browser", "Copy link", "Build this with Claude"]), `IDE-100 its right-click menu (${await menuLabels()})`);
  await shot("ide98-design-menu");
  await menu().getByRole("menuitem", { name: "Build this with Claude" }).click();
  check(await until(async () => (await box().inputValue()).startsWith(`Build this design in the project: ${design}#artboard-Main\n`)), "IDE-100 Build this with Claude puts the ask in the message box and sends nothing");
  await shot("ide98-build");
  await box().fill("");

  // a click opens the Compare dialog for refs/pull/12/head
  const before = popups.length;
  await pr.click();
  check(await until(async () => (await page.evaluate(async () => (await import("/src/lib/compareDialog.ts" as string)).useCompareDialog.getState().comparison?.request?.request)) === "refs/pull/12/head", 8000), "AI5 a click on the request link opens Compare for refs/pull/12/head");
  check(popups.length === before, "AI5 …and opens no browser tab");
  // it's opened to read: the box for comments and reviews is folded to its header
  const dialog = page.getByRole("dialog");
  const head = dialog.locator("summary.pv-allch__review-head");
  const summary = dialog.getByRole("textbox", { name: "Review summary" });
  check(await until(() => head.isVisible(), 60000), "the request's changes are shown, with a Comments and review line");
  await page.waitForTimeout(800);
  check(!(await summary.isVisible()), "Comments and review starts folded: no message box");
  await shot("ai5-compare");
  await head.click({ button: "right" });
  await menu().waitFor({ timeout: 3000 });
  check((await menuLabels())[0] === "Open Comments and review", `right-click on its line: its own menu (${await menuLabels()})`);
  await shot("ai5-compare-menu");
  await page.keyboard.press("Escape");
  check((await until(async () => (await page.getByRole("menu").count()) === 0, 3000)) && (await head.isVisible()), "Escape closes the menu, not the window");
  await head.focus();
  await page.keyboard.press("Shift+F10");
  check(await until(async () => (await menuLabels())[0] === "Open Comments and review", 3000), "⇧F10 on its line opens the same menu");
  await page.keyboard.press("Escape");
  await head.click();
  check(await until(() => summary.isVisible(), 3000), "a click opens it");
  await shot("ai5-compare-open");
  await head.click();
  check(await until(async () => !(await summary.isVisible()), 3000), "…and another folds it");
  // a comment kept for the review opens it again on a fresh open
  await page.evaluate(async () => {
    const c = (await import("/src/lib/compareDialog.ts" as string)).useCompareDialog;
    c.setState({ comparison: { ...c.getState().comparison, reviewOpen: undefined } });
    (await import("/src/lib/review.ts" as string)).addDraft({ file: "components/Header.tsx", line: 1, side: "new", body: "hm" });
  });
  check(await until(() => summary.isVisible(), 3000), "a pending comment opens it");
  await page.keyboard.press("Escape");
} catch (e) {
  check(false, `threw: ${(e as Error).stack}`);
}

const unexpected = errors.filter((e) => !/Failed to load resource|refs\/pull\/12|couldn't fetch|fetch/i.test(e));
check(unexpected.length === 0, `no console errors (${unexpected.join(" | ")})`);
if (failures) console.log(serverLog.split("\n").slice(-30).join("\n"));
await browser.close();
console.log(failures ? `${failures} failed` : "all passed");
process.exit(failures ? 1 : 0);
