/**
 * Compare with master, in place (lib/baseCompare.ts): on a feature branch, a changed element is
 * marked M / A in every main view, and its comparison opens where you are — the diagram's popover,
 * the render tree's strip, the call tree's lines, the Code view's peek, the details' section, master
 * beside Live preview — each with its own right-click menu (CLAUDE.md's standing rule).
 * It sets everything up itself: a copy of packages/fixtures/next-app as a git repo (master, then a
 * branch `feature/compact` that gives TodoItem a prop and swaps a call, plus an uncommitted change),
 * scanned with --no-merge, and a dev server on PORT (default 5197) — stopped at the end.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/compareBase.ts [outDir]
 * Fails on any page error. KEEP=1 leaves the server and the folder for a look afterwards.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Locator, type Page } from "playwright-core";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5197);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";

// ── Setup: the fixture on a branch, its scan, the server ─────────────────────────────────────────
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-base-e2e-")));
const app = join(tmp, "next-app");
const snapshots = join(tmp, "snapshots");
cpSync(join(repo, "packages/fixtures/next-app"), app, { recursive: true, filter: (src) => !src.includes(".explorer") });
writeFileSync(join(app, ".gitignore"), ".explorer/\nnode_modules/\n");
const git = (...args: string[]) => execFileSync("git", args, { cwd: app, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
git("init", "-q", "-b", "master");
git("add", "-A");
git("commit", "-qm", "init");
git("checkout", "-qb", "feature/compact");
const item = join(app, "components/TodoItem.tsx");
writeFileSync(
  item,
  readFileSync(item, "utf8")
    .replace("({ todo }: { todo: Todo })", "({ todo, compact }: { todo: Todo; compact?: boolean })")
    .replace("<li>", '<li className={compact ? "compact" : undefined}>')
    .replace("{formatTitle(todo.title)}", "{formatTitle(todo.title.trim())}"),
);
git("commit", "-qam", "compact todo items");
// uncommitted, as a pull request would show it with the working tree
const header = join(app, "components/Header.tsx");
writeFileSync(header, readFileSync(header, "utf8") + "\nexport const HeaderNote = () => null;\n");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), app, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env: { ...process.env, PERVIDERE_SNAPSHOTS: snapshots }, detached: true, stdio: "ignore" });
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
for (let i = 0; i < 150; i++) {
  try {
    if ((await fetch(`${url}api/snapshots`)).ok) break;
  } catch {
    /* not yet */
  }
  await Bun.sleep(200);
}

// ── The browser ──────────────────────────────────────────────────────────────────────────────────
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page: Page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
// the Details in front: the assistant is on the right by default
await page.addInitScript(() => localStorage.getItem("pervidere.agentOpen") ?? localStorage.setItem("pervidere.agentOpen", "false"));
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
let failures = 0;
const fail = (msg: string) => {
  failures++;
  console.error(`✖ ${msg}`);
  process.exitCode = 1;
};
const ok = (msg: string) => console.log(`✓ ${msg}`);
const check = (cond: boolean, msg: string) => (cond ? ok(msg) : fail(msg));
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));
const until = async (fn: () => Promise<boolean>, ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(100)) if (await fn().catch(() => false)) return true;
  return false;
};
const ID = "components/TodoItem.tsx#TodoItem";
const act = (code: string) => page.evaluate((c) => new Function("s", "id", c)((window as any).__pv.getState(), "components/TodoItem.tsx#TodoItem"), code);
const menu = page.locator("[role=menu]").last();
/** Right-clicks `target` and checks the menu that opens holds `items`. */
async function expectMenu(what: string, target: Locator, items: string[], opts: { position?: { x: number; y: number } } = {}) {
  try {
    await target.first().click({ button: "right", timeout: 5000, ...(opts.position ? { position: opts.position } : {}) });
    await menu.waitFor({ state: "visible", timeout: 3000 });
  } catch {
    return fail(`${what}: no menu opened`);
  }
  const text = (await menu.innerText()).replace(/\s+/g, " ");
  const missing = items.filter((i) => !text.includes(i));
  if (missing.length) fail(`${what}: menu lacks ${missing.join(", ")} (has: ${text.slice(0, 200)})`);
  else ok(`${what}: right-click menu`);
  await page.waitForTimeout(200);
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden", timeout: 2000 }).catch(() => {});
}

try {
  await page.addInitScript(() => localStorage.setItem("pervidere.scanMerge", "false"));
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 30000 });
  // the base is read from git (status against master, then the files then and now)
  check(await until(async () => !!(await page.evaluate(() => (window as any).__pvBase?.state.getState().changes.size)), 15000), "the branch's changed elements are known (vs master)");

  // ── Diagram: the letter, the popover, its menu, the element's menu ──
  await act("s.setViewMode('diagram'); s.addNodes([id], { select: id, focus: id, fit: true })");
  const letter = page.locator(`.react-flow__node[data-id="${ID}"] .pv-base-letter`);
  check(await until(async () => (await letter.count()) > 0, 10000), "diagram: TodoItem wears M");
  await letter.first().click();
  const pop = page.locator(".pv-base-pop");
  check(await until(() => pop.isVisible(), 3000), "diagram: a click on M opens the popover");
  const popText = await pop.innerText();
  check(popText.includes("compact?: boolean") && popText.includes("vs master"), "diagram: the popover lists the new prop, vs master");
  check(/formatTitle\(todo\.title\.trim\(\)\)/.test(popText) && popText.includes("was"), "diagram: a changed call shows what it was");
  await shot("diagram");
  await expectMenu("diagram popover", pop, ["Diff in Code", "File diff with master", "All changes since master", "Copy what changed", "Ask Claude about this", "Close"]);
  await page.keyboard.press("Escape");
  check(await until(async () => !(await pop.count()), 2000), "diagram: Esc closes the popover");
  await expectMenu("diagram element", page.locator(`.react-flow__node[data-id="${ID}"]`), ["Compare with master", "Compare with another branch…"]);

  // ── Render tree: the strip under the row ──
  await act("s.setViewMode('tree'); if (s.selectedId !== id) s.select(id)");
  const treeLetter = page.locator(".pv-rtree__row .pv-base-letter");
  check(await until(async () => (await treeLetter.count()) > 0, 5000), "render tree: TodoItem wears M");
  await treeLetter.first().click();
  const strip = page.locator(".pv-base-strip");
  check(await until(() => strip.isVisible(), 3000), "render tree: the strip opens under the row");
  await shot("tree");
  await expectMenu("render tree strip", strip, ["Diff in Code", "Copy what changed", "Close"]);

  // ── Call tree: ⌥⇧D, the base's call struck through ──
  await act("s.setViewMode('calls'); if (s.selectedId !== id) s.select(id)");
  await page.waitForTimeout(600);
  await page.keyboard.press("Alt+Shift+KeyD");
  const calls = page.locator(".pv-base-callstrip");
  check(await until(() => calls.isVisible(), 3000), "call tree: ⌥⇧D opens the comparison");
  check((await page.locator(".pv-base-was").count()) >= 1 && (await page.locator(".pv-calls__row[data-base]").count()) >= 1, "call tree: master's call struck, the branch's tinted");
  await shot("calls");
  await expectMenu("call tree strip", calls, ["Diff in Code", "Copy what changed"]);

  // ── Code: the peek under the change ──
  await calls.getByText("Diff in Code").click();
  const peek = page.locator(".pv-base-peek");
  check(await until(() => peek.isVisible(), 8000), "code: Diff in Code opens the peek under the change");
  check((await peek.locator('.pv-base-peek__line[data-sign="-"]').count()) >= 1 && (await peek.locator('.pv-base-peek__line[data-sign="+"]').count()) >= 1, "code: master's lines and the branch's, in the peek");
  await shot("code");
  await expectMenu("code peek", peek, ["Revert these lines to master", "File diff with master", "Close"]);
  await page.keyboard.press("Escape");

  // ── Details: the section and the header chip ──
  await act("s.setViewMode('diagram'); s.setDetailsOpen(true); s.select(undefined); s.select(id)");
  const section = page.locator(".pv-base-section");
  check(await until(() => section.isVisible(), 5000), "details: Changed since master section");
  check((await page.locator(".pv-base-hchip").count()) === 1, "details: the header's M vs master chip");
  await shot("details");
  await expectMenu("details section", section, ["Diff in Code", "All changes since master"]);
  await expectMenu("details header chip", page.locator(".pv-base-hchip"), ["Diff in Code"]);

  // ── Live preview: master beside ──
  await act("s.setViewMode('preview')");
  await page.waitForTimeout(600);
  await page.keyboard.press("Alt+Shift+KeyD");
  const side = page.locator(".pv-base-preview__pane--base");
  check(await until(() => side.isVisible(), 3000), "live preview: ⌥⇧D puts master beside");
  await shot("preview");
  // (no strip of its own since L2: its address bar row, its empty space, and its close at the row's end)
  await expectMenu("master beside", side.locator(".pv-preview__bar"), ["Run master", "Close master"], { position: { x: 4, y: 4 } });
  check(await side.locator(".pv-preview__bar").getByRole("button", { name: /^Close master/ }).isVisible(), "master beside: its close is on its address bar row");
} catch (e) {
  fail(`stopped: ${(e as Error).stack ?? e}`);
  await shot("failure");
}

if (errors.length) fail(`page errors:\n${errors.join("\n")}`);
await browser.close();
if (failures) console.error(`✖ ${failures} failed`);
else console.log("✔ compare with master e2e passed");
process.exit(process.exitCode ?? 0);
