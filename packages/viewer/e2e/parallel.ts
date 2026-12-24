/**
 * Headless end-to-end test of parallel groups in loop graphs (F3, F4, the A8 line) against the fake agent
 * (PERVIDERE_FAKE_AGENT=1): no login. Self-contained like e2e/loops.ts: a copy of packages/fixtures/next-app in
 * a temp folder (git repo), scanned, and its own dev server on PORT (default 5241), stopped at the end (its
 * process group). Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/parallel.ts [outDir]
 * Overlap is proved with the fake's [[barrier]]: turns that run one after another can never meet one.
 * It fails on any console error or unexpected 4xx (a 429 is the only one allowed: the queue's). KEEP=1
 * leaves the server and the folder.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5241);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";
const t0 = Date.now();

// ── Setup: the fixture copy, its scan, the server ────────────────────────────────────────────────
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-parallel-e2e-")));
const proj = join(tmp, "next-app");
cpSync(join(repo, "packages/fixtures/next-app"), proj, { recursive: true, filter: (src) => !src.includes(".explorer") });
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
for (let i = 0; i < 100; i++) {
  try {
    if ((await fetch(`${url}api/agent`)).ok) break;
  } catch {
    /* not yet */
  }
  await Bun.sleep(200);
}

// ── The browser and helpers ──────────────────────────────────────────────────────────────────────
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && !/^Failed to load resource: the server responded with a status of 4\d\d/.test(m.text()) && errors.push(m.text()));
const bad: string[] = [];
page.on("response", (r) => r.status() >= 400 && bad.push(`${r.status()} ${r.request().method()} ${r.url()}`));
let failures = 0;
const check = (cond: boolean, msg: string) => (cond ? console.log(`✓ ${msg}`) : (failures++, console.error(`✖ ${msg}`), (process.exitCode = 1)));
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));
await page.addInitScript(() => localStorage.getItem("pervidere.scanMerge") || localStorage.setItem("pervidere.scanMerge", "false"));
// the test's own commits would open What changed over the app
await page.addInitScript(() => localStorage.setItem("pervidere.whatChanged", "false"));

const L = <T,>(read: string) => page.evaluate((r) => new Function("L", `return ${r}`)((window as any).__pvLoops), read) as Promise<T>;
const api = async (path: string, body?: unknown) => {
  const res = await fetch(`${url}api/${path}`, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
};
const loopFile = (name: string) => join(proj, ".claude", "loops", `${name}.json`);
type N = Record<string, unknown>;
const A = (id: string, extra: N = {}) => ({ id, kind: "agent", label: id, agent: "", instructions: "", x: 0, y: 0, ...extra });
const B = (id: string, group: string, extra: N = {}) => A(id, { group, readOnly: true, ...extra });
const G = (id: string, join = "all") => ({ id, kind: "parallel", label: id, join, x: 0, y: 0 });
const E = (id = "end") => ({ id, kind: "end", label: id, x: 0, y: 0 });
const C = (list: [string, string, string?, number?][]) => list.map(([from, to, when = "always", max], i) => ({ id: `c${i + 1}`, from, to, when, ...(max ? { max } : {}) }));
const putLoop = async (name: string, nodes: N[], edges: N[], extra: N = {}) => {
  const g = { version: nodes.some((n) => n.kind === "parallel") ? 2 : 1, name, max: 5, layout: "LR", start: nodes[0]!.id, nodes, edges, ...extra };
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
async function openPanel() {
  if (!(await panel().isVisible().catch(() => false))) await page.getByRole("button", { name: /^Claude \(/ }).click();
  await box().or(panel().getByRole("region", { name: "Agents and skills" })).first().waitFor({ timeout: 10000 });
}
async function loopsTab() {
  await openPanel();
  const lib = panel().getByRole("region", { name: "Agents and skills" });
  if (!(await lib.isVisible().catch(() => false))) await panel().getByRole("button", { name: "Agents & skills" }).click();
  await lib.getByRole("radio", { name: "Skills" }).click();
  await lib.getByRole("radio", { name: "Flows" }).click();
  await panel().getByRole("list", { name: "Flows" }).waitFor();
}
async function idle(timeout = 60000) {
  await panel().getByRole("button", { name: "Send (Enter)" }).waitFor({ timeout });
  await page.waitForTimeout(200);
}
async function type(text: string) {
  await box().click();
  await page.keyboard.type(text, { delay: 1 });
  await page.keyboard.press("Enter");
}
/** Starts a saved loop from its Library row with a task; the conversation's length before it. */
async function start(name: string, task: string): Promise<number> {
  await loopsTab();
  await panel().getByRole("button", { name: `Run ${name}` }).click();
  await box().waitFor();
  const from = await L<number>("L.agent.getState().items.length");
  await type(task);
  await page.waitForFunction(() => (window as any).__pvLoops.loop.getState().running, null, { timeout: 10000 }).catch(() => {});
  return from;
}
async function finish(from: number, timeout = 60000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline && (await L<boolean>("L.loop.getState().running"))) await page.waitForTimeout(150);
  await idle();
  return read(from);
}
/** The run since `from`: dividers, the end text, the blocks, the lanes, the main items' texts. */
async function read(from: number) {
  const items = await L<any[]>(`L.agent.getState().items.slice(${from})`);
  const lanes = await L<Record<string, any>>("L.agent.getState().lanes ?? {}");
  const dividers = items.filter((it) => it.kind === "loop" && it.step).map((it) => (it.close ? `${it.step} · ${it.detail}` : `${it.step} · round ${it.iteration}/${it.max}${it.detail ? ` · ${it.detail}` : ""}`));
  const end = items.filter((it) => it.kind === "loop" && !it.step).at(-1)?.detail ?? "";
  const blocks = items.filter((it) => it.kind === "parallel");
  const laneOf = (block: any, b: string) => lanes[`${block.id}/${b}`];
  const texts = (its: any[]) => its.filter((x) => x.kind === "text").map((x) => x.text as string);
  return { items, dividers, end, blocks, laneOf, texts, mainTexts: texts(items) };
}
const row = (label: string) => panel().locator(`button[data-lane="${label}"]`).last();
const rowState = (label: string) => row(label).getAttribute("data-state");

try {
  await open();
  await openPanel();

  // ── F3.1 / F4.1 / F4.3 / F4.4 / F4.6: two read-only branches overlap ───────────────────────────
  await putLoop("two", [A("dev"), G("reviews"), B("r1", "reviews"), B("r2", "reviews"), E()], C([["dev", "reviews"], ["reviews", "end"]]));
  let from = await start("two", "Go [[sleep 1500 step=r1]] [[sleep 1500 step=r2]] [[barrier 2 step=r1]] [[barrier 2 step=r2]] [[say only-r1 step=r1]] [[say only-r2 step=r2]]");
  await panel().locator('[data-parallel="reviews"]').waitFor({ timeout: 15000 });
  await page.waitForFunction(() => document.querySelectorAll('button[data-lane][data-state="working"]').length === 2, null, { timeout: 10000 }).catch(() => {});
  const working = [await rowState("r1"), await rowState("r2")];
  const roleText = await row("r1").innerText();
  check(working.every((s) => s === "working") && roleText.includes("Default"), `F4.1 while the group runs both rows say Working, with their role (${working.join(", ")})`);
  const pill = await page.getByText(/reviews · \d of 2 working/).first().innerText({ timeout: 5000 }).catch(() => "");
  check(/reviews · [12] of 2 working/.test(pill), `F4.4 the status pill counts the group's working steps (${pill})`);
  let r = await finish(from);
  const blk = r.blocks[0];
  check(!!blk && [r.laneOf(blk, "r1"), r.laneOf(blk, "r2")].every((l) => r.texts(l?.items ?? []).includes("fake-barrier met 2")) && r.end === "Passed after 3 steps", `F3.1 both branches meet a barrier of 2; "${r.end}"`);
  check((await rowState("r1")) === "finished" && (await rowState("r2")) === "finished" && r.dividers.includes("reviews · done") && r.dividers.includes("reviews · round 1/5 · 2 in parallel"), `F4.1 then both say Finished, the closing divider "reviews · done" (${r.dividers.join(" | ")})`);
  check(!r.mainTexts.some((t) => /fake-barrier|only-r/.test(t)), "F4.6 the main conversation holds no branch's text");
  await row("r1").click();
  const t1 = page.locator(`#${blk.id}-r1-t`);
  await t1.waitFor({ timeout: 3000 });
  const t1Text = await t1.innerText();
  check(t1Text.includes("only-r1") && !t1Text.includes("only-r2") && (await row("r1").getAttribute("aria-expanded")) === "true", "F4.3 opening r1 shows its own text, not r2's");
  await row("r1").focus();
  await page.keyboard.press("Enter");
  const afterEnter = await row("r1").getAttribute("aria-expanded");
  await page.keyboard.press("Space");
  check(afterEnter === "false" && (await row("r1").getAttribute("aria-expanded")) === "true", "F4.3 Enter and Space toggle the row; aria-expanded follows");
  await shot("f3-1-done");

  // ── F3.2: the control, one after another: a barrier of 2 is never met ──────────────────────────
  await putLoop("chain", [A("dev"), A("r1", { readOnly: true }), A("r2", { readOnly: true }), E()], C([["dev", "r1"], ["r1", "r2"], ["r2", "end"]]));
  from = await start("chain", "Go [[barrier 2 300 step=r1]] [[barrier 2 300 step=r2]]");
  r = await finish(from);
  check(r.mainTexts.filter((t) => t === "fake-barrier timeout 1/2").length === 2, "F3.2 the same steps in a chain both time out at the barrier (1/2)");

  // ── F3.3 / F4.2: a deciding group, the fail connection, the next step's prompt ─────────────────
  await putLoop("decide", [A("dev"), G("reviews"), B("r1", "reviews"), B("r2", "reviews"), E()], C([["dev", "reviews"], ["reviews", "end", "pass"], ["reviews", "dev", "fail"]]));
  from = await start("decide", "Fix [[say VERDICT: DONE]] [[say VERDICT: CHANGES step=r1 turn=1]] [[echo step=dev turn=2]]");
  r = await finish(from);
  const echo = r.mainTexts.find((t) => t.startsWith("fake-prompt ")) ?? "";
  const devPrompt = echo ? (JSON.parse(echo.slice(12)) as string) : "";
  check(r.dividers.includes("reviews · 1 of 2 asked for changes") && r.dividers.includes("reviews · all approved") && r.end === "Passed after 6 steps", `F3.3 round 1 takes the fail connection, round 2 passes (${r.end})`);
  check(devPrompt.includes('"reviews" (parallel: failed)') && devPrompt.includes('- "r1" (failed)') && devPrompt.includes('- "r2" (passed)'), "F3.3 dev's round-2 prompt names the group and a line for each branch");
  const b1 = r.blocks[0];
  check(r.laneOf(b1, "r1")?.state === "changes" && r.laneOf(b1, "r2")?.state === "approved", "F4.2 round 1's rows: r1 Asked for changes, r2 Approved");

  // ── F3.4: handoff-only branches: their own file only ──────────────────────────────────────────
  await putLoop("handoff", [A("dev"), G("reviews"), B("a", "reviews", { readOnly: false, writes: "a.md" }), B("b", "reviews", { readOnly: false, writes: "b.md" }), E()], C([["dev", "reviews"], ["reviews", "end"]]), { handoff: ".handoff/t" });
  from = await start("handoff", "Write [[write .handoff/t/a.md step=a]] [[write src/x.ts step=b]]");
  r = await finish(from);
  const laneB = r.laneOf(r.blocks[0], "b");
  check(existsSync(join(proj, ".handoff/t/a.md")) && !existsSync(join(proj, "src/x.ts")), "F3.4 a.md is written; src/x.ts isn't");
  check(r.texts(laneB?.items ?? []).includes("fake-edit denied: This step may only write .handoff/t/b.md"), "F3.4 branch b shows the scope's deny");

  // ── F3.5: a branch fails: fail fast ────────────────────────────────────────────────────────────
  await putLoop("failing", [A("dev"), G("reviews"), B("r1", "reviews"), B("r2", "reviews"), A("after"), E()], C([["dev", "reviews"], ["reviews", "after"], ["after", "end"]]));
  from = await start("failing", "Go [[fail step=r2]] [[sleep 8000 step=r1]]");
  await panel().locator('[data-parallel="reviews"]').last().waitFor({ timeout: 15000 });
  let t = Date.now();
  r = await finish(from, 10000);
  const tookFail = Date.now() - t;
  const status = (await api("agent")).body;
  check(r.end === 'Flow stopped: "r2" didn\'t finish' && tookFail < 3000 && r.laneOf(r.blocks[0], "r1")?.state === "stopped" && r.laneOf(r.blocks[0], "r2")?.state === "failed", `F3.5 within 3 s: "${r.end}", r1 stopped (${tookFail} ms)`);
  check(!r.dividers.some((d) => d.startsWith("after")) && (status.running ?? []).length === 0, "F3.5 no later step ran; no turn is left running");

  // ── F3.6: Stop flow during the group ───────────────────────────────────────────────────────────
  from = await start("two", "Go [[sleep 8000]]");
  await page.waitForFunction(() => document.querySelectorAll('button[data-lane][data-state="working"]').length === 2, null, { timeout: 15000 });
  t = Date.now();
  await panel().getByRole("button", { name: /Stop flow/ }).click();
  r = await finish(from, 10000);
  check(r.end === "Flow stopped" && Date.now() - t < 3000 && ["r1", "r2"].every((b) => r.laneOf(r.blocks[0], b)?.state === "stopped"), `F3.6 Stop flow: "${r.end}" within 3 s, both branches stopped`);

  // ── A8: a project file changed outside the handoff folder during a group ───────────────────────
  from = await start("two", "Go [[sleep 3500]]");
  await page.waitForFunction(() => document.querySelectorAll('button[data-lane][data-state="working"]').length === 2, null, { timeout: 15000 });
  writeFileSync(join(proj, "lib", "a8.ts"), "export const a8 = 1;\n");
  r = await finish(from);
  const warn = await panel().locator("[data-outside]").last().innerText().catch(() => "");
  check(warn.includes("Changed outside the handoff folder: lib/a8.ts") && r.dividers.includes("reviews · done") && JSON.stringify(r.items.find((x: any) => x.close)?.outside ?? []).includes("lib/a8.ts"), `A8 the block and its closing divider name lib/a8.ts (${warn.split("\n")[0]})`);

  // ── F3.7: four branches, a limit of 3: one waits for a free slot ───────────────────────────────
  await putLoop("four", [A("dev"), G("reviews"), B("r1", "reviews"), B("r2", "reviews"), B("r3", "reviews"), B("r4", "reviews"), E()], C([["dev", "reviews"], ["reviews", "end"]]));
  from = await start("four", "Go [[sleep 1500 step=r1]] [[sleep 1500 step=r2]] [[sleep 1500 step=r3]] [[sleep 1500 step=r4]]");
  await page.waitForFunction(() => document.querySelectorAll('button[data-lane][data-state="working"]').length === 3, null, { timeout: 15000 }).catch(() => {});
  const states = await page.evaluate(() => [...document.querySelectorAll("button[data-lane]")].slice(-4).map((b) => b.getAttribute("data-state")));
  check(states.filter((s) => s === "working").length === 3 && states.filter((s) => s === "queued").length === 1, `F3.7 three rows work and one waits for a free slot (${states.join(", ")})`);
  check((await panel().getByText("Waiting for a free slot").count()) >= 1, "F3.7 the waiting row says 'Waiting for a free slot'");
  r = await finish(from);
  check(["r1", "r2", "r3", "r4"].every((b) => r.laneOf(r.blocks[0], b)?.state === "finished") && r.end === "Passed after 5 steps" && !bad.some((b) => b.startsWith("409")), `F3.7 all four finish; no 409 (${r.end})`);

  // ── F3.8: a branch's question in its row; Allow lets it finish ─────────────────────────────────
  from = await start("two", "Go [[bash echo hi step=r1]] [[sleep 300 step=r2]]");
  const card = panel().getByText("r1 wants to use Bash");
  await card.waitFor({ timeout: 15000 });
  check((await rowState("r1")) === "needs-you" && (await row("r1").getAttribute("aria-expanded")) === "true", "F3.8 r1's question opens its row: Needs you");
  await page.waitForFunction(() => [...document.querySelectorAll('button[data-lane="r2"]')].at(-1)?.getAttribute("data-state") === "finished", null, { timeout: 10000 }).catch(() => {});
  check((await rowState("r2")) === "finished", `F3.8 r2 finishes while r1 waits (${await rowState("r2")}: ${JSON.stringify((await read(from)).blocks.map((b: any) => b.state))} ${await L<string>("JSON.stringify(Object.entries(L.agent.getState().lanes).slice(-2).map(([k, l]) => [k, l.state, l.items.length]))")})`);
  await shot("f3-8-question");
  // D12: the thread on screen's own tab says it needs you too, not only the pill and the status bar
  const mainTab = panel().getByRole("tab", { name: /^Main, / });
  await page.waitForFunction(() => document.querySelector('aside[aria-label="Claude"] [role="tab"][aria-label^="Main, "]')?.getAttribute("aria-label") === "Main, needs you", null, { timeout: 3000 }).catch(() => {});
  check((await mainTab.getAttribute("aria-label")) === "Main, needs you", `D12 the tab of the thread on screen says it needs you (${await mainTab.getAttribute("aria-label")})`);
  // a real mouse click reaches Allow in a long conversation (nothing covers the waiting card)
  const allow = panel().locator(`[id$="-r1-t"]`).last().getByRole("button", { name: "Allow", exact: true });
  const clicked = await allow.click({ timeout: 5000 }).then(
    () => true,
    async (e) => {
      console.error(`  (click: ${String((e as Error).message).split("\n").slice(0, 6).join(" / ")})`);
      await shot("f3-8-allow-covered");
      await allow.focus();
      await page.keyboard.press("Enter");
      return false;
    },
  );
  check(clicked, "F3.8 a mouse click reaches the waiting Allow in a long conversation");
  r = await finish(from);
  check(r.texts(r.laneOf(r.blocks[0], "r1")?.items ?? []).includes("fake-bash allowed") && r.end === "Passed after 3 steps", `F3.8 Allow lets r1 finish (${r.end})`);
  // what a finished step did is one row ("Ran echo…"): the answered card is inside
  await panel().locator(`[id$="-r1-t"]`).last().getByRole("button", { name: /^Ran / }).first().click();
  const folded = await panel().locator(`[id$="-r1-t"]`).last().innerText();
  check(folded.includes("r1 · Bash: allowed") && !folded.includes("allowed by you"), `D11 the answered card folds to "r1 · Bash: allowed" (${folded.replace(/\s+/g, " ").slice(0, 120)})`);

  // ── F3.10: a reload mid-group ──────────────────────────────────────────────────────────────────
  from = await start("two", "Go [[sleep 8000]]");
  await page.waitForFunction(() => document.querySelectorAll('button[data-lane][data-state="working"]').length === 2, null, { timeout: 15000 });
  await page.waitForTimeout(900); // the conversation is saved 0.6 s after a change
  await open();
  await openPanel();
  await panel().locator('[data-parallel="reviews"]').last().waitFor({ timeout: 10000 });
  const after = await page.evaluate(() => [...document.querySelectorAll("button[data-lane]")].slice(-2).map((b) => b.getAttribute("data-state")));
  check(after.every((s) => s === "stopped") && (await panel().getByRole("button", { name: "Send (Enter)" }).isVisible()), `F3.10 after a reload the branches show stopped and the composer is idle (${after.join(", ")})`);
  await page.waitForTimeout(500);
  check(((await api("agent")).body.running ?? []).length === 0, "F3.10 the page going away stopped its lanes");
  check(readFileSync(loopFile("two"), "utf8").includes('"version": 2'), "the group's loop file is version 2");

  // F5 the editor draws and edits a group
  await loopsTab();
  await panel().getByRole("button", { name: "New flow" }).click();
  await panel().getByRole("textbox", { name: "Name" }).fill("drawn");
  await panel().getByRole("button", { name: "Create" }).click();
  const dialog = () => page.getByRole("dialog", { name: /^Flow: / });
  await dialog().waitFor({ timeout: 15000 });
  await dialog().getByRole("button", { name: /^Add a parallel group/ }).click();
  const rows = dialog().locator("[role=listitem][data-step]");
  await rows.nth(2).waitFor();
  const names = await rows.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? ""));
  check(names.length === 3 && names.slice(1).every((n) => n.includes("step in parallel group parallel-1")), `F5.1 a new group lists two steps under it (${names.join(" | ")})`);
  const form = dialog().getByRole("form", { name: "Group parallel-1" });
  check((await form.getByText("2 of 4").count()) === 1 && (await form.getByRole("radio", { name: "All approve" }).isDisabled()), "D6 the group inspector: 2 of 4, Decides disabled without a pass / fail connection");
  check((await dialog().locator('.react-flow__node[data-id="parallel-1"]').count()) === 1 && (await dialog().locator(".react-flow__node[data-id^='step-']").count()) === 2, "F5.2 the canvas draws the frame and its two steps");
  await form.getByRole("button", { name: "Add step" }).click();
  await form.getByRole("button", { name: "Add step" }).click();
  check((await form.getByText("4 of 4").count()) === 1 && (await form.getByRole("button", { name: "Add step" }).isDisabled()), "D6 Add step stops at 4");
  await form.getByRole("button", { name: "Remove group" }).click();
  const confirm = dialog().locator("[data-confirm-remove]");
  check((await confirm.innerText()).includes('Remove "parallel-1" and its 4 steps? Their instructions are lost.'), "D8 removing a group asks first");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  check((await rows.count()) === 5, "D8 Cancel keeps the group");
  await form.getByRole("button", { name: "Remove group" }).click();
  await confirm.getByRole("button", { name: "Remove" }).click();
  await page.waitForTimeout(200);
  check((await rows.count()) === 0, "D8 Remove takes the group and its steps");
  await shot("f5-editor");
} catch (e) {
  failures++;
  console.error(`✖ stopped: ${(e as Error).stack ?? e}`);
  process.exitCode = 1;
  await shot("failure");
}
// a 429 is the queue's (F3.7): the only 4xx allowed
const unexpected = bad.filter((b) => !b.startsWith("429 POST") || !b.endsWith("/api/agent"));
if (errors.length) check(false, `F4.7 console errors:\n${errors.join("\n")}`);
check(!unexpected.length, `F4.7 no unexpected 4xx / 5xx${unexpected.length ? `:\n${unexpected.join("\n")}` : ""}`);
await browser.close();
console.log(failures ? `✖ ${failures} failed` : `✔ parallel e2e passed (${Math.round((Date.now() - t0) / 1000)} s)`);
if (failures && process.env.SHOW_LOG) console.error(serverLog.slice(-4000));
process.exit(process.exitCode ?? 0);
