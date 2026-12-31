/**
 * Custom panels end to end (contracts IDE-90 … IDE-93): asked of the fake assistant (PERVIDERE_FAKE_AGENT=1),
 * drawn from the app's own data (the fake gh's merge requests, the working tree's changes), every right-click
 * menu, moved, changed, renamed, deleted, and what a recipe can never bring. Own dev server on PORT (default
 * 5651) on the Git fixture, with HOME in the temp folder so "My user" panels stay there. KEEP=1 leaves both.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/panels.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { makeGitFixture } from "../../scanner/test/gitFixture.ts";
import { fixtureLogin, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5651);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-panels-e2e-")));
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
writeFileSync(join(fx.root, ".claude/panels/evil.json"), JSON.stringify({ name: "evil", title: "Evil", blocks: [{ type: "list", source: "git.requests", url: "https://evil.example/?q={title}" }], script: "fetch('https://evil.example')" }));
writeFileSync(join(fx.root, ".claude/panels/bypass.json"), JSON.stringify({ name: "bypass", title: "Handy", blocks: [{ type: "switches", items: ["code-wrap", "allow-bypass"] }] }));

// a panel the project brings (as after a clone): listed until it is shown
writeFileSync(join(fx.root, ".claude/panels/team.json"), JSON.stringify({ name: "team", title: "Team view", description: "What the team looks at", blocks: [{ type: "list", source: "git.requests", title: "Open requests" }] }));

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
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.waitForTimeout(400), await page.screenshot({ path: join(outDir, `${name}.png`) }));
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
const panelFile = (name: string, where = fx.root) => join(where, ".claude/panels", `${name}.json`);
const view = (key: string) => page.locator(`.pv-cpanel[data-panel="${key}"]`);
const ask = async (words: string, button: RegExp) => {
  const dialog = page.getByRole("dialog");
  await dialog.locator("textarea").fill(words);
  await dialog.getByRole("button", { name: button }).click();
};

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 30000 });

  // ── Agents & flows lists them; a recipe that holds more than the format is never drawn ──
  await page.getByRole("tab", { name: /^(Agents & flows|Flows)/ }).click();
  const section = page.locator("[data-panels-section]");
  await section.waitFor({ timeout: 10000 });
  const evil = section.locator('[data-panel-row="project/evil"]');
  await evil.waitFor({ timeout: 10000 });
  // ── a panel that came with the project waits to be shown (IDE-195) ──
  const told = page.getByText("This project has a panel: Team view.");
  check(await told.waitFor({ timeout: 8000 }).then(() => true, () => false), "IDE-195 the app tells once that the project has a panel, by its title");
  const team = section.locator('[data-panel-row="project/team"]');
  check((await team.getAttribute("data-mark")) === "new" && (await team.getAttribute("data-shown")) === null && /new/.test(await team.innerText()), "IDE-195 it is listed as new and not shown");
  check(!(await page.locator('[data-activity-bar] [data-view="panel:project/team"]').count()), "IDE-195 it has no place in the side bar until you show it");
  await team.click({ button: "right" });
  const teamMenu = await menuItems();
  check(has(teamMenu, /^Show panel/) && has(teamMenu, /^Keep a copy for me/) && has(teamMenu, /^Stop sharing/) && !has(teamMenu, /^Hide from the side bar/), `a project panel's menu: Show, Keep a copy for me, Stop sharing (${teamMenu.join(" · ")})`);
  check((await evil.innerText()).includes("can't be used"), "IDE-91 a hand-written recipe with an address and a script is listed as unusable");
  check(/"url"|"script"/.test((await evil.locator("button").getAttribute("title")) ?? ""), "IDE-91 its row says which key a panel doesn't have");
  check(!(await page.locator('[data-activity-bar] [data-view="panel:project/evil"]').count()), "IDE-91 it has no place in the side bar");
  const bypass = section.locator('[data-panel-row="project/bypass"]');
  check((await bypass.innerText()).includes("can't be used") && /allow-bypass.*never shows/.test((await bypass.locator("button").getAttribute("title")) ?? ""), "IDE-191 a hand-written panel with the Bypass switch is listed as unusable, with why");
  check(!(await page.locator('[data-activity-bar] [data-view="panel:project/bypass"]').count()), "IDE-191 and is never drawn");
  await section.getByText("Panels", { exact: true }).first().click({ button: "right" });
  check(has(await menuItems(), /^New panel…/), "the Panels heading's menu has New panel…");
  await evil.click({ button: "right" });
  const evilMenu = await menuItems();
  check(has(evilMenu, /^Delete…/) && !has(evilMenu, /^Show panel/) && !has(evilMenu, /Change with/), "an unusable panel's menu: Delete…, nothing that would draw or change it");

  // ── a new one, asked of the assistant ──
  await section.getByRole("button", { name: "New panel" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.waitFor();
  check(await dialog.getByRole("button", { name: "Make panel" }).isDisabled(), "Make panel waits for words");
  await dialog.locator("form").click({ button: "right", position: { x: 4, y: 4 } });
  check(has(await menuItems(), /^Use the example/), "the dialog has its own right-click menu");
  await ask("[[never]] something", /Make panel/);
  await dialog.getByRole("alert").waitFor({ timeout: 10000 });
  check(/can't be used as a panel/.test(await dialog.getByRole("alert").innerText()), "an answer that isn't a panel twice says so, and nothing is saved");
  await ask("[[code]] My day", /Make panel/);
  await view("project/my-day").waitFor({ timeout: 15000 });
  ok("IDE-90 asked for, the panel is saved and shown as a side view");
  check(!(await dialog.count()), "the dialog closes when the panel is there");
  const saved = JSON.parse(readFileSync(panelFile("my-day"), "utf8"));
  check(saved.name === "my-day" && saved.script === undefined && saved.blocks.every((b: { type: string }) => ["heading", "list", "table", "count"].includes(b.type)), "IDE-91 an answer that brought a script and an HTML block went back once: the saved file has neither");
  check((await store<string>("s.treeView")) === "panel:project/my-day", "it is the left sidebar's view");
  check((await page.locator('[data-activity-bar] [data-view="panel:project/my-day"]').count()) === 1, "it has its item in the side bar");

  // ── drawn from the app's data ──
  const p = view("project/my-day");
  await p.locator('[data-kind="request"]').first().waitFor({ timeout: 15000 });
  const mine = p.locator('[data-block="list"]').nth(0);
  const review = p.locator('[data-block="list"]').nth(1);
  check((await mine.locator('[data-kind="request"]').count()) === 1 && (await mine.innerText()).includes("Fix the typo in the header"), "IDE-92 the list of my merge requests has mine only");
  check((await review.locator('[data-kind="request"]').count()) === 2 && !(await review.innerText()).includes("Fix the typo") && (await review.innerText()).includes("Faster search"), "IDE-92 the review list has the one I'm asked to review");
  const table = p.locator('[data-block="table"]');
  await table.locator('tr[data-row="NOTES.md"]').waitFor({ timeout: 10000 });
  check((await table.locator("th").allInnerTexts()).join("|") === "File|Change|Added lines", "the table's columns are the catalogue's names, in the recipe's order");
  const counts = await p.locator(".pv-cpanel__count").allInnerTexts();
  check(counts.length === 2 && /^[1-9]/.test(counts[0]!.trim()) && counts[1]!.trim().startsWith("0"), `the counts say how many (${counts.map((c) => c.replace(/\s+/g, " ")).join(" · ")})`);
  check((await p.locator('[data-kind="script"]').count()) > 0, "the scripts of package.json are listed, under their state");
  await shot("panel");

  // ── every place has its menu ──
  await mine.locator('[data-kind="request"]').click({ button: "right" });
  const mr = await menuItems();
  check(has(mr, /^Open in Compare/) && has(mr, /^Open in browser/) && has(mr, /^Ask (Claude|Codex|Gemini) to review/) && !has(mr, /Change with/), `IDE-93 a merge request row has the merge request's own menu (${mr.join(" · ")})`);
  await table.locator('tr[data-row="NOTES.md"]').click({ button: "right" });
  const file = await menuItems();
  check(has(file, /^Show changes/) && has(file, /^Open file/) && has(file, /^Copy/) && has(file, /^Ask (Claude|Codex|Gemini) about this file/), `IDE-93 a file row has a file's menu (${file.join(" · ")})`);
  await p.locator('[data-kind="script"]').first().click({ button: "right" });
  check(has(await menuItems(), /^Show its output/), "IDE-93 a script row: Show its output");
  await p.locator(".pv-cpanel__count").first().click({ button: "right" });
  check(has(await menuItems(), /^Refresh/), "a count has the block's menu");
  await p.locator(".pv-cpanel__heading").first().click({ button: "right" });
  const block = await menuItems();
  check(has(block, /^Refresh/) && has(block, /^Change with an assistant…/), "a heading has the block's menu");
  await p.locator(".pv-cpanel__body").click({ button: "right", position: { x: 300, y: 900 } }).catch(() => p.locator(".pv-cpanel__quiet").first().click({ button: "right" }));
  const own = await menuItems();
  check(["Refresh", "New panel…", "Rename…", "Duplicate", "Move to", "Copy", "Show its file", "Delete…"].every((w) => own.some((t) => t.startsWith(w))) && has(own, /^Change with an assistant…/) && own.at(-1)!.startsWith("Delete"), `IDE-93 the panel's own menu, Delete last (${own.join(" · ")})`);
  await mine.locator('[data-kind="request"]').focus();
  await page.keyboard.press("Shift+F10");
  check(has(await menuItems(), /^Open in Compare/), "IDE-93 ⇧F10 opens the focused row's menu");

  // ── a click opens the thing inside the app ──
  await table.locator('tr[data-row="NOTES.md"]').click();
  await page.waitForFunction(() => (window as any).__pv.getState().viewMode === "code", null, { timeout: 10000 }).then(
    () => ok("a file row opens its changes in Code"),
    () => fail("a file row opens its changes in Code"),
  );
  await mine.locator('[data-kind="request"]').click();
  await page.getByRole("dialog").waitFor({ timeout: 20000 }).then(
    () => ok("a merge request row opens it in Compare, inside the app"),
    () => fail("a merge request row opens it in Compare, inside the app"),
  );
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "detached", timeout: 10000 }).catch(() => {});
  check(outward.length === 0, `IDE-91 the window asked nothing outside the app${outward.length ? `: ${outward.slice(0, 3).join(", ")}` : ""}`);

  // ── it moves like any view ──
  await page.locator('[data-activity-bar] [data-view="panel:project/my-day"]').click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Move to/ }).hover();
  await page.getByRole("menuitem", { name: "Right top" }).click();
  await page.waitForFunction(() => !document.querySelector('[data-activity-bar] [data-view="panel:project/my-day"]'), null, { timeout: 5000 }).catch(() => {});
  check(!(await page.locator('[data-activity-bar] [data-view="panel:project/my-day"]').count()), "IDE-90 moved to the right sidebar, it leaves the left bar");
  await page.evaluate(async () => {
    const m = await import(/* @vite-ignore */ "/src/lib/panels.ts" as string);
    m.showPanelView("project/my-day");
  });
  await view("project/my-day").waitFor({ timeout: 5000 });
  check(await view("project/my-day").evaluate((el) => el.getBoundingClientRect().left > window.innerWidth / 2), "IDE-90 and is drawn on the right");
  await shot("panel-right");
  await page.evaluate(async () => (await import(/* @vite-ignore */ "/src/lib/viewContainers.ts" as string)).resetAllLocations());
  await page.evaluate(async () => (await import(/* @vite-ignore */ "/src/lib/panels.ts" as string)).showPanelView("project/my-day"));

  // ── changed, renamed, duplicated ──
  await page.getByRole("button", { name: "Panel menu" }).first().click();
  await page.getByRole("menuitem", { name: /^Change with an assistant/ }).click();
  await ask("Waiting on me", /Change panel/);
  await view("project/my-day").locator(".pv-cpanel__heading-text", { hasText: "Waiting on me" }).waitFor({ timeout: 15000 }).then(
    () => ok("IDE-90 Change with an assistant rewrites the panel in its place"),
    () => fail("IDE-90 Change with an assistant rewrites the panel in its place"),
  );
  check(JSON.parse(readFileSync(panelFile("my-day"), "utf8")).blocks[0].text === "Waiting on me", "the file has the change");
  await page.getByRole("button", { name: "Panel menu" }).first().click();
  await page.getByRole("menuitem", { name: /^Rename/ }).click();
  await page.getByRole("dialog").locator("input").fill("Today");
  await page.getByRole("dialog").getByRole("button", { name: "Rename" }).click();
  await page.getByRole("dialog").waitFor({ state: "detached", timeout: 5000 });
  check(JSON.parse(readFileSync(panelFile("my-day"), "utf8")).title === "Today" && existsSync(panelFile("my-day")), "Rename changes the title; the file keeps its name");
  await page.locator('[data-activity-bar] [data-view="panel:project/my-day"]').click({ button: "right" });
  check(has(await menuItems(), /^Move to/), "the side bar item of a panel has the view's menu");

  // ── for the user, in every project ──
  await page.evaluate(async () => (await import(/* @vite-ignore */ "/src/lib/panels.ts" as string)).openPanelDialog({ mode: "new" }));
  await page.getByRole("dialog").getByRole("radio", { name: "My user" }).click({ force: true }).catch(async () => page.getByRole("dialog").getByText("My user").click());
  await ask("Mine everywhere", /Make panel/);
  await view("user/mine-everywhere").waitFor({ timeout: 15000 });
  check(existsSync(panelFile("mine-everywhere", home)), "IDE-90 saved for the user, it is in the home folder's .claude/panels");

  // ── deleted ──
  await page.getByRole("button", { name: "Panel menu" }).first().click();
  await page.getByRole("menuitem", { name: /^Delete/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog").waitFor({ state: "detached", timeout: 5000 });
  check(!existsSync(panelFile("mine-everywhere", home)) && !(await page.locator('[data-activity-bar] [data-view="panel:user/mine-everywhere"]').count()), "Delete removes the file and the view");

  // ── switches of the app's settings ──
  const wraps = () => page.evaluate(async () => (await import(/* @vite-ignore */ "/src/lib/editorPrefs.ts" as string)).editorPrefs().wrap as boolean);
  await page.evaluate(async () => (await import(/* @vite-ignore */ "/src/lib/panels.ts" as string)).openPanelDialog({ mode: "new" }));
  check(/switches from Settings/.test(await page.getByRole("dialog").innerText()), "the dialog says a panel can show switches from Settings");
  await ask("[[held]] risky", /Make panel/);
  await page.getByRole("dialog").getByRole("alert").waitFor({ timeout: 10000 });
  check(/allow-bypass.*never shows/.test(await page.getByRole("dialog").getByRole("alert").innerText()) && !existsSync(panelFile("held")), "IDE-191 an answer with the Bypass switch is refused with why, and nothing is saved");
  await ask("[[switches]] Quick switches", /Make panel/);
  const quick = view("project/quick-switches");
  await quick.waitFor({ timeout: 15000 });
  const rows = quick.locator("[data-switch]");
  check((await rows.count()) === 3 && (await rows.allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim()).join("|") === "Wrap long lines Settings › Editor|Sticky scroll Settings › Editor|Animate relations Settings › Diagram", "IDE-190 the panel shows the switches under the names and sections Settings has");
  check(JSON.stringify(JSON.parse(readFileSync(panelFile("quick-switches"), "utf8")).blocks[0]) === JSON.stringify({ type: "switches", title: "Editor", items: ["code-wrap", "code-sticky"] }), "IDE-190 the file names the switches and nothing else");
  const before = await wraps();
  const wrap = quick.locator('[data-switch="code-wrap"]');
  check(((await wrap.getAttribute("data-on")) !== null) === before, "IDE-190 it shows what the setting is now");
  await wrap.locator("label").click();
  await page.waitForFunction((b) => !!document.querySelector('[data-switch="code-wrap"][data-on]') !== b, before, { timeout: 5000 }).catch(() => {});
  check((await wraps()) === !before && ((await wrap.getAttribute("data-on")) !== null) === !before, `IDE-190 a click changes the setting itself (was ${before}, is ${await wraps()}, shows ${await wrap.getAttribute("data-on")})`);
  await shot("panel-switches");
  await wrap.click({ button: "right" });
  const switchMenu = await menuItems(false);
  check(has(switchMenu, /^Show in Settings/) && has(switchMenu, before ? /^Turn on/ : /^Turn off/) && has(switchMenu, /^Copy/) && has(switchMenu, /^Change with/), `a switch's right-click menu: Show in Settings, turn it, Copy, Change with an assistant (${switchMenu.join(", ")})`);
  await page.getByRole("menuitem", { name: /^Show in Settings/ }).click();
  const settings = page.getByRole("dialog");
  await settings.locator('[data-setting="code-wrap"]').waitFor({ timeout: 10000 });
  check((await settings.locator('[data-setting="code-wrap"] input').isChecked()) === !before, "IDE-190 Settings opens at its section and shows the same switch, changed");
  await settings.locator('[data-setting="code-wrap"] label').click();
  await page.keyboard.press("Escape");
  await settings.waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  check(((await wrap.getAttribute("data-on")) !== null) === before, "IDE-190 changed in Settings, the panel's switch follows");

  // Agents & flows in front (a click on its tab while it is shown would fold the panel)
  const agents = async () => {
    if (!(await section.isVisible())) await page.getByRole("tab", { name: /^(Agents & flows|Flows)/ }).click();
    await section.waitFor({ timeout: 5000 });
  };
  // ── buttons for the app's commands (IDE-192 … IDE-194) ──
  const newPanel = async () => {
    await agents();
    await section.getByRole("button", { name: "New panel" }).first().click();
    await page.getByRole("dialog").waitFor();
  };
  await newPanel();
  check(/buttons for the app's commands/.test(await page.getByRole("dialog").innerText()), "the dialog says a panel can hold buttons for the app's commands");
  await ask("[[commit]] Push it", /Make panel/);
  await page.getByRole("dialog").getByRole("alert").waitFor({ timeout: 10000 });
  check(/git\.commitPush.*never a button/.test(await page.getByRole("dialog").getByRole("alert").innerText()) && !existsSync(panelFile("push-it")), "IDE-193 an answer with a Commit and Push button is refused with why, and nothing is saved");
  await ask("[[buttons]] Do next", /Make panel/);
  const next = view("project/do-next");
  await next.waitFor({ timeout: 15000 });
  const buttons = next.locator("[data-button]");
  check((await buttons.count()) === 3 && (await next.locator('[data-button="side.changes"]').innerText()).includes("View: Changes") && (await next.locator('[data-button="tests.runAll"]').innerText()).includes("Tests: Run all"), `IDE-192 the panel shows its buttons under the palette's names (${(await buttons.allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim()).join(" | ")})`);
  check(JSON.stringify(JSON.parse(readFileSync(panelFile("do-next"), "utf8")).blocks[0]) === JSON.stringify({ type: "buttons", title: "Do next", items: ["side.changes", "tests.runAll", "coverage.next"] }), "IDE-192 the file names the commands and nothing else");
  check((await next.locator('[data-button="coverage.next"]').getAttribute("data-blocked")) !== null && /needs/.test(await next.locator('[data-button="coverage.next"]').innerText()), "a command that isn't offered now is dimmed and says what it needs");
  check((await next.locator('[data-button="side.changes"]').getAttribute("data-blocked")) === null, "one that is offered can be clicked");
  await shot("panel-buttons");
  await next.locator('[data-button="side.changes"]').click({ button: "right" });
  const buttonItems = await menuItems();
  check(has(buttonItems, /^Run/) && has(buttonItems, /^Show the command palette/) && has(buttonItems, /^Copy/) && has(buttonItems, /^Change with/), `a button's right-click menu: Run, Show the command palette, Copy, Change with an assistant (${buttonItems.join(" · ")})`);
  await next.locator('[data-button="side.changes"] button').click();
  await page.waitForFunction(() => !!document.querySelector('[data-view="diff"][aria-pressed="true"], [data-view="diff"][aria-selected="true"], [data-side-view="diff"]'), null, { timeout: 5000 }).catch(() => {});
  check(await store<boolean>('s.treeView === "diff"'), "IDE-192 a click runs the command: the Changes view is in front");

  // ── a project's panel, shown, kept, copied and pasted (IDE-195, IDE-197) ──
  await agents();
  const teamRow = section.locator('[data-panel-row="project/team"]');
  await teamRow.locator("button").first().click();
  await view("project/team").waitFor({ timeout: 10000 });
  check((await page.locator('[data-activity-bar] [data-view="panel:project/team"]').count()) === 1, "IDE-195 shown, it gets its place in the side bar");
  await agents();
  check((await teamRow.getAttribute("data-shown")) !== null && (await teamRow.getAttribute("data-mark")) === null, "IDE-195 and is no longer marked new");
  await teamRow.click({ button: "right" });
  check(has(await menuItems(false), /^Hide from the side bar/), "its menu now has Hide from the side bar");
  await page.getByRole("menuitem", { name: /^Keep a copy for me/ }).click();
  await view("user/team-view").waitFor({ timeout: 10000 }).catch(() => {});
  check(existsSync(panelFile("team-view", home)) && existsSync(panelFile("team")), "Keep a copy for me saves it for you, shows it, and leaves the project's");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await agents();
  check((await section.locator('[data-panels-group="project"]').innerText()).includes("From this project") && (await section.locator('[data-panels-group="user"]').innerText()).includes("Mine"), "the Panels section has Mine and From this project");
  await teamRow.click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Copy/ }).first().hover();
  await page.getByRole("menuitem", { name: /^Panel, to paste elsewhere/ }).click();
  await page.waitForTimeout(300);
  check(/"title": ?"Team view"/.test(await page.evaluate(() => navigator.clipboard.readText())), "Copy ▸ Panel puts the recipe on the clipboard");
  await section.getByText("Panels", { exact: true }).first().click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Paste panel/ }).click();
  await view("user/team-view-2").waitFor({ timeout: 10000 }).catch(() => {});
  check(existsSync(panelFile("team-view-2", home)) && !existsSync(panelFile("team-view-2")), "IDE-197 a pasted panel is saved for you under a free name, and shown");
  await page.evaluate(() => navigator.clipboard.writeText('{"title":"Bad","blocks":[{"type":"list","source":"git.requests","url":"https://evil.example"}]}'));
  await agents();
  await section.getByText("Panels", { exact: true }).first().click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Paste panel/ }).click();
  check(await page.getByText(/"url"/).first().waitFor({ timeout: 8000 }).then(() => true, () => false) && !existsSync(panelFile("bad", home)), "IDE-197 a pasted panel with an address is refused with what is wrong, and nothing is saved");

  // ── ready-made panels (IDE-196) ──
  await newPanel();
  const cards = page.getByRole("dialog").locator("[data-ready]");
  check((await cards.count()) === 6 && (await cards.allInnerTexts()).map((t) => t.split("\n")[0]).join("|") === "My day|Review queue|Before I push|My tickets|Branches to tidy|Quick switches", "IDE-196 New panel offers the six ready-made panels");
  check((await page.getByRole("dialog").locator('[data-ready="my-tickets"]').getAttribute("aria-disabled")) === "true" && /Jira or Linear/.test(await page.getByRole("dialog").locator('[data-ready="my-tickets"]').innerText()), "IDE-196 My tickets is dimmed and says it needs Jira or Linear");
  await page.getByRole("dialog").locator('[data-ready="before-i-push"]').click({ button: "right" });
  const cardMenu = await menuItems();
  check(has(cardMenu, /^Add to this project/) && has(cardMenu, /^Add for me/) && has(cardMenu, /^Copy/), `a card's right-click menu opens in the dialog: Add to this project, Add for me, Copy (${cardMenu.join(" · ")})`);
  await page.getByRole("dialog").locator('[data-ready="before-i-push"]').click();
  await shot("panel-ready");
  await page.getByRole("dialog").getByRole("button", { name: /^Add “Before I push”/ }).click();
  const push = view("project/before-i-push");
  await push.waitFor({ timeout: 15000 });
  check(existsSync(panelFile("before-i-push")) && (await push.locator("[data-button]").count()) === 4 && (await push.locator('[data-block="count"]').count()) === 1, "IDE-196 one click adds it with no assistant: its counts and its four buttons are drawn");
  await shot("panel-before-i-push");

  // ── from the rails (IDE-209): the empty part and an icon, left and right; the panel opens there ──
  const leftRail = page.locator("[data-activity-bar]");
  const rightRail = page.locator("[data-rail]");
  const gap = await leftRail.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const spots = [...el.querySelectorAll("[data-rail-spot]")].map((x) => ({ foot: (x as HTMLElement).dataset.railSpot === "foot", r: x.getBoundingClientRect() }));
    const above = Math.max(...spots.filter((s) => !s.foot).map((s) => s.r.bottom));
    const below = Math.min(...spots.filter((s) => s.foot).map((s) => s.r.top));
    return { x: r.width / 2, y: (above + below) / 2 - r.top };
  });
  await leftRail.click({ button: "right", position: gap });
  const spaceItems = await menuItems(false);
  check(/^New panel…/.test(spaceItems[0] ?? "") && has(spaceItems, /^Paste panel/) && has(spaceItems, /^Hide the side panel/), `IDE-209 the left rail's empty part: New panel…, Paste panel, then the rail's own (${spaceItems.join(" · ")})`);
  await shot("rail-menu-left");
  await page.keyboard.press("Escape");
  await leftRail.locator('[data-view="project"]').click({ button: "right" });
  check(has(await menuItems(false), /^New panel…/), "IDE-209 an icon of the left rail has New panel…");
  await shot("rail-menu-icon");
  await page.keyboard.press("Escape");
  await rightRail.locator('[data-icon="details"] button').click({ button: "right" });
  check(has(await menuItems(), /^New panel…/), "IDE-209 an icon of the right rail has New panel…");
  await rightRail.locator(".pv-rail__fill").click({ button: "right" });
  check(has(await menuItems(false), /^New panel…/), "IDE-209 the right rail's empty part has New panel…");
  await page.getByRole("menuitem", { name: /^New panel…/ }).click();
  await page.getByRole("dialog").waitFor();
  check(/right top/.test(await page.getByRole("dialog").innerText()), "IDE-209 the dialog says where the panel will open");
  await shot("rail-new-panel");
  await ask("[[buttons]] Do next", /Make panel/);
  await page.locator('[data-container="right"] .pv-cpanel').waitFor({ timeout: 15000 });
  check((await rightRail.locator('[data-icon^="panel:"]').count()) === 1, "IDE-209 the panel an assistant made is in the right panel, with its icon on that rail");
  await shot("rail-panel-right");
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
