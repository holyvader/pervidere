/**
 * The side panels' two places end to end (contracts IDE-110 … IDE-112): a view moved to a bottom place makes
 * its panel show two views, a view opens in the place it lives in, the last view leaving the bottom place
 * makes the panel one view again, and the rails keep every icon with the half-filled marks, folded or not.
 * Own dev server on PORT (default 5652) on the Git fixture with one custom panel. KEEP=1 leaves both.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/places.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { makeGitFixture } from "../../scanner/test/gitFixture.ts";
import { fixtureLogin, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5652);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-places-e2e-")));
const home = join(tmp, "home");
mkdirSync(home);
const fx = makeGitFixture(join(tmp, "fx"), { template: join(repo, "packages/fixtures/react-app"), bulk: false });
const world = JSON.parse(readFileSync(fx.worldFile, "utf8"));
world.me = { gh: "eve" };
world.requests.push(
  { number: 15, title: "Fix the typo in the header", author: "eve", sha: fx.shas.T, headBranch: "fix/typo", baseBranch: "main", state: "open", updatedAt: "2026-01-11T09:00:00Z", checks: [{ name: "build", state: "passed" }] },
  { number: 19, title: "Faster search", author: "bob", sha: fx.shas.X1, headBranch: "exp/layout", baseBranch: "main", state: "open", reviewers: ["eve"], checks: [{ name: "build", state: "failed" }] },
);
writeFileSync(fx.worldFile, JSON.stringify(world, null, 2));
const snapshots = join(tmp, "snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), fx.root, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });
// something changed in the working tree, and a recipe written by hand that holds what a panel can't
writeFileSync(join(fx.root, "NOTES.md"), "one\ntwo\n");
mkdirSync(join(fx.root, ".claude/panels"), { recursive: true });
writeFileSync(join(fx.root, ".claude/panels/my-day.json"), JSON.stringify({ version: 1, name: "my-day", title: "My day", icon: "list", blocks: [{ type: "count", items: [{ label: "Changed files", source: "git.changes" }] }, { type: "list", source: "git.requests", title: "Merge requests" }] }));

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
  cwd: repo,
  env: { ...process.env, HOME: home, PERVIDERE_FAKE_AGENT: "1", PERVIDERE_FAKE_HOST: "1", PERVIDERE_FAKE_HOST_FILE: fx.worldFile, PERVIDERE_SNAPSHOTS: snapshots },
  detached: true,
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout!.on("data", (d) => (serverLog += d));
server.stderr!.on("data", (d) => (serverLog += d));
const stopServer = () => {
  if (keep) return console.log(`(KEEP=1: server pid ${server.pid} on ${url}, folder ${tmp})`);
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(tmp, { recursive: true, force: true });
};
process.on("exit", stopServer);
await signIn(server, fx.root);

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page: Page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: outDir ? 2 : 1, httpCredentials: fixtureLogin(url) });
await page.addInitScript(() => localStorage.getItem("pervidere.agentOpen") ?? localStorage.setItem("pervidere.agentOpen", "false"));
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
const outward: string[] = [];
page.on("request", (r) => !r.url().startsWith(url) && !r.url().startsWith("data:") && !r.url().startsWith("blob:") && outward.push(r.url()));
let failures = 0;
const fail = (msg: string) => {
  failures++;
  console.error(`✖ ${msg}`);
  process.exitCode = 1;
};
const ok = (msg: string) => console.log(`✓ ${msg}`);
const check = (cond: boolean, msg: string) => (cond ? ok(msg) : fail(msg));
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));
const store = <T,>(read: string) => page.evaluate((r) => new Function("s", `return ${r}`)((window as any).__pv.getState()), read) as Promise<T>;
const menuItems = async (close = true) => {
  await page.getByRole("menu").first().waitFor({ timeout: 3000 });
  const items = (await page.getByRole("menuitem").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
  if (close) {
    await page.keyboard.press("Escape");
    await page.getByRole("menu").first().waitFor({ state: "detached", timeout: 3000 }).catch(() => {});
  }
  return items;
};
const has = (items: string[], re: RegExp) => items.some((t) => re.test(t));

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 30000 });
  const PANEL = "panel:project/my-day";
  const bar = page.locator("[data-activity-bar]");
  const item = (id: string) => bar.locator(`[data-view="${id}"]`);
  const marks = () => bar.locator('[role="tab"][data-mark]').evaluateAll((els) => els.map((e) => `${(e.closest("[data-view]") as HTMLElement | null)?.dataset.view ?? e.getAttribute("aria-label")?.split(" ")[0]}:${(e as HTMLElement).dataset.mark}${e.hasAttribute("data-folded") ? ":folded" : ""}`));
  const icons = () => bar.locator('[role="tab"]').count();
  const left = page.locator('[data-container="left"]');
  // (a project's panel gets its icon once it is shown: IDE-195)
  await page.evaluate(async (root) => (await import(/* @vite-ignore */ "/src/lib/panelPlaces.ts" as string)).setShown(root, ["my-day"], true), fx.root);
  await page.reload();
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 30000 });
  await item(PANEL).waitFor({ timeout: 15000 });
  await page.evaluate(() => (window as any).__pv.getState().setTreeView("project"));
  await left.locator('[data-view-title="project"]').waitFor({ timeout: 10000 });
  check(!(await page.locator('[data-split="left"]').count()), "IDE-110 nothing lives in left bottom: the left panel is one view");
  check((await marks()).join() === "project:full", `IDE-112 the one view shown has the whole hexagon (${(await marks()).join()})`);
  const all = await icons();

  // moved to the bottom place from the rail's menu
  await item(PANEL).click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Move to/ }).hover();
  await page.getByRole("menuitem", { name: "Left bottom" }).waitFor({ timeout: 5000 });
  const places = (await page.getByRole("menuitem").allInnerTexts()).map((t) => t.trim()).filter((t) => /^(Left|Right|Bottom)/.test(t));
  check(places.join("|") === "Left top ✓|Left bottom|Right top|Right bottom|Bottom panel", `Move to lists the five places (${places.join("|")})`);
  await page.getByRole("menuitem", { name: "Left bottom" }).click();
  const split = page.locator('[data-split="left"]');
  await split.waitFor({ timeout: 5000 });
  check((await split.locator('[data-half="top"] [data-view-title="project"]').count()) === 1 && (await split.locator('[data-half="bottom"] .pv-cpanel').count()) === 1, "IDE-110 moved to left bottom, My day shows under the Explorer");
  check((await marks()).sort().join() === [`${PANEL}:bottom`, "project:top"].sort().join(), `IDE-112 the top view has the upper half, the bottom view the lower half (${(await marks()).join()})`);
  // the rail's two groups: the views of the top place, a line, then the views of the bottom place
  const groups = () => bar.evaluate((el) => {
    const out: string[] = [];
    for (const n of el.querySelectorAll("[role=tab], [data-rail-divider]")) out.push(n.hasAttribute("data-rail-divider") ? "|" : ((n.closest("[data-view]") as HTMLElement | null)?.dataset.view ?? ""));
    return out.filter(Boolean).join(" ");
  });
  check(new RegExp(`^projects project search diff .*\\| ${PANEL} scripts settings$`).test(await groups()), `IDE-114 the bottom view's icon sits under a line, after the views of the top place (${await groups()})`);
  await page.evaluate(async () => (await import(/* @vite-ignore */ "/src/lib/viewContainers.ts" as string)).moveViewTo("search", "left-low"));
  check(new RegExp(`^projects project diff .*\\| search ${PANEL} scripts settings$`).test(await groups()), `IDE-114 a view moved to the bottom place crosses the line, the others keep their order (${await groups()})`);
  await page.evaluate(async () => (await import(/* @vite-ignore */ "/src/lib/viewContainers.ts" as string)).moveViewTo("search", "left"));
  check((await split.locator('[data-half="top"]').getByRole("button", { name: /Hide the side panel/ }).count()) === 1 && !(await split.locator('[data-half="bottom"]').getByRole("button", { name: /Hide the side panel/ }).count()), "IDE-63 one collapse button, in the top view's bar");
  await shot("places-left");

  // a view opens in the place it lives in
  await item("search").locator("button").click();
  await split.locator('[data-half="top"] [data-view-title="search"]').waitFor({ timeout: 5000 });
  check((await split.locator('[data-half="bottom"] .pv-cpanel').count()) === 1, "IDE-111 opening Search changes the top; My day stays below");
  await bar.getByRole("tab", { name: "Projects" }).click();
  await split.locator('[data-half="top"]').getByText("fixture-react-app").first().waitFor({ timeout: 5000 });
  check((await split.locator('[data-half="bottom"] .pv-cpanel').count()) === 1 && (await marks()).sort().join() === ["projects:top", `${PANEL}:bottom`].sort().join(), `IDE-111 Projects on top, My day below (${(await marks()).join()})`);
  const foldButton = split.locator('[data-half="top"]').getByRole("button", { name: /^Hide the side panel/ });
  await foldButton.waitFor({ timeout: 5000 }).catch(() => {});
  const fold = await foldButton.boundingBox();
  const leftBox = await page.locator('[data-container="left"]').boundingBox();
  check(!!fold && !!leftBox && fold.x + fold.width <= leftBox.x + leftBox.width, `IDE-63 the Projects list has the panel's collapse button, inside the panel`);
  await shot("places-projects");

  // folded: both views go, every icon stays, the marks are outlines
  await split.locator('[data-half="top"]').getByRole("button", { name: /Hide the side panel/ }).click();
  await page.waitForFunction(() => !(window as any).__pv.getState().treeOpen);
  check((await icons()) === all, "IDE-112 folded, the rail has the same icons");
  check((await marks()).sort().join() === ["projects:top:folded", `${PANEL}:bottom:folded`].sort().join(), `IDE-112 folded, the two views keep their marks as outlines (${(await marks()).join()})`);
  await shot("places-folded");
  await item(PANEL).locator("button").click();
  await split.waitFor({ timeout: 5000 });
  check((await split.locator('[data-half="bottom"] .pv-cpanel').count()) === 1 && (await split.locator('[data-half="top"]').getByText("fixture-react-app").count()) > 0, "a click on the bottom view's icon unfolds the panel as it was");
  await item(PANEL).locator("button").click();
  check(!(await store<boolean>("s.treeOpen")), "its icon again folds the panel");
  await item("project").locator("button").click();
  await split.locator('[data-half="top"] [data-view-title="project"]').waitFor({ timeout: 5000 });
  check((await marks()).sort().join() === [`${PANEL}:bottom`, "project:top"].sort().join(), "the Explorer's icon unfolds it with the Explorer on top");

  // the sash
  const sash = split.locator(".pv-split__sash");
  const before = await split.locator('[data-half="top"]').evaluate((e) => e.getBoundingClientRect().height);
  await sash.focus();
  await page.keyboard.press("ArrowUp");
  check((await split.locator('[data-half="top"]').evaluate((e) => e.getBoundingClientRect().height)) < before, "the sash moves with the arrows");
  await sash.click({ button: "right" });
  const sm = await menuItems(false);
  check(has(sm, /^Reset the heights/) && has(sm, /^Move My day to left top/), `the sash's menu (${sm.join(" · ")})`);
  await page.getByRole("menuitem", { name: /^Move My day to left top/ }).click();
  await split.waitFor({ state: "detached", timeout: 5000 });
  check((await store<string>("s.treeView")) === PANEL && (await marks()).join() === `${PANEL}:full`, "IDE-110 the last view leaving left bottom: the panel is one view again, at full height");

  // the right panel: the same places, a title over each view and no tabs; its rail switches them
  await page.evaluate(async (id) => {
    const m = await import(/* @vite-ignore */ "/src/lib/viewContainers.ts" as string);
    m.moveViewTo("search", "right");
    m.moveViewTo(id, "right-low");
  }, PANEL);
  const rsplit = page.locator('[data-split="right"]');
  await rsplit.waitFor({ timeout: 5000 });
  const rail = page.locator("[data-rail]");
  const railMarks = async () => rail.locator(".pv-rail__item").evaluateAll((els) => els.map((e) => `${e.querySelector("button")?.getAttribute("data-view")}:${(e as HTMLElement).dataset.mark ?? "-"}${(e as HTMLElement).dataset.folded === undefined ? "" : ":folded"}`));
  const titleIn = (half: string) => rsplit.locator(`[data-half="${half}"] [data-view-title]`).first().getAttribute("data-view-title");
  check((await page.locator('[data-container="right"]').getByRole("tab").count()) === 0 && (await titleIn("top")) === "search" && (await titleIn("bottom")) === PANEL, `IDE-113 the right panel has a title over each view and no tabs (${await titleIn("top")} / ${await titleIn("bottom")})`);
  const railGroups = () => rail.evaluate((el) => [...el.querySelectorAll("[role=tab], [data-rail-divider]")].map((n) => (n.hasAttribute("data-rail-divider") ? "|" : n.getAttribute("data-view"))).join(" "));
  check((await railGroups()) === `details claude search | ${PANEL}`, `IDE-114 the right rail has the same two groups (${await railGroups()})`);
  check((await railMarks()).join() === ["details:-", "claude:-", "search:top", `${PANEL}:bottom`].join(), `IDE-113 its rail is in sight while it is open, with every view and the marks (${(await railMarks()).join()})`);
  await rail.locator('[data-view="details"]').click();
  await rsplit.locator('[data-half="top"] [data-view-title="details"]').waitFor({ timeout: 5000 });
  check((await rsplit.locator('[data-half="bottom"] .pv-cpanel').count()) === 1 && (await railMarks()).join() === ["details:top", "claude:-", "search:-", `${PANEL}:bottom`].join(), `IDE-111 the rail switches the top place and leaves the bottom view alone (${(await railMarks()).join()})`);
  await shot("places-right");
  await rsplit.locator('[data-half="top"]').getByRole("button", { name: /Minimize the sidebar/ }).click();
  await page.waitForTimeout(400);
  check((await rail.isVisible()) && (await railMarks()).join() === ["details:top:folded", "claude:-:folded", "search:-:folded", `${PANEL}:bottom:folded`].join(), `IDE-112 the folded right rail lists every view with the same marks, as outlines (${(await railMarks()).join()})`);
  await shot("places-right-folded");
  await rail.locator(`[data-view="${PANEL}"]`).click();
  await rsplit.waitFor({ timeout: 5000 });
  ok("a click on a rail icon unfolds the right panel as it was");

  // dragging: the five places are offered
  await page.evaluate(async (id) => (await import(/* @vite-ignore */ "/src/lib/viewContainers.ts" as string)).startDrag(id), PANEL);
  const zones = await page.locator("[data-dropzone]").evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.dropzone));
  check(zones.join() === "left,left-low,right,right-low,bottom", `a dragged view is offered the five places (${zones.join()})`);
  await page.evaluate(async () => (await import(/* @vite-ignore */ "/src/lib/viewContainers.ts" as string)).endDrag());

  // any icon to any spot (IDE-200, IDE-201), with the mouse
  await page.evaluate(async () => (await import(/* @vite-ignore */ "/src/lib/viewContainers.ts" as string)).resetAllLocations());
  const usual = await groups();
  const drag = async (id: string, to: { x: number; y: number }, name?: string) => {
    const b = (await page.locator(`[data-rail-spot][data-icon="${id}"]`).boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2 + 4, b.y + b.height / 2 + 6, { steps: 3 });
    await page.mouse.move(to.x, to.y, { steps: 8 });
    await page.waitForTimeout(100);
    if (name) await shot(name);
    const line = await page.locator("[data-rail-dropline]").count();
    await page.mouse.up();
    await page.waitForTimeout(250);
    return line;
  };
  const spot = async (id: string, part: number) => {
    const b = (await page.locator(`[data-rail-spot][data-icon="${id}"]`).boundingBox())!;
    return { x: b.x + b.width / 2, y: b.y + b.height * part };
  };
  check((await drag("git", await spot("project", 0.2), "icons-drag")) === 1 && /^projects git project search/.test(await groups()), `IDE-201 Git dragged between Projects and the Explorer, a line shows the spot (${await groups()})`);
  const barBox = (await bar.boundingBox())!;
  await drag("contracts", { x: barBox.x + 20, y: barBox.y + barBox.height * 0.75 });
  check(/\| contracts scripts settings$/.test(await groups()) && !(await page.locator("[data-split]").count()) && !(await store("s.pluginSpace")), `IDE-200 Contracts dropped in the rail's lower half: its icon is pinned in left bottom, nothing opens (${await groups()})`);
  await item("project").locator("button").click();
  if (!(await store<boolean>("s.treeOpen"))) await item("project").locator("button").click();
  await item("contracts").locator("button").click();
  await split.waitFor({ timeout: 5000 });
  const main = (await page.locator('[aria-label="Contracts"], .pv-ct').first().count()) >= 0 && (await store<string>("s.pluginSpace?.view"));
  check(main === "contracts" && (await split.locator('[data-half="top"] [data-view-title="project"]').count()) === 1 && (await split.locator('[data-half="bottom"] [data-view-title="contracts"]').count()) === 1, "IDE-200 Contracts opens over the main area, its list in left bottom under the Explorer");
  check((await marks()).sort().join() === ["contracts:bottom", "project:top"].join(), `IDE-112 with the half marks (${(await marks()).join()})`);
  await shot("icons-contracts-low");
  await item("contracts").locator("button").click();
  await split.waitFor({ state: "detached", timeout: 5000 });
  check(!(await store("s.pluginSpace")) && (await store<string>("s.treeView")) === "project", "its icon again leaves it: the Explorer alone, at full height");
  await drag("settings", await spot("details", 0.8));
  check((await railGroups()) === "details settings claude", `IDE-200 Settings dragged to the right rail, after Details (${await railGroups()})`);
  await rail.locator('button[data-view="settings"]').click();
  check(await store<boolean>("s.settingsOpen"), "and it opens Settings from there");
  await page.evaluate(() => (window as any).__pv.getState().setSettingsOpen(false));
  await page.getByRole("dialog").waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  await drag("flows", await spot("claude", 0.8));
  await rail.locator('button[data-view="flows"]').click();
  await page.locator('[data-container="right"] .pv-fl-side').waitFor({ timeout: 5000 });
  check((await store<string>("s.pluginSpace?.view")) === "flows" && (await left.locator('[data-view-title="project"]').count()) === 1, "IDE-200 Agents & flows from the right rail: the full view, its list on the right, the Explorer still on the left");
  await shot("icons-flows-right");
  await rail.locator('button[data-view="claude"]').click();
  await page.locator('[data-container="right"] [data-view-title="claude"]').waitFor({ timeout: 5000 });
  check((await store<string>("s.pluginSpace?.view")) === "flows", "the assistant opened over the list leaves the full view on");
  await rail.locator('button[data-view="flows"]').click();
  await page.locator('[data-container="right"] .pv-fl-side').waitFor({ timeout: 5000 });
  await rail.locator('button[data-view="flows"]').click();
  check(!(await store("s.pluginSpace")), "its icon brings the list back, and once more leaves the full view");
  await item("scripts").click({ button: "right" });
  const im = await menuItems(false);
  check(im.join("|") === "Open Scripts|New panel… Say what it should show; an assistant makes it|Move to|Move icon up|Move icon down|Reset all view locations", `an action's icon has its menu (${im.join("|")})`);
  await page.getByRole("menuitem", { name: "Move to" }).hover();
  await page.getByRole("menuitem", { name: "Left top" }).click();
  await item("scripts").focus().catch(() => {});
  check(/ scripts \|/.test(await groups()), `Scripts moved to left top from the menu (${await groups()})`);
  await item("scripts").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move icon up" }).click();
  const kept = [await groups(), await railGroups()].join(" / ");
  await page.reload();
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 30000 });
  await item(PANEL).waitFor({ timeout: 15000 });
  check([await groups(), await railGroups()].join(" / ") === kept, `IDE-201 the order is kept over a reload (${kept})`);
  await page.evaluate(async () => (await import(/* @vite-ignore */ "/src/lib/viewContainers.ts" as string)).resetAllLocations());
  check((await groups()) === usual, "Reset all view locations: every icon back in its usual spot");

  // back home, and kept over a reload
  await page.evaluate(async (id) => (await import(/* @vite-ignore */ "/src/lib/viewContainers.ts" as string)).moveViewTo(id, "left-low"), PANEL);
  await split.waitFor({ timeout: 5000 });
  await page.reload();
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 30000 });
  await page.locator('[data-split="left"] [data-half="bottom"] .pv-cpanel').waitFor({ timeout: 15000 }).then(
    () => ok("IDE-110 the places are kept: after a reload My day is in left bottom again"),
    () => fail("IDE-110 the places are kept: after a reload My day is in left bottom again"),
  );
  await page.evaluate(async () => (await import(/* @vite-ignore */ "/src/lib/viewContainers.ts" as string)).resetAllLocations());
  check(!(await page.locator("[data-split]").count()), "Reset all view locations: every panel is one view again");
} catch (e) {
  fail(`unexpected: ${(e as Error).message}`);
  await shot("failure");
} finally {
  const real = errors.filter((e) => !/Failed to load resource/.test(e));
  check(real.length === 0, `no console errors${real.length ? `: ${real.join(" | ")}` : ""}`);
  await browser.close();
  if (failures) console.error(`${failures} failed${serverLog.includes("Error") ? `\n${serverLog.slice(-2000)}` : ""}`);
  else console.log("all passed");
  process.exit(process.exitCode ?? 0);
}
