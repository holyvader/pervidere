/**
 * Git blame in the Code view end to end (GT2), on the Git panel's fixture (scanner/test/gitFixture.ts:
 * src/App.tsx changed by Alice (A, H "Fix typo (#9)", I) and Bob (D, merged by "Merge pull request #7"),
 * an offline "GitHub" origin, the fake gh knowing #7) built in a temp folder from
 * packages/fixtures/react-app, and a dev server on PORT (default 5612) with RAE_FAKE_HOST=1. Covers:
 * the line numbers' right-click → Annotate, the gutter (authors, ages), a block's menu, the commit
 * popover (message, files, the request from gh / from the squash subject), Show commit (Git log),
 * Show diff (Commit changes dialog), the request in Compare, edits and save, the split editor, the
 * palette and the menu bar's item. Fails on any console error. KEEP=1 leaves the server and folder.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/blame.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Locator, type Page } from "playwright-core";
import { makeGitFixture } from "../../scanner/test/gitFixture.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5612);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";
const MOD = process.platform === "darwin" ? "Meta" : "Control";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "rae-blame-e2e-")));
const fx = makeGitFixture(join(tmp, "fx"), { template: join(repo, "packages/fixtures/react-app"), bulk: false });
const snapshots = join(tmp, "snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), fx.root, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
  cwd: repo,
  env: { ...process.env, RAE_FAKE_HOST: "1", RAE_FAKE_HOST_FILE: fx.worldFile, RAE_SNAPSHOTS: snapshots },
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
for (let i = 0; i < 150; i++) {
  try {
    if ((await fetch(`${url}api/snapshots`)).ok) break;
  } catch {
    /* not yet */
  }
  await Bun.sleep(200);
}

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page: Page = await browser.newPage({ viewport: { width: 1500, height: 900 }, deviceScaleFactor: 2 });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
const scans: { diff?: Record<string, unknown> }[] = [];
page.on("request", (r) => {
  if (r.method() === "POST" && /\/api\/scan\b/.test(r.url())) scans.push(JSON.parse(r.postData() ?? "{}"));
});
let failures = 0;
const fail = (msg: string) => {
  failures++;
  console.error(`✖ ${msg}`);
  process.exitCode = 1;
};
const ok = (msg: string) => console.log(`✓ ${msg}`);
const check = (cond: boolean, msg: string) => (cond ? ok(msg) : fail(msg));
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));
const until = async (f: () => Promise<boolean>, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await f().catch(() => false)) return true;
    await page.waitForTimeout(100);
  }
  return false;
};
const menuItems = async (close = true) => {
  await page.getByRole("menu").first().waitFor({ timeout: 4000 });
  const items = (await page.getByRole("menuitem").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
  if (close) await page.keyboard.press("Escape");
  return items;
};
const has = (items: string[], re: RegExp) => items.some((t) => re.test(t));
const pickMenu = async (re: RegExp) => {
  await page.getByRole("menu").first().waitFor({ timeout: 4000 });
  await page.getByRole("menuitem").filter({ hasText: re }).first().click();
};
const lineNumber = (n: number) => page.locator(".cm-lineNumbers .cm-gutterElement").filter({ hasText: new RegExp(`^${n}$`) }).first();
/** The annotation of line n (the gutter element at the same height as line n's number). */
const blameOfLine = async (n: number): Promise<Locator> => {
  const box = (await lineNumber(n).boundingBox())!;
  const i = await page.evaluate((top) => [...document.querySelectorAll<HTMLElement>(".cm-raeBlameGutter .cm-gutterElement")].findIndex((e) => Math.abs(e.getBoundingClientRect().top - top) < 2), box.y);
  return page.locator(".cm-raeBlameGutter .cm-gutterElement").nth(i).locator(".cm-raeBlame");
};
const store = <T,>(read: string) => page.evaluate((r) => new Function("s", `return ${r}`)((window as any).__rae.getState()), read) as Promise<T>;
const blameStore = <T,>(read: string) => page.evaluate((r) => new Function("s", `return ${r}`)((window as any).__raeBlame.getState()), read) as Promise<T>;
const app = readFileSync(join(fx.root, "src/App.tsx"), "utf8").split("\n");
const lineOf = (text: string) => app.findIndex((l) => l.includes(text)) + 1;
const bobLine = lineOf("LOGIN_ROUTE");
const squashLine = lineOf("TITLE");

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__rae?.getState().snapshot && (window as any).__raeCode && (window as any).__raeBlame, null, { timeout: 30000 });
  check((await store<string>("s.snapshot?.rootDir")) === fx.root, "the fixture project is open");
  await page.evaluate(() => {
    const e = (window as any).__rae.getState();
    e.setPanel("diagram", false);
    e.setPanel("preview", false);
  });
  await page.evaluate(() => (window as any).__raeCode.openCode({ file: "src/App.tsx", line: 1 }));
  await lineNumber(1).waitFor({ timeout: 15000 });
  check(bobLine > 0 && squashLine > 0, `the fixture's lines: Bob's LOGIN_ROUTE ${bobLine}, the squash's TITLE ${squashLine}`);

  // ── the line numbers' right-click ──
  await lineNumber(bobLine).click({ button: "right" });
  const numMenu = await menuItems(false);
  check(has(numMenu, new RegExp(`^Show commit for line ${bobLine}`)) && has(numMenu, /^Annotate with Git Blame/) && has(numMenu, /^Copy/) && has(numMenu, new RegExp(`^Ask Claude about line ${bobLine}`)), `line number menu: ${numMenu.join(" · ")}`);
  await shot("line-number-menu");
  await pickMenu(/^Annotate with Git Blame/);
  const blocks = page.locator(".cm-raeBlame[data-first]");
  check(await until(async () => (await blocks.count()) >= 3), "annotations appear: a label per block");
  const texts = (await blocks.allInnerTexts()).filter((t) => t.trim());
  check(texts.some((t) => t.includes("Alice E.")) && texts.some((t) => t.includes("Bob B.")), `authors per block (${texts.map((t) => t.replace(/\s+/g, " ")).join(" | ")})`);
  const ages = new Set(await page.locator(".cm-raeBlame").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.age)));
  check(ages.size >= 2 && ages.has("0") && !ages.has("-1"), `colours by age, no "not committed" line on a clean file (${[...ages].join(", ")})`);
  const strip = await page.locator('.cm-raeBlame[data-age="0"]').first().evaluate((e) => getComputedStyle(e).borderLeftColor);
  check(!!strip && strip !== "rgba(0, 0, 0, 0)", `the newest strip has a colour (${strip})`);
  const bob = await blameOfLine(bobLine);
  check((await bob.getAttribute("data-sha")) === fx.shas.D, "Bob's line is commit D");
  check(((await bob.getAttribute("title")) ?? "").includes("Validate the login form"), "hover text: the message");
  await shot("annotations");

  // ── a block's menu ──
  await bob.click({ button: "right" });
  const blockItems = await menuItems();
  check(["Show Commit Details", "Show Commit in Git Log", "Show Diff for This Commit", "Close Annotations", "Copy", "Ask Claude about this change"].every((l) => has(blockItems, new RegExp(`^${l}`))), `block menu: ${blockItems.join(" · ")}`);

  // ── the popover: gh knows #7 ──
  await bob.click();
  const pop = page.locator(`[data-blame-popover="${fx.shas.D}"]`);
  await pop.waitFor({ timeout: 5000 });
  check(await until(async () => (await pop.locator("[data-blame-subject]").innerText()) === "Validate the login form"), "popover: the subject");
  check(await until(async () => (await pop.innerText()).includes("The form checks that a user name is given")), "popover: the body");
  check(await until(async () => (await pop.locator("[data-blame-files]").count()) === 1), `popover: files changed (${await pop.locator("[data-blame-files]").innerText().catch(() => "")})`);
  check(await until(async () => (await pop.locator("[data-blame-request]").getAttribute("data-blame-request")) === "7"), "popover: brought in by #7 (asked of gh)");
  check((await pop.locator("[data-request-open]").innerText()).includes("Add login"), "popover: the request's title");
  await shot("popover-pr");
  await pop.click({ button: "right", position: { x: 20, y: 10 } });
  const popItems = await menuItems();
  check(has(popItems, /^Show #7's Changes/) && has(popItems, /^Show Commit in Git Log/) && has(popItems, /^Copy/), `popover menu: ${popItems.join(" · ")}`);

  // ── Show commit → the Git log on it ──
  await pop.locator('[data-action="blame-show-commit"]').click();
  check(await until(async () => (await page.evaluate(() => (window as any).__raeGitLog.getState().shown ?? (window as any).__raeGitLog.getState().selected[0])) === fx.shas.D, 15000), "Show commit: the Git log shows commit D");
  await shot("show-commit");
  // it opened the Git workspace (GT1): Esc goes back to the Code view
  check(await until(async () => (await page.evaluate(() => (window as any).__rae.getState().pluginSpace?.view)) === "git"), "Show commit: the Git workspace is shown");
  await page.keyboard.press("Escape");
  check(await until(async () => !(await page.evaluate(() => (window as any).__rae.getState().pluginSpace))), "Esc leaves the Git workspace");
  await page.locator(".cm-content .cm-line").first().click();
  await page.waitForTimeout(300);

  // ── the squash's (#9): no host answer, read from the subject; Show diff ──
  const sq = await blameOfLine(squashLine);
  await sq.click();
  const pop2 = page.locator(`[data-blame-popover="${fx.shas.H}"]`);
  await pop2.waitFor({ timeout: 5000 });
  check(await until(async () => (await pop2.locator("[data-blame-request]").getAttribute("data-blame-request")) === "9"), "popover: #9 from the squash subject");
  await pop2.locator('[data-action="blame-show-diff"]').click();
  const cm = page.locator(`[data-commit-changes="${fx.shas.H}"]`);
  check(await until(async () => (await cm.count()) === 1), "Show diff: the Commit changes dialog on H");
  await shot("show-diff");
  await page.keyboard.press("Escape");
  check(await until(async () => (await cm.count()) === 0), "the dialog closes");

  // ── the request in the Compare dialog ──
  await (await blameOfLine(bobLine)).click();
  await pop.locator("[data-request-open]").waitFor({ timeout: 5000 });
  const before = scans.length;
  await pop.locator("[data-request-open]").click();
  check(await until(async () => scans.slice(before).some((s) => JSON.stringify(s.diff ?? {}).includes("refs/pull/7/head")), 15000), "the request opens in Compare (refs/pull/7/head)");
  await page.waitForTimeout(500);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  // back to the working tree
  await page.evaluate(async () => {
    const s = (window as any).__rae.getState();
    if (s.snapshot?.diff) await (window as any).__raeProjects?.read?.(s.snapshot.rootDir);
  });
  await until(async () => !(await store<boolean>("!!s.snapshot?.diff")), 20000);
  await page.evaluate(() => (window as any).__raeCode.openCode({ file: "src/App.tsx", line: 1 }));
  await lineNumber(1).waitFor({ timeout: 15000 });
  check(await until(async () => (await blocks.count()) >= 3, 10000), "annotations back on the working tree");

  // ── edits move the lines; a save reads it again ──
  await page.locator(".cm-content .cm-line").first().click();
  await page.keyboard.press("Home");
  await page.keyboard.type("// draft\n");
  check(await until(async () => (await (await blameOfLine(1)).getAttribute("data-age")) === "-1"), "a typed line reads as not committed yet");
  check(await until(async () => (await (await blameOfLine(bobLine + 1)).getAttribute("data-sha")) === fx.shas.D), "Bob's line moved down with the edit");
  await page.keyboard.press(`${MOD}+s`);
  check(await until(async () => readFileSync(join(fx.root, "src/App.tsx"), "utf8").startsWith("// draft")), "saved");
  check(await until(async () => (await blameStore<number>(`(() => { const d = s.data[${JSON.stringify(`${fx.root}|src/App.tsx`)}]; return d?.phase === "ready" ? d.blame.lines.length : 0 })()`)) === app.length), "read again after the save (one more line)");
  check(await until(async () => (await (await blameOfLine(1)).innerText()).includes("Not committed yet")), "the saved line: Not committed yet");
  const unc = await blameOfLine(1);
  await unc.click({ button: "right" });
  const uncItems = await menuItems();
  check(has(uncItems, /^Commit This File…/), `uncommitted block menu: ${uncItems.join(" · ")}`);
  await shot("uncommitted");
  // the file as it was (git): the clean tab follows the disk, and the annotations are read again
  execFileSync("git", ["checkout", "--", "src/App.tsx"], { cwd: fx.root });
  check(await until(async () => (await (await blameOfLine(1)).getAttribute("data-age")) !== "-1", 15000), "the file back as committed: annotations read again");

  // ── split editor: both groups annotated ──
  await page.locator(".cm-content .cm-line").first().click();
  await page.keyboard.press(`${MOD}+Backslash`);
  check(await until(async () => (await page.locator(".cm-editor .cm-raeBlameGutter").count()) === 2), "split: both groups show the annotations");
  await shot("split");

  // ── the palette and the menu bar ──
  await page.keyboard.press(`${MOD}+Shift+p`);
  await page.keyboard.type("Close Annotations");
  await page.waitForTimeout(300);
  await page.keyboard.press("Enter");
  check(await until(async () => (await page.locator(".cm-raeBlameGutter").count()) === 0), "palette: Git: Close Annotations");
  const menuState = async () => JSON.parse(await page.evaluate(() => (window as any).__raeMenu.next(0))).commands["git.blame"] as { enabled: boolean; label?: string };
  let m = await menuState();
  check(await until(async () => (m = await menuState()).enabled && m.label === "Annotate with Git Blame"), `menu bar: ${JSON.stringify(m)}`);
  await page.evaluate(() => (window as any).__raeMenu.run("git.blame"));
  check(await until(async () => (await page.locator(".cm-raeBlameGutter").count()) >= 1), "menu bar: Annotate with Git Blame");
  check(await until(async () => (m = await menuState()).label === "Close Annotations"), `menu bar label follows (${m.label})`);

  // ── Show commit for line N (annotations off) ──
  await page.evaluate(() => (window as any).__raeMenu.run("git.blame"));
  await until(async () => (await page.locator(".cm-raeBlameGutter").count()) === 0);
  await lineNumber(bobLine).click({ button: "right" });
  await pickMenu(new RegExp(`^Show commit for line ${bobLine}`));
  await page.waitForTimeout(800);
  check(await until(async () => (await pop.count()) === 1), `Show commit for line N: the popover of D (store: ${await blameStore<string>("JSON.stringify(s.popover ?? null)")})`);
  await page.keyboard.press("Escape");
} catch (e) {
  fail(`threw: ${(e as Error).stack}`);
  await shot("error");
}
if (errors.length) fail(`console errors:\n  ${errors.join("\n  ")}`);
await browser.close();
if (failures) console.error(serverLog.split("\n").slice(-30).join("\n"));
console.log(failures ? `${failures} failed` : "all passed");
process.exit(failures ? 1 : 0);
