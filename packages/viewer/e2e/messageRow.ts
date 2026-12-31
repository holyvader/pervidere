/**
 * The row under the message box and what a flow asks over it (contracts IDE-72 to IDE-74, IDE-94), against the fake
 * agent: the effort, the usage, the flows you start yourself, a question answered by Approve or by typing,
 * and one of a run outside the chat. Sets up its own project and dev server (PORT, default 5239).
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/messageRow.ts [outDir]
 */
import { execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { fixtureLogin, signIn, trustWhenAsked } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5239);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-mrow-e2e-")));
const proj = join(tmp, "next-app");
cpSync(join(repo, "packages/fixtures/next-app"), proj, { recursive: true, filter: (src) => !src.includes(".explorer") });
const pkg = JSON.parse(readFileSync(join(proj, "package.json"), "utf8"));
writeFileSync(join(proj, "package.json"), JSON.stringify({ ...pkg, scripts: { ...pkg.scripts, "pv-check": "test -f pv-fixed.txt" } }, null, 2) + "\n");
writeFileSync(join(proj, ".gitignore"), ".explorer/\n");
const at = (i: number) => ({ x: i * 220, y: 0 });
const event = (id: string, on: string, i: number) => ({ id, kind: "event", on, label: id, ...at(i) });
const ask = { id: "ask", kind: "human", label: "ask", instructions: "The review found 2 things to change. Fix both now?", ...at(2) };
const work = { id: "work", kind: "agent", label: "work", agent: "", instructions: "Do the task.", ...at(1) };
const end = { id: "end", kind: "end", label: "end", ...at(3) };
const e = (id: string, from: string, to: string, when = "always") => ({ id, from, to, when });
const asks = { version: 11, title: "Review and fix", max: 5, layout: "LR", start: "manual", nodes: [event("manual", "manual", 0), { ...event("commit", "commit", 0), y: 160 }, work, ask, end], edges: [e("a", "manual", "work"), e("b", "commit", "work"), e("c", "work", "ask"), e("d", "ask", "end", "pass"), e("f", "ask", "work", "fail")] };
const loops = join(proj, ".claude/loops");
mkdirSync(loops, { recursive: true });
writeFileSync(join(loops, "review-and-fix.json"), JSON.stringify({ ...asks, name: "review-and-fix" }));
writeFileSync(join(loops, "on-commit.json"), JSON.stringify({ version: 5, name: "on-commit", title: "After a commit", max: 5, layout: "LR", start: "commit", nodes: [event("commit", "commit", 0), work, end], edges: [e("a", "commit", "work"), e("b", "work", "end")] }));
// Bart's flow (2026-12-31): two reviews at once, and "Fix the findings?" with only Approve
const branch = (id: string, words: string) => ({ id, kind: "agent", label: id, agent: "", readOnly: true, group: "both", instructions: words, x: 0, y: 0 });
writeFileSync(join(loops, "both-reviews.json"), JSON.stringify({ version: 11, name: "both-reviews", title: "Both reviews", max: 5, layout: "LR", start: "manual", nodes: [event("manual", "manual", 0), { id: "both", kind: "parallel", label: "both", join: "all", ...at(1) }, branch("code", "[[verdict done]]"), branch("security", "[[verdict changes turn=1]] [[verdict done turn=2]]"), end, { ...ask, label: "Fix the findings?" }, { ...work, id: "fix", label: "Fix the findings", instructions: "[[echo]]" }], edges: [e("a", "manual", "both"), e("b", "both", "end", "pass"), e("c", "both", "ask", "fail"), e("d", "ask", "fix", "pass"), e("f", "fix", "both")] }));
writeFileSync(join(loops, "just-commit.json"), JSON.stringify({ version: 11, name: "just-commit", title: "Just commit", max: 5, layout: "LR", start: "manual", nodes: [event("manual", "manual", 0), { id: "commit", kind: "action", do: "commit", label: "Commit changes", ...at(1) }], edges: [e("a", "manual", "commit")] }));
const git = (...args: string[]) => execFileSync("git", args, { cwd: proj, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
git("init", "-q");
git("config", "user.name", "t");
git("config", "user.email", "t@t");
git("add", "-A");
git("commit", "-qm", "init");
const snapshots = join(proj, ".explorer", "snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), proj, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });
const server = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env: { ...process.env, HOME: tmp, PERVIDERE_FAKE_AGENT: "1", PERVIDERE_SNAPSHOTS: snapshots }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
process.on("exit", () => {
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(tmp, { recursive: true, force: true });
});
await signIn(server, proj);

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1500, height: 900 }, deviceScaleFactor: outDir ? 2 : 1, httpCredentials: fixtureLogin(url) });
await trustWhenAsked(page);
const errors: string[] = [];
page.on("pageerror", (x) => errors.push(x.message));
// the commit its git hook refuses answers 400
page.on("console", (m) => m.type() === "error" && !/status of 400/.test(m.text()) && errors.push(m.text()));
let failures = 0;
const check = (cond: boolean, msg: string) => {
  if (!cond) failures++;
  console[cond ? "log" : "error"](`${cond ? "✓" : "✖"} ${msg}`);
};
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));
const seen = (l: ReturnType<typeof page.locator>, ms = 8000) => l.first().waitFor({ timeout: ms }).then(() => true, () => false);
const gone = (l: ReturnType<typeof page.locator>, ms = 8000) => l.first().waitFor({ state: "hidden", timeout: ms }).then(() => true, () => false);

const panel = page.getByRole("complementary", { name: "Claude" });
const row = panel.locator(".pv-mrow");
const box = panel.getByRole("textbox", { name: "Message to Claude" });
const effort = row.getByRole("button", { name: /^Effort:/ });
const flows = row.getByRole("button", { name: /^Run a flow/ });
const usage = row.getByRole("button", { name: /^Usage/ });
const dock = panel.getByRole("group", { name: "Review and fix needs your answer" });
const pick = async (name: string) => (await effort.click(), await page.getByRole("listbox", { name: "Effort" }).getByRole("option", { name: new RegExp(`^${name} `) }).click());
const type = async (text: string) => (await box.click(), await page.keyboard.type(text), await page.keyboard.press("Enter"));
const idle = () => panel.getByRole("button", { name: "Send (Enter)" }).waitFor({ timeout: 30000 });
const sent = async () => JSON.parse([...(await panel.getByRole("log").innerText()).matchAll(/fake-options (\{.*\})/g)].at(-1)?.[1] ?? "{}") as { effort?: string };
const menuHas = async (label: string) => {
  const it = await seen(page.getByRole("menuitem", { name: label, exact: true }), 3000);
  await page.keyboard.press("Escape");
  return it;
};

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 40000 });
  if (!(await panel.isVisible())) await page.getByRole("tab", { name: /^(Show )?Claude/ }).first().click();
  await box.waitFor();

  // ── effort and usage (IDE-72) ──
  check((await effort.getAttribute("aria-label")) === "Effort: Default", "IDE-72 nothing picked: the effort is the default");
  await effort.click();
  check((await page.getByRole("listbox", { name: "Effort" }).getByRole("option").count()) === 6, "IDE-72 Default and five levels");
  await shot("effort");
  await page.keyboard.press("Escape");
  await pick("High");
  await type("hello");
  await idle();
  check((await sent()).effort === "high", "IDE-72 a turn is sent with the effort picked");
  check(await seen(usage), "IDE-72 the usage is under the message box");
  check((await panel.getByRole("button", { name: /^Usage/ }).count()) === 1, "IDE-72 …and nowhere else in the panel");
  await usage.click();
  const pop = page.getByRole("dialog", { name: "Usage" });
  await pop.waitFor();
  check((await pop.boundingBox())!.y < (await usage.boundingBox())!.y, "IDE-72 its list opens upwards");
  await shot("usage");
  await page.keyboard.press("Escape");
  await effort.click({ button: "right" });
  check(await menuHas("Open AI settings"), "right-click on the effort");
  const bars = await effort.locator("svg, [class*=bars]").first().isVisible();
  await panel.getByRole("button", { name: /^New conversation/ }).click();
  check((await effort.getAttribute("aria-label")) === "Effort: Default", "IDE-72 a new conversation starts from the AI settings again");
  check(bars, "the level's bars show; its name is in the tooltip while the panel is narrow");

  await page.evaluate(() => (window as any).__pvAgent.getState().setEffort("xhigh"));
  await shot("extra");
  await page.evaluate(() => (window as any).__pvAgent.getState().setEffort(undefined));

  // ── the suggested message (IDE-94) ──
  await type("[[suggest run the tests]]");
  const tab = panel.getByRole("button", { name: "Use the suggestion (Tab)" });
  check(await seen(tab), "IDE-94 after an answer the box offers what may come next");
  check((await box.getAttribute("placeholder")) === "run the tests" && (await box.inputValue()) === "", "IDE-94 …in the empty box, not as text");
  await shot("suggested");
  await tab.click({ button: "right" });
  check(await menuHas("Stop suggesting messages"), "right-click on the suggestion");
  await box.click();
  await page.keyboard.type("x");
  check(await gone(tab, 2000), "IDE-94 it gives way to what's typed");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Tab");
  check((await box.inputValue()) === "run the tests" && (await box.evaluate((el) => el === document.activeElement)), "IDE-94 Tab writes it, and the box keeps the focus");
  await shot("suggested-taken");
  await page.keyboard.type(" again");
  const before = await panel.getByRole("log").innerText();
  check(!before.includes("run the tests again"), "IDE-94 nothing is sent by itself");
  await page.keyboard.press("Enter");
  check(await seen(panel.getByRole("log").getByText("run the tests again")), "IDE-94 Enter sends it, as changed");
  await idle();
  await type("[[suggest commit this]]");
  await seen(tab);
  await page.keyboard.press("Escape");
  check(await gone(tab, 2000), "IDE-94 Escape dismisses it");
  await page.keyboard.press("Tab");
  check((await box.inputValue()) === "", "IDE-94 …and Tab leaves the box again");
  await page.evaluate(() => (window as any).__pvAgent.getState().setSuggestNext(false));
  await type("[[suggest commit this]]");
  await idle();
  await page.waitForTimeout(800);
  check(!(await tab.isVisible()), "IDE-94 turned off, none is offered");
  await page.evaluate(() => (window as any).__pvAgent.getState().setSuggestNext(true));

  // ── flows (IDE-73) ──
  await flows.click();
  const list = page.getByRole("dialog", { name: "Flows" });
  const review = list.getByRole("option", { name: /Review and fix/ });
  check(await seen(review), "IDE-73 a flow with a Manual start is in the menu, beside its Commit start");
  check((await list.getByRole("option").count()) === 3 && /1 more flow starts only by itself/.test(await list.innerText()), "IDE-73 the one that only starts by itself isn't, and the menu says so");
  await review.click({ button: "right" });
  check(await menuHas("Open in the flow editor"), "right-click on a flow in the menu");
  if (!(await review.isVisible())) await flows.click();
  await shot("flows");
  await review.click();
  check(await seen(panel.getByRole("group", { name: "Flow armed" })), "IDE-73 picked: it runs with the next message");
  await flows.click();
  check((await review.getAttribute("aria-selected")) === "true", "IDE-73 …and is marked in the menu");
  await review.click();
  check(await gone(panel.getByRole("group", { name: "Flow armed" })), "IDE-73 picked again: it doesn't");

  // what an entry opens stays open when the menu closes
  await flows.click();
  await review.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Open in the flow editor", exact: true }).click();
  const editor = page.getByRole("dialog", { name: /^Flow: / });
  await page.waitForTimeout(1000);
  check(await editor.isVisible(), "right-click › Open in the flow editor opens it, and it stays");
  const edge = editor.getByRole("separator", { name: /^Resize the sidebar/ });
  const wide = async () => Number(await edge.getAttribute("aria-valuenow"));
  const b = (await edge.boundingBox())!;
  await page.mouse.move(b.x + 3, b.y + 200);
  await page.mouse.down();
  await page.mouse.move(b.x - 147, b.y + 200, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  check((await wide()) === 470, `IDE-126 the editor's right panel is dragged wider (${await wide()})`);
  await shot("editor-wide");
  await page.keyboard.press("Escape");
  await gone(editor);
  await flows.click();
  await review.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Open in the flow editor", exact: true }).click();
  await edge.waitFor();
  check((await wide()) === 470, "IDE-126 …and is that wide the next time");
  await edge.dblclick();
  check((await wide()) === 320, "IDE-126 a double-click brings its first width back");
  await page.keyboard.press("Escape");
  await gone(editor);
  await page.evaluate((root) => localStorage.setItem("pervidere.agentLoops", JSON.stringify({ [root]: [{ name: "Types pass", max: 3, until: { kind: "script", script: "pv-check" } }] })), proj);
  await flows.click();
  await list.getByRole("option", { name: /Types pass/ }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Save as a flow…" }).click();
  await page.waitForTimeout(1000);
  check(await editor.isVisible(), "a saved repeat › Save as a flow… opens it in the editor, and it stays");
  await page.keyboard.press("Escape");
  await gone(editor);
  await page.evaluate(() => localStorage.removeItem("pervidere.agentLoops"));

  // ── its question (IDE-74) ──
  await flows.click();
  await review.click();
  await panel.getByRole("group", { name: "Flow armed" }).waitFor();
  await type("Make the header stick");
  check(await seen(dock, 20000), "IDE-74 the flow's question is over the message box");
  check((await box.getAttribute("placeholder")) === "What should change?", "IDE-74 …and the box asks what should change");
  check((await page.locator(".pv-pill__card").count()) === 0, "IDE-74 the top bar's card doesn't open over it");
  await page.waitForTimeout(400);
  await shot("asks");
  const cut = await row.locator("select").evaluateAll((l) => l.map((x) => x.scrollWidth > x.clientWidth + 1));
  check(cut[0] === false, "IDE-72 the mode's name is whole; the agent's gives way");
  await dock.click({ button: "right" });
  check(await menuHas("Answer later"), "right-click on the question");
  await type("Only the first one");
  check(await seen(panel.getByText("Only the first one").first()), "IDE-74 what's typed is the answer");
  check(await seen(panel.getByText(/work · round 2/)), "IDE-74 …and the flow goes back to work on it");
  await dock.waitFor({ timeout: 20000 });
  await dock.getByRole("button", { name: /^Answer later/ }).click();
  check(await seen(panel.getByRole("article", { name: "Checkpoint ask" }).getByRole("button", { name: "Approve" })), "IDE-74 put aside, it waits in the conversation");
  await panel.getByRole("article", { name: "Checkpoint ask" }).getByRole("button", { name: "Approve" }).click();
  await idle();
  check(await gone(dock), "IDE-74 answered: the box is the chat's again");

  // changes asked for at a checkpoint that only has Approve
  await flows.click();
  await list.getByRole("option", { name: /^Both reviews/ }).click();
  await type("review it");
  const both = panel.getByRole("group", { name: "Both reviews needs your answer" });
  await both.waitFor({ timeout: 30000 });
  check(await seen(both.getByText('Or write below what to change: it goes to "Fix the findings"')), "IDE-124 the question says who gets the changes");
  await shot("asks-no-connection");
  await type("skip the merged code");
  await idle();
  const said = await panel.getByRole("log").innerText();
  check(/fake-prompt .*skip the merged code/.test(said) && /fake-prompt .*fix it/.test(said), "IDE-124 the fix gets the answer and the findings");
  check((said.match(/Passed after \d+ steps/g) ?? []).length === 2 && !/no connection says/.test(said), "IDE-124 …and the flow goes on to its end");

  // a commit that a git hook refuses
  writeFileSync(join(proj, ".git/hooks/pre-commit"), "#!/bin/sh\necho 'husky: checking' >&2\necho 'cookie.ts:252 no-unused-vars' >&2\nexit 1\n", { mode: 0o755 });
  writeFileSync(join(proj, "lib/hooked.ts"), "export const a = 1;\n");
  await flows.click();
  await list.getByRole("option", { name: /^Just commit/ }).click();
  await type("commit it");
  await panel.getByRole("group", { name: "Just commit needs your answer" }).getByRole("button", { name: "Commit", exact: true }).click({ timeout: 30000 });
  await idle();
  const output = panel.getByLabel("Output");
  check(await seen(output.filter({ hasText: "no-unused-vars" })), "IDE-125 what the hook said is under the refused commit");
  check((await panel.evaluate((p) => (p.closest("aside") ?? p).scrollHeight - (p.closest("aside") ?? p).clientHeight)) <= 1, "a long conversation scrolls in its list, and never pushes the panel's title away");
  await output.click({ button: "right" });
  check(await menuHas("Copy output"), "right-click on it");
  await shot("hook");

  // a run outside the chat
  await flows.click();
  await review.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Run now" }).click();
  await page.getByRole("radio", { name: /The project folder/ }).check();
  await page.getByRole("dialog").getByRole("button", { name: "Run", exact: true }).click();
  await page.waitForFunction(() => (window as any).__pvLoops.loop.getState().checkpoint, null, { timeout: 30000 });
  await page.waitForTimeout(300);
  await shot("run-open");
  check(!(await dock.isVisible()), "IDE-74 not while its run is open in Agents & flows, which has the question");
  await page.evaluate(() => (window as any).__pv.getState().leavePluginSpace());
  await page.waitForTimeout(400);
  if (!(await dock.isVisible())) await page.keyboard.press("Escape");
  check(await seen(dock), "IDE-74 a run outside the chat asks over the message box too");
  await shot("asks-run");
  await dock.getByRole("button", { name: "Approve" }).click();
  check(await gone(dock), "IDE-74 approved there");
} catch (x) {
  failures++;
  console.error(`✖ stopped: ${(x as Error).stack ?? x}`);
  await shot("failure");
}
if (errors.length) {
  failures++;
  console.error(`✖ console errors:\n${errors.join("\n")}`);
}
await browser.close();
console.log(failures ? `✖ ${failures} failed` : "All passed");
process.exit(failures ? 1 : 0);
