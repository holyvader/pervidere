/**
 * Several files picked in the Files tree (IDE-95) and pasted into another worktree (IDE-96): ⌘ / Ctrl-
 * and ⇧-click and ⇧↓ with the diagram closed, the menu of them all, dragged onto the diagram, copied
 * and cut in one worktree and pasted in the other, deleted together. Its own server on a git copy of
 * packages/fixtures/next-app with a second worktree, in a temp folder.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/fileSelection.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { fixtureLogin, signIn, trustWhenAsked } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5643);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-pick-e2e-")));
const web = join(tmp, "web");
const hotfix = join(tmp, "web-hotfix");
const snapshots = join(tmp, "snapshots");
cpSync(join(repo, "packages/fixtures/next-app"), web, { recursive: true, filter: (src) => !src.includes(".explorer") });
writeFileSync(join(web, ".gitignore"), ".explorer/\nnode_modules/\n.env.local\ngenerated/\n");
writeFileSync(join(web, ".env.local"), "TOKEN_NAME=local\n");
mkdirSync(join(web, "generated/api"), { recursive: true });
writeFileSync(join(web, "generated/api/zebraTypes.ts"), "export type Zebra = string;\n");
for (const f of ["one.md", "two.md", "three.md"]) writeFileSync(join(web, f), `${f} from web\n`);
const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: web, encoding: "utf8" });
git("init", "-q", "-b", "main");
git("add", "-A");
git("commit", "-qm", "init");
git("worktree", "add", "-q", "-b", "hotfix", hotfix);
rmSync(join(hotfix, "one.md"));
writeFileSync(join(hotfix, "two.md"), "two.md of hotfix\n");
rmSync(join(hotfix, "three.md"));
for (const dir of [hotfix, web]) execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), dir, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
  cwd: repo,
  env: { ...process.env, PERVIDERE_FAKE_AGENT: "1", PERVIDERE_SNAPSHOTS: snapshots, PERVIDERE_THREADS_DIR: join(tmp, "threads"), PERVIDERE_WORKTREES_DIR: join(tmp, "worktrees") },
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
await signIn(server, hotfix, web);

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page: Page = await browser.newPage({ viewport: { width: 1500, height: 900 }, deviceScaleFactor: 2, httpCredentials: fixtureLogin(url) });
page.setDefaultTimeout(8000);
await trustWhenAsked(page);
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
let failures = 0;
const check = (cond: boolean, msg: string) => {
  if (cond) return console.log(`✓ ${msg}`);
  failures++;
  console.error(`✖ ${msg}`);
  process.exitCode = 1;
};
const until = async (fn: () => Promise<boolean> | boolean, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(100)) if (await Promise.resolve(fn()).catch(() => false)) return true;
  return false;
};
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));
const store = <T,>(read: string) => page.evaluate((r) => new Function("s", `return ${r}`)((window as any).__pv.getState()), read) as Promise<T>;
const root = () => store<string | undefined>("s.snapshot?.rootDir");
const files = page.locator('[data-xsection="files"]');
const row = (id: string) => files.locator(`[role=treeitem][data-id="${id}"]`);
const picked = () => files.locator("[data-picked]").evaluateAll((els) => els.map((e) => e.getAttribute("data-id")));
const bar = page.getByRole("toolbar", { name: "Picked elements" });
const menu = page.locator("[role=menu]").last();
const item = (name: string | RegExp) => page.getByRole("menuitem", { name });
const cmd = "ControlOrMeta" as const;
const read = (dir: string, f: string) => (existsSync(join(dir, f)) ? readFileSync(join(dir, f), "utf8") : undefined);
// (as you would: its row in Projects, then back to the files)
const open = async (dir: string) => {
  const activity = page.locator("[data-activity-bar]");
  await activity.getByRole("tab", { name: "Projects" }).click();
  await page.locator(`[data-projects-panel] [data-proj-item][data-dir="${dir}"]`).click({ position: { x: 60, y: 10 } });
  const there = await until(async () => (await root()) === dir, 20000);
  await activity.getByRole("tab", { name: /^Explorer/ }).click();
  await row("dir:app").waitFor({ timeout: 15000 });
  return there;
};

await page.addInitScript(() => localStorage.setItem("pervidere.scanMerge", "false"));
await page.goto(url);
await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 20000 });
if ((await root()) !== web) await open(web);
await page.evaluate(() => (window as any).__pv.getState().setPanel("diagram", false));
await row("file:one.md").waitFor({ timeout: 15000 });

// ── picking, the diagram closed ─────────────────────────────────────────────────────────────────
await row("file:one.md").click();
check((await picked()).length === 0, "a plain click picks nothing");
await row("file:two.md").click({ modifiers: [cmd] });
check((await picked()).join() === "file:one.md,file:two.md", `IDE-95 ⌘-click: the row just clicked and this one (${await picked()})`);
await row("file:two.md").click({ modifiers: [cmd] });
check((await picked()).join() === "file:one.md", "IDE-95 ⌘-click again lets it go");
await row("file:one.md").click();
const order = await files.locator("[role=treeitem]").evaluateAll((els) => els.map((e) => e.getAttribute("data-id")!));
const from = order.indexOf("file:one.md");
await row(order[from + 2]!).click({ modifiers: ["Shift"] });
check((await picked()).join() === order.slice(from, from + 3).join(), `IDE-95 ⇧-click: the run (${await picked()})`);
await row(order[from + 1]!).click({ modifiers: ["Shift"] });
check((await picked()).length === 2, "IDE-95 a shorter ⇧-click makes the run shorter");
await page.keyboard.press("Shift+ArrowDown");
check((await picked()).length === 3, "IDE-95 ⇧↓ makes it longer");
check((await bar.innerText()).includes("3 selected"), "the bar counts them");
await page.keyboard.press("Escape");
check((await picked()).length === 0 && (await bar.count()) === 0, "Esc lets them go");

// ── the menu of them all, and onto the diagram ──────────────────────────────────────────────────
await row("dir:hooks").click({ modifiers: [cmd] });
await row("dir:lib").click({ modifiers: [cmd] });
await row("file:two.md").click({ modifiers: [cmd] });
await row("dir:lib").click({ button: "right" });
await menu.waitFor();
await page.waitForTimeout(250);
const text = await menu.innerText();
check(["Add 2 to diagram", "Cut", "Copy", "Duplicate", "Paste", "Clear selection", "about these 3", "Delete 3 items…"].every((w) => text.includes(w)), `IDE-95 a picked row's menu is all of theirs (${text.replace(/\s+/g, " ")})`);
await shot("menu");
await page.keyboard.press("Escape");
await menu.waitFor({ state: "hidden" });
await bar.click({ button: "right", position: { x: 12, y: 12 } });
check(await until(async () => (await menu.innerText()).includes("Delete 3 items…"), 3000), "the bar has the same menu");
await page.keyboard.press("Escape");
await menu.waitFor({ state: "hidden" });
await page.evaluate(() => (window as any).__pv.getState().setPanel("diagram", true));
await page.locator(".pv-canvas").waitFor();
await page.waitForTimeout(500);
check((await picked()).length === 3, "they stay picked as the diagram opens");
await row("dir:lib").dragTo(page.locator(".pv-canvas"), { targetPosition: { x: 60, y: 160 } });
const drawn = () => store<string[]>("s.visible");
check(await until(async () => (await store<boolean>("!!s.pending")) || ((await drawn()).some((v) => v.startsWith("hooks/")) && (await drawn()).some((v) => v.startsWith("lib/")))), `IDE-95 dragged together onto the diagram (${(await drawn()).slice(0, 4)}…)`);
if (await store<boolean>("!!s.pending")) await page.evaluate(() => (window as any).__pv.getState().confirmPending());
check((await store<string>("s.notice ?? ''")).includes("1 item isn't on the diagram"), "…and it says the Markdown file can't be drawn");
await page.waitForTimeout(1200);
await shot("on-the-diagram");
await page.keyboard.press("Escape");

// ── copied here, pasted in the other worktree ───────────────────────────────────────────────────
await page.evaluate(() => (window as any).__pv.getState().setPanel("diagram", false));
await row("file:one.md").click();
await row("file:two.md").click({ modifiers: [cmd] });
await page.keyboard.press(`${cmd}+c`);
check(!(await store<string>("s.notice ?? ''")).startsWith("Copied"), "⌘C copies both, without a message (LOOK-R46)");
check(await open(hotfix), "the other worktree opens");
await row("dir:lib").waitFor({ timeout: 15000 });
check((await picked()).length === 0, "nothing is picked in the other worktree");
await page.waitForTimeout(1000);
await row("file:package.json").click({ button: "right" });
await menu.waitFor();
await page.waitForTimeout(250);
check(/2 items from web/.test(await menu.innerText()), `IDE-96 Paste says where they're from (${(await menu.innerText()).match(/Paste.*\n?.*/)?.[0]})`);
await shot("paste-in-worktree");
await item(/^Paste/).click();
check(await until(() => read(hotfix, "two copy.md") === "two.md from web\n"), "IDE-96 pasted from the other worktree, a taken name gets a new one");
check(read(hotfix, "one.md") === "one.md from web\n" && read(hotfix, "two.md") === "two.md of hotfix\n" && read(web, "one.md") === "one.md from web\n", "IDE-96 nothing replaced, the originals stay");
check(await until(async () => (await row("file:two copy.md").count()) === 1), "…and they're in the tree");

// ── cut there, moved into this one ──────────────────────────────────────────────────────────────
await open(web);
await row("file:three.md").click();
await row("file:one.md").click({ modifiers: [cmd] });
await page.keyboard.press(`${cmd}+x`);
await open(hotfix);
await row("dir:lib").waitFor({ timeout: 15000 });
await page.waitForTimeout(1000);
await row("dir:lib").focus();
await page.keyboard.press(`${cmd}+v`);
check(await until(() => read(hotfix, "lib/three.md") === "three.md from web\n" && read(hotfix, "lib/one.md") === "one.md from web\n"), "IDE-96 cut files move into a folder of the other worktree");
check(!existsSync(join(web, "three.md")) && !existsSync(join(web, "one.md")), "IDE-96 …and are gone from the first");
await open(web);
check(await until(async () => (await row("file:two.md").count()) === 1 && (await row("file:three.md").count()) === 0, 15000), "the first worktree's tree shows it");

// ── what .gitignore ignores, in quick open ───────────────────────────────────────────────────────
const quick = page.locator(".pv-quickopen");
const quickRow = (name: string) => quick.getByRole("option").filter({ hasText: name }).first();
for (const [typed, name, inside] of [[".env.local", ".env.local", "TOKEN_NAME=local"], ["zebra", "zebraTypes.ts", "Zebra = string"]] as const) {
  await page.keyboard.press(`${cmd}+p`);
  await quick.locator("input").fill(typed);
  check(await until(async () => /ignored/.test(await quickRow(name).innerText())), `IDE-123 ⌘P finds ${name}, noted as ignored`);
  await shot(`quick-open-${name}`);
  await quickRow(name).click({ button: "right" });
  check(await until(async () => (await menu.innerText()).includes("Open")), "…with its menu");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.keyboard.press(`${cmd}+p`);
  await quick.locator("input").fill(typed);
  await quickRow(name).waitFor();
  await page.keyboard.press("Enter");
  check(await until(async () => (await page.locator(".cm-content").first().innerText()).includes(inside)), `IDE-123 …and Enter opens it`);
}
await page.keyboard.press(`${cmd}+e`);
check(await until(async () => (await quickRow(".env.local").count()) === 1), "IDE-123 Recent files has it too");
await page.keyboard.press("Escape");
await row("file:two.md").waitFor();

// ── deleted together ────────────────────────────────────────────────────────────────────────────
await row("file:two.md").click();
await row("dir:hooks").click({ modifiers: [cmd] });
await row("dir:hooks").click({ button: "right" });
await item("Delete 2 items…").click();
const dlg = page.getByRole("dialog", { name: "Delete 2 items?" });
await dlg.waitFor({ timeout: 4000 });
await page.waitForTimeout(300);
check(/other files? uses? them/.test(await dlg.innerText()), `the dialog says what else uses them (${(await dlg.innerText()).replace(/\s+/g, " ")})`);
await shot("delete");
await dlg.locator("[data-file-ask-ok]").click();
check(await until(() => !existsSync(join(web, "two.md")) && !existsSync(join(web, "hooks"))), `IDE-95 deleted together (left: ${["two.md", "hooks"].filter((f) => existsSync(join(web, f)))}; ${await store<string>("s.notice ?? ''")}; ${(await dlg.count()) ? await dlg.innerText() : "dialog closed"})`);
check(await until(async () => (await bar.count()) === 0), "…and nothing stays picked");

check(!errors.length, `no page errors ${errors.join(" | ")}`);
await browser.close();
console.log(failures ? `${failures} check(s) failed` : "all file selection checks passed");
process.exit(failures ? 1 : 0);
