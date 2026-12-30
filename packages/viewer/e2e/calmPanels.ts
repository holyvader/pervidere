/**
 * The Diagram, the Live preview, the two trees and Details at the panels' default widths (contracts
 * LOOK-R21 – LOOK-R23): no tool is cut off, the trees have their tools in one order, Details start
 * short and remember what was opened. Sets itself up on packages/fixtures/next-app, its dev server on 5397.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/calmPanels.ts [outDir]
 */
import { chromium, type Locator } from "playwright-core";
import { execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fixtureLogin, signIn } from "./session.ts";
const repo = resolve(import.meta.dir, "../../.."), port = 5397, url = `http://localhost:${port}/`, out = process.argv[2];
if (out) mkdirSync(out, { recursive: true });
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-calm-"))), proj = join(tmp, "next-app"), snaps = join(tmp, "s");
cpSync(join(repo, "packages/fixtures/next-app"), proj, { recursive: true });
const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
for (const a of [["init", "-q"], ["add", "-A"], ["commit", "-qm", "i"]]) execFileSync("git", a, { cwd: proj, env });
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), proj, "--no-merge", "--out", snaps], { cwd: repo, stdio: "ignore" });
const server = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env: { ...process.env, PERVIDERE_SNAPSHOTS: snaps, PERVIDERE_FAKE_AGENT: "1" }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
process.on("exit", () => { try { process.kill(-server.pid!, "SIGTERM"); } catch { /* gone */ } rmSync(tmp, { recursive: true, force: true }); });
await signIn(server, proj);
const b = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page = await b.newPage({ viewport: { width: 1440, height: 900 }, httpCredentials: fixtureLogin(url) });
page.setDefaultTimeout(8000);
await page.addInitScript(() => localStorage.getItem("pervidere.agentOpen") ?? localStorage.setItem("pervidere.agentOpen", "false"));
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
let failures = 0;
const check = (ok: boolean, what: string) => (ok ? console.log(`✓ ${what}`) : (failures++, console.error(`✖ ${what}`)));
const shot = (name: string) => out && page.screenshot({ path: join(out, `${name}.png`) });
const menuOf = async (at: Locator) => {
  await at.click({ button: "right" });
  await page.getByRole("menu").first().waitFor();
  const items = (await page.getByRole("menuitem").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector('[role="menu"]'));
  return items;
};
/** The buttons of a bar that aren't wholly inside it. */
const cut = (bar: Locator) =>
  bar.evaluate((el) => {
    if (el.scrollWidth > el.clientWidth + 1) return [`${el.scrollWidth} px in ${el.clientWidth}`];
    const box = el.getBoundingClientRect();
    return [...el.querySelectorAll("button")].filter((x) => x.getClientRects().length).flatMap((x) => { const r = x.getBoundingClientRect(); return r.left < box.left - 0.5 || r.right > box.right + 0.5 ? [x.getAttribute("aria-label") ?? x.innerText] : []; });
  });
const names = (bar: Locator) => bar.getByRole("button").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")!.replace(/ \(.*/, "")));
const act = (code: string) => page.evaluate((c) => new Function("s", c)((window as any).__pv.getState()), code);
const section = (title: string) => page.getByRole("button", { name: new RegExp(`^${title}\\b`) });
const ready = () => page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 30000 });

try {
  await page.goto(url);
  await ready();
  const open = () => page.evaluate(() => {
    const s = (window as any).__pv.getState();
    const n = (Object.values(s.snapshot.nodes) as any[]).filter((x) => x.kind === "component" && x.renderTree?.length && x.hooksUsed?.length && x.props?.length)[0];
    (window as any).__pvCode.openCode({ file: n.filePath, line: n.loc.line });
    s.setDetailsOpen(true);
    s.select(undefined);
    s.inspect(n.id);
    return n.name as string;
  });
  const name = await open();
  const editor = page.locator(".pv-workbench__editor");

  // ── LOOK-R21: the trees ──
  await act("s.setFileView('tree')");
  const render = page.getByRole("toolbar", { name: "Render tree tools" });
  await render.waitFor();
  check((await names(render)).join() === "Locate the element shown,Filter,Expand all,Collapse all", `LOOK-R21 the Render tree's tools (${await names(render)})`);
  await act("s.setFileView('calls')");
  const calls = page.getByRole("toolbar", { name: "Call tree tools" });
  await calls.waitFor();
  const callNames = (await names(calls)).filter((n) => /^(Filter|Expand all|Collapse all)$/.test(n));
  check(callNames.join() === "Filter,Expand all,Collapse all", `LOOK-R21 the Call tree has them in the same order (${callNames})`);
  await calls.getByRole("button", { name: /^Filter/ }).click();
  // (typing goes there: an Escape before it has the focus is the window's, which clears the selection)
  const typing = await page.waitForFunction(() => document.activeElement?.matches(".pv-workbench__editor input"), null, { timeout: 5000 }).then(() => true, () => false);
  check(typing, "LOOK-R21 Filter opens the Call tree's filter, ready to type in");
  await page.keyboard.press("Escape");

  // ── LOOK-R23: Details ──
  const showIn = page.getByRole("button", { name: "Show in", exact: true });
  await showIn.click();
  const views = (await page.getByRole("menuitem").allInnerTexts()).map((x) => x.trim());
  check(views.join() === "Code,Render tree,Diagram,Project tree", `LOOK-R23 Show in is one icon: its menu has the other views (${views})`);
  await shot("show-in");
  await page.getByRole("menuitem", { name: "Render tree" }).click();
  await render.waitFor();
  check(true, "LOOK-R23 …and a click there opens the element in that view");
  check((await section("Props").getAttribute("aria-expanded")) === "true", "LOOK-R23 Props start open");
  const hooks = section("Hooks");
  check((await hooks.getAttribute("aria-expanded")) === "false" && /use/.test(await hooks.locator("[data-section-summary]").innerText()), "LOOK-R23 Hooks start as one line that names them");
  await hooks.click();
  check((await hooks.locator("[data-section-summary]").count()) === 0, "…open, the line is only the title");
  const file = page.locator("button.pv-dcrumbs__file");
  const fileMenu = await menuOf(file);
  check(fileMenu[0] === "Show the file's details" && fileMenu.some((x) => x.startsWith("Copy")), `the path's file has a menu (${fileMenu.join(" · ")})`);
  await shot("details");
  await file.click();
  check((await page.locator("button.pv-dcrumbs__file").count()) === 0 && (await page.locator(".pv-dcrumbs__file").innerText()).length > 0, "LOOK-R23 the path's file opens the file's own details");
  await page.reload();
  await ready();
  check((await open()) === name, "(the same element after a reload)");
  await section("Hooks").waitFor();
  check((await section("Hooks").getAttribute("aria-expanded")) === "true", "LOOK-R23 an opened section stays open after a reload");

  // ── LOOK-R22: the Diagram and the Live preview at 440 px ──
  await page.setViewportSize({ width: 2000, height: 900 });
  await page.waitForTimeout(300);
  await act("s.setPanelWidth(440); s.setPanel('diagram', true)");
  const diagram = page.locator('[data-panel="diagram"]');
  const strip = diagram.locator(".pv-rtree__tabs");
  await strip.getByRole("button", { name: /^Relations/ }).waitFor();
  await page.waitForTimeout(400);
  const width = Math.round((await diagram.boundingBox())!.width);
  check(Math.abs(width - 440) <= 1, `(the Diagram is ${width} px wide)`);
  check((await cut(strip)).length === 0, `LOOK-R22 the Diagram's bar shows every tool (cut off: ${await cut(strip)})`);
  check((await cut(diagram.locator(".pv-rtree__tools"))).length === 0, `LOOK-R22 …without scrolling ${await cut(diagram.locator(".pv-rtree__tools"))}`);
  await act("s.toggleGroup('imports')");
  check((await strip.getByRole("button", { name: "Relations: 7 of 8 shown" }).innerText()).includes("7/8") && (await cut(diagram.locator(".pv-rtree__tools"))).length === 0, "LOOK-R22 …nor with a relation off, whose count the button shows");
  await act("s.toggleGroup('imports')");
  await act("s.setPanelWidth(320)");
  await page.waitForTimeout(300);
  check((await cut(strip)).length === 0 && (await cut(diagram.locator(".pv-rtree__tools"))).length === 0, `LOOK-R22 the narrowest Diagram has every tool as an icon (cut off: ${await cut(strip)} ${await cut(diagram.locator(".pv-rtree__tools"))})`);
  await shot("diagram-320");
  await act("s.setPanelWidth(440)");
  const zoom = diagram.getByRole("toolbar", { name: "Zoom" });
  const at = await zoom.boundingBox(), pane = (await diagram.locator(".react-flow").boundingBox())!;
  check(!!at && at.x - pane.x < 20 && pane.y + pane.height - at.y - at.height < 20, "LOOK-R22 zoom and the minimap's switch are in the diagram's bottom left corner");
  const zoomItems = await menuOf(zoom.getByRole("button", { name: "Zoom in" }));
  check(["Zoom in", "Zoom out", "Zoom to 100%", "Fit everything"].every((x) => zoomItems.includes(x)), `the zoom box has a menu (${zoomItems.join(" · ")})`);
  await shot("diagram");
  await act("s.setPanel('diagram', false); s.setPanel('preview', true)");
  const tools = page.getByRole("toolbar", { name: "Live preview tools" });
  await tools.waitFor();
  for (const [size, i] of [["the screen", 0], ["a phone", 1], ["a free size", 2]] as const) {
    await page.locator('[aria-label="Frame size"] [role=radio]').nth(i).click();
    await page.waitForTimeout(200);
    check((await cut(tools)).length === 0, `LOOK-R22 the Live preview shows every tool with ${size} (cut off: ${await cut(tools)})`);
  }
  check((await cut(page.locator('[data-panel="preview"] .pv-preview__bar'))).length === 0, "LOOK-R22 …and its address row every button");
  await shot("preview");
  await act("s.setPanelWidth(320)");
  await page.waitForTimeout(300);
  check((await cut(tools)).length === 0, `LOOK-R22 the narrowest Live preview too (cut off: ${await cut(tools)})`);
  await shot("preview-320");
  const outline = tools.getByRole("button", { name: /^Outline/ });
  await outline.click();
  await page.getByRole("menuitem", { name: "All components" }).click();
  await outline.locator("xpath=self::*[contains(@aria-label, 'All components')]").waitFor();
  check((await menuOf(outline)).join() === "Changed components,All components ✓,None", "Outline ▾ keeps the choice, and its right-click has the same");
  check((await menuOf(tools.getByRole("button", { name: /^Inspect/ }))).includes("Reload"), "the tools' row has the Live preview's menu");

  // Files: a changed and a new file in their colours with their letter, no counts; what's inside files can be hidden (LOOK-R27, IDE-170)
  writeFileSync(join(proj, "lib/format.ts"), readFileSync(join(proj, "lib/format.ts"), "utf8") + "\n// more\n");
  writeFileSync(join(proj, "lib/fresh.ts"), "export const fresh = () => 1;\n");
  await act("s.setPanel('preview', false)");
  const files = page.locator('[data-xsection="files"]');
  if (!(await files.isVisible())) await page.locator("[data-activity-bar]").getByRole("tab", { name: /^Explorer/ }).click();
  const fileRow = (name: string) => files.locator(".pv-tree__row", { has: page.locator(".pv-tree__name", { hasText: new RegExp(`^${name.replace(".", "\\.")}$`) }) }).first();
  if (!(await fileRow("format.ts").isVisible().catch(() => false))) await fileRow("lib").click();
  const letter = (name: string) => fileRow(name).locator(".pv-tree__change");
  await letter("fresh.ts").waitFor({ timeout: 12000 });
  await letter("format.ts").waitFor({ timeout: 4000 });
  const look = async (name: string) => [await letter(name).innerText(), await fileRow(name).locator(".pv-tree__name").evaluate((e) => getComputedStyle(e).color), await letter(name).evaluate((e) => getComputedStyle(e).color)];
  const changed = await look("format.ts"), added = await look("fresh.ts");
  check(changed[0] === "M" && added[0] === "A" && changed[1] === changed[2] && added[1] === added[2] && changed[1] !== added[1], `LOOK-R27 an uncommitted file's name has its change's colour (${changed} / ${added})`);
  check((await fileRow("lib").locator('[data-change="dir"]').count()) === 1, "LOOK-R27 its folder has a dot");
  check((await fileRow("format.ts").getAttribute("aria-expanded")) !== null && (await files.locator(".pv-tree__note").count()) === 0, "a file opens, and no row ends with a count");
  if (out) await page.screenshot({ path: join(out, "files.png") });
  await fileRow("format.ts").click({ button: "right" });
  await page.keyboard.press("Escape");
  await files.locator(".pv-xsection__head").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Hide what's inside files" }).click();
  check((await fileRow("format.ts").getAttribute("aria-expanded")) === null, "IDE-170 off: a file has no arrow and nothing under it");
  await page.keyboard.press("ControlOrMeta+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("textbox").first().fill("inside files");
  const sw = settings.getByRole("checkbox", { name: "Show what's inside files" });
  check(!(await sw.isChecked()), "IDE-170 Settings has the same switch");
  await settings.getByText("Show what's inside files").click();
  if (out) await page.screenshot({ path: join(out, "settings.png") });
  await page.keyboard.press("Escape");
} catch (e) {
  failures++;
  console.error(`✖ crashed: ${(e as Error).stack ?? e}`);
  await shot("crash");
}
check(errors.length === 0, `no page errors ${errors.join(" | ").slice(0, 300)}`);
await b.close();
process.exit(failures ? 1 : 0);
