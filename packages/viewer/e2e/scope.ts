/**
 * "Save in" (project or user) for agents, skills and loops, end to end against the dev server with a
 * fake HOME: the Library form saves, moves and deletes an agent in ~/.claude; New flow saves a loop and
 * the loop editor moves a loop back to the project on Save.
 *
 *   PW_CHROMIUM_PATH=/opt/pw-browsers/chromium bun packages/viewer/e2e/scope.ts [screenshot dir]
 */
import { openFilter } from "./filterMenu.ts";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { placeOf } from "./place.ts";
import { chromium } from "playwright-core";
import { fixtureLogin, signIn, trustWhenAsked } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5263);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";
const t0 = Date.now();

// ── Setup: the fixture copy, its scan, the server ────────────────────────────────────────────────
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-scope-e2e-")));
const proj = join(tmp, "next-app");
// the server's home: user agents and loops go to its .claude, never the real one
const home = join(tmp, "home");
mkdirSync(home);
cpSync(join(repo, "packages/fixtures/next-app"), proj, { recursive: true, filter: (src) => !src.includes(".explorer") });
const pkg = JSON.parse(readFileSync(join(proj, "package.json"), "utf8"));
writeFileSync(join(proj, "package.json"), JSON.stringify({ ...pkg, packageManager: "bun@1", scripts: { ...pkg.scripts, "pv-check": "test -f pv-fixed.txt", test: "true" } }, null, 2) + "\n");
const git = (...args: string[]) => execFileSync("git", args, { cwd: proj, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
writeFileSync(join(proj, ".gitignore"), ".explorer/\n");
git("init", "-q");
git("add", "-A");
git("commit", "-qm", "init");
const snapshots = join(proj, ".explorer", "snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), proj, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env: { ...process.env, PERVIDERE_FAKE_AGENT: "1", PERVIDERE_SNAPSHOTS: snapshots, PERVIDERE_THREADS_DIR: join(tmp, "threads"), HOME: home }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
let serverLog = "";
server.stdout!.on("data", (d) => (serverLog += d));
server.stderr!.on("data", (d) => (serverLog += d));
process.on("exit", () => {
  if (keep) return console.log(`(KEEP=1: server pid ${server.pid} on ${url}, project ${proj})`);
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(tmp, { recursive: true, force: true });
});
await signIn(server, proj);

// ── The browser and helpers ──────────────────────────────────────────────────────────────────────
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, httpCredentials: fixtureLogin(url) });
await trustWhenAsked(page);
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
// a refused request logs "Failed to load resource"; those are judged by the 4xx list below instead
page.on("console", (m) => m.type() === "error" && !/^Failed to load resource: the server responded with a status of 4\d\d/.test(m.text()) && errors.push(m.text()));
const bad: string[] = [];
page.on("response", (r) => r.status() >= 400 && bad.push(`${r.status()} ${r.request().method()} ${r.url()}`));
let failures = 0;
const check = (cond: boolean, msg: string) => (cond ? console.log(`✓ ${msg}`) : (failures++, console.error(`✖ ${msg}`), (process.exitCode = 1)));
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));
await page.addInitScript(() => localStorage.getItem("pervidere.scanMerge") || localStorage.setItem("pervidere.scanMerge", "false"));
// the test's own commits would open What changed over the app
await page.addInitScript(() => localStorage.setItem("pervidere.whatChanged", "false"));

async function open() {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot && (window as any).__pvLoops, null, { timeout: 20000 });
  for (let t = 0, seen = false; t < 60; t++) {
    const phase = await page.evaluate(() => (window as any).__pv.getState().scan?.phase);
    if (phase) seen = true;
    if ((seen && ["typed", "failed", "cancelled"].includes(phase)) || (!seen && t >= 6)) break;
    await page.waitForTimeout(500);
  }
}
const panel = () => page.getByRole("complementary", { name: "Claude" });
const dialog = () => page.getByRole("dialog", { name: /^Flow: / });
const place = placeOf(page);
const loopsTab = () => place.open("Flows");
const closeDialog = async () => (await page.keyboard.press("Escape"), await dialog().waitFor({ state: "hidden" }));
const lib = () => place.main;
const userAgent = (n: string) => join(home, ".claude", "agents", `${n}.md`);
const projAgent = (n: string) => join(proj, ".claude", "agents", `${n}.md`);
const userLoop = (n: string) => join(home, ".claude", "loops", `${n}.json`);
const projLoop = (n: string) => join(proj, ".claude", "loops", `${n}.json`);
const until = async (f: () => boolean | Promise<boolean>, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(100)) if (await f()) return true;
  return f();
};

try {
  await open();
  await place.open("Agents");

  // ── an agent saved for the user ──
  await place.make("agent");
  check(await lib().getByRole("radio", { name: "This project" }).isChecked(), "S1 a new agent is saved in the project by default");
  await lib().getByRole("textbox", { name: /^Name/ }).fill("my-helper");
  await lib().getByRole("textbox", { name: "Description" }).fill("Helps everywhere");
  await lib().getByRole("radio", { name: "My user" }).click();
  check(await lib().getByText("In your ~/.claude/agents: yours, in every project.").isVisible(), "S1 the hint says where My user saves");
  await shot("1-agent-save-in");
  await lib().getByRole("button", { name: "Save" }).click();
  await place.side.getByRole("listitem", { name: "my-helper" }).waitFor();
  await lib().getByRole("heading", { level: 1, name: "my-helper" }).waitFor();
  check(existsSync(userAgent("my-helper")) && !existsSync(projAgent("my-helper")), "S1 saved in ~/.claude/agents, not the project");
  const row = place.side.getByRole("listitem", { name: "my-helper" });
  check((await row.textContent())?.includes("User") ?? false, "S1 the row is marked User");
  
  // ── a name in words: the ID follows it until it's written by hand ──
  {
    await place.make("agent");
    const name = lib().getByRole("textbox", { name: /^Name/ });
    const id = lib().getByRole("textbox", { name: /^ID/ });
    await name.fill("Checkout helper");
    check((await id.inputValue()) === "checkout-helper", "IDE-56 the ID is filled in from the name");
    await id.fill("cart");
    await name.fill("Checkout expert");
    check((await id.inputValue()) === "cart", "IDE-56 an ID written by hand stays");
    await shot("1b-name-and-id");
    await lib().getByRole("button", { name: "Make it from the name" }).click();
    check((await id.inputValue()) === "checkout-expert", "IDE-56 …until it's made from the name again");
    await lib().getByRole("textbox", { name: "Description" }).fill("Knows the checkout");
    await lib().getByRole("button", { name: "Save" }).click();
    const named = place.side.getByRole("listitem", { name: "Checkout expert" });
    await named.waitFor();
    check(readFileSync(projAgent("checkout-expert"), "utf8").includes("display_name: Checkout expert\n"), "IDE-56 the file has the ID, the name is in it");
    await named.click({ button: "right" });
    check(await page.getByRole("menuitem", { name: "Copy ID" }).isVisible(), "IDE-56 its menu copies the ID");
    await page.keyboard.press("Escape");
    await place.menu("Checkout expert", "Edit");
    check(!(await id.isEditable()) && (await name.isEditable()), "IDE-56 once saved, the name can be changed and the ID can't");
    await name.fill("Cart expert");
    await lib().getByRole("button", { name: "Save" }).click();
    await place.side.getByRole("listitem", { name: "Cart expert" }).waitFor();
    check(existsSync(projAgent("checkout-expert")) && !existsSync(projAgent("cart-expert")), "IDE-56 a new name leaves the file where it is");
    await shot("1c-named-row");
  }

  // ── moved to the project by Edit › Save in ──
  await place.menu("my-helper", "Edit");
  check(await lib().getByRole("radio", { name: "My user" }).isChecked(), "S2 the form shows where it is");
  await lib().getByRole("radio", { name: "This project" }).click();
  check(await lib().getByText("Save moves it from ~/.claude/agents to .claude/agents.").isVisible(), "S2 the hint says Save moves it");
  await shot("2-agent-move");
  await lib().getByRole("button", { name: "Save" }).click();
  check(await until(() => existsSync(projAgent("my-helper")) && !existsSync(userAgent("my-helper"))), "S2 moved: in the project, gone from ~/.claude");
  check(readFileSync(projAgent("my-helper"), "utf8").includes("description: Helps everywhere"), "S2 …with its text");

  // ── deleting a user agent names its file ──
  mkdirSync(join(home, ".claude", "agents"), { recursive: true });
  writeFileSync(userAgent("old-one"), "---\nname: old-one\ndescription: x\n---\nPrompt\n");
  // the Library reads the files again when it opens
  await place.open("Agents");
  await place.menu("old-one", "Delete…");
  check(await place.side.getByText("Delete old-one? This removes ~/.claude/agents/old-one.md.").isVisible(), "S3 Delete names the user file");
  await place.side.getByRole("button", { name: "Delete", exact: true }).click();
  check(await until(() => !existsSync(userAgent("old-one"))), "S3 the user agent is deleted");

  // ── a loop saved for the user ──
  await loopsTab();
  await place.make("flow");
  await place.main.getByRole("textbox", { name: "Name" }).fill("everywhere");
  await place.main.getByRole("radio", { name: "My user" }).click();
  await shot("3-new-loop");
  await place.main.getByRole("button", { name: "Create" }).click();
  await dialog().waitFor({ timeout: 15000 });
  await dialog().getByRole("button", { name: "Add an agent step" }).click();
  await dialog().getByRole("button", { name: "Back to the flow" }).click();
  const savedIn = dialog().getByRole("combobox", { name: "Saved in" });
  check((await savedIn.locator("option:checked").innerText()) === "My user", "S4 the editor shows Save in: My user");
  await dialog().getByRole("button", { name: "Save", exact: true }).click();
  await dialog().getByRole("status").filter({ hasText: "Saved" }).waitFor({ timeout: 5000 });
  check(existsSync(userLoop("everywhere")) && !existsSync(projLoop("everywhere")), "S4 the loop is saved in ~/.claude/loops");
  await shot("4-editor-user");

  // ── moved to the project by the editor ──
  await savedIn.selectOption({ label: "This project" });
  check(await dialog().getByText("· unsaved").isVisible(), "S5 changing Save in marks the loop unsaved");
  await dialog().getByRole("button", { name: "Save", exact: true }).click();
  const said = await dialog().getByRole("status").filter({ hasText: "Saved in" }).textContent({ timeout: 5000 }).catch(() => "");
  check(said === "Saved in .claude/loops", `S5 the editor says where it went (${said})`);
  check(existsSync(projLoop("everywhere")) && !existsSync(userLoop("everywhere")), "S5 moved: in the project, gone from ~/.claude");
  await closeDialog();

  // ── the list: both scopes, the same name allowed in each ──
  mkdirSync(join(home, ".claude", "loops"), { recursive: true });
  writeFileSync(userLoop("everywhere"), readFileSync(projLoop("everywhere")));
  await loopsTab();
  const rows = place.list("Flows").getByRole("listitem", { name: "everywhere" });
  await until(async () => (await rows.count()) === 2);
  check((await rows.count()) === 2 && (await rows.nth(0).textContent())!.includes("Project") && (await rows.nth(1).textContent())!.includes("User"), "S6 a project and a user loop of one name are both listed");
  await shot("5-loop-list");
  await rows.nth(1).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete…" }).click();
  check(await place.side.getByText("Delete everywhere? This removes ~/.claude/loops/everywhere.json.").isVisible(), "S6 Delete names the user file");
  await place.side.getByRole("button", { name: "Delete", exact: true }).click();
  check(await until(() => !existsSync(userLoop("everywhere")) && existsSync(projLoop("everywhere"))), "S6 only the user loop is deleted");

  // ── dozens of skills, agents and flows: found by a word, filtered, pinned (IDE-57) ──
  for (let i = 0; i < 40; i++) {
    const [dir, what] = i % 2 ? [join(proj, ".claude", "skills", `skill-${i}`), "the shop"] : [join(home, ".claude", "skills", `skill-${i}`), "every project"];
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "SKILL.md"), `---\nname: skill-${i}\ndescription: Helps with ${what}\nmetadata:\n  title: ${["Release checklist", "Code review", "Page speed", "Order states", "Translations"][i % 5]} ${i}\n---\n\nDo it.\n`);
  }
  await place.open("Skills");
  const names = () => place.side.locator(".pv-lib__name").allInnerTexts();
  check(await until(async () => (await names()).length === 41), `IDE-57 every skill is listed (${(await names()).length})`);
  const all = await names();
  check(JSON.stringify(all) === JSON.stringify([...all].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))), "IDE-57 …A to Z by name");
  await shot("6-many-skills");
  const from = async (name: RegExp) => (await openFilter(page, place.side)).getByRole("radiogroup", { name: "Where it comes from" }).getByRole("radio", { name }).click();
  await from(/^User/);
  check((await names()).length === 20 && (await place.side.getByRole("listitem").allInnerTexts()).every((t) => /User/.test(t)), "IDE-57 the User filter leaves the user's, each with its badge");
  await from(/^All/);
  await place.menu("Translations 9", "Pin to the top");
  check((await place.side.getByRole("list", { name: "Pinned skills" }).innerText()).includes("Translations 9") && (await names())[0] === "Translations 9", "IDE-57 a pinned one comes first");
  const find = place.side.getByRole("textbox", { name: "Find a flow, agent or skill" });
  await find.fill("review");
  check((await place.list("Agents").getByRole("listitem", { name: "Security reviewer" }).isVisible()) && (await place.list("Skills").getByRole("listitem", { name: "Code review 1", exact: true }).isVisible()), "IDE-57 one word finds agents and skills");
  await shot("7-found");
  await find.press("ArrowDown");
  await page.keyboard.press("Enter");
  check(await until(async () => (await place.main.getByRole("heading", { level: 1 }).innerText()).length > 0), "IDE-57 the arrow and Enter open the first one found");
  await find.press("Escape");
  // text typed in a page stays while another one is looked at
  await place.menu("Translations 9", "Edit");
  await place.main.getByRole("textbox", { name: "Instructions" }).fill("Half a thought");
  await shot("8-skill-page");
  await place.side.getByRole("listitem", { name: "Order states 3", exact: true }).locator(".pv-fl-row__main").click();
  check((await place.main.getByRole("textbox", { name: "Instructions" }).inputValue()) === "Do it.", "IDE-57 another skill's page");
  check(await place.side.getByRole("listitem", { name: "Translations 9" }).getByText("Not saved").isVisible(), "IDE-57 the first one's row says it isn't saved");
  await place.side.getByRole("listitem", { name: "Translations 9" }).locator(".pv-fl-row__main").click();
  check((await place.main.getByRole("textbox", { name: "Instructions" }).inputValue()) === "Half a thought", "IDE-57 what was typed is still there");
  // a built-in one is read, not changed
  await place.open("Agents");
  await place.side.getByRole("listitem", { name: "Explainer" }).locator(".pv-fl-row__main").click();
  check((await place.main.getByRole("textbox").count()) === 0 && (await place.main.getByRole("button", { name: "Duplicate" }).isVisible()), "IDE-57 a built-in agent is read, with Duplicate");
  await shot("9-builtin");
  await place.main.getByRole("button", { name: "Use in chat" }).click();
  check((await panel().getByRole("combobox", { name: "Agent" }).inputValue()) === "explainer", "IDE-57 Use in chat picks it there");
} catch (e) {
  failures++;
  console.error(`✖ stopped: ${(e as Error).stack ?? e}`);
  process.exitCode = 1;
  await shot("failure");
}
if (errors.length) check(false, `console errors:\n${errors.join("\n")}`);
check(!bad.length, `no 4xx / 5xx${bad.length ? `:\n${bad.join("\n")}` : ""}`);
await browser.close();
console.log(failures ? `✖ ${failures} failed` : `✔ scope e2e passed (${Math.round((Date.now() - t0) / 1000)} s)`);
if (failures && process.env.SHOW_LOG) console.error(serverLog.slice(-4000));
process.exit(process.exitCode ?? 0);
