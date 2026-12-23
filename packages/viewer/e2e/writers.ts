/**
 * Headless end-to-end test of parallel writers (a worktree per branch, merged back: F3, F4, F5) against the
 * fake agent (PERVIDERE_FAKE_AGENT=1): no login. Self-contained like e2e/parallel.ts: a copy of
 * packages/fixtures/next-app in a temp folder (git repo), scanned, and its own dev server on PORT (default
 * 5243), stopped at the end (its process group). Run:
 *   PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/writers.ts [outDir]
 * Writers edit with the fake's [[put]] / [[setline]]; overlap is proved with [[barrier]]. It fails on any
 * console error or unexpected 4xx (allowed: 429 from the queue, 409 from Send while a fork waits, L7).
 * KEEP=1 leaves the server and the folder.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5243);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";
const t0 = Date.now();

// ── Setup: the fixture copy, its scan, the server ────────────────────────────────────────────────
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-writers-e2e-")));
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
const W = (id: string, group: string, extra: N = {}) => A(id, { group, tree: true, ...extra });
const putLoop = async (name: string, nodes: N[], edges: N[], extra: N = {}) => {
  const g = { version: nodes.some((n) => n.tree) ? 3 : nodes.some((n) => n.kind === "parallel") ? 2 : 1, name, max: 5, layout: "LR", start: nodes[0]!.id, nodes, edges, ...extra };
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
const rowText = async (label: string) => (await row(label).innerText()).replace(/\s+/g, " ");
const card = () => panel().getByRole("group", { name: /^Finish the parallel steps in / }).last();
const branches = () => git("branch", "--list", "pervidere/par-*").trim();
const trees = () => git("worktree", "list").trim().split("\n").length;
const file = (rel: string) => (existsSync(join(proj, rel)) ? readFileSync(join(proj, rel), "utf8") : undefined);
const L7 = "This thread has parallel steps to finish: keep, apply or discard their changes first.";

try {
  await open();
  await openPanel();
  const headBefore = git("rev-parse", "HEAD").trim();

  // ── F3.2 / F4.1: two writers, different files, overlapping; merged into the project ────────────
  await putLoop("writers", [A("setup"), G("build"), W("dev-a", "build"), W("dev-b", "build"), A("after"), E()], C([["setup", "build"], ["build", "after"], ["after", "end"]]));
  let from = await start("writers", "Go [[put src/wa.txt from a step=dev-a]] [[put src/wb.txt from b step=dev-b]] [[barrier 2 step=dev-a]] [[barrier 2 step=dev-b]] [[where step=dev-a]] [[echo step=after]]");
  let r = await finish(from);
  const blk = r.blocks[0];
  const laneA = r.laneOf(blk, "dev-a");
  const where = JSON.parse((r.texts(laneA?.items ?? []).find((t) => t.startsWith("fake-where ")) ?? "fake-where {}").slice(11));
  check([laneA, r.laneOf(blk, "dev-b")].every((l) => r.texts(l?.items ?? []).includes("fake-barrier met 2")), "F3.2 both writers meet a barrier of 2 (they overlapped)");
  check(where.worktree === true && String(where.branch).startsWith("pervidere/par-") && String(where.cwd).startsWith(join(tmp, "threads")) && where.configRoot === proj, `F0.4 a writer runs in its own worktree on pervidere/par-… (${where.branch})`);
  check(file("src/wa.txt") === "from a\n" && file("src/wb.txt") === "from b\n", "F3.2 the project holds both writers' files");
  check(git("rev-parse", "HEAD").trim() === headBefore && git("diff", "--cached", "--stat").trim() === "", "F2.1 HEAD and the index never moved");
  check(branches() === "" && trees() === 1, `F2.1 no copy or pervidere/par- branch is left (${branches()})`);
  const textA = await rowText("dev-a");
  check(textA.includes("Finished · merged 1 file") && (await rowText("dev-b")).includes("Finished · merged 1 file"), `F4.1 both rows: "Finished · merged 1 file" (${textA})`);
  check(r.dividers.includes("build · done · merged"), `D9 the closing divider says merged (${r.dividers.join(" | ")})`);
  const echo = r.mainTexts.find((t) => t.startsWith("fake-prompt ")) ?? "";
  const afterPrompt = echo ? (JSON.parse(echo.slice(12)) as string) : "";
  check(afterPrompt.includes('"dev-a" (finished): merged (1 file).') && afterPrompt.includes('"dev-b" (finished): merged (1 file).'), "F3.2 the next step is told both were merged");
  const changes = await L<string[]>("L.agent.getState().changed");
  check(changes.includes("src/wa.txt") && changes.includes("src/wb.txt"), "A9 the merged files are the thread's changes");
  await shot("w-merged");
  git("checkout", "--", ".");
  git("clean", "-fdq", "src");

  // ── F3.3: the same line, a fail connection to a resolver ───────────────────────────────────────
  await putLoop("clash", [A("setup"), G("build"), W("dev-a", "build"), W("dev-b", "build"), A("resolve"), E()], C([["setup", "build"], ["build", "end", "pass"], ["build", "resolve", "fail"], ["resolve", "end"]]));
  from = await start("clash", "Go [[put src/same.txt AAA step=dev-a]] [[put src/same.txt BBB step=dev-b]] [[echo step=resolve]]");
  r = await finish(from);
  const rp = r.mainTexts.find((t) => t.startsWith("fake-prompt "));
  const resolvePrompt = rp ? (JSON.parse(rp.slice(12)) as string) : "";
  check((await rowText("dev-b")).includes("Conflict in 1 file") && (await rowText("dev-a")).includes("merged 1 file"), "F3.3 dev-b's row says Conflict in 1 file; dev-a merged");
  check(/conflicted in src\/same\.txt with dev-a: its work is on branch pervidere\/par-[a-z0-9]{6}-dev-b: see git diff [0-9a-f]{12} pervidere\/par-/.test(resolvePrompt), "F3.3 resolve's prompt names the file, dev-a, the branch and a 12-character base");
  check(file("src/same.txt") === "AAA\n" && r.end.startsWith("Passed"), `F3.3 the project has dev-a's text, no markers; the run ends normally (${r.end})`);
  check(branches().includes("-dev-b"), "F2.3 dev-b's work is kept on its branch");
  await row("dev-b").click();
  const note = panel().getByRole("note", { name: "Why dev-b wasn't merged" }).last();
  check((await note.innerText()).includes("Not merged: these files clash with dev-a") && (await note.innerText()).includes("don't push or merge it as is"), "D8 the conflict row opens to its detail box");
  await shot("w-conflict");
  git("checkout", "--", ".");
  git("clean", "-fdq", "src");
  for (const b of branches().split("\n").map((x) => x.trim()).filter(Boolean)) git("branch", "-D", b);

  // ── F3.4: no fail connection: the run stops and says where the work is ─────────────────────────
  await putLoop("clash2", [A("setup"), G("build"), W("dev-a", "build"), W("dev-b", "build"), E()], C([["setup", "build"], ["build", "end"]]));
  from = await start("clash2", "Go [[put src/same.txt AAA step=dev-a]] [[put src/same.txt BBB step=dev-b]]");
  r = await finish(from);
  check(r.end === 'Flow stopped: "dev-b" conflicts with dev-a in 1 file' && file("src/same.txt") === "AAA\n", `F3.4 "${r.end}"; the project has dev-a's text`);
  check(r.items.some((it: any) => it.kind === "note" && /^Its work is kept on branch pervidere\/par-.*-dev-b\. The other steps' changes are in the project\.$/.test(it.text)), "D9 the end caption names the branch");
  git("checkout", "--", ".");
  git("clean", "-fdq", "src");
  for (const b of branches().split("\n").map((x) => x.trim()).filter(Boolean)) git("branch", "-D", b);

  // ── F4.3 / F4.7: Stop while writers sleep → the card; Send is refused (L7); Apply merges ───────
  from = await start("writers", "Go [[put src/s-a.txt sa step=dev-a]] [[put src/s-b.txt sb step=dev-b]] [[sleep 20000 step=dev-a]] [[sleep 20000 step=dev-b]]");
  await page.waitForFunction(() => document.querySelectorAll('button[data-lane][data-state="working"]').length === 2, null, { timeout: 15000 });
  await page.waitForTimeout(400);
  const copyMark = await row("dev-a").innerText();
  check(/1 file in its copy|own copy/.test(copyMark), `D5 the writer row has its copy mark (${copyMark.replace(/\s+/g, " ")})`);
  check(!(await L<string[]>("L.agent.getState().changed")).includes("src/s-a.txt") && !existsSync(join(proj, "src/s-a.txt")), "A9 a writer's edit stays in its copy (not in the project, not in Changes)");
  await panel().getByRole("button", { name: /Stop flow/ }).click();
  r = await finish(from, 10000);
  await card().waitFor({ timeout: 10000 });
  check((await card().innerText()).includes("The flow stopped before they were merged."), "F4.3 after Stop the finish card shows, with its reason");
  const buttons = await card().getByRole("button").evaluateAll((els) => els.map((e) => e.textContent?.trim()));
  check(JSON.stringify(buttons) === JSON.stringify(["Keep as branches", "Apply to my working tree", "Discard…"]), `F4.8 the card's buttons in order: ${buttons.join(" · ")}`);
  await type("hello");
  await page.waitForTimeout(800);
  const refused = await L<any[]>("L.agent.getState().items.slice(-3)");
  check(JSON.stringify(refused).includes(L7), "F4.7 Send while the card is open shows the server's L7 text");
  await card().getByRole("button", { name: "Apply to my working tree" }).click();
  await card().waitFor({ state: "detached", timeout: 10000 });
  check(file("src/s-a.txt") === "sa\n" && file("src/s-b.txt") === "sb\n" && (await rowText("dev-a")).includes("Stopped · merged 1 file"), "F4.3 Apply merges what they had written; the rows say so; the card goes");
  check(branches() === "" && trees() === 1, "F4.3 the copies and branches are gone");
  const cardChanges = await L<string[]>("L.agent.getState().changed");
  check(cardChanges.includes("src/s-a.txt") && cardChanges.includes("src/s-b.txt"), `A9 (code review S4) what the card applied is the thread's changes, as the conversation keeps them (${cardChanges.join(", ")})`);
  git("checkout", "--", ".");
  git("clean", "-fdq", "src");

  // ── F4.4: Discard asks once, then removes copies and branches; the project unchanged ───────────
  from = await start("writers", "Go [[put src/d-a.txt da step=dev-a]] [[sleep 20000 step=dev-a]] [[sleep 20000 step=dev-b]]");
  await page.waitForFunction(() => document.querySelectorAll('button[data-lane][data-state="working"]').length === 2, null, { timeout: 15000 });
  await page.waitForTimeout(400);
  await panel().getByRole("button", { name: /Stop flow/ }).click();
  await finish(from, 10000);
  await card().waitFor({ timeout: 10000 });
  await card().getByRole("button", { name: "Discard…" }).click();
  const modal = page.getByRole("dialog", { name: "Discard the changes of 2 steps?" });
  await modal.waitFor({ timeout: 5000 });
  check((await page.evaluate(() => document.activeElement?.textContent?.trim())) === "Cancel", "D14 the discard question focuses Cancel");
  await modal.getByRole("button", { name: "Discard", exact: true }).click();
  await card().waitFor({ state: "detached", timeout: 10000 });
  check(branches() === "" && trees() === 1 && !existsSync(join(proj, "src/d-a.txt")) && (await rowText("dev-a")).includes("discarded"), "F4.4 Discard: no copy, no branch, the project unchanged");

  // ── F4.6 / F4.5: a reload while writers run; the card comes back; Keep as branches ─────────────
  from = await start("writers", "Go [[put src/k-a.txt ka step=dev-a]] [[sleep 20000 step=dev-a]] [[sleep 20000 step=dev-b]]");
  await page.waitForFunction(() => document.querySelectorAll('button[data-lane][data-state="working"]').length === 2, null, { timeout: 15000 });
  await page.waitForTimeout(900);
  await open();
  await openPanel();
  await card().waitFor({ timeout: 15000 });
  const reloaded = await card().innerText();
  check(reloaded.includes("The page was reloaded while they ran."), `F4.6 after a reload the card is back (reloaded): ${reloaded.replace(/\s+/g, " ")}`);
  await card().getByRole("button", { name: "Keep as branches" }).click();
  await card().waitFor({ state: "detached", timeout: 10000 });
  const kept = branches();
  check(kept.includes("-dev-a") && trees() === 1 && !existsSync(join(proj, "src/k-a.txt")), `F4.5 Keep: dev-a's branch exists, no copies, nothing applied (${kept.replace(/\s+/g, " ")})`);
  check(git("show", `${kept.split("\n").find((b) => b.includes("-dev-a"))!.trim()}:src/k-a.txt`).trim() === "ka", "F4.5 the kept branch holds the work");
  for (const b of kept.split("\n").map((x) => x.trim()).filter(Boolean)) git("branch", "-D", b);
  await type("after the answer [[say fine]]");
  await idle();
  check((await L<any[]>("L.agent.getState().items")).some((it) => it.kind === "text" && it.text === "fine"), "F4.7 after an answer Send works again");

  // ── F5.1: the editor's third option writes tree and version 3 ──────────────────────────────────
  await putLoop("edit", [A("setup"), G("build"), B("r1", "build"), B("r2", "build"), E()], C([["setup", "build"], ["build", "end"]]));
  await loopsTab();
  await panel().getByRole("listitem", { name: "edit" }).getByRole("button", { name: "Open" }).click();
  const dialog = () => page.getByRole("dialog", { name: /^Flow: / });
  await dialog().waitFor({ timeout: 15000 });
  await dialog().locator('[role=listitem][data-step="r1"]').click();
  await dialog().getByRole("radio", { name: "Edits its own copy" }).click();
  check((await dialog().getByText("The copy has no installed dependencies.", { exact: false }).count()) === 1, "D2 the third option shows its caption");
  await dialog().getByRole("button", { name: "Save", exact: true }).click();
  await dialog().getByRole("status").filter({ hasText: "Saved" }).waitFor({ timeout: 5000 });
  const saved = JSON.parse(readFileSync(loopFile("edit"), "utf8"));
  check(saved.version === 3 && saved.nodes.find((n: any) => n.id === "r1")?.tree === true, `F5.1 saved with tree: true and version 3 (v${saved.version})`);
  check((await dialog().locator('.react-flow__node[data-id="r1"]').innerText()).includes("own copy"), "D4 the card's access word is 'own copy'");
  await shot("w-editor");
  await page.keyboard.press("Escape");
  await dialog().waitFor({ state: "hidden" }).catch(() => {});

  // ── F6.2: "Parallel developers" from New flow…, run with the fake ──────────────────────────────
  await loopsTab();
  await panel().getByRole("button", { name: "New flow" }).click();
  await panel().getByRole("textbox", { name: "Name" }).fill("pdevs");
  await panel().getByRole("combobox", { name: "Start from" }).selectOption({ label: "Parallel developers" });
  const roles = await panel().getByText(/^Create these roles in \.claude\/agents: /).innerText({ timeout: 5000 }).catch(() => "");
  check(roles.includes("resolver") && roles.includes("developer"), `F6.3 the consent line lists the resolver (${roles})`);
  await panel().getByRole("button", { name: "Create" }).click();
  await dialog().waitFor({ timeout: 20000 });
  await page.waitForTimeout(500);
  await dialog().getByRole("button", { name: "Save", exact: true }).click();
  await dialog().getByRole("status").filter({ hasText: "Saved" }).waitFor({ timeout: 5000 });
  await page.keyboard.press("Escape");
  await dialog().waitFor({ state: "hidden" });
  from = await start("pdevs", "Split it [[put src/pa.txt from developer-a step=developer-a]] [[put src/pb.txt from developer-b step=developer-b]] [[say VERDICT: DONE step=code-review]]");
  r = await finish(from, 90000);
  check(file("src/pa.txt") === "from developer-a\n" && file("src/pb.txt") === "from developer-b\n" && r.end.startsWith("Passed"), `F6.2 both developers' files are in the project; the run passed (${r.end})`);
  check(!r.dividers.some((d) => d.startsWith("resolve")), "F6.2 no clash: the resolver didn't run");
  git("checkout", "--", ".");
  git("clean", "-fdq", "src");

  // ── F3.10 (code review S7): writers visited again start fresh (their copy is new); the handoff is the context ──
  await putLoop("rounds", [A("setup"), G("build"), W("dev-a", "build"), W("dev-b", "build"), A("check", { verdict: { pass: "PASS", fail: "FAIL" } }), E()], C([["setup", "build"], ["build", "check"], ["check", "build", "fail", 2], ["check", "end"]]));
  from = await start("rounds", "Go [[put src/r-a.txt ra step=dev-a]] [[put src/r-b.txt rb step=dev-b]] [[say VERDICT: FAIL step=check turn=1]] [[say VERDICT: PASS step=check turn=2]]");
  r = await finish(from, 60000);
  const writerOptions = await L<any[]>(`Object.values(L.agent.getState().lanes ?? {}).filter((l) => l.label === "dev-a").map((l) => l.items.filter((i) => i.kind === "text" && i.text.startsWith("fake-options ")).map((i) => JSON.parse(i.text.slice(13)))).flat()`);
  check(r.end.startsWith("Passed") && writerOptions.length >= 2, `F3.10 the writers ran twice (${r.end}; ${writerOptions.length} turns of dev-a)`);
  check(writerOptions.length >= 2 && writerOptions.every((o) => !o.resume), `F3.10 a writer's second round doesn't resume a session made in its removed copy (${writerOptions.map((o) => o.resume ?? "-").join(", ")})`);
} catch (e) {
  failures++;
  console.error(`✖ stopped: ${(e as Error).stack ?? e}`);
  process.exitCode = 1;
  await shot("failure");
}
// allowed: the queue's 429 and L7's 409 on Send
const unexpected = bad.filter((b) => !(b.startsWith("429 POST") || b.startsWith("409 POST")) || !b.endsWith("/api/agent"));
if (errors.length) check(false, `F4.8 console errors:\n${errors.join("\n")}`);
check(!unexpected.length, `F4.8 no unexpected 4xx / 5xx${unexpected.length ? `:\n${unexpected.join("\n")}` : ""}`);
await browser.close();
console.log(failures ? `✖ ${failures} failed` : `✔ writers e2e passed (${Math.round((Date.now() - t0) / 1000)} s)`);
if (failures && process.env.SHOW_LOG) console.error(serverLog.slice(-4000));
process.exit(process.exitCode ?? 0);
