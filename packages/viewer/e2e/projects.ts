/**
 * Headless end-to-end test of the Projects panel (Bart 2026-12-18, design canvas "Projects and
 * worktrees panel"): repositories with all their worktrees, a ticket's worktree marked, a folder
 * without git, the filter and chips, every right-click menu, New worktree → opens it, Remove worktree,
 * the branches' pull requests (the fake gh: numbers in the rows and the top bar, their menu), the status
 * bar's reading item, no project tabs in the top bar, and the page with no project open.
 * Sets itself up: a git copy of packages/fixtures/next-app ("web-app" 3.0.0) with the user's own
 * worktree (hotfix) and a ticket worktree (branch.<b>.pervidereissue = ACME-7), a plain copy of react-app
 * (no git), both scanned, and a dev server on PORT (default 5251) with PERVIDERE_WORKTREES_DIR in the temp folder.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/projects.ts [outDir]
 */
import { openFilter } from "./filterMenu.ts";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { fixtureLogin, signIn, trustWhenAsked } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5251);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-proj-e2e-")));
const web = join(tmp, "web");
const hotfix = join(tmp, "web-hotfix");
const ticket = join(tmp, "web-acme-7");
const notes = join(tmp, "notes");
const snapshots = join(tmp, "snapshots");
const worktrees = join(tmp, "worktrees");
const world = join(tmp, "host.json");
const gitIn = (cwd: string) => (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
cpSync(join(repo, "packages/fixtures/next-app"), web, { recursive: true, filter: (src) => !src.includes(".explorer") });
cpSync(join(repo, "packages/fixtures/react-app"), notes, { recursive: true, filter: (src) => !src.includes(".explorer") });
{
  const pkg = JSON.parse(readFileSync(join(notes, "package.json"), "utf8"));
  writeFileSync(join(notes, "package.json"), JSON.stringify({ ...pkg, scripts: { ...pkg.scripts, "serve-it": `node -e "console.log('listening on http://localhost:4599'); setInterval(() => {}, 1000)"` } }, null, 2) + "\n");
}
writeFileSync(join(web, ".gitignore"), ".explorer/\nnode_modules/\n");
{
  const pkg = JSON.parse(readFileSync(join(web, "package.json"), "utf8"));
  writeFileSync(join(web, "package.json"), JSON.stringify({ ...pkg, name: "web-app", version: "3.0.0" }, null, 2) + "\n");
  const git = gitIn(web);
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-qm", "init");
  git("worktree", "add", "-q", "-b", "hotfix", hotfix);
  git("worktree", "add", "-q", "-b", "ACME-7-fix-login", ticket);
  git("config", "branch.ACME-7-fix-login.pervidereissue", JSON.stringify({ plugin: "jira", view: "issues", row: "ACME-7", kicker: "ACME-7", title: "Fix login redirect" }));
  // origin on GitHub, whose fake gh knows an open request for the ticket's branch and a merged one for main's commit
  git("remote", "add", "origin", "https://github.com/widgets/web.git");
  const sha = git("rev-parse", "HEAD").trim();
  const request = { author: "eve", sha, baseBranch: "main" };
  writeFileSync(world, JSON.stringify({ gh: "ok", requests: [{ ...request, number: 482, title: "Fix the login redirect", headBranch: "ACME-7-fix-login", state: "open" }, { ...request, number: 461, title: "Hotfix", headBranch: "hotfix", state: "merged" }, { ...request, number: 470, title: "From a fork", headBranch: "main", state: "open", fork: true }] }));
  writeFileSync(join(hotfix, "HOTFIX.md"), "wip\n"); // one changed file in the user's worktree
}
for (const dir of [notes, web]) execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), dir, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
  cwd: repo,
  env: { ...process.env, PERVIDERE_FAKE_AGENT: "1", PERVIDERE_FAKE_HOST: "1", PERVIDERE_FAKE_HOST_FILE: world, PERVIDERE_SNAPSHOTS: snapshots, PERVIDERE_THREADS_DIR: join(tmp, "threads"), PERVIDERE_WORKTREES_DIR: worktrees },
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
await signIn(server, notes, web);

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page: Page = await browser.newPage({ viewport: { width: 1500, height: 900 }, httpCredentials: fixtureLogin(url) });
const letMeAnswer = await trustWhenAsked(page);
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("response", (r) => r.status() >= 400 && console.log(`  (HTTP ${r.status()} ${r.request().method()} ${r.url().replace(url, "/")})`));
let failures = 0;
const fail = (msg: string) => {
  failures++;
  console.error(`✖ ${msg}`);
  process.exitCode = 1;
};
const check = (cond: boolean, msg: string) => (cond ? console.log(`✓ ${msg}`) : fail(msg));
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));
const until = async (fn: () => Promise<boolean>, ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(100)) if (await fn().catch(() => false)) return true;
  return false;
};
await page.addInitScript(() => {
  if (!localStorage.getItem("pervidere.scanMerge")) localStorage.setItem("pervidere.scanMerge", "false");
});
const store = <T,>(read: string) => page.evaluate((r) => new Function("s", `return ${r}`)((window as any).__pv.getState()), read) as Promise<T>;
const root = () => store<string | undefined>("s.snapshot?.rootDir");
const menu = page.locator("[role=menu]").last();
async function menuText(target: ReturnType<Page["locator"]>, position?: { x: number; y: number }, force = false) {
  await target.first().click({ button: "right", force, ...(position ? { position } : {}) });
  await menu.waitFor({ timeout: 3000 }).catch(() => {});
  const t = (await menu.innerText().catch(() => "")).replace(/\s+/g, " ");
  await page.waitForTimeout(200);
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden", timeout: 2000 }).catch(() => {});
  return t;
}
const panel = page.locator("[data-projects-panel]");
const row = (dir: string) => panel.locator(`[data-proj-item][data-dir="${dir}"]`);

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 20000 });
  if ((await root()) !== web) await page.evaluate((d) => (window as any).__pvProjects.read(d, {}), web);
  await until(async () => (await root()) === web, 20000);
  check((await root()) === web, `web is open (${await root()})`);

  // ── the top bar: no project tabs ─────────────────────────────────────────────────────────────
  check((await page.getByRole("tablist", { name: "Open projects" }).count()) === 0, "the top bar has no project tabs");
  check((await page.getByRole("button", { name: /^Folder: / }).innerText()).includes("web-app"), "the top bar's folder button names the project");

  // ── the top bar's list: the Projects panel's own rows (IDE-121), and the view kept (IDE-120) ──────
  {
    const sw = page.getByRole("dialog", { name: "Switch folder" });
    const at = (dir: string) => sw.locator(`[data-proj-item][data-dir="${dir}"]`);
    const openSwitcher = async () => {
      await page.keyboard.press("Control+o");
      await sw.waitFor({ timeout: 5000 });
      await until(async () => (await at(ticket).count()) > 0, 15000);
    };
    const viewNow = () => store<string>("JSON.stringify([s.viewMode, s.groupViews[s.focusedSide], s.treeView, s.area, s.panels.preview])");
    const go = async (dir: string) => {
      await at(dir).click();
      const there = await until(async () => (await root()) === dir, 30000);
      await sw.waitFor({ state: "hidden", timeout: 3000 }).catch(() => fail("the list stays open after a pick"));
      await page.waitForTimeout(400);
      return there;
    };
    await openSwitcher();
    const rows = await sw.locator("[data-proj-item][data-dir]").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.dir));
    check([web, hotfix, ticket, notes].every((d) => rows.includes(d)) && (await sw.locator(`[data-group="${web}"]`).count()) === 1, `IDE-121 the top bar's list has the repository, its worktrees and the folder without git (${rows.length} rows)`);
    check((await at(ticket).locator(".pv-proj__ticket").innerText()) === "ACME-7", "IDE-121 …with the ticket on its worktree");
    await shot("switcher");
    for (const [name, title] of [["New worktree…", /worktree/i], ["Clone repository…", /^Clone repository/]] as const) {
      await sw.locator("button", { hasText: name }).click();
      const dialog = page.getByRole("dialog", { name: title });
      const came = await dialog.waitFor({ timeout: 5000 }).then(() => true, () => false);
      await shot(name.startsWith("New") ? "switcher-worktree" : "switcher-clone");
      check(came && !(await sw.isVisible()), `IDE-121 ${name} under the list opens its dialog, the list closes`);
      // it stays: the list giving the focus back mustn't close it
      await page.waitForTimeout(500);
      check(await dialog.isVisible(), `IDE-121 …and it stays open`);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
      await openSwitcher();
    }
    const rowMenu = await menuText(at(hotfix));
    check(rowMenu.includes("Open") && rowMenu.includes("Copy") && rowMenu.includes("Remove worktree…"), `a row's right-click menu is the panel's (${rowMenu.slice(0, 90)})`);
    const headMenu = await menuText(sw.locator(`[data-group="${web}"]`));
    check(headMenu.includes("New worktree…"), `a repository's too (${headMenu.slice(0, 90)})`);
    if (!(await sw.isVisible())) await openSwitcher();
    await sw.locator("input").fill("hotfix");
    check(await until(async () => (await sw.locator("[data-proj-item][data-dir]").count()) === 1 && (await at(hotfix).getAttribute("data-picked")) === "", 3000), "IDE-121 the search leaves the worktree, picked for Enter");
    await sw.locator("input").fill("");
    // folded: the arrows reach the header, Enter unfolds it, and the search field keeps the keys
    await sw.locator(`[data-group="${web}"]`).click();
    check((await at(hotfix).count()) === 0 && (await page.evaluate(() => document.activeElement?.tagName)) === "INPUT", "a click folds a repository, the keys stay in the search");
    await sw.locator(`[data-group="${web}"]`).click();
    // Code on screen, a file open in the project; the call tree picked in the other one
    await page.evaluate(() => (window as any).__pv.getState().setFileView("code"));
    const code = await viewNow();
    check((await go(notes)) && (await viewNow()) === code, `IDE-120 Code stays when the top bar's list opens another project (${code} → ${await viewNow()})`);
    await page.evaluate(() => (window as any).__pv.getState().setFileView("calls"));
    const calls = await viewNow();
    await openSwitcher();
    check((await at(web).getAttribute("data-picked")) === "", "IDE-121 the project before this one is picked at first");
    await page.keyboard.press("Enter");
    await until(async () => (await root()) === web, 10000);
    await page.waitForTimeout(400);
    check((await root()) === web && (await viewNow()) === calls, `IDE-120 Enter goes back to it, in the call tree now (${await viewNow()})`);
    // from the Projects panel: the same
    await page.evaluate(() => (window as any).__pv.getState().setFileView("code"));
    await page.locator("[data-activity-bar]").getByRole("tab", { name: "Projects" }).click();
    await until(async () => (await row(notes).count()) > 0, 15000);
    const fromPanel = await viewNow();
    await row(notes).click();
    await until(async () => (await root()) === notes, 10000);
    await page.waitForTimeout(400);
    check((await root()) === notes && (await viewNow()) === fromPanel, `IDE-120 a switch from the Projects panel keeps Code and the panel (${await viewNow()})`);
    await row(web).click();
    await until(async () => (await root()) === web, 10000);
    // closed again, as what follows expects it
    await row(notes).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Close", exact: true }).click();
    await until(async () => (await row(notes).getAttribute("data-state")) === "closed", 5000);
    await page.locator("[data-activity-bar]").getByRole("tab", { name: /^Explorer/ }).click();
  }

  // ── the panel: groups, rows, marks ───────────────────────────────────────────────────────────
  await page.locator("[data-activity-bar]").getByRole("tab", { name: "Projects" }).click();
  await panel.waitFor({ timeout: 5000 });
  await until(async () => (await row(ticket).count()) > 0 && (await row(notes).count()) > 0, 15000);
  const header = panel.locator(`[data-group="${web}"]`);
  check((await header.getAttribute("data-label")) === "web-app 3.0.0", `the repository's header: package.json name + version (${await header.getAttribute("data-label")})`);
  check((await header.innerText()).includes("2 worktrees"), "…and counts its 2 worktrees");
  check((await row(web).getAttribute("data-state")) === "screen" && ((await row(web).getAttribute("aria-label")) ?? "").startsWith("Main checkout, main"), `the main checkout row is on screen (${await row(web).getAttribute("aria-label")})`);
  const t = row(ticket);
  check((await t.getAttribute("data-origin")) === "jira" && (await t.locator(".pv-proj__ticket").innerText()) === "ACME-7" && (await t.locator(".pv-proj__title").innerText()) === "Fix login redirect", "the ticket's worktree: Jira badge ACME-7 and the ticket's title");
  check(!(await t.innerText()).includes("ACME-7-fix-login"), "LOOK-R26 with a ticket the branch is in the card, not on the row");
  const heights = await panel.locator(".pv-proj__list .pv-proj__row").evaluateAll((els) => [...new Set(els.map((e) => Math.round(e.getBoundingClientRect().height)))]);
  check(heights.length === 1 && heights[0]! >= 50 && heights[0]! <= 54, `LOOK-R26 every row has the same two-line height (${heights.join(", ")})`);
  const h = row(hotfix);
  check((await h.locator(".pv-proj__ticket").count()) === 0 && (await h.innerText()).includes("1 changed"), "the user's own worktree: no badge, 1 changed");
  const listed = await panel.innerText();
  check(!/Main checkout|\bWorktree\b/.test(listed) && !listed.includes("widgets/web") && !listed.includes(tmp), "IDE-50 the list has no kind, repository or folder");
  const iconOf = (l: ReturnType<Page["locator"]>) => l.locator(".pv-proj__icon svg").innerHTML();
  check((await iconOf(t)) === (await iconOf(h)) && (await iconOf(t)) !== (await iconOf(row(web))), "IDE-50 the icons tell worktrees, a ticket's too, from the main checkout");
  const tipOf = async (l: ReturnType<Page["locator"]>, has: string) => {
    await l.hover({ position: { x: 40, y: 8 } });
    const tip = page.getByRole("tooltip").filter({ hasText: has });
    await tip.waitFor({ timeout: 4000 }).catch(() => undefined);
    return (await tip.count()) ? await tip.first().innerText() : "";
  };
  const ht = await tipOf(header, "GitHub");
  check(ht.includes("widgets/web") && ht.includes(web), `…the header's tooltip has them (${JSON.stringify(ht)})`);
  await shot("header-tooltip");
  const tt = await tipOf(t, "ACME-7-fix-login");
  check(/Pull request\s*#482/.test(tt) && tt.includes(ticket), `LOOK-R26 the ticket row's card: branch, pull request, folder (${JSON.stringify(tt)})`);
  const tipCard = page.getByRole("tooltip").filter({ hasText: "ACME-7-fix-login" });
  await tipCard.getByRole("button", { name: "Copy the branch" }).hover();
  await page.waitForTimeout(600);
  check((await tipCard.count()) === 1 && (await tipCard.getByRole("button", { name: /^#482/ }).isVisible()), "LOOK-R26 the card stays while the cursor is on it, its links ready");
  await shot("row-card");
  // a right-click on a link in the card: its own menu, over the card
  const cardMenu = async (link: string) => {
    await tipCard.getByRole("button", { name: link }).click({ button: "right" });
    await menu.waitFor({ timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(300);
    const text = (await menu.innerText().catch(() => "")).replace(/\s+/g, " ");
    // (the point of the menu nearest the card's inside: its top left corner opens at the pointer)
    const box = await menu.boundingBox();
    const card = await tipCard.boundingBox();
    const over = !!box && !!card && box.x < card.x + card.width && box.y < card.y + card.height && (await page.evaluate(([x, y]) => !!document.elementFromPoint(x!, y!)?.closest("[role=menu]"), [box.x + 12, box.y + 12]));
    await shot(`card-menu-${link.replace(/\W/g, "").slice(0, 8)}`);
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden", timeout: 2000 }).catch(() => fail("LOOK-R41 one Escape should close the menu"));
    return { text, over };
  };
  const onRequest = await cardMenu("#482 Fix the login redirect");
  check(onRequest.over, "LOOK-R41 the menu of a link in the card is over the card");
  check(onRequest.text.includes("Open #482 in the browser") && onRequest.text.includes("Ask Claude to review") && !onRequest.text.includes("Remove worktree"), `LOOK-R41 …and is the pull request's (${onRequest.text})`);
  await page.mouse.move(700, 400);
  await tipOf(t, "ACME-7-fix-login");
  const onTicket = await cardMenu("ACME-7");
  check(onTicket.over && onTicket.text.includes("Copy key") && !onTicket.text.includes("Remove worktree"), `LOOK-R41 …the ticket's has its own too (${onTicket.text})`);
  await page.mouse.move(700, 400);
  await tipCard.waitFor({ state: "hidden", timeout: 3000 });
  const wt = await tipOf(h, "Worktree");
  check(wt.includes("Worktree") && wt.includes(hotfix), `…and the row's (${JSON.stringify(wt)})`);
  await page.mouse.move(700, 400);
  const order = await panel.locator(`[data-proj-item][data-dir]`).evaluateAll((els) => els.map((e) => e.getAttribute("data-dir")));
  check(order.indexOf(web) < order.indexOf(ticket) && order.indexOf(ticket) < order.indexOf(hotfix), "rows: main checkout, then the ticket, then other worktrees");
  check((await panel.getByRole("group", { name: "Folders without git" }).innerText()).includes("fixture-react-app"), "a folder without git is listed apart, by its package name");

  // ── the branches' pull requests ──────────────────────────────────────────────────────────────
  await until(async () => (await t.locator("[data-request]").count()) === 1, 15000);
  const number = t.locator("[data-request]");
  check((await number.innerText()).replace(/\s+/g, " ") === "#482 open" && (await number.getAttribute("href")) === "https://github.com/widgets/web/pull/482", "the ticket's row: #482 with the pull request behind it");
  check((await h.locator("[data-request]").innerText()).replace(/\s+/g, " ") === "#461 merged", "the hotfix row: #461 merged (still at the merged commit)");
  check((await row(web).locator("[data-request]").count()) === 0, "main has none: a fork's branch of the same name isn't it");
  const edge = async (l: ReturnType<Page["locator"]>) => Math.round(((await l.boundingBox())?.x ?? 0) + ((await l.boundingBox())?.width ?? 0));
  check((await edge(number)) === (await edge(h.locator("[data-request]"))), "the numbers line up at the right edge");
  const [popup] = await Promise.all([page.context().waitForEvent("page", { timeout: 5000 }), number.click()]);
  check(popup.url().includes("github.com/widgets/web/pull/482") || popup.url() === "about:blank" || popup.url().startsWith("chrome-error"), `a click opens its page (${popup.url()})`);
  await popup.close();
  check((await root()) === web, "…and doesn't open the row");
  const rq = await menuText(number);
  check(rq.includes("Open #482 in the browser") && rq.includes("Show #482 in Pull requests") && rq.includes("Copy") && rq.includes("Ask Claude to review"), `the number's menu (${rq})`);
  await shot("projects-panel");

  // ── filter and chips ─────────────────────────────────────────────────────────────────────────
  await panel.getByLabel("Filter projects").fill("acme");
  await until(async () => (await row(hotfix).count()) === 0, 3000);
  check((await row(ticket).count()) === 1 && (await row(hotfix).count()) === 0 && (await row(notes).count()) === 0, "filter “acme” keeps only the ticket's row");
  await panel.getByLabel("Filter projects").fill("");
  await (await openFilter(page, panel)).getByRole("radio", { name: /From tickets/ }).click();
  check((await row(ticket).count()) === 1 && (await row(web).count()) === 0, "chip From tickets: only ticket worktrees");
  const th = panel.locator('[data-ticket="ACME-7"]');
  check((await th.innerText()).replace(/\s+/g, " ") === "Fix login redirect ACME-7 · 1 project" && (await header.count()) === 0, `IDE-206 the ticket is the header (${JSON.stringify(await th.innerText())})`);
  const under = (await row(ticket).innerText()).replace(/\s+/g, " ");
  check(under.startsWith("web-app") && !under.includes("ACME-7") && !/(^| )0( |$)/.test(under), `IDE-206 its row is the project, the ticket not said again (${under})`);
  await until(async () => (await row(ticket).locator("[data-request]").count()) === 1, 5000);
  check((await row(ticket).locator("[data-request]").innerText()).replace(/\s+/g, " ") === "#482 open", "…with its pull request");
  await shot("by-ticket");
  const thm = await menuText(th);
  check(thm.includes("Open ticket ACME-7") && thm.includes("Collapse all") && thm.includes("Copy") && thm.includes("Ask Claude about this ticket"), `the ticket header's menu (${thm})`);
  await page.keyboard.press("Escape");
  await th.focus();
  await page.keyboard.press("ArrowLeft");
  check(await until(async () => (await row(ticket).count()) === 0, 2000), "← folds the ticket");
  await page.keyboard.press("ArrowRight");
  check(await until(async () => (await row(ticket).count()) === 1, 2000), "→ opens it again");
  await panel.getByRole("button", { name: "Stop showing only From tickets" }).click();
  await until(async () => (await row(web).count()) === 1, 3000);

  // ── menus ────────────────────────────────────────────────────────────────────────────────────
  const tm = await menuText(t);
  check(tm.includes("Open ticket ACME-7") && tm.includes("Copy") && tm.includes("Ask Claude about this worktree") && tm.includes("Remove worktree…") && tm.includes("Remove worktree and branch…"), `ticket row menu (${tm.slice(0, 200)})`);
  const bm = await menuText(t.locator(".pv-proj__ticket"));
  check(bm.includes("Open ticket") && bm.includes("Copy key") && bm.includes("Change ticket…") && bm.includes("Detach ticket"), `ticket badge menu (${bm})`);
  const gm = await menuText(header);
  check(gm.includes("Open main checkout") && gm.includes("New worktree…") && gm.includes("Prune missing worktrees") && gm.includes("Remove from list"), `repository header menu (${gm.slice(0, 200)})`);
  const listBox = await panel.locator("[role=tree]").boundingBox();
  const am = await menuText(panel.locator("[role=tree]"), { x: 20, y: (listBox?.height ?? 40) - 6 });
  check(am.includes("Open folder…") && am.includes("Show") && am.includes("Collapse all") && am.includes("Ask Claude what's in progress"), `empty area menu (${am})`);
  await row(web).focus();
  await page.keyboard.press("Shift+F10");
  check(await until(() => menu.isVisible(), 2000), "⇧F10 on a focused row opens its menu");
  await page.keyboard.press("Escape");

  // ── the ticket's worktree on screen: the chip, and the read in the status bar ─────────────────
  await page.evaluate(() => {
    const seen: string[] = ((window as any).__scanSeen = []);
    new MutationObserver(() => document.querySelectorAll('[data-scan="running"] .pv-scan__text').forEach((e) => seen.push(e.textContent ?? ""))).observe(document.querySelector(".pv-status")!, { childList: true, subtree: true, characterData: true });
  });
  await t.click({ position: { x: 60, y: 10 } });
  await until(async () => (await root()) === ticket, 30000);
  await until(async () => !(await store("s.scan && s.scan.phase !== 'typed'")), 60000);
  const seen = (await page.evaluate(() => (window as any).__scanSeen)) as string[];
  check(seen.some((s) => /files|types/i.test(s)), `the status bar said what was read (${[...new Set(seen.map((s) => s.split(/[·…]/)[0]!.trim()))].join(", ")})`);
  check((await page.locator(".pv-status").innerText()).includes("Types ready"), "…and gave the place back to the types");
  const chip = page.locator("[data-request].pv-req--chip");
  await until(async () => (await chip.count()) === 1, 10000);
  check((await chip.innerText()).replace(/\s+/g, " ").trim() === "#482 open", "the top bar's link: #482 open");
  await chip.focus();
  await page.keyboard.press("Shift+F10");
  check(await until(() => menu.isVisible(), 2000), "⇧F10 on the chip opens its menu");
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden", timeout: 2000 }).catch(() => {});
  // a read held at each state: the steps, Cancel, a failure with its message
  await page.evaluate((path) => (window as any).__pv.getState().setScan({ path, phase: "types", stage: "types", withTypes: true, startedAt: Date.now(), reason: "outdated", parse: { done: 1204, total: 1204 }, types: { done: 585, total: 1204, loading: false, since: Date.now() } }), ticket);
  const reading = page.locator(".pv-scan");
  check((await reading.innerText()).includes("Adding types · 585 / 1,204"), `the reading item (${await reading.innerText()})`);
  const sm = await menuText(reading);
  check(sm.includes("Show the steps") && sm.includes("Cancel reading"), `its menu (${sm})`);
  await reading.click();
  const steps = page.locator(".pv-scan__pop");
  await steps.waitFor({ timeout: 3000 });
  check((await steps.innerText()).includes("Loading types") && (await steps.getByRole("button", { name: "Cancel" }).count()) === 1, "a click shows the steps and Cancel");
  await page.waitForTimeout(300);
  await shot("reading");
  await page.keyboard.press("Escape");
  await page.evaluate((path) => (window as any).__pv.getState().setScan({ path, phase: "failed", withTypes: true, startedAt: Date.now(), message: "The connection to the app closed before the project was read." }), ticket);
  check((await reading.innerText()).startsWith("Couldn't read"), `a failure stays in words (${await reading.innerText()})`);
  const fm = await menuText(reading);
  check(fm.includes("Try again") && fm.includes("Copy the message") && fm.includes("Dismiss"), `its menu (${fm})`);
  await shot("reading-failed");
  await page.getByRole("button", { name: "Dismiss", exact: true }).click();
  check((await reading.count()) === 0, "Dismiss gives the place back");
  await row(web).click({ position: { x: 60, y: 10 } });
  await until(async () => (await root()) === web, 20000);
  await t.click({ button: "right", position: { x: 6, y: 10 } });
  await page.getByRole("menuitem", { name: "Close", exact: true }).click();
  await until(async () => (await t.getAttribute("data-state")) === "closed", 5000);

  // ── New worktree… opens it ───────────────────────────────────────────────────────────────────
  await panel.getByRole("button", { name: "New worktree…" }).click();
  const dlg = page.getByRole("dialog", { name: "New worktree" });
  await dlg.waitFor({ timeout: 3000 });
  await dlg.locator("[data-worktree-branch]").fill("feature-x");
  await page.waitForTimeout(500);
  await shot("new-worktree");
  await dlg.getByRole("button", { name: "Create and open" }).click();
  await until(async () => ((await root()) ?? "").startsWith(worktrees), 30000);
  const made = (await root()) ?? "";
  check(made.startsWith(worktrees) && existsSync(made) && gitIn(web)("worktree", "list").includes("feature-x"), `New worktree made feature-x in the app's worktrees folder and opened it (${made})`);
  await until(async () => (await row(made).getAttribute("data-state")) === "screen", 15000);
  check((await row(made).getAttribute("data-state")) === "screen" && (await panel.isVisible()), "…the panel stays on screen with the new row selected");
  check((await row(web).getAttribute("data-state")) === "open", "…and the main checkout is still open");

  // ── what runs (IDE-84) ───────────────────────────────────────────────────────────────────────
  check(!/^Open$/m.test(await panel.locator(".pv-proj__list").innerText()), "IDE-84 an open row has no word");
  check((await panel.locator("[data-running-now]").count()) === 0, "nothing runs: no Running now");
  const started = await page.evaluate((path) => fetch("/api/scripts/run", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path, script: "serve-it" }) }).then((r) => r.status), notes);
  const now = panel.locator(`[data-run-dir="${notes}"]`);
  check(await until(async () => /serve-it[\s\S]*:4599/.test(await now.innerText()), 9000), `IDE-84 a closed project's script is in Running now with its port (${started}, ${await now.innerText().catch(() => "none")})`);
  check((await row(notes).locator(".pv-proj__run").innerText()) === ":4599" && (await row(notes).getAttribute("data-state")) === "closed", "IDE-84 …and its row has the port, a link");
  await shot("running");
  const nw = await menuText(now);
  check(nw.includes("Show the output of serve-it") && nw.includes("Open serve-it :4599 in the browser") && nw.includes("Stop serve-it") && nw.includes("Ask Claude about this project"), `its menu (${nw})`);
  await (await openFilter(page, panel)).getByRole("radio", { name: /^Running/ }).click();
  check((await row(notes).count()) === 1 && (await row(web).count()) === 0, "the Running filter keeps only its row");
  await panel.getByRole("button", { name: "Stop showing only Running" }).click();
  await now.getByRole("button", { name: /Show the output/ }).click();
  check(await until(async () => (await root()) === notes && (await page.getByText(/^listening on http/).last().isVisible()), 20000), `a click opens the project on its output (${await root()})`);
  await shot("running-output");
  await now.getByRole("button", { name: /^Stop serve-it/ }).click();
  check(await until(async () => (await panel.locator("[data-running-now]").count()) === 0, 9000), "IDE-84 Stop ends it where it runs");
  await row(made).click();
  await until(async () => (await root()) === made, 10000);
  await row(notes).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Close", exact: true }).click();
  check(await until(async () => (await row(notes).getAttribute("data-state")) === "closed", 5000), "…and its project closes again");

  // ── Remove worktree ──────────────────────────────────────────────────────────────────────────
  await row(web).click();
  await until(async () => (await root()) === web, 10000);
  await row(made).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Remove worktree and branch…" }).click();
  const rm = page.getByRole("dialog", { name: /^Remove / });
  await rm.waitFor({ timeout: 3000 });
  await rm.locator("[data-worktree-remove]").click();
  await until(async () => (await row(made).count()) === 0, 10000);
  check(!existsSync(made) && !gitIn(web)("branch", "--list", "feature-x").trim(), "Remove worktree and branch: the folder and the branch are gone");
  await until(async () => (await panel.getByRole("group", { name: "Missing folders" }).count()) === 0, 5000);
  check((await panel.getByRole("group", { name: "Missing folders" }).count()) === 0, "…and it isn't listed as a missing folder (its snapshots went with it)");

  // ── chats share the folder, and a worktree asked for in one (IDE-64, IDE-65) ───────────────────
  const say = async (text: string) => {
    const box = page.getByRole("textbox", { name: /^Message/ }).first();
    await box.click();
    await box.fill(text);
    await page.keyboard.press("Enter");
  };
  const trust = async () => {
    await waits.getByRole("button", { name: "Review trust" }).click();
    await page.locator("[role=dialog]", { has: page.locator("[data-trust]") }).getByRole("button", { name: "Trust project" }).click();
  };
  const agent = <T,>(read: string) => page.evaluate((r) => new Function("a", `return ${r}`)((window as any).__pvAgent.getState()), read) as Promise<T>;
  await page.evaluate(() => (window as any).__pvAgent.getState().setOpen(true));
  await page.getByRole("button", { name: "New thread" }).waitFor({ timeout: 10000 });
  await say("[[sleep 2500]]");
  await until(() => agent<boolean>("a.running"), 5000);
  await page.getByRole("button", { name: "New thread" }).click();
  const nt = page.getByRole("dialog", { name: /^New thread/ });
  await nt.getByRole("textbox", { name: /^Title/ }).fill("Header work");
  check((await nt.getByRole("switch").count()) === 0 && (await nt.innerText()).includes("Another chat in the same folder"), "IDE-64 the New thread dialog offers no copy of the project");
  await shot("new-thread");
  await nt.getByRole("button", { name: "Create thread" }).click();
  await nt.waitFor({ state: "hidden" });
  await say("[[where]]");
  const waits = page.getByRole("list", { name: "Queued messages" });
  check(await until(async () => (await waits.innerText()).includes("Waits for “Main”"), 5000), "IDE-64 its message waits for the chat that works in the folder");
  await shot("waiting-chat");
  const wm = await menuText(waits.getByRole("listitem"));
  check(wm.includes("Do it in a new worktree"), `the waiting message's menu (${wm})`);
  check(await until(async () => (await agent<string>("JSON.stringify(a.items)")).includes("fake-where"), 10000), "IDE-64 …and goes by itself once that one ends");
  const said = await agent<string>("JSON.stringify(a.items)");
  check(said.includes(web) && !said.includes("/threads/") && gitIn(web)("worktree", "list").trim().split("\n").length === 3, "IDE-64 it works in the same folder: no worktree was made");

  await say("[[worktree fix/header Tidy the header]]");
  await until(async () => ((await root()) ?? "").startsWith(worktrees), 30000);
  const chatTree = (await root()) ?? "";
  check(chatTree.startsWith(worktrees) && gitIn(chatTree)("branch", "--show-current").trim() === "fix/header", `IDE-65 asked in the chat, the app made the worktree and opened it (${chatTree})`);
  check(await until(async () => (await agent<string>("JSON.stringify(a.items)")).includes("fake-options") && (await agent<string>("JSON.stringify(a.items)")).includes("Tidy the header") && !(await agent<boolean>("a.running")), 15000), "IDE-65 IDE-66 trusted like its project, the chat goes on there with the task at once");
  check((await agent<string>("JSON.stringify(a.items)")).includes("From the chat “Header work” in web-app"), "IDE-65 …and says where it came from");
  await until(async () => (await row(chatTree).locator(".pv-proj__chat").count()) === 1, 10000);
  check((await row(chatTree).locator(".pv-proj__chat").count()) === 1 && (await row(chatTree).getAttribute("data-origin")) === "claude" && (await panel.locator(".pv-proj__chat").count()) === 1, "IDE-65 only its row is marked");
  await page.waitForTimeout(500);
  await shot("chat-worktree");
  await row(web).click();
  await until(async () => (await root()) === web, 10000);
  const card = page.locator('[data-worktree-card="fix/header"]');
  check(await until(() => card.getByRole("button", { name: "Open worktree" }).isVisible(), 8000), "IDE-65 the chat that asked has a card that opens it");
  const cm = await menuText(card);
  check(cm.includes("Open worktree") && cm.includes("Copy branch name") && cm.includes("Copy task"), `the card's menu (${cm})`);
  await shot("worktree-card");

  // a waiting message done in a worktree of its own; the project has an assistant file its branch hasn't: not trusted like it
  writeFileSync(join(web, "CLAUDE.md"), "Local notes\n");
  await say("[[sleep 4000]]");
  await until(() => agent<boolean>("a.running"), 5000);
  await page.getByRole("tablist", { name: "Claude threads" }).getByRole("tab", { name: /^Main/ }).click();
  await say("Tidy the footer");
  await letMeAnswer();
  await waits.getByRole("button", { name: "Do it in a new worktree" }).click({ timeout: 5000 });
  await until(async () => ((await root()) ?? "").includes("tidy-the-footer"), 30000);
  await page.locator("[role=dialog]", { has: page.locator("[data-trust]") }).getByRole("button", { name: "Stay in Restricted mode" }).click();
  const own = (await root()) ?? "";
  check(await until(async () => (await waits.innerText()).includes("Waits until you trust this worktree"), 10000), "IDE-66 with other assistant files than its project, it is restricted and the message waits");
  await shot("restricted-worktree");
  const um = await menuText(waits.getByRole("listitem"));
  check(um.includes("Review trust") && !um.includes("Send now"), `the waiting task's menu (${um})`);
  await trust();
  check(own.includes("tidy-the-footer") && (await until(async () => (await agent<string>("JSON.stringify(a.items)")).includes("Tidy the footer"), 10000)), `IDE-64 a waiting message goes to a worktree of its own (${own})`);
  await until(async () => !(await agent<boolean>("a.running")), 10000);
  for (const dir of [own, chatTree]) {
    await row(dir).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Close", exact: true }).click();
    await until(async () => (await row(dir).getAttribute("data-state")) === "closed", 10000);
  }
  if ((await root()) !== web) await row(web).click();
  await until(async () => (await root()) === web, 10000);

  // ── a thread with its own copy, discarded slowly ─────────────────────────────────────────────
  const copy = await page.evaluate(async (path) => (await (await fetch("/api/threads", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path, title: "Old copy", isolated: true }) })).json()) as { id: string; dir: string }, web);
  await page.reload();
  await until(async () => (await root()) === web, 20000);
  await page.evaluate(() => (window as any).__pvAgent.getState().setOpen(true));
  const strip = page.getByRole("tablist", { name: "Claude threads" });
  const old = strip.locator(`[data-thread="${copy.id}"]`);
  await old.click({ timeout: 15000 });
  if (!(await panel.isVisible())) await page.locator("[data-activity-bar]").getByRole("tab", { name: "Projects" }).click();
  await until(async () => (await row(copy.dir).count()) === 1, 15000);
  let release = () => {};
  const held = new Promise<void>((ok) => (release = ok));
  await page.route("**/api/threads/finish", async (r) => (await held, await r.continue()));
  await old.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Discard…" }).click();
  await page.getByRole("dialog", { name: /^Discard Old copy/ }).getByRole("button", { name: "Discard", exact: true }).click();
  const grayed = async (l: ReturnType<Page["locator"]>) => (await l.getAttribute("aria-disabled")) === "true" && (await l.evaluate((e) => getComputedStyle(e).opacity)) === "0.5";
  check(await until(async () => (await grayed(old)) && (await grayed(row(copy.dir))), 2000), "IDE-75 the thread's tab and its row in Projects are grayed out at once");
  check((await strip.getByRole("tab", { name: /^Main/ }).getAttribute("aria-selected")) === "true", "IDE-75 …and the project shows Main");
  await old.click({ force: true });
  await row(copy.dir).click({ force: true });
  await page.waitForTimeout(300);
  check((await old.getAttribute("aria-selected")) === "false" && (await root()) === web, "IDE-75 …neither opens any more");
  const rowMenu = await menuText(row(copy.dir), undefined, true);
  check(rowMenu.includes("Discarding…") && !rowMenu.includes("Open"), `its row's menu (${rowMenu})`);
  const tabMenu = await menuText(old, undefined, true);
  check(tabMenu.trim() === "Old copy Discarding…", `its tab's menu (${tabMenu})`);
  await page.mouse.move(700, 500);
  await page.waitForTimeout(300);
  await shot("discarding");
  release();
  check(await until(async () => (await old.count()) === 0 && (await row(copy.dir).count()) === 0, 8000), "IDE-75 …and both go once its folder is deleted");
  check(!existsSync(copy.dir), "its folder is gone");
  await page.unroute("**/api/threads/finish");

  // ── closing a chat (IDE-89) ──────────────────────────────────────────────────────────────────
  const chatTab = strip.getByRole("tab", { name: /^Header work/ });
  await chatTab.click();
  await until(async () => (await agent<string>("JSON.stringify(a.items)")).includes("fake-where"), 5000);
  await say("[[sleep 20000]]");
  await until(() => agent<boolean>("a.running"), 5000);
  const chatMenu = await menuText(chatTab);
  check(chatMenu.includes("Stop") && chatMenu.includes("Close"), `the chat's menu (${chatMenu})`);
  check((await strip.getByRole("button", { name: "Close Main" }).count()) === 0, "IDE-89 Main has no close");
  await shot("chat-tabs");
  await chatTab.getByRole("button", { name: "Close Header work", includeHidden: true }).click();
  const ask = page.getByRole("dialog", { name: "Close Header work?" });
  await ask.waitFor();
  await shot("close-working-chat");
  await ask.getByRole("button", { name: "Stop and close" }).click();
  check(await until(async () => (await chatTab.count()) === 0, 12000), "IDE-89 closed, its tab goes");
  await page.getByRole("button", { name: /^History/ }).click();
  const kept = page.getByRole("list", { name: "Past conversations" }).getByRole("listitem").filter({ hasText: "Header work" });
  check(await until(async () => (await kept.count()) === 1, 5000), "IDE-89 its conversation is in Main's History");
  await shot("closed-chat-in-history");
  // (not a reload: what comes next needs the Projects panel as it is)
  const saved = () => page.evaluate(async (path) => (await (await fetch(`/api/agent/history?path=${encodeURIComponent(path)}&thread=main`)).json()) as { past: { title: string }[] }, web);
  check(await until(async () => (await saved()).past.some((r) => r.title === "Header work"), 5000), "IDE-89 …and saved there");

  // ── no project open ──────────────────────────────────────────────────────────────────────────
  await row(web).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Close", exact: true }).click();
  await until(async () => !(await root()), 10000);
  const none = page.locator("[data-no-project]");
  check(!(await root()) && (await none.isVisible()) && (await none.innerText()).includes("No project open"), "closing the last project shows No project open");
  check(await panel.isVisible(), "…with the Projects panel beside it");
  check((await none.getByRole("button", { name: /^Reopen / }).count()) === 1, "…a Reopen button for the last folder");
  await until(async () => (await none.locator(`[data-dir="${ticket}"]`).count()) === 1, 5000);
  check((await none.locator(`[data-dir="${ticket}"]`).count()) === 1, "…and the ticket worktree under Your ticket worktrees");
  const nm = await menuText(none, { x: 10, y: 10 });
  check(nm.includes("Open folder…") && nm.includes("Reopen"), `the page's menu (${nm})`);
  await shot("no-project");
  await none.getByRole("button", { name: /^Reopen / }).click();
  await until(async () => !!(await root()), 20000);
  check(!!(await root()), `Reopen brings a project back (${await root()})`);

  const bad = errors.filter((e) => !/Failed to load resource/.test(e));
  check(bad.length === 0, `no console errors${bad.length ? `: ${bad.slice(0, 3).join(" | ")}` : ""}`);
} catch (e) {
  fail(`threw: ${(e as Error).stack ?? e}`);
  if (process.env.DEBUG) console.log(serverLog.slice(-3000));
} finally {
  await browser.close();
  console.log(failures ? `\n${failures} failed` : "\nall passed");
  process.exit(process.exitCode ?? 0);
}
