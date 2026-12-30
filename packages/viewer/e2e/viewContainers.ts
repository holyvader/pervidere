/**
 * View containers end to end (Bart 2026-12-21, R1 / R2 / R5 / R6): the right sidebar split with its
 * sash (remembered over a reload), moving views (menu and drag), the folded sidebar's icon rail, every
 * new place's right-click menu, and Back in the Code view showing the previous file's details again.
 * Starts its own dev server on the next-app fixture; VIEWER_URL + VIEWER_PASSWORD use a running one (e2e/session.ts).
 * Run: PW_CHROMIUM_PATH=… bun packages/viewer/e2e/viewContainers.ts [outDir]
 */
import { chromium, type Locator } from "playwright-core";
import { fixtureLogin, openViewer, sessionFetch } from "./session.ts";

const url = await openViewer();
const outDir = process.argv[2];
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 2, httpCredentials: fixtureLogin(url) });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
let failed = 0;
const ok = (m: string) => console.log(`✔ ${m}`);
const fail = (m: string) => (console.error(`✖ ${m}`), failed++);
const check = (cond: boolean, m: string) => (cond ? ok(m) : fail(m));
const shot = async (name: string) => outDir && (await page.screenshot({ path: `${outDir}/${name}.png` }));

const list = (await (await sessionFetch(`${url}api/snapshots`)).json()) as { snapshots: { file: string; rootDir?: string; createdAt: string }[] };
const nextApp = list.snapshots.filter((x) => x.rootDir?.endsWith("next-app")).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
if (!nextApp) throw new Error("no next-app snapshot");
await page.addInitScript((file) => {
  if (!sessionStorage.getItem("vc-started")) {
    // a clean layout for this run (kept over the reload below)
    for (const k of Object.keys(localStorage)) if (k.startsWith("pervidere.")) localStorage.removeItem(k);
    // the Details in front: the assistant is on the right by default
    localStorage.setItem("pervidere.agentOpen", "false");
    sessionStorage.setItem("vc-started", "1");
  }
  localStorage.setItem("pervidere.scanMerge", "false");
  if (!localStorage.getItem("pervidere.lastSnapshot")) localStorage.setItem("pervidere.lastSnapshot", JSON.stringify(file));
}, nextApp.file);
await page.goto(url);
await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 20000 });
await page.getByRole("tab", { name: /^Explorer/ }).waitFor();
await page.waitForTimeout(1500);

const menu = page.locator("[role=menu]").last();
async function expectMenu(what: string, target: Locator, items: string[]) {
  if (await menu.isVisible()) await page.keyboard.press("Escape");
  try {
    await target.first().click({ button: "right", timeout: 5000 });
    await menu.waitFor({ state: "visible", timeout: 3000 });
  } catch {
    return fail(`${what}: no menu`);
  }
  const text = (await menu.innerText()).replace(/\s+/g, " ");
  const missing = items.filter((i) => !text.includes(i));
  if (missing.length) fail(`${what}: menu lacks ${missing.join(", ")} (has: ${text.slice(0, 200)})`);
  else ok(`${what}: right-click menu`);
  await page.waitForTimeout(200);
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden", timeout: 2000 }).catch(() => {});
}
const right = page.locator('[data-container="right"]');
// the right sidebar's icon rail, in sight whether the sidebar is open or folded (IDE-113), and the title over its view
const sidebarTabs = page.locator("[data-rail]");
const titleOf = (view: string) => right.locator(`[data-view-title="${view}"]`).first();

// ── R1: Details and Claude are two views of the right sidebar, switched from its rail ─────────────
await sidebarTabs.waitFor({ timeout: 5000 });
check((await sidebarTabs.locator('[role=tab][data-view="details"]').getAttribute("aria-selected")) === "true", "R1 Details is the right sidebar's view, marked on its rail");
check((await right.getByRole("tab").count()) === 0 && (await titleOf("details").isVisible()), "IDE-113 the right sidebar has a title, no tabs");
await shot("r1-tabs");
await expectMenu("R1 the right sidebar's title", titleOf("details"), ["Details", "Claude", "Move to", "Minimize the sidebar"]);
// IDE-110: Details moved to the sidebar's bottom place: Claude on top, Details below, each with its own tabs
await page.evaluate(async () => {
  const m = await import(/* @vite-ignore */ "/src/lib/viewContainers.ts" as string);
  m.moveViewTo("details", "right-low");
  m.revealView("claude");
});
await page.locator('[data-split="right"]').waitFor({ timeout: 3000 });
check((await page.getByRole("complementary", { name: "Claude" }).isVisible()) && (await right.locator('[data-half="bottom"]').innerText()).length > 0, "R1 two places: Claude on top, Details below");
await shot("r1-split");
// the sash: drag it, its menu, the keyboard
const sash = page.getByRole("separator", { name: /Resize the two views/ });
const box = (await sash.boundingBox())!;
await page.mouse.move(box.x + box.width / 2, box.y + 2);
await page.mouse.down();
await page.mouse.move(box.x + box.width / 2, box.y - 150, { steps: 6 });
await page.mouse.up();
const sashAt = async () => Number(await page.getByRole("separator", { name: /Resize the two views/ }).getAttribute("aria-valuenow")) / 100;
const ratio = await sashAt();
check(ratio < 0.5, `R1 the sash drags (ratio ${ratio.toFixed(2)})`);
await expectMenu("R1 the sash", sash, ["Reset the heights", "Move Details to right top"]);
await expectMenu("R1 the bottom view's title", right.locator('[data-half="bottom"] [data-view-title="details"]').first(), ["Claude ✓", "Details ✓", "Move to"]);
// remembered over a reload
await page.reload();
await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 20000 });
await page.locator('[data-split="right"]').waitFor({ timeout: 5000 }).catch(() => {});
check(await page.locator('[data-split="right"]').isVisible(), "R1 the two places are remembered after a reload");
check(Math.abs((await sashAt()) - ratio) < 0.011, "R1 …with their heights");
await page.evaluate(async () => (await import(/* @vite-ignore */ "/src/lib/viewContainers.ts" as string)).moveViewTo("details", "right"));
check(!(await page.locator("[data-split]").isVisible()), "R1 Details back on top: one view again");

// ── R5: Move to ▸ from a tab's menu; drag a view to another container ────────────────────────────────
await page.evaluate(async () => (await import(/* @vite-ignore */ "/src/lib/viewContainers.ts" as string)).revealView("details"));
await titleOf("details").click({ button: "right" });
await menu.getByText("Move to", { exact: true }).hover();
await page.getByRole("menuitem", { name: "Bottom panel" }).click();
const bottomTab = page.locator('.pv-bpanel [role=tab][data-view="details"]');
await bottomTab.waitFor({ timeout: 3000 }).catch(() => {});
check((await bottomTab.getAttribute("aria-selected")) === "true", "R5 Move to ▸ Bottom panel: Details is the panel's tab, shown");
check((await sidebarTabs.locator('[data-view="details"]').count()) === 0, "R5 …and left the right sidebar");
await shot("r5-details-in-panel");
await expectMenu("R5 a moved view's panel tab", bottomTab, ["Details ✓", "Move to", "Reset all view locations", "Minimize the panel"]);
await expectMenu("R5 a built-in panel tab says it stays", page.locator(".pv-bpanel [role=tab]", { hasText: "Problems" }), ["Move to"]);
// drag: the Explorer's activity item onto the right edge's drop zone
const explorer = page.locator('[data-activity-bar] [data-view="project"]');
const from = (await explorer.boundingBox())!;
await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
await page.mouse.down();
await page.mouse.move(from.x + 30, from.y + 30, { steps: 4 });
const zone = page.locator('[data-dropzone="right"]');
await zone.waitFor({ timeout: 3000 }).catch(() => {});
check(await zone.isVisible(), "R5 dragging a view shows the drop zones");
const z = (await zone.boundingBox().catch(() => null)) ?? { x: 1500, y: 400, width: 100, height: 100 };
await page.mouse.move(z.x + z.width / 2, z.y + z.height / 2, { steps: 8 });
await shot("r5-drop-zones");
await page.mouse.up();
await page.waitForTimeout(300);
check((await sidebarTabs.locator('[data-view="project"]').count()) === 1, "R5 the Explorer dropped on the right sidebar is on its rail");
check(await right.locator(".pv-xsections").isVisible().catch(() => false), "R5 …and shows its tree there");
check((await page.locator('[data-activity-bar] [data-view="project"]').count()) === 0, "R5 …and its activity item left");
await shot("r5-explorer-right");
await expectMenu("R5 an activity item of a movable view", page.locator('[data-activity-bar] [data-view="search"]'), ["Move to", "Hide the side panel"]);
// Reset all view locations
await titleOf("project").click({ button: "right" });
await page.getByRole("menuitem", { name: "Reset all view locations" }).click();
await page.waitForTimeout(300);
check((await page.locator('[data-activity-bar] [data-view="project"]').count()) === 1 && (await sidebarTabs.locator('[data-view="details"]').count()) === 1 && (await sidebarTabs.locator('[data-view="project"]').count()) === 0, "R5 Reset all view locations: every view back home");

// ── R6: the folded right sidebar is an icon rail ─────────────────────────────────────────────────────
await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
await page.keyboard.press("Control+Alt+KeyB");
const rail = page.locator("[data-rail]");
await page.waitForTimeout(400);
const folded = async () => (await page.locator('[data-collapsed]:has(> * > [data-container="right"])').count()) === 1;
check((await rail.isVisible()) && (await folded()), "R6 ⌥⌘B folds the right sidebar, its icon rail stays");
const railIcons = await rail.locator("[role=tab]").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
check(railIcons.join(",") === "Show Details,Show Claude", `R6 one icon per view (${railIcons.join(", ")})`);
await shot("r6-rail");
await expectMenu("R6 a rail icon", rail.getByRole("tab", { name: "Show Claude" }), ["Show Details", "Show Claude", "Move to", "Hide the icon rail"]);
await rail.getByRole("tab", { name: "Show Claude" }).click();
await page.waitForTimeout(400);
check(await page.getByRole("complementary", { name: "Claude" }).isVisible(), "R6 a rail icon opens that view");
await sidebarTabs.locator('[data-view="details"]').click();
await titleOf("details").waitFor({ timeout: 3000 }).catch(() => {});
check((await titleOf("details").isVisible()) && !(await folded()), "IDE-113 the rail switches the open sidebar's view");
await sidebarTabs.locator('[data-view="details"]').click();
await page.waitForTimeout(400);
check((await folded()) && (await rail.isVisible()), "IDE-113 a click on the shown view's icon folds the sidebar, as the activity bar does");
await sidebarTabs.locator('[data-view="details"]').click();
await titleOf("details").waitFor({ timeout: 3000 }).catch(() => {});

// ── R2: Back in the Code view shows the previous file's details again ────────────────────────────────
await page.evaluate(async () => {
  const path = "/src/lib/codeEditor.ts";
  const ce = await import(path);
  const st = (window as any).__pv.getState();
  st.setFileView?.("code");
  ce.openCode({ file: "components/TodoItem.tsx", line: 1 });
  st.select(undefined);
  st.inspect("components/TodoItem.tsx#TodoItem");
});
await page.waitForTimeout(300);
// a relation from the details: another element's details and its file, in one go
await page.evaluate(async () => {
  const path = "/src/lib/codeEditor.ts";
  const ce = await import(path);
  const st = (window as any).__pv.getState();
  st.inspect("app/page.tsx#HomePage");
  ce.openCode({ file: "app/page.tsx", line: 1 });
});
await page.waitForTimeout(300);
const shown = () => page.evaluate(() => (window as any).__pv.getState().inspectedId ?? (window as any).__pv.getState().selectedId);
check((await shown()) === "app/page.tsx#HomePage", "R2 the details show HomePage after the jump");
await page.getByRole("button", { name: /^Back \(/ }).first().click();
await page.waitForTimeout(300);
check((await shown()) === "components/TodoItem.tsx#TodoItem", "R2 Back to TodoItem.tsx shows TodoItem's details again");
check(await right.getByText("TodoItem", { exact: true }).first().isVisible().catch(() => false), "R2 …in the Details panel");
await shot("r2-back-details");
await page.keyboard.press("ControlOrMeta+BracketRight").catch(() => {});

if (errors.length) fail(`page errors: ${errors.slice(0, 3).join(" | ")}`);
await browser.close();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
