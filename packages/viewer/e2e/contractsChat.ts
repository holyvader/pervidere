/**
 * Headless end-to-end test of contracts in the AI chat (lib/contractsGuard.ts), with the fake agent and
 * the sample shop's real tests (packages/fixtures/contracts-app): what goes with a message, the check
 * after a turn, failures sent back, the limit of rounds, a contract the AI edits, Stop, Codex, dock mode.
 * Self-contained: a copy of the fixture in a temp folder and its own dev server on PORT (default 5255).
 * It has two parts that don't need each other: PART=1 or PART=2 runs one, so both can run at once on two PORTs.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/contractsChat.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { placeOf } from "./place.ts";
import { chromium } from "playwright-core";
import { fixtureLogin, sessionFetch, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5255);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const part = process.env.PART;
const t0 = Date.now();

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-contracts-chat-")));
const proj = join(tmp, "sample-shop");
cpSync(join(repo, "packages/fixtures/contracts-app"), proj, { recursive: true, filter: (src) => !src.includes(".explorer") });
writeFileSync(join(proj, ".gitignore"), ".explorer/\nnode_modules/\n");
const git = (...args: string[]) => execFileSync("git", args, { cwd: proj, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
git("init", "-q");
git("add", "-A");
git("commit", "-qm", "init");
const snapshots = join(proj, ".explorer", "snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), proj, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env: { ...process.env, PERVIDERE_FAKE_AGENT: "1", PERVIDERE_SNAPSHOTS: snapshots, PERVIDERE_THREADS_DIR: join(tmp, "threads") }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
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
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, httpCredentials: fixtureLogin(url) });
page.setDefaultTimeout(10_000);
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && !/^Failed to load resource/.test(m.text()) && errors.push(m.text()));
const bad: string[] = [];
page.on("response", (r) => r.status() >= 400 && bad.push(`${r.status()} ${r.request().method()} ${r.url()}`));
let failures = 0;
const check = (cond: boolean, msg: string) => (cond ? console.log(`✓ ${((Date.now() - t0) / 1000).toFixed(0)}s ${msg}`) : (failures++, console.error(`✖ ${msg}`), (process.exitCode = 1)));
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));


const menu = page.locator("[role=menu]").last();
async function labels(): Promise<string[]> {
  await menu.waitFor({ timeout: 4000 }).catch(() => {});
  const all = await menu.locator("[role=menuitem]").allInnerTexts();
  await page.waitForFunction(() => document.activeElement?.closest("[role=menu]"), null, { timeout: 1000 }).catch(() => {});
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden", timeout: 3000 }).catch(() => {});
  return all.map((l) => l.split("\n")[0]!.trim());
}
const has = (l: string[], ...want: string[]) => want.every((w) => l.some((x) => x.startsWith(w)));

const prompts: string[] = [];
page.on("request", (r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/agent" && prompts.push(r.postDataJSON().prompt));
const agent = <T>(fn: string) => page.evaluate(`(${fn})(window.__pvAgent)`) as Promise<T>;
const idle = () => page.waitForFunction(() => !(window as any).__pvAgent.getState().running, null, { timeout: 40_000 });
const checks = () => agent<{ round: number; broken: { id: string; why: string[] }[]; sent?: boolean; edits?: { file: string; state: string }[]; unrun?: { why: string }; tests: number; testFiles?: unknown[] }[]>("(a) => { const i = a.getState().items; return i.slice(i.findLastIndex((x) => x.kind === 'user')).filter((x) => x.kind === 'contracts'); }");
/** Sends a message and waits for everything it starts to end (`wait: false`: only sends it). */
async function send(text: string, wait = true) {
  prompts.length = 0;
  await page.locator("[data-ai-panel] textarea, [data-claude-lite] textarea").first().fill(text);
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => (window as any).__pvAgent.getState().running, null, { timeout: 5000 });
  if (wait) await idle();
}
const fresh = async () => {
  git("checkout", "-q", ".");
  git("clean", "-fdq");
  await agent("(a) => a.getState().reset()");
};
const SERVICE = "src/payments/payment-service.ts";
const guardLine = readFileSync(join(proj, SERVICE), "utf8").split("\n").findIndex((l) => l.includes("if (running) return running")) + 1;
const breakIt = `[[setline ${SERVICE} ${guardLine} if (false) return running!;]]`;
const fixIt = `[[next setline ${SERVICE} ${guardLine} if (running) return running;]]`;
let c: Awaited<ReturnType<typeof checks>>;
const card = page.locator("[data-contracts]");

try {
  if (part === "2" || part === "3") await page.addInitScript((root) => localStorage.setItem("pervidere.contractsRunTests", JSON.stringify({ [root]: true })), proj);
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot && (window as any).__pvAgent && (window as any).__pvContracts?.store.getState().info, null, { timeout: 30_000 });
  await agent("(a) => { a.getState().setMode('edit'); a.getState().setOpen(true); }");
  await page.locator("[data-ai-panel] textarea").waitFor();

  if (part !== "2" && part !== "3") {
  // ── a message with nothing changed ──
  await send("What do the payments do? [[say They charge]]");
  check(prompts[0]!.includes("PAY-11") && prompts[0]!.includes("APP-R1") && !/\bORD-\d+ /.test(prompts[0]!.replace(/order ORD-7|for ORD-7/g, "")), "the message carries payments' contract and the project's rules, not orders'");
  check(await page.locator("[data-contracts-sent]").getByText(/With the contract of src\/payments: \d+ lines/).isVisible(), "and the conversation says so");
  check((await checks()).length === 0, "a turn that changed nothing isn't checked");
  await page.locator("[data-contracts-sent]").click({ button: "right" });
  check(has(await labels(), "Show the contract of src/payments", "Copy"), "right-click on what was sent");
  await send("And the payments again?");
  check(!prompts[0]!.includes("PAY-11"), "the same contract isn't sent twice in a session");

  // ── broken, sent back, fixed ──
  await send(`Retry slow payments ${breakIt} ${fixIt}`, false);
  const ask = page.locator("[data-permission=waiting]");
  await ask.waitFor({ timeout: 15_000 });
  check(/Run \d+ tests to check the contracts\?/.test(await ask.innerText()) && (await ask.innerText()).includes("payment-service.test.ts"), "it asks before running tests, naming the files");
  await shot("01-ask");
  await ask.click({ button: "right" });
  check(has(await labels(), "Run them", "Always allow in this project", "Not now"), "right-click on that question");
  await ask.getByRole("button", { name: "Always in this project" }).click();
  await idle();
  c = await checks();
  check(c.length === 2 && c[0]!.broken.map((b) => b.id).join() === "PAY-2,PAY-11" && !!c[0]!.sent, `the check finds PAY-2 and PAY-11 broken (${JSON.stringify(c.map((x) => x.broken.map((b) => b.id)))})`);
  check(prompts.length === 2 && prompts[1]!.includes("PAY-11 The customer clicks Pay twice") && prompts[1]!.includes("Then the customer is charged 250 PLN once") && /payment-service\.test\.ts:\d+ fails/.test(prompts[1]!), "the scenario and the failing line go back");
  check(c[1]!.broken.length === 0 && c[1]!.tests > 5, "round 2: nothing is broken any more");
  await card.last().scrollIntoViewIfNeeded();
  await shot("02-fixed");
  await card.first().scrollIntoViewIfNeeded();
  await shot("03-broken");
  await card.first().locator("[data-finding=PAY-11]").click({ button: "right" });
  check(has(await labels(), "Show in Contracts", "Open in the contract", "Copy", "Ask Claude to fix"), "right-click on a broken line");
  await card.last().focus();
  await page.keyboard.press("Shift+F10");
  check(has(await labels(), "Show Contracts", "Copy the check"), "⇧F10 on a check");

  // ── the limit ──
  await fresh();
  await send(`Faster payments ${breakIt} [[next write src/a.ts]] [[next write src/b.ts]] [[next write src/c.ts]]`);
  c = await checks();
  check(c.length === 4 && c.filter((x) => x.sent).length === 3 && prompts.length === 4, `it stops after three rounds (${c.length} checks, ${prompts.length} prompts)`);
  check(await card.last().getByText(/Still broken after 3 rounds/).isVisible(), "and says it is still broken");
  await shot("04-limit");
  await fresh();
  await send(`Faster payments ${breakIt}`);
  c = await checks();
  check(c.length === 2 && !c[1]!.sent, "an answer that changes nothing isn't sent back again");

  }
  if (part !== "1" && part !== "3") {
  // ── the AI edits the contract, and the test ──
  await fresh();
  const RULES = "src/payments/.contracts/rules.md";
  const rules = readFileSync(join(proj, RULES), "utf8");
  await send(`Show the payments ledger in the UI [[put ${RULES} # Free for all]] [[put src/ui/Peek.tsx export { Ledger } from "../payments/ledger.ts";]]`);
  c = await checks();
  check(c[0]!.broken.some((b) => b.id === "PAY-R1"), "a rule taken out of the contract is still checked");
  const edit = page.locator("[data-contract-edit=waiting]");
  check((await edit.count()) === 1 && (await edit.innerText()).includes(RULES), "the changed contract waits for you, once");
  await edit.scrollIntoViewIfNeeded();
  await shot("05-edit");
  await edit.click({ button: "right", position: { x: 12, y: 14 } });
  check(has(await labels(), "Show the change", "Accept", "Put it back"), "right-click on a changed contract");
  await edit.getByRole("button", { name: "Put it back" }).click();
  await page.locator("[data-contract-edit=undone]").waitFor();
  check(readFileSync(join(proj, RULES), "utf8") === rules, "Put it back restores the file");
  await fresh();
  await send(`Tidy the payments tests [[rm src/payments/payment-service.test.ts]]`);
  c = await checks();
  check(c[0]!.broken.some((b) => b.id === "PAY-11" && /test is gone/.test(b.why[0]!)), "a deleted test counts as broken, not as passed");

  // ── Stop ──
  await fresh();
  writeFileSync(join(proj, "src/payments/slow.test.ts"), 'import { test } from "bun:test";\nimport "./payment-service.ts";\ntest("PAY-13 slow", async () => { await Bun.sleep(20000); }, 30000);\n');
  for (const wait of [0, 1500]) {
    await agent("(a) => a.getState().reset()");
    git("checkout", "-q", SERVICE);
    // the first time in the moment between asking for a run and hearing that it began
    const asked = page.waitForRequest((r) => new URL(r.url()).pathname === "/api/tests/run", { timeout: 20_000 });
    await send(`Slow payments ${breakIt}`, false);
    await asked;
    await page.waitForTimeout(wait);
    if (wait) await shot("06-running");
    const at = Date.now();
    await agent("(a) => a.getState().stop()");
    await idle();
    check(Date.now() - at < 5000 && (await checks()).length === 0, `Stop ends the check (${wait ? "tests running" : "tests starting"})`);
    let runs: string[] = [];
    const over = () => !runs.includes("running") && runs.filter((r) => r === "stopped").length === (wait ? 2 : 1);
    for (let i = 0; !over() && i < 40; i++) {
      runs = (await (await sessionFetch(`${url}api/tests/state?path=${encodeURIComponent(proj)}`)).json()).runs.map((r: { status: string }) => r.status);
      if (!over()) await Bun.sleep(200);
    }
    check(over(), `and its test run (${runs.join(", ")})`);
  }

  // ── read only, off, Codex, lite ──
  await fresh();
  await agent("(a) => a.getState().setMode('ask')");
  await send("Explain the payments");
  check(prompts[0]!.includes("PAY-11") && (await checks()).length === 0, "Read only: the contract goes along, nothing is checked");
  await agent("(a) => a.getState().setMode('edit')");
  await page.evaluate(() => (window as any).__pv.getState().setSettingsOpen(true, "Plugins"));
  await page.getByRole("listitem", { name: "Codex", exact: true }).locator("label").last().click();
  await page.evaluate(() => (window as any).__pv.getState().setSettingsOpen(true, "Assistants"));
  await page.getByText("Check contracts after each turn").waitFor();
  check(await page.getByText("Run a contract's tests without asking").isVisible(), "both settings are under Assistants");
  await shot("07-settings");
  await page.evaluate(() => (window as any).__pv.getState().setSettingsOpen(false));
  await page.getByRole("combobox", { name: "Assistant" }).selectOption({ label: "Codex" });
  await fresh();
  await send(`Retry slow payments ${breakIt} ${fixIt}`);
  c = await checks();
  check(c.length === 2 && c[0]!.broken.length === 2 && !c[1]!.broken.length && (await card.first().innerText()).includes("Sent back to Codex"), "Codex gets the same check");

  await fresh();
  await page.getByRole("button", { name: /^Dock:/ }).click();
  await send(`Faster payments ${breakIt}`);
  check(await page.locator(".pv-lite [data-contracts=broken]").isVisible(), "dock mode keeps what is still broken on screen");
  await page.waitForTimeout(500);
  await shot("08-lite");
  // its title: a broken line inside has a menu of its own
  await page.locator(".pv-lite [data-contracts=broken]").getByText(/ broke$/).first().click({ button: "right" });
  const lite = await labels();
  check(has(lite, "Show Contracts", "Copy the check"), `right-click on it there (${lite.join(", ")})`);

  // a click lands where the button went down: the box grows only after it
  const pay2 = page.locator(".pv-lite [data-finding=PAY-2]");
  // the menu gave the focus back to the card: out of it, so the box is small again
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await page.locator(".pv-lite__box[data-small]").waitFor();
  await page.waitForTimeout(600);
  const at = (await pay2.boundingBox())!;
  await page.mouse.move(at.x + 60, at.y + 8);
  await page.mouse.down();
  const held = (await pay2.boundingBox())!;
  await page.mouse.up();
  await page.waitForFunction(() => (window as any).__pvContracts.store.getState().picked?.endsWith("#PAY-2"), null, { timeout: 5000 }).catch(() => {});
  check(held.y === at.y && (await page.evaluate(() => (window as any).__pvContracts.store.getState().picked?.endsWith("#PAY-2"))), "a press doesn't move the card, and a click on PAY-2 shows PAY-2");
  await page.evaluate(() => (window as any).__pv.getState().setTreeView("project"));

  // ── the check can't start ──
  await fresh();
  await page.evaluate(() => (window as any).__pvAgent.getState().setOpen(true));
  await page.route("**/api/contracts/check", (r) => r.fulfill({ status: 200, contentType: "text/plain", body: "not json" }));
  await send("Explain the payments once more");
  // longer than a passing message stays in dock mode
  await page.waitForTimeout(9000);
  check(!prompts[0]!.includes("PAY-11") && (await page.locator("[data-contracts=failed]").getByText("Contracts not checked").count()) === 1, "a check that can't start: the message goes, and the conversation says nobody watches the contracts");
  await shot("09-not-checked");
  await page.locator("[data-contracts=failed]").click({ button: "right", position: { x: 40, y: 20 } });
  check(has(await labels(), "Show Contracts", "Check all contracts now", "Copy the check"), "right-click on it");
  await page.unroute("**/api/contracts/check");

  // ── the Commit window ──
  await fresh();
  writeFileSync(join(proj, "src/ui/Peek.tsx"), 'export { Ledger } from "../payments/ledger.ts";\n');
  await page.evaluate(() => (window as any).__pv.getState().setTreeView("diff"));
  await page.locator('[data-action="scm-commit"]').click();
  const warn = page.locator("[data-commit-contracts=broken]");
  await warn.getByText(/PAY-R1/).waitFor();
  check((await warn.innerText()).includes("PAY-R1"), `the Commit window names the broken line (${(await warn.innerText()).replace(/\n/g, " · ")})`);
  await page.locator("[data-commit-message]").fill("Peek");
  await page.waitForFunction(() => !(document.querySelector('[data-action="commit"]') as HTMLButtonElement).disabled, null, { timeout: 5000 });
  check(true, "and doesn't stop the commit");
  await shot("10-commit");
  await warn.click({ button: "right", position: { x: 60, y: 8 } });
  check((await page.locator('[role="dialog"] [role="menu"]').count()) === 1 && has(await labels(), "Show in Contracts", "Check again", "Copy", "Ask Codex to fix"), "right-click on it, inside the window");
  await warn.getByRole("button", { name: "Show" }).click();
  await page.waitForFunction(() => (window as any).__pvContracts.store.getState().picked?.endsWith("#PAY-R1"), null, { timeout: 5000 });
  check((await page.locator("[data-commit-dialog]").count()) === 0, "Show leaves for the line in Contracts");
  }
  // ── a flow's contracts step ──
  if (!part || part === "3") {
    await fresh();
    await page.evaluate(() => (window as any).__pvAgent.getState().setOpen(true));
    // the part before left dock mode on
    if (!part) await page.getByRole("button", { name: "Open the full conversation" }).click();
    if (!part) await page.getByRole("combobox", { name: "Assistant" }).selectOption({ label: "Claude" });
    const ai = page.locator("[data-ai-panel]");
    const place = placeOf(page);
    const flows = () => place.open("Flows");
    await flows();
    await place.make("flow");
    await place.main.getByRole("textbox", { name: "Name" }).fill("mine");
    await place.main.getByRole("button", { name: "Create" }).click();
    const dlg = page.getByRole("dialog", { name: /^Flow: / });
    check((await dlg.locator(".pv-loop-step").count()) === 0, "a new flow starts empty");
    const addContracts = async () => {
      await dlg.getByRole("button", { name: /^Add a check: / }).click();
      await page.getByRole("menuitem", { name: /^Contracts/ }).click();
      await page.locator("[role=menu]").first().waitFor({ state: "hidden" });
      await page.waitForTimeout(300);
    };
    await addContracts();
    const form = dlg.getByRole("form", { name: "Step Contracts" });
    check((await form.locator("[data-loop-contracts]").isVisible()) && (await form.locator("[data-loop-step-name], textarea").count()) === 0 && (await form.getByRole("button", { name: "Start here" }).count()) === 0, "the contracts step explains itself and has nothing to edit");
    await shot("11-flow");
    const inDialog = page.locator('[role="dialog"] [role="menu"]');
    for (const [where, at] of [["the step on the canvas", dlg.locator('.pv-loop-step[data-kind="contracts"]')], ["its row", dlg.locator('[role=listitem][data-step="contracts-1"]')]] as const) {
      if (where === "its row") await dlg.getByRole("button", { name: "Back to the flow" }).click();
      await at.click({ button: "right" });
      await inDialog.waitFor();
      const l = await labels();
      check(has(l, "Show", "Copy name", "Remove step") && !has(l, "Edit") && !has(l, "Set as start"), `right-click on ${where} (${l.join(", ")})`);
    }
    await addContracts();
    check((await dlg.locator('.pv-loop-step[data-kind="contracts"]').count()) === 2, "and the toolbar adds one");
    await page.keyboard.press("Escape");
    await dlg.waitFor({ state: "hidden" });

    // the user's own flow around it: broken goes to one step, held to the end
    const step = (id: string, instructions: string) => ({ id, kind: "agent", label: id, agent: "", instructions, x: 0, y: 0 });
    const saved = await sessionFetch(`${url}api/agent/loops/save`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: proj, create: true, graph: { version: 4, name: "keep", max: 3, layout: "LR", start: "build", nodes: [step("build", breakIt), { id: "contracts", kind: "contracts", label: "Contracts", x: 240, y: 0 }, step("repair", breakIt.replace("if (false) return running!", "if (running) return running")), { id: "end", kind: "end", label: "end", x: 700, y: 0 }], edges: [{ id: "a", from: "build", to: "contracts", when: "always" }, { id: "b", from: "contracts", to: "repair", when: "fail" }, { id: "c", from: "contracts", to: "end", when: "pass" }, { id: "d", from: "repair", to: "contracts", when: "always" }] } }) });
    check(saved.status === 200, `the flow is saved (${saved.status})`);
    await flows();
    prompts.length = 0;
    await place.menu("keep", "Run with a message…");
    await page.waitForFunction(() => (window as any).__pvLoops.loop.getState().armedGraph);
    await page.waitForTimeout(300);
    check(await ai.locator("textarea").first().evaluate((e) => e === document.activeElement), "Run with a message… puts the caret in the message box");
    await ai.locator("textarea").first().fill("Faster payments");
    await page.keyboard.press("Enter");
    const running = () => page.evaluate(() => (window as any).__pvLoops.loop.getState().running as boolean);
    for (let i = 0; i < 25 && !(await running()); i++) await page.waitForTimeout(100);
    for (let i = 0; i < 400 && (await running()); i++) await page.waitForTimeout(150);
    // every check of the run (`checks` has the last turn's)
    c = await agent<typeof c>("(a) => a.getState().items.filter((i) => i.kind === 'contracts')");
    const loops = await agent<string[]>("(a) => a.getState().items.filter((i) => i.kind === 'loop').map((i) => `${i.step ?? 'end'}: ${i.detail ?? i.phase}`)");
    check(c.length === 2 && c[0]!.broken.length > 0 && !c[1]!.broken.length && c[1]!.tests > 0, `the step found what broke, then that it holds (${c.map((x) => x.broken.map((b) => b.id).join("+") || "held").join(", ")})`);
    check(prompts.length === 2 && prompts[1]!.includes('From the previous step, "Contracts" (failed)') && prompts[1]!.includes(c[0]!.broken[0]!.id), "the step on its broken connection was told what to fix");
    check(loops.at(-1) === "end: Passed after 4 steps", `and the flow passed (${loops.join(" | ")})`);
    await shot("12-flow-run");

    // a flow that starts when a contract line breaks: by a file changed outside the app
    const w = await sessionFetch(`${url}api/agent/loops/save`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path: proj, create: true, graph: { version: 6, name: "watchdog", max: 3, layout: "LR", start: "broke", nodes: [{ id: "broke", kind: "event", label: "Contract broken", on: "contractBroken", x: 0, y: 0 }, step("look", "Say what broke"), { id: "end", kind: "end", label: "end", x: 700, y: 0 }], edges: [{ id: "a", from: "broke", to: "look", when: "always" }, { id: "b", from: "look", to: "end", when: "always" }] } }) });
    check(w.status === 200, `the watching flow is saved (${w.status})`);
    await flows();
    const guard = place.side.getByRole("listitem", { name: "watchdog" });
    await guard.locator("input[type=checkbox]").click({ force: true });
    await page.getByRole("radio", { name: /^The project folder/ }).check();
    await page.getByRole("button", { name: "Turn on", exact: true }).click();
    await page.waitForTimeout(1500);
    prompts.length = 0;
    writeFileSync(join(proj, "src/orders/shortcut.ts"), 'export { PaymentService } from "../payments/payment-service.ts";\n');
    for (let i = 0; i < 200 && !prompts.length; i++) await page.waitForTimeout(150);
    check(!!prompts[0]?.includes("This flow started by itself.") && /src\/orders\/shortcut\.ts:\d+ imports src\/payments\/payment-service\.ts/.test(prompts[0]), `an import against a rule started the flow, which knows where (${(prompts[0] ?? "").slice(0, 400).replace(/\n/g, " ⏎ ")})`);
    for (let i = 0; i < 100 && (await running()); i++) await page.waitForTimeout(150);
    rmSync(join(proj, "src/orders/shortcut.ts"));
  }
  check(errors.length === 0, `no console errors${errors.length ? `: ${errors.slice(0, 3).join(" | ")}` : ""}`);
  check(bad.length === 0, `no 4xx${bad.length ? `: ${bad.slice(0, 3).join(" | ")}` : ""}`);
} catch (e) {
  failures++;
  process.exitCode = 1;
  console.error(`✖ crashed: ${(e as Error).message.slice(0, 1500)}`);
  await shot("crash");
}
console.log(failures ? `✖ ${failures} failed in ${((Date.now() - t0) / 1000).toFixed(1)} s` : `✓ all passed in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
await browser.close();
process.exit();
