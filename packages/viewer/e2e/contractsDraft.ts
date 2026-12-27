/**
 * Headless end-to-end test of "Write contracts" (the Contracts view, outside the chat) with the fake
 * assistant on the sample shop (packages/fixtures/contracts-app): asking, Stop, the checked drafts, ticking,
 * saving, a skill of your own instead of the app's, Codex, right-click menus. Self-contained: a copy of the
 * fixture in a temp folder and its own dev server on PORT (default 5257).
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/contractsDraft.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5257);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const t0 = Date.now();

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-contracts-draft-")));
const proj = join(tmp, "sample-shop");
cpSync(join(repo, "packages/fixtures/contracts-app"), proj, { recursive: true, filter: (src) => !src.includes(".explorer") });
writeFileSync(join(proj, ".gitignore"), ".explorer/\nnode_modules/\n");
const git = (...args: string[]) => execFileSync("git", args, { cwd: proj, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
git("init", "-q");
git("add", "-A");
git("commit", "-qm", "init");
const snapshots = join(proj, ".explorer", "snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), proj, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env: { ...process.env, PERVIDERE_FAKE_AGENT: "1", PERVIDERE_SNAPSHOTS: snapshots, PERVIDERE_THREADS_DIR: join(tmp, "threads") }, detached: true, stdio: "ignore" });
process.on("exit", () => {
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(tmp, { recursive: true, force: true });
});
for (let i = 0; i < 150; i++) {
  if (await fetch(`${url}api/snapshots`).then((r) => r.ok, () => false)) break;
  await Bun.sleep(200);
}

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(10_000);
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && !/^Failed to load resource/.test(m.text()) && errors.push(m.text()));
const bad: string[] = [];
page.on("response", (r) => r.status() >= 400 && bad.push(`${r.status()} ${r.request().method()} ${r.url()}`));
let failures = 0;
const check = (cond: boolean, msg: string) => (cond ? console.log(`✓ ${((Date.now() - t0) / 1000).toFixed(0)}s ${msg}`) : (failures++, console.error(`✖ ${msg}`), (process.exitCode = 1)));
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));


const menu = page.locator("[role=menu]").last();
async function labels(): Promise<string[]> {
  await menu.waitFor({ timeout: 4000 }).catch(() => {});
  const all = await menu.locator("[role=menuitem]").allInnerTexts();
  await page.waitForFunction(() => document.activeElement?.closest("[role=menu]"), null, { timeout: 1000 }).catch(() => {});
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden", timeout: 3000 }).catch(() => {});
  return all.map((l) => l.split("\n")[0]!.trim());
}
const has = (l: string[], ...want: string[]) => want.every((w) => l.some((x) => x.startsWith(w)));

const draft = page.getByTestId("contracts-draft");
const side = page.locator(".pv-ct-side");
const at = (f: string) => join(proj, f);

try {
  await page.addInitScript(() => localStorage.getItem("pervidere.plugins") ?? localStorage.setItem("pervidere.plugins", JSON.stringify({ codex: { on: true } })));
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 30_000 });
  await page.evaluate(() => (window as any).__pv.getState().enterPluginSpace("contracts"));
  await page.getByTestId("contracts-workspace").waitFor();

  // ── asking, and stopping ──
  await page.getByRole("button", { name: "Write contracts with Claude" }).click();
  await draft.getByText("only what you save is written into the project").waitFor();
  await draft.getByText("the app's skill write-contracts").waitFor();
  check(true, "it says which skill it follows");
  await shot("01-ask");
  check(has(await (draft.click({ button: "right", position: { x: 300, y: 600 } }), labels()), "Back to the contracts"), "right-click on the page");
  await draft.getByRole("textbox").fill("[[slow]]");
  await draft.getByRole("button", { name: "Write contracts" }).click();
  await draft.getByText("Claude is reading the project").waitFor();
  await draft.getByText(/Reading src\/main\.tsx/).waitFor();
  await shot("02-working");
  await page.reload();
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 30_000 });
  await page.evaluate(() => (window as any).__pv.getState().enterPluginSpace("contracts"));
  await side.getByText("Contracts are being written…").click();
  check(await draft.getByText("Claude is reading the project").isVisible(), "a reloaded page finds it again");
  await draft.getByRole("button", { name: "Stop" }).click();
  await draft.getByRole("button", { name: "Write contracts" }).waitFor();
  check(true, "Stop ends it, and the page asks again");

  // ── one folder, its drafts ──
  await draft.getByRole("button", { name: "Back to the contracts" }).click();
  await side.locator('[data-dir="src/payments"]').click({ button: "right" });
  check(has(await labels(), "Write more of its contracts with Claude"), "right-click on a folder offers it");
  await page.getByRole("button", { name: "Write contracts with Claude" }).click();
  await draft.getByRole("combobox", { name: "For" }).selectOption("src/ui");
  await draft.getByRole("textbox").fill("");
  await draft.getByRole("button", { name: "Write contracts" }).click();
  const file = draft.locator('[data-file="src/ui/.contracts/drafted.md"]');
  await file.waitFor({ timeout: 30_000 });
  check(!existsSync(at("src/ui/.contracts")), "IDE-31 nothing is saved while it's only shown");
  check((await draft.getByText(".contracts/drafted.md is outside src/ui").count()) > 0, "a file outside the folder is left out, and said");
  check((await file.locator('[data-id="DRA-R1"]').getAttribute("data-state")) === "checked" && (await file.locator('[data-id="DRA-1"]').getAttribute("data-state")) === "noproof", "each line shows what the check found");
  const r2 = file.locator('[data-id="DRA-R2"]');
  await shot("03-drafts");
  console.log(`  (DRA-R2: ${await r2.getAttribute("data-state")})`);
  await r2.click({ button: "right" });
  check(has(await labels(), "Copy the line", "Copy the ID"), "right-click on a line");
  await file.locator("h2").click({ button: "right" });
  check(has(await labels(), "Leave it out", "Copy its lines"), "right-click on a contract");
  await file.locator("h2").click();
  check(await draft.getByRole("button", { name: /^Save 0 of 1/ }).isDisabled(), "with nothing ticked there is nothing to save");
  await file.locator("h2").click();
  await draft.getByRole("button", { name: "Save 1 contract" }).click();
  await page.getByTestId("contracts-workspace").locator('[data-id="DRA-R1"]').waitFor();
  check(readFileSync(at("src/ui/.contracts/drafted.md"), "utf8").startsWith("# Drafted") && (await draft.count()) === 0, "IDE-31 saved, and the view shows it");

  // ── a skill of your own, with Codex ──
  await page.evaluate(() => (window as any).__pvAgent.setState({ pick: "codex" }));
  await page.getByRole("button", { name: "Write contracts with Codex" }).click();
  await draft.getByRole("button", { name: "Replace it with your own" }).click();
  await draft.getByRole("textbox", { name: "Instructions" }).fill("[[mine]] Only what matters.");
  await shot("04-own-skill");
  await draft.getByRole("button", { name: "Save", exact: true }).click();
  await draft.getByText(".agents/skills/write-contracts/SKILL.md").waitFor();
  check(readFileSync(at(".agents/skills/write-contracts/SKILL.md"), "utf8").includes("[[mine]]"), "LIB-4 your own is saved where Codex reads it, and used from now on");
  await draft.getByRole("combobox", { name: "For" }).selectOption("src/orders");
  await draft.getByRole("button", { name: "Write contracts" }).click();
  await draft.locator('[data-id="MIN-R1"]').waitFor({ timeout: 30_000 });
  check(true, "LIB-4 it writes as your own skill says");
  await draft.getByRole("button", { name: "Discard" }).click();
  await draft.getByRole("textbox").fill("[[none]]");
  await draft.getByRole("button", { name: "Write contracts" }).click();
  await draft.getByText("Codex wrote no contracts").waitFor({ timeout: 30_000 });
  check(await draft.getByText("too small to need a contract").isVisible(), "nothing to write is said in its words");
  await shot("05-none");
  check(errors.length === 0, `no console errors${errors.length ? `: ${errors.slice(0, 3).join(" | ")}` : ""}`);
  check(bad.length === 0, `no 4xx${bad.length ? `: ${bad.slice(0, 3).join(" | ")}` : ""}`);
} catch (e) {
  failures++;
  process.exitCode = 1;
  console.error(`✖ crashed: ${(e as Error).message.slice(0, 1200)}`);
  await shot("crash");
}
console.log(failures ? `✖ ${failures} failed` : `✓ all passed in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
await browser.close();
process.exit();
