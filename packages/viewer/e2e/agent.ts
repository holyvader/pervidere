/**
 * Headless end-to-end test of the Claude panel against the fake agent (PERVIDERE_FAKE_AGENT=1): no login.
 * It sets everything up itself: a copy of packages/fixtures/next-app in a temp folder (git repo, a
 * `pv-check` script, `packageManager: bun@1`), scanned with --no-merge, and a dev server on PORT
 * (default 5199) with PERVIDERE_FAKE_AGENT=1 — stopped at the end (its process group).
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/agent.ts [outDir]
 * It walks the acceptance steps of F0–F9 (spec-v2) by role and label, with real keystrokes, and fails
 * on any console error. KEEP=1 leaves the server and the folder for a look afterwards.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5199);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";

// ── Setup: the fixture copy, its scan, the server ────────────────────────────────────────────────
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-agent-e2e-")));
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
for (let i = 0; i < 100; i++) {
  try {
    if ((await fetch(`${url}api/agent`)).ok) break;
  } catch {
    /* not yet */
  }
  await Bun.sleep(200);
}

// ── The browser ──────────────────────────────────────────────────────────────────────────────────
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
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

const store = <T,>(read: string) => page.evaluate((r) => new Function("s", `return ${r}`)((window as any).__pv.getState()), read) as Promise<T>;
async function open() {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 20000 });
  // the start's quiet refresh: let it finish so the snapshot isn't swapped mid-step
  for (let t = 0, seen = false; t < 60; t++) {
    const phase = await store<string | undefined>("s.scan?.phase");
    if (phase) seen = true;
    if ((seen && ["typed", "failed", "cancelled"].includes(phase!)) || (!seen && t >= 6)) break;
    await page.waitForTimeout(500);
  }
}
const panel = () => page.getByRole("complementary", { name: "Claude" });
const log = () => panel().getByRole("log", { name: "Conversation with Claude" });
const box = () => panel().getByRole("textbox", { name: "Message to Claude" });

async function openPanel() {
  if (await panel().isVisible().catch(() => false)) return;
  await page.getByRole("button", { name: /^Claude \(/ }).click();
  await box().waitFor({ timeout: 10000 });
}
/** Types a message with real keystrokes and sends it with Enter. */
async function type(text: string) {
  await box().click();
  await page.keyboard.type(text, { delay: 2 });
  await page.keyboard.press("Enter");
}
/** Waits until no turn (or loop) runs. */
async function idle(timeout = 30000) {
  await panel().getByRole("button", { name: "Send (Enter)" }).waitFor({ timeout });
  await page.waitForTimeout(300);
}
async function send(text: string) {
  await type(text);
  await panel().getByRole("button", { name: /^Stop/ }).waitFor({ timeout: 5000 }).catch(() => {});
  await idle();
}
/** Every `fake-options` the conversation shows, parsed. */
async function allOptions(): Promise<Record<string, unknown>[]> {
  const text = await log().innerText();
  return [...text.matchAll(/fake-options (\{.*\})/g)].map((m) => JSON.parse(m[1]!));
}
const lastOptions = async () => (await allOptions()).at(-1) ?? {};
const history = async () => (await (await fetch(`${url}api/agent/history?path=${encodeURIComponent(proj)}`)).json()) as { current?: { sessionId?: string } };
async function newConversation() {
  const b = panel().getByRole("button", { name: /^New conversation/ });
  if (await b.isEnabled()) await b.click();
}
const MODE_IDS = { Ask: "ask", Plan: "plan", "Ask before edits": "default", Edit: "edit", Auto: "auto", Bypass: "bypass" } as const;
async function pickMode(m: keyof typeof MODE_IDS) {
  await panel().getByRole("combobox", { name: "Mode" }).selectOption(MODE_IDS[m]);
}
async function moreOptions() {
  const pop = page.getByRole("dialog", { name: "Model" });
  if (!(await pop.isVisible().catch(() => false))) await panel().getByRole("button", { name: "More options" }).click();
  await pop.waitFor();
  return pop;
}
async function closeMore() {
  await page.keyboard.press("Escape");
  await page.getByRole("dialog", { name: "Model" }).waitFor({ state: "hidden" }).catch(() => {});
  await page.getByRole("dialog", { name: "Repeat until" }).waitFor({ state: "hidden" }).catch(() => {});
}
/** "Repeat until…": the loop's own button before "…". */
async function loopOptions() {
  const pop = page.getByRole("dialog", { name: "Repeat until" });
  if (!(await pop.isVisible().catch(() => false))) await panel().getByRole("button", { name: /^Repeat until…/ }).click();
  await pop.waitFor();
  return pop;
}
const pill = () => page.getByRole("group", { name: "Claude activity" });
const setView = (v: string) => page.evaluate((m) => (window as any).__pv.getState().setViewMode(m), v);

try {
  await open();
  // ── F0: the fake agent ──────────────────────────────────────────────────────────────────────────
  const status = (await (await fetch(`${url}api/agent`)).json()) as { claude: string; fake?: boolean };
  check(status.claude === "fake" && status.fake === true, "F0.1 GET /api/agent says the fake agent");
  await openPanel();
  await panel().getByText("Fake agent").waitFor({ timeout: 5000 }).catch(() => {});
  check(await panel().getByText("Fake agent").isVisible(), "F0.1 the panel header shows the Fake agent badge");
  await send("hello");
  const hello = await log().innerText();
  check(/fake-options \{/.test(hello) && /\bDone\b/.test(hello), "F0.2 hello → a fake-options line and Done");

  // ── F6: mode and model ─────────────────────────────────────────────────────────────────────────
  await pickMode("Ask");
  await send("hi in ask");
  {
    const o = await lastOptions();
    const tools = (o.disallowedTools as string[]) ?? [];
    check(o.permissionMode === "default" && ["Edit", "Bash"].every((t) => tools.includes(t)) && !tools.includes("AskUserQuestion"), `F6.1 Ask → default, Edit/Bash disallowed, questions allowed (${JSON.stringify(o)})`);
  }
  await pickMode("Edit");
  await send("hi in edit");
  {
    const o = await lastOptions();
    check(o.permissionMode === "acceptEdits" && !((o.disallowedTools as string[]) ?? []).length, "F6.2 Edit → acceptEdits, nothing disallowed");
  }
  // Claude Code's modes: Ask before edits asks for each edit; Auto; Bypass only once allowed in Settings
  await pickMode("Ask before edits");
  {
    const asked = panel().getByRole("button", { name: /^Deny/ });
    await type("one edit [[write asked-edit.txt]]");
    await asked.waitFor({ timeout: 10000 }).catch(() => {});
    check(await asked.isVisible().catch(() => false), "M1 Ask before edits → the edit waits for Allow/Deny");
    await asked.click().catch(() => {});
    await idle();
    check(!existsSync(join(proj, "asked-edit.txt")) && (await lastOptions()).permissionMode === "default", "M1 …denied: not written, permissionMode default");
  }
  await pickMode("Auto");
  await send("hi in auto");
  check((await lastOptions()).permissionMode === "auto", "M2 Auto → permissionMode auto");
  await send("[[ranas default]] auto, but not available");
  check(await log().getByText(/Claude Code ran in Ask before edits, not Auto/).isVisible().catch(() => false), "M3 a mode Claude Code didn't start in is said in the conversation");
  {
    const modeSelect = panel().getByRole("combobox", { name: "Mode" });
    check((await modeSelect.locator("option[value=bypass]").count()) === 0, "M4 Bypass permissions isn't offered by default");
    await page.evaluate(async () => (await import("/src/lib/agent.ts" as string)).useAgent.getState().setAllowBypass(true));
    check((await modeSelect.locator("option[value=bypass]").count()) === 1, "M4 …and is once allowed");
    await pickMode("Bypass");
    check(await panel().getByRole("note").getByText(/Bypass permissions: Claude edits and runs commands without asking/).isVisible().catch(() => false), "M5 Bypass shows a warning above the composer");
    await send("[[bash ls]]");
    const o = await lastOptions();
    check(o.permissionMode === "bypassPermissions" && o.allowDangerouslySkipPermissions === true && (await panel().getByRole("button", { name: /^Allow/ }).count()) === 0, `M5 …bypassPermissions + allowDangerouslySkipPermissions, no question (${JSON.stringify(o)})`);
    await page.evaluate(async () => (await import("/src/lib/agent.ts" as string)).useAgent.getState().setAllowBypass(false));
    check((await modeSelect.inputValue()) === "edit", "M4 turning it off goes back to Accept edits");
  }
  await pickMode("Edit");
  {
    const pop = await moreOptions();
    await pop.getByRole("combobox", { name: "Model" }).selectOption("opus");
    await closeMore();
    await send("with opus");
    check((await lastOptions()).model === "opus", "F6.3 Model opus → \"model\":\"opus\"");
  }
  await newConversation();
  await send("one");
  await send("two");
  {
    await panel().getByRole("button", { name: /^Usage/ }).click();
    const spent = page.getByRole("dialog", { name: "Usage" }).getByText("$0.02");
    await spent.waitFor({ timeout: 3000 }).catch(() => {});
    check(await spent.isVisible(), "F6.4 two turns → the usage dropdown shows $0.02");
    await page.keyboard.press("Escape");
  }
  await shot("f6-panel");

  // ── F3: the agent picker ───────────────────────────────────────────────────────────────────────
  {
    const picker = panel().getByRole("combobox", { name: "Agent" });
    const names = await picker.locator("option").allTextContents();
    check(["Default agent", "Explainer", "Reviewer", "Security reviewer", "Accessibility reviewer", "Refactorer", "Test writer"].every((n) => names.includes(n)) && names.length === 7, `F3.1 the picker lists Default agent + 6 built-ins (${names.join(", ")})`);
    await picker.selectOption("reviewer");
    await send("review please");
    check((await lastOptions()).agent === "reviewer", "F3.2 reviewer picked → \"agent\":\"reviewer\"");
    const bubble = log().getByText("review please").locator("..");
    check((await bubble.innerText()).includes("reviewer"), "F3 the user bubble shows the agent chip");
    mkdirSync(join(proj, ".claude", "agents"), { recursive: true });
    writeFileSync(join(proj, ".claude", "agents", "my-agent.md"), "---\nname: my-agent\ndescription: Mine\n---\nDo things.\n");
    await picker.focus();
    await page.waitForTimeout(600);
    check((await picker.locator("option").allTextContents()).includes("my-agent"), "F3.3 a new .claude/agents file is listed on reopening the picker");
    await picker.selectOption("");
    const bad = (await fetch(`${url}api/agent`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: proj, prompt: "x", agent: "--x" }) })).status;
    check(bad === 400, "F3.4 agent \"--x\" → 400");
  }

  // ── F4: the Library — agents ───────────────────────────────────────────────────────────────────
  {
    const lib = () => panel().getByRole("region", { name: "Agents and skills" });
    await panel().getByRole("button", { name: "Agents & skills" }).click();
    await lib().waitFor();
    const agents = lib().getByRole("list", { name: "Agents" });
    await agents.getByRole("listitem", { name: "Reviewer", exact: true }).waitFor();
    check((await agents.getByRole("listitem", { name: "Reviewer", exact: true }).getByRole("button", { name: /^Delete/ }).count()) === 0, "F4.4 built-ins show no Delete");
    const fill = async (label: string, text: string) => {
      const f = lib().getByRole("textbox", { name: new RegExp(`^${label}`) });
      await f.click();
      await page.keyboard.press("ControlOrMeta+A");
      await page.keyboard.type(text, { delay: 1 });
    };
    // a bad name: refused in the form
    await lib().getByRole("button", { name: "New agent" }).click();
    await fill("ID", "../x");
    await lib().getByRole("button", { name: "Save" }).click();
    check(await lib().getByText("Lowercase letters, digits and dashes, starting with a letter or digit.").first().isVisible(), "F4.5 ID ../x rejected in the form");
    const api = await fetch(`${url}api/agent/library/save`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: proj, kind: "agent", create: true, name: "../x", description: "", prompt: "" }) });
    check(api.status === 400, "F4.5 …and by the API (400)");
    await fill("ID", "doc-writer");
    await fill("Name", "doc-writer");
    await fill("Description", "Writes the docs");
    await fill("Prompt", "You write documentation.");
    await lib().getByRole("button", { name: "Save" }).click();
    await agents.getByRole("listitem", { name: "doc-writer" }).waitFor({ timeout: 5000 }).catch(() => {});
    const file = join(proj, ".claude", "agents", "doc-writer.md");
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    check(text === "---\nname: doc-writer\ndescription: Writes the docs\n---\n\nYou write documentation.\n", `F4.1 doc-writer saved with its frontmatter and body (${JSON.stringify(text)})`);
    check(await agents.getByRole("listitem", { name: "doc-writer" }).isVisible(), "F4.1 …listed");
    await panel().getByRole("button", { name: "Back to the conversation" }).click();
    check((await panel().getByRole("combobox", { name: "Agent" }).locator("option").allTextContents()).includes("doc-writer"), "F4.1 …and in the picker");
    await panel().getByRole("button", { name: "Agents & skills" }).click();
    // edit the description
    await agents.getByRole("listitem", { name: "doc-writer" }).getByRole("button", { name: "Edit doc-writer" }).click();
    check(!(await lib().getByRole("textbox", { name: /^ID/ }).isEditable()), "F4 the ID is read-only when editing");
    await fill("Description", "Writes better docs");
    await lib().getByRole("button", { name: "Save" }).click();
    await agents.waitFor();
    await page.waitForTimeout(300);
    check(readFileSync(file, "utf8").includes("description: Writes better docs\n"), "F4.2 editing the description updates the file");
    // the same name again: already exists
    const before = readFileSync(file, "utf8");
    await lib().getByRole("button", { name: "New agent" }).click();
    await fill("Name", "doc-writer");
    await fill("Description", "Other");
    allowed.push(/status of 409/);
    await lib().getByRole("button", { name: "Save" }).click();
    await lib().getByText("An agent with the ID doc-writer already exists in this project.").waitFor({ timeout: 5000 }).catch(() => {});
    check(await lib().getByText("An agent with the ID doc-writer already exists in this project.").isVisible(), "F4.6 creating doc-writer again → already exists");
    check(readFileSync(file, "utf8") === before, "F4.6 …the file unchanged");
    await lib().getByRole("button", { name: "Cancel" }).click();
    // delete
    await agents.getByRole("listitem", { name: "doc-writer" }).getByRole("button", { name: "Delete doc-writer" }).click();
    await agents.getByText("Delete doc-writer? This removes .claude/agents/doc-writer.md.").waitFor();
    await agents.getByRole("button", { name: "Delete", exact: true }).click();
    await agents.getByRole("listitem", { name: "doc-writer" }).waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
    check(!existsSync(file), "F4.3 Delete → the file is gone");
    await shot("f4-library");

    // ── F5: skills ───────────────────────────────────────────────────────────────────────────────
    await lib().getByRole("radiogroup", { name: "Show" }).getByRole("radio", { name: "Skills" }).click();
    const skills = lib().getByRole("list", { name: "Skills" });
    for (const [name, desc] of [["greet", "Says hello"], ["other", "Something else"]]) {
      await lib().getByRole("button", { name: "New skill" }).click();
      await fill("Name", name!);
      await fill("Description", desc!);
      await fill("Instructions", `Do the ${name} thing.`);
      await lib().getByRole("button", { name: "Save" }).click();
      await skills.getByRole("listitem", { name: name! }).waitFor({ timeout: 5000 });
    }
    // a starting point fills in the form; saved only with Save
    await lib().getByRole("button", { name: "New skill" }).click();
    await lib().getByRole("combobox", { name: "Start from" }).selectOption({ label: "Security check (OWASP Top 10)" });
    check((await lib().getByRole("textbox", { name: /^ID/ }).inputValue()) === "security-check" && /A01 Broken Access Control/.test(await lib().getByRole("textbox", { name: /^Instructions/ }).inputValue()), "IDE-29 Start from: the security check fills in the form");
    await shot("f5-start-from");
    check(!existsSync(join(proj, ".claude", "skills", "security-check")), "IDE-29 …and nothing is saved yet");
    await lib().getByRole("button", { name: "Cancel" }).click();
    const skill = readFileSync(join(proj, ".claude", "skills", "greet", "SKILL.md"), "utf8");
    check(skill.startsWith("---\nname: greet\ndescription: Says hello\n---\n"), "F5.1 greet → SKILL.md with name/description frontmatter; listed");
    await panel().getByRole("button", { name: "Back to the conversation" }).click();
    await send("skills all on");
    check(!("skillOverrides" in (await lastOptions())), "F5.2 all on → no skillOverrides");
    await panel().getByRole("button", { name: "Agents & skills" }).click();
    await lib().getByRole("radiogroup", { name: "Show" }).getByRole("radio", { name: "Skills" }).click();
    await skills.getByRole("listitem", { name: "greet" }).getByLabel("Use skill greet").click({ force: true });
    await panel().getByRole("button", { name: "Back to the conversation" }).click();
    await send("greet off");
    check(JSON.stringify((await lastOptions()).skillOverrides) === '{"greet":"off"}', "F5.3 greet off → \"skillOverrides\":{\"greet\":\"off\"}, nothing about other");
    await open();
    await openPanel();
    await send("after reload");
    check(JSON.stringify((await lastOptions()).skillOverrides) === '{"greet":"off"}', "F5.3 …and after a reload");
    await panel().getByRole("button", { name: "Agents & skills" }).click();
    await lib().getByRole("radiogroup", { name: "Show" }).getByRole("radio", { name: "Skills" }).click();
    await skills.getByRole("listitem", { name: "greet" }).getByLabel("Use skill greet").click({ force: true });
    await skills.getByRole("button", { name: "Use greet" }).click();
    await box().waitFor();
    check((await box().inputValue()) === "/greet ", `F5.4 Use puts "/greet " in the textbox (${JSON.stringify(await box().inputValue())})`);
    await page.keyboard.type("hi");
    check((await box().inputValue()) === "/greet hi", `F5.4 …the caret after it: typing goes on from there (${JSON.stringify(await box().inputValue())})`);
    await box().fill("");
  }

  // ── Fix round 2: entries named unlike their file, or with names a turn can't send ───────────────
  {
    const lib = () => panel().getByRole("region", { name: "Agents and skills" });
    const agentsDir = join(proj, ".claude", "agents");
    mkdirSync(agentsDir, { recursive: true });
    const foo = join(agentsDir, "foo.md");
    writeFileSync(foo, "---\nname: bar\ndescription: Renamed\n---\nX\n");
    writeFileSync(join(agentsDir, "My Agent.md"), "---\ndescription: Spaced\n---\nX\n");
    const mySkill = join(proj, ".claude", "skills", "MySkill");
    mkdirSync(mySkill, { recursive: true });
    writeFileSync(join(mySkill, "SKILL.md"), "---\ndescription: No name\n---\nX\n");
    await panel().getByRole("button", { name: "Agents & skills" }).click();
    await lib().waitFor();
    const agents = lib().getByRole("list", { name: "Agents" });
    await agents.getByRole("listitem", { name: "bar" }).waitFor({ timeout: 5000 });
    await agents.getByRole("listitem", { name: "bar" }).getByRole("button", { name: "Edit bar" }).click();
    const desc = lib().getByRole("textbox", { name: /^Description/ });
    await desc.click();
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.type("Edited", { delay: 1 });
    await lib().getByRole("button", { name: "Save" }).click();
    await agents.waitFor();
    await page.waitForTimeout(300);
    check(readFileSync(foo, "utf8") === "---\nname: bar\ndescription: Edited\n---\nX\n" && !existsSync(join(agentsDir, "bar.md")), `R2 Edit of "bar" (in foo.md) writes foo.md (${JSON.stringify(readFileSync(foo, "utf8"))})`);
    check(/unusable name/.test(await agents.getByRole("listitem", { name: "My Agent" }).innerText()), "R2 an agent whose name a turn can't send is flagged in the Library");
    await agents.getByRole("listitem", { name: "bar" }).getByRole("button", { name: "Delete bar" }).click();
    check(await agents.getByText("Delete bar? This removes .claude/agents/foo.md.").isVisible(), "R2 Delete names the file it removes (foo.md)");
    await agents.getByRole("button", { name: "Delete", exact: true }).click();
    await agents.getByRole("listitem", { name: "bar" }).waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
    check(!existsSync(foo), "R2 Delete of \"bar\" removes foo.md");
    await lib().getByRole("radiogroup", { name: "Show" }).getByRole("radio", { name: "Skills" }).click();
    const row = lib().getByRole("list", { name: "Skills" }).getByRole("listitem", { name: "MySkill" });
    await row.waitFor({ timeout: 5000 });
    check(/unusable name/.test(await row.innerText()) && (await row.getByRole("button", { name: "Use MySkill" }).isDisabled()), "R2 a skill whose name a turn can't send is flagged, Use disabled");
    check(await row.getByLabel("Use skill MySkill").isDisabled(), "R2 …and it can't be switched off");
    await panel().getByRole("button", { name: "Back to the conversation" }).click();
    check(!(await panel().getByRole("combobox", { name: "Agent" }).locator("option").allTextContents()).includes("My Agent"), "R2 the picker doesn't offer \"My Agent\"");
    // an old setting with a name the servers refuse: left out of the turn, which still runs
    await page.evaluate((root) => localStorage.setItem("pervidere.agentSkillsOff", JSON.stringify({ [root]: ["greet", "MySkill"] })), proj);
    await open();
    await openPanel();
    await send("invalid names");
    check(JSON.stringify((await lastOptions()).skillOverrides) === '{"greet":"off"}', `R2 a turn with an unsendable name switched off still runs, without it (${JSON.stringify(await lastOptions())})`);
    await page.evaluate(() => localStorage.removeItem("pervidere.agentSkillsOff"));
    await open();
    await openPanel();
    rmSync(join(agentsDir, "My Agent.md"));
    rmSync(mySkill, { recursive: true });
  }

  // ── F1: follow Claude (Diagram, Code, Render tree) ─────────────────────────────────────────────
  const activeTab = () => page.locator('[role="tab"][aria-selected="true"] .pv-codev__tab-name').first().textContent().catch(() => null);
  const until = async (fn: () => Promise<boolean>, ms: number) => {
    for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(100)) if (await fn()) return true;
    return false;
  };
  {
    await newConversation();
    await pickMode("Edit");
    await setView("diagram");
    await page.evaluate(() => (window as any).__pv.getState().addNodes(["components/TodoItem.tsx#TodoItem"], { fit: true }));
    await page.waitForTimeout(800);
    await type("[[write components/TodoItem.tsx]] [[sleep 2500]]");
    let pillText = "";
    const editing = await until(async () => {
      pillText = (await pill().innerText().catch(() => "")) ?? "";
      return (await page.locator('[data-ai="editing"]').count()) > 0 && /Claude is editing TodoItem\.tsx/.test(pillText);
    }, 4000);
    check(editing || (await page.locator('[data-ai="editing"]').count()) > 0, "F1.1 the diagram marks the node of the file Claude is editing (data-ai=editing)");
    check(/Claude is editing TodoItem\.tsx/.test(pillText), `F1.2 the status pill says "Claude is editing TodoItem.tsx" (${JSON.stringify(pillText)})`);
    await shot("f1-diagram");
    await idle();
    check((await page.locator('[data-ai="editing"]').count()) === 0, "F1.1 …and the mark goes when the turn ends");
    check((await page.getByRole("region", { name: "Claude's changes" }).count()) === 0, "F1.5 no bar over the app for Claude's changes");
    check((await page.locator(".react-flow__node [data-change]").count()) > 0, "F1.5 …the diagram marks what changed");
    // the diagram's Outline picker, and the same in the empty diagram's menu: the changed lines in the tooltip
    const outline = page.locator('[data-panel="diagram"]').getByRole("combobox", { name: /^Outline/ });
    const tip = async () => {
      await page.mouse.move(5, 5);
      await page.waitForTimeout(400);
      await page.locator(".react-flow__node .pv-frame[data-change]").first().hover({ position: { x: 60, y: 20 } });
      await page.locator(".pv-tip").waitFor({ timeout: 3000 }).catch(() => {});
      return page.locator(".pv-tip__diff").count();
    };
    check((await outline.inputValue()) === "changed" && (await tip()) === 0, "F1.7 Outline: Changed → the usual tooltip");
    await outline.selectOption("diff");
    check((await outline.inputValue()) === "diff" && (await tip()) === 1, "F1.7 Outline: Changed + diff → the tooltip shows the changed lines");
    await shot("f1-diff-tooltip");
    await page.mouse.move(5, 5);
    await page.waitForTimeout(400);
    await page.locator(".react-flow__pane").click({ button: "right", position: { x: 12, y: 12 } });
    await page.getByRole("menuitem", { name: "Hide diff in tooltips" }).click();
    check((await outline.inputValue()) === "changed", "F1.7 …and the empty diagram's menu turns it off");
    check((await log().getByRole("group", { name: "1 file changed" }).count()) >= 1, "F1.5 the turn's card lists 1 changed file");
    check((await panel().getByRole("button", { name: /^Claude changed/ }).count()) === 0, "F1.5 …and nothing about it stays over the message box (Bart, 2026-12-23)");

    // Code: the follow opens the file after its dwell and shows the change marks
    await setView("code");
    await page.waitForTimeout(300);
    await type("[[write components/Header.tsx]] [[sleep 3000]]");
    const followed = await until(async () => (await activeTab()) === "Header.tsx", 3500);
    check(followed, `F1.3 Code follows Claude to Header.tsx (${await activeTab()})`);
    await idle();
    const marks = await until(async () => (await page.locator('.cm-pvDiff[data-diff="added"]').count()) > 0, 3000);
    check(marks, "F1.3 …with the added line marked");
    await shot("f1-code");

    // follow off: neither the Code tab nor the diagram viewport move
    await pill().getByRole("button", { name: "Follow Claude" }).click();
    check((await pill().getByRole("button", { name: "Follow Claude" }).getAttribute("aria-pressed")) === "false", "F1.4 Follow Claude can be turned off from the pill");
    await page.waitForTimeout(3100); // the click's input pause
    await send("[[write components/Stats.tsx]] [[sleep 2000]]");
    await page.waitForTimeout(500);
    check((await activeTab()) === "Header.tsx", `F1.4 follow off → Code stays on Header.tsx (${await activeTab()})`);
    await setView("diagram");
    await page.waitForTimeout(1500);
    const before = await page.locator(".react-flow__viewport").getAttribute("style");
    await send("[[write components/Chart.tsx]] [[sleep 1500]]");
    await page.waitForTimeout(1500);
    check((await page.locator(".react-flow__viewport").getAttribute("style")) === before, "F1.4 follow off → the diagram viewport doesn't move");
    await pill().getByRole("button", { name: "Follow Claude" }).click();
    await page.waitForTimeout(3100);

    // Render tree: the fresh tint comes and goes
    await setView("tree");
    await page.waitForTimeout(500);
    await type("[[write components/TodoList.tsx]] [[sleep 1500]]");
    const tinted = await until(async () => (await page.locator('.pv-rtree [data-ai="fresh"]').count()) > 0, 4000);
    check(tinted, "F1.6 the Render tree tints the changed component (data-ai=fresh)");
    const tintedAt = Date.now();
    await shot("f1-tree");
    const gone = await until(async () => (await page.locator('.pv-rtree [data-ai="fresh"]').count()) === 0, 5000);
    check(gone, "F1.6 …and the tint fades");
    // D5: held 2.5 s, even though the turn's last refresh (nothing new in it) comes meanwhile
    check(Date.now() - tintedAt >= 2000, `F1.6 …after being held about 2.5 s (${Date.now() - tintedAt} ms)`);
    await idle();

    // after a reload the open snapshot is the plain working tree (no session diff): the first turn still follows
    await open();
    await openPanel();
    await setView("tree");
    await page.waitForTimeout(500);
    const openBefore = await store<string>("s.snapshotName");
    await type("[[write components/AddTodoForm.tsx]] [[sleep 1500]]");
    const tintedAfterReload = await until(async () => (await page.locator('.pv-rtree [data-ai="fresh"]').count()) > 0, 4000);
    check(tintedAfterReload, `F1 after a reload the first turn follows too: the Render tree tints (open snapshot ${openBefore})`);
    await idle();
    check(await store<boolean>("!!s.snapshot.diff?.session"), "F1 …and Claude's changes are on screen after it");
  }

  // ── §3 calm budget: a burst only recolours (the camera fits once at the turn's end); D9 ─────────
  {
    await newConversation();
    await setView("diagram");
    await page.evaluate(async () => {
      (window as any).__ag = (await import("/src/lib/agent.ts" as string)).useAgent;
      const st = (window as any).__pv.getState();
      st.addNodes(Object.values(st.snapshot.nodes as Record<string, { id: string; kind: string }>).filter((n) => n.kind === "module").map((n) => n.id), { fit: true });
    });
    await page.waitForTimeout(1500);
    // the camera somewhere else, then the input pause and the glide throttle let pass
    // grabbed where the empty pane shows (nothing drawn or docked over it), dragged up and left
    const grab = await page.evaluate(() => {
      const r = document.querySelector(".react-flow__pane")!.getBoundingClientRect();
      for (let y = r.bottom - 40; y > r.top + 40; y -= 30)
        for (let x = r.right - 40; x > r.left + 40; x -= 30) if (document.elementFromPoint(x, y)?.classList.contains("react-flow__pane")) return { x, y };
      return { x: r.right - 40, y: r.bottom - 40 };
    });
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x - 1400, grab.y - 900, { steps: 8 });
    await page.mouse.up();
    const panned = await page.locator(".react-flow__viewport").getAttribute("style");
    await page.waitForTimeout(4300);
    /** Records viewport moves, notices and the turn's start/end (ms since the start of recording). */
    const record = () =>
      page.evaluate(() => {
        const w = window as any;
        const vp = () => document.querySelector<HTMLElement>(".react-flow__viewport")!.style.transform;
        let last = vp();
        let running = false;
        let notice: string | undefined;
        const t0 = Date.now();
        w.__ev = [] as [number, string][];
        w.__iv = setInterval(() => {
          const push = (e: string) => w.__ev.push([Date.now() - t0, e]);
          if (vp() !== last) {
            push("vp");
            last = vp();
          }
          const r = w.__ag.getState().running;
          if (r !== running) {
            push(r ? "start" : "end");
            running = r;
          }
          const tick = w.__ag.getState().tick;
          if (tick && tick.n !== w.__tickN) {
            push(`tick files=${tick.files.length} burst=${tick.burst}`);
            w.__tickN = tick.n;
          }
          const n = w.__pv.getState().notice;
          if (n !== notice) {
            if (n) push(`notice ${n}`);
            notice = n;
          }
        }, 20);
      });
    const recorded = () => page.evaluate(() => (clearInterval((window as any).__iv), (window as any).__ev as [number, string][]));
    await record();
    const burst = ["AddTodoForm", "Chart", "Header", "Stats", "TodoItem", "TodoList"].map((f) => `[[write components/${f}.tsx]]`).join(" ");
    await send(`${burst} [[write lib/format.ts]] [[sleep 3000]]`);
    await page.waitForTimeout(1500);
    let ev = await recorded();
    const end = ev.find(([, e]) => e === "end")?.[0] ?? Infinity;
    const moves = ev.filter(([, e]) => e === "vp").map(([t]) => t);
    check(!moves.some((t) => t < end), `§3 a burst (7 files) doesn't move the camera during the turn (${JSON.stringify(ev.filter(([, e]) => !e.startsWith("notice")).slice(0, 6))})`);
    check(moves.some((t) => t >= end), `§3 …the camera fits once at the turn's end (panned to ${panned}; ${JSON.stringify(ev)}; ${await store<string>("JSON.stringify({ focusId: s.focusId, fitIds: s.fitIds, visible: s.visible.length, view: s.viewMode })")})`);

    // D9: the elements the diagram left out are said once, at the turn's end, whatever the counts per refresh
    await page.evaluate(() => (window as any).__pv.setState({ confirmAbove: 2 }));
    await record();
    const batch = (ns: number[]) => ns.map((n) => `[[write components/Fresh${n}.tsx]]`).join(" ");
    await send(`${batch([1, 2, 3])} [[sleep 2500]] ${batch([4, 5, 6, 7])} [[sleep 2500]]`);
    await page.waitForTimeout(800);
    ev = await recorded();
    const turnEnd = ev.find(([, e]) => e === "end")?.[0] ?? Infinity;
    const notices = ev.filter(([, e]) => e.startsWith("notice The assistant added"));
    check(notices.length === 1 && notices[0]![0] >= turnEnd, `D9 "Claude added N elements…" once per turn, at its end (${JSON.stringify(notices)})`);
    await page.evaluate(() => (window as any).__pv.setState({ confirmAbove: 25 }));
    // (no Discard all in the panel since 2026-12-18: the store's discard puts the fixture back)
    await page.evaluate(() => (window as any).__pvAgent.getState().discard());
    await until(async () => !existsSync(join(proj, "components", "Fresh1.tsx")), 5000);
    await page.waitForTimeout(1500);
  }

  // ── F2: Claude's changes ───────────────────────────────────────────────────────────────────────
  {
    await newConversation();
    await setView("diagram");
    await send("[[write components/Header.tsx]] [[write components/Stats.tsx]] [[write components/Chart.tsx]]");
    const card = log().getByRole("group", { name: "3 files changed" });
    check((await card.locator(".pv-ai-file").count()) === 3, "F2.1 three files in the turn's card");
    check(await store<boolean>('!!s.snapshot.diff?.session && s.snapshot.diff.files.some((f) => f.path === "components/Header.tsx")'), "F2.3 the session diff has Header.tsx");
    check((await panel().getByRole("button", { name: /^Keep all|^Discard all|^Claude changed/ }).count()) === 0, "F2.5 no Keep all / Discard all, no list over the box: Claude's edits stay in the working tree");
    await page.evaluate(() => (window as any).__pvAgent.getState().keep());
  }

  // ── B1: Claude has answered, a command it started still runs (2026-12-23): not "Working…" ─────────
  {
    await newConversation();
    const bg = panel().locator("[data-background]");
    await type("[[say ready to test]] [[background 60000 Start the dev server]]");
    check(await until(async () => (await bg.count()) === 1, 8000), "B1 the panel says what still runs");
    check(/has answered\. Still running in the background: Start the dev server/.test(await bg.innerText()) && !(await log().getByText("Working…").count()), `B1 …and not "Working…" (${await bg.innerText()})`);
    await shot("b1-background");
    await bg.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Stop it" }).waitFor({ timeout: 3000 }).catch(() => {});
    check(await page.getByRole("menuitem", { name: "Copy what runs" }).isVisible().catch(() => false), "B1 right-click: Stop it, Copy what runs");
    await page.keyboard.press("Escape");
    await type("[[say next answer]]");
    check(await until(async () => /next answer\n/.test(await log().innerText()) && !(await bg.count()), 10000), "B1 the next message goes at once (it ends the command)");
    await idle();
    check(!/Stopped/.test(await log().innerText()), "B1 …and the first answer isn't marked Stopped");
    await type("[[say again]] [[background 60000 Watch the build]]");
    await until(async () => (await bg.count()) === 1, 8000);
    await bg.getByRole("button", { name: "Stop it" }).click();
    check(await until(async () => !(await bg.count()) && !(await page.evaluate(() => (window as any).__pvAgent.getState().running)), 8000), "B1 Stop it ends the command and the turn");
  }

  // ── S1: what goes with a message (2026-12-23): the row over the box shows exactly what's sent ─────
  {
    await newConversation();
    await setView("code");
    const row = panel().getByRole("group", { name: "Goes with the message" });
    const said = async () => (await row.count()) ? (await row.innerText()).replace(/\s+/g, " ").trim() : "";
    const sentRefs = () => page.evaluate(() => (window as any).__pvAgent.getState().items.findLast((i: any) => i.kind === "user")?.refs?.map((r: any) => r.label).join() ?? "");
    await page.evaluate(() => { const s = (window as any).__pv; s.setState({ selection: [], selectedId: undefined, inspectedId: undefined }); });
    const file = await activeTab();
    check((await said()) === `Open file: ${file}`, `S1.1 nothing picked: the open file (${await said()})`);
    // not on the diagram: only the details have it (it used to be left out without a word)
    await page.evaluate(() => {
      const s = (window as any).__pv.getState();
      s.inspect((Object.values(s.snapshot.nodes) as any[]).find((n) => n.kind === "hook" && !n.missing && !s.graph.elements.some((e: any) => e.id === n.id)).id);
    });
    const picked = await said();
    check(/^Selected: \S+/.test(picked), `S1.2 picked, not on the diagram: it goes along (${picked})`);
    await send("[[say ok]]");
    check(`Selected: ${await sentRefs()}` === picked, `S1.2 …and is what was sent (${await sentRefs()})`);
    // lines selected in the code win
    await page.locator(".cm-content .cm-line").first().click();
    await page.keyboard.press("Control+Home");
    await page.waitForTimeout(300);
    await page.keyboard.press("Shift+ArrowDown");
    await page.keyboard.press("Shift+ArrowDown");
    check((await said()) === `Selected lines: ${file}:1-2`, `S1.3 two lines selected (${await said()})`);
    // a message queued keeps what it was written with
    await type("[[sleep 2000]] first");
    await panel().getByRole("button", { name: /^Stop/ }).waitFor({ timeout: 5000 }).catch(() => {});
    await type("[[say later]]");
    await page.locator(".cm-content .cm-line").first().click();
    check((await said()).startsWith("Selected lines") === false, `S1.4 only a caret: no lines (${await said()})`);
    await until(async () => /later/.test(await log().innerText()) && !(await page.evaluate(() => (window as any).__pvAgent.getState().queue?.length)), 10000);
    await idle();
    check((await sentRefs()) === `${file}:1-2`, `S1.4 the queued message was sent with the lines it was written with (${await sentRefs()})`);
    // left out: stays out after sending, until something else is pointed at
    await row.getByText(picked.replace("Selected: ", "")).first().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Leave this out of the message" }).click();
    check((await row.count()) === 0, "S1.5 right-click › Leave this out puts the row away");
    await send("[[say ok]]");
    check((await row.count()) === 0 && (await sentRefs()) === "", "S1.5 …and it stays out for the messages after it");
    await page.evaluate(() => (window as any).__pv.getState().inspect(undefined));
    await setView("diagram");
  }

  // ── Fix round 2: the user's own edits while Claude's
  //    changes are on screen reach the diagram, and the next conversation doesn't take them for Claude's
  {
    await newConversation();
    await setView("diagram");
    await send("[[write components/Stats.tsx]] [[write components/Chart.tsx]]");

    const header = join(proj, "components", "Header.tsx");
    const headerBefore = readFileSync(header, "utf8");
    writeFileSync(header, `${headerBefore}\nexport function UserFn() {\n  return null;\n}\n`);
    const userFn = 'Object.values(s.snapshot.nodes).some((n) => n.name === "UserFn")';
    check(await until(() => store<boolean>(userFn), 10000), "N1 the user's own edit reaches the diagram while Claude's changes are on screen");
    check(await store<boolean>('!!s.snapshot.diff?.session && s.snapshot.diff.files.some((f) => f.path === "components/Chart.tsx")'), "N1 …and Claude's changes stay on it");
    await newConversation();
    await send("[[write components/Chart.tsx]]");
    const nodes = await store<Record<string, string>>("s.snapshot.diff?.nodes ?? {}");
    check(!!nodes["components/Chart.tsx"] && !Object.keys(nodes).some((k) => k.startsWith("components/Header.tsx")), `N1 a new conversation doesn't take the user's edit for Claude's (${JSON.stringify(nodes)})`);
    await page.evaluate(() => (window as any).__pvAgent.getState().keep());
    git("checkout", "-q", "--", "components");
    await until(() => store<boolean>(`!(${userFn})`), 10000);
  }

  // ── C1: the compact conversation (2026-12-18): folded steps, file badges, the queue, the folded panel ──
  {
    await newConversation();
    await pickMode("Edit");
    await send("[[write lib/c1-a.ts]] [[write lib/c1-b.ts]] [[put lib/c1-new.ts hello]] [[say Two edits and a new file.]]");
    const act = log().locator("[data-activity]").last().getByRole("button").first();
    check(await act.isVisible().catch(() => false), "C1.1 the turn's tool calls fold into one activity row");
    check((await act.getAttribute("aria-expanded")) === "false", "C1.1 …collapsed at first");
    check((await log().getByRole("list", { name: "Steps" }).count()) === 0 && !/Edited c1-a\.ts\n/.test(await log().innerText()), "C1.1 …its steps aren't listed");
    await act.click();
    check((await log().getByRole("list", { name: "Steps" }).getByRole("listitem").count()) >= 3, "C1.2 a click unfolds the steps");
    await act.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Hide the steps" }).waitFor({ timeout: 3000 }).catch(() => {});
    check(await page.getByRole("menuitem", { name: "Hide the steps" }).isVisible().catch(() => false), "C1.3 right-click on the activity row: Hide the steps");
    await page.keyboard.press("Escape");
    const files = log().getByRole("group", { name: "3 files changed" });
    if (!(await files.count())) console.log("cards:", await log().getByRole("group", { name: /changed$/ }).allInnerTexts(), await page.evaluate(() => JSON.stringify((window as any).__pvAgent.getState().items.map((i: any) => [i.kind, i.summary ?? i.path]))));
    check((await files.locator(".pv-ai-file").count()) === 3, `C1.4 the changed files are listed in one card (${await files.locator(".pv-ai-file").count()})`);
    check(await files.getByRole("button", { name: "Review" }).isVisible().catch(() => false), "C1.4 …with Review");
    await files.getByRole("button", { name: "3 files changed" }).click({ button: "right" });
    check(await page.getByRole("menuitem", { name: "Review changes" }).isVisible().catch(() => false), "C1.4 right-click on the card: Review changes");
    await page.getByRole("menuitem", { name: "Hide the files" }).click();
    check((await files.locator(".pv-ai-file").count()) === 0, "C1.4 …Hide the files folds it");
    await files.getByRole("button", { name: "3 files changed" }).click();
    const added = log().getByRole("button", { name: "Added lib/c1-new.ts" });
    check(await added.isVisible().catch(() => false), "C1.4 …the new file's row says A");
    check((await added.getAttribute("title")) === "lib/c1-new.ts", "C1.4 …its tooltip is the path");
    await shot("c1-compact");
    await added.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Open file" }).waitFor({ timeout: 3000 }).catch(() => {});
    check(await page.getByRole("menuitem", { name: "Open file" }).isVisible().catch(() => false), "C1.5 right-click on a file: Open file");
    await page.keyboard.press("Escape");
    await added.click();
    check(await until(async () => (await activeTab()) === "c1-new.ts", 3000), "C1.5 a click on a file opens it in Code");
    await setView("diagram");

    // the queue: a message written while Claude works waits, then goes when the turn ends
    await type("[[sleep 2500]] first");
    await panel().getByRole("button", { name: /^Stop/ }).waitFor({ timeout: 5000 }).catch(() => {});
    await type("[[say queued reply]] second");
    const queued = panel().getByRole("list", { name: "Queued messages" }).getByRole("listitem");
    check((await queued.count()) === 1, "C1.6 Enter while Claude works puts the message in the queue");
    await queued.first().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Send now" }).waitFor({ timeout: 3000 }).catch(() => {});
    check(await page.getByRole("menuitem", { name: "Send now" }).isVisible().catch(() => false), "C1.7 right-click on a queued message: Send now");
    await page.keyboard.press("Escape");
    await shot("c1-queue");
    await until(async () => /queued reply/.test(await log().innerText()), 10000);
    check(/queued reply/.test(await log().innerText()), "C1.8 the queued message is sent when the turn ends");
    await idle();

    // Send now: stops the turn and sends it at once
    await type("[[sleep 20000]] long");
    await panel().getByRole("button", { name: /^Stop/ }).waitFor({ timeout: 5000 }).catch(() => {});
    await type("[[say sent now]] urgent");
    await queued.first().getByRole("button", { name: "Send now" }).click();
    // (the queued bubble says "sent now" too: wait for the stop, and for the reply on a line of its own)
    const sentNow = async () => /^sent now$/m.test(await log().innerText()) && /Stopped/.test(await log().innerText());
    await until(sentNow, 10000);
    check(await sentNow(), "C1.9 Send now stops the turn and sends the message");
    await idle();

    // the whole sidebar folds to its icon rail with Claude's tab picked (R6)
    await panel().getByRole("button", { name: /^Minimize the panel/ }).click();
    const strip = page.locator("[data-rail]").getByRole("tab", { name: "Show Claude" });
    await strip.waitFor({ timeout: 3000 }).catch(() => {});
    check(await strip.isVisible().catch(() => false), "C1.10 Minimize folds the Claude panel to the icon rail");
    await shot("c1-folded");
    await strip.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Show Details" }).waitFor({ timeout: 3000 }).catch(() => {});
    check(await page.getByRole("menuitem", { name: "Show Details" }).isVisible().catch(() => false), "C1.11 right-click on the rail's Claude icon: its menu");
    await page.keyboard.press("Escape");
    await strip.click();
    check(await panel().getByRole("textbox", { name: "Message to Claude" }).isVisible().catch(() => false), "C1.10 …and the rail's icon opens it again");
  }

  // ── C2 (2026-12-18): Markdown tables, tokens on the Done line, the plan-limits ring ───────────────
  {
    await newConversation();
    await send("[[say Widths: | Language | Bar | |---|--:| | PL | 390 px |]]");
    // (the fake joins its arguments with spaces: the table comes from the store instead)
    await page.evaluate(() => (window as any).__pvAgent.setState((s: any) => ({ items: [...s.items, { kind: "text", text: "| Language | Bar width |\n|---|--:|\n| PL | 390 px |\n| EN | 390 px |" }] })));
    const table = log().locator('[data-md="table"] table').last();
    check(await table.isVisible().catch(() => false), "C2.1 a Markdown table in Claude's reply is drawn as a table");
    check((await table.locator("tbody tr").count()) === 2 && (await table.locator("th").first().innerText()) === "Language", "C2.1 …with its head and 2 rows");
    check(/10k tokens/.test(await log().innerText()), `C2.2 the Done line says how many tokens the turn used (${(await log().innerText()).match(/Done[^\n]*/)?.[0]})`);
    const ring = panel().getByRole("button", { name: /^Usage/ });
    check(await ring.isVisible().catch(() => false), "C2.3 the plan-limits ring shows in the panel's bar");
    check(/38% used/.test((await ring.getAttribute("aria-label")) ?? ""), `C2.3 …with the session's % used (AI4) (${await ring.getAttribute("aria-label")})`);
    await ring.click();
    const pop = page.getByRole("dialog", { name: "Usage" });
    await pop.waitFor({ timeout: 3000 }).catch(() => {});
    const popText = (await pop.innerText().catch(() => "")) ?? "";
    check(/SESSION/i.test(popText) && /WEEKLY/i.test(popText) && /Week · Opus/.test(popText) && /25% used/.test(popText), `C2.4 the dropdown lists the limits by type (${popText.replace(/\n/g, " | ")})`);
    check(/resets .*in /i.test(popText) && /This conversation\s*\$\d/.test(popText) && !/\d/.test(await ring.innerText()), "C2.4 …with when each resets and what the conversation cost; the ring has no number");
    await shot("c2-limits");
    await page.keyboard.press("Escape");
    await ring.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Copy limits" }).waitFor({ timeout: 3000 }).catch(() => {});
    check(await page.getByRole("menuitem", { name: "Copy limits" }).isVisible().catch(() => false), "C2.5 right-click on the ring: Copy limits");
    await page.keyboard.press("Escape");
  }

  // ── C3 (2026-12-18): "/" in the message box lists the skills ───────────────────────────────────
  {
    mkdirSync(join(proj, ".claude", "skills", "c3-deploy"), { recursive: true });
    writeFileSync(join(proj, ".claude", "skills", "c3-deploy", "SKILL.md"), "---\nname: c3-deploy\ndescription: Deploys the app (e2e)\n---\nDeploy.\n");
    // the Library reads the skills again when it opens
    await page.evaluate(() => (window as any).__pvAgent.getState().showLibrary(true, "skills"));
    await page.waitForTimeout(800);
    await page.evaluate(() => (window as any).__pvAgent.getState().showLibrary(false));
    await box().click();
    await page.keyboard.type("/c3", { delay: 5 });
    const list = panel().getByRole("listbox", { name: "Commands and skills" });
    await list.waitFor({ timeout: 3000 }).catch(() => {});
    check(await list.getByRole("option", { name: /\/c3-deploy/ }).isVisible().catch(() => false), "C3.1 typing / lists the skills, filtered");
    await shot("c3-slash");
    await list.getByRole("option", { name: /\/c3-deploy/ }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Show in Agents & skills" }).waitFor({ timeout: 3000 }).catch(() => {});
    check(await page.getByRole("menuitem", { name: "Show in Agents & skills" }).isVisible().catch(() => false), "C3.2 right-click on a skill: its menu");
    await page.keyboard.press("Escape");
    await box().click();
    await page.keyboard.press("Enter");
    check((await box().inputValue()) === "/c3-deploy ", `C3.3 Enter picks the skill (${JSON.stringify(await box().inputValue())})`);
    check(!(await list.isVisible().catch(() => false)), "C3.3 …and the list closes");
    await box().fill("");
  }

  // ── C4 (2026-12-23): Claude Code's built-in commands ────────────────────────────────────────────
  {
    const list = panel().getByRole("listbox", { name: "Commands and skills" });
    const option = (name: RegExp) => list.getByRole("option", { name });
    const items = () => page.evaluate(() => (window as any).__pvAgent.getState().items.length as number);
    await box().click();
    await page.keyboard.type("/", { delay: 5 });
    await option(/^\/clear/).waitFor({ timeout: 3000 }).catch(() => {});
    check(await option(/^\/clear/).isVisible().catch(() => false), "C4.1 / lists the built-in commands over the skills");
    await shot("c4-commands");
    await option(/^\/clear/).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Write in the message box" }).click();
    check((await box().inputValue()) === "/clear ", `C4.2 right-click on a command: Write in the message box (${JSON.stringify(await box().inputValue())})`);
    // a report goes alone: what's attached waits for the next message
    await page.evaluate(() => (window as any).__pvAgent.setState({ refs: [{ id: "lib/format.ts#formatTitle", kind: "function", label: "formatTitle", path: "lib/format.ts" }] }));
    await box().fill("/context [[echo]]");
    await page.keyboard.press("Enter");
    await log().getByText('fake-prompt "/context [ [echo]]"', { exact: false }).last().waitFor({ timeout: 10_000 }).catch(() => {});
    check((await log().innerText()).includes('fake-prompt "/context [ [echo]]"'), "C4.3 /context reaches Claude Code as typed, with nothing added");
    check((await page.evaluate(() => (window as any).__pvAgent.getState().refs.length)) === 1, "C4.3 …and what was attached waits for the next message");
    await page.waitForFunction(() => !(window as any).__pvAgent.getState().running);
    await box().fill("/compact");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    await log().getByText("Conversation summarised from 120k to 8k tokens").waitFor({ timeout: 10_000 }).catch(() => {});
    check(await log().getByText("Conversation summarised from 120k to 8k tokens").isVisible().catch(() => false), "C4.4 /compact says what it did");
    await page.waitForFunction(() => !(window as any).__pvAgent.getState().running);
    await box().fill("/model opus");
    await page.keyboard.press("Enter");
    check((await page.evaluate(() => (window as any).__pvAgent.getState().modelChoice)) === "opus", "C4.5 /model picks the model");
    await box().fill("/model default");
    await page.keyboard.press("Enter");
    const before = await items();
    await box().fill("");
    await page.keyboard.type("/cle", { delay: 5 });
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => !(window as any).__pvAgent.getState().items.length, undefined, { timeout: 3000 }).catch(() => {});
    check(before > 0 && (await items()) === 0 && (await box().inputValue()) === "", "C4.6 /clear starts a new conversation, and the box is empty");
  }

  // ── A1 (2026-12-18): images and files with a message (dropped, pasted, picked) ──────────────────
  {
    await newConversation();
    // a 3000 × 1000 PNG (scaled down to 2000 wide before it's sent) and a text file, made in the page
    const pngB64 = await page.evaluate(async () => {
      const c = document.createElement("canvas");
      c.width = 3000;
      c.height = 1000;
      const g = c.getContext("2d")!;
      g.fillStyle = "#c33";
      g.fillRect(0, 0, 3000, 1000);
      const b = await new Promise<Blob>((ok) => c.toBlob((x) => ok(x!), "image/png"));
      const u = new Uint8Array(await b.arrayBuffer());
      let s = "";
      for (const x of u) s += String.fromCharCode(x);
      return btoa(s);
    });
    // the paperclip's file input
    await panel().getByTestId("attach-input").setInputFiles([{ name: "wide.png", mimeType: "image/png", buffer: Buffer.from(pngB64, "base64") }]);
    const chips = panel().getByRole("group", { name: "Attached files" });
    await chips.locator("[data-attachment]").first().waitFor({ timeout: 5000 }).catch(() => {});
    check((await chips.locator("[data-attachment]").count()) === 1, "A1.1 the paperclip attaches a picked image as a chip");
    const title = (await chips.locator("[data-attachment]").first().getAttribute("title")) ?? "";
    check(title.includes("scaled down from 3000 × 1000") && title.includes("Claude sees it"), `A1.2 a wide image is scaled down; the tooltip says so (${JSON.stringify(title)})`);
    // a drop on the panel: the drop target shows while dragging, the file is attached on drop
    const dt = await page.evaluateHandle(() => {
      const d = new DataTransfer();
      d.items.add(new File(["hello from a file"], "notes.txt", { type: "text/plain" }));
      return d;
    });
    const zone = log();
    await zone.dispatchEvent("dragenter", { dataTransfer: dt });
    check(await panel().getByTestId("attach-drop").isVisible().catch(() => false), "A1.3 dragging files over the panel shows the drop target");
    await zone.dispatchEvent("drop", { dataTransfer: dt });
    await page.waitForFunction(() => (window as any).__pvAgent.getState().files.length === 2, null, { timeout: 5000 }).catch(() => {});
    check((await chips.locator("[data-attachment]").count()) === 2 && !(await panel().getByTestId("attach-drop").isVisible().catch(() => false)), "A1.4 a dropped file is attached; the drop target goes");
    // a paste into the message box
    await box().click();
    await box().evaluate((el) => {
      const d = new DataTransfer();
      d.items.add(new File(["%PDF-1.4 fake"], "spec.pdf", { type: "application/pdf" }));
      el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true }));
    });
    await page.waitForFunction(() => (window as any).__pvAgent.getState().files.length === 3, null, { timeout: 5000 }).catch(() => {});
    check((await chips.locator("[data-attachment]").count()) === 3, "A1.5 a pasted file is attached");
    await shot("a1-composer");
    // right-click a chip: its menu; Don't attach removes it
    await chips.locator("[data-attachment]").nth(2).click({ button: "right" });
    const menuOk = await page.getByRole("menuitem", { name: "Don't attach" }).isVisible().catch(() => false);
    check(menuOk && (await page.getByRole("menuitem", { name: "Save a copy…" }).isVisible().catch(() => false)), "A1.6 right-click on a chip: Preview · Copy · Save a copy · Don't attach");
    await page.getByRole("menuitem", { name: "Don't attach" }).click();
    check((await chips.locator("[data-attachment]").count()) === 2, "A1.6 …Don't attach removes it");
    // send: the fake agent sees the image inline, the paths under the prompt
    await send("What's on this? [[echo]]");
    const text = await log().innerText();
    check(text.includes("fake-attachments images=1 documents=0 dirs=2"), "A1.7 the image goes inline; both files' folders are readable");
    check(text.includes("wide.png (image/png") && text.includes("notes.txt (text/plain"), "A1.8 the prompt lists the saved files");
    check((await panel().getByRole("group", { name: "Attached files" }).count()) === 0, "A1.9 the composer's chips go with the message");
    // the sent message: the thumbnail; a click previews the server's copy
    const thumb = log().getByRole("button", { name: "Preview wide.png" });
    check(await thumb.isVisible().catch(() => false), "A1.10 the sent message shows the image's thumbnail");
    await thumb.click();
    const preview = page.getByTestId("attachment-preview");
    await preview.locator("img").waitFor({ timeout: 5000 }).catch(() => {});
    const natural = await preview.locator("img").evaluate((im: HTMLImageElement) => im.decode().then(() => im.naturalWidth).catch(() => 0)).catch(() => 0);
    check(natural === 2000, `A1.11 the preview shows the image as sent (${natural}px wide)`);
    await page.waitForTimeout(500);
    await shot("a1-preview");
    await preview.click({ button: "right" });
    check(await page.getByRole("menuitem", { name: "Close preview" }).isVisible().catch(() => false), "A1.12 right-click in the preview: its menu, in the dialog");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    // the text file's chip in the sent message: right-click, Preview shows its text
    const sent = log().locator("[data-attachment]").filter({ hasText: "notes.txt" });
    await sent.click({ button: "right" });
    check(!(await page.getByRole("menuitem", { name: "Don't attach" }).isVisible().catch(() => false)) && (await page.getByRole("menuitem", { name: "Preview" }).isVisible().catch(() => false)), "A1.13 a sent file's menu: Preview, no Don't attach");
    await page.getByRole("menuitem", { name: "Preview" }).click();
    await page.getByTestId("attachment-preview").locator("pre").waitFor({ timeout: 5000 }).catch(() => {});
    const pre = (await page.getByTestId("attachment-preview").locator("pre").innerText().catch(() => "")) ?? "";
    check(pre.includes("hello from a file"), `A1.14 a text file's preview shows its text (${JSON.stringify(pre || (await page.getByTestId("attachment-preview").innerText().catch((e) => String(e))).slice(0, 200))})`);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
    // the server's copy is served sandboxed
    const id = await page.evaluate(() => ((window as any).__pvAgent.getState().items.find((i: any) => i.kind === "user")?.files ?? [])[0]?.id);
    const res = await fetch(`${url}api/agent/attachment?id=${id}`);
    check(res.ok && (res.headers.get("content-security-policy") ?? "").includes("sandbox") && res.headers.get("content-type") === "image/png", "A1.15 the saved copy is served as an image, sandboxed");
  }

  // ── F7/F8: plan mode and tasks ─────────────────────────────────────────────────────────────────
  {
    await newConversation();
    await pickMode("Plan");
    await send("[[todos]] [[plan]]");
    const plan = log().getByRole("article", { name: "Plan" });
    check(await plan.isVisible(), "F7.1 a Plan card shows");
    check((await panel().getByRole("button", { name: /^Allow/ }).count()) === 0, "F7.1 …with no Allow/Deny");
    check(/Plan ready/.test(await log().innerText()), "F7.1 the turn ends with \"Plan ready\"");
    check(/Tasks 1\/2/.test(await panel().innerText()), "F8.1 the Tasks strip shows 1/2");
    check((await panel().getByRole("list", { name: "Claude's tasks" }).getByRole("listitem").count()) === 2, "F8.1 …with two rows");
    await page.waitForTimeout(800); // the history's save (a moment after the turn)
    const sessionId = (await history()).current?.sessionId;
    await open();
    await openPanel();
    check(await log().getByRole("article", { name: "Plan" }).isVisible(), "F7.4 the plan card is back after a reload");
    check(/Tasks 1\/2/.test(await panel().innerText()), "F8.2 …and the Tasks strip");
    await shot("f7-plan");
    await log().getByRole("article", { name: "Plan" }).getByRole("button", { name: "Implement", exact: true }).click();
    await panel().getByRole("button", { name: /^Stop/ }).waitFor({ timeout: 5000 }).catch(() => {});
    await idle();
    const o = await lastOptions();
    check(o.permissionMode === "acceptEdits" && !!sessionId && o.resume === sessionId, `F7.2 Implement → acceptEdits, resuming the plan's session (${JSON.stringify(o)} vs ${sessionId})`);
    check((await panel().getByRole("combobox", { name: "Mode" }).inputValue()) === "edit", "F7.2 …and Mode shows Accept edits");
    check((await log().getByRole("article", { name: "Plan" }).getByRole("button", { name: "Implement", exact: true }).count()) === 0, "F7.3 the older plan has no buttons");
  }

  // ── F9: loops ──────────────────────────────────────────────────────────────────────────────────
  {
    const divider = (name: RegExp) => log().getByRole("separator", { name });
    await newConversation();
    await pickMode("Edit");
    let pop = await loopOptions();
    await pop.getByText("Repeat until a check passes").click();
    await pop.getByRole("combobox", { name: "Until" }).selectOption("script:pv-check");
    await pop.getByRole("combobox", { name: "Max iterations" }).selectOption("3");
    await closeMore();
    check(await panel().getByRole("group", { name: "Repeat armed" }).isVisible(), "F9 the loop chip shows when armed");
    check((await panel().getByRole("button", { name: /^Repeat until…/ }).getAttribute("aria-pressed")) === "true", "F9 the loop button (beside …) shows it's on");
    await type("fix it [[write pv-fixed.txt turn=2]]");
    await divider(/^Passed after 2 iterations/).waitFor({ timeout: 30000 }).catch(() => {});
    check(await divider(/pv-check failed \(exit/).first().isVisible().catch(() => false), "F9.1 the first check fails (a divider says so)");
    check(await divider(/^Passed after 2 iterations/).isVisible().catch(() => false), "F9.1 …and the loop passes after 2 iterations");
    await idle();

    rmSync(join(proj, "pv-fixed.txt"), { force: true });
    pop = await loopOptions();
    if (!(await pop.getByRole("combobox", { name: "Until" }).isVisible().catch(() => false))) await pop.getByText("Repeat until a check passes").click();
    await pop.getByRole("combobox", { name: "Until" }).selectOption("script:pv-check");
    await pop.getByRole("combobox", { name: "Max iterations" }).selectOption("2");
    await pop.getByRole("button", { name: "Save as scenario…" }).click();
    await pop.getByRole("textbox", { name: "Scenario name" }).fill("tc");
    await pop.getByRole("button", { name: "Save", exact: true }).click();
    await closeMore();
    await type("try");
    await divider(/^Stopped at the maximum of 2 iterations/).waitFor({ timeout: 30000 }).catch(() => {});
    check(await divider(/^Stopped at the maximum of 2 iterations/).isVisible().catch(() => false), "F9.2 max 2 → stopped at the maximum");
    await idle();

    // review loop
    pop = await loopOptions();
    if (!(await pop.getByRole("combobox", { name: "Until" }).isVisible().catch(() => false))) await pop.getByText("Repeat until a check passes").click();
    await pop.getByRole("combobox", { name: "Until" }).selectOption("agent:reviewer");
    await pop.getByRole("combobox", { name: "Max iterations" }).selectOption("3");
    await closeMore();
    await type("do it [[verdict changes turn=1]] [[verdict done turn=2]]");
    await divider(/^Passed after 2 iterations/).nth(1).waitFor({ timeout: 30000 }).catch(() => {});
    const opts = await allOptions();
    check(opts.some((x) => x.agent === "reviewer"), "F9.3 the review step runs the reviewer agent");
    check((await divider(/^Passed after 2 iterations/).count()) === 2, "F9.3 the reviewer approves on round 2");
    await idle();

    // stop a loop mid-turn
    rmSync(join(proj, "pv-fixed.txt"), { force: true });
    pop = await loopOptions();
    if (!(await pop.getByRole("combobox", { name: "Until" }).isVisible().catch(() => false))) await pop.getByText("Repeat until a check passes").click();
    await pop.getByRole("combobox", { name: "Until" }).selectOption("script:pv-check");
    await closeMore();
    await type("slow [[sleep 5000]]");
    const stopBtn = panel().getByRole("button", { name: "Stop flow" });
    await stopBtn.waitFor({ timeout: 5000 });
    await stopBtn.click();
    await divider(/^Flow stopped/).waitFor({ timeout: 10000 }).catch(() => {});
    check(await divider(/^Flow stopped/).isVisible().catch(() => false), "F9.4 Stop flow → \"Flow stopped\"");
    await idle();
    await shot("f9-loops");

    // the saved scenario survives a reload
    await open();
    await openPanel();
    pop = await loopOptions();
    if (!(await pop.getByRole("combobox", { name: "Scenario" }).isVisible().catch(() => false))) await pop.getByText("Repeat until a check passes").click();
    const scen = await pop.getByRole("combobox", { name: "Scenario" }).locator("option").allTextContents();
    check(scen.includes("tc"), `F9.5 the saved scenario "tc" is listed after a reload (${scen.join(", ")})`);
    await closeMore();
  }
} catch (e) {
  fail(`stopped: ${(e as Error).stack ?? e}`);
  await shot("failure");
}

if (errors.length) fail(`console errors:\n${errors.join("\n")}\nfailed requests:\n${bad.join("\n")}`);
await browser.close();
if (failures) {
  console.error(`✖ ${failures} failed`);
  if (process.env.SHOW_LOG) console.error(serverLog.slice(-4000));
} else console.log("✔ agent e2e passed");
process.exit(process.exitCode ?? 0);
