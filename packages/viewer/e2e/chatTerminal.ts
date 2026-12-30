/**
 * A chat in its assistant's own program (contracts IDE-160 to IDE-164): Chat / Terminal, its edits over the editor,
 * what's included, and each new place's right-click menu. The program is a stand-in (scanner/test/fakeCli.ts).
 * Starts its own dev server on a copy of the next-app fixture.
 * Run: PW_CHROMIUM_PATH=… bun packages/viewer/e2e/chatTerminal.ts [outDir]
 */
import { execFileSync, spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Locator } from "playwright-core";
import { fixtureLogin, sessionFetch, signIn } from "./session.ts";

const repo = realpathSync(join(import.meta.dir, "../../.."));
const work = mkdtempSync(join(realpathSync(tmpdir()), "pv-chatterm-"));
const root = join(work, "shop");
cpSync(join(repo, "packages/fixtures/next-app"), root, { recursive: true });
execFileSync("git", ["init", "-q"], { cwd: root });
execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "first", "--allow-empty"], { cwd: root });
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), root, "--no-merge", "--out", join(work, "snapshots")], { cwd: repo, stdio: "ignore" });
const PORT = process.env.PORT ?? "5671";
const url = `http://localhost:${PORT}/`;
const server = spawn("bun", ["run", "dev", "--", "--port", PORT, "--strictPort"], {
  cwd: repo,
  env: { ...process.env, PERVIDERE_FAKE_AGENT: "1", PERVIDERE_FAKE_CLI: process.env.REAL_CLI ?? join(repo, "packages/scanner/test/fakeCli.ts"), PERVIDERE_SNAPSHOTS: join(work, "snapshots"), PERVIDERE_DATA_DIR: join(work, "data"), CLAUDE_CONFIG_DIR: join(work, "claude") },
  detached: true,
  stdio: ["ignore", "pipe", "pipe"],
});
const stop = () => {
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(work, { recursive: true, force: true });
};
let failed = 0;
const check = (cond: boolean, m: string) => (cond ? console.log(`✔ ${m}`) : (console.error(`✖ ${m}`), failed++));
try {
  await signIn(server, root);
  const outDir = process.argv[2];
  const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
  const page = await browser.newPage({ viewport: { width: 1500, height: 900 }, deviceScaleFactor: 2, httpCredentials: fixtureLogin(url) });
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const shot = async (name: string) => outDir && (await page.screenshot({ path: `${outDir}/${name}.png` }));
  const { snapshots } = (await (await sessionFetch(`${url}api/snapshots`)).json()) as { snapshots: { file: string }[] };
  await page.addInitScript((file) => localStorage.setItem("pervidere.lastSnapshot", JSON.stringify(file)), snapshots[0]!.file);
  const open = async () => {
    await page.goto(url);
    await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 20000 });
    await page.getByRole("tab", { name: /^Explorer/ }).waitFor();
  };
  await open();
  const menu = page.locator("[role=menu]").last();
  const expectMenu = async (what: string, l: Locator, items: string[]) => {
    await l.click({ button: "right" });
    await menu.waitFor({ state: "visible", timeout: 3000 }).catch(() => {});
    const text = (await menu.isVisible()) ? (await menu.innerText()).replace(/\s+/g, " ") : "";
    const missing = items.filter((i) => !text.includes(i));
    check(!missing.length, `${what}: right-click menu${missing.length ? ` lacks ${missing.join(", ")} (has: ${text})` : ""}`);
    if (await menu.isVisible()) await page.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden", timeout: 2000 }).catch(() => {});
  };
  const openFile = async (name: string) => {
    await page.keyboard.press("Control+p");
    await page.keyboard.type(name, { delay: 10 });
    await page.locator("[role=option]").first().waitFor();
    await page.waitForTimeout(400);
    await page.keyboard.press("Enter");
    await page.locator(".pv-codev .cm-content").first().waitFor();
  };
  await openFile("package.json");

  const panel = page.locator("[data-ai-panel]");
  if (!(await panel.isVisible())) await page.locator("[data-ai-rail], [role=tab][aria-label^=Claude], [role=tab]:has-text('Claude')").first().click();
  await panel.waitFor();
  const mode = panel.getByRole("radiogroup", { name: "Claude as" });
  await expectMenu("the Chat / Terminal switch", mode.getByRole("radio").first(), ["Open in the terminal"]);

  // a message first: the terminal goes on with its conversation
  const box = panel.locator("textarea:not(.xterm-helper-textarea)").first();
  await box.fill("hello");
  await box.press("Enter");
  await page.waitForFunction(() => !!document.querySelector("[data-ai-panel]")?.textContent?.includes("hello"));
  await page.waitForTimeout(2500);
  await shot("1-chat");
  await mode.getByRole("radio").last().click();
  const term = panel.locator("[data-chat-terminal]");
  const screen = term.locator(".xterm-screen");
  const seen = (text: string, timeout = 8000) => page.waitForFunction((t) => document.querySelector("[data-chat-terminal] .xterm-rows")?.textContent?.replaceAll("\u00a0", " ").includes(t), text, { timeout }).then(() => true, () => false);
  await term.waitFor();
  check(await seen("connected"), "Terminal runs the assistant's program, connected to the editor");
  check(await seen("--resume"), "it goes on with the chat's conversation");
  check((await box.count()) === 0, "the message box is gone while the chat is in the terminal");

  // what's included is told, only while it's included
  const chip = term.locator(".pv-include");
  await page.waitForTimeout(400);
  await screen.click();
  await page.keyboard.type("where\r");
  check(await seen("included: nothing"), "nothing is told while it isn't included");
  await chip.click();
  await page.waitForTimeout(500);
  await screen.click();
  await page.keyboard.type("where\r");
  check(await seen("package.json|"), "the open file is told once it's included");
  await expectMenu("the terminal", screen, ["Back to Chat", "Paste", "Copy folder path"]);

  // an edit over the editor, changed before it's accepted
  await page.keyboard.type("edit README-new.md\r");
  const edit = page.locator("[data-proposed-edit]");
  await edit.waitFor();
  check((await edit.innerText()).includes("New file"), "a new file is named as one");
  await edit.getByRole("button", { name: "Reject" }).click();
  check(await seen("refused README-new.md"), "Reject refuses it");
  await page.keyboard.type("edit lib/format.ts\r");
  await edit.waitFor();
  check((await edit.locator(".cm-changedLine, .cm-insertedLine").count()) > 0, "the edit is shown against the file as it is");
  await page.waitForTimeout(400);
  await shot("2-edit");
  await expectMenu("a proposed edit", edit.locator(".pv-edit__path"), ["Open the file", "Accept", "Answer later", "Copy path", "Reject"]);
  await edit.getByRole("button", { name: "Later" }).click();
  check(!(await edit.isVisible()), "Later puts it off");
  check((await panel.locator("[role=tab][data-claude=needs-input]").count()) === 1, "the chat says it needs you meanwhile");
  await page.waitForTimeout(200);
  await shot("3-later");
  await term.getByRole("button", { name: "Review" }).click();
  await edit.locator(".cm-line", { hasText: "added by the fake cli" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" and me");
  await page.keyboard.press("Control+Enter");
  check(await seen("wrote lib/format.ts"), "Accept hands it back");
  check(readFileSync(join(root, "lib/format.ts"), "utf8").includes("added by the fake cli and me"), "with your own changes in it");

  // text from elsewhere is written there, not sent
  await page.locator(".pv-codev .cm-content").first().click();
  await page.locator(".pv-codev .cm-line", { hasText: '"name"' }).first().click({ clickCount: 3 });
  await page.locator(".pv-codev .cm-line", { hasText: '"name"' }).first().click({ button: "right" });
  await menu.getByText(/Ask Claude about/).first().click();
  check(await seen("> @package.json"), "Ask Claude about lines writes them where you type there, unsent");
  // a reload finds it again
  await open();
  await term.waitFor();
  check(await seen("wrote lib/format.ts"), "after a reload the chat is still in the terminal, with its screen");

  // back to the chat, which asks while it works
  await screen.click();
  await page.keyboard.press("Control+u"); // (the lines written there before)
  await page.keyboard.type("work\r");
  await page.waitForTimeout(500);
  await mode.getByRole("radio").first().click();
  const ask = term.getByRole("alertdialog");
  await ask.waitFor();
  check((await ask.innerText()).includes("is working"), "Back to Chat asks while it's working");
  await shot("4-ask");
  await ask.getByRole("button", { name: "Stop it" }).click();
  await box.waitFor();
  check((await panel.innerText()).includes("went on in the terminal from here"), "the chat says it went on in the terminal");
  await shot("5-back");
  // /exit does the same
  await mode.getByRole("radio").last().click();
  await seen("connected");
  await screen.click();
  await page.keyboard.type("exit\r");
  await box.waitFor();
  check(!(await term.isVisible()), "the program's own exit goes back to Chat");
  await expectMenu("a chat's tab", panel.locator("[role=tab][data-thread=main]"), ["Open in the terminal"]);
  check(!errors.length, `no page errors${errors.length ? `: ${errors.join(" | ")}` : ""}`);
  await browser.close();
} catch (e) {
  console.error(e);
  failed++;
} finally {
  stop();
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
