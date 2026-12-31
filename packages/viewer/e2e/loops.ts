/**
 * Headless end-to-end test of loop graphs (the loop editor, Agents & flows' list, runs in the Claude
 * panel, checkpoints, two big flows) against the fake agent (PERVIDERE_FAKE_AGENT=1): no login.
 * Self-contained like e2e/agent.ts: a copy of packages/fixtures/next-app in a temp folder (git repo, a
 * `pv-check` script), scanned, and its own dev server on PORT (default 5197), stopped at the end (its
 * process group). Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/loops.ts [outDir]
 * `ONLY=events` (or `main`, `undo`, `several`, `flows`, `draw`, `files`, `architecture`, `notify`) runs just that part. It fails on any console error or unexpected 4xx. KEEP=1 leaves the server and the folder.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { placeOf } from "./place.ts";
import { chromium, type Locator } from "playwright-core";
import { fixtureLogin, sessionFetch, signIn, trustWhenAsked } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5197);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";
const t0 = Date.now();

// ── Setup: the fixture copy, its scan, the server ────────────────────────────────────────────────
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-loops-e2e-")));
const proj = join(tmp, "next-app");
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

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env: { ...process.env, PERVIDERE_FAKE_AGENT: "1", PERVIDERE_SNAPSHOTS: snapshots, PERVIDERE_THREADS_DIR: join(tmp, "threads") }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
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

/** Reads the loop handles (`__pvLoops`: editor, agent, loop stores) in the page. */
const L = <T,>(read: string) => page.evaluate((r) => new Function("L", `return ${r}`)((window as any).__pvLoops), read) as Promise<T>;
const graph = () => L<any>("L.editor.getState().drafts[L.editor.getState().current]?.graph");
const api = async (path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await sessionFetch(`${url}api/${path}`, body === undefined ? { headers } : { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
};
const saveAgent = (name: string, prompt = "p", model?: string) => api("agent/library/save", { path: proj, kind: "agent", create: true, name, description: name, prompt, ...(model ? { model } : {}) });
const deleteAgent = (name: string) => api("agent/library/delete", { path: proj, kind: "agent", id: name });
const agentFile = (name: string) => join(proj, ".claude", "agents", `${name}.md`);
const loopFile = (name: string) => join(proj, ".claude", "loops", `${name}.json`);
type N = Record<string, unknown>;
const A = (id: string, instructions = "", extra: N = {}) => ({ id, kind: "agent", label: id, agent: "", instructions, x: 0, y: 0, ...extra });
const S = (id: string, script: string) => ({ id, kind: "script", label: id, script, x: 0, y: 0 });
const H = (id: string, instructions: string) => ({ id, kind: "human", label: id, instructions, x: 0, y: 0 });
const E = (id = "end") => ({ id, kind: "end", label: id, x: 0, y: 0 });
const C = (list: [string, string, string?, number?][]) => list.map(([from, to, when = "always", max], i) => ({ id: `c${i + 1}`, from, to, when, ...(max ? { max } : {}) }));
const putLoop = async (name: string, nodes: N[], edges: N[], extra: N = {}) => {
  const g = { version: 1, name, max: 5, layout: "LR", start: nodes[0]!.id, nodes: nodes.map((n, i) => ({ ...n, x: i * 220 })), edges, ...extra };
  const r = await api("agent/loops/save", { path: proj, create: !existsSync(loopFile(name)), graph: g });
  if (r.status !== 200) throw new Error(`save ${name}: ${JSON.stringify(r.body)}`);
};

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
const box = () => panel().getByRole("textbox", { name: "Message to Claude" });
const dialog = () => page.getByRole("dialog", { name: /^Flow: / });
async function openPanel() {
  if (!(await panel().isVisible().catch(() => false))) await page.getByRole("tab", { name: /^(Show )?Claude/ }).first().click();
  await box().waitFor({ timeout: 10000 });
}
const place = placeOf(page);
const loopsTab = () => place.open("Flows");
/** "Run with a message…" of a flow; the box takes the message once the flow is there (none while another runs: a note says so). */
const arm = async (name: string) => {
  await place.menu(name, "Run with a message…");
  await page.waitForFunction((n) => (window as any).__pvLoops.loop.getState().armedGraph?.name === n, name, { timeout: 3000 }).catch(() => {});
};
async function idle(timeout = 60000) {
  await panel().getByRole("button", { name: "Send (Enter)" }).waitFor({ timeout });
  await page.waitForTimeout(200);
}
async function type(text: string) {
  await box().click();
  await page.keyboard.type(text, { delay: 1 });
  await page.keyboard.press("Enter");
}
async function newLoop(name: string) {
  await loopsTab();
  await place.make("flow");
  await place.main.getByRole("textbox", { name: "Name" }).fill(name);
  await place.main.getByRole("button", { name: "Create" }).click();
  await dialog().waitFor({ timeout: 15000 });
}
const closeDialog = async () => (await page.keyboard.press("Escape"), await dialog().waitFor({ state: "hidden" }));
const saveDialog = async () => (await dialog().getByRole("button", { name: "Save", exact: true }).click(), await dialog().getByRole("status").filter({ hasText: "Saved" }).waitFor({ timeout: 5000 }));
/** The panel shows the flow again: its settings and the list of steps. */
const toFlow = async () => {
  const back = dialog().getByRole("button", { name: "Back to the flow" });
  if (await back.count()) await back.click();
};
const stepRow = async (id: string) => (await toFlow(), dialog().locator(`[role=listitem][data-step="${id}"]`));
const selectStep = async (id: string) => (await stepRow(id)).click();
/** An entry of one of the toolbar's menus. */
const pickFrom = async (tool: string | RegExp, entry: string | RegExp) => {
  await dialog().getByRole("button", { name: tool }).click();
  await page.locator("[role=menu]").last().getByRole("menuitem", { name: entry }).click();
  await page.locator("[role=menu]").first().waitFor({ state: "hidden" });
  await page.waitForTimeout(250);
};
const START = "Add what starts the flow";
/** A new connection of the selected step: its case, then where it leads. */
const goTo = async (when: string, to: string) => {
  await inspector().getByRole("group", { name: "Goes to" }).getByRole("button", { name: when, exact: true }).click();
  await inspector().getByRole("combobox", { name: "Go to" }).selectOption({ label: to });
};
const inspector = () => dialog().getByRole("form", { name: /^(Step|Group) / });
/** The dialog's status line once it matches (it is set after a request answers), or "". */
const statusText = (re: RegExp) => dialog().getByRole("status").filter({ hasText: re }).innerText({ timeout: 5000 }).catch(() => "");

interface Turn {
  step: string;
  options: Record<string, any>;
  prompt?: string;
}
/** What a flow of the chat asks, over the message box (IDE-74). */
const asked = () => panel().locator(".pv-ask");
/** A34: runs a saved loop from its Library row; answers checkpoint cards from a queue; returns the step dividers, the end text and the turns. */
async function runLoop(name: string, task: string, answers: string[] = [], opts: { stopAt?: RegExp } = {}) {
  await loopsTab();
  await arm(name);
  await box().waitFor();
  const from = await L<number>("L.agent.getState().items.length");
  await type(task);
  await L("1");
  const deadline = Date.now() + 120000;
  await page.waitForFunction(() => (window as any).__pvLoops.loop.getState().running, null, { timeout: 10000 }).catch(() => {});
  while (Date.now() < deadline) {
    if (!(await L<boolean>("L.loop.getState().running"))) break;
    if (opts.stopAt && (await L<boolean>(`L.agent.getState().items.slice(${from}).some((i) => i.kind === "loop" && ${opts.stopAt}.test(i.step + " · round " + i.iteration))`))) return { dividers: [] as string[], end: "", turns: [] as Turn[], starts: [] as string[], from };
    const card = asked();
    if (answers.length && (await card.count())) {
      const a = answers.shift()!;
      if (a === "approve") await card.getByRole("button", { name: "Approve" }).click();
      else await type(a.slice("changes:".length));
      await page.waitForTimeout(150);
      continue;
    }
    await page.waitForTimeout(150);
  }
  await idle();
  return { ...(await readRun(from)), from };
}
/** The items of the newest run outside the chat. */
const RUN_ITEMS = `((L.conv(window.__pv.getState().snapshot.rootDir, L.runs.getState().runs[window.__pv.getState().snapshot.rootDir]?.[0]?.id) ?? { items: [] }).items)`;
const waitItem = async (detail: string, ms = 30000) => {
  for (let i = 0; i < ms / 200; i++) {
    if (await L<boolean>(`${RUN_ITEMS}.some((i) => i.kind === "loop" && i.detail === ${JSON.stringify(detail)})`)) return true;
    await page.waitForTimeout(200);
  }
  return false;
};
async function readRun(from: number, apart = false) {
  const items = await L<any[]>(apart ? RUN_ITEMS : `L.agent.getState().items.slice(${from})`);
  const dividers: string[] = [];
  const turns: Turn[] = [];
  let end = "";
  let step = "";
  const starts: string[] = [];
  for (const it of items) {
    if (it.kind === "loop" && it.step) {
      dividers.push(it.close ? `${it.step} · ${it.detail}` : `${it.step} · round ${it.iteration}/${it.max}${it.detail ? ` · ${it.detail}` : ""}`);
      if (it.phase === "work" || it.phase === "wait" || it.phase === "check") starts.push(it.step);
      if (it.phase === "work") step = it.step;
    } else if (it.kind === "loop") end = it.detail;
    else if (it.kind === "text" && it.text.startsWith("fake-options ")) turns.push({ step, options: JSON.parse(it.text.slice(13)) });
    else if (it.kind === "text" && it.text.startsWith("fake-prompt ")) turns.at(-1)!.prompt = JSON.parse(it.text.slice(12));
  }
  return { dividers, end, turns, starts };
}
const announced = () => panel().getByRole("status").filter({ hasText: /\S/ }).first().innerText().catch(() => "");

/** A flow with events: drawn, turned on, started by a real commit, waiting for a real push. */
async function eventsPart() {
  await openPanel();
  await newLoop("on-commit");
  const when = dialog().getByRole("button", { name: START });
  await when.click();
  const items = await page.locator("[role=menu]").last().locator("[role=menuitem]").allInnerTexts();
  check(JSON.stringify(items) === JSON.stringify(["When you start it", "On a schedule", "When a folder is added", "When a file is added", "When a file is changed", "When a file gets too big", "When a forbidden import appears", "When an import rule is loosened", "When imports go in a circle", "When a package is added", "When a public API changes", "When you commit", "When you push", "When it's merged to main", "When main gets new commits", "When a PR / MR is opened", "When CI fails on your PR / MR", "When someone answers on your PR / MR", "When your review is requested", "When passing tests start to fail", "When a contract line breaks", "When the running app reports an error", "When a ticket is assigned to you"]), `EV the events (${items.join(", ")})`);
  await shot("events-menu");
  await page.getByRole("menuitem", { name: "When you commit" }).click();
  check((await inspector().locator('[data-loop-event="commit"]').isVisible()) && (await inspector().locator("[data-loop-step-name], textarea").count()) === 0, "EV the event explains itself and has nothing to edit");
  // the menu before it has to be gone, or its closing takes the new one along
  await page.locator("[role=menu]").first().waitFor({ state: "hidden" });
  await page.waitForTimeout(400);
  const right = async (at: Locator) => {
    await at.click({ button: "right" });
    await page.locator('[role="dialog"] [role="menu"]').waitFor();
    const l = (await page.locator("[role=menu]").last().locator("[role=menuitem]").allInnerTexts()).map((x) => x.split("\n")[0]!);
    await page.keyboard.press("Escape");
    await page.locator("[role=menu]").last().waitFor({ state: "hidden" }).catch(() => {});
    await page.waitForTimeout(400);
    return l.join(", ");
  };
  for (const [where, at] of [["the card", dialog().locator('.pv-loop-step[data-kind="event"]')], ["its row", dialog().locator('[role=listitem][data-step^="on-commit"]')]] as const) {
    if (where === "its row") await toFlow();
    const l = await right(at);
    check(/^Show, Set as start, Copy name, Ask Claude to change this…, .*Remove step$/.test(l), `EV right-click on ${where} (${l})`);
  }
  await dialog().getByRole("button", { name: /^Add what the app does/ }).click();
  const acts = await page.locator("[role=menu]").last().locator("[role=menuitem]").allInnerTexts();
  await page.getByRole("menuitem", { name: "Push branch" }).click();
  check(acts.join() === "Commit changes,Push branch,Open PR / MR,Send notification" && (await inspector().locator('[data-loop-action="push"]').isVisible()), `DO the four actions (${acts.join(", ")})`);
  await page.waitForTimeout(400);
  await shot("events-editor");
  const run0 = (await dialog().getByRole("button", { name: "Run now" }).boundingBox())!;
  const box0 = (await dialog().boundingBox())!;
  check(run0.x + run0.width <= box0.x + box0.width, "EV Run is inside the window with every tool in the bar");
  await page.setViewportSize({ width: 1180, height: 800 });
  await page.waitForTimeout(300);
  const run1 = (await dialog().getByRole("button", { name: "Run now" }).boundingBox())!;
  const box1 = (await dialog().boundingBox())!;
  check(run1.x + run1.width <= box1.x + box1.width, "EV and in a narrow one");
  await shot("events-narrow");
  await page.setViewportSize({ width: 1600, height: 950 });

  await closeDialog();
  const git2 = (...a: string[]) => execFileSync("git", a, { cwd: proj, encoding: "utf8", stdio: "pipe", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
  execFileSync("git", ["init", "-q", "--bare", join(tmp, "hub.git")]);
  git2("remote", "add", "origin", join(tmp, "hub.git"));
  const V = (id: string, on: string, label: string) => ({ id, kind: "event", label, on, x: 0, y: 0 });
  await putLoop("release", [V("c", "commit", "Commit"), A("notes"), V("p", "push", "Push"), A("tell"), E()], C([["c", "notes"], ["notes", "p"], ["p", "tell"], ["tell", "end"]]), { version: 5 });
  await loopsTab();
  const row = place.side.getByRole("listitem", { name: "release" });
  const turn = row.locator("input[type=checkbox]");
  const on = () => row.locator("input[type=checkbox]").isChecked();
  check((await row.innerText()).includes("When you commit") && !(await on()), "EV the list says when it starts; it's off");
  git2("commit", "-q", "--allow-empty", "-m", "while off");
  await page.waitForTimeout(6000);
  check(!(await L<boolean>("L.loop.getState().running")), "EV off: a commit starts nothing");
  await row.click({ button: "right", position: { x: 40, y: 12 } });
  const l = (await page.locator("[role=menu]").last().locator("[role=menuitem]").allInnerTexts()).map((x) => x.split("\n")[0]!);
  check(l.includes("Turn on…"), `EV right-click on the row (${l.join(", ")})`);
  await page.getByRole("menuitem", { name: /^Turn on/ }).click();
  const ask = page.getByRole("dialog", { name: "Let release run by itself?" });
  await ask.waitFor();
  const askText = await ask.innerText();
  check(askText.includes("When you commit") && (await ask.getByRole("button", { name: "Turn on", exact: true }).isDisabled()), "EV it says what that means, and waits for where it should work");
  await shot("events-turn-on");
  await ask.getByRole("radio", { name: /^The project folder/ }).check();
  await ask.getByRole("button", { name: "Turn on", exact: true }).click();
  await ask.waitFor({ state: "hidden" });
  await turn.waitFor({ state: "attached" });
  check(await on(), "EV turned on after it said what that means");
  check((await row.getByText("release", { exact: true }).boundingBox())!.width > 30, "EV its name is readable beside the switch");
  await shot("events-list");
  await page.waitForTimeout(5000);
  const chatBefore = await L<number>("L.agent.getState().items.length");
  git2("commit", "-q", "--allow-empty", "-m", "Pay faster");
  const waits = await waitItem("waiting for a push…");
  let run = await readRun(0, true);
  const told = await L<string>(`${RUN_ITEMS}.find((i) => i.kind === "user")?.text ?? ""`);
  check(waits && told.includes("This flow started by itself.") && told.includes("Pay faster"), `EV a commit in the terminal started the flow, and the step knows it (${run.dividers.join(" | ")})`);
  await panel().getByRole("button", { name: "Back to the conversation" }).click().catch(() => {});
  await shot("events-waiting");
  git2("push", "-q", "-u", "origin", "HEAD");
  await page.waitForFunction(() => !(window as any).__pvLoops.loop.getState().running, null, { timeout: 30000 });
  run = await readRun(0, true);
  check((await L<number>("L.agent.getState().items.length")) === chatBefore, "RUN nothing of it is in the conversation");
  const last = await L<string>(`${RUN_ITEMS}.filter((i) => i.kind === "user").at(-1)?.text ?? ""`);
  check(run.end === "Passed after 4 steps" && last.includes('From the previous step, "Push" (finished)'), `EV the push let it go on (${run.dividers.join(" | ")} → ${run.end})`);
  await shot("events-done");
  await page.waitForTimeout(9000);
  check(!(await L<boolean>("L.loop.getState().running")), "EV and it didn't start again");
  // ── actions: the flow commits by itself what is its own, asks about the rest and before a push ──
  const D = (id: string, d: string, label: string) => ({ id, kind: "action", label, do: d, x: 0, y: 0 });
  await putLoop("ship", [A("dev", "Do it"), D("c", "commit", "Commit changes"), D("p", "push", "Push branch"), D("r", "request", "Open PR / MR"), A("why", "Say why"), E()], C([["dev", "c"], ["c", "p", "pass"], ["p", "r", "pass"], ["r", "end", "pass"], ["r", "why", "fail"], ["why", "end"]]), { version: 5 });
  // the flows saved so far would fill the question's list
  writeFileSync(join(proj, ".git/info/exclude"), ".claude/\n");
  writeFileSync(join(proj, "mine.txt"), "yours\n");
  const mark = await L<number>("L.agent.getState().items.length");
  await loopsTab();
  await arm("ship");
  await panel().locator("textarea").first().fill("Ship it");
  await page.keyboard.press("Enter");
  const card = (yes: string) => asked().filter({ has: page.getByRole("button", { name: yes, exact: true }) });
  await card("Commit").getByRole("button", { name: "Commit", exact: true }).waitFor({ timeout: 30000 });
  const before = git2("rev-parse", "HEAD");
  check((await card("Commit").innerText()).includes("mine.txt (not changed by this flow's steps)"), "DO a file of yours is named, and the commit waits for a yes");
  await shot("actions-commit");
  await card("Commit").click({ button: "right", position: { x: 30, y: 12 } });
  const cardMenu = (await page.locator("[role=menu]").last().locator("[role=menuitem]").allInnerTexts()).map((x) => x.split("\n")[0]!);
  check(cardMenu.slice(0, 2).join() === "Commit,Don't", `DO right-click on the question (${cardMenu.join(", ")})`);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
  await card("Commit").getByRole("button", { name: "Commit", exact: true }).click();
  await card("Push").getByRole("button", { name: "Push", exact: true }).waitFor({ timeout: 30000 });
  const mid = git2("rev-parse", "HEAD");
  check(mid !== before && git2("status", "--porcelain", "mine.txt") === "" && git2("rev-parse", "@{u}") !== mid, "DO it's committed, and not pushed before the yes");
  await shot("actions-push");
  await card("Push").getByRole("button", { name: "Push", exact: true }).click();
  await page.waitForFunction(() => !(window as any).__pvLoops.loop.getState().running, null, { timeout: 30000 });
  run = await readRun(mark);
  const whyText = await L<string>(`L.agent.getState().items.slice(${mark}).filter((i) => i.kind === "user").at(-1)?.text ?? ""`);
  check(git2("rev-parse", "@{u}") === mid && whyText.includes('"Open PR / MR" (failed)'), `DO pushed; with no host the request isn't done and says why (${run.dividers.join(" | ")} → ${run.end})`);
  await shot("actions-done");
  await loopsTab();
  await turn.click({ force: true });
  await page.waitForTimeout(200);
  check(!(await on()), "EV the switch turns it off at once");
  // ── main moves on the remote: a flow waiting for it says what a merge would conflict in ──
  await page.evaluate(() => ((window as any).__pvLoops.eventMs.host = 1500));
  git2("push", "-q", "origin", "HEAD:main");
  git2("--git-dir", join(tmp, "hub.git"), "symbolic-ref", "HEAD", "refs/heads/main");
  git2("fetch", "-q");
  git2("remote", "set-head", "origin", "main");
  git2("switch", "-q", "-c", "feature");
  writeFileSync(join(proj, "mine.txt"), "feature\n");
  git2("commit", "-qam", "mine too");
  execFileSync("git", ["clone", "-q", join(tmp, "hub.git"), join(tmp, "theirs")]);
  const theirs = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: join(tmp, "theirs"), stdio: "pipe" });
  await putLoop("sync", [A("first", "Start"), V("m", "mainMoved", "Main moved"), A("read", "Read it"), E()], C([["first", "m"], ["m", "read"], ["read", "end"]]), { version: 6 });
  const mark2 = await L<number>("L.agent.getState().items.length");
  await loopsTab();
  await arm("sync");
  await panel().locator("textarea").first().fill("Watch main");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => (window as any).__pvLoops.agent.getState().items.some((i: any) => i.kind === "loop" && i.detail === "waiting for new commits on main…"), null, { timeout: 30000 });
  writeFileSync(join(tmp, "theirs/mine.txt"), "theirs\n");
  theirs("commit", "-qam", "Theirs first");
  theirs("push", "-q");
  await page.waitForFunction(() => !(window as any).__pvLoops.loop.getState().running, null, { timeout: 30000 }).catch(() => {});
  const mainText = await L<string>(`L.agent.getState().items.slice(${mark2}).filter((i) => i.kind === "user").at(-1)?.text ?? ""`);
  check(mainText.includes("Theirs first") && mainText.includes("Merging it into feature would conflict in:\n- mine.txt") && git2("log", "-1", "--format=%s").trim() === "mine too", `EV main moved: told with the conflict, nothing pulled (${mainText.slice(mainText.indexOf("From the previous")).replace(/\n/g, " ⏎ ")})`);
}

/** Undo and redo by icon, key and menu, wherever the focus is; a removed step takes its connections along. */
async function undoPart() {
  await putLoop("back", [A("dev"), A("review"), S("test", "pv-check"), E()], C([["dev", "review"], ["review", "test", "pass"], ["review", "dev", "fail"], ["test", "end"]]));
  await loopsTab();
  await place.openFlow("back");
  await dialog().waitFor();
  const card = dialog().locator('.react-flow__node[data-id="review"]');
  const undo = dialog().getByRole("button", { name: /^Undo \(/ });
  const redo = dialog().getByRole("button", { name: /^Redo \(/ });
  const name = dialog().getByRole("textbox", { name: "Name", exact: true });
  const is = async (steps: number, lines: number, msg: string) => {
    await page.waitForTimeout(300);
    const g = await graph();
    const loose = g.edges.filter((e: any) => ![e.from, e.to].every((id) => g.nodes.some((n: any) => n.id === id))).length;
    const drawn = await dialog().locator(".react-flow__edge").count();
    check(g.nodes.length === steps && g.edges.length === lines && drawn === lines && !loose, `IDE-204 ${msg} (${g.nodes.length} steps, ${g.edges.length} connections, ${drawn} drawn, ${loose} loose)`);
  };
  check((await undo.isDisabled()) && (await redo.isDisabled()), "IDE-204 Undo and Redo are in the toolbar, grey until there is a change");
  await card.click();
  await page.keyboard.press("Delete");
  await is(3, 1, "a removed step takes the three connections attached to it along");
  await undo.click();
  await is(4, 4, "the Undo icon brings the step and its connections back");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await is(3, 1, "⇧⌘Z works right after the icon turned grey");
  await undo.click();
  await redo.click();
  await is(3, 1, "the Redo icon removes it again");
  await page.keyboard.press("ControlOrMeta+z");
  await is(4, 4, "⌘Z works right after the Redo icon turned grey");
  await card.click();
  await dialog().getByRole("button", { name: "Remove step" }).click();
  await is(3, 1, "the panel's Remove step takes the connections along");
  await page.keyboard.press("ControlOrMeta+z");
  await is(4, 4, "⌘Z after the panel's Remove step");
  await card.click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Remove step/ }).click();
  await is(3, 1, "the menu's Remove step takes the connections along");
  await page.keyboard.press("ControlOrMeta+z");
  await is(4, 4, "⌘Z after the menu's Remove step");
  await dialog().getByRole("button", { name: "Add an agent step" }).click();
  await is(5, 4, "a step added");
  await page.keyboard.press("ControlOrMeta+z");
  await is(4, 4, "⌘Z right after adding a step, with its name focused, takes the step back");
  await card.click();
  await name.click();
  await page.keyboard.press("End");
  await page.keyboard.type("xyz");
  await page.keyboard.press("ControlOrMeta+z");
  await is(4, 4, "⌘Z in a field with words typed is about the words");
  check((await name.count()) === 1 && !(await name.inputValue()).includes("xyz") && (await name.evaluate((e) => e === document.activeElement)), `IDE-204 and the field keeps the focus (${await name.inputValue()})`);
}
/** Several steps at once, the connections, the toolbar in a narrow window: what the editor does with the mouse, the keys and the menus. */
async function severalPart() {
  await putLoop("many", [A("dev"), A("review", "", { readOnly: true }), A("security", "", { readOnly: true }), S("test", "pv-check"), H("ask", "Fine?"), E()], C([["dev", "review"], ["review", "security", "pass"], ["review", "dev", "fail", 3], ["security", "test"], ["test", "ask", "pass"], ["test", "dev", "fail"], ["ask", "end", "pass"], ["ask", "dev", "fail"]]));
  await loopsTab();
  await place.openFlow("many");
  await dialog().waitFor();
  await pickFrom("Arrange the steps", /^Arrange all steps/);
  await page.waitForTimeout(500);
  const card = (id: string) => dialog().locator(`.react-flow__node[data-id="${id}"]`);
  const picked = () => dialog().locator(".react-flow__node.selected").evaluateAll((els) => els.map((e) => e.getAttribute("data-id")).join());
  const menu = () => page.locator("[role=menu]").last();
  const entries = async () => (await menu().waitFor(), (await menu().locator("[role=menuitem]").allInnerTexts()).map((x) => x.split("\n")[0]!));
  const esc = async () => (await page.waitForFunction(() => !!document.activeElement?.closest("[role=menu]"), null, { timeout: 5000 }), await page.keyboard.press("Escape"), await page.waitForFunction(() => !document.querySelector("[role=menu]"), null, { timeout: 3000 }), await page.waitForTimeout(150));

  // ── the connections: words only for a condition or a limit, no line behind a card ──
  const chips = await dialog().locator(".pv-loop-chip").allInnerTexts();
  check(chips.sort().join() === ["approves", "asks for changes · up to 3×", "on pass", "on fail", "you approve", "you ask for changes"].sort().join(), `LOOK-R39 words on the lines with a condition (${chips.join(", ")})`);
  const over = await page.evaluate(() => {
    const box = (e: Element) => e.getBoundingClientRect();
    const cards = [...document.querySelectorAll(".pv-loop-step")].map(box);
    return [...document.querySelectorAll(".pv-loop-chip")].filter((c) => cards.some((r) => box(c).left < r.right - 1 && r.left < box(c).right - 1 && box(c).top < r.bottom - 1 && r.top < box(c).bottom - 1)).map((c) => c.textContent);
  });
  check(!over.length, `LOOK-R39 none of them over a card (${over.join(", ")})`);
  await shot("several-flow");

  // ── ⇧ click, right-click on one of them, group, undo ──
  await card("review").click();
  await card("security").click({ modifiers: ["Shift"] });
  check((await picked()) === "review,security" && (await dialog().getByRole("form", { name: "2 selected" }).count()) === 1, `IDE-202 ⇧ click selects one more, and the panel is about both (${await picked()})`);
  check((await dialog().locator(".pv-loop-chip[data-dim]").allInnerTexts()).join() !== "" && (await dialog().locator('.pv-loop-chip:not([data-dim])').allInnerTexts()).includes("approves"), "LOOK-R39 the connections of other steps step back");
  await shot("several-selected");
  await card("security").click({ button: "right" });
  const l = await entries();
  check(["Group in parallel", "Line up in a row", "Line up in a column", "Copy names", "Remove 2 steps"].every((x) => l.includes(x)), `IDE-202 right-click on one of them is about both (${l.join(", ")})`);
  await shot("several-menu");
  await menu().getByRole("menuitem", { name: /^Group in parallel/ }).click();
  await page.waitForTimeout(500);
  let g = await graph();
  check(g.nodes.filter((n: any) => n.group === "parallel-1").length === 2 && g.edges.length === 7, `IDE-203 they are a group now, without the connection between them (${g.edges.length} connections)`);
  await shot("several-grouped");
  await page.keyboard.press("ControlOrMeta+z");
  await page.waitForTimeout(300);
  g = await graph();
  check(!g.nodes.some((n: any) => n.kind === "parallel") && g.edges.length === 8, "IDE-204 ⌘Z right after it takes it back");

  // ── what can't be grouped says why ──
  await card("dev").click();
  await card("test").click({ modifiers: ["ControlOrMeta"] });
  await card("test").click({ button: "right" });
  await menu().waitFor();
  const no = menu().getByRole("menuitem", { name: /^Group in parallel/ });
  check((await no.getAttribute("aria-disabled")) === "true" && (await no.innerText()).includes('"test" is a check'), `IDE-203 a check can't be in a group, and the menu says so (${(await no.innerText()).replace(/\n/g, " · ")})`);
  await esc();

  // ── a box, moving together, Esc ──
  const pane = (await dialog().locator(".react-flow__pane").boundingBox())!;
  const to = (await card("security").boundingBox())!;
  await page.keyboard.down("Shift");
  await page.mouse.move(pane.x + 8, pane.y + 60);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, pane.y + pane.height - 60, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  await page.waitForTimeout(150);
  check((await picked()) === "dev,review,security", `IDE-202 ⇧ and a drag on the empty canvas selects what the box touches (${await picked()})`);
  const at = async () => Object.fromEntries((await graph()).nodes.map((n: any) => [n.id, n.y]));
  const was = await at();
  const from = (await card("review").boundingBox())!;
  await page.mouse.move(from.x + 60, from.y + 30);
  await page.mouse.down();
  await page.mouse.move(from.x + 60, from.y + 110, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(200);
  const now = await at();
  const by = ["dev", "review", "security"].map((id) => now[id] - was[id]);
  check(by[0]! > 20 && new Set(by).size === 1 && now.test === was.test, `IDE-202 a drag of one moves all of them (${by.join(", ")})`);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
  check((await picked()) === "" && (await dialog().isVisible()), "IDE-202 Esc lets go of them, and the editor stays");

  // ── a line's words open the connection, right-click has its menu ──
  await dialog().locator(".pv-loop-chip", { hasText: "asks for changes · up to 3×" }).click();
  const most = inspector().getByRole("spinbutton", { name: "At most" });
  check((await most.getAttribute("aria-valuenow")) === "3" && (await inspector().getAttribute("aria-label")) === "Step review", "LOOK-R38 the words of a line open it in the panel, under the step it leaves");
  await shot("several-connection");
  await dialog().locator(".pv-loop-chip", { hasText: "asks for changes · up to 3×" }).click({ button: "right" });
  const e = await entries();
  check(e.join() === "Edit connection,Taken,Reverse,Remove connection", `LOOK-R39 right-click on them (${e.join(", ")})`);
  await esc();
  // the panel: a card of Goes to, a setting's empty room
  await inspector().getByRole("button", { name: /^If it approves: security/ }).click({ button: "right" });
  check((await entries())[0] === "Edit connection", "LOOK-R38 right-click on a connection in the panel");
  await esc();

  // ── all of them, removed, back ──
  await toFlow();
  const rounds = dialog().getByRole("spinbutton", { name: "Rounds per step" });
  await dialog().getByRole("button", { name: "Fewer rounds" }).click();
  check((await rounds.innerText()) === "4" && (await graph()).max === 4, "LOOK-R38 Rounds per step is changed with − and +");
  await card("ask").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Delete");
  await page.waitForTimeout(200);
  check((await graph()).nodes.length === 0 && (await statusText(/^Removed/)) === "Removed 6 steps and 8 connections", `IDE-204 ⌘A and Delete, and it says what went (${await statusText(/^Removed/)})`);
  await dialog().getByRole("button", { name: "Undo", exact: true }).click();
  await page.waitForTimeout(300);
  check((await graph()).nodes.length === 6 && (await graph()).edges.length === 8, "IDE-204 Undo beside it brings all of it back");

  // ── the toolbar in a narrow window ──
  const bar = dialog().getByRole("toolbar", { name: "Flow" });
  const names = () => bar.locator(".pv-loop-bar__name:visible").count();
  const wide = await names();
  await page.setViewportSize({ width: 1000, height: 800 });
  await page.waitForTimeout(300);
  const run = (await dialog().getByRole("button", { name: "More ways to run" }).boundingBox())!;
  const edge = (await dialog().boundingBox())!;
  check(wide === 8 && (await names()) === 0 && run.x + run.width <= edge.x + edge.width && (await bar.evaluate((b) => b.scrollWidth <= b.clientWidth)), `LOOK-R40 one row: names with room for them (${wide}), icons without (${await names()})`);
  await shot("several-narrow");
  await page.setViewportSize({ width: 1600, height: 950 });
  await page.evaluate(() => (window as any).__pvLoops.editor.getState().forget((window as any).__pv.getState().snapshot.rootDir, "many"));
}

/** The Flows view: a flow run with nothing typed, in its own copy; its question and its changes answered there; a schedule. */
/** Flows an assistant draws: from the chat (it opens in the editor, unsaved) and in the editor (a new one, a change to keep or undo). */
async function drawPart() {
  if (!(await L<boolean>("!!L"))) await open();
  const menu = () => page.getByRole("menu").last();
  const items = async () => (await menu().waitFor(), (await menu().getByRole("menuitem").allInnerTexts()).map((t) => t.trim()));
  // the menu is gone before the next press: another Escape would close the editor
  const esc = async () => (await page.keyboard.press("Escape"), await page.waitForFunction(() => !document.querySelector("[role=menu]"), null, { timeout: 3000 }), await page.waitForTimeout(100));
  const draft = () => L<any>("L.editor.getState().drafts[L.editor.getState().current]");
  await openPanel();
  await type("Make me a flow [[flow drawn]]");
  await dialog().waitFor({ timeout: 20000 });
  await page.waitForTimeout(400);
  const d = await draft();
  check(d.graph.name === "drawn" && d.graph.nodes.length === 7 && d.saved === undefined && !d.before, "DR1 the chat's flow opens in the editor as an unsaved draft");
  check(!existsSync(loopFile("drawn")), "DR1 nothing is written");
  const notes = dialog().getByRole("group", { name: "Check before you save" });
  check((await notes.getByRole("button").count()) === 2 && (await dialog().getByRole("group", { name: "You asked for" }).innerText()).includes("Make me a flow"), "DR2 what was decided for you, and what you asked");
  await shot("draw-draft");
  await notes.getByRole("button").first().click({ button: "right" });
  check((await items()).join() === "Show step,Copy note", "DR2 a note's menu");
  await esc();
  await notes.getByRole("button").first().click();
  check((await L<string>("L.editor.getState().selected")) === "when", "DR2 a note shows its step");
  await closeDialog();
  const card = panel().getByRole("group", { name: "Flow drawn" });
  await card.scrollIntoViewIfNeeded();
  check((await card.innerText()).includes("Not saved") && !(await panel().getByText('"nodes"').count()), "DR3 the chat has a card, not the JSON");
  await shot("draw-chat");
  await card.click({ button: "right", position: { x: 200, y: 14 } });
  check((await items()).join() === "Open flow,Save flow,Copy name,Copy as JSON", "DR3 the card's menu");
  await esc();
  await card.getByRole("button", { name: "Save", exact: true }).click();
  await card.locator('[data-flow-state="saved"]').waitFor({ timeout: 5000 });
  check(existsSync(loopFile("drawn")) && !(await L<any>("Object.keys(L.triggers.getState().on).length")), "DR4 Save on the card writes it; it isn't turned on");
  await card.getByRole("button", { name: "Open flow" }).click();
  await dialog().waitFor();

  // a change, in words
  const line = () => dialog().getByRole("textbox", { name: "Tell Claude what to change" });
  await line().fill("Only on Mondays, and let me look instead of the PR");
  await dialog().getByRole("button", { name: "Change it" }).click();
  const review = dialog().locator("[data-flow-review]");
  await review.waitFor({ timeout: 10000 });
  await page.waitForTimeout(500);
  const rows = await dialog().getByRole("group", { name: "What changed" }).getByRole("button").allInnerTexts();
  check(rows.length === 3 && rows[0]!.includes("Weekdays at 07:00 → Every Monday at 07:00") && rows.some((r) => r.includes("Removed")) && rows.some((r) => r.includes("New")), `DR5 the changes are listed (${rows.length})`);
  check((await dialog().locator('.pv-loop-step[data-change="removed"]').count()) === 1 && (await dialog().locator('.pv-loop-step[data-change="added"]').count()) === 1 && (await dialog().locator('.pv-loop-step[data-change="changed"]').count()) === 1, "DR5 and marked on the canvas");
  check((await dialog().getByRole("button", { name: "Save", exact: true }).isDisabled()) && (await dialog().getByRole("button", { name: "Run now" }).isDisabled()), "DR5 nothing saves or runs before you decide");
  await shot("draw-change");
  await review.click({ button: "right", position: { x: 300, y: 8 } });
  check((await items()).join() === "Keep changes,Undo changes,Copy changes", "DR5 the bar's menu");
  await esc();
  await dialog().locator('.pv-loop-step[data-change="removed"]').click({ button: "right" });
  check((await items()).join() === "Keep changes,Undo changes,Copy change", "DR5 a removed step's menu");
  await esc();
  await dialog().getByRole("group", { name: "What changed" }).getByRole("button").first().click({ button: "right" });
  check((await items())[0] === "Show step", "DR5 a change's menu");
  await esc();
  await dialog().getByRole("group", { name: "You asked for" }).click({ button: "right" });
  check((await items()).join() === "Copy request", "DR5 the request's menu");
  await esc();
  await review.getByRole("button", { name: "Undo" }).click();
  check((await graph()).nodes.some((n: any) => n.do === "request") && !(await draft()).before, "DR6 Undo brings the flow back");
  await line().fill("[[slow]] Only on Mondays");
  await dialog().getByRole("button", { name: "Change it" }).click();
  await dialog().getByRole("button", { name: "Stop" }).click();
  await line().waitFor({ timeout: 5000 });
  check(!(await draft()).before && (await draft()).drawing === undefined, "DR6 Stop leaves the flow as it was");
  await line().fill("[[never]] Only on Mondays");
  await dialog().getByRole("button", { name: "Change it" }).click();
  check(/can't be used/.test(await dialog().getByRole("alert").innerText({ timeout: 5000 })) && (await line().inputValue()).includes("[[never]]"), "DR6 an unusable answer is said, and your words stay");
  await line().fill("[[bad]] Only on Mondays");
  await dialog().getByRole("button", { name: "Change it" }).click();
  await review.waitFor({ timeout: 10000 });
  await review.getByRole("button", { name: "Keep changes" }).click();
  await saveDialog();
  check(readFileSync(loopFile("drawn"), "utf8").includes('"look"'), "DR7 asked again after a bad answer; kept, then saved");
  await closeDialog();
  check((await card.locator("[data-flow-state]").getAttribute("data-flow-state")) !== "new", "DR7 the card knows the flow is saved");

  // a new flow from the editor
  await newLoop("by-words");
  const ask = dialog().getByRole("textbox", { name: "What should this flow do?" });
  await dialog().getByText("Claude draws the steps").click({ button: "right" });
  check((await items()).join() === "Start with an empty flow", "DR8 an empty flow's menu");
  await esc();
  await ask.fill("Update the packages every weekday");
  await shot("draw-start");
  await dialog().getByRole("button", { name: "Draw it" }).click();
  await dialog().locator(".pv-loop-step").first().waitFor({ timeout: 10000 });
  const g = await graph();
  check(g.name === "by-words" && g.nodes.length === 7 && !(await draft()).before && !existsSync(loopFile("by-words")), "DR8 an empty flow drawn from words, unsaved");
  await closeDialog();
  await newLoop("by-hand");
  await dialog().getByRole("button", { name: "Start with an empty flow" }).click();
  check(await dialog().getByText("No steps", { exact: true }).isVisible(), "DR9 or filled by hand");

  // an unsaved flow is open: the chat's new one waits on its card
  await dialog().getByRole("button", { name: "Add an agent step" }).click();
  await L('void L.agent.getState().send("Another [[flow second]]")');
  check((await statusText(/drew "second"/)) !== "" && (await graph()).name === "by-hand", "DR10 an unsaved flow stays open; the new one waits in the chat");
  await closeDialog();
  await idle();
  await type("Broken [[flow third broken]]");
  await panel().getByRole("group", { name: "A flow that can't be used" }).waitFor({ timeout: 10000 });
  await idle();
  check(!(await dialog().isVisible()), "DR11 a flow that can't be read is said, and opens nothing");
  await panel().getByRole("group", { name: "A flow that can't be used" }).click({ button: "right", position: { x: 5, y: 5 } });
  check((await items()).join() === "Ask Claude to draw it again", "DR11 its menu");
  await esc();
}

/** "Send notification": the step in the editor, its card in another view, the bell and its list (IDE-212 to IDE-214). */
async function notifyPart() {
  const entries = async (at: Locator) => {
    await at.click({ button: "right" });
    await page.locator("[role=menu]").last().waitFor();
    const l = (await page.locator("[role=menu]").last().locator("[role=menuitem]").allInnerTexts()).map((x) => x.split("\n")[0]!).join(", ");
    await page.keyboard.press("Escape");
    await page.locator("[role=menu]").last().waitFor({ state: "hidden" });
    return l;
  };
  await openPanel();
  await newLoop("tells");
  await dialog().getByRole("button", { name: /^Add what the app does/ }).click();
  await page.getByRole("menuitem", { name: "Send notification" }).click();
  const step = inspector().locator('[data-loop-action="notify"]');
  await step.waitFor();
  check((await inspector().innerText()).includes("Write what the notification says."), "NO an empty message is a problem, said in the panel");
  await step.getByRole("textbox", { name: "Message" }).fill("The review of `cart.ts` is done on {branch}");
  await step.getByLabel("Kind").selectOption("done");
  const seen = step.locator(".pv-notice");
  check((await seen.innerText()).includes("The review of cart.ts is done on main") && (await seen.getAttribute("data-kind")) === "done", "NO the panel shows the card as it will be");
  check((await dialog().locator(".pv-loop-step", { hasText: "Send notification" }).innerText()).includes("The review of cart.ts"), "NO the step says its message");
  await page.waitForTimeout(400);
  await shot("notify-editor");
  await closeDialog();
  const discard = page.getByRole("button", { name: /^(Discard|Don.t save)/ });
  if (await discard.isVisible().catch(() => false)) await discard.click();
  const tell = (id: string, text: string, tone: string) => ({ id, kind: "action", label: "Send notification", do: "notify", text, tone, x: 0, y: 0 });
  await putLoop("night", [A("review", "[[say Fine.]]"), tell("one", "The review is done", "warning"), tell("two", "Tests failed in `cart.ts`", "failed"), E()], C([["review", "one"], ["one", "two"], ["two", "end"]]), { version: 12, title: "Night review" });
  await place.open("Flows");
  await page.getByRole("button", { name: "Run Night review now" }).click();
  const ask = page.getByRole("dialog", { name: /^Run / });
  await ask.waitFor();
  await ask.getByRole("radio", { name: /^In the project folder|^The project folder/ }).check();
  await ask.getByRole("button", { name: "Run", exact: true }).click();
  const card = page.locator("[data-flow-notice] .pv-notice");
  await card.waitFor({ timeout: 30000 });
  await page.waitForFunction(() => (window as any).__pvLoops.runs.getState().runs[(window as any).__pv.getState().snapshot.rootDir]?.[0]?.state === "passed", null, { timeout: 30000 });
  await page.waitForTimeout(500);
  const words = await card.innerText();
  check(/Night review/.test(words) && /1 of 2/.test(words) && /The review is done/.test(words), `NO the card has the flow's name and the first of two (${words.replaceAll("\n", " · ")})`);
  await shot("notify-run");
  // another view: the card is there, and opens the run
  await page.getByRole("tab", { name: /^(Show )?(Files|Explorer|Project)/ }).first().click();
  await page.waitForTimeout(400);
  await card.getByRole("button", { name: "Open run" }).waitFor({ timeout: 5000 });
  check((await entries(card)) === "Open run, Copy message, Ask Claude about this notification, Close, Close all", "NO right-click on the card");
  await shot("notify-card");
  // the app's own message stands in front, then the flow's is back
  await page.evaluate(() => (window as any).__pv.getState().notify("Saved", "done"));
  check((await page.locator(".pv-noticeplace").innerText()).includes("Saved"), "NO the app's own message goes first");
  await page.locator(".pv-noticeplace").getByRole("button", { name: "Close" }).click();
  await card.getByRole("button", { name: "Close" }).click();
  await page.waitForTimeout(300);
  check((await card.getAttribute("data-kind")) === "failed", "NO then the next one, a failure");
  await shot("notify-failed");
  const bell = page.locator(".pv-status__bell");
  check((await bell.innerText()).trim() === "1", "NO the bell counts the one not seen");
  check((await entries(bell)) === "Show notifications, Notification settings…, Copy all notifications, Clear all notifications", "NO right-click on the bell");
  await bell.click();
  const rows = page.locator(".pv-notes__row");
  await rows.first().waitFor();
  check((await rows.count()) === 2 && (await card.count()) === 0 && (await bell.innerText()).trim() === "", "NO the list has both, newest first, and no card stands over it");
  await page.waitForTimeout(300);
  await shot("notify-list");
  check((await entries(rows.first())) === "Open run, Copy message, Ask Claude about this notification, Remove", "NO right-click on a row");
  await rows.first().focus();
  await page.keyboard.press("Shift+F10");
  check(await page.getByRole("menuitem", { name: "Remove" }).isVisible().catch(() => false), "NO the row's menu opens from the keyboard");
  await page.keyboard.press("Escape");
  await rows.last().click();
  await page.locator(".pv-fl").last().getByText("Fine.").waitFor({ timeout: 10000 });
  check(true, "NO a row opens its run");
  await page.reload();
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 20000 });
  await bell.click();
  await rows.first().waitFor();
  check((await rows.count()) === 2, "NO the list is there after a restart");
  await page.getByRole("button", { name: "Clear all" }).click();
  await bell.waitFor({ state: "hidden" });
  check(true, "NO cleared, the bell is gone");
}
async function flowsPart() {
  await openPanel();
  const chat = () => L<number>("L.agent.getState().items.length");
  const before = await chat();
  const strip = () => panel().locator("[data-ai-threads] [role=tab]").count();
  const threads = await strip();
  await putLoop("look", [A("read", "[[say All good here.]]"), E()], C([["read", "end"]]));
  await putLoop("fix", [A("work", "[[write new-note.txt]]\n[[say Wrote it.]]"), { id: "keep", kind: "action", label: "Commit changes", do: "commit", x: 0, y: 0 }, H("check", "Is the note right?"), E()], C([["work", "keep"], ["keep", "check", "pass"], ["check", "end", "pass"]]), { version: 5 });
  // (the flows stay uncommitted: the copy, which holds what's committed, hasn't got them and commits all the same, SEC-10)
  const view = page.getByRole("tab", { name: /^Agents & flows/ });
  await view.click();
  const side = page.locator(".pv-fl-side");
  const main = page.locator(".pv-fl").last();
  const column = page.getByRole("region", { name: "Runs", exact: true });
  const pill = page.locator("[data-flow-pill]");
  const pillCard = page.locator(".pv-pill__card");
  await side.getByRole("list", { name: "Flows" }).waitFor();
  const row = (n: string) => side.getByRole("listitem", { name: n, exact: true });
  await row("look").waitFor();
  // ── run now: asked once where it works ──
  await row("look").getByRole("button", { name: "Run look now" }).click();
  const ask = page.getByRole("dialog", { name: "Run look" });
  await ask.waitFor();
  check((await ask.getByRole("radio", { checked: true }).count()) === 0 && (await ask.getByRole("button", { name: "Run", exact: true }).isDisabled()), "RUN where it works is asked, with nothing picked");
  await shot("flows-ask");
  await ask.getByRole("radio", { name: /^Its own copy/ }).check();
  await ask.getByRole("button", { name: "Run", exact: true }).click();
  // the newest run, once it is this part's own: other parts left theirs
  const state = (s: string) => page.waitForFunction((want) => { const w = window as any; const r = w.__pvLoops.runs.getState().runs[w.__pv.getState().snapshot.rootDir]?.[0]; return ["look", "fix"].includes(r?.flow) && r.state === want; }, s, { timeout: 30000 }).then(() => true, () => false);
  check(await state("passed"), "RUN it ran to its end with nothing typed");
  await main.getByText("All good here.").waitFor({ timeout: 15000 });
  // the copy goes just after the run's end
  await main.getByText("It changed nothing, so the copy is gone.").waitFor({ timeout: 10000 }).catch(() => {});
  check((await main.innerText()).includes("It changed nothing, so the copy is gone.") && execFileSync("git", ["branch", "--list", "pervidere/look-*"], { cwd: proj, encoding: "utf8" }) === "", "RUN a copy nothing was changed in is gone");
  check((await chat()) === before && (await strip()) === threads, "RUN neither the conversation nor the thread strip knows of it");
  await shot("flows-passed");
  // ── a question and changes, answered in the view ──
  await row("fix").getByRole("button", { name: "Run fix now" }).click();
  await page.getByRole("dialog", { name: "Run fix" }).getByRole("radio", { name: /^Its own copy/ }).check();
  await page.getByRole("dialog", { name: "Run fix" }).getByRole("button", { name: "Run", exact: true }).click();
  const card = main.getByRole("article", { name: "Checkpoint check" });
  await card.getByRole("button", { name: "Approve" }).waitFor({ timeout: 30000 });
  await page.waitForTimeout(400);
  check((await row("fix").innerText()).includes("Needs you") && (await page.getByRole("tab", { name: "Agents & flows, a flow needs you" }).count()) === 1 && (await pill.innerText()).includes("needs you"), "RUN a question shows on the flow, the activity bar and the top bar");
  check((await pillCard.count()) === 0, "PILL its card stays closed over the run itself");
  await shot("flows-asks");
  const right = async (at: Locator, position?: { x: number; y: number }) => {
    await at.click({ button: "right", ...(position ? { position } : {}) });
    const l = (await page.locator("[role=menu]").last().locator("[role=menuitem]").allInnerTexts()).map((x) => x.split("\n")[0]!);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
    return l.join(", ");
  };
  const m1 = await right(row("look"), { x: 40, y: 14 });
  check(m1 === "Open in the flow editor, Run now, Run with a message…, Pin to the top, Copy name, Copy file path, Delete…", `RUN right-click on a flow (${m1})`);
  const m2 = await right(column.getByRole("option").first());
  check(m2.startsWith("Show the run, Open its flow, Stop"), `RUN right-click on a run (${m2})`);
  // ── the runs' column: every flow's, then one's ──
  check(/^Runs\s+\d+$/.test(await column.getByRole("heading").innerText()) && /fix[\s\S]*look/.test(await column.innerText()), "COL the column lists every flow's runs");
  await row("look").locator(".pv-fl-row__main").click();
  check((await column.getByRole("heading").innerText()).includes("of look") && !(await column.innerText()).includes("fix") && (await main.getByRole("heading", { name: "look", level: 1 }).count()) === 1 && !(await dialog().isVisible()), "COL a press on a flow lists its runs, the newest open");
  const m4 = await right(column.getByRole("heading"));
  check(m4 === "Run now, Open in the flow editor, Show the runs of all flows, Copy how they went", `COL right-click on the column (${m4})`);
  await shot("flows-column-one");
  const wide = async () => (await column.boundingBox())!.width;
  const was = await wide();
  const edge = (await column.boundingBox())!;
  await page.mouse.move(edge.x + edge.width, 800);
  await page.mouse.down();
  await page.mouse.move(edge.x + edge.width + 60, 800, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  check(Math.abs((await wide()) - was - 60) <= 2 && (await page.evaluate(() => localStorage.getItem("pervidere.flowRunsWidth"))) === String(Math.round(await wide())), `COL its edge is dragged and kept (${was} → ${await wide()})`);
  await page.getByRole("radio", { name: /^Skills/ }).click();
  check((await column.count()) === 0, "COL agents and skills have no such column");
  await page.getByRole("radio", { name: /^Flows/ }).click();
  await side.getByRole("button", { name: /^All flows/ }).click();
  check(/^Runs\s+\d+$/.test(await column.getByRole("heading").innerText()), "COL All flows lists every run again");
  // ── the pill and its card, wherever you are ──
  await page.getByRole("tab", { name: /^Explorer/ }).first().click();
  await box().click();
  await page.waitForTimeout(300);
  const docked = page.locator(".pv-ask").filter({ hasText: "fix" });
  check((await docked.isVisible()) && (await pillCard.count()) === 0, "PILL away from the run, with the chat open, its question is over the message box and the card stays closed");
  check((await page.locator("[data-needs-you]").count()) === 0, "PILL …said once: no other badge counts it");
  check(await box().evaluate((el) => el === document.activeElement), "PILL …and the message box keeps the focus");
  await docked.getByRole("button", { name: /^Answer later/ }).click();
  await pillCard.waitFor({ timeout: 5000 }).catch(() => {});
  check((await pillCard.isVisible()) && (await pillCard.getByRole("article", { name: "Checkpoint check" }).isVisible()) && (await pillCard.innerText()).includes("fix needs you"), "PILL put aside with Answer later, its question opens under the pill");
  await shot("pill-asks");
  const m5 = await right(pill);
  check(m5.startsWith("Show the run, Open its flow, Stop"), `PILL right-click on it (${m5})`);
  await pillCard.getByRole("button", { name: "Close" }).click();
  check((await pillCard.count()) === 0 && (await pill.innerText()).includes("needs you"), "PILL closed, the pill still says so");
  await pill.click();
  check((await pillCard.getByRole("list", { name: "Steps" }).innerText()).replace(/\s+/g, " ").includes("work Done"), "PILL a press opens the card with its steps");
  await page.keyboard.press("Escape");
  check((await pillCard.count()) === 0, "PILL Escape closes it");
  await pill.click();
  await pillCard.getByRole("button", { name: "Show the run" }).click();
  await main.getByRole("heading", { name: "fix", level: 1 }).waitFor({ timeout: 5000 }).catch(() => {});
  check((await main.getByRole("heading", { name: "fix", level: 1 }).count()) === 1 && (await pillCard.count()) === 0, "PILL Show the run goes to it");
  const m3 = await right(main.getByRole("heading", { name: "fix", level: 1 }));
  check(m3.startsWith("Show the run"), `RUN right-click on the run's page (${m3})`);
  await column.locator('[role=option]').first().focus();
  await page.keyboard.press("Shift+F10");
  check((await page.locator("[role=menu]").last().locator("[role=menuitem]").count()) > 3, "RUN Shift+F10 opens a run's menu");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
  await card.getByRole("button", { name: "Approve" }).click();
  check(await state("passed"), "RUN answered with a press, it went on to its end");
  const take = main.getByRole("group", { name: "Its changes" });
  await take.waitFor({ timeout: 10000 });
  const log = execFileSync("git", ["log", "--branches=pervidere/fix-*", "-1", "--format=%s|%D"], { cwd: proj, encoding: "utf8" });
  check(/^.+\|pervidere\/fix-/.test(log), `RUN its Commit step committed on the copy's own branch (${log.trim()})`);
  check(!existsSync(join(proj, "new-note.txt")), "RUN what it wrote is not in the project yet");
  await shot("flows-take");
  check((await pill.innerText()).includes("finished · changes to take"), "PILL its changes to take stay in the top bar");
  await take.getByRole("button", { name: "Take the changes" }).click();
  await take.waitFor({ state: "hidden", timeout: 20000 });
  check(existsSync(join(proj, "new-note.txt")) && (await main.innerText()).includes("You took its changes."), "RUN taken, it is");
  check(!(await pill.innerText().catch(() => "")).includes("changes to take"), "PILL taken, the pill lets it go");
  // ── a schedule: drawn, turned on, run when its time comes ──
  await openPanel();
  await newLoop("nightly");
  await dialog().getByRole("button", { name: "Add an agent step" }).click();
  await dialog().getByRole("button", { name: START }).click();
  await page.getByRole("menuitem", { name: "On a schedule" }).click();
  await page.locator("[role=menu]").first().waitFor({ state: "hidden" });
  const g = await graph();
  check(g.start === "on-schedule-1" && g.edges.length === 1 && g.edges[0].to === "step-1", "SCH a schedule goes before the first step, connected to it");
  const next = () => inspector().locator("[data-next-runs]").innerText();
  const weekdays = await next();
  await inspector().getByRole("combobox", { name: "Repeats" }).selectOption({ label: "Every few hours" });
  const hours = await next();
  await inspector().getByRole("combobox", { name: "Repeats" }).selectOption({ label: "Every day" });
  await inspector().getByLabel("At", { exact: true }).last().fill("06:30");
  check(weekdays.includes("09:00") && hours !== weekdays && (await next()).includes("06:30") && (await graph()).nodes.at(-1).every.at === "06:30", `SCH its times are set and the next ones shown (${(await next()).replace(/\n/g, " · ")})`);
  await page.waitForTimeout(300);
  await shot("schedule-editor");
  await saveDialog();
  await dialog().locator(".react-flow__pane").click({ position: { x: 20, y: 300 } });
  check((await dialog().getByRole("combobox", { name: "Works in" }).count()) === 1 && (await dialog().getByRole("combobox", { name: "Stop a run after" }).count()) === 1, "SCH the flow's own fields: where it works, its time");
  await shot("schedule-flow");
  await closeDialog();
  check(JSON.parse(readFileSync(loopFile("nightly"), "utf8")).version === 7, "SCH the file is version 7");
  if (!(await side.isVisible())) await page.getByRole("tab", { name: /^Agents & flows/ }).click();
  await row("nightly").waitFor();
  await row("nightly").locator("label, [data-part=control]").last().click();
  const on = page.getByRole("dialog", { name: "Let nightly run by itself?" });
  await on.getByRole("radio", { name: /^Its own copy/ }).check();
  await shot("schedule-turn-on");
  await on.getByRole("button", { name: "Turn on", exact: true }).click();
  await on.waitFor({ state: "hidden" });
  check(/Every day at 06:30[\s\S]*Next: /.test(await row("nightly").innerText()), `SCH on, it says when it runs next (${(await row("nightly").innerText()).replace(/\n/g, " · ")})`);
  const count = await L<number>("L.runs.getState().runs[window.__pv.getState().snapshot.rootDir].length");
  // away from the view: the pill's card opens by itself
  await page.getByRole("tab", { name: /^Explorer/ }).first().click();
  // as if it was last looked at two days ago
  await page.evaluate(() => { const t = (window as any).__pvLoops.triggers; const s = t.getState().times; t.setState({ times: Object.fromEntries(Object.entries(s).map(([k, v]: any) => [k, k.endsWith(":nightly") ? { ...v, seen: Date.now() - 2 * 86_400_000 } : v])) }); });
  await pillCard.waitFor({ timeout: 20000 }).catch(() => {});
  check(/nightly (started|is running)/.test(await pillCard.innerText().catch(() => "")), "PILL a flow that starts by itself opens its card in any view");
  await shot("pill-started");
  await page.waitForFunction((n) => { const w = window as any; const r = w.__pvLoops.runs.getState().runs[w.__pv.getState().snapshot.rootDir]; return r.length === n + 1 && r[0].state !== "running"; }, count, { timeout: 30000 }).catch(() => {});
  const runs = await L<any[]>("L.runs.getState().runs[window.__pv.getState().snapshot.rootDir]");
  check(runs.length === count + 1 && runs[0].flow === "nightly" && runs[0].state === "passed" && !runs[0].byHand, `SCH its time came: it ran once by itself (${runs[0].why})`);
  await page.waitForTimeout(6000);
  check((await L<number>("L.runs.getState().runs[window.__pv.getState().snapshot.rootDir].length")) === count + 1, "SCH and only once for the two times that went by");
  check((await pillCard.count()) === 0, "PILL the card went by itself");
  await page.getByRole("tab", { name: /^Agents & flows/ }).click();
  await shot("schedule-ran");
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.waitForTimeout(400);
  await shot("flows-narrow");
  await page.setViewportSize({ width: 1600, height: 950 });
  // ── a reload keeps the runs, and what they said ──
  await open();
  await page.getByRole("tab", { name: /^Agents & flows/ }).click();
  await column.locator("[role=option]", { hasText: "look" }).last().click();
  await main.getByText("All good here.").waitFor({ timeout: 10000 }).catch(() => {});
  check((await main.innerText()).includes("All good here."), "RUN after a reload an older run is still readable");
  await row("nightly").locator("label, [data-part=control]").last().click();
  await page.getByRole("tab", { name: /^Agents & flows/ }).click();
  check(!(await side.isVisible()), "RUN the Flows item again leaves the view");
}

/** Events about files: set up with what is there now, started by an assistant's work and by a commit, never by a save of yours. */
async function filesPart() {
  const runsNow = () => L<any[]>("L.runs.getState().runs[window.__pv.getState().snapshot.rootDir] ?? []");
  const side = page.locator(".pv-fl-side");
  const ranBy = async (flow: string, n: number) => {
    for (let i = 0; i < 100; i++) {
      const r = (await runsNow()).filter((x) => x.flow === flow && x.state !== "running");
      if (r.length >= n) return r;
      await page.waitForTimeout(200);
    }
    return (await runsNow()).filter((x) => x.flow === flow);
  };
  const turnOn = async (name: string, copy: boolean) => {
    if (!(await side.isVisible())) await page.getByRole("tab", { name: /^Agents & flows/ }).click();
    const row = side.getByRole("listitem", { name, exact: true });
    await row.locator("label, [data-part=control]").last().click();
    const on = page.getByRole("dialog", { name: `Let ${name} run by itself?` });
    await on.getByRole("radio", { name: copy ? /^Its own copy/ : /^The project folder/ }).check();
    await shot(`files-turn-on-${name}`);
    await on.getByRole("button", { name: "Turn on", exact: true }).click();
    await on.waitFor({ state: "hidden" });
    return row.innerText();
  };
  mkdirSync(join(proj, "src/big"), { recursive: true });
  writeFileSync(join(proj, "src/big/full.ts"), "// x\n".repeat(9));
  writeFileSync(join(proj, "src/big/over.ts"), "// x\n".repeat(20));
  git("add", "-A");
  git("commit", "-qm", "sizes");
  await openPanel();
  await newLoop("too-big");
  await dialog().getByRole("button", { name: "Add an agent step" }).click();
  await inspector().getByRole("textbox", { name: "Instructions" }).fill("[[echo]] Split it.");
  await dialog().getByRole("button", { name: START }).click();
  await page.getByRole("menuitem", { name: "When a file gets too big" }).click();
  await page.locator("[role=menu]").first().waitFor({ state: "hidden" });
  await inspector().getByLabel("Which files", { exact: true }).last().fill("src/big/*.ts");
  await inspector().getByLabel("At most", { exact: true }).last().fill("10");
  const now = inspector().locator("[data-files-now]");
  await now.getByText("1 over the limit").waitFor({ timeout: 8000 }).catch(() => {});
  check(/2 files there now, 1 over the limit[\s\S]*src\/big\/over\.ts: 20/.test(await now.innerText()), `FILES what is there now, as you type (${(await now.innerText()).replace(/\n/g, " · ")})`);
  await page.waitForTimeout(400);
  await shot("files-editor");
  await dialog().locator('.pv-loop-step[data-kind="event"]').click({ button: "right" });
  await page.locator('[role="dialog"] [role="menu"]').waitFor();
  const menu = (await page.locator("[role=menu]").last().locator("[role=menuitem]").allInnerTexts()).map((x) => x.split("\n")[0]!).join(", ");
  check(menu.startsWith("Edit, ") && menu.includes("Copy name") && menu.endsWith("Remove step"), `FILES right-click on its card (${menu})`);
  // the key goes to what has the focus: to the editor, if the menu has none yet
  await page.waitForFunction(() => !!document.activeElement?.closest("[role=menu]"), null, { timeout: 5000 });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
  await saveDialog();
  await closeDialog();
  const saved = JSON.parse(readFileSync(loopFile("too-big"), "utf8"));
  check(saved.version === 9 && saved.nodes.some((n: any) => n.files?.where === "src/big/*.ts" && n.files.limit === 10 && n.files.after === "turn"), "FILES saved with its settings, as version 9");
  await turnOn("too-big", true);
  // by hand, in the app: nothing
  await api("code/save", { path: proj, file: "src/big/full.ts", text: "// x\n".repeat(30) });
  writeFileSync(join(proj, "src/big/hand.ts"), "// x\n".repeat(30));
  await page.waitForTimeout(5000);
  check((await runsNow()).every((r) => r.flow !== "too-big"), "FILES files made too big by hand start nothing");
  git("checkout", "-q", "--", "src/big/full.ts");
  // an assistant goes over the limit: once it has finished, once
  await type("[[write src/big/full.ts]] [[write src/big/full.ts]] [[write src/big/over.ts]]");
  const first = await ranBy("too-big", 1);
  check(first.length === 1 && first[0].state === "passed" && first[0].why === "File over its limit: src/big/full.ts" && first[0].where === "copy", `FILES an assistant's work started it, about the one file that went over (${JSON.stringify(first.map((r) => [r.why, r.state, r.detail]))})`);
  await page.waitForTimeout(4000);
  check((await runsNow()).filter((r) => r.flow === "too-big").length === 1, "FILES once");
  await shot("files-ran");
  // at a commit: a new folder, whoever made it
  const step = (id: string, more: object) => ({ id, label: id, x: 0, y: 0, ...more });
  await api("agent/loops/save", { path: proj, create: true, graph: { version: 9, name: "new-feature", max: 5, layout: "LR", start: "f", nodes: [step("f", { kind: "event", on: "folderAdded", files: { where: "src/features/*", after: "commit", uncovered: true } }), step("a", { kind: "agent", agent: "", instructions: "[[say Looked.]]", x: 260 })], edges: [{ id: "c", from: "f", to: "a", when: "always" }] } });
  await open();
  const said = await turnOn("new-feature", false);
  check(/When a folder is added in src\/features\/\*/.test(said) || said.includes("new-feature"), `FILES its row says what starts it (${said.replace(/\n/g, " · ")})`);
  await page.waitForTimeout(5000);
  mkdirSync(join(proj, "src/features/pay"), { recursive: true });
  writeFileSync(join(proj, "src/features/pay/index.ts"), "export const pay = 1;\n");
  await page.waitForTimeout(5000);
  check((await runsNow()).every((r) => r.flow !== "new-feature"), "FILES a folder made by hand starts nothing");
  git("add", "-A");
  git("commit", "-qm", "pay");
  const second = await ranBy("new-feature", 1);
  check(second.length === 1 && second[0].state === "passed" && second[0].why === "Folder added: src/features/pay", `FILES committed, it does (${JSON.stringify(second.map((r) => [r.why, r.state, r.detail]))})`);
  // off again, and the view closed: the next part starts from the Explorer
  for (const name of ["too-big", "new-feature"]) await side.getByRole("listitem", { name, exact: true }).locator("label, [data-part=control]").last().click();
  check((await L<number>("Object.keys(L.triggers.getState().on).length")) === 0, "FILES both are off again");
  await page.getByRole("tab", { name: /^Agents & flows/ }).click();
  await side.waitFor({ state: "hidden" });
}

/** Events about the import rules: a rule written from the editor, broken by an assistant, put right by the chat, loosened. */
async function architecturePart() {
  const side = page.locator(".pv-fl-side");
  const row = (name: string) => side.getByRole("listitem", { name, exact: true });
  const runsOf = async (flow: string) => (await L<any[]>("L.runs.getState().runs[window.__pv.getState().snapshot.rootDir] ?? []")).filter((r) => r.flow === flow && r.state !== "running");
  const ranBy = async (flow: string, n: number) => {
    for (let i = 0; i < 100 && (await runsOf(flow)).length < n; i++) await page.waitForTimeout(200);
    return runsOf(flow);
  };
  const flip = async (name: string, on: boolean) => {
    if (!(await side.isVisible())) await page.getByRole("tab", { name: /^Agents & flows/ }).click();
    await row(name).locator("label, [data-part=control]").last().click();
    if (!on) return;
    const ask = page.getByRole("dialog", { name: `Let ${name} run by itself?` });
    await ask.getByRole("radio", { name: /^The project folder/ }).check();
    await ask.getByRole("button", { name: "Turn on", exact: true }).click();
    await ask.waitFor({ state: "hidden" });
  };
  const say = async (text: string) => {
      await type(text);
    await page.waitForFunction(() => !(window as any).__pvLoops.agent.getState().running, null, { timeout: 30000 });
  };
  mkdirSync(join(proj, "src/pay"), { recursive: true });
  mkdirSync(join(proj, "src/cart"), { recursive: true });
  writeFileSync(join(proj, "src/cart/cart.ts"), "export const cart = 1;\n");
  writeFileSync(join(proj, "src/pay/pay.ts"), "export const pay = 1;\n");
  git("add", "-A");
  git("commit", "-qm", "pay and cart");
  await openPanel();
  await newLoop("guard");
  await dialog().getByRole("button", { name: "Add an agent step" }).click();
  await dialog().getByRole("button", { name: START }).click();
  await page.getByRole("menuitem", { name: "When a forbidden import appears" }).click();
  await page.locator("[role=menu]").first().waitFor({ state: "hidden" });
  await inspector().getByText("No import rules yet").waitFor({ timeout: 10000 });
  await page.waitForTimeout(300);
  await shot("arch-no-rules");
  await inspector().getByRole("button", { name: "Add an import rule" }).click();
  const form = inspector().getByRole("group", { name: "New import rule" });
  await form.getByRole("textbox", { name: "Folder" }).fill("src/pay");
  await form.getByRole("textbox", { name: "What is imported" }).fill("src/nowhere/x");
  await form.getByRole("textbox", { name: "What it protects" }).fill("payments don't know the cart");
  await form.getByRole("button", { name: "Add to the contract" }).click();
  await form.getByRole("alert").waitFor();
  check(!existsSync(join(proj, "src/pay/.contracts")), `ARCH a rule that can't be checked isn't written (${await form.getByRole("alert").innerText()})`);
  await form.getByRole("textbox", { name: "What is imported" }).fill("src/cart");
  await shot("arch-new-rule");
  await form.getByRole("button", { name: "Add to the contract" }).click();
  const rule = inspector().locator('[data-rule="PAY-R1"]');
  await rule.waitFor({ timeout: 10000 });
  const file = join(proj, "src/pay/.contracts/contract.md");
  const written = readFileSync(file, "utf8");
  check(written.includes("PAY-R1 payments don't know the cart\n  never imports: src/cart\n"), "ARCH the rule is in the folder's contract");
  await rule.click({ button: "right" });
  await page.locator('[role="dialog"] [role="menu"]').waitFor();
  check((await page.locator("[role=menu]").last().locator("[role=menuitem]").allInnerTexts()).join().startsWith("Copy"), "ARCH right-click on a rule");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
  await inspector().getByRole("combobox", { name: "Which rules" }).selectOption({ label: "Only the ones I choose" });
  check((await graph()).nodes.some((n: any) => n.files?.rules?.join() === "PAY-R1"), "ARCH a chosen rule is kept in the step");
  await page.waitForTimeout(300);
  await shot("arch-rules");
  await saveDialog();
  await closeDialog();
  check(JSON.parse(readFileSync(loopFile("guard"), "utf8")).version === 10, "ARCH saved as version 10");
  const step = (id: string, more: object) => ({ id, label: id, x: 0, y: 0, ...more });
  await api("agent/loops/save", { path: proj, create: true, graph: { version: 10, name: "rules", max: 5, layout: "LR", start: "f", nodes: [step("f", { kind: "event", on: "ruleLoosened", files: { where: "**", after: "turn" } }), step("a", { kind: "agent", agent: "", instructions: "[[say Looked.]]", x: 260 })], edges: [{ id: "c", from: "f", to: "a", when: "always" }] } });
  git("add", "-A");
  git("commit", "-qm", "a rule");
  await open();
  await flip("guard", true);
  await flip("rules", true);
  // the chat's own check sends it back, and the assistant puts it right: no run
  await say("[[put src/pay/a.ts import '../cart/cart';]] [[next put src/pay/a.ts export {};]]");
  await page.waitForTimeout(3000);
  check(readFileSync(join(proj, "src/pay/a.ts"), "utf8").includes("export {}") && !(await runsOf("guard")).length, "ARCH an import the assistant put right in the chat starts nothing");
  // it leaves it
  await say("[[put src/pay/b.ts import '../cart/cart';]]");
  const first = await ranBy("guard", 1);
  check(first.length === 1 && first[0].state === "passed" && first[0].why === "Forbidden import: src/pay/b.ts", `ARCH one it left does (${JSON.stringify(first.map((r) => [r.why, r.state, r.detail]))})`);
  await page.waitForTimeout(3000);
  check((await runsOf("guard")).length === 1 && !(await runsOf("rules")).length, "ARCH once, and no rule was loosened");
  await shot("arch-ran");
  // it changes the rule instead of the code
  await say("[[put src/pay/.contracts/contract.md # Pay]]");
  const second = await ranBy("rules", 1);
  check(second.length === 1 && second[0].why === "Rule loosened: PAY-R1", `ARCH a rule it removed is told (${JSON.stringify(second.map((r) => [r.why, r.state, r.detail]))})`);
  await flip("guard", false);
  await flip("rules", false);
  // a circle of imports and a new package: set up in the editor, started by one piece of work each
  writeFileSync(join(proj, "src/cart/one.ts"), "import './two';\n");
  writeFileSync(join(proj, "src/cart/two.ts"), "export {};\n");
  await openPanel();
  await newLoop("tangle");
  await dialog().getByRole("button", { name: "Add an agent step" }).click();
  await dialog().getByRole("button", { name: START }).click();
  await page.getByRole("menuitem", { name: "When imports go in a circle" }).click();
  await page.locator("[role=menu]").first().waitFor({ state: "hidden" });
  const now = inspector().locator("[data-files-now]");
  await now.getByText(/circles? there/).waitFor({ timeout: 10000 });
  await inspector().getByRole("combobox", { name: "Between" }).selectOption({ label: "Folders" });
  await page.waitForTimeout(800);
  check((await graph()).nodes.some((n: any) => n.files?.folders === true), `ARCH circles between files or folders (${(await now.innerText()).replace(/\n/g, " · ")})`);
  await inspector().getByRole("combobox", { name: "Between" }).selectOption({ label: "Files" });
  await now.getByText(/circles? there/).waitFor({ timeout: 10000 });
  await shot("arch-cycle");
  await dialog().getByRole("button", { name: START }).click();
  await page.getByRole("menuitem", { name: "When a package is added" }).click();
  await page.locator("[role=menu]").first().waitFor({ state: "hidden" });
  await now.getByText("package.json file").waitFor({ timeout: 10000 });
  await inspector().getByText("Count devDependencies too").click();
  await page.waitForTimeout(600);
  await shot("arch-package");
  check((await graph()).nodes.some((n: any) => n.on === "packageAdded" && n.files.dev === true), `ARCH the package.json files there are (${(await now.innerText()).replace(/\n/g, " · ")})`);
  await saveDialog();
  await closeDialog();
  await flip("tangle", true);
  await say("[[put src/cart/two.ts import './one';]]");
  const third = await ranBy("tangle", 1);
  check(third[0]?.why === "Import cycle: src/cart/two.ts" && third[0].state === "passed", `ARCH a circle it closed is told (${JSON.stringify(third.map((r) => [r.why, r.state, r.detail]))})`);
  const pkg = JSON.parse(readFileSync(join(proj, "package.json"), "utf8"));
  await say(`[[put package.json ${JSON.stringify({ ...pkg, dependencies: { ...pkg.dependencies, "left-pad": "1.0.0" } })}]]`);
  const fourth = await ranBy("tangle", 2);
  check(fourth.length === 2 && fourth[0].why === "Package added: left-pad", `ARCH and a package it added (${JSON.stringify(fourth.map((r) => [r.why, r.state, r.detail]))})`);
  await flip("tangle", false);
  // an export others use, taken away behind the folder's index
  mkdirSync(join(proj, "src/api"), { recursive: true });
  writeFileSync(join(proj, "src/api/index.ts"), "export * from './calls';\n");
  writeFileSync(join(proj, "src/api/calls.ts"), "export function load(id: string): void {}\n");
  await openPanel();
  await newLoop("api");
  await dialog().getByRole("button", { name: "Add an agent step" }).click();
  await dialog().getByRole("button", { name: START }).click();
  await page.getByRole("menuitem", { name: "When a public API changes" }).click();
  await page.locator("[role=menu]").first().waitFor({ state: "hidden" });
  await now.getByText("src/api/index.ts: 1").waitFor({ timeout: 10000 });
  await page.waitForTimeout(400);
  await shot("arch-api");
  check((await graph()).nodes.some((n: any) => n.on === "apiChanged" && n.files.where === "src/**/index.ts"), `ARCH the files with a public API there are (${(await now.innerText()).replace(/\n/g, " · ")})`);
  await saveDialog();
  await closeDialog();
  await flip("api", true);
  await say("[[put src/api/calls.ts export function load(id: number): void {}]]");
  const fifth = await ranBy("api", 1);
  check(fifth[0]?.why === "Public API changed: src/api/index.ts" && fifth[0].state === "passed", `ARCH an export with another signature is told (${JSON.stringify(fifth.map((r) => [r.why, r.state, r.detail]))})`);
  await flip("api", false);
  rmSync(join(proj, "src/api"), { recursive: true });
  git("checkout", "-q", "--", "package.json");
  rmSync(join(proj, "src/cart/one.ts"));
  rmSync(join(proj, "src/cart/two.ts"));
  git("checkout", "-q", "--", "src/pay/.contracts/contract.md");
  rmSync(join(proj, "src/pay"), { recursive: true });
  git("add", "-A");
  git("commit", "-qm", "no pay");
  await page.getByRole("tab", { name: /^Agents & flows/ }).click();
  await side.waitFor({ state: "hidden" });
}

try {
  await open();
  if (process.env.ONLY === "notify") throw await notifyPart().then(() => "done", (e: Error) => e);
  if (process.env.ONLY === "flows") throw await flowsPart().then(() => "done", (e: Error) => e);
  if (process.env.ONLY === "undo") throw await undoPart().then(() => "done", (e: Error) => e);
  if (process.env.ONLY === "several") throw await severalPart().then(() => "done", (e: Error) => e);
  if (process.env.ONLY === "draw") throw await drawPart().then(() => "done", (e: Error) => e);
  if (process.env.ONLY === "architecture") throw await architecturePart().then(() => "done", (e: Error) => e);
  if (process.env.ONLY === "files") throw await filesPart().then(() => "done", (e: Error) => e);
  if (process.env.ONLY === "events") throw await eventsPart().then(() => "done", (e: Error) => e);
  // ── F2: the file API's gates (the dev server; the unit tests cover the rules) ───────────────────
  const evil = await api("agent/loops/save", { path: proj, create: true, graph: { version: 1, name: "evil", max: 1, layout: "LR", start: "", nodes: [], edges: [] } }, { Origin: "http://evil.example" });
  check(evil.status === 403 && !existsSync(loopFile("evil")), `F2.6 a save from another origin answers 403 and writes nothing (${evil.status})`);
  const big = await api("agent/loops/save", JSON.stringify({ path: proj, create: true, graph: { pad: "x".repeat(130 * 1024) } }));
  check(big.status === 413, `F2.7 a body over 128 KB answers 413 (${big.status})`);
  const evilRole = await api("agent/library/save", { path: proj, kind: "agent", create: true, name: "some-role", description: "x", prompt: "x" }, { Origin: "http://evil.example" });
  check(evilRole.status === 403 && !existsSync(agentFile("some-role")), `F11.8 a role save from another origin answers 403 (${evilRole.status})`);

  // ── D6: the editor's keys never reach the main diagram behind it ───────────────────────────────
  {
    const main = () => page.evaluate(() => {
      const s = (window as any).__pv.getState();
      return { visible: [...s.visible] as string[], selection: [...s.selection] as string[], searchOpen: !!s.searchOpen };
    });
    // the Diagram is a right panel, closed in a new project
    await page.evaluate(() => (window as any).__pv.getState().setPanel("diagram", true));
    await page.locator(".react-flow__pane").first().click({ position: { x: 40, y: 40 } });
    await page.keyboard.press("ControlOrMeta+p");
    await page.keyboard.type("page", { delay: 5 });
    await page.waitForTimeout(400);
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => (window as any).__pv.getState().selection.length > 0, null, { timeout: 10000 }).catch(() => {});
    const before = await main();
    check(before.selection.length > 0 && before.visible.length > 0, `D6 setup: an element is drawn and selected on the main diagram (${before.selection.join(", ")})`);
    await putLoop("keys", [A("a"), A("b"), A("c"), A("d")], C([["a", "b"], ["b", "c"], ["c", "d"]]));
    await loopsTab();
    await place.openFlow("keys");
    await dialog().waitFor();
    // spec-v2 (focus): after a step is removed, focus goes to the previous row of the step list, never to "Add an agent step"
    const focused = () => page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute("data-step") ?? document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName ?? "");
    const focusAfter: string[] = [];
    await (await stepRow("b")).focus();
    await page.keyboard.press("Delete");
    focusAfter.push(await focused());
    await (await stepRow("c")).focus();
    await page.keyboard.press("Backspace");
    focusAfter.push(await focused());
    await dialog().locator('.react-flow__node[data-id="d"]').click();
    await page.keyboard.press("Delete");
    focusAfter.push(await focused());
    check((await graph()).nodes.map((n: any) => n.id).join() === "a", `D6 Delete / Backspace on step rows and a card remove the loop's steps (${(await graph()).nodes.map((n: any) => n.id)})`);
    check(focusAfter.join() === "a,a,a", `focus after Remove step goes to the previous row (${focusAfter.join(" | ")})`);
    // the diagram's other keys, with focus on a step row and on a card; an undo and a redo leave it as it was
    for (const target of ['[data-step="a"]', '.react-flow__node[data-id="a"]']) {
      await toFlow();
      await dialog().locator(target).focus();
      for (const k of ["ControlOrMeta+a", "ControlOrMeta+z", "ControlOrMeta+Shift+z", " ", "ArrowRight"]) await page.keyboard.press(k);
    }
    // the row focused after a removal is selected: Delete removes it too; the last one leaves focus on the list
    check((await graph()).nodes.length === 1, "IDE-204 ⌘Z and ⇧⌘Z go one step back and forward");
    await (await stepRow("a")).focus();
    await page.keyboard.press("Delete");
    await page.keyboard.press("Backspace");
    const lastFocus = await focused();
    check((await graph()).nodes.length === 0 && lastFocus === "Steps", `focus after removing the last step goes to the step list (${lastFocus})`);
    const during = await main();
    check(!during.searchOpen, "D6 Space in the editor doesn't open the diagram's quick add");
    await closeDialog();
    const after = await main();
    check(JSON.stringify(after.visible) === JSON.stringify(before.visible) && JSON.stringify(after.selection) === JSON.stringify(before.selection), `D6 the main diagram is untouched after Delete / Backspace / ⌘A / ⌘Z / Space in the editor (visible ${before.visible.length} → ${after.visible.length}, selection ${before.selection.length} → ${after.selection.length})`);
    // drop the loop and its draft, so the rest of the run doesn't see it
    await page.evaluate(() => (window as any).__pvLoops.editor.getState().forget((window as any).__pv.getState().snapshot.rootDir, "keys"));
    await api("agent/loops/delete", { path: proj, name: "keys" });
    await open();
  }

  // ── F2.8, F3: a new loop drawn on the canvas ────────────────────────────────────────────────────
  await openPanel();
  await panel().getByRole("combobox", { name: "Mode" }).selectOption("edit");
  await newLoop("dev-check");
  check(await dialog().getByRole("textbox", { name: "What should this flow do?" }).isVisible(), "F3 an empty flow asks what it should do");
  await dialog().getByRole("button", { name: "Start with an empty flow" }).click();
  check((await dialog().getByText("No steps").count()) > 0, "F3 or shows the empty canvas");
  for (const tip of ["Add an agent step", "Add an agent step"]) await dialog().getByRole("button", { name: tip }).click();
  await pickFrom(/^Add a checkpoint/, /^Ask me/);
  await dialog().getByRole("button", { name: "Add an end step" }).click();
  const cards = dialog().locator(".react-flow__node");
  await cards.nth(3).waitFor();
  await toFlow();
  check((await cards.count()) === 4 && (await dialog().getByRole("list", { name: "Steps" }).getByRole("listitem").count()) === 4, "F3.2 four cards and four rows");
  check((await dialog().locator('.react-flow__node[data-id="step-1"] .pv-loop-step__chip').innerText()) === "Start", "F3.2 the first step has the Start badge");
  check((await dialog().locator('.react-flow__node[data-id="checkpoint-1"] .pv-loop-step__line').innerText()) === "Waits for you", "F3.2 the checkpoint's second line");
  // F3.3: drag from step-1's source handle to step-2 (one retry, A22)
  for (let attempt = 0; attempt < 2 && !(await graph()).edges.length; attempt++) {
    // the cards glide into place (a transform transition): wait until step-2 stops moving
    for (let i = 0, last = ""; i < 30; i++) {
      const b = JSON.stringify(await dialog().locator('.react-flow__node[data-id="step-2"]').boundingBox());
      if (b === last) break;
      last = b;
      await page.waitForTimeout(150);
    }
    const src = (await dialog().locator('.react-flow__node[data-id="step-1"] .react-flow__handle.source').boundingBox())!;
    const dst = (await dialog().locator('.react-flow__node[data-id="step-2"]').boundingBox())!;
    await page.mouse.move(src.x + src.width / 2, src.y + src.height / 2);
    await page.mouse.down();
    await page.mouse.move(dst.x + 20, dst.y + dst.height / 2, { steps: 12 });
    await page.mouse.move(dst.x + 8, dst.y + dst.height / 2, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(200);
  }
  let g = await graph();
  check(g.edges.length === 1 && g.edges[0].from === "step-1" && g.edges[0].to === "step-2" && g.edges[0].when === "always", `F3.3 a drag connects step-1 → step-2, always (${JSON.stringify(g.edges)})`);
  // F3.9: onto itself → nothing
  {
    const src = (await dialog().locator('.react-flow__node[data-id="step-2"] .react-flow__handle.source').boundingBox())!;
    const self = (await dialog().locator('.react-flow__node[data-id="step-2"]').boundingBox())!;
    await page.mouse.move(src.x + 5, src.y + 5);
    await page.mouse.down();
    await page.mouse.move(self.x + 30, self.y + 30, { steps: 8 });
    await page.mouse.up();
    check((await graph()).edges.length === 1, "F3.9 a step can't connect to itself");
  }
  await selectStep("step-1");
  await inspector().getByRole("button", { name: "Then: step-2" }).click();
  await inspector().getByRole("button", { name: "Reverse" }).click();
  g = await graph();
  check(g.edges[0].from === "step-2" && g.edges[0].to === "step-1", "F3.4 Reverse turns the connection around in the store");
  check((await dialog().locator(".react-flow__edge").first().getAttribute("aria-label")) === "step-2 to step-1, always", "F3.4 the edge's aria-label reads \"step-2 to step-1, always\"");
  await selectStep("step-2");
  await inspector().getByRole("button", { name: "Then: step-1" }).click();
  await inspector().getByRole("combobox", { name: "When", exact: true }).selectOption("fail");
  check((await graph()).edges[0].when === "fail" && (await dialog().locator(".pv-loop-chip").first().innerText()) === "asks for changes", "F3.5 When → fail: the chip says \"asks for changes\"");
  check((await inspector().getByRole("button", { name: "If it asks for changes", exact: true }).count()) === 0, "F3.5 a second connection can't take fail");
  for (let i = 0; i < 2; i++) await inspector().getByRole("button", { name: "More times" }).click();
  check((await graph()).edges[0].max === 2 && (await dialog().locator(".pv-loop-chip").first().innerText()) === "asks for changes · up to 2×", "F4.7 Limit 2: the store and the chip \"… · up to 2×\"");
  for (let i = 0; i < 2; i++) await inspector().getByRole("button", { name: "Fewer times" }).click();
  check(!("max" in (await graph()).edges[0]), "F4.7 No limit removes the field");
  // F3.6 layout
  await pickFrom("Arrange the steps", /^Top to bottom/);
  await page.waitForTimeout(300);
  g = await graph();
  const start = (gg: any) => gg.nodes.find((n: any) => n.id === gg.start);
  check(g.layout === "TB" && g.nodes.every((n: any) => n.y >= start(g).y) && (await dialog().locator('.react-flow__node[data-id="step-1"] .react-flow__handle.source').getAttribute("class"))!.includes("react-flow__handle-bottom"), "F3.6 Top to bottom: TB, the start on top, its handle at the bottom");
  await pickFrom("Arrange the steps", /^Left to right/);
  await page.waitForTimeout(300);
  g = await graph();
  check(g.layout === "LR" && g.nodes.every((n: any) => n.x >= start(g).x) && (await dialog().locator('.react-flow__node[data-id="step-1"] .react-flow__handle.source').getAttribute("class"))!.includes("react-flow__handle-right"), "F3.6 Left to right: the start leftmost, its handle on the right");
  // F3.11 one selected node
  await selectStep("checkpoint-1");
  check((await dialog().locator(".react-flow__node.selected").count()) === 1, "F3.11 one .react-flow__node.selected after picking a row");
  // F3.7 delete
  await (await stepRow("checkpoint-1")).focus();
  await page.keyboard.press("Delete");
  check((await graph()).nodes.length === 3, "F3.7 Delete removes the selected step");
  await (await stepRow("step-1")).focus();
  await page.keyboard.press("Delete");
  check((await graph()).nodes.length === 3 && /Pick another start first/.test(await dialog().getByRole("status").innerText()), "F3.7 Delete on the start shows the notice");
  // F4.4 instructions, then save
  await selectStep("step-1");
  await inspector().getByRole("textbox", { name: "Instructions" }).fill("[[write pv-fixed.txt turn=2]] [[say dev-out]]");
  check((await graph()).nodes[0].instructions.startsWith("[[write") && (await dialog().getByText("· unsaved").count()) > 0, "F4.4 instructions go to the store and mark the loop unsaved");
  await saveDialog();
  check(existsSync(loopFile("dev-check")), "F2.8 Save writes .claude/loops/dev-check.json");
  // F2.9 the draft survives Esc
  await inspector().getByRole("textbox", { name: "Name" }).fill("dev");
  await closeDialog();
  await place.openFlow("dev-check");
  await dialog().waitFor();
  check((await graph()).nodes[0].label === "dev" && (await dialog().getByText("· unsaved").count()) > 0, "F2.9 Esc keeps the draft: reopened with the change and \"unsaved\"");
  // make it F6.1's loop: dev → check (pv-check); pass → end; fail → dev
  await pickFrom(/^Add a check: /, /^A script/);
  await inspector().getByRole("textbox", { name: "Name" }).fill("check");
  await inspector().getByRole("combobox", { name: "Script" }).selectOption("pv-check");
  await selectStep("step-2");
  await inspector().getByRole("button", { name: "Remove step" }).click();
  await selectStep("step-1");
  await goTo("Then", "check");
  await selectStep("check-1");
  await goTo("If it passes", "end");
  await goTo("If it fails", "dev");
  await shot("f3-editor-dark");
  await saveDialog();
  await closeDialog();
  await open();
  await loopsTab();
  check(/dev-check[\s\S]*2 steps/.test(await place.side.getByRole("listitem", { name: "dev-check" }).locator(".pv-fl-row__main").getAttribute("title") ?? ""), "F2.8 after a reload the Loops tab lists dev-check with its step count (2 steps)");

  // ── F6: runs ────────────────────────────────────────────────────────────────────────────────────
  await arm("dev-check");
  check((await panel().getByRole("group", { name: "Flow armed" }).innerText()).trim() === "Flow: dev-check · 2 steps · max 5 · runs pv-check", "F6.7 the armed chip");
  await panel().getByRole("combobox", { name: "Mode" }).selectOption("ask");
  check((await panel().getByRole("group", { name: "Flow armed" }).innerText()).includes("· edits accepted"), "F6.7 in Read only it adds \"· edits accepted\"");
  await panel().getByRole("combobox", { name: "Mode" }).selectOption("edit");
  await panel().getByRole("button", { name: "Don't run the flow" }).click();
  const before = await L<number>("L.agent.getState().items.length");
  await type("just once");
  await idle();
  check((await L<any[]>(`L.agent.getState().items.slice(${before})`)).every((i) => i.kind !== "loop"), "F6.7 Don't loop disarms: a plain Send is a single turn");
  let r = await runLoop("dev-check", "Make it pass");
  check(JSON.stringify(r.dividers.slice(0, 4)) === JSON.stringify(["dev · round 1/5", "check · round 1/5 · checking pv-check…", "check · round 1/5 · failed (exit 1)", "dev · round 2/5"]) && r.end === "Passed after 4 steps" && existsSync(join(proj, "pv-fixed.txt")), `F6.1 dev-check passes after 4 steps (${r.dividers.join(" | ")} → ${r.end})`);
  check((await announced()) === "Flow passed after 4 steps.", `F6.11 announced "Flow passed after 4 steps." (${await announced()})`);
  rmSync(join(proj, "pv-fixed.txt"));
  git("add", "-A");
  git("commit", "-qm", "loops", "--allow-empty");

  // F6.2 / F6.9 sessions, roles, prompt
  await putLoop("dev-review", [A("dev", "[[say dev-out]]"), A("review", "Be strict. [[echo]] [[verdict changes turn=1]] [[verdict done turn=2]]", { agent: "reviewer", readOnly: true, fresh: true }), E()], C([["dev", "review"], ["review", "end", "pass"], ["review", "dev", "fail"]]));
  const threadBefore = await L<string | undefined>("L.agent.getState().sessionId");
  r = await runLoop("dev-review", "Review task");
  const reviews = r.turns.filter((t) => t.step === "review");
  const devs = r.turns.filter((t) => t.step === "dev");
  const home = await L<string>("L.agent.getState().sessionId");
  check(reviews.length === 2 && reviews.every((t) => t.options.agent === "reviewer" && t.options.permissionMode === "default" && !t.options.resume), "F6.2 review turns: agent reviewer, mode default, no resume");
  check(devs[0]?.options.resume === threadBefore, `F6.2 dev round 1 continues the thread's session (${devs[0]?.options.resume} / ${threadBefore})`);
  check(!!devs[1]?.options.resume && devs[1].options.resume === home, "F6.2 dev round 2 resumes the dev session of round 1");
  const rp = reviews[0]?.prompt ?? "";
  check(["Round 1 of", "Be strict.", "The task:", "Review task", 'From the previous step, "dev"', "dev-out", "VERDICT - DONE"].every((s) => rp.includes(s)), "F6.2 the review's prompt: round, instructions, task, previous step, verdict sentence");
  check(r.end === "Passed after 4 steps", `F6.2 ends "Passed after 4 steps" (${r.end})`);
  const plainFrom = await L<number>("L.agent.getState().items.length");
  await type("go on");
  await idle();
  check((await readRun(plainFrom)).turns[0]?.options.resume === home, "F6.9 a plain message afterwards resumes the start step's session");

  // F6.3 the owner's example
  for (const n of ["developer", "code-reviewer"]) await saveAgent(n);
  await putLoop("owner", [A("developer", "", { agent: "developer" }), A("code-reviewer", "[[verdict done]]", { agent: "code-reviewer" }), S("tester", "pv-check"), E()], C([["developer", "code-reviewer"], ["code-reviewer", "tester", "pass"], ["code-reviewer", "developer", "fail"], ["tester", "developer", "fail"], ["tester", "end", "pass"]]), { max: 2 });
  r = await runLoop("owner", "Ship it");
  check(JSON.stringify(r.starts) === JSON.stringify(["developer", "code-reviewer", "tester", "developer", "code-reviewer", "tester"]) && r.end === 'Stopped at the maximum of 2 rounds at "developer"', `F6.3 the owner's example (${r.starts.join(", ")} → ${r.end})`);

  // F6.4 stop, F6.5 fail, F6.10 editing during a run
  await putLoop("slow", [A("wait", "[[sleep 8000]]"), A("after", "[[say after]]")], C([["wait", "after"]]));
  r = await runLoop("slow", "x", [], { stopAt: /^wait/ });
  const stopT = Date.now();
  await panel().getByRole("button", { name: "Stop flow" }).click();
  await idle(10000);
  r = await readRun(r.from).then((x) => ({ ...x, from: r.from }));
  check(r.end === "Flow stopped" && Date.now() - stopT < 10000 && !r.turns.some((t) => t.step === "after"), `F6.4 Stop flow → "Flow stopped" within 10 s, no later step (${r.end})`);
  check((await announced()) === "Flow stopped.", "F6.11 announced \"Flow stopped.\"");
  await putLoop("broken", [A("boom", "[[fail]]"), A("after", "[[say after]]")], C([["boom", "after"]]));
  r = await runLoop("broken", "x");
  check(r.end === "Flow stopped: the assistant's turn didn't finish" && !r.turns.some((t) => t.step === "after"), `F6.5 a failed turn stops the loop (${r.end})`);
  await putLoop("edited", [A("one", "[[sleep 1500]]"), A("two", "[[say two]]")], C([["one", "two"]]));
  const editRun = runLoop("edited", "x");
  await page.waitForFunction(() => (window as any).__pvLoops.loop.getState().running, null, { timeout: 10000 });
  await putLoop("edited", [A("one", ""), A("renamed", "")], C([["one", "renamed"]]));
  r = await editRun;
  check(r.dividers.includes("two · round 1/5") && !r.dividers.some((d) => d.startsWith("renamed")), "F6.10 saving a change during a run doesn't change it");

  // F6.8 the flows menu's Edit flows…
  await panel().getByRole("button", { name: /^Run a flow/ }).click();
  await page.getByRole("dialog", { name: "Flows" }).getByRole("button", { name: "Edit flows…" }).click();
  check(await place.list("Flows").isVisible(), "F6.8 Edit flows… shows the flows in Agents & flows");

  // ── F4: roles in the inspector ──────────────────────────────────────────────────────────────────
  await saveAgent("helper", "helper prompt");
  await saveAgent("fast", "fast", "haiku");
  await saveAgent("deep", "deep", "fable");
  await putLoop("roles", [A("work", "", { agent: "helper" }), A("other", "")], C([["work", "other"], ["other", "work", "fail", 2]]));
  await loopsTab();
  await place.openFlow("roles");
  await dialog().waitFor();
  await selectStep("other");
  const roleOptions = await inspector().getByRole("combobox", { name: "Role" }).locator("option").allTextContents();
  check(["Default", "Reviewer", "Explainer", "helper"].every((o) => roleOptions.includes(o)), `F4.1 the Role select lists Default, built-ins and project agents`);
  await inspector().getByRole("combobox", { name: "Role" }).selectOption("reviewer");
  check((await graph()).nodes[1].agent === "reviewer" && (await dialog().locator('.react-flow__node[data-id="other"] .pv-loop-step__line').innerText()) === "Reviewer", "F4.1 picking reviewer sets the role and the card's second line");
  await selectStep("work");
  await inspector().getByRole("button", { name: "Edit role" }).click();
  check((await dialog().getByText("Edit helper").count()) > 0 && (await page.getByRole("dialog").count()) === 1, "F4.2 Edit role shows the form in the pane, no second dialog");
  await dialog().getByRole("textbox", { name: "Prompt" }).fill("helper prompt v2");
  await dialog().getByRole("button", { name: "Save", exact: true }).last().click();
  await inspector().waitFor();
  await page.waitForTimeout(200);
  check(readFileSync(agentFile("helper"), "utf8").includes("helper prompt v2") && (await page.evaluate(() => document.activeElement?.getAttribute("aria-label"))) === "Edit role", "F4.2 saved to .claude/agents/helper.md; focus back on Edit role");
  await selectStep("other");
  await inspector().getByRole("button", { name: "Edit role" }).click();
  check((await dialog().getByText("New project role from reviewer").count()) > 0, "F4.3 a built-in opens as a new project role");
  await dialog().getByRole("textbox", { name: "Name" }).fill("reviewer-strict");
  await dialog().getByRole("button", { name: "Save", exact: true }).last().click();
  await inspector().waitFor();
  await page.waitForTimeout(300);
  check(existsSync(agentFile("reviewer-strict")) && (await graph()).nodes[1].agent === "reviewer-strict", "F4.3 saved as reviewer-strict: the file exists and the step's role is it");
  // F4.8 verdict words, F4.9 writes file
  await inspector().getByRole("textbox", { name: "Passes on" }).fill("APPROVED");
  await inspector().getByRole("textbox", { name: "Fails on" }).fill("NEEDS CHANGES");
  check(JSON.stringify((await graph()).nodes[1].verdict) === JSON.stringify({ pass: "APPROVED", fail: "NEEDS CHANGES" }), "F4.8 verdict words in the store");
  await inspector().getByRole("textbox", { name: "Fails on" }).fill("");
  check((await inspector().getByText("Verdict words: fill in both, or leave both empty.").count()) > 0, "F4.8 one empty field shows a problem");
  await dialog().getByRole("button", { name: "Save", exact: true }).click();
  const refused = await statusText(/Couldn't save/);
  check(/Couldn't save: .*verdict/.test(refused), `F4.8 Save is refused naming the field (${refused})`);
  await inspector().getByRole("textbox", { name: "Passes on" }).fill("");
  check(!("verdict" in (await graph()).nodes[1]), "F4.8 both empty removes it");
  check((await inspector().getByRole("textbox", { name: "Writes file" }).count()) === 0, "F4.9 no Writes file without a handoff folder");
  await dialog().locator(".react-flow__pane").click({ position: { x: 5, y: 5 } });
  await dialog().getByRole("textbox", { name: "Handoff folder" }).fill(".handoff/t");
  await selectStep("other");
  await inspector().getByRole("textbox", { name: "Writes file" }).fill("a/b.md");
  check((await inspector().getByText(/^Writes file: a file name/).count()) > 0, "F4.9 with a handoff folder the field shows; a / is a problem");
  // N7: a Writes file left after the handoff folder is cleared still shows, so it can be cleared
  await inspector().getByRole("textbox", { name: "Writes file" }).fill("a.md");
  await dialog().locator(".react-flow__pane").click({ position: { x: 5, y: 5 } });
  await dialog().getByRole("textbox", { name: "Handoff folder" }).fill("");
  await selectStep("other");
  const writesLeft = inspector().getByRole("textbox", { name: "Writes file" });
  check((await writesLeft.count()) === 1 && (await inspector().getByText("Writes file needs a handoff folder (set it on the flow).").count()) > 0, "N7 with the handoff folder cleared, the step's Writes file still shows, with its problem");
  await writesLeft.fill("");
  check((await inspector().getByRole("textbox", { name: "Writes file" }).count()) === 0 && !("writes" in (await graph()).nodes[1]), "N7 clearing it removes the field and the problem");
  await dialog().locator(".react-flow__pane").click({ position: { x: 5, y: 5 } });
  await dialog().getByRole("textbox", { name: "Handoff folder" }).fill(".handoff/t");
  await selectStep("other");
  await saveDialog();
  // F8.8 Edit role on deep: Fable, enabled
  await inspector().getByRole("combobox", { name: "Role" }).selectOption("deep");
  await inspector().getByRole("button", { name: "Edit role" }).click();
  const model = dialog().getByRole("combobox", { name: "Model" });
  check((await model.inputValue()) === "fable" && (await model.isEnabled()), "F8.8 deep's Model select has Fable, enabled");
  await dialog().getByRole("button", { name: "Cancel" }).click();
  // F4.6 a role deleted on disk
  await inspector().getByRole("combobox", { name: "Role" }).selectOption("helper");
  await saveDialog();
  await closeDialog();
  await deleteAgent("helper");
  await place.openFlow("roles");
  await dialog().waitFor();
  await page.waitForTimeout(400);
  await selectStep("work");
  check((await inspector().getByRole("combobox", { name: "Role" }).locator("option:checked").innerText()) === "helper (missing)" && (await dialog().locator('.react-flow__node[data-id="work"] .pv-loop-step__problem').count()) === 1, "F4.6 a deleted role: \"missing\" in the select and a problem mark");
  await pickFrom("More ways to run", /^Run with a message/);
  await page.waitForTimeout(400);
  check(/Can't run: /.test(await statusText(/Can't run/)) && (await L<any[]>("L.agent.getState().items")).some((i) => i.kind === "note" && /step "work": Missing role "helper"/.test(i.text)), "F4.6 Run is refused with a note naming the step");
  // F4.5 Edit role disabled while a turn runs
  await inspector().getByRole("combobox", { name: "Role" }).selectOption("fast");
  await closeDialog();
  await place.leave();
  await type("[[sleep 3000]]");
  await loopsTab();
  await place.openFlow("roles");
  await selectStep("work");
  check((await inspector().locator("span[data-reason]").first().getAttribute("title")) === "An assistant is working: edit roles when it's done", "F4.5 while a turn runs Edit role is disabled, its tooltip says why");
  await closeDialog();
  await place.leave();
  await idle();

  // ── F8: limits and models ───────────────────────────────────────────────────────────────────────
  await putLoop("caps", [A("work", "[[say out]]"), A("review", "[[say VERDICT: NEEDS CHANGES]]", { verdict: { pass: "APPROVED", fail: "NEEDS CHANGES" } })], C([["work", "review"], ["review", "work", "fail", 1]]));
  r = await runLoop("caps", "x");
  check(JSON.stringify(r.dividers) === JSON.stringify(["work · round 1/5", "review · round 1/5", "review · round 1/5 · asked for changes", "work · round 2/5", "review · round 2/5", "review · round 2/5 · asked for changes"]) && r.end === 'Stopped: "review" → "work" reached its limit of 1', `F8.6 caps (${r.end})`);
  await panel().getByRole("button", { name: "More options" }).click();
  await page.getByRole("dialog", { name: "Model" }).getByRole("combobox", { name: "Model" }).selectOption("opus");
  await page.keyboard.press("Escape");
  await putLoop("models", [A("a", "", { agent: "fast" }), A("b", "", { agent: "deep" }), A("c", "")], C([["a", "b"], ["b", "c"]]));
  r = await runLoop("models", "x");
  check(r.turns[0]?.options.agent === "fast" && r.turns[0]?.options.model === "haiku" && r.turns[1]?.options.agent === "deep" && r.turns[1]?.options.model === "fable" && r.turns[2]?.options.model === "opus" && !r.turns[2]?.options.agent, `F8.7 each role's model is sent (${JSON.stringify(r.turns.map((t) => t.options.model))})`);

  // ── F9: checkpoints ─────────────────────────────────────────────────────────────────────────────
  await putLoop("gate", [A("draft", "[[say draft-out]]"), H("ok?".replace("?", ""), "Approve the draft?"), A("ship", "[[echo]]"), E()], C([["draft", "ok"], ["ok", "ship", "pass"], ["ok", "draft", "fail"], ["ship", "end"]]));
  await loopsTab();
  await arm("gate");
  check((await panel().getByRole("group", { name: "Flow armed" }).innerText()).includes("· pauses for you ×1"), "F9.8 the armed chip has \"· pauses for you ×1\"");
  let from = await L<number>("L.agent.getState().items.length");
  await type("Gate task");
  const card = asked();
  await card.getByRole("button", { name: "Approve" }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(2000);
  let run = await readRun(from);
  check((await card.innerText()).includes("Approve the draft?") && run.dividers.at(-1) === "ok · round 1/5 · waiting for you" && run.turns.length === 1, "F9.3 the card shows, the divider waits, no further turn for 2 s");
  check((await announced()) === "The flow needs your decision.", "F9.8 the live region says \"The flow needs your decision.\"");
  // F9.9 keyboard: from the box, Shift+Tab reaches Approve over it
  await box().click();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  const onApprove = await page.evaluate(() => document.activeElement?.textContent);
  check(onApprove === "Approve", `F9.9 Shift+Tab from the message box: Approve (${onApprove})`);
  await type("Shorter please");
  await panel().getByText("ok: changes requested").first().waitFor({ timeout: 10000 });
  run = await readRun(from);
  check(run.dividers.includes("ok · round 1/5 · asked for changes") && run.dividers.includes("draft · round 2/5"), "F9.4 changes requested → draft round 2");
  const card2 = asked();
  await card2.getByRole("button", { name: "Approve" }).waitFor({ timeout: 10000 });
  await card2.getByRole("button", { name: "Approve" }).focus();
  await page.keyboard.press("Enter");
  await idle();
  run = await readRun(from);
  const ship = run.turns.find((t) => t.step === "ship")?.prompt ?? "";
  check(ship.includes("Owner feedback (highest precedence):") && ship.includes("Shorter please") && run.end === "Passed after 5 steps", `F9.5 ship gets the owner's feedback; "Passed after 5 steps" (${run.end})`);
  // F9.6 stop while waiting, F9.7 reload while waiting
  await loopsTab();
  await arm("gate");
  from = await L<number>("L.agent.getState().items.length");
  await type("again");
  await asked().waitFor({ timeout: 15000 });
  check(await panel().getByRole("button", { name: "New conversation (this one goes to History)" }).isDisabled(), "S3 New conversation is disabled while a checkpoint waits");
  await panel().getByRole("button", { name: "Stop flow" }).click();
  await idle(10000);
  run = await readRun(from);
  check(run.end === "Flow stopped" && (await panel().getByText("ok: Not answered: the flow ended").count()) > 0, "F9.6 Stop flow while waiting: \"Flow stopped\", the card says Not answered");
  await loopsTab();
  await arm("gate");
  await type("and again");
  await asked().waitFor({ timeout: 15000 });
  await page.waitForTimeout(1500);
  await open();
  await openPanel();
  await page.waitForTimeout(800);
  check((await panel().getByText("ok: Not answered: the flow ended").count()) > 0 && (await panel().getByRole("button", { name: "Approve" }).count()) === 0 && (await panel().getByRole("button", { name: "Send (Enter)" }).count()) === 1, "F9.7 after a reload the card is Not answered, no buttons, the composer idle");

  // ── S1: a loop's run state belongs to its thread: another thread keeps a working composer ────────
  {
    const threadTabs = () => panel().getByRole("tablist", { name: "Claude threads" });
    const threadTab = (title: string) => threadTabs().getByRole("tab", { name: new RegExp(`^${title}`) });
    const selected = async (title: string) => {
      for (let t = 0; t < 50 && (await threadTab(title).getAttribute("aria-selected").catch(() => "")) !== "true"; t++) await page.waitForTimeout(100);
    };
    await putLoop("hold", [A("draft", "[[say held-draft]]"), H("ok", "Go on?"), E()], C([["draft", "ok"], ["ok", "end", "pass"], ["ok", "draft", "fail"]]));
    await loopsTab();
    await arm("hold");
    const fromA = await L<number>("L.agent.getState().items.length");
    await type("Hold task");
    const holdCard = () => asked();
    await holdCard().getByRole("button", { name: "Approve" }).waitFor({ timeout: 15000 });
    // thread B, in the same project
    await threadTabs().waitFor({ timeout: 10000 });
    await panel().getByRole("button", { name: "New thread" }).click();
    const dlg = page.getByRole("dialog", { name: /^New thread/ });
    await dlg.getByRole("textbox", { name: /^Title/ }).fill("Other work");
    await page.waitForTimeout(400);
    await dlg.getByRole("button", { name: "Create thread" }).click();
    await dlg.waitFor({ state: "hidden" });
    await selected("Other work");
    await page.waitForTimeout(300);
    const pill = async () => (await page.getByRole("group", { name: "Claude activity" }).first().innerText().catch(() => "")).replace(/\s+/g, " ");
    check(await box().isEnabled(), "S1 thread B's composer is enabled while thread A's loop waits at a checkpoint");
    check((await panel().getByRole("button", { name: "Stop flow" }).count()) === 0 && (await panel().getByRole("button", { name: "Send (Enter)" }).count()) === 1, "S1 thread B shows Send, not Stop flow");
    // the pill keeps a value on screen a moment (PILL_DWELL_MS): polled for 3 s
    for (let t = 0; t < 30 && /ok · waiting for you/.test(await pill()); t++) await page.waitForTimeout(100);
    check(!/ok · waiting for you/.test(await pill()), `S1 the status pill in thread B doesn't show A's step (${await pill()})`);
    const fromB = await L<number>("L.agent.getState().items.length");
    await box().click().catch(() => {});
    await page.keyboard.type("B question [[sleep 1500]] [[say b-answer]]", { delay: 1 });
    await page.keyboard.press("Enter");
    const stopB = await panel().getByRole("button", { name: /^Stop/ }).first().getAttribute("aria-label", { timeout: 3000 }).catch(() => "none");
    check(stopB === "Stop", `S1 thread B's turn has a plain Stop, not Stop flow (${stopB})`);
    await idle(15000).catch(() => {});
    const bItems = await L<any[]>(`L.agent.getState().items.slice(${fromB})`);
    check(bItems.some((i) => i.kind === "text" && i.text.includes("b-answer")), "S1 Send in thread B gets the fake agent's answer");
    check(await panel().getByRole("button", { name: "New conversation (this one goes to History)" }).isEnabled(), "S1 New conversation is available in thread B");
    // a second loop while one runs: refused with a note
    await loopsTab();
    await arm("hold");
    await type("Second loop");
    await page.waitForTimeout(500);
    const notes = await L<string[]>(`L.agent.getState().items.filter((i) => i.kind === "note").map((i) => i.text)`);
    check(notes.some((t) => /Another flow is running/.test(t)), `S1 a second loop elsewhere is refused with a note (${notes.at(-1)})`);
    // back to A: the card is still there; answering it finishes the loop
    await threadTab("Main").click();
    await selected("Main");
    await holdCard().getByRole("button", { name: "Approve" }).click({ timeout: 5000 }).catch(() => {});
    await idle(15000).catch(() => {});
    const runA = await readRun(fromA);
    check(/^Passed after/.test(runA.end) && !(await L<boolean>("L.loop.getState().running")), `S1 back in thread A, Approve finishes the loop (${runA.end})`);
    if (await L<boolean>("L.loop.getState().running")) await panel().getByRole("button", { name: "Stop flow" }).click({ timeout: 3000 }).catch(() => {});
  }

  // ── F10: the handoff folder ─────────────────────────────────────────────────────────────────────
  await putLoop("handoff", [A("a", "[[write .handoff/t/a.md]] [[say SECRET-A]]", { writes: "a.md" }), A("b", "[[write .handoff/t/b.md]] [[say SECRET-B]]", { writes: "b.md" }), A("c", "[[echo]]"), E()], C([["a", "b"], ["b", "c"], ["c", "end"]]), { handoff: ".handoff/t" });
  r = await runLoop("handoff", "Hand off");
  const cp = r.turns.find((t) => t.step === "c")?.prompt ?? "";
  check(existsSync(join(proj, ".handoff/t/a.md")) && existsSync(join(proj, ".handoff/t/b.md")) && ["Handoff folder: .handoff/t", '- a.md (by "a", round 1)', '- b.md (by "b", round 1)', "Its result is in .handoff/t/b.md."].every((s) => cp.includes(s)) && !cp.includes("SECRET-"), "F10.4 files written; c is told where they are, never their text");

  // ── S5: two quick saves of a new flow: one is sent, "Saved", never "already exists" ─────────────
  await newLoop("twice");
  g = await graph();
  check(g.nodes.length === 0 && (await dialog().getByText("· unsaved").count()) > 0, "a new flow opens empty, marked unsaved");
  await dialog().getByRole("button", { name: "Add an agent step" }).click();
  await page.keyboard.press("ControlOrMeta+s");
  await page.keyboard.press("ControlOrMeta+s");
  const twice = await statusText(/Saved|already exists|Couldn't/);
  await page.waitForTimeout(800);
  const after = await dialog().getByRole("status").innerText();
  check(twice === "Saved" && !/already exists/.test(after) && existsSync(loopFile("twice")) && (await dialog().getByText("· unsaved").count()) === 0, `S5 ⌘S twice on a new loop saves once ("${twice}", then "${after}")`);
  await closeDialog();

  // ── F12: two big flows end to end ───────────────────────────────────────────────────────────────
  const F12 = Date.now();
  await saveAgent("big-writer", "p", "fable");
  await saveAgent("big-critic", "p", "opus");
  const P = (id: string) => ({ id, kind: "parallel", label: id, join: "all", x: 0, y: 0 });
  const words = { pass: "APPROVED", fail: "NEEDS CHANGES" };
  const lane = (id: string, group: string) => A(id, "", { group, readOnly: true, fresh: true });
  await putLoop(
    "big",
    [A("setup"), A("draft", "", { agent: "big-writer", fresh: true }), A("draft-review", "", { agent: "big-critic", fresh: true, verdict: words }), A("design"), H("look", "Look"), A("build"), A("code-review", "", { fresh: true, verdict: words }), P("checks"), lane("check-a", "checks"), lane("check-b", "checks"), A("fix"), A("finish"), E()],
    C([["setup", "draft"], ["draft", "draft-review"], ["draft-review", "design", "pass"], ["draft-review", "draft", "fail", 2], ["design", "look"], ["look", "build", "pass"], ["look", "design", "fail"], ["build", "code-review"], ["code-review", "build", "fail", 2], ["code-review", "checks"], ["checks", "fix", "fail", 2], ["checks", "finish"], ["fix", "checks"], ["finish", "end"]]),
    { version: 2 },
  );
  r = await runLoop("big", "Build it [[say VERDICT: APPROVED VERDICT: DONE]]", ["approve"]);
  check(JSON.stringify(r.starts) === JSON.stringify(["setup", "draft", "draft-review", "design", "look", "build", "code-review", "checks", "finish"]) && r.end === "Passed after 10 steps" && r.dividers.includes("checks · all approved"), `F12.1 a big flow, happy path, the checks in parallel (${r.starts.join(", ")} → ${r.end})`);
  const wrote = r.turns.find((t) => t.step === "draft")?.options;
  const judged = r.turns.find((t) => t.step === "draft-review")?.options;
  check(wrote?.agent === "big-writer" && wrote?.model === "fable" && judged?.agent === "big-critic" && judged?.model === "opus" && !judged?.resume, "F12.1 each step runs on its role's model; a fresh one with no resume");
  r = await runLoop("big", "Build it [[say VERDICT: NEEDS CHANGES turn=1]] [[say VERDICT: APPROVED VERDICT: DONE turn=2]]", ["changes:Make the card smaller", "approve"]);
  const rounds = ["setup", "draft", "draft-review", "draft", "draft-review", "design", "look", "design", "look", "build", "code-review", "build", "code-review", "checks", "fix", "checks", "finish"];
  check(JSON.stringify(r.starts) === JSON.stringify(rounds) && r.end === "Passed after 19 steps" && r.dividers.includes("checks · 2 of 2 asked for changes") && r.dividers.includes("checks · all approved"), `F12.2 the same flow with rounds (${r.starts.join(", ")} → ${r.end})`);
  await putLoop(
    "again",
    [A("setup"), P("reviews"), lane("review-a", "reviews"), lane("review-b", "reviews"), lane("review-c", "reviews"), A("work"), A("judge", "", { fresh: true, verdict: { pass: "DONE", fail: "NOT DONE" } }), A("finish"), E()],
    C([["setup", "reviews"], ["reviews", "work"], ["work", "judge"], ["judge", "reviews", "fail", 3], ["judge", "finish"], ["finish", "end"]]),
    { version: 2 },
  );
  r = await runLoop("again", "Polish the editor [[say VERDICT: DONE]] [[barrier 3 step=review-a]] [[barrier 3 step=review-b]] [[barrier 3 step=review-c]]");
  const laneTexts = async (label: string) => L<string[][]>(`Object.values(L.agent.getState().lanes ?? {}).filter((l) => l.label === ${JSON.stringify(label)}).map((l) => l.items.filter((i) => i.kind === "text").map((i) => i.text))`);
  const met = await Promise.all(["review-a", "review-b", "review-c"].map(async (b) => (await laneTexts(b)).at(-1)?.includes("fake-barrier met 3")));
  check(JSON.stringify(r.starts) === JSON.stringify(["setup", "reviews", "work", "judge", "finish"]) && r.end === "Passed after 7 steps" && met.every(Boolean), `F12.3 three reviews at once meet a barrier of 3 (${r.end})`);
  r = await runLoop("again", "Polish the editor [[say VERDICT: NOT DONE]]");
  const workTurns = r.turns.filter((t) => t.step === "work");
  const finishAt = r.dividers.indexOf("finish · round 1/5");
  check(r.starts.filter((s) => s === "judge").length === 4 && workTurns.length === 4 && r.dividers[finishAt - 1] === "judge · round 4/5 · asked for changes" && r.end === "Passed after 22 steps", `F12.4 the flow at its connection's limit (${r.end})`);
  check(!workTurns[0]?.options.resume && !!workTurns[1]?.options.resume, "F12.4 a step's second round resumes its own session");
  const laneOptions = (await laneTexts("review-a")).slice(-4).map((t) => JSON.parse(t.find((x) => x.startsWith("fake-options "))!.slice(13)));
  check(r.dividers.filter((d) => d.startsWith("reviews · round")).length === 4 && laneOptions.length === 4 && laneOptions.every((o) => !o.resume), "F6.3 four reviews blocks; each fresh review has no resume");
  console.log(`(F12 took ${Math.round((Date.now() - F12) / 1000)} s)`);
  check(Date.now() - F12 < 240000, "F12.5 F12 within 4 minutes");
  if (process.env.ONLY === "main") throw "done";
  await undoPart();
  await severalPart();
  await eventsPart();
  await filesPart();
  await architecturePart();
  await flowsPart();
  await notifyPart();
  await drawPart();
} catch (e) {
  if (e !== "done") {
  failures++;
  console.error(`✖ stopped: ${(e as Error).stack ?? e}`);
  process.exitCode = 1;
  await shot("failure");
  }
}
const unexpected = bad.filter((b) => !/\/api\/agent\/loops\/save|^400 POST .*\/api\/(?:git\/open-request|contracts\/rule)$/.test(b));
if (errors.length) check(false, `console errors:\n${errors.join("\n")}`);
check(!unexpected.length, `no unexpected 4xx / 5xx${unexpected.length ? `:\n${unexpected.join("\n")}` : ""}`);
await browser.close();
console.log(failures ? `✖ ${failures} failed` : `✔ loops e2e passed (${Math.round((Date.now() - t0) / 1000)} s)`);
if (failures && process.env.SHOW_LOG) console.error(serverLog.slice(-4000));
process.exit(process.exitCode ?? 0);
