/**
 * Dialogs in the browser: Settings is dragged wider and taller, keeps its size and gets it back
 * (LOOK-R48); the theme editor's buttons stay in view whatever is scrolled and however small it is
 * (LOOK-R47), and leaving it with changes asks (IDE-208).
 *
 *   bun packages/viewer/e2e/dialogs.ts        SHOTS=<folder> keeps pictures
 */
import { join } from "node:path";
import { chromium } from "playwright-core";
import { fixtureLogin, openViewer } from "./session.ts";

const url = await openViewer();
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? "/opt/pw-browsers/chromium" });
const problems: string[] = [];
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "✓" : "✗"} ${what}`);
  if (!ok) problems.push(what);
};
type Win = { __pv: { getState(): { snapshot?: unknown; setSettingsOpen(open: boolean, section?: string): void } } };

async function run(mode: "dark" | "light") {
  const page = await browser.newPage({ viewport: { width: 1440, height: 860 }, deviceScaleFactor: process.env.SHOTS ? 2 : 1, httpCredentials: fixtureLogin(url) });
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (e) => check(false, `${mode}: no page error (${e.message})`));
  await page.addInitScript((theme) => localStorage.getItem("pervidere.theme") ?? localStorage.setItem("pervidere.theme", theme), mode === "dark" ? "midnight" : "snow");
  await page.goto(url);
  const ready = () => page.waitForFunction(() => !!(window as unknown as Win).__pv?.getState().snapshot, null, { timeout: 40_000 });
  await ready();
  const shot = async (name: string) => { if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, `${name}-${mode}.png`) }); };
  const dialog = page.getByRole("dialog", { name: "Settings" });
  const ask = page.getByRole("dialog", { name: "Save changes to this theme?" });
  const settle = () => page.waitForTimeout(350);
  const size = async () => { await settle(); const b = (await dialog.boundingBox())!; return { x: Math.round(b.x), w: Math.round(b.width), h: Math.round(b.height) }; };
  const near = (a: number, b: number) => Math.abs(a - b) <= 2;
  const drag = async (edge: string, dx: number, dy: number) => {
    const b = (await dialog.locator(`.pv-dialog-edge[data-edge="${edge}"]`).boundingBox())!;
    // (a corner's middle is on its diagonal)
    const [x, y] = [edge === "bottom-left" ? b.x + 4 : edge === "bottom-right" ? b.x + b.width - 4 : b.x + b.width / 2, edge.startsWith("bottom") ? b.y + b.height - 4 : b.y + b.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx / 2, y + dy / 2);
    await page.mouse.move(x + dx, y + dy);
    if (edge === "right" && dx > 0) await shot("wide");
    await page.mouse.up();
  };

  await page.keyboard.press("Control+,");
  const was = await size();
  await drag("right", 120, 0);
  let now = await size();
  check(near(now.w, was.w + 240) && now.h === was.h && near(now.x, was.x - 120), `LOOK-R48 ${mode}: the right edge follows the pointer, the dialog stays in the middle (${was.w} → ${now.w})`);
  await drag("bottom", 0, 80);
  now = await size();
  check(near(now.h, was.h + 80), `LOOK-R48 ${mode}: the bottom edge changes the height (${was.h} → ${now.h})`);
  await drag("bottom", 0, 900);
  now = await size();
  check(now.h <= 860 - 80, `LOOK-R48 ${mode}: never past the window (${now.h})`);
  await drag("bottom-left", 60, -200);
  const kept = await size();
  check(near(kept.w, was.w + 120) && near(kept.h, now.h - 200), `LOOK-R48 ${mode}: a corner changes both (${kept.w} × ${kept.h})`);
  await page.reload();
  await ready();
  await page.keyboard.press("Control+,");
  now = await size();
  check(now.w === kept.w && now.h === kept.h, `LOOK-R48 ${mode}: kept after a reload (${now.w} × ${now.h})`);
  const right = dialog.getByRole("separator", { name: /^Dialog width/ });
  await right.press("ArrowLeft");
  now = await size();
  check(near(now.w, kept.w - 24), `LOOK-R48 ${mode}: the arrow keys change it (${now.w})`);
  await right.press("Shift+F10");
  await page.getByRole("menuitem", { name: /^Reset the height/ }).click();
  now = await size();
  check(now.h === was.h, `LOOK-R48 ${mode}: its menu resets the height (${now.h})`);
  await right.dblclick();
  now = await size();
  check(now.w === was.w, `LOOK-R48 ${mode}: a double-click resets the width (${now.w})`);

  // the theme editor
  await dialog.getByRole("button", { name: /^New theme from/ }).click();
  const save = dialog.getByRole("button", { name: "Save", exact: true });
  const inView = async () => {
    await settle();
    const d = (await dialog.boundingBox())!;
    for (const name of ["Duplicate", "Export file", "Copy JSON", "Delete", "Cancel", "Save"]) {
      const b = await dialog.getByRole("button", { name, exact: true }).boundingBox();
      if (!b || b.y < d.y || b.y + b.height > d.y + d.height || b.x < d.x || b.x + b.width > d.x + d.width) return false;
    }
    return true;
  };
  const scroll = dialog.locator("[data-theme-scroll]");
  const top = await inView();
  await scroll.evaluate((e) => e.scrollTo(0, e.scrollHeight));
  const end = await inView();
  await scroll.evaluate((e) => e.scrollTo(0, 0));
  check(top && end, `LOOK-R47 ${mode}: the editor's buttons are in view at the top and at the end of its settings`);
  await drag("bottom-right", -120, -300);
  check(await inView(), `LOOK-R47 ${mode}: and in a small dialog`);
  await shot("small");
  await dialog.locator('.pv-dialog-edge[data-edge="bottom-right"]').dblclick({ position: { x: 24, y: 24 } });

  const text = dialog.getByRole("textbox", { name: "Text", exact: true });
  const first = await text.inputValue();
  const change = async (hex: string) => { await text.fill(hex); await text.press("Enter"); await settle(); };
  const stored = () => page.evaluate(() => (JSON.parse(localStorage.getItem("pervidere.customThemes") ?? "[]") as { colors: { text?: string } }[]).at(-1)!.colors.text);
  const shown = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--chakra-colors-fg").trim());
  const wasShown = await shown();
  await change("#ff8800");
  check((await shown()) !== wasShown && (await stored()) === first && (await dialog.getByText("Not saved").isVisible()), `IDE-208 ${mode}: a change shows at once and isn't stored`);
  await shot("bar");
  await dialog.getByRole("button", { name: "Editor", exact: true }).click();
  await ask.waitFor();
  await settle();
  await shot("ask");
  await ask.getByText(/haven’t saved/).click({ button: "right" });
  check((await page.getByRole("menuitem").allInnerTexts()).join() === "Save,Keep editing,Don’t save", `IDE-208 ${mode}: the question has a right-click menu`);
  await page.getByRole("menuitem", { name: "Keep editing" }).click();
  await ask.waitFor({ state: "hidden" });
  check((await text.inputValue()) === "#ff8800", `IDE-208 ${mode}: another section asks; Keep editing stays`);
  await page.keyboard.press("Escape");
  await ask.waitFor();
  check(await page.locator("[data-theme-scroll]").isVisible(), `IDE-208 ${mode}: closing Settings asks`);
  await page.keyboard.press("Escape");
  await ask.waitFor({ state: "hidden" });
  check(await save.isVisible(), `IDE-208 ${mode}: Escape on the question keeps editing`);
  await settle();
  await dialog.getByRole("textbox", { name: "Find a setting" }).fill("density");
  await ask.getByRole("button", { name: "Don’t save" }).click();
  await dialog.locator('[data-setting="density"]').waitFor();
  check((await shown()) === wasShown && (await stored()) === first, `IDE-208 ${mode}: a search asks; Don’t save puts the colours back and goes on to the search`);
  await dialog.getByRole("button", { name: /^Appearance/ }).click();
  await dialog.getByRole("button", { name: /^Edit / }).last().click();
  await change("#ff8800");
  await dialog.getByRole("button", { name: "Close" }).click();
  await ask.getByRole("button", { name: "Save", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  check((await stored()) === "#ff8800", `IDE-208 ${mode}: Save stores them and closes Settings`);
  await page.keyboard.press("Control+,");
  await dialog.getByRole("button", { name: /^Edit / }).last().click();
  await change("#00aa88");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  check((await stored()) === "#ff8800" && !(await ask.isVisible()), `IDE-208 ${mode}: Cancel drops them without a question`);
  await dialog.getByRole("button", { name: /^Edit / }).last().click();
  await dialog.getByRole("button", { name: "Editor", exact: true }).click();
  await dialog.locator('[data-setting="keymap"]').waitFor();
  check(!(await ask.isVisible()), `IDE-208 ${mode}: with nothing changed, nothing is asked`);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });

  // a form inside a dialog's body, in a small window
  await page.setViewportSize({ width: 1100, height: 520 });
  await page.keyboard.press("Control+Shift+P");
  await page.keyboard.type("backends");
  await page.locator(".pv-quickopen").getByText("Backends in Other Repositories").first().click();
  const backends = page.getByRole("dialog").last();
  await backends.getByRole("button", { name: /Add/ }).first().click();
  const bar = backends.locator("[data-dialog-actions]");
  const body = backends.locator(".chakra-dialog__body");
  const flush = async () => {
    await settle();
    const [d, b] = [(await backends.boundingBox())!, (await bar.boundingBox())!];
    return Math.abs(d.y + d.height - b.y - b.height) <= 2;
  };
  await backends.getByText("contracts-app").waitFor(); // the folder's list is read
  const scrolls = await body.evaluate((e) => e.scrollHeight > e.clientHeight + 20);
  const start = await flush();
  await shot("form");
  await body.evaluate((e) => e.scrollTo(0, e.scrollHeight));
  check(scrolls && start && (await flush()), `LOOK-R47 ${mode}: a form's buttons stand at the dialog's bottom edge, scrolled or not`);
  await page.close();
}

for (const mode of ["dark", "light"] as const) await run(mode).catch((e) => check(false, `${mode}: ${String(e).slice(0, 600)}`));
await browser.close();
console.log(problems.length ? `${problems.length} problem(s)` : "All good");
process.exit(problems.length ? 1 : 0);
