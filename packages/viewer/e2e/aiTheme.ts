/**
 * A theme asked of an assistant, in the browser (IDE-210, IDE-211), with the fake one: the tile, its menu and the
 * command; a good answer, an unusable one, Stop; the theme on screen but not stored, changed, undone, dropped, saved.
 * Own dev server on PORT (default 5667), no project trusted. Run: bun packages/viewer/e2e/aiTheme.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { fixtureLogin, signIn, trustWhenAsked } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5667);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-ai-theme-")));
const root = join(tmp, "app");
cpSync(join(repo, "packages/fixtures/next-app"), root, { recursive: true });
mkdirSync(join(tmp, "home"));
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), root, "--out", join(tmp, "snapshots")], { cwd: repo, stdio: "ignore" });
const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
  cwd: repo,
  env: { ...process.env, HOME: join(tmp, "home"), PERVIDERE_FAKE_AGENT: "1", PERVIDERE_SNAPSHOTS: join(tmp, "snapshots") },
  detached: true,
  stdio: ["ignore", "pipe", "pipe"],
});
process.on("exit", () => {
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    // gone
  }
  rmSync(tmp, { recursive: true, force: true });
});
await signIn(server); // (no project is trusted: a theme needs none)

const problems: string[] = [];
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "✓" : "✗"} ${what}`);
  if (!ok) problems.push(what);
};
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH ?? "/opt/pw-browsers/chromium" });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: outDir ? 2 : 1, httpCredentials: fixtureLogin(url) });
page.setDefaultTimeout(10_000);
page.on("pageerror", (e) => check(false, `no page error (${e.message})`));
await page.addInitScript(() => {
  if (localStorage.getItem("pervidere.plugins")) return;
  localStorage.setItem("pervidere.plugins", JSON.stringify({ claude: { on: true }, codex: { on: true }, gemini: { on: true } }));
  localStorage.setItem("pervidere.theme", "midnight");
});
await trustWhenAsked(page, "Stay in Restricted mode");
try {
  await page.goto(url);
  await page.waitForFunction(() => !!(window as unknown as { __pv: { getState(): { snapshot?: unknown } } }).__pv?.getState().snapshot, null, { timeout: 60_000 });
  const settings = page.getByRole("dialog", { name: "Settings" });
  const ask = page.getByRole("dialog", { name: "New theme" });
  const settle = () => page.waitForTimeout(350);
  const bg = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--chakra-colors-bg").trim());
  const stored = () => page.evaluate(() => (JSON.parse(localStorage.getItem("pervidere.customThemes") ?? "[]") as { label: string; colors: Record<string, string> }[]));
  const shot = async (name: string) => void (outDir && (await settle(), await page.screenshot({ path: join(outDir, `${name}.png`) })));
  const was = await bg();

  await page.keyboard.press("Control+,");
  await settings.getByRole("button", { name: "New theme with Claude" }).scrollIntoViewIfNeeded();
  await shot("1-tiles");
  await settings.getByRole("button", { name: "New theme with Claude" }).click({ button: "right" });
  const menu = await page.getByRole("menuitem").allInnerTexts();
  check(menu.some((x) => x.includes("New theme with Claude")) && menu.some((x) => x.includes("Ask another assistant")), `AI-2 the tile's menu names the assistant and offers the others (${menu.join(", ")})`);
  await page.keyboard.press("Escape");
  await settings.getByRole("radio", { name: /^Cocoa/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "New theme from this with Claude" }).click();
  await ask.waitFor();
  check(await ask.getByText("What you don't mention stays as in Cocoa.").isVisible(), "IDE-210 a theme's own menu starts from that theme");
  await ask.getByRole("button", { name: "Cancel" }).click();
  await ask.waitFor({ state: "hidden" });
  await settings.getByRole("radio", { name: /^Cocoa/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Ask another assistant" }).hover();
  await page.getByRole("menuitem", { name: "New theme from this with Gemini" }).click();
  await ask.waitFor();
  check(await ask.getByText(/Gemini picks the colours/).isVisible(), "AI-2 picked under Ask another assistant, that one makes it");
  await ask.getByRole("button", { name: "Cancel" }).click();
  await ask.waitFor({ state: "hidden" });

  await settings.getByRole("button", { name: "New theme with Claude" }).click();
  const words = ask.getByRole("textbox", { name: /What should it look like/ });
  await words.fill("[[slow]] Library");
  await ask.getByRole("button", { name: "Make theme" }).click();
  await ask.getByRole("button", { name: "Stop" }).click();
  await ask.getByRole("button", { name: "Make theme" }).waitFor();
  check((await words.inputValue()) === "[[slow]] Library" && (await bg()) === was, "IDE-210 Stop leaves the words and the theme as they were");
  await words.fill("[[never]] Library");
  await ask.getByRole("button", { name: "Make theme" }).click();
  await ask.getByRole("alert").waitFor();
  check((await ask.getByRole("alert").innerText()).includes("can't be used as a theme"), "IDE-211 an answer that isn't a theme is said, nothing else happens");
  await words.fill("[[bad]] [[grey]] Library");
  await shot("2-dialog");
  await ask.getByRole("button", { name: "Make theme" }).click();
  await ask.waitFor({ state: "hidden" });
  const box = settings.locator("[data-ai-theme]");
  await box.waitFor();
  await settle();
  check((await bg()) === "#241c17" && !(await stored()).length && (await settings.getByText("Not saved").isVisible()), "IDE-210 the new theme shows in the whole app, in Restricted mode, and isn't stored");
  check((await box.innerText()).includes("Made easier to read by the app: Strings"), "IDE-211 what the app had to move is said");
  check(!(await settings.getByRole("button", { name: "Delete", exact: true }).isVisible()), "a theme that isn't saved has nothing to delete");
  await shot("3-editor");

  const wish = box.getByRole("textbox");
  await wish.fill("green accent");
  await box.getByRole("button", { name: "Change with Claude" }).click();
  await box.getByRole("button", { name: "Undo" }).waitFor();
  await settle();
  check((await bg()) === "#1b2420" && (await wish.inputValue()) === "" && (await box.innerText()).includes("Claude changed 2 colours"), "IDE-210 another ask changes the theme and says what it did");
  await shot("4-changed");
  await box.getByRole("button", { name: "Undo" }).click();
  await settle();
  check((await bg()) === "#241c17", "IDE-210 Undo takes it back");
  await box.click({ button: "right", position: { x: 4, y: 4 } });
  const items = await page.getByRole("menuitem").allInnerTexts();
  check(["Undo the last change", "Change with Claude", "Ask another assistant"].every((x) => items.some((i) => i.includes(x))), `the box has a right-click menu (${items.join(", ")})`);
  await page.keyboard.press("Escape");

  await settings.getByRole("button", { name: "Editor", exact: true }).click();
  const leave = page.getByRole("dialog", { name: "Save this theme?" });
  await leave.waitFor();
  await leave.getByRole("button", { name: "Don’t save" }).click();
  await settle();
  check((await bg()) === was && !(await stored()).length, "IDE-210 leaving asks; Don't save leaves nothing behind");
  await page.keyboard.press("Escape");
  await settings.waitFor({ state: "hidden" });

  await page.keyboard.press("Control+Shift+P");
  await page.keyboard.type("New Theme");
  await page.locator(".pv-quickopen").getByText("Claude: New Theme…").first().click();
  await ask.waitFor();
  await words.fill("Library");
  await ask.getByRole("button", { name: "Make theme" }).click();
  await box.waitFor();
  await settings.getByRole("button", { name: "Save", exact: true }).click();
  await settings.getByText("Saved “Library” and switched to it.").waitFor();
  check((await stored()).map((t) => t.label).join() === "Library", "IDE-210 the command opens the same dialog, and Save keeps the theme");
  await page.reload();
  await settle();
  await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue("--chakra-colors-bg").trim() === "#241c17");
  check(true, "IDE-210 and it is in use after a reload");

  await page.evaluate(() => localStorage.setItem("pervidere.plugins", JSON.stringify({ claude: { on: false }, codex: { on: false }, gemini: { on: false } })));
  await page.reload();
  await page.waitForFunction(() => !!(window as unknown as { __pv: { getState(): { snapshot?: unknown } } }).__pv?.getState().snapshot, null, { timeout: 60_000 });
  await page.keyboard.press("Control+,");
  await settings.getByRole("button", { name: /^New theme/ }).first().waitFor();
  const tiles = await settings.getByRole("button", { name: /^New theme/ }).count();
  await settings.getByRole("button", { name: "Edit Library" }).click();
  await settings.getByRole("button", { name: "Duplicate" }).waitFor();
  check(tiles === 1 && !(await box.count()), "with every assistant off neither the tile nor the box is there");
} catch (e) {
  check(false, String(e).slice(0, 700));
  if (outDir) await page.screenshot({ path: join(outDir, "failed.png") });
}
await browser.close();
console.log(problems.length ? `${problems.length} problem(s)` : "All good");
process.exit(problems.length ? 1 : 0);
