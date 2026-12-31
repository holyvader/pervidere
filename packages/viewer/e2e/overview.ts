/**
 * Headless end-to-end test of the Overview (Bart 2026-12-31, variant A of its design): the map of every
 * project by ticket, what goes on in each, the side panel's Changes and Chat for a project that isn't the
 * open one, a ticket's too, every right-click menu, and the dialogs that act on several projects at once.
 * Sets itself up like e2e/projects.ts: two repositories (web, api) with a worktree each for ACME-7, one of web
 * for nothing, a folder without git; a dev server on PORT (default 5257) with the fake assistant and the fake gh.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/overview.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { openFilter } from "./filterMenu.ts";
import { fixtureLogin, signIn, trustWhenAsked } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5257);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-overview-e2e-")));
const [web, webTicket, hotfix, api, apiTicket, notes] = ["web", "web-acme-7", "web-hotfix", "api", "api-acme-7", "notes"].map((d) => join(tmp, d)) as [string, string, string, string, string, string];
const world = join(tmp, "host.json");
const snapshots = join(tmp, "snapshots");
const gitIn = (cwd: string) => (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
const copy = (from: string, to: string, name: string) => {
  cpSync(join(repo, "packages/fixtures", from), to, { recursive: true, filter: (src) => !src.includes(".explorer") });
  const pkg = JSON.parse(readFileSync(join(to, "package.json"), "utf8"));
  writeFileSync(join(to, "package.json"), JSON.stringify({ ...pkg, name, version: "1.0.0", scripts: { ...pkg.scripts, "serve-it": `node -e "console.log('listening on http://localhost:4599'); setInterval(() => {}, 1000)"` } }, null, 2) + "\n");
};
copy("react-app", notes, "notes");
const ISSUE = JSON.stringify({ plugin: "jira", view: "issues", row: "ACME-7", kicker: "ACME-7", title: "Show a countdown before the session ends" });
for (const [dir, tree, name] of [[web, webTicket, "web-app"], [api, apiTicket, "session-api"]] as const) {
  copy("react-app", dir, name);
  writeFileSync(join(dir, ".gitignore"), ".explorer/\nnode_modules/\n");
  const git = gitIn(dir);
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@t");
  git("config", "user.name", "t");
  git("add", "-A");
  git("commit", "-qm", "init");
  git("worktree", "add", "-q", "-b", "ACME-7-countdown", tree);
  git("config", "branch.ACME-7-countdown.pervidereissue", ISSUE);
  git("remote", "add", "origin", `https://github.com/widgets/${name}.git`);
}
gitIn(web)("worktree", "add", "-q", "-b", "hotfix", hotfix);
// the ticket's work in web: one commit and one file that isn't committed; in api one changed file
writeFileSync(join(webTicket, "src/countdown.ts"), "export const LEFT = 60;\n\nexport function countdown(from: number) {\n  return Math.max(0, from - 1);\n}\n");
gitIn(webTicket)("add", "-A");
gitIn(webTicket)("commit", "-qm", "countdown");
appendFileSync(join(webTicket, "package.json"), "\n");
writeFileSync(join(webTicket, "NOTES.md"), "# Countdown\n\nStill to do: the dialog.\n");
writeFileSync(join(apiTicket, "TIMEOUT.md"), "60 seconds\n");
{
  const sha = gitIn(webTicket)("rev-parse", "HEAD").trim();
  writeFileSync(world, JSON.stringify({ gh: "ok", requests: [{ author: "eve", sha, baseBranch: "main", number: 1210, title: "Countdown", headBranch: "ACME-7-countdown", state: "open" }] }));
}
for (const dir of [notes, api, apiTicket, web, webTicket]) execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), dir, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
  cwd: repo,
  env: { ...process.env, PERVIDERE_FAKE_AGENT: "1", PERVIDERE_FAKE_HOST: "1", PERVIDERE_FAKE_HOST_FILE: world, PERVIDERE_SNAPSHOTS: snapshots, PERVIDERE_THREADS_DIR: join(tmp, "threads"), PERVIDERE_WORKTREES_DIR: join(tmp, "worktrees") },
  detached: true,
  stdio: ["ignore", "pipe", "pipe"],
});
process.on("exit", () => {
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(tmp, { recursive: true, force: true });
});
await signIn(server, notes, web, webTicket, api, apiTicket);

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page: Page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: outDir ? 2 : 1, httpCredentials: fixtureLogin(url) });
await trustWhenAsked(page);
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("response", (r) => r.status() >= 400 && console.log(`  (HTTP ${r.status()} ${r.request().method()} ${r.url().replace(url, "/")})`));
const check = (cond: boolean, msg: string) => {
  if (cond) return console.log(`✓ ${msg}`);
  console.error(`✖ ${msg}`);
  process.exitCode = 1;
};
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));
const until = async (fn: () => Promise<boolean>, ms = 10_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(100)) if (await fn().catch(() => false)) return true;
  return false;
};
await page.addInitScript(() => {
  if (!localStorage.getItem("pervidere.scanMerge")) localStorage.setItem("pervidere.scanMerge", "false");
});
const root = () => page.evaluate(() => (window as any).__pv.getState().snapshot?.rootDir as string | undefined);
const menu = page.locator("[role=menu]").last();
const over = page.getByRole("region", { name: "Overview", exact: true });
const card = (dir: string) => over.locator(`[data-card="${dir}"]`);
const frame = over.locator('[data-ticket="ACME-7"]');
const side = over.locator("[data-overview-side]");
const text = async (l: ReturnType<Page["locator"]>) => (await l.innerText().catch(() => "")).replace(/\s+/g, " ");
async function menuText(target: ReturnType<Page["locator"]>, position?: { x: number; y: number }) {
  await target.first().click({ button: "right", ...(position ? { position } : {}) });
  await menu.waitFor({ timeout: 3000 }).catch(() => {});
  const t = await text(menu);
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden", timeout: 2000 }).catch(() => {});
  return t;
}
const pickItem = async (target: ReturnType<Page["locator"]>, name: string | RegExp, position?: { x: number; y: number }) => {
  await target.first().click({ button: "right", ...(position ? { position } : {}) });
  await page.getByRole("menuitem", { name }).first().click();
};

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 20000 });
  if ((await root()) !== web) await page.evaluate((d) => (window as any).__pvProjects.read(d, {}), web);
  await until(async () => (await root()) === web, 20000);

  // ── the view, and its map ─────────────────────────────────────────────────────────────────────
  const icon = page.locator("[data-activity-bar]").getByRole("tab", { name: /^Overview/ });
  await icon.click();
  check(await until(async () => (await frame.count()) === 1 && (await card(notes).count()) === 1, 20000), "IDE-215 the rail's Overview shows a map with the ticket and the projects");
  check((await frame.locator("[data-card]").count()) === 2 && (await frame.locator(`[data-card="${webTicket}"]`).count()) === 1 && (await frame.locator(`[data-card="${apiTicket}"]`).count()) === 1, "IDE-215 the ticket is a frame round its two projects");
  check((await over.locator("[data-ticket]").count()) === 1 && (await over.locator("[data-ticket] [data-card]").count()) === 2 && (await Promise.all([web, api, hotfix, notes].map((d) => card(d).count()))).every((n) => n === 1), "IDE-215 a project without a ticket is a card of its own, in no group");
  check(await until(async () => /2 files|3 files/.test(await text(card(webTicket))) && (await text(card(webTicket))).includes("#1210")), `IDE-215 a card says its branch, its changes and its request (${await text(card(webTicket))})`);
  await page.waitForTimeout(500);
  const boxes = await over.locator(".react-flow__node").evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => [r.left, r.top, r.right, r.bottom]));
  check(boxes.every((a, i) => boxes.every((b, j) => i === j || a[2]! <= b[0]! || b[2]! <= a[0]! || a[3]! <= b[1]! || b[3]! <= a[1]!)), "no card lies over another");
  await shot("map");

  // ── changes, without opening the project ──────────────────────────────────────────────────────
  await card(webTicket).click({ position: { x: 200, y: 12 } });
  check(await until(async () => (await side.locator("[data-file]").count()) === 3), `IDE-216 a click shows the worktree's changes since its branch started, the commit's too (${await side.locator("[data-file]").count()} files)`);
  check((await root()) === web && (await text(side)).includes("since the branch started"), "IDE-216 …while the open project stays, and it says since when");
  await side.locator('[data-file="src/countdown.ts"]').click();
  check(await until(async () => (await text(side.locator('[data-lines="src/countdown.ts"]'))).includes("Math.max(0, from - 1)")), "IDE-216 a file's changed lines show under the list");
  await shot("changes");
  const fileMenu = await menuText(side.locator('[data-file="NOTES.md"]'));
  check(["Open in Code", "Show in All changes", "Copy", "Ask Claude about this change"].every((x) => fileMenu.includes(x)) && !fileMenu.includes("Revert"), `a file's menu; nothing to revert against a branch (${fileMenu})`);

  // ── the menus ─────────────────────────────────────────────────────────────────────────────────
  const cardMenu = await menuText(card(webTicket), { x: 200, y: 12 });
  check(["Open project", "Show changes", "Show chat", "Ticket ACME-7", "Pull request #1210", "Commit…", "Copy", "Show in", "Ask Claude about this worktree", "Remove worktree…"].every((x) => cardMenu.includes(x)), `IDE-219 a card's menu (${cardMenu})`);
  const ticketMenu = await menuText(frame.locator("[data-ticket-head]"), { x: 250, y: 10 });
  check(["Show changes of every project", "Open ticket ACME-7", "Commit in 2 projects…", "Collapse", "Ask Claude about this ticket", "Remove its 2 worktrees…"].every((x) => ticketMenu.includes(x)), `IDE-219 a ticket's menu (${ticketMenu})`);
  const mapMenu = await menuText(over.locator(".react-flow__pane"), { x: 5, y: 5 });
  check(["New worktree…", "Open folder…", "Show", "Fit everything", "Arrange again", "Collapse all tickets", "Ask Claude what's in progress"].every((x) => mapMenu.includes(x)), `IDE-219 the empty map's menu (${mapMenu})`);
  check((await menuText(card(webTicket).locator("[data-request]"))).includes("in Compare"), "the request's number keeps its own menu");
  await card(notes).focus();
  await page.keyboard.press("Shift+F10");
  await menu.waitFor({ timeout: 3000 }).catch(() => {});
  check((await text(menu)).includes("Remove from list"), "the menu opens from the keyboard too");
  await page.keyboard.press("Escape");

  // ── the chat of a project that isn't open ─────────────────────────────────────────────────────
  await pickItem(card(apiTicket), "Show chat", { x: 200, y: 12 });
  const chat = side.locator("[data-overview-chat]");
  const box = chat.getByRole("textbox", { name: /^Message to Claude in session-api/ });
  await box.waitFor({ timeout: 5000 });
  await box.fill("What is the timeout?");
  await box.press("Enter");
  check(await until(async () => (await text(chat.locator("[data-ai-log]"))).includes("What is the timeout?") && (await text(chat.locator("[data-ai-log]"))).length > 60, 20000), "IDE-217 a message is sent and answered in a project that isn't the open one");
  check((await root()) === web && !(await page.evaluate((d) => JSON.stringify(Object.values((window as any).__pvThreads?.getState?.().byProject?.[d]?.conv ?? {})), web)).includes("What is the timeout?"), "IDE-217 …which stays open, its own chat untouched");
  await shot("chat");
  await box.fill("Pick one [[ask]]");
  await box.press("Enter");
  check(await until(async () => /asks/.test(await text(card(apiTicket))), 20000), `IDE-215 the card says that its assistant asks (${await text(card(apiTicket))})`);
  await shot("asks");
  await chat.getByRole("button", { name: /^Top bar/ }).click();
  await chat.getByRole("button", { name: /^Price/ }).click();
  await chat.getByRole("button", { name: "Send answers" }).click();
  check(await until(async () => (await text(chat.locator("[data-ai-log]"))).includes('"Where should the filters go?":"Top bar"') && !/asks/.test(await text(card(apiTicket))), 20000), "IDE-217 its question is answered from the Overview");
  const chatMenu = await menuText(chat.locator("[data-ai-log]"), { x: 60, y: 60 });
  check(chatMenu.includes("Copy"), `a message has the chat's menu (${chatMenu.slice(0, 120)})`);

  // ── a ticket: every project's changes, its chats, one message to several ───────────────────────
  await frame.locator("[data-ticket-head]").click({ position: { x: 250, y: 10 } });
  await side.getByRole("radio", { name: /^Changes/ }).click();
  check(await until(async () => (await side.locator("[data-changes]").count()) === 2 && (await side.locator(`[data-changes="${apiTicket}"] [data-file="TIMEOUT.md"]`).count()) === 1), "IDE-216 a ticket shows the changes of each of its projects");
  await shot("ticket-changes");
  await side.getByRole("radio", { name: /^Chat/ }).click();
  check((await side.locator("[data-chat-of]").count()) === 2, "IDE-218 a ticket's Chat lists its projects' chats");
  await side.getByRole("textbox", { name: "Message to 2 projects" }).fill("Say hello");
  await shot("ticket-chat");
  await side.locator("[data-send-many]").click();
  for (const dir of [webTicket, apiTicket]) {
    await side.locator(`[data-chat-of="${dir}"]`).click();
    check(await until(async () => (await text(chat.locator("[data-ai-log]"))).includes("Say hello"), 15000), `IDE-218 the message reached ${dir.split("/").pop()}`);
    await frame.locator("[data-ticket-head]").click({ position: { x: 250, y: 10 } });
  }

  // ── folding, search, filter ───────────────────────────────────────────────────────────────────
  await frame.getByRole("button", { name: "Collapse" }).click();
  check((await frame.locator("[data-card]").count()) === 0, "a ticket folds");
  await frame.getByRole("button", { name: "Expand" }).click();
  await over.getByRole("textbox", { name: "Search the Overview" }).fill("countdown");
  check(await until(async () => (await over.locator("[data-card]").count()) === 2), "the search leaves the ticket's projects");
  await over.getByRole("textbox", { name: "Search the Overview" }).fill("");
  // something runs in a project that isn't open
  await page.evaluate((path) => fetch("/api/scripts/run", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path, script: "serve-it" }) }), webTicket);
  check(await until(async () => (await text(card(webTicket))).includes("localhost:4599"), 12000), "IDE-215 a card says what runs there, with its address");
  check((await menuText(card(webTicket).locator("[data-run-url]"))).includes("Restart"), "the address has its own menu");
  await openFilter(page, over);
  await page.locator('.pv-filterchoice[data-value="running"]').click();
  check(await until(async () => (await over.locator("[data-card]").count()) === 1), "Show › Running leaves the one that runs");
  await shot("running");
  await over.getByRole("button", { name: "Stop showing only Running" }).click();
  await pickItem(frame.locator("[data-ticket-head]"), /^Stop serve-it/, { x: 250, y: 10 });
  check(await until(async () => !(await text(card(webTicket))).includes("localhost:4599"), 12000), "the ticket's menu stops what runs in its projects");

  // ── moving a card ─────────────────────────────────────────────────────────────────────────────
  const at = async () => (await card(notes).boundingBox())!;
  const was = await at();
  await page.mouse.move(was.x + 150, was.y + 14);
  await page.mouse.down();
  await page.mouse.move(was.x + 190, was.y + 74, { steps: 6 });
  await page.mouse.up();
  const now = await at();
  check(Math.abs(now.y - was.y - 60) < 12 && (await page.evaluate(() => localStorage.getItem("pervidere.overview.moved")))!.includes("notes"), "IDE-220 a dragged card stays where it was put");
  await over.getByRole("button", { name: "Arrange again" }).click();
  check(await until(async () => (await page.evaluate(() => localStorage.getItem("pervidere.overview.moved"))) === null), "IDE-220 Arrange again puts it back");

  // ── several projects at once: asked first ─────────────────────────────────────────────────────
  await pickItem(frame.locator("[data-ticket-head]"), /^Commit in 2 projects/, { x: 250, y: 10 });
  const commit = page.getByRole("dialog", { name: /^Commit in the projects of ACME-7/ });
  await commit.waitFor({ timeout: 5000 });
  await until(async () => (await text(commit)).includes("2 files") && (await text(commit)).includes("1 file"));
  check(!(await commit.locator("[data-commit-many]").isEnabled()), "IDE-219 no commit before there is a message");
  await commit.getByRole("textbox").fill("ACME-7 Countdown");
  await shot("commit");
  await commit.locator("[data-commit-many]").click();
  check(await until(async () => !(await commit.isVisible()), 15000) && [webTicket, apiTicket].every((d) => gitIn(d)("log", "-1", "--format=%s").trim() === "ACME-7 Countdown" && !gitIn(d)("status", "--porcelain").trim()), "IDE-219 one message, a commit in each project");
  appendFileSync(join(apiTicket, "TIMEOUT.md"), "or 90\n");
  await pickItem(frame.locator("[data-ticket-head]"), /^Remove its 2 worktrees/, { x: 250, y: 10 });
  const remove = page.getByRole("dialog", { name: /^Remove the worktrees of ACME-7/ });
  await remove.locator("[data-remove-many]").click();
  check(await until(async () => (await text(remove)).includes("Has changes that aren't committed") && !existsSync(webTicket) && (await remove.locator("[data-pick]").count()) === 1, 20000) && existsSync(apiTicket), "IDE-219 the one with changes that aren't committed is kept, and says so");
  await shot("remove");
  await remove.getByRole("button", { name: "Cancel" }).click();

  // ── out of it ─────────────────────────────────────────────────────────────────────────────────
  await until(async () => (await card(webTicket).count()) === 0);
  await card(web).click({ position: { x: 200, y: 12 } });
  await page.keyboard.press("Escape");
  check((await side.count()) === 0 && (await over.count()) === 1, "Esc closes the side panel first");
  await page.keyboard.press("Escape");
  check(await until(async () => (await over.count()) === 0), "…then the Overview");
  await icon.click();
  await card(notes).dblclick({ position: { x: 200, y: 12 } });
  check(await until(async () => (await root()) === notes, 20000), "IDE-215 a double-click opens the project");
} catch (e) {
  console.error(e);
  await shot("failed");
  process.exitCode = 1;
}
const real = errors.filter((e) => !/Failed to load resource/.test(e));
check(real.length === 0, `no errors on the page${real.length ? `: ${real.slice(0, 5).join(" | ")}` : ""}`);
await browser.close();
process.exit();
