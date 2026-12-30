/**
 * Headless end-to-end test of Contracts on the sample shop (packages/fixtures/contracts-app), with
 * its real tests run by bun: the view, the states, right-click menus, and the mistakes the feature
 * is for (a rule removed from the code, an import that reaches inside, a renamed test). Self-contained:
 * a copy of the fixture in a temp folder (git repo) and its own dev server on PORT (default 5253).
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/contracts.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { fixtureLogin, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5253);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const t0 = Date.now();

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-contracts-e2e-")));
const proj = join(tmp, "sample-shop");
cpSync(join(repo, "packages/fixtures/contracts-app"), proj, { recursive: true, filter: (src) => !src.includes(".explorer") });
writeFileSync(join(proj, ".gitignore"), ".explorer/\nnode_modules/\n");
const git = (...args: string[]) => execFileSync("git", args, { cwd: proj, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
git("init", "-q");
git("add", "-A");
git("commit", "-qm", "init");
const snapshots = join(proj, ".explorer", "snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), proj, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env: { ...process.env, PERVIDERE_SNAPSHOTS: snapshots, PERVIDERE_THREADS_DIR: join(tmp, "threads") }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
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
const check = (cond: boolean, msg: string) => (cond ? console.log(`✓ ${msg}`) : (failures++, console.error(`✖ ${msg}`), (process.exitCode = 1)));
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));

const row = (id: string) => page.locator(`.pv-ct__row[data-id="${id}"]`);
const stateIs = (id: string, state: string) =>
  row(id)
    .and(page.locator(`[data-state="${state}"]`))
    .waitFor({ timeout: 15_000 })
    .then(() => true, () => false);
const folder = (dir: string) => page.locator(`.pv-ct-side__row[data-dir="${dir}"]`);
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
/** Changes a file on disk (as an AI or another editor would) and has the contracts read again. */
const change = async (file: string, from: string, to: string) => {
  const abs = join(proj, file);
  const text = readFileSync(abs, "utf8");
  if (!text.includes(from)) throw new Error(`${file} has no ${from}`);
  writeFileSync(abs, text.replace(from, to));
  await page.getByRole("button", { name: "Read the contracts again" }).click();
  return () => writeFileSync(abs, text);
};
const checkAll = async () => {
  await page.locator('[data-act="check-all"]').click();
  await page.locator('[data-act="check-all"]:enabled').waitFor({ timeout: 30_000 });
};

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot && (window as any).__pvContracts?.store.getState().info && (window as any).__pvTests?.store.getState().info, null, { timeout: 30_000 });

  await page.getByRole("tab", { name: /^Contracts/ }).click();
  check((await page.locator(".pv-ct-side__row").count()) === 4, "the side panel lists the four folders with a contract");
  await folder("src/payments").click();
  check(await stateIs("PAY-11", "notrun"), "before any run, a line with a test says Not run");
  check(await stateIs("PAY-13", "noproof"), "a scenario without a test says No proof");
  check(await stateIs("PAY-R1", "known"), "the written-down violation says Known");

  await checkAll();
  for (const id of ["PAY-1", "PAY-2", "PAY-3", "PAY-8", "PAY-9", "PAY-11", "PAY-12"]) check(await stateIs(id, "tested"), `Check all: ${id} is Tested`);
  check((await stateIs("PAY-A1", "assumed")) && (await stateIs("PAY-R2", "checked")) && (await stateIs("APP-R1", "checked")), "assumed, checked, and the project's own rules shown here too");
  await row("PAY-11").click();
  check(((await page.locator(".pv-ct__steps li").count()) === 5), "the picked scenario shows its Given / When / Then");
  check((await page.locator(".pv-ct__counts").innerText()).replace(/\s+/g, "").includes("hold"), "the summary says how many hold");
  check((await row("PAY-1").locator(".pv-item__now").count()) === 0 && (await row("PAY-13").locator(".pv-item__now").innerText()) === "No proof", "LOOK-R31 a line that holds is a green shield alone; only the others have a word");
  const requires = page.locator(".pv-ct__fold", { hasText: "Requires" }).first();
  await requires.click();
  check(!(await row("PAY-1").isVisible()), "a click on a group's name folds it");
  await requires.click();
  await shot("01-payments");

  // ── how, why and tickets ──
  await row("PAY-3").click();
  const detail = page.locator(".pv-ct__detail");
  const told = await detail.innerText();
  check(told.includes("How it works") && told.includes("used to charge it twice") && told.includes("We thought of locking") && told.includes("SHOP-214"), "a line says how it works, why, and its tickets");
  await shot("01b-why");
  await row("PAY-3").click({ button: "right" });
  check(has(await labels(), "Open its reason"), "right-click on a line with a reason leads to it");
  const back = await change("src/payments/.contracts/processing.md", "PAY-1 confirmed: the order is confirmed", "PAY-1 confirmed: the order is confirmed\n  because: drafts were paid");
  await page.locator('[data-act="move-reasons"]').click();
  await page.locator('[data-act="move-reasons"]').waitFor({ state: "detached" });
  check(!readFileSync(join(proj, "src/payments/.contracts/processing.md"), "utf8").includes("drafts were") && readFileSync(join(proj, "src/payments/.contracts/why/processing.md"), "utf8").includes("## PAY-1 the order is confirmed\ndrafts were paid"), "a reason between the rules moves to their own file");
  back();
  await detail.locator(".pv-ct__tickets [data-menu]").first().click({ button: "right" });
  check(has(await labels(), "Show its contract lines", "Copy number"), "right-click on a ticket");
  const search = page.getByRole("textbox", { name: "Search the contracts" });
  await search.fill("SHOP-214");
  await page.getByRole("listbox", { name: "Lines found" }).waitFor();
  check((await page.locator(".pv-ct__row").evaluateAll((rs) => rs.map((r) => (r as HTMLElement).dataset.id).join())) === "PAY-3", "a ticket finds the lines that came from it");
  await row("PAY-3").click({ button: "right" });
  check(has(await labels(), "Open in the contract", "Copy"), "right-click on a line found");
  await search.fill("refund minus");
  check(await page.locator(".pv-ct__note", { hasText: "Never below zero" }).waitFor().then(() => true, () => false), "words find a concept, with its text");
  await shot("01c-search");
  await search.fill("no such thing");
  check(await page.getByText("No contract says anything about it").waitFor().then(() => true, () => false), "nothing found says so");
  await search.fill("charge it twice");
  await row("PAY-3").click();
  await page.locator('[data-act="show-folder"]').click();
  check((await search.inputValue()) === "" && (await row("PAY-3").getAttribute("aria-selected")) === "true" && (await row("PAY-1").isVisible()), "Show in its contract ends the search at the line");

  // ── right-click and ⇧F10 ──
  await row("PAY-11").click({ button: "right" });
  check(has(await labels(), "Open in the contract", "Open test in", "Run its test", "Copy"), "right-click on a line");
  await row("PAY-13").focus();
  await page.keyboard.press("Shift+F10");
  check(has(await labels(), "Open in the contract", "Ask Claude to write the test"), "⇧F10 on a line without proof offers the test");
  await folder("src/orders").click({ button: "right" });
  check(has(await labels(), "Show contract", "Open orders.md", "Run its tests", "Copy"), "right-click on a folder");
  await page.locator(".pv-ct-side").click({ button: "right", position: { x: 60, y: 500 } });
  check(has(await labels(), "Check all", "Read the contracts again"), "right-click on the side panel's empty space");
  await page.locator(".pv-ct__detail .pv-ct__place").first().click({ button: "right" });
  check(has(await labels(), "Open test", "Show in Tests"), "right-click on a test in the details");
  await folder("").click();
  await page.locator(".pv-ct__notes button").first().click({ button: "right" });
  check(has(await labels(), "Open", "Copy"), "right-click on a concept");
  await folder("src/reports").click();
  check(await stateIs("APP-R3", "exempt"), "an exempt rule says so in that folder");

  // ── tags ──
  await page.getByRole("radio", { name: "Tags" }).or(page.getByRole("button", { name: "Tags", exact: true })).first().click();
  const tag = (key: string) => page.locator(`.pv-ct-side__row[data-tag="${key}"]:not([data-file])`);
  await tag("payments").waitFor();
  check((await page.locator(".pv-ct-side__tag").evaluateAll((gs) => gs.map((g) => g.getAttribute("aria-label")).join())) === "architecture,orders,payments,refunds,No tag", "the list groups the contracts by tag, across folders");
  await tag("architecture").click();
  check((await row("APP-R1").isVisible()) && (await row("PAY-R1").isVisible()) && !(await row("ORD-1").isVisible()), "a tag shows its lines from every folder");
  await row("PAY-R1").click();
  await shot("07-tags");
  await tag("architecture").click({ button: "right" });
  check(has(await labels(), "Show architecture", "Run its tests", "Copy the tag"), "right-click on a tag");
  await page.locator('.pv-ct-side__contract[data-tag="payments"]').first().focus();
  await page.keyboard.press("Shift+F10");
  check(has(await labels(), "Open", "Show src/payments", "Tags…", "Copy"), "⇧F10 on a contract under a tag");
  await page.locator('.pv-ct-side__contract[data-tag="payments"]').first().click();
  check((await page.locator(".pv-ct__file").count()) === 1, "a contract under a tag shows only its lines");
  await tag("payments").click();
  await row("PAY-9").locator(".pv-ct__tag").click();
  check((await tag("refunds").getAttribute("aria-selected")) === "true", "a click on a line's tag opens the tag");
  await row("PAY-9").click();
  await page.locator('[data-act="tag-line"]').click();
  const field = page.locator("[data-tags]");
  await field.fill("refunds, a<b");
  check(await page.locator('[data-act="save-tags"]').isDisabled(), "what can't be a tag isn't saved");
  await field.fill("refunds, limits");
  await page.locator(".pv-ct-tags").getByRole("button", { name: "orders" }).click();
  await shot("08-tags-dialog");
  await page.locator(".pv-ct-tags").click({ button: "right", position: { x: 2, y: 2 } });
  check(has(await labels(), "Save", "Cancel", "Copy the tags"), "right-click in the dialog");
  await page.locator('[data-act="save-tags"]').click();
  await tag("limits").waitFor();
  check(readFileSync(join(proj, "src/payments/.contracts/processing.md"), "utf8").includes("than was paid\n  tags: refunds, limits, orders\n"), "the tags are written under the line");
  git("checkout", "--", "src/payments/.contracts/processing.md");
  await page.getByRole("button", { name: "Read the contracts again" }).click();
  await tag("limits").waitFor({ state: "detached" });
  await page.getByRole("radio", { name: "Folders" }).or(page.getByRole("button", { name: "Folders", exact: true })).first().click();
  await folder("src/payments").click();
  await page.locator(".pv-ct__by").getByText("By tag").click();
  check(await page.locator(".pv-ct__main h3", { hasText: "refunds" }).first().isVisible(), "a folder's lines go by tag too");
  await shot("09-lines-by-tag");
  await page.locator(".pv-ct__by").getByText("By kind").click();
  await page.locator(".pv-ct__title").first().click({ button: "right", position: { x: 20, y: 10 } });
  check(has(await labels(), "Open", "Tags…"), "right-click on a contract's title");

  // ── mistake 1: the check for a running payment is removed ──
  await folder("src/payments").click();
  let undo = await change("src/payments/payment-service.ts", "    if (running) return running;\n", "");
  check(await stateIs("PAY-11", "outdated"), "after an edit, the old pass is Out of date");
  await checkAll();
  check((await stateIs("PAY-11", "broken")) && (await stateIs("PAY-2", "broken")), "without the check for a running payment, PAY-2 and PAY-11 are Broken");
  check(await stateIs("PAY-12", "tested"), "and the other scenarios are not");
  await row("PAY-11").click();
  check(/Failed\s+payment-service\.test\.ts:\d+/.test(await page.locator(".pv-ct__detail .pv-ct__place").first().innerText()), "the details name the failed test and its line");
  check(((await page.locator(".pv-status__contracts").innerText()).trim() === "2 contracts broken"), "the status bar counts them");
  await page.locator(".pv-status__contracts").click({ button: "right" });
  check(has(await labels(), "Check all"), "right-click on the status bar's item");
  await page.keyboard.press("Escape");
  await shot("02-broken");
  undo();
  await page.getByRole("button", { name: "Read the contracts again" }).click();
  check(await page.locator(".pv-ct__detail", { hasText: "run it again" }).waitFor().then(() => true, () => false), "put back, the failure says it is older than the code");

  // ── mistake 2: a screen reaches inside payments; nobody edited payments ──
  undo = await change("src/ui/PayButton.tsx", 'import { show }', 'import { Ledger } from "../payments/ledger.ts";\nimport { show }');
  check(await stateIs("PAY-R1", "broken"), "an import into payments from the UI breaks the payments rule");
  await row("PAY-R1").click();
  await page.locator(".pv-ct__detail .pv-ct__place", { hasText: "src/ui/PayButton.tsx:2" }).click({ button: "right" });
  check(has(await labels(), "Open the import"), "right-click on the import that breaks it");
  await shot("03-import");
  await page.locator('[data-act="record-known"]').click();
  check(await stateIs("PAY-R1", "known"), "Record as known: only new violations break it now");
  check(readFileSync(join(proj, "src/payments/.contracts/rules.md"), "utf8").includes("known: src/ui/PayButton.tsx -> src/payments/ledger.ts"), "and it is written in the contract");
  undo();
  git("checkout", "--", "src/payments/.contracts/rules.md");

  // ── mistake 3: a test renamed, its ID gone ──
  undo = await change("src/payments/payment-service.test.ts", "PAY-12 the provider", "the provider");
  check(await stateIs("PAY-12", "noproof"), "a test that lost its ID proves nothing: No proof, not Tested");
  undo();

  const openFile = (file: string) => page.evaluate((f) => ((window as any).__pv.getState().leavePluginSpace?.(false), (window as any).__pvCode.openCode({ file: f, line: 1 })), file);
  // ── a test that can't run: a package that isn't installed ──
  undo = await change("src/payments/payment-service.test.ts", 'from "bun:test";', 'from "bun:test";\nimport "not-installed-here";');
  await row("PAY-11").click();
  await page.locator('[data-act="run-line"]').click();
  const cant = page.locator(".pv-ct__cant");
  check(await cant.getByText("Cannot find package 'not-installed-here'").waitFor({ timeout: 15_000 }).then(() => true, () => false), "a missing package is named over the list");
  check(/couldn't run/.test(await row("PAY-11").innerText()) && (await page.locator(".pv-ct__detail pre").first().innerText()).includes("not-installed-here"), "and beside the line, with the error in its details");
  await cant.scrollIntoViewIfNeeded();
  await shot("03b-cant-run");
  await cant.locator(".pv-ct__cant-row").click({ button: "right" });
  check(has(await labels(), "Show output", "Install packages", "Copy the message"), "right-click on the reason");
  await openFile("src/payments/payment-service.ts");
  await page.locator(".pv-ct-file").click();
  check(await page.locator(".pv-ct-file__pop .pv-ct__cant").getByText("Cannot find package 'not-installed-here'").waitFor().then(() => true, () => false), "and under the file's chip in Code");
  await page.waitForTimeout(outDir ? 400 : 0);
  await shot("03d-cant-run-code");
  await page.locator(".pv-ct-file__pop .pv-ct__cant-row").click({ button: "right" });
  check(has(await labels(), "Show output", "Copy the message"), "right-click on the reason there");
  await page.evaluate(() => (window as any).__pv.getState().enterPluginSpace("contracts"));
  await row("PAY-11").waitFor();
  undo();
  await page.getByRole("button", { name: "Read the contracts again" }).click();
  await checkAll();
  check((await stateIs("PAY-11", "tested")) && (await cant.count()) === 0, "with the package back, the reason goes and the line is Tested");

  // ── the editor under it, its fold arrows on ──
  await page.evaluate(() => {
    (window as any).__pv.getState().leavePluginSpace();
    (window as any).__pvCode.openCode({ file: "src/payments/payment-service.ts", line: 1 });
  });
  await page.locator(".cm-pvFold[data-open]").nth(1).waitFor({ state: "attached" });
  await page.evaluate(() => (window as any).__pv.getState().enterPluginSpace("contracts"));
  await row("PAY-11").waitFor();
  // as a layer of its own would draw them, and in a red nothing else has
  const on = await page.addStyleTag({ content: ".cm-pvFold { visibility: visible !important; opacity: 1 !important; color: #f00 !important; transition: none !important; }" });
  await page.waitForTimeout(200);
  const clip = (await page.locator(".pv-ct__main").boundingBox())!;
  const red = await page.evaluate(async (png) => {
    const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob());
    const c = new OffscreenCanvas(img.width, img.height).getContext("2d")!;
    c.drawImage(img, 0, 0);
    const d = c.getImageData(0, 0, img.width, img.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i]! > 200 && d[i + 1]! < 60 && d[i + 2]! < 60) n++;
    return n;
  }, (await page.screenshot({ clip })).toString("base64"));
  await shot("03c-fold-arrows");
  check(red === 0, "LOOK-R8 the editor's fold arrows never show through");
  await on.evaluate((el) => (el as Element).remove());

  // ── beside the code ──
  undo = await change("src/ui/PayButton.tsx", 'import { show }', 'import { Ledger } from "../payments/ledger.ts";\nimport { show }');
  check(await stateIs("PAY-R1", "broken"), "(a rule broken again)");
  await openFile("src/ui/PayButton.tsx");
  const mark = page.locator('.cm-pvContract[data-id="PAY-R1"]');
  check(await mark.waitFor().then(() => true, () => false), "Code says under the import which rule it breaks");
  const tops = await page.evaluate(() => [...document.querySelectorAll(".cm-lineNumbers .cm-gutterElement")].filter((g) => g.textContent === "9").map((g) => Math.abs(g.getBoundingClientRect().top - document.querySelectorAll(".cm-line")[8]!.getBoundingClientRect().top)));
  check(tops.length === 1 && tops[0]! < 2, `the line numbers stay beside their lines (${tops.join()})`);
  await mark.click({ button: "right" });
  check(has(await labels(), "Show in Contracts", "Open in the contract"), "right-click on it");
  const chip = page.locator(".pv-ct-file");
  check((await chip.innerText()).includes("broken"), "the file's chip says so");
  await page.locator(".cm-scroller").first().evaluate((s) => (s.scrollLeft = 0));
  await shot("10-code-broken");
  undo();
  await openFile("src/payments/payment-service.ts");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await mark.waitFor({ state: "detached" });
  await chip.click({ button: "right" });
  check(has(await labels(), "Show the contract of src/payments", "Run the tests"), "right-click on the chip");
  await chip.click();
  const fileRow = (id: string) => page.locator(`.pv-ct-file__row[data-id="${id}"]`);
  await fileRow("PAY-11").waitFor();
  check((await fileRow("PAY-R1").isVisible()) && (await fileRow("APP-R1").count()) === 1 && !(await fileRow("PAY-13").count()), "a file's lines: what its tests prove and its rules, not those nothing links to it");
  await page.waitForTimeout(outDir ? 400 : 0);
  await shot("11-code-lines");
  await fileRow("PAY-11").click({ button: "right" });
  check(has(await labels(), "Show in Contracts", "Run its test"), "right-click on a line there");
  if (!(await fileRow("PAY-11").isVisible())) await chip.click();
  await fileRow("PAY-11").click();
  check(await row("PAY-11").and(page.locator("[aria-selected=true]")).waitFor().then(() => true, () => false), "a click shows the line in Contracts");

  // ── a contract that isn't read as meant ──
  undo = await change("src/payments/.contracts/rules.md", "outside uses only: payment-service.ts", "outside uses only: service.ts");
  check(await stateIs("PAY-R1", "noproof"), "a rule naming a missing file is never called Checked");
  await page.locator(".pv-ct__problems button").first().click({ button: "right" });
  check(has(await labels(), "Open in the contract", "Copy the message"), "right-click on a problem");
  await shot("04-problem");
  undo();
  await page.getByRole("button", { name: "Read the contracts again" }).click();
  check(await stateIs("PAY-R1", "known"), "put back, it holds again");

  // ── into the code, and a first contract from the Explorer ──
  await row("PAY-11").dblclick();
  await page.waitForFunction(() => !(window as any).__pv.getState().pluginSpace);
  check(await page.getByRole("heading", { name: /Scenario PAY-11/ }).waitFor().then(() => true, () => false), "a double-click opens the contract in Code");
  const tree = (id: string) => page.locator(`[role=treeitem][data-id="dir:${id}"]`).first();
  // (its icon would fold the side panel when it's open already)
  await page.evaluate(() => (window as any).__pv.getState().setTreeView("project"));
  if ((await tree("src").getAttribute("aria-expanded")) !== "true") await tree("src").click();
  await tree("src/ui").click({ button: "right" });
  await menu.locator("[role=menuitem]", { hasText: "New contract" }).click();
  await page.getByRole("heading", { name: "Ui", exact: true }).waitFor();
  check(existsSync(join(proj, "src/ui/.contracts/contract.md")), "New contract on a folder writes the starter and opens it");
  await page.waitForFunction(() => (window as any).__pvContracts.store.getState().info.folders.some((f: any) => f.dir === "src/ui"));
  await tree("src/ui").click({ button: "right" });
  check(has(await labels(), "Show contract"), "then the folder's menu says Show contract");

  // ── light mode, and a project with no contract ──
  await page.evaluate(() => (window as any).__pv.getState().enterPluginSpace("contracts"));
  await page.evaluate(() => document.documentElement.classList.replace("dark", "light"));
  await folder("src/payments").click();
  await shot("05-light");
  await page.evaluate(() => (window as any).__pvContracts.store.setState((s: any) => ({ info: { ...s.info, folders: [] } })));
  check(await page.getByText("No contracts yet").isVisible(), "a project without contracts says what one is");
  await page.getByText("No contracts yet").click({ button: "right" });
  check(has(await labels(), "New contract for the whole project"), "right-click there offers the first one");
  await shot("06-empty");

  check(errors.length === 0, `no console errors${errors.length ? `: ${errors.slice(0, 3).join(" | ")}` : ""}`);
  check(bad.length === 0, `no 4xx${bad.length ? `: ${bad.slice(0, 3).join(" | ")}` : ""}`);
} catch (e) {
  failures++;
  process.exitCode = 1;
  console.error("✖ crashed:", (e as Error).message);
  await shot("crash");
} finally {
  await browser.close();
  console.log(`${failures ? `✖ ${failures} failed` : "✓ all passed"} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  process.exit(process.exitCode ?? 0);
}
