/**
 * The app-wide UX review's fixes end to end (Bart 2026-12-21): the Terminal tab, preview tabs, the find
 * bar, ⌘P over every file, a maximized Diagram, the server gone, and each new place's right-click menu.
 * Starts shells: run it on a server of its own.
 * Starts its own dev server on the next-app fixture; VIEWER_URL + VIEWER_PASSWORD use a running one (e2e/session.ts).
 * Run: PW_CHROMIUM_PATH=… bun packages/viewer/e2e/uxReview.ts [outDir]
 */
import { chromium, type Locator } from "playwright-core";
import { fixtureLogin, openViewer, sessionFetch } from "./session.ts";

const url = await openViewer();
const outDir = process.argv[2];
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 2, httpCredentials: fixtureLogin(url) });
page.setDefaultTimeout(6000);
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
let failed = 0;
const check = (cond: boolean, m: string) => (cond ? console.log(`✔ ${m}`) : (console.error(`✖ ${m}`), failed++));
const shot = async (name: string) => outDir && (await page.screenshot({ path: `${outDir}/${name}.png` }));

const list = (await (await sessionFetch(`${url}api/snapshots`)).json()) as { snapshots: { file: string; rootDir?: string; createdAt: string }[] };
const nextApp = list.snapshots.filter((x) => x.rootDir?.endsWith("next-app")).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
if (!nextApp) throw new Error("no next-app snapshot");
await page.addInitScript((file) => {
  if (!sessionStorage.getItem("ux-started")) {
    for (const k of Object.keys(localStorage)) if (k.startsWith("pervidere.")) localStorage.removeItem(k);
    sessionStorage.setItem("ux-started", "1");
  }
  localStorage.setItem("pervidere.lastSnapshot", JSON.stringify(file));
}, nextApp.file);
const open = async () => {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 20000 });
  await page.getByRole("tab", { name: /^Explorer/ }).waitFor();
  await page.waitForTimeout(1500);
};
await open();

const menu = page.locator("[role=menu]").last();
async function expectMenu(what: string, open: () => Promise<unknown>, items: string[]) {
  await open();
  await menu.waitFor({ state: "visible", timeout: 3000 }).catch(() => {});
  const text = (await menu.isVisible()) ? (await menu.innerText()).replace(/\s+/g, " ") : "";
  const missing = items.filter((i) => !text.includes(i));
  check(!missing.length, `${what}: right-click menu${missing.length ? ` lacks ${missing.join(", ")} (has: ${text.slice(0, 200)})` : ""}`);
  await page.waitForTimeout(200);
  if (await menu.isVisible()) await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden", timeout: 2000 }).catch(() => {});
}
const right = (l: Locator) => () => l.first().click({ button: "right", timeout: 5000 }).catch((e: Error) => console.error(e.message.slice(0, 600)));

// ── The tree and the tabs: a click opens a file in the preview tab, a double-click keeps it ───────────
const tree = page.locator(".pv-filetree [role=tree]");
const row = (name: string) => tree.getByRole("treeitem").filter({ has: page.locator(".pv-tree__name", { hasText: new RegExp(`^${name.replace(".", "\\.")}$`) }) }).first();
const pick = async (query: string) => {
  await page.keyboard.press("Control+p");
  await page.waitForTimeout(300);
  await page.keyboard.type(query);
  await page.waitForTimeout(500);
};
await pick("package.json");
check((await page.locator("[role=option]").first().innerText()).includes("package.json"), "Go to File finds a file the diagram doesn't know");
await page.keyboard.press("Enter");
const tabs = page.locator(".pv-codev .pv-rtree__tab-open");
await tabs.filter({ hasText: "package.json" }).waitFor({ timeout: 8000 });
await row("tsconfig.json").click();
await tabs.filter({ hasText: "tsconfig.json" }).waitFor({ timeout: 8000 }).catch(() => {});
await row("next.config.ts").click({ timeout: 3000 }).catch(() => {});
await page.waitForTimeout(700);
const names = await tabs.allInnerTexts();
check(names.some((n) => n.includes("package.json")) && !names.some((n) => n.includes("tsconfig.json")) === (await row("next.config.ts").count()) > 0, `a click in the tree reuses the preview tab (${names.join(", ")})`);
const strip = page.getByRole("button", { name: /^Open tabs|All open tabs|tabs open/i });
if (await strip.count()) await expectMenu("the open tabs list", () => strip.first().click(), ["package.json"]);

// ── The find bar: counts, and its menu ───────────────────────────────────────────────────────────────
await tabs.filter({ hasText: "package.json" }).first().click();
await page.waitForTimeout(400);
await page.locator(".pv-codev .cm-content").first().click();
await page.keyboard.press("Control+f");
const bar = page.locator(".cm-panels .pv-edfind");
await bar.waitFor({ timeout: 3000 });
await page.keyboard.type("name");
await page.waitForTimeout(300);
check(/\d+ of \d+|\d+ results?/.test(await bar.innerText()), `the find bar counts the matches (${(await bar.innerText()).replace(/\s+/g, " ")})`);
await expectMenu("the find bar", right(bar.locator("button")), ["Next match", "Previous match", "Close"]);
await page.locator(".cm-panels .pv-edfind input, .cm-panels .pv-edfind__input").first().focus();
await page.keyboard.press("Escape");

// ── The Terminal ─────────────────────────────────────────────────────────────────────────────────────
const term = page.locator(".pv-term");
const screen = async () => (await term.locator(".xterm-rows > div").allInnerTexts()).join("\n");
const until = async (what: string, fits: (text: string) => boolean) => {
  for (let i = 0; i < 40; i++) {
    if (fits(await screen())) return check(true, what);
    await page.waitForTimeout(150);
  }
  check(false, `${what}: ${(await screen()).slice(-300)}`);
};
await page.keyboard.press("Control+Backquote");
await term.locator(".xterm-rows").waitFor({ timeout: 10000 });
await until("⌃` opens the Terminal with a shell", (t) => /[$#%>]\s*$/.test(t.trimEnd()));
await page.keyboard.type("echo $((40+2)); echo app/layout.tsx:3; pwd\n");
await until("what's typed runs in the project's folder", (t) => /^42/m.test(t) && /next-app\s*$/m.test(t));
await shot("terminal");
const link = async () => {
  const line = term.locator(".xterm-rows > div").filter({ hasText: /^app\/layout\.tsx:3/ }).first();
  const b = (await line.boundingBox())!;
  await page.mouse.move(b.x + 60, b.y + b.height / 2);
  await page.waitForTimeout(250);
  await page.mouse.move(b.x + 30, b.y + b.height / 2);
  await page.waitForTimeout(250);
  return { x: b.x + 30, y: b.y + b.height / 2 };
};
const at = await link();
await expectMenu("a file link in the terminal", () => page.mouse.click(at.x, at.y, { button: "right" }), ["Open at line", "Copy path:line", "Paste", "New terminal", "Clear", "Close terminal"]);
await page.locator(".pv-term__box").first().hover({ position: { x: 300, y: 5 } });
await expectMenu("the terminal, from the keyboard", async () => (await term.locator("textarea").first().focus(), page.keyboard.press("Shift+F10")), ["Copy", "Paste", "Copy folder path"]);
await expectMenu("a terminal's tab", right(term.locator("[data-terminal]")), ["New terminal", "Close terminal", "Close other terminals"]);
await expectMenu("the strip beside the tabs", () => term.locator(".pv-term__bar").click({ button: "right", position: { x: 500, y: 12 } }), ["New terminal", "Minimize the panel"]);
const again = await link();
await page.mouse.click(again.x, again.y);
await tabs.filter({ hasText: "layout.tsx" }).first().waitFor({ timeout: 6000 }).catch(() => {});
await page.waitForTimeout(800);
check((await tabs.allInnerTexts()).some((t) => t.includes("layout.tsx")) && (await page.evaluate(() => !!document.activeElement?.closest(".cm-editor"))), "a file link opens in Code, with the keyboard there");
// a second one, and one with a program running asks before it closes
await page.keyboard.press("Control+Backquote");
await page.waitForTimeout(300);
await page.keyboard.type("sleep 60\n");
await page.waitForTimeout(500);
await page.keyboard.press("Control+Shift+Backquote");
await page.waitForFunction(() => document.querySelectorAll("[data-terminal]").length === 2, null, { timeout: 5000 }).catch((e: Error) => console.error(e.message.slice(0, 600)));
check((await term.locator("[data-terminal]").count()) === 2, "⌃⇧` opens another terminal");
await term.locator("[data-terminal] button").first().click({ force: true });
await term.getByRole("alertdialog").waitFor({ timeout: 4000 }).catch(() => {});
check((await term.getByRole("alertdialog").innerText().catch(() => "")).includes("sleep is running"), "closing one with a program running asks first");
await term.getByRole("button", { name: /^End sleep/ }).click();
await page.waitForFunction(() => document.querySelectorAll("[data-terminal]").length === 1, null, { timeout: 5000 }).catch((e: Error) => console.error(e.message.slice(0, 600)));
check((await term.locator("[data-terminal]").count()) === 1, "ended and closed");
await page.waitForTimeout(400);
await page.keyboard.type("echo still-here\n");
await until("the one left has the keyboard", (t) => /^still-here/m.test(t));
await page.keyboard.press("Control+Backquote");
await term.waitFor({ state: "hidden", timeout: 3000 }).catch(() => {});
check(!(await term.isVisible()), "⌃` in the terminal hides it");
await page.waitForFunction(() => !!document.activeElement?.closest(".pv-codev__cm")).catch(() => {});
check(await page.evaluate(() => !!document.activeElement?.closest(".pv-codev__cm")), "hiding the terminal returns the keyboard to the editor");
await open();
await page.keyboard.press("Control+Backquote");
await until("a reload keeps the shell and what it printed", (t) => /^still-here/m.test(t));
await page.waitForTimeout(300);
await page.keyboard.type("exit\n");
await term.waitFor({ state: "hidden", timeout: 5000 }).catch((e: Error) => console.error(e.message.slice(0, 600)));
check(!(await term.isVisible()), "exit in the last one closes the panel");
await page.waitForFunction(() => !!document.activeElement?.closest(".pv-codev__cm")).catch(() => {});
check(await page.evaluate(() => !!document.activeElement?.closest(".pv-codev__cm")), "exit returns the keyboard to the editor");
await expectMenu("a folder in the tree", right(row("app")), ["Open in Terminal"]);

// ── The Diagram maximized and back ───────────────────────────────────────────────────────────────────
const dockWidth = () => page.evaluate(() => document.querySelector(".react-flow")?.getBoundingClientRect().width ?? 0);
await page.evaluate(() => (window as any).__pv.getState().setPanel("diagram", true));
await page.locator(".react-flow").waitFor();
const before = await dockWidth();
await page.getByRole("button", { name: /^Maximize/ }).first().click();
await page.waitForTimeout(500);
check((await dockWidth()) > before + 200, "Maximize gives the Diagram the editor's place");
await page.getByRole("button", { name: /^Restore/ }).first().click();
await page.waitForTimeout(500);
check(Math.abs((await dockWidth()) - before) < 40, "Restore brings the editor back");

// ── The server gone, and back ────────────────────────────────────────────────────────────────────────
await page.route(() => true, (r) => r.abort());
const down = page.locator(".pv-serverdown");
await down.waitFor({ timeout: 25000 }).catch(() => {});
check(await down.isVisible(), "the server gone: said in words, the project still on screen");
await expectMenu("the notice", right(down), ["Try again", "Hide"]);
await down.getByRole("button", { name: "Hide" }).click();
const noServer = page.locator("[data-server-down]");
check(!(await down.isVisible()) && (await noServer.isVisible()), "Hide puts the notice into the status bar");
await expectMenu("the status bar's No server", right(noServer), ["Try again", "Show the notice"]);
await noServer.click();
check(await down.isVisible(), "a press on it brings the notice back");
await page.unrouteAll();
await down.getByRole("button", { name: "Try now" }).click().catch(() => {});
await down.waitFor({ state: "hidden", timeout: 15000 }).catch(() => {});
check(!(await down.isVisible()), "it goes away once the server answers");

check(!errors.length, `no page errors${errors.length ? `: ${errors.join(" | ").slice(0, 300)}` : ""}`);
await browser.close();
console.log(failed ? `${failed} failed` : "All UX review checks passed");
process.exit(failed ? 1 : 0);
