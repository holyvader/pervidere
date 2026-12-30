/**
 * The assistants as plugins end to end, against the fake agent: Claude on, Codex and Gemini off until
 * turned on; the picker, a conversation handed from one to another, the names in menus; and with every
 * one off, nothing of them left (after a reload too).
 * Sets up its own fixture copy and dev server on PORT (default 5402), stopped at the end.
 * Run: PW_CHROMIUM_PATH=<chromium> bun packages/viewer/e2e/assistants.ts [screenshots dir]
 */
import { closeFilter, openFilter } from "./filterMenu.ts";
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { placeOf } from "./place.ts";
import { chromium } from "playwright-core";
import { fixtureLogin, signIn, trustWhenAsked } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5402);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";

// ── Setup: the fixture copy, its scan, the server ────────────────────────────────────────────────
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-assistants-e2e-")));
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
let serverLog = "";
server.stdout!.on("data", (d) => (serverLog += d));
server.stderr!.on("data", (d) => (serverLog += d));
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
await signIn(server, proj);

// ── The browser ──────────────────────────────────────────────────────────────────────────────────
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: outDir ? 2 : 1, httpCredentials: fixtureLogin(url) });
await trustWhenAsked(page);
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
const item = (name: string | RegExp) => page.getByRole("menuitem", { name });
const box = (who: string) => page.getByRole("textbox", { name: `Message to ${who}` });
const row = (name: string) => page.getByRole("listitem", { name, exact: true });
page.setDefaultTimeout(8000);
const sent: Record<string, unknown>[] = [];
page.on("request", (r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/agent" && sent.push(r.postDataJSON()));
const idle = () => page.waitForFunction(() => !(window as any).__pvAgent.getState().running, null, { timeout: 20000 });
const ready = async () => {
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot && (window as any).__pvAgent && (window as any).__pvPlugins?.getState().list, null, { timeout: 30000 });
  await page.waitForTimeout(800);
};
const settings = async (open: boolean) => {
  await page.evaluate((o) => (window as any).__pv.getState().setSettingsOpen(o, o ? "Plugins" : undefined), open);
  await (open ? row("Claude").waitFor() : row("Claude").waitFor({ state: "hidden" }));
};
/** Turns a plugin's switch, as the user does. */
const flip = async (name: string) => {
  await row(name).locator("label").last().click();
  await page.waitForTimeout(150);
};
const isOn = (name: string) => row(name).getByRole("checkbox").or(row(name).getByRole("switch")).first().isChecked();
/** The labels of the menu a right-click on `l` opens (closed again). */
const menuOf = async (l: ReturnType<typeof item>) => {
  await l.click({ button: "right" });
  await page.getByRole("menuitem").first().waitFor();
  const all = await page.getByRole("menuitem").allInnerTexts();
  await page.keyboard.press("Escape");
  await page.getByRole("menuitem").first().waitFor({ state: "hidden" });
  return all.join(" | ");
};
const file = () => page.locator('[role="treeitem"]').filter({ hasText: "package.json" }).first();
async function send(who: string, text: string) {
  await box(who).click();
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(150);
}
const pick = async (name: string) => {
  const box = page.getByRole("combobox", { name: "Assistant" });
  await box.selectOption({ label: name });
  check(((await box.boundingBox())?.width ?? 0) >= 90, `the picker has room for "${name}"`);
};

try {
  await page.goto(url);
  await ready();
  check(/Ask Claude/.test(await menuOf(file())), "A1 a file's menu asks Claude");
  await settings(true);
  check((await isOn("Claude")) && !(await isOn("Codex")) && !(await isOn("Gemini")), "A1 Claude is on, Codex and Gemini are off");
  const m = await menuOf(row("Claude").getByText("Claude", { exact: true }).first());
  check(/Turn off/.test(m) && /Look for Claude Code again/.test(m) && /Copy plugin id/.test(m) && !/Remove/.test(m), `A1 the row's menu (${m})`);
  await flip("Codex");
  await flip("Gemini");
  await row("Codex").getByText(/^Uses /).waitFor();
  check((await isOn("Codex")) && (await isOn("Gemini")) && (await row("Codex").getByText(/^Uses /).isVisible()), "A2 turned on, each says the tool it uses");
  await shot("plugins");
  await settings(false);

  // the picker, and a conversation handed over
  await page.getByRole("tab", { name: /^(Show )?Claude/ }).first().click();
  await send("Claude", "first, to Claude");
  await idle();
  check(sent.at(-1)!.engine === undefined && (await page.getByRole("combobox", { name: "Agent" }).isVisible()), "A3 Claude answers as before, with its agents");
  await pick("Codex");
  check((await box("Codex").getAttribute("placeholder")) === "Ask Codex to change the project" && (await page.getByRole("combobox", { name: "Agent" }).isVisible()), "A3 Codex picked: the box says so, with its agents");
  await send("Codex", "now you [[write made-by-codex.txt]]");
  await idle();
  check(sent.at(-1)!.engine === "codex" && sent.at(-1)!.resume === undefined, "A4 the message goes to Codex, not in Claude's session");
  check(await page.getByText("Codex goes on from here. It hasn't seen the messages above.").isVisible(), "A4 …and the conversation says what it doesn't know");
  await shot("codex");
  // Exercise the real card and reply endpoint without a signed-in account.
  const reply = page.waitForRequest("**/api/agent/permission");
  await page.route("**/api/agent/permission", (route) => route.fulfill({ json: { ok: true } }), { times: 1 });
  await page.evaluate(() => {
    const questions = [
      { id: "language", question: "Which language?", header: "Language", options: [{ label: "TypeScript", description: "Typed" }] },
      { id: "name", question: "Project name?", header: "Name", options: [], isSecret: true },
    ];
    (window as any).__pvAgent.setState((s: any) => ({ items: [...s.items, { kind: "permission", state: "waiting", tool: "AskUserQuestion", id: "question-test", questions, summary: "Questions", input: "Questions" }] }));
  });
  const question = page.getByRole("form", { name: "Questions from Codex" });
  check(await question.getByText("Send answers").isDisabled(), "Questions require an answer before sending");
  await question.getByRole("button", { name: /TypeScript/ }).click();
  const field = question.locator('input[type="password"]');
  await field.fill("test value");
  check(/Copy questions/.test(await menuOf(question.getByText("Which language?"))), "Questions have their own context menu");
  await question.getByText("Send answers").click();
  const response = (await reply).postDataJSON();
  check(response.id === "question-test" && response.message === JSON.stringify(["TypeScript", "test value"]), "The card sends both answers");
  await page.evaluate(() => (window as any).__pvAgent.setState((s: any) => ({ items: s.items.filter((it: any) => it.id !== "question-test") })));
  await send("Codex", "again");
  await idle();
  check(typeof sent.at(-1)!.resume === "string" && (await page.getByText("goes on from here").count()) === 1, "A4 the next one goes on in Codex's session");
  await page.getByRole("button", { name: "More options" }).click();
  const model = page.getByRole("combobox", { name: "Model" });
  await model.locator("option", { hasText: "Fake Codex" }).waitFor({ state: "attached" });
  check(!(await model.locator("option").allTextContents()).some((t) => /Opus|Sonnet/.test(t)), "A5 its models come from the tool");
  await model.selectOption({ label: "Fake Codex" });
  await page.keyboard.press("Escape");
  await send("Codex", "with a model");
  await idle();
  check(sent.at(-1)!.model === "fake-codex", "A5 …and the picked one is used");
  check(/Ask Codex/.test(await menuOf(file())) && !/Claude/.test(await menuOf(file())), "A6 menus ask Codex");
  // AI-2: the others that are on, one step away, in the menu and where new work starts
  await file().click({ button: "right" });
  check(await item("Ask another assistant").isVisible(), "A6 AI-2 a menu offers the others too");
  await item("Ask another assistant").hover();
  await item("Ask Gemini about this file").waitFor();
  check(await item("Ask Claude about this file").isVisible(), "A6 AI-2 each one that is on is there");
  await shot("ask-another");
  await item("Ask Gemini about this file").click();
  await box("Gemini").waitFor();
  check(/package\.json/.test(await page.evaluate(() => JSON.stringify([(window as any).__pvAgent.getState().refs, document.activeElement?.textContent, [...document.querySelectorAll("textarea")].map((t) => t.value)]))), "A6 AI-2 the file waits in Gemini's message box");
  await page.evaluate(() => (window as any).__pvAgent.setState({ refs: [] }));
  await box("Gemini").fill("");
  await page.getByRole("button", { name: "New thread" }).first().click();
  const newThread = page.getByRole("dialog", { name: /^New thread/ });
  await newThread.getByRole("combobox", { name: "Assistant" }).selectOption({ label: "Claude" });
  check(await newThread.getByPlaceholder("What should Claude do?").isVisible(), "A6 AI-2 a new thread's assistant is picked in its dialog");
  await shot("new-thread");
  await newThread.getByRole("button", { name: "Cancel" }).click();
  await box("Gemini").waitFor();
  await pick("Codex");
  check(await page.getByRole("button", { name: /^Codex · / }).isVisible(), "A6 the status bar names it");
  await pick("Gemini");
  check(!(await page.getByRole("combobox", { name: "Mode" }).locator("option").allTextContents()).includes("Auto"), "A6 Gemini has no Auto mode");
  await pick("Codex");

  // Codex's own agents and skills, in its own files
  const place = placeOf(page);
  const { side: library, main } = place;
  await place.open("Agents");
  check(await (await openFilter(page, library)).getByRole("radiogroup", { name: "Whose agents and skills" }).getByRole("radio", { name: "Codex" }).isChecked(), "B1 the library says whose it is");
  await closeFilter(page);
  await place.make("agent");
  await main.getByLabel("Name").fill("planner");
  await main.getByRole("textbox", { name: "Description" }).fill("Plans the work");
  await main.getByRole("radio", { name: "Read only" }).or(main.getByText("Read only", { exact: true })).first().click();
  await main.getByRole("textbox", { name: "Prompt" }).fill("Plan it first.\nThen stop.");
  await shot("codex-agent");
  await main.getByRole("button", { name: "Save" }).click();
  const planner = library.getByRole("listitem", { name: "planner" });
  await planner.waitFor();
  const toml = readFileSync(join(proj, ".codex/agents/planner.toml"), "utf8");
  check(toml.includes('sandbox_mode = "read-only"') && toml.includes("Plan it first.\nThen stop."), `B1 LIB-2 saved as Codex's own file (${toml})`);
  const itsMenu = await menuOf(planner);
  check(/Edit/.test(itsMenu) && /Add to Claude/.test(itsMenu) && /Add to Gemini/.test(itsMenu) && !/Add to Codex/.test(itsMenu), `B2 its menu gives it to the others (${itsMenu})`);
  await planner.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Add to Gemini" }).click();
  await page.getByText("planner added to Gemini.").first().waitFor();
  check(readFileSync(join(proj, ".gemini/agents/planner.md"), "utf8").includes("read_file"), "B2 LIB-3 in Gemini's own file, still read only");
  await place.open("Skills");
  await place.make("skill");
  await main.getByLabel("Name").fill("notes");
  await main.getByRole("textbox", { name: "Description" }).fill("Writes notes");
  await main.getByRole("textbox", { name: "Instructions" }).fill("Write in verse.");
  await main.getByRole("button", { name: "Save" }).click();
  await library.getByRole("listitem", { name: "notes" }).waitFor();
  check(readFileSync(join(proj, ".agents/skills/notes/SKILL.md"), "utf8").includes("Write in verse."), "B3 LIB-2 a skill in the folder Codex reads");
  await shot("codex-skills");
  await place.open("Agents");
  await place.menu("planner", "Edit");
  await main.getByRole("group", { name: "Skills" }).getByText("notes", { exact: true }).click();
  await shot("codex-role-skills");
  await main.getByRole("button", { name: "Save" }).click();
  await planner.waitFor();
  // (its row is there before the save too)
  const hasSkill = () => readFileSync(join(proj, ".codex/agents/planner.toml"), "utf8").includes("Skills of this role: notes.");
  for (let i = 0; i < 50 && !hasSkill(); i++) await page.waitForTimeout(100);
  check(hasSkill(), "B3 ENG-4 a role gets a skill, in its own file");
  await place.leave();
  await page.getByRole("combobox", { name: "Agent" }).selectOption({ label: "planner" });
  await box("Codex").fill("/");
  const slash = page.locator("#pv-slash-skills");
  await slash.getByText("notes").first().waitFor();
  check(!/compact|init/.test(await slash.innerText()), "B4 ENG-2 / lists its skills, none of Claude Code's commands");
  await box("Codex").fill("");
  await send("Codex", "/notes please");
  await idle();
  check(sent.at(-1)!.agent === "planner" && sent.at(-1)!.engine === "codex" && sent.at(-1)!.prompt!.toString().startsWith("/notes please"), "B4 ENG-1 the message goes with the role and the skill");
  await page.getByRole("combobox", { name: "Agent" }).selectOption({ label: "Default agent" });

  // a flow, its steps by Codex and then by Gemini
  mkdirSync(join(proj, ".claude/loops"), { recursive: true });
  const step = (id: string, more: object) => ({ id, kind: "agent", label: id, agent: "", instructions: `Do ${id}`, x: 0, y: 0, ...more });
  writeFileSync(join(proj, ".claude/loops/duo.json"), JSON.stringify({ version: 8, name: "duo", max: 2, layout: "LR", start: "plan", nodes: [step("plan", { agent: "planner", skill: "write-contracts" }), { id: "both", kind: "parallel", join: "all", label: "both", x: 0, y: 0 }, step("one", { group: "both", readOnly: true }), step("two", { group: "both", readOnly: true })], edges: [{ id: "e1", from: "plan", to: "both", when: "always" }] }));
  for (const [name, engine] of [["Codex", "codex"], ["Gemini", "gemini"]] as const) {
    await pick(name);
    await place.open("Flows");
    await place.menu("duo", "Run with a message…");
    const from = sent.length;
    await send(name, "go through it");
    for (let i = 0; i < 300 && sent.length < from + 3; i++) await page.waitForTimeout(100);
    await page.waitForFunction(() => !(window as any).__pvAgent.getState().loopAt, null, { timeout: 60_000 });
    const went = sent.slice(from);
    check(went.length === 3 && went.every((t) => t.engine === engine) && went[0]!.agent === "planner" && went.filter((t) => t.lane).length === 2 && String(went[0]!.prompt).startsWith("/write-contracts "), `B5 IDE-30 the flow's steps go to ${name} (${JSON.stringify(went.map((t) => [t.engine, t.agent, t.lane]))})`);
    await shot(`flow-${engine}`);
  }
  await pick("Codex");

  // working: it can't be turned off
  await send("Codex", "slow [[sleep 4000]]");
  await settings(true);
  await flip("Codex");
  check((await isOn("Codex")) && (await page.getByText("Codex is working: stop it first").isVisible()), "A7 an assistant that works stays on, and says why");
  await settings(false);
  await idle();

  // every one off
  await place.leave();
  await settings(true);
  for (const n of ["Claude", "Codex", "Gemini"]) await flip(n);
  await page.getByRole("button", { name: "Appearance" }).click();
  check(!(await page.getByRole("button", { name: "Assistants" }).isVisible()), "A8 all off: Settings has no Assistants section");
  await page.keyboard.press("Escape");
  const nothing = async (when: string) => {
    await page.waitForTimeout(300);
    const left = await page.evaluate(() => [...document.querySelectorAll("button, [role=tab], aside, textarea")].filter((e) => (e as HTMLElement).offsetParent && /\b(Claude|Codex|Gemini)\b/.test(`${e.getAttribute("aria-label") ?? ""} ${e.getAttribute("title") ?? ""} ${(e as HTMLElement).tagName === "ASIDE" ? "" : e.textContent}`)).map((e) => e.outerHTML.slice(0, 120)));
    check(left.length === 0, `A8 ${when}: no button, tab, panel or box of an assistant (${left.join("; ")})`);
    check(!/Ask|Claude/.test(await menuOf(file())), `A8 ${when}: a file's menu has no Ask`);
    await page.keyboard.press("Control+Alt+i");
    check((await page.locator("[data-ai-panel]").count()) === 0, `A8 ${when}: its key opens nothing`);
  };
  await nothing("all off");
  // the left bar keeps the flows, as they run a project's own steps too
  await page.getByRole("tab", { name: /^Flows/ }).click();
  const flowsOnly = page.getByRole("region", { name: "Flows", exact: true });
  await flowsOnly.getByRole("listitem", { name: "duo" }).waitFor();
  await page.waitForTimeout(500);
  check((await flowsOnly.getByRole("radiogroup", { name: "Show" }).count()) === 0 && (await main.getByRole("textbox", { name: "Name" }).count()) === 0, "A8 IDE-57 all off: the place in the left bar is Flows alone");
  await shot("all-off-flows");
  await page.getByRole("tab", { name: /^Flows/ }).click();
  await shot("all-off");
  await page.reload();
  await ready();
  await nothing("after a reload");

  // and back, where the conversation was
  await settings(true);
  await flip("Codex");
  await settings(false);
  await page.getByRole("tab", { name: /^(Show )?Codex/ }).first().click();
  await box("Codex").waitFor();
  await page.getByText("first, to Claude").first().waitFor();
  check((await box("Codex").isVisible()) && (await page.getByText("first, to Claude").first().isVisible()) && !(await page.getByRole("combobox", { name: "Assistant" }).isVisible()), "A9 only Codex on: its panel, the conversation kept, nothing to pick");
  await settings(true);
  await page.getByText("Turn all plugins off").click();
  await page.waitForTimeout(200);
  await settings(false);
  await nothing("all plugins off");
  check(errors.length === 0, `no errors in the console (${errors.join("; ")}${bad.length ? ` · ${bad.join("; ")}` : ""})`);
} catch (e) {
  fail((e as Error).message);
  await shot("failed");
} finally {
  await browser.close();
}
console.log(failures ? `${failures} failed` : "All passed");
process.exit(failures ? 1 : 0);
