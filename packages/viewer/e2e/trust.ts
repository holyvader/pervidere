/**
 * Restricted mode end to end (IDE-71): a project with linked and large assistant files asks for trust when it
 * opens, says why, can stay restricted, asks again when an action is refused, and is trusted from the dialog
 * and restricted again. Own fixture copy and dev server on PORT (default 5641), stopped at the end.
 * Run: PW_CHROMIUM_PATH=<chromium> bun packages/viewer/e2e/trust.ts [screenshots dir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { fixtureLogin, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5641);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-trust-e2e-")));
const proj = join(tmp, "shop");
cpSync(join(repo, "packages/fixtures/next-app"), proj, { recursive: true, filter: (src) => !src.includes(".explorer") });
writeFileSync(join(proj, "package.json"), JSON.stringify({ name: "shop", version: "1.0.0", scripts: { hello: "echo hello from shop" }, dependencies: { next: "15.0.0", react: "19.0.0" } }));
writeFileSync(join(proj, "AGENTS.md"), "Be brief.\n");
symlinkSync("AGENTS.md", join(proj, "CLAUDE.md"));
mkdirSync(join(tmp, "shared/review"), { recursive: true });
writeFileSync(join(tmp, "shared/review/SKILL.md"), "Review.\n");
mkdirSync(join(proj, ".claude/commands"), { recursive: true });
symlinkSync(join(tmp, "shared"), join(proj, ".claude/skills"));
for (let i = 0; i < 2100; i++) writeFileSync(join(proj, `.claude/commands/c${i}.md`), "x");
const snapshots = join(tmp, "snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), proj, "--no-types", "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
  cwd: repo,
  env: { ...process.env, PERVIDERE_FAKE_AGENT: "1", PERVIDERE_SNAPSHOTS: snapshots },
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
// signed in, and trusting nothing: that's what is tried here
await signIn(server);

let failed = 0;
const check = (ok: unknown, what: string) => {
  console.log(`${ok ? "✓" : "✖"} ${what}`);
  if (!ok) failed++;
};
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: outDir ? 2 : 1, httpCredentials: fixtureLogin(url) });
page.setDefaultTimeout(10_000);
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
const shot = async (n: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${n}.png`) }));
const dialog = page.getByRole("dialog");
const menu = page.getByRole("menu").last();
const status = (name: string) => page.locator(".pv-status").getByRole("button", { name, exact: true });
const gone = () => dialog.waitFor({ state: "hidden" });

try {
  await page.goto(url);
  await dialog.getByRole("heading", { name: "Do you trust shop?" }).waitFor({ timeout: 30_000 });
  await dialog.getByText("Look at these first").waitFor();
  const text = await dialog.innerText();
  check(text.includes("Restricted mode") && text.includes("runs nothing in it until you trust it") && text.includes("Works without trust") && text.includes("Needs trust"), "opening a project asks, and says why");
  check(text.includes("CLAUDE.md is a link to AGENTS.md") && /\.claude\/skills leads out of the project, to .*shared/.test(text) && text.includes(".claude/commands is too big to read in full"), "linked and large assistant files are named, not refused");
  await shot("1-opened");
  const sizes = await dialog.getByRole("button", { name: /^(Stay in Restricted mode|Trust project)$/ }).evaluateAll((els) => els.map((e) => ({ h: e.getBoundingClientRect().height, ring: e.matches(":focus-visible") ? parseFloat(getComputedStyle(e).outlineOffset) + parseFloat(getComputedStyle(e).outlineWidth) : 0 })));
  check(sizes.length === 2 && sizes[0]!.h === sizes[1]!.h && sizes.every((s) => s.ring <= 0), `both answers look the same height, focused or not (${JSON.stringify(sizes)})`);
  await dialog.locator("[data-trust-files] [data-menu]").first().click({ button: "right" });
  check((await menu.innerText()).includes("Copy path") && (await menu.innerText()).includes("Open the file"), "an assistant file's right-click menu");
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  await dialog.getByText("Works without trust").click({ button: "right" });
  check((await menu.innerText()).includes("Copy project path"), "the dialog's right-click menu");
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  await dialog.getByRole("button", { name: "Stay in Restricted mode" }).click();
  await gone();
  check(await status("Restricted").isVisible(), "staying restricted: the status bar says so");
  await page.reload();
  await status("Restricted").waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1000);
  check(!(await dialog.isVisible()), "it doesn't ask again by itself");

  // an action the server refuses
  const box = page.getByRole("textbox", { name: "Message to Claude" });
  await box.click();
  await page.keyboard.type("hello");
  await page.keyboard.press("Enter");
  await dialog.getByText("Asking an assistant needs your trust first.").waitFor();
  check(true, "a refused action asks, and says what was refused");
  await shot("2-refused");
  await page.keyboard.press("Escape");
  await gone();

  // the status bar
  await status("Restricted").click({ button: "right" });
  await menu.getByRole("menuitem", { name: "Review project trust" }).click();
  await dialog.getByRole("button", { name: "Trust project" }).click();
  await gone();
  await status("Restricted").waitFor({ state: "detached" });
  check(true, "Review project trust, from the menu, trusts it");
  await box.click();
  await page.keyboard.type("hello again");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(1500);
  check(!(await dialog.isVisible()), "then the assistant starts");

  // its files change, and the page starts anew: still trusted
  writeFileSync(join(tmp, "shared/review/SKILL.md"), "Review twice.\n");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForTimeout(1000);
  check((await status("Restricted").count()) === 0, "a change of its assistant files leaves it trusted");
  await page.reload();
  await page.locator("[data-types]").waitFor({ timeout: 30_000 });
  await status("Restricted").waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});
  check((await status("Restricted").count()) === 0, "a trusted project needs no word in the status bar");
  check(!(await dialog.isVisible()), "opened again, it doesn't ask");
  await page.getByRole("button", { name: /^Folder: / }).click({ button: "right" });
  await menu.getByRole("menuitem", { name: /^Project trust/ }).click();
  await dialog.getByRole("heading", { name: "shop is trusted" }).waitFor();
  await dialog.getByRole("button", { name: "Restrict project" }).click();
  await status("Restricted").waitFor();
  check(true, "Trusted opens it too, and Restrict project takes the trust back");
  check(!errors.length, `no page errors ${errors.join("; ")}`);
} catch (e) {
  check(false, `stopped: ${(e as Error).message.split("\n").slice(0, 4).join(" ")}`);
  await page.screenshot({ path: join(tmpdir(), "pv-trust-failed.png") }).catch(() => {});
}
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
