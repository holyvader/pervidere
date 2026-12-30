/**
 * Claude's dock mode end to end, against the fake agent: the switch, the box's sizes, the bubbles (at
 * most three, fading, none drawn twice), the question, the last message, the menus.
 * Sets up its own fixture copy and dev server on PORT (default 5401), stopped at the end.
 * Run: PW_CHROMIUM_PATH=<chromium> bun packages/viewer/e2e/claudeLite.ts [screenshots dir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { fixtureLogin, waitFor } from "../../scanner/test/localSession.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5401);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";

// ── Setup: the fixture copy, its scan, the server ────────────────────────────────────────────────
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-lite-e2e-")));
const proj = join(tmp, "next-app");
cpSync(join(repo, "packages/fixtures/next-app"), proj, { recursive: true, filter: (src) => !src.includes(".explorer") });
const pkg = JSON.parse(readFileSync(join(proj, "package.json"), "utf8"));
writeFileSync(join(proj, "package.json"), JSON.stringify({ ...pkg, packageManager: "bun@1", scripts: { ...pkg.scripts, "pv-check": "test -f pv-fixed.txt" } }, null, 2) + "\n");
const git = (...args: string[]) => execFileSync("git", args, { cwd: proj, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
writeFileSync(join(proj, ".gitignore"), ".explorer/\n");
git("init", "-q");
git("add", "-A");
git("commit", "-qm", "init");
const snapshots = join(proj, ".explorer", "snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), proj, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
  cwd: repo,
  env: { ...process.env, PERVIDERE_FAKE_AGENT: "1", PERVIDERE_SNAPSHOTS: snapshots },
  detached: true,
  stdio: ["ignore", "pipe", "pipe"],
});
const stopServer = () => {
  if (keep) return console.log(`(KEEP=1: server pid ${server.pid} on ${url}, project ${proj})`);
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(tmp, { recursive: true, force: true });
};
process.on("exit", stopServer);
// signs in to this run's own server and approves the fixture copy, as Trust project does
await waitFor(server, /(http:\/\/localhost:\d+)\//, 30_000, proj);

// ── The browser ──────────────────────────────────────────────────────────────────────────────────
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, httpCredentials: fixtureLogin(url) });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
/** Errors a step expects (a 409 the UI answers): each allowed once. */
const allowed: RegExp[] = [];
page.on("console", (m) => {
  if (m.type() !== "error") return;
  const i = allowed.findIndex((r) => r.test(m.text()));
  if (i >= 0) allowed.splice(i, 1);
  else errors.push(m.text());
});
const bad: string[] = [];
page.on("response", async (r) => {
  if (r.status() < 400) return;
  const body = await r.text().catch(() => "");
  bad.push(`${r.status()} ${r.request().method()} ${r.url()} ${r.request().postData() ?? ""} → ${body.slice(0, 200)}`);
});
let failures = 0;
const fail = (msg: string) => {
  failures++;
  console.error(`✖ ${msg}`);
  process.exitCode = 1;
};
const ok = (msg: string) => console.log(`✓ ${msg}`);
const check = (cond: boolean, msg: string) => (cond ? ok(msg) : fail(msg));
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));

await page.addInitScript(() => {
  if (!localStorage.getItem("pervidere.scanMerge")) localStorage.setItem("pervidere.scanMerge", "false");
});
const panel = () => page.getByRole("complementary", { name: "Claude" });
const lite = () => page.getByRole("region", { name: "Claude, dock mode" });
const box = () => page.getByRole("textbox", { name: "Message to Claude" });
const bar = () => lite().locator("[data-claude-lite]");
const bubbles = () => lite().locator(".pv-lite__row:not([data-leaving]) [data-lite-bubble]");
const item = (name: string | RegExp) => page.getByRole("menuitem", { name });
const seen = (l: ReturnType<typeof item>, ms = 4000) => l.first().waitFor({ timeout: ms }).then(() => true, () => false);
const gone = (l: ReturnType<typeof item>, ms = 4000) => l.first().waitFor({ state: "hidden", timeout: ms }).then(() => true, () => false);
/** The box's size and its distance from the main area's bottom, once it stopped moving. */
async function measure() {
  await page.waitForTimeout(400);
  return bar().evaluate((el) => {
    const pill = el.querySelector(".pv-lite__pill")!.getBoundingClientRect();
    const area = el.closest("[data-lite-mode]")!.getBoundingClientRect();
    return { w: Math.round(pill.width), h: Math.round(pill.height), gap: Math.round(area.bottom - pill.bottom) };
  });
}
async function type(text: string) {
  await box().click();
  await page.keyboard.type(text, { delay: 2 });
  await page.keyboard.press("Enter");
}
const idle = () => page.waitForFunction(() => !(window as any).__pvAgent.getState().running, null, { timeout: 20000 });
/** IDE-27: the pickers from the message box, with the caret in the middle of what's written there. */
async function pickers(where: string, shotName: string) {
  const palette = page.locator(".pv-codev__palette-input");
  const back = () => box().evaluate((el: HTMLTextAreaElement) => el === document.activeElement && el.selectionStart);
  // off the button just pressed: a tooltip on screen takes the first Esc
  await page.mouse.move(800, 400);
  await page.locator('[data-scope="tooltip"][data-part="content"][data-state="open"]').first().waitFor({ state: "hidden" });
  await box().fill("half a thought");
  for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ControlOrMeta+p");
  check((await seen(palette)) && (await palette.inputValue()) === "", `K1 ${where}: ⌘P opens the files`);
  await page.keyboard.type("layout");
  await shot(shotName);
  await page.keyboard.press("Escape");
  check((await gone(palette)) && (await back()) === 11, `K1 ${where}: Esc goes back to the message, the caret where it was (${await back()})`);
  await page.keyboard.press("ControlOrMeta+Shift+P");
  check((await seen(palette)) && (await palette.inputValue()) === ">", `K1 ${where}: ⇧⌘P opens the commands`);
  await page.keyboard.type("help: what");
  await page.keyboard.press("Enter");
  await gone(palette);
  check((await box().inputValue()) === "half a thought" && !(await page.evaluate(() => (window as any).__pvAgent.getState().items.length)), `K1 ${where}: a command runs, the message stays and nothing is sent`);
  await page.keyboard.press("Escape");
  await box().click();
}
const away = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot && (window as any).__pvAgent, null, { timeout: 30000 });
  await page.waitForTimeout(2500);
  // on the right from the start, with nothing to click in the title bar
  check((await panel().isVisible()) && !(await page.getByRole("button", { name: /^Claude \(/ }).count()), "L0 Claude is on the right from the start, and the title bar has no button for it");
  check((await panel().getByRole("button", { name: /^(Minimize|Close|Hide)/ }).count()) === 1, "L0 the panel's bar has one collapse button and no close");
  await box().click();
  await pickers("the panel", "picker-panel");
  await panel().getByRole("button", { name: "Dock", exact: true }).click();
  check((await seen(lite())) && !(await panel().isVisible()), "L1 Dock puts the panel away and shows the floating box");
  check((await box().inputValue()) === "half a thought", "L1 …with what was written");
  await pickers("lite", "picker-lite");
  await box().fill("");
  const full = await measure();
  check(full.w === 600 && full.h === 54 && full.gap === 16, `L2 focused: 600 × 54, 16 px from the bottom (${JSON.stringify(full)})`);
  await shot("focused");
  await away();
  const small = await measure();
  check(small.w === 324 && small.h === 42 && small.gap === 16, `L2 at rest: 324 × 42, the same gap (${JSON.stringify(small)})`);
  await shot("rest");
  const line = await box().evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight }));
  check(line.scroll === line.client, `L2 the placeholder's line fits the pill, so it's centred (${JSON.stringify(line)})`);
  await bar().locator(".pv-lite__pill > svg, .pv-lite__pill > div").first().click();
  check(await box().evaluate((el) => el === document.activeElement), "L2 a click on the icon focuses the box");
  await away();
  await measure();
  // what's selected is offered over the box; on or off stays, whatever is selected then
  const pickOne = (on: boolean) => page.evaluate((on) => { const s = (window as any).__pv; const n = Object.values(s.getState().snapshot.nodes).find((x: any) => x.kind === "component") as any; s.setState({ selection: on ? [n.id] : [] }); }, on);
  const chosen = lite().locator("[data-include=selection]");
  await pickOne(true);
  await box().click();
  check((await seen(chosen)) && /^Include\b/.test(await chosen.innerText()) && (await chosen.getAttribute("aria-pressed")) === "false", "IDE-69 L2 the selection is offered over the box, not included");
  const frame = await lite().locator(".pv-lite__extras").evaluate((el) => { const s = getComputedStyle(el); return [s.borderTopWidth, s.backgroundColor]; });
  const own = await chosen.evaluate((el) => getComputedStyle(el).backgroundColor);
  check(frame[0] === "0px" && frame[1] === "rgba(0, 0, 0, 0)" && own !== "rgba(0, 0, 0, 0)", `L2 …with no box around it, on a background of its own (${frame.join(", ")}; ${own})`);
  await shot("offered");
  await chosen.click();
  check((await chosen.getAttribute("aria-pressed")) === "true" && /^Included/.test(await chosen.innerText()), "L2 …a press includes it");
  await pickOne(false);
  await pickOne(true);
  await box().click();
  check((await seen(chosen)) && (await chosen.getAttribute("aria-pressed")) === "true", "L2 …and it stays so for what's selected next");
  await chosen.click();
  await pickOne(false);
  await away();
  await measure();
  await box().click({ button: "right" });
  check((await seen(item("Open the full conversation"))) && (await measure()).w === 324, `L3 right-click on the pill at rest: its menu, without growing (${JSON.stringify(await measure())})`);
  await page.keyboard.press("Escape");

  // working: bubbles, a chip for the step, the box at full size without focus; every bubble drawn once
  await away();
  await page.evaluate(() => {
    const w = window as any;
    w.__added = [];
    w.__most = 0;
    new MutationObserver((ms) => {
      for (const m of ms) for (const n of m.addedNodes) if (n instanceof HTMLElement) for (const b of n.matches("[data-lite-bubble]") ? [n] : n.querySelectorAll<HTMLElement>("[data-lite-bubble]")) w.__added.push(b.innerText.slice(0, 20));
      w.__most = Math.max(w.__most, document.querySelectorAll(".pv-lite__row:not([data-leaving]) [data-lite-bubble]").length);
    }).observe(document.querySelector(".pv-lite__log")!, { childList: true, subtree: true });
  });
  await type("[[say one]] [[say two]] [[say three]] [[say four]] [[sleep 1500]]");
  check(await seen(lite().getByRole("status").filter({ hasText: /\S/ }).first()), "L4 while Claude works a chip says the step");
  check(!(await box().evaluate((el) => el === document.activeElement)), "L4 the focus leaves the box after sending");
  const working = await measure();
  check(working.w === 600 && working.h === 54, `L4 …and it stays at full size (${JSON.stringify(working)})`);
  await shot("working");
  await idle();
  const run = await page.evaluate(() => ({ added: (window as any).__added as string[], most: (window as any).__most as number }));
  check(run.most <= 3, `L5 at most three bubbles at once (${run.most})`);
  check(new Set(run.added).size === run.added.length && run.added.length >= 4, `L5 no bubble is drawn twice (${JSON.stringify(run.added)})`);
  const last = lite().locator("[data-lite-bubble][data-sticky]");
  check((await measure()).w === 324, "L6 done and not focused: the small pill again");
  await page.waitForTimeout(6500);
  check((await bubbles().count()) === 1 && (await last.count()) === 1, `L6 the others fade by themselves, the last message stays (${await bubbles().count()})`);
  await shot("last");
  await last.click({ button: "right" });
  check((await seen(item("Copy message"))) && (await item("Close").isVisible()), "L6 right-click on a bubble: its menu");
  await item("Close").click();
  check(await gone(last), "L6 …Close closes it");

  // a question: stays, the box at full size, closing it leaves the reminder
  await type("[[bash ls -la]]");
  const q = lite().locator("[data-lite-question]");
  check(await seen(q.getByRole("button", { name: "Allow" }), 8000), "L7 a question shows with Allow and Deny");
  await away();
  const asked = await measure();
  check(asked.w === 600 && asked.h === 54, `L7 the box stays at full size while it waits for you (${JSON.stringify(asked)})`);
  await shot("question");
  await q.getByRole("button", { name: "Close" }).click();
  const reminder = lite().getByRole("button", { name: "Claude is waiting for your answer" });
  check((await seen(reminder)) && (await gone(q)), "L7 closed unanswered: a reminder stays");
  await reminder.click();
  check(await seen(q), "L7 …which brings it back");
  await q.getByRole("button", { name: "Allow" }).click();
  check(await gone(q), "L7 answered: it goes");
  await idle();

  // a long answer: its start, and the rest in the panel
  await page.evaluate(() => (window as any).__pvAgent.setState((s: any) => ({ items: [...s.items, { kind: "user", text: "sum up" }, { kind: "text", text: "All good.\n\n## Details\n\n- a\n- b" }, { kind: "end", ok: true }] })));
  const more = lite().getByRole("button", { name: "Read the full answer" });
  check((await seen(more)) && !(await lite().getByText("Details").isVisible()), "L8 a long answer shows its start");
  await shot("long");

  // it was left open: the next message sends it away like the others, and nothing above the box jumps
  // the focus in an answer keeps the box at full size
  check((await measure()).w === 324, "L17 nothing focused: the pill");
  const answer = lite().locator("[data-lite-bubble][data-sticky]");
  await answer.click({ position: { x: 20, y: 20 } });
  check((await measure()).w === 600, "L17 a click into an answer keeps the box at full size");
  await more.focus();
  check((await measure()).w === 600, "L17 …and so does the focus on its button");
  await page.keyboard.press("Escape");
  check((await measure()).w === 324, "L17 …Esc puts it to rest");
  // (its time counts from when it was last in use)
  await page.mouse.move(700, 200);
  await page.waitForTimeout(5500);
  check(await more.isVisible(), "L15 the last message stays while nothing is sent");
  await page.evaluate(() => {
    const w = window as any;
    w.__tops = [];
    const el = [...document.querySelectorAll<HTMLElement>("[data-lite-bubble][data-sticky]")].at(-1)!;
    const tick = () => {
      if (!el.isConnected) return;
      w.__tops.push([el.getBoundingClientRect().bottom, Number(getComputedStyle(el.closest(".pv-lite__row")!).opacity)]);
      requestAnimationFrame(tick);
    };
    tick();
  });
  await type("[[sleep 2500]]");
  check(await gone(lite().locator(".pv-lite__row", { hasText: "All good." }), 1500), "L15 sending a message closes the one left open");
  const tops = await page.evaluate(() => (window as any).__tops as [number, number][]);
  const jump = Math.max(...tops.slice(1).map(([y], i) => Math.abs(y - tops[i]![0])));
  const travel = Math.max(...tops.map(([y]) => y)) - Math.min(...tops.map(([y]) => y));
  check(travel > 40 && jump < travel * 0.7, `L15 …it glides out of the way of the new ones (${Math.round(jump)} of ${Math.round(travel)} px in one frame)`);
  check(tops.some(([, o]) => o > 0.05 && o < 0.95), "L15 …and fades");
  const chip = lite().locator(".pv-lite__row", { has: page.locator(".pv-lite__step") });
  check(await seen(chip), "L16 the step chip shows while Claude works");
  await idle();
  check((await chip.getAttribute("data-leaving")) !== null, "L16 …and fades out when it's done");
  check(await gone(chip, 1500), "L16 …then it's gone");

  // the bottom panel: the box moves above it
  await page.evaluate(async () => (await import("/src/lib/panel.ts" as string)).showPanel("problems"));
  const above = await measure();
  check(above.gap > 100 && (await bar().evaluate((el) => { const r = el.getBoundingClientRect(); return !!document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest("[data-claude-lite]"); })), `L9 with the bottom panel open the box sits above it (${above.gap})`);
  await page.evaluate(async () => (await import("/src/lib/panel.ts" as string)).hidePanel());

  // Ask Claude and the shortcut use the box; the choice survives a reload
  await away();
  await page.keyboard.press("Control+Alt+i");
  check(await box().evaluate((el) => el === document.activeElement), "L10 the Claude shortcut focuses the box");
  await page.keyboard.press("Control+Alt+i");
  check((await measure()).w === 324, "L10 …and again puts it to rest");
  await page.waitForTimeout(800);
  await page.reload();
  check((await seen(lite(), 30000)) && (await bubbles().count()) === 0 && !(await panel().isVisible()), "L11 dock mode is kept after a reload, with no old bubbles");
  await page.waitForTimeout(1500);
  await box().click();
  await bar().getByRole("button", { name: "Open the full conversation" }).click();
  check((await seen(panel())) && !(await lite().isVisible()), "L12 back to the panel");
  check(await seen(panel().getByRole("log").getByText("All good."), 10000), "L12 …with the whole conversation");

  // the panel: what is new fades in once, what was there stays still
  const log = panel().getByRole("log");
  await page.evaluate(() => {
    const w = window as any;
    w.__faded = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (this: HTMLElement, ...a) {
      if (this.closest('[role="log"]')) w.__faded.push(this.innerText.trim());
      return animate.apply(this, a);
    };
  });
  const faded = () => page.evaluate(() => (window as any).__faded.splice(0) as string[]);
  const agent = (patch: object) => page.evaluate((p) => (window as any).__pvAgent.setState(p), patch).then(() => page.waitForTimeout(100));
  const add = (...items: object[]) => page.evaluate((xs) => (window as any).__pvAgent.setState((s: any) => ({ draft: "", items: [...s.items, ...xs] })), items).then(() => page.waitForTimeout(100));
  await add({ kind: "user", text: "fade me" });
  check(JSON.stringify(await faded()) === '["fade me"]', "L14 a new message fades in, the ones before it don't");
  await agent({ draft: "Writing" });
  await agent({ draft: "Writing it" });
  await add({ kind: "text", text: "Writing it down." });
  const wrote = await faded();
  check(wrote.length === 1 && (await log.getByText("Writing it down.").isVisible()), `L14 an answer fades in once, not again when it's finished (${JSON.stringify(wrote)})`);
  await add({ kind: "permission", id: "fade-q", tool: "Bash", summary: "ls", input: "ls", state: "waiting" });
  check((await faded()).length === 1, "L14 a question fades in");
  await page.evaluate(() => (window as any).__pvAgent.setState((s: any) => ({ conversationId: "another", items: s.items.slice(0, 2) })));
  await page.waitForTimeout(100);
  check((await faded()).length === 0, "L14 another conversation opens without fading");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await add({ kind: "user", text: "no motion" });
  check((await faded()).length === 0, "L14 with reduced motion nothing fades");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await panel().getByRole("button", { name: "Dock", exact: true }).click();
  await seen(lite());
  await page.evaluate(() => (window as any).__pvAgent.getState().showHistory(true));
  check(await seen(panel()), "L13 History opens in the panel");
  await page.evaluate(() => (window as any).__pvAgent.getState().showHistory(false));

  // Dock works wherever the panel is, again and again: beside nothing else, moved, split (it did nothing there)
  const right = page.locator('[data-container="right"]');
  const move = async (tab: ReturnType<typeof item>, to: string) => {
    await tab.click({ button: "right" });
    await page.getByRole("menu").last().getByText("Move to", { exact: true }).hover();
    await item(to).click();
  };
  const claudeTab = () => page.locator('[data-view-title="claude"]:visible, .pv-bpanel [data-view="claude"][role=tab]:visible, [data-activity-bar] [data-view="claude"]').first();
  const toLite = async (where: string) => {
    await panel().getByRole("button", { name: "Dock", exact: true }).click();
    const on = (await seen(bar())) && (await gone(panel()));
    await box().click();
    check(on && (await box().evaluate((el) => el === document.activeElement)), `L18 ${where}: Dock puts the panel away and shows the box`);
  };
  await page.evaluate(async () => (await import("/src/lib/viewContainers.ts" as string)).revealView("details"));
  await move(right.locator('[data-view-title="details"]').first(), "Bottom panel");
  await seen(page.locator('.pv-bpanel [role=tab][data-view="details"]'));
  const folds = page.locator(".pv-bpanel").getByRole("button", { name: /^(Minimize|Close|Hide)/ });
  check((await folds.count()) === 1 && /^Minimize the panel/.test((await folds.getAttribute("aria-label")) ?? ""), "L18 the Details beside Scripts: one collapse button, the panel's");
  await shot("details-beside-scripts");
  await toLite("the only view on the right");
  await page.keyboard.press("Control+Alt+b");
  check((await seen(panel())) && (await gone(lite())), "L18 …the sidebar unfolded: the panel, not both");
  await toLite("…and once more");
  await page.getByRole("tab", { name: "Show Claude" }).click();
  check((await seen(panel())) && (await gone(lite())), "L18 …its icon in the rail opens the panel");
  await panel().getByRole("textbox", { name: "Message to Claude" }).click();
  await page.keyboard.press("Escape");
  check(await gone(panel()), "L18 Esc puts it away with nothing else in the sidebar");
  await page.getByRole("tab", { name: "Show Claude" }).click();
  await move(claudeTab(), "Left top");
  await seen(panel());
  await toLite("in the left sidebar");
  await claudeTab().click();
  check((await seen(panel())) && (await gone(lite())), "L18 …its icon on the left opens the panel");
  await move(claudeTab(), "Bottom panel");
  await seen(panel());
  check((await folds.count()) === 1, "L18 Claude in the bottom panel: still one collapse button");
  await toLite("in the bottom panel");
  await page.evaluate(async () => (await import("/src/lib/viewContainers.ts" as string)).resetAllLocations());
  await page.evaluate(async () => (await import("/src/lib/viewContainers.ts" as string)).moveViewTo("claude", "right-low"));
  check((await seen(panel())) && (await gone(lite())), "L18 moved to the sidebar's bottom place, the panel is back");
  check((await right.getByRole("button", { name: /^(Minimize|Close|Hide)/ }).count()) === 1, "L18 two views in the sidebar: one collapse button for both");
  await toLite("in the sidebar's bottom place");
} catch (e) {
  fail(`stopped: ${(e as Error).stack ?? e}`);
  await shot("failure");
}

if (errors.length) fail(`console errors:\n${errors.join("\n")}\nfailed requests:\n${bad.join("\n")}`);
await browser.close();
console.log(failures ? `✖ ${failures} failed` : "✔ lite e2e passed");
process.exit(process.exitCode ?? 0);
