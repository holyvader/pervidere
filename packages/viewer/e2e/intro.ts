/**
 * The Tour of Pervidere end to end, in Chromium against the Vite dev server on PORT (default 5619; the page previewed: PORT + 100) with
 * the fake agent, on a git copy of the next-app fixture. Steps: nothing by itself in a test browser; the
 * card from the palette with its menus (mouse and ⇧F10); the six steps, each by what you do (⌘P, Add
 * elements, a file's Ask…, the views), one skipped; a reload that ticks nothing; the end; fold, the chip,
 * ✕ and back; every assistant off; a dialog over it; where the card stands (assistant panel, bottom panel,
 * dock mode, a low and a 420 px window); no project; the first start's question; Welcome's row. A pick on a
 * running page is in previewScroll.ts. No message may leave for an assistant. Stops the server it started.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun run e2e:intro [outDir]   (in packages/viewer)
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Locator, type Page } from "playwright-core";
import { fixtureLogin, signIn, trustWhenAsked } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5619);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-intro-e2e-")));
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
const app = join(tmp, "web-shop");
cpSync(join(repo, "packages/fixtures/next-app"), app, { recursive: true, filter: (src) => !src.includes(".explorer") });
writeFileSync(join(app, "README.md"), "# web-shop\n\nThe shop.\n");
// the page the live preview shows, started outside the app
const pagePort = port + 100;
const pageServer = createServer((_, r) => {
  r.setHeader("content-type", "text/html");
  r.end("<!doctype html><title>shop</title><h1>web-shop</h1><p>Spring catalogue</p>");
}).listen(pagePort);
const git = (...args: string[]) => execFileSync("git", args, { cwd: app, env: gitEnv, stdio: "ignore" });
git("init", "-q", "-b", "main");
git("add", ".");
git("commit", "-qm", "first");
appendFileSync(join(app, "README.md"), "\nMore.\n");
const snapshots = join(tmp, "snapshots");
mkdirSync(snapshots, { recursive: true });
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), app, "--no-types", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env: { ...gitEnv, HOME: tmp, PERVIDERE_SNAPSHOTS: snapshots, PERVIDERE_FAKE_AGENT: "1" }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
process.on("exit", () => {
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(tmp, { recursive: true, force: true });
});
await signIn(server, app);

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page: Page = await browser.newPage({ viewport: { width: 1440, height: 900 }, httpCredentials: fixtureLogin(url) });
await trustWhenAsked(page);
page.setDefaultTimeout(8000);
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
/** What was asked of an assistant: nothing may be, all through. */
const turns: string[] = [];
page.on("request", (r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/agent" && turns.push(r.postData() ?? ""));
let failed = 0;
const check = (cond: boolean, what: string, got?: unknown) => {
  if (cond) return console.log(`✓ ${what}`);
  failed++;
  console.error(`✖ ${what}${got === undefined ? "" : `: ${JSON.stringify(got)}`}`);
};
const shot = async (name: string) => {
  if (!outDir) return;
  mkdirSync(outDir, { recursive: true });
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(outDir, `${name}.png`) });
};

const menu = page.locator("[role=menu]").last();
const readMenu = async () => {
  await menu.waitFor({ state: "visible", timeout: 3000 });
  return menu.locator("[role=menuitem]").evaluateAll((els) => els.map((e) => `${e.hasAttribute("data-disabled") ? "-" : ""}${(e as HTMLElement).innerText.trim().split("\n")[0]!.trim()}`));
};
async function menuOf(target: Locator, how: "mouse" | "keyboard" = "mouse", at?: { x: number; y: number }): Promise<string[]> {
  if (how === "mouse") await target.click({ button: "right", position: at });
  else {
    await target.focus();
    await page.keyboard.press("Shift+F10");
  }
  return readMenu();
}
const closeMenu = async () => {
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden", timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(80);
};
const choose = async (name: string) => {
  await menu.getByRole("menuitem", { name, exact: true }).click();
  await menu.waitFor({ state: "hidden", timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(150);
};
const same = (got: string[], ...want: string[]) => JSON.stringify(got) === JSON.stringify(want);
const card = page.locator("[data-intro]");
const chip = page.locator("[data-intro-chip]");
const row = (id: string) => card.locator(`button[data-intro-step="${id}"]`);
const button = (name: string | RegExp) => card.getByRole("button", { name, ...(typeof name === "string" ? { exact: true } : {}) });
const status = () => card.locator("[aria-live]").innerText();
const title = () => card.locator("h2").innerText();
/** What has the focus: its label or its words. */
const focused = () => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? (document.activeElement as HTMLElement | null)?.innerText ?? "");
const inCard = () => page.evaluate(() => !!document.activeElement?.closest("[data-intro]"));
const palette = async (text: string) => {
  await page.keyboard.press("Control+Shift+P");
  await page.keyboard.type(text);
  await page.waitForTimeout(250);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(350);
};
const help = () => palette("Help: Tour of Pervidere");
const ready = async () => {
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot && (window as any).__pvIntro && (window as any).__pvAgent, null, { timeout: 30000 });
  await page.waitForTimeout(1500);
};
const pv = (code: string) => page.evaluate((c) => new Function("s", c)((window as any).__pv.getState()), code);
const record = () => page.evaluate(() => (window as any).__pvIntro.getState().record);
const tour = (patch: object) => page.evaluate((p) => (window as any).__pvIntro.setState((s: any) => ({ record: { ...s.record, ...p } })), patch);
type Box = { x: number; y: number; width: number; height: number };
const over = (a: Box | null, b: Box | null) => !!a && !!b && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
/** The card is inside the window and covers no message box; where it stands. */
const place = async (want: string | string[], what: string) => {
  await page.waitForTimeout(400);
  const at = await card.getAttribute("data-place");
  const box = (await card.boundingBox())!;
  const view = page.viewportSize()!;
  check([want].flat().includes(at!), `${what}: the card stands at "${at}"`);
  check(box.x >= 0 && box.y >= 0 && box.x + box.width <= view.width && box.y + box.height <= view.height, `${what}: inside the window`, box);
  for (const c of await page.locator("[data-message-box]:not([inert] *)").all()) if (await c.isVisible()) check(!over(box, await c.boundingBox()), `${what}: it covers no message box`, [box, await c.boundingBox()]);
  check(!over(box, await page.locator(".pv-status").boundingBox()), `${what}: nor the status bar`);
  return box;
};

try {
  await page.goto(url);
  await ready();
  check(!(await card.count()) && !(await chip.count()), "a test browser: no card and no chip by themselves");

  // ── the card, from the palette ───────────────────────────────────────────────────────────────
  await help();
  check((await title()) === "Go to anything" && (await status()) === "Waiting for you", "Help: Tour of Pervidere opens the first step");
  check((await focused()) === "Go to File…", "…with the keyboard on its button", await focused());
  check((await chip.innerText()).trim() === "Tour 0/6" && (await chip.getAttribute("aria-expanded")) === "true", "the chip says how far");
  const cardMenu = ["Show all steps", "Go to File…", "Skip this step", "Hide the tour", "Start over", "End the tour"];
  check(same(await menuOf(card.locator("h2")), ...cardMenu), "the card's menu");
  await shot("01-card-menu");
  await closeMenu();
  check(same(await menuOf(card, "keyboard"), ...cardMenu), "the card's menu from the keyboard (⇧F10)");
  await closeMenu();
  await button("All steps").click();
  check((await focused()).startsWith("Step 1, Go to anything"), "All steps: on the row it came from", await focused());
  check((await card.locator("button[data-intro-step]").count()) === 6, "six steps");
  check(same(await menuOf(row("diagram")), "Open this step", "Add elements…", "Mark as done", "Skip this step"), "a step's menu");
  await shot("02-row-menu");
  await closeMenu();
  check(same(await menuOf(row("diagram"), "keyboard"), "Open this step", "Add elements…", "Mark as done", "Skip this step"), "a step's menu from the keyboard (⇧F10)");
  await closeMenu();
  check(same(await menuOf(card.locator("header"), "mouse", { x: 200, y: 10 }), "-Show all steps", "Hide the tour", "Start over", "End the tour"), "the list's own menu");
  await closeMenu();
  await menuOf(row("contracts"));
  await choose("Mark as done");
  check((await row("contracts").getAttribute("data-state")) === "done" && (await chip.innerText()).includes("1/6"), "Mark as done");
  await menuOf(row("contracts"));
  await choose("Mark as not done");
  check((await row("contracts").getAttribute("data-state")) === "todo", "Mark as not done");
  await row("find").click();

  // ── the page behind it is yours ──────────────────────────────────────────────────────────────
  await page.locator('[role="treeitem"]').filter({ hasText: "tsconfig.json" }).first().click();
  await page.locator(".cm-content").first().waitFor();
  await page.locator(".cm-content").first().click();
  check((await card.isVisible()) && !(await inCard()) && (await page.evaluate(() => !!document.activeElement?.closest(".cm-editor"))), "a click in the editor goes there; the card stays");

  // ── 1: go to anything ────────────────────────────────────────────────────────────────────────
  await page.keyboard.press("Control+P");
  await card.locator('[aria-live][data-state="done"]').waitFor();
  check((await title()) === "Go to anything" && (await button("Next: Draw a part of the project").isVisible()), "Ctrl+P ticks it; the card waits for Next");
  check(!(await inCard()) && (await page.evaluate(() => document.activeElement?.tagName)) === "INPUT", "…and the keyboard stays in the picker");
  check((await chip.getAttribute("data-done")) !== null && (await chip.getAttribute("aria-label")) === "Tour of Pervidere, 1 of 6 done, step done", "the chip shows it too");
  await shot("03-step-done");
  await page.keyboard.press("Escape");
  await button(/^Next/).click();
  check((await title()) === "Draw a part of the project" && (await focused()) === "Add elements…", "Next, with the keyboard on the new button", await focused());

  // ── 2: the diagram; what a project brings back doesn't count ─────────────────────────────────
  await tour({ state: "idle" });
  await pv(`s.setPanel("diagram", true); s.addNodes([Object.values(s.snapshot.nodes).find((n) => n.kind === "component").id])`);
  await page.waitForTimeout(700);
  await tour({ state: "on" });
  await page.evaluate(() => (window as any).__pvProjects.read((window as any).__pv.getState().snapshot.rootDir, {}, true));
  await page.waitForTimeout(3000);
  check((await pv("return s.visible.length")) > 0 && (await status()) === "Waiting for you", "the project read again with its diagram: not ticked");
  await page.reload();
  await ready();
  check((await title()) === "Draw a part of the project" && (await status()) === "Waiting for you" && (await chip.innerText()).includes("1/6"), "after a reload: the same step, the same ticks, nothing new");
  check(!(await inCard()), "…and the keyboard is left alone");
  await shot("04-step-waiting");
  await button("Add elements…").click();
  const add = page.locator(".pv-add");
  await add.waitFor();
  check((await status()) === "Waiting for you", "its button only opens the place");
  await add.getByRole("textbox").or(add.getByRole("searchbox")).first().fill("page");
  await page.waitForTimeout(400);
  await add.getByRole("treeitem").filter({ hasText: /page/i }).last().click();
  await add.getByRole("button", { name: /^Add \d+/ }).click();
  await card.locator('[aria-live][data-state="done"]').waitFor();
  check(true, "elements added: ticked");
  await shot("05-diagram-done");
  await button(/^Next/).click();

  // ── 3: the page is free to pick from ─────────────────────────────────────────────────────────
  const preview = page.locator(".pv-preview");
  /** The card stands off the preview, or is folded: never over it. */
  const offPreview = async () => !(await card.count()) || !over(await card.boundingBox(), await preview.boundingBox());
  await page.evaluate(([root, target]) => localStorage.setItem(`pervidere.previewTarget:${root}`, JSON.stringify(target)), [app, `http://localhost:${pagePort}`]);
  check((await card.innerText()).includes("Your app isn't running"), "nothing runs: the step says so");
  await button("Open the Live preview").click();
  await page.locator("iframe.pv-preview__frame").waitFor({ timeout: 15000 });
  await page.waitForFunction(() => !document.querySelector(".pv-intro__hint"), null, { timeout: 15000 });
  check(true, "its page in the preview: the app runs, whoever started it");
  await page.waitForTimeout(400);
  check((await card.isVisible()) && (await offPreview()), "the Diagram open above: the card leaves the preview free", [await card.getAttribute("data-place"), await card.boundingBox()]);
  await shot("06a-preview-diagram");
  await pv(`s.setPanel("diagram", false)`);
  await page.waitForTimeout(400);
  check((await card.isVisible()) && (await offPreview()), "the Diagram closed: still free", [await card.getAttribute("data-place"), await card.boundingBox()]);
  await shot("06b-preview");
  const stood = await card.getAttribute("data-place");
  await pv(`s.setPanel("preview", false)`);
  await page.waitForTimeout(400);
  check((await card.getAttribute("data-place")) === stood, "the preview closed: the card doesn't jump back");
  await pv(`s.setPanel("preview", true); s.setDockMax(true)`);
  await page.waitForTimeout(400);
  check((await card.isVisible()) && !(await offPreview()), "the preview over the whole area: the card stays until you ask for the page");
  await button("Open the Live preview").click();
  await card.waitFor({ state: "hidden" });
  check(await chip.isVisible(), "…then it folds to its chip");
  await shot("06c-preview-max");
  await pv(`s.setDockMax(false); s.setPanel("preview", false); s.setPanel("diagram", true)`);
  await chip.click();

  // ── 3: skipped here ──────────────────────────────────────────────────────────────────────────
  await page.reload();
  await ready();
  check((await card.innerText()).includes("Your app isn't running"), "no page and nothing running: the hint is there again");
  await shot("06-hint");
  await button("Welcome").click();
  check(await page.locator(".pv-welcome").isVisible(), "its link opens Welcome");
  await button("Skip").click();
  check((await title()) === "Ask Claude about a piece of code" && (await focused()) === "Open Claude", "Skip goes on", await focused());
  await button("All steps").click();
  await row("preview").click();
  await button("Don't skip").click();
  check((await focused()) === "Open the Live preview", "Don't skip: the keyboard goes to the step's button", await focused());
  await button("Skip").click();
  await button("All steps").click();
  check((await row("preview").innerText()).includes("Skipped") && (await row("preview").getAttribute("data-state")) === "skipped", "the list says Skipped");
  check(same(await menuOf(row("preview")), "Open this step", "Open the Live preview", "Mark as done", "Don't skip this step"), "a skipped step's menu");
  await closeMenu();
  await shot("07-list");
  await row("ask").click();

  // ── 4: ask about code ────────────────────────────────────────────────────────────────────────
  await button("Open Claude").click();
  await page.locator(".pv-composer").first().waitFor();
  check((await status()) === "Waiting for you", "opening the panel isn't asking");
  await place("corner", "the assistant's panel open");
  await shot("08-assistant");
  await menuOf(page.locator('[role="treeitem"]').filter({ hasText: "README.md" }).first());
  await choose("Ask Claude about this file");
  await card.locator('[aria-live][data-state="done"]').waitFor();
  check(turns.length === 0, "a file asked about: ticked, and nothing was sent", turns);
  await page.keyboard.press("Control+J");
  await page.locator(".pv-bpanel").waitFor();
  const box = await place("corner", "the bottom panel open too");
  check(!over(box, await page.locator(".pv-bpanel").boundingBox()), "the card stands above the bottom panel");
  await shot("09-bottom-panel");
  await page.setViewportSize({ width: 1440, height: 520 });
  await place(["window", "beside"], "a low window");
  await shot("10-low-window");
  await page.setViewportSize({ width: 420, height: 800 });
  await place(["window", "beside"], "420 px");
  await shot("11-narrow");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.keyboard.press("Control+J");

  // a message grown to many lines, at the desktop's least window
  const long = Array.from({ length: 30 }, (_, i) => `line ${i} of a long message`).join("\n");
  const write = async (text: string) => page.locator("[data-ai-box]").first().fill(text);
  await pv(`s.setPanel("diagram", false)`);
  await page.setViewportSize({ width: 1000, height: 640 });
  await page.waitForTimeout(400);
  // (so small a window folds the sidebar: brought out again)
  await page.evaluate(() => (window as any).__pvAgent.getState().setOpen(true));
  await page.locator("[data-message-box]").first().waitFor();
  await place(["window", "beside"], "1000 × 640");
  await write(long);
  await place("beside", "1000 × 640, a long message");
  const kept = await card.boundingBox();
  await write("short");
  await page.waitForTimeout(400);
  check(JSON.stringify(await card.boundingBox()) === JSON.stringify(kept), "…and it stays there when the message gets short");
  await write(long);
  await page.evaluate(() => document.documentElement.style.setProperty("--pv-text-scale", "1.32"));
  await place("beside", "1000 × 640, a long message, Extra large text");
  await shot("11a-long-message");
  await page.evaluate(() => document.documentElement.style.setProperty("--pv-text-scale", "1.1"));
  await write("");
  await page.setViewportSize({ width: 1440, height: 900 });
  await button(/^Next/).click();

  // ── 5, 6 and the end ─────────────────────────────────────────────────────────────────────────
  await button("Open Contracts").click();
  await card.locator('[aria-live][data-state="done"]').waitFor();
  check((await pv("return s.pluginSpace.view")) === "contracts", "Open Contracts is the step itself");
  await shot("12-contracts");
  await button(/^Next/).click();
  await button("Open Flows").click();
  await card.locator('[aria-live][data-state="done"]').waitFor();
  check(await button("Finish").isVisible(), "the last one says Finish");
  await button("Finish").click();
  const end = await card.innerText();
  check(end.includes("That's the tour.") && end.includes("5 of 6 done") && end.includes("5 done · 1 skipped") && end.includes("Git in the activity bar, the Terminal and Debug in the bottom panel (Ctrl+J), every command in the Command Palette (Ctrl+Shift+P)."), "the end says how it went, and where more is", end);
  check(same(await menuOf(card.locator("h2")), "Show all steps", "Hide the tour", "Start over", "Close", "End the tour"), "the end's menu");
  await closeMenu();
  await shot("13-finish");
  await button("Close").click();
  check(!(await card.count()) && !(await chip.count()) && (await record()).state === "done", "Close: nothing left on screen");
  await page.getByRole("tab", { name: /^Explorer/ }).click();

  // ── fold, the chip, ✕, start over ────────────────────────────────────────────────────────────
  await help();
  check((await card.getAttribute("data-face")) === "list" && (await focused()) === "Finish", "opened again with nothing left: the list, with its Finish", await focused());
  await button("Finish").click();
  check((await title()) === "That's the tour.", "…which leads to the end");
  await button("All steps").click();
  await row("preview").click();
  check(same(await menuOf(card.locator("h2")), "Show all steps", "Open the Live preview", "Finish", "Don't skip this step", "Hide the tour", "Start over", "End the tour") , "a skipped step opened again offers Finish too");
  await closeMenu();
  check(await button("Finish").isVisible(), "…as a button");
  await button("All steps").click();
  await menuOf(row("flows"));
  await choose("Mark as not done");
  check(!(await button("Finish").count()), "one left to do: no Finish");
  await menuOf(row("flows"));
  await choose("Skip this step");
  check(await button("Finish").isVisible(), "the last one skipped in the list: Finish");
  await shot("13a-list-finish");
  await menuOf(card.locator("header"), "mouse", { x: 200, y: 10 });
  await choose("Start over");
  check((await title()) === "Go to anything" && (await chip.innerText()).includes("0/6") && (await focused()) === "Go to File…", "Start over", await focused());
  await menuOf(card.locator("h2"));
  await choose("Skip this step");
  check((await title()) === "Draw a part of the project" && (await focused()) === "Add elements…", "Skip this step, from the menu", await focused());
  const file = page.locator('[role="treeitem"]').filter({ hasText: "package.json" }).first();
  await file.click();
  await button("Add elements…").focus();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
  check(!(await card.count()) && (await chip.getAttribute("aria-expanded")) === "false", "Esc in the card folds it");
  check(!(await inCard()) && (await page.evaluate(() => document.activeElement !== document.body)), "…and gives the keyboard back", await focused());
  check(same(await menuOf(chip), "Show the tour", "Skip this step", "End the tour"), "the chip's menu");
  await shot("14-chip-menu");
  await closeMenu();
  check(same(await menuOf(chip, "keyboard"), "Show the tour", "Skip this step", "End the tour"), "the chip's menu from the keyboard (⇧F10)");
  await closeMenu();
  await chip.click();
  check((await title()) === "Draw a part of the project" && (await focused()) === "Add elements…", "the chip brings back the same step, with the keyboard on it", await focused());
  await button("End the tour").click();
  check(!(await card.count()) && !(await chip.count()), "✕: the card and the chip go");
  await help();
  check((await title()) === "Draw a part of the project" && (await record()).skipped.includes("find"), "Help brings back the same step and progress");

  // ── a dialog covers it ───────────────────────────────────────────────────────────────────────
  await palette("Git: Commit…");
  const dialog = page.getByRole("dialog").first();
  await dialog.waitFor();
  await page.waitForTimeout(500);
  const c = (await card.boundingBox())!;
  check(await page.evaluate(([x, y]) => !document.elementFromPoint(x!, y!)?.closest("[data-intro]"), [c.x + c.width / 2, c.y + c.height / 2]), "a dialog covers the card");
  await dialog.getByRole("heading").first().click({ button: "right" });
  await page.waitForTimeout(400);
  check(!(await page.getByRole("menuitem", { name: "End the tour" }).count()), "a right-click in the dialog isn't the card's");
  await shot("15-dialog");
  for (let i = 0; i < 3 && (await dialog.isVisible()); i++) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
  }

  // ── dock mode ────────────────────────────────────────────────────────────────────────────────
  await pv(`s.setPanel("diagram", true)`);
  await palette("Claude: Dock Mode");
  await page.locator(".pv-lite textarea").first().focus();
  await page.waitForTimeout(600);
  await place("top", "dock mode with the diagram open");
  await shot("16-lite");
  await page.setViewportSize({ width: 1000, height: 640 });
  await write(long);
  await place("top", "dock mode, 1000 × 640, a long message");
  check(await button("Skip").isVisible() && (await page.evaluate(() => { const b = [...document.querySelectorAll("[data-intro] button")].at(-1)!.getBoundingClientRect(); return !!document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.closest("[data-intro]"); })), "…with its buttons in reach");
  await shot("16a-lite-long");
  await write("");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator("[data-ai-box]").first().focus();
  // (the message box keeps the palette's keys for itself: Esc leaves it)
  await page.keyboard.press("Escape");
  await palette("Claude: Dock Mode");
  await pv(`s.setPanel("diagram", false)`);

  // ── every assistant off ──────────────────────────────────────────────────────────────────────
  await tour({ face: "step", at: "ask", done: ["ask"], skipped: [] });
  const flip = async () => {
    await pv(`s.setSettingsOpen(true, "Plugins")`);
    const claude = page.getByRole("listitem", { name: "Claude", exact: true });
    await claude.waitFor();
    await claude.locator("label").last().click();
    await page.waitForTimeout(300);
    await pv(`s.setSettingsOpen(false)`);
    await claude.waitFor({ state: "hidden" });
  };
  await flip();
  const four = await card.innerText();
  check((await card.locator("button[data-intro-step]").count()) === 4 && four.includes("0 of 4 done") && (await card.locator("[aria-current=step]").count()) === 1 && !/Claude|Codex|Gemini/.test(four), "every assistant off: four steps, none of them named", four);
  await shot("17-no-assistant");
  await flip();
  check((await title()) === "Ask Claude about a piece of code" && (await status()) === "Done", "on again: its steps are back as they were");

  // ── a project without components ─────────────────────────────────────────────────────────────
  await tour({ face: "list", at: "preview", done: [], skipped: [] });
  await pv("window.__pvFull = s.snapshot; window.__pv.setState({ snapshot: { ...s.snapshot, nodes: Object.fromEntries(Object.entries(s.snapshot.nodes).filter(([, n]) => n.kind !== 'component')) } })");
  await page.waitForTimeout(300);
  check((await card.innerText()).includes("0 of 5 done") && (await chip.innerText()).includes("0/5") && (await row("flows").innerText()).startsWith("5"), "no components: the list, its numbers and the chip count five", await card.innerText());
  await row("flows").click();
  check(/step 5 of 5/i.test(await card.innerText()), "…and so does a step");
  await button("All steps").click();
  await row("preview").click();
  check(/not in this project/i.test(await card.innerText()) && same(await menuOf(card.locator("h2")), "Show all steps", "Skip to the next", "-Skip this step", "Hide the tour", "Start over", "End the tour"), "the one it hasn't got says so, and its menu goes on");
  await closeMenu();
  await shot("17a-no-components");
  await pv("window.__pv.setState({ snapshot: window.__pvFull })");

  // ── no project ───────────────────────────────────────────────────────────────────────────────
  await button("End the tour").click();
  await pv("window.__pvSnap = s.snapshot; window.__pvName = s.snapshotName; window.__pv.setState({ snapshot: undefined })");
  await page.locator("[data-no-project]").waitFor();
  await page.evaluate("import('/src/lib/intro.ts').then((m) => m.openIntro())");
  await card.waitFor();
  check((await card.getAttribute("data-face")) === "list" && (await card.innerText()).includes("Open a project to start: each step happens in your own code."), "no project open: the list, and what it needs");
  check((await menuOf(row("diagram")))[1] === "-Add elements…", "…a step's place is greyed in its menu");
  await closeMenu();
  await shot("18-no-project");
  await row("diagram").click();
  check((await button("Add elements…").isDisabled()) && (await button("Skip").isEnabled()), "…and on its own face");
  await button("End the tour").click();
  await pv("window.__pv.setState({ snapshot: window.__pvSnap, snapshotName: window.__pvName })");

  // ── the first start ──────────────────────────────────────────────────────────────────────────
  // a browser that isn't a test's, once per flag: with nothing stored, or with a version seen before
  await page.addInitScript(() => {
    const how = sessionStorage.getItem("pv-e2e-first");
    if (!how) return;
    Object.defineProperty(navigator, "webdriver", { get: () => false });
    if (how === "again") return;
    sessionStorage.setItem("pv-e2e-first", "again");
    localStorage.removeItem("pervidere.intro");
    if (how === "new") localStorage.removeItem("pervidere.lastSeenVersion");
  });
  const start = async (how: "new" | "known" | "again") => {
    await page.evaluate((h) => sessionStorage.setItem("pv-e2e-first", h), how);
    await page.reload();
    await ready();
  };
  const offer = page.locator("[data-intro-offer]");
  await start("known");
  check(!(await card.count()) && !(await chip.count()), "an app that ran before: not asked");
  await start("new");
  await offer.waitFor();
  const asked = await offer.innerText();
  check(asked.includes("New to Pervidere?") && asked.includes("Six things to try on this project") && !(await chip.count()), "the first start asks", asked);
  check(!(await inCard()), "…without taking the keyboard");
  check(same(await menuOf(offer.locator("h2")), "Start the tour", "Not now"), "its menu");
  await closeMenu();
  check(same(await menuOf(offer, "keyboard"), "Start the tour", "Not now"), "its menu from the keyboard (⇧F10)");
  await closeMenu();
  await shot("19-offer");
  await start("again");
  check(!(await card.count()) && (await record()).offered, "unanswered, it isn't asked again");
  await start("new");
  await offer.getByRole("button", { name: "Not now" }).click();
  check(!(await card.count()) && !(await chip.count()) && (await record()).state === "idle", "Not now: nothing left");
  await start("new");
  await offer.getByRole("button", { name: "Start the tour" }).click();
  check((await title()) === "Go to anything" && (await focused()) === "Go to File…", "Start the tour: the first step", await focused());

  // ── Welcome's row ────────────────────────────────────────────────────────────────────────────
  await tour({ state: "ended", open: false, done: ["find", "diagram"] });
  await palette("Help: Welcome");
  const intro = page.locator(".pv-welcome").getByRole("button", { name: /^Tour of Pervidere/ });
  await intro.waitFor();
  check((await intro.innerText()).includes("2 of 6 done"), "Welcome's row says how far", await intro.innerText());
  check(same(await menuOf(intro), "Open the tour"), "its menu");
  await closeMenu();
  await intro.click();
  check(await card.isVisible(), "a click opens the tour");
  await shot("20-welcome");
  check(turns.length === 0, "nothing was sent to an assistant all through", turns);
  check(errors.length === 0, "no page errors", errors);
} catch (e) {
  failed++;
  console.error(`✖ stopped: ${(e as Error).message}`);
  await shot("failed");
} finally {
  await browser.close();
  pageServer.close();
}
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
