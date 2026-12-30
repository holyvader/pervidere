/**
 * A backend connector set by hand, end to end, in Chromium against the Vite dev server (PORT, default 5636): a
 * small app whose requests go through a client of its own, so the code ends in `GET {input}`. Setting what the
 * request is from its row and its menu (mouse and ⇧F10), the mark beside it, the file in the project, the other
 * way to the same sender left alone, and removing it again. Then an assistant (the fake one) asked about the
 * requests left: the list, its proposals with their quoted lines, ticking, accepting, and the mark on the row.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/connectors.ts [outDir]   (KEEP=1 leaves server and folder)
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { chromium, type Locator, type Page } from "playwright-core";
import { CONNECTOR_FILES } from "../test/connectorFixture.ts";
import { fixtureLogin, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5636);
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";
const url = `http://localhost:${port}/`;
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-connectors-e2e-")));
const web = join(tmp, "shop-front");
for (const [path, text] of Object.entries(CONNECTOR_FILES)) {
  mkdirSync(dirname(join(web, path)), { recursive: true });
  writeFileSync(join(web, path), text);
}
for (const a of [["init", "-b", "main"], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-m", "start"]]) execFileSync("git", a, { cwd: web, stdio: "ignore" });
const snapshots = join(tmp, "snapshots");
mkdirSync(snapshots, { recursive: true });
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), web, "--no-types", "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });
const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env: { ...process.env, PERVIDERE_SNAPSHOTS: snapshots, PERVIDERE_FAKE_AGENT: "1" }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
process.on("exit", () => {
  if (keep) return console.log(`(KEEP=1: server pid ${server.pid} on ${url}, folder ${tmp})`);
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(tmp, { recursive: true, force: true });
});
await signIn(server, web);

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page: Page = await browser.newPage({ viewport: { width: 1500, height: 900 }, deviceScaleFactor: outDir ? 2 : 1, httpCredentials: fixtureLogin(url) });
await page.addInitScript(() => localStorage.getItem("pervidere.agentOpen") ?? localStorage.setItem("pervidere.agentOpen", "false"));
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
let failed = 0;
const fail = (msg: string) => {
  failed++;
  console.error(`✖ ${msg}`);
};
const ok = (msg: string) => console.log(`✓ ${msg}`);
const check = (cond: boolean, msg: string, detail?: unknown) => (cond ? ok(msg) : fail(`${msg}${detail === undefined ? "" : ` — got ${JSON.stringify(detail)}`}`));
const menu = page.locator("[role=menu]").last();
const shot = async (name: string) => outDir && (await page.screenshot({ path: join(outDir, `${name}.png`) }));
async function menuOf(target: Locator, how: "mouse" | "keyboard" = "mouse"): Promise<string[]> {
  // a menu still closing: wait for it, since another Escape would close the dialog under it
  if (await menu.isVisible()) await menu.waitFor({ state: "hidden", timeout: 1500 }).catch(async () => (await page.keyboard.press("Escape"), await menu.waitFor({ state: "hidden", timeout: 3000 })));
  if (how === "mouse") await target.click({ button: "right" });
  else {
    await target.focus();
    await page.keyboard.press("Shift+F10");
  }
  await menu.waitFor({ state: "visible", timeout: 3000 });
  await page.waitForFunction(() => document.activeElement?.closest("[role=menu]"), null, { timeout: 3000 });
  return (await menu.locator("[role=menuitem]").allInnerTexts()).map((t) => t.trim().split("\n")[0]!.trim());
}
const has = (got: string[], want: string[]) => want.every((w) => got.some((g) => g.startsWith(w)));
const text = async (l: Locator) => (await l.innerText()).replace(/\s+/g, " ").trim();
const file = join(web, ".pervidere/connectors.json");
const kept = () => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")).connectors as { from: { name: string }; request: { method: string; path: string }; by: string; state: string }[]) : undefined);

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 20000 });
  for (let t = 0, seen = false; t < 60; t++) {
    const phase = await page.evaluate(() => (window as any).__pv.getState().scan?.phase);
    if (phase) seen = true;
    if ((seen && ["typed", "done", "failed", "cancelled"].includes(phase)) || (!seen && t >= 8)) break;
    await page.waitForTimeout(500);
  }
  // the page's file, in the Call tree
  await page.locator('[role=treeitem][data-id^="dir:src"]').first().click();
  await page.locator('[role=treeitem][data-id^="dir:src/pages"]').first().click();
  await page.locator('[role=treeitem][data-id="src/pages/booking.tsx"]').first().dblclick();
  await page.evaluate(() => (window as any).__pv.getState().setFileView("calls"));
  await page.locator(".pv-calls").first().waitFor({ timeout: 8000 });
  await page.getByRole("button", { name: "Expand all" }).first().click();
  const untold = page.locator('[data-request="GET {input}"]');
  await untold.first().waitFor({ timeout: 5000 });
  check((await untold.count()) === 2, "the code alone leaves two requests untold", await untold.count());
  check(/doesn't tell which request/.test(await text(untold.first())), "the row says the code doesn't tell which request it is", await text(untold.first()));
  check(!existsSync(file), "nothing is written into the project before something is set");
  await shot("connectors-untold");
  // all of them at once: in the call tree's bar, and on an untold request's own menu
  const allButton = page.locator('[data-connect-all="connect"]').first();
  await allButton.waitFor({ timeout: 8000 });
  await shot("connect-all-bar");
  check(/Connect \d+ requests?…/.test(await text(allButton)), "CONN-12 the call tree's bar offers to connect the project's untold requests", await text(allButton));
  await allButton.click();
  await page.getByRole("dialog").locator('[data-connect="ask"]').waitFor({ timeout: 5000 });
  check((await page.getByRole("dialog").locator("[data-connect-work]").count()) >= 1, "it opens the dialog with the requests it will ask about");
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden", timeout: 5000 });

  // its menu, from the keyboard
  const before = await menuOf(untold.first(), "keyboard");
  check(has(before, ["Open the call", "Set what this request is…", "Say which backend answers it…", "Copy", "Ask Claude"]), "CONN-5 the menu of an untold request (⇧F10)", before);
  await menu.getByRole("menuitem", { name: /Set what this request is/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("[data-connector-form]").waitFor();
  const from = dialog.getByRole("combobox", { name: "For calls made from" });
  check(/getBooking/.test(await text(from)), "it hangs on the function only one place calls, not on the shared ones", await text(from));
  const set = dialog.locator("[data-connector-save]");
  check(await set.isDisabled(), "without an address there's nothing to set");
  // inside the dialog, a right-click opens the dialog's menu, not the tree's behind it
  const inDialog = await menuOf(dialog.locator("[data-connector-form]"));
  check(has(inDialog, ["Copy"]) && !inDialog.some((x) => x.startsWith("Open the call")), "the dialog has its own menu", inDialog);
  await page.keyboard.press("Escape");
  await dialog.locator("[data-connector-path]").fill("/bookings/{id}");
  await shot("connectors-dialog");
  await set.click();
  await dialog.waitFor({ state: "hidden", timeout: 5000 });

  const told = page.locator('[data-request="GET /bookings/{id}"]').first();
  await told.waitFor({ timeout: 5000 });
  check((await told.getAttribute("data-connector")) === "confirmed" && /set by hand/.test(await text(told.locator("[data-told]"))), "CONN-3 the request shows as set by hand", await text(told));
  check((await untold.count()) === 1, "CONN-1 the other way to the same sender stays as the code leaves it", await untold.count());
  check(JSON.stringify(kept()?.map((c) => [c.from.name, c.request.method, c.request.path, c.by, c.state])) === JSON.stringify([["getBooking", "GET", "/bookings/{id}", "hand", "confirmed"]]), "it's kept in .pervidere/connectors.json", kept());
  check(!readFileSync(file, "utf8").includes(tmp), "CFILE-1 no folder of this computer is in the file");
  await shot("connectors-set");

  // the button on the row, for the other one; then change it from its menu
  await untold.first().locator("[data-connector-set]").click();
  await dialog.locator("[data-connector-form]").waitFor();
  check(/cancelBooking/.test(await text(dialog.getByRole("combobox", { name: "For calls made from" }))), "the row's Set it… opens the same dialog, for its own way");
  await dialog.locator("[data-connector-path]").fill("/bookings/{id}/cancel");
  await dialog.getByRole("combobox", { name: "Method" }).selectOption("POST");
  await dialog.locator("[data-connector-save]").click();
  await dialog.waitFor({ state: "hidden", timeout: 5000 });
  const cancel = page.locator('[data-request="POST /bookings/{id}/cancel"]').first();
  await cancel.waitFor({ timeout: 5000 });
  check((await untold.count()) === 0 && kept()?.length === 2, "a second one, with its method", kept());

  const after = await menuOf(cancel);
  check(has(after, ["Open the call", "Change what this request is…", "Say which backend answers it…", "Copy", "Ask Claude", "Remove the connector"]) && after.at(-1) === "Remove the connector", "the menu of a connected request, Remove last (right-click)", after);
  await menu.getByRole("menuitem", { name: "Remove the connector" }).click();
  await untold.first().waitFor({ timeout: 5000 });
  check(kept()?.length === 1 && (await cancel.count()) === 0, "removed: the request is as the code leaves it again", kept());

  // ── an assistant says what the rest are ───────────────────────────────────────────────────────────────
  const askMenu = await menuOf(untold.first());
  check(has(askMenu, ["Ask Claude what this request is…", "Ask Claude about this request"]), "CONN-6 an untold request can be put to the assistant from its menu", askMenu);
  await page.keyboard.press("Escape");
  await untold.first().locator("[data-connector-ask]").click();
  const ask = page.getByRole("dialog");
  await ask.locator('[data-connect="ask"]').waitFor();
  check((await ask.locator("[data-connect-work]").count()) === 1 && /sent by send/.test(await text(ask.locator("[data-connect-work]").first())), "the dialog lists the request it will ask about", await text(ask));
  const workMenu = await menuOf(ask.locator("[data-connect-work]").first());
  check(has(workMenu, ["Open where it's sent", "Copy"]), "a listed request has its menu", workMenu);
  await page.keyboard.press("Escape");
  await shot("connect-ask");
  await ask.locator("[data-connect-start]").click();
  await ask.locator('[data-connect="ready"]').waitFor({ timeout: 15000 });
  const proposal = ask.locator("[data-proposal]");
  check((await proposal.count()) === 1 && /GET \/cancelBooking\/\{id\}/.test(await text(proposal.first())) && /bookings\.ts:\d+/.test(await text(proposal.first())), "CONN-7 its proposal is shown with the line it quotes, before anything is kept", await text(proposal.first()));
  check(kept()?.length === 1, "CONN-7 nothing is written while it's only proposed", kept());
  const propMenu = await menuOf(proposal.first(), "keyboard");
  check(has(propMenu, ["Open the quoted line", "Leave this one out", "Copy"]), "a proposal's menu (⇧F10)", propMenu);
  await menu.getByRole("menuitem", { name: "Leave this one out" }).click();
  // (a menu's action runs once the menu has closed)
  await menu.waitFor({ state: "hidden" });
  check(await ask.locator("[data-connect-accept]:disabled").waitFor({ timeout: 3000 }).then(() => true, () => false), "with none ticked there's nothing to accept");
  const dlgMenu = await menuOf(ask.locator("[data-connect-accept]").locator("xpath=.."));
  check(has(dlgMenu, ["Accept", "Close", "Discard all"]) && dlgMenu.at(-1) === "Discard all", "the dialog's own menu, Discard last", dlgMenu);
  await page.keyboard.press("Escape");
  await proposal.first().getByRole("checkbox").check({ force: true });
  await shot("connect-review");
  await ask.locator("[data-connect-accept]").click();
  await ask.waitFor({ state: "hidden", timeout: 5000 });
  const byAi = page.locator('[data-request="GET /cancelBooking/{id}"]').first();
  await byAi.waitFor({ timeout: 5000 });
  check(/told by Claude/.test(await text(byAi.locator("[data-told]"))), "CONN-3 accepted, the request says Claude told it", await text(byAi));
  check(JSON.stringify(kept()?.map((c) => [c.from.name, c.by, c.state])) === JSON.stringify([["getBooking", "hand", "confirmed"], ["cancelBooking", "claude", "confirmed"]]), "it's in the file beside the one set by hand", kept());
  const why = await menuOf(byAi);
  check(has(why, ["Change what this request is…", "Show why", "Remove the connector"]), "a told request shows why from its menu", why);
  await page.keyboard.press("Escape");
  await shot("connect-done");

  // ── the code changes under them ───────────────────────────────────────────────────────────────────────
  const src = (f: string) => join(web, f);
  writeFileSync(src("src/api/bookings.ts"), `${readFileSync(src("src/api/bookings.ts"), "utf8").replace("getBooking(id: string) {", "getBooking(id: string) { console.log('asked');")}\nexport async function listBookings() { return call('listBookings'); }\n`);
  writeFileSync(src("src/pages/booking.tsx"), `${readFileSync(src("src/pages/booking.tsx"), "utf8")}\nexport async function List() { await listBookings(); return <div />; }\n`.replace("import { getBooking, cancelBooking }", "import { getBooking, cancelBooking, listBookings }"));
  const outdated = page.locator('[data-request="GET /bookings/{id}"][data-connector="outdated"]').first();
  await outdated.waitFor({ timeout: 30000 });
  check(/set by hand · check it/.test(await text(outdated.locator("[data-told]"))), "CONN-9 its function changed: the connector says to check it, and still tells the request", await text(outdated));
  const notice = page.getByText(/new request ends in a shared client/);
  await notice.waitFor({ timeout: 10000 });
  ok("CONN-11 read again: the new untold request is counted and offered");
  check((await page.locator('[data-connect]').count()) === 0, "CONN-11 nothing is asked by itself");
  await shot("connectors-outdated");
  await page.getByRole("button", { name: "Connect it…" }).click();
  await ask.locator('[data-connect="ask"]').waitFor();
  check(/New since the project was read last/.test(await text(ask)) && (await ask.locator("[data-connect-work]").count()) === 1, "the offer opens the dialog for the new one only", await text(ask));
  await ask.getByRole("button", { name: "Cancel" }).click();
  await ask.waitFor({ state: "hidden" });
  const stale = await menuOf(outdated);
  check(has(stale, ["Change what this request is…", "It's still right", "Ask Claude to check it again…", "Remove the connector"]), "CONN-9 its menu: still right, or asked again", stale);
  await menu.getByRole("menuitem", { name: "It's still right" }).click();
  await page.locator('[data-request="GET /bookings/{id}"][data-connector="confirmed"]').first().waitFor({ timeout: 5000 });
  ok("said to be still right, it isn't marked any more");
  // cancelBooking goes: its connector is listed in Backends, to remove
  writeFileSync(src("src/api/bookings.ts"), readFileSync(src("src/api/bookings.ts"), "utf8").split("\n").filter((l) => !l.includes("cancelBooking")).join("\n"));
  writeFileSync(src("src/pages/booking.tsx"), readFileSync(src("src/pages/booking.tsx"), "utf8").split("\n").filter((l) => !l.includes("function Cancel")).join("\n").replace("getBooking, cancelBooking, listBookings", "getBooking, listBookings"));
  await page.locator('[data-request="GET /cancelBooking/{id}"]').first().waitFor({ state: "detached", timeout: 30000 });
  await page.keyboard.press("ControlOrMeta+Shift+P");
  await page.keyboard.type("Backends in Other");
  await page.keyboard.press("Enter");
  const backendsDialog = page.getByRole("dialog");
  const issue = backendsDialog.locator("[data-connector-issue]");
  await issue.first().waitFor({ timeout: 8000 });
  check((await issue.count()) === 1 && (await issue.first().getAttribute("data-connector-issue")) === "gone" && /cancelBooking: its function isn't in the code any more/.test(await text(issue.first())), "CONN-10 a connector whose function is gone is listed in Backends", await text(issue.first()));
  check(/1 request/.test(await text(backendsDialog.locator("[data-connect-offer]"))), "CONN-6 Backends offers to connect the request that's left", await text(backendsDialog.locator("[data-connect-offer]")));
  await shot("connectors-backends");
  const issueMenu = await menuOf(issue.first(), "keyboard");
  check(has(issueMenu, ["Copy", "Remove the connector"]) && issueMenu.at(-1) === "Remove the connector", "its menu, Remove last (⇧F10)", issueMenu);
  await menu.getByRole("menuitem", { name: "Remove the connector" }).click();
  await issue.first().waitFor({ state: "detached", timeout: 5000 });
  check(kept()?.length === 1 && kept()![0]!.from.name === "getBooking", "removed from the file", kept());

  // ── all at once, from where requests are; kept while another file or project is open, and over a restart ──
  await page.keyboard.press("Escape");
  await backendsDialog.waitFor({ state: "hidden", timeout: 5000 });
  await page.keyboard.press("ControlOrMeta+Shift+P");
  await page.keyboard.type("Connect 1 Request");
  await page.keyboard.press("Enter");
  const all = page.getByRole("dialog");
  await all.locator('[data-connect="ask"]').waitFor({ timeout: 5000 });
  ok("CONN-12 the command list offers to connect the project's untold requests");
  await all.locator("[data-connect-start]").click();
  await all.locator('[data-connect="ready"]').waitFor({ timeout: 15000 });
  const n = await all.locator("[data-proposal]").count();
  check(n >= 1, "the fake assistant proposes", n);
  await page.keyboard.press("Escape");
  await all.waitFor({ state: "hidden", timeout: 5000 });
  // another file opened: the proposals still wait, and the command list says so
  await page.locator('[role=treeitem][data-id^="dir:src/api"]').first().click();
  await page.locator('[role=treeitem][data-id="src/api/send.ts"]').first().dblclick();
  const offered = async () => {
    await page.keyboard.press("ControlOrMeta+Shift+P");
    await page.keyboard.type("Proposal");
    const row = page.getByRole("option", { name: /Review .*Proposals? for Requests/ }).first();
    const there = await row.waitFor({ timeout: 4000 }).then(() => true, () => false);
    await page.keyboard.press("Escape");
    return there;
  };
  check(await offered(), "CONN-12 after another file was opened, the proposals are offered for review");
  // the window opened anew (as after the app was closed, or another project was open): the proposals are found again
  await page.reload();
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 20000 });
  await page.getByText(/waits? for your review/).first().waitFor({ timeout: 15000 });
  ok("CONN-12 opened again, the project says its proposals wait for a review");
  check(await offered(), "and the command list offers the review");
  await page.keyboard.press("ControlOrMeta+Shift+P");
  await page.keyboard.type("Backends in Other");
  await page.keyboard.press("Enter");
  const offer = page.getByRole("dialog").locator('[data-connect-offer="review"]');
  await offer.waitFor({ timeout: 8000 });
  await shot("connectors-review-offer");
  await offer.getByRole("button").click();
  await page.getByRole("dialog").locator('[data-connect="ready"]').waitFor({ timeout: 8000 });
  check((await page.getByRole("dialog").locator("[data-proposal]").count()) === n, "CFILE-10 the same proposals are there to review", n);
  await page.getByRole("dialog").locator("[data-connect-accept]").click();
  await page.getByRole("dialog").waitFor({ state: "hidden", timeout: 5000 });
  check((kept()?.length ?? 0) === 1 + n, "accepted, they're in the project's file", kept());
  check(errors.length === 0, "no page errors", errors);
} catch (e) {
  fail(`stopped: ${(e as Error).message}`);
  await shot("connectors-failed");
} finally {
  await browser.close();
}
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
