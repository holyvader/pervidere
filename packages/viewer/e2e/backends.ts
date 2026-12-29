/**
 * A request that goes on into another repository, end to end, in Chromium against the Vite dev server (PORT,
 * default 5634): a small React app and an Express + Prisma server, each its own git repository. Adding the
 * backend in the dialog, a request unfolding down to the database, its code read-only, the Endpoints section,
 * a request several endpoints could answer, right-clicks (mouse and ⇧F10).
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/backends.ts [outDir]   (KEEP=1 leaves server and folder)
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { chromium, type Locator, type Page } from "playwright-core";
import { API, BILLING, SEARCH, WEB } from "./backendsFixture.ts";
import { fixtureLogin, signIn, trustProject } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5634);
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";
const url = `http://localhost:${port}/`;
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-backends-e2e-")));
const put = (name: string, files: Record<string, string>, remote: string) => {
  const dir = join(tmp, name);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  for (const a of [["init", "-b", "main"], ["remote", "add", "origin", remote], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-m", "start"]]) execFileSync("git", a, { cwd: dir, stdio: "ignore" });
  return dir;
};
const web = put("shop-web", WEB, "git@github.com:acme/shop-web.git");
const api = put("shop-api", API, "https://github.com/acme/shop-api.git");
const billing = put("billing-api", BILLING, "git@github.com:acme/billing-api.git");
put("search", SEARCH, "git@github.com:acme/search.git");
const snapshots = join(tmp, "snapshots");
mkdirSync(snapshots, { recursive: true });
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), web, "--no-types", "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });
const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env: { ...process.env, PERVIDERE_SNAPSHOTS: snapshots }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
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
const page: Page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 2, httpCredentials: fixtureLogin(url) });
// the Details in front: the assistant is on the right by default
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

/** The open menu's entries (their text), after a right-click or ⇧F10 on `target`. */
async function menuOf(target: Locator, how: "mouse" | "keyboard" = "mouse"): Promise<string[]> {
  if (await menu.isVisible()) await page.keyboard.press("Escape");
  if (how === "mouse") await target.click({ button: "right" });
  else {
    await target.focus();
    await page.keyboard.press("Shift+F10");
  }
  await menu.waitFor({ state: "visible", timeout: 3000 });
  // (it takes the keyboard a moment later: an Escape before that closes what is under it)
  await page.waitForFunction(() => document.activeElement?.closest("[role=menu]"), null, { timeout: 3000 });
  return (await menu.locator("[role=menuitem]").allInnerTexts()).map((t) => t.trim().split("\n")[0]!.trim());
}

const has = (got: string[], want: string[]) => want.every((w) => got.some((g) => g.startsWith(w)));

const text = async (l: Locator) => (await l.innerText()).replace(/\s+/g, " ").trim();
const typesNothing = async (l: Locator) => {
  const was = await l.innerText();
  await l.press("x");
  return (await l.innerText()) === was;
};
const reads: string[] = [];
page.on("request", (r) => r.url().endsWith("/api/backends/read") && reads.push(r.url()));

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 20000 });
  for (let t = 0, seen = false; t < 60; t++) {
    const phase = await page.evaluate(() => (window as any).__pv.getState().scan?.phase);
    if (phase) seen = true;
    if ((seen && ["typed", "done", "failed", "cancelled"].includes(phase)) || (!seen && t >= 8)) break;
    await page.waitForTimeout(500);
  }
  // the component's file, in the Call tree
  await page.locator('[role=treeitem][data-id^="dir:src"]').first().click();
  await page.locator('[role=treeitem][data-id="src/Article.tsx"]').first().dblclick();
  await page.evaluate(() => (window as any).__pv.getState().setFileView("calls"));
  await page.locator(".pv-calls").first().waitFor({ timeout: 8000 });
  await page.getByRole("button", { name: "Expand all" }).first().click();
  const row = (r: string) => page.locator(`[data-request="${r}"]`).first();
  const get = row("GET {API_URL}/articles/{slug}");
  await get.waitFor({ timeout: 5000 });
  check(/API, ends here/.test(await text(get)), "BACK-5 without a backend the request ends the tree", await text(get));
  await shot("backends-none");
  const before = await menuOf(get, "keyboard");
  check(has(before, ["Open the call", "Say which backend answers it…", "Copy", "Ask Claude"]), "a request's menu (⇧F10)", before);
  await menu.getByRole("menuitem", { name: /Say which backend/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("[data-backend-form]").waitFor();
  const answers = dialog.locator("[data-backend-answers]");
  check((await text(answers)) === "Gets the requests to {API_URL}", "the form starts with what the request's address starts with", await text(answers));
  const chooser = dialog.locator("[data-clone-chooser]");
  /** Goes into a folder of the chooser and uses it. */
  const chooseFolder = async (name: string) => {
    await chooser.getByRole("button", { name: new RegExp(`^${name}`) }).click();
    await chooser.getByText(new RegExp(`/${name}$`)).first().waitFor();
    await dialog.getByRole("button", { name: "Use this folder" }).click();
    await chooser.waitFor({ state: "hidden" });
  };
  const gitField = dialog.getByLabel("Repository", { exact: false }).first();
  const nameField = dialog.getByLabel("Name", { exact: false }).first();
  const add = dialog.getByRole("button", { name: "Add", exact: true });
  check(await add.isDisabled(), "nothing chosen: there's nothing to add");
  await gitField.fill("https://me:secret@github.com/acme/shop-api.git");
  check((await nameField.inputValue()) === "shop-api", "the name comes from the address");
  await add.click();
  await dialog.getByText(/sign-in in it/).waitFor({ timeout: 5000 });
  ok("BFILE-2 an address with a password is refused");
  await gitField.fill("git@github.com:acme/shop-api.git");
  await chooseFolder("shop-web");
  await add.click();
  await dialog.getByText(/another repository/).waitFor({ timeout: 5000 });
  ok("BFILE-5 a folder of another repository is refused");
  // from the start: the folder alone
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await menuOf(get);
  await menu.getByRole("menuitem", { name: /Say which backend/ }).click();
  await chooser.getByRole("button", { name: /^shop-api/ }).waitFor();
  await shot("backends-form");
  await chooseFolder("shop-api");
  await page.waitForFunction(() => [...document.querySelectorAll<HTMLInputElement>("[data-backend-form] input")].some((x) => x.value === "shop-api"));
  check((await gitField.inputValue()) === "https://github.com/acme/shop-api.git" && (await add.isEnabled()), "BACK-10 the folder is enough: its repository and name are filled in", await gitField.inputValue());
  await shot("backends-filled");
  await add.click();
  await dialog.waitFor({ state: "hidden" });
  await get.getByText("→ shop-api").waitFor({ timeout: 5000 });
  ok("added from a request, the dialog closes and the request goes there");
  await page.evaluate((root) => import("/src/lib/backends.ts" as string).then((m) => m.openBackends(root)), web);
  const line = dialog.locator('[data-backend-row="shop-api"]');
  await line.getByText(/on main/).waitFor({ timeout: 5000 });
  ok("the backend's row says where its copy is and its branch");
  const rowMenu = await menuOf(line, "keyboard");
  check(has(rowMenu, ["Open as a project", "Change…", "Use another folder…", "Forget its folder", "Copy", "Ask Claude", "Remove from this project…"]), "its menu (⇧F10)", rowMenu);
  await page.keyboard.press("Escape");
  await shot("backends-dialog");
  const kept = readFileSync(join(web, ".pervidere/backends.json"), "utf8");
  check(kept.includes("https://github.com/acme/shop-api.git") && !kept.includes(tmp), "BFILE-1 the file has the repository, not the folder", kept);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await get.getByText("→ shop-api").waitFor({ timeout: 5000 });
  check(reads.length === 0, "BACK-3 nothing is read of the backend yet", reads.length);
  await get.click();
  const endpoint = page.locator('[data-endpoint="GET /articles/:slug"]').first();
  await endpoint.waitFor({ timeout: 15000 });
  check(reads.length === 1 && /shop-api · main · server\.js/.test(await text(endpoint)), "the endpoint, with the repository and its branch", await text(endpoint));
  const query = page.locator(".pv-calls__row", { hasText: "findUnique" }).first();
  check(/article ?\. ?findUnique ?\(\) ?; ?\/\/ reads .*title.* where slug/.test(await text(query)), "down to the fields of the database", await text(query));
  await shot("backends-open");
  const inMenu = await menuOf(endpoint, "keyboard");
  check(has(inMenu, ["Open its code, read-only", "Open shop-api as a project", "Copy", "Ask Claude"]), "the endpoint's menu (⇧F10)", inMenu);
  await page.keyboard.press("Escape");
  const dbMenu = await menuOf(query);
  check(has(dbMenu, ["Open the call, read-only", "Copy what it does"]), "its database call's menu", dbMenu);
  await page.keyboard.press("Escape");
  await query.click();
  const asks = page.getByRole("dialog").filter({ has: page.locator("[data-trust]") });
  await asks.getByRole("button", { name: "Stay in Restricted mode" }).click();
  await asks.waitFor({ state: "hidden" });
  ok("IDE-71 a backend's code opening asks for trust once, and opens without it");
  // (each repository's code asks once)
  const answered = async (ms = 2000) => {
    if (await asks.waitFor({ timeout: ms }).then(() => true, () => false)) await asks.getByRole("button", { name: "Stay in Restricted mode" }).click();
    await asks.waitFor({ state: "hidden" });
  };
  const code = page.locator("[data-backend-code]");
  await code.locator(".cm-activeLine", { hasText: "findUnique" }).waitFor({ timeout: 8000 });
  await answered();
  check((await dialog.innerText()).includes("shop-web › shop-api · on main") && (await typesNothing(code.locator(".cm-content"))), "BACK-4 the code opens in the window at the call, read-only, with the repository's name");
  const codeMenu = await menuOf(code.locator(".cm-activeLine").first());
  check(has(codeMenu, ["Open shop-api as a project", "Copy the path", "Ask Claude"]), "the code's menu", codeMenu);
  await page.keyboard.press("Escape");
  await shot("backends-code");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  // on into the next repository: shop-api's own list, kept in shop-api
  const onward = page.locator('[data-request="GET {BILLING}/prices/{slug}"]').first();
  const onMenu = await menuOf(onward, "keyboard");
  check(has(onMenu, ["Open the call", "Say which backend answers it…"]), "BACK-6 a backend's own request asks which one answers it", onMenu);
  await menu.getByRole("menuitem", { name: /Say which backend/ }).click();
  await dialog.locator("[data-backend-form]").waitFor();
  check(/Add a backend of shop-api/.test(await dialog.innerText()) && (await text(answers)) === "Gets the requests to {BILLING}", "the form is shop-api's");
  await chooseFolder("billing-api");
  await add.click();
  await dialog.waitFor({ state: "hidden" });
  check(readFileSync(join(api, ".pervidere/backends.json"), "utf8").includes("billing-api.git"), "it's kept in shop-api's repository");
  await onward.click();
  const price = page.locator('[data-endpoint="GET /prices/:slug"]').first();
  await price.waitFor({ timeout: 15000 });
  check(/shop-web › shop-api › billing-api · main/.test(await text(price)), "BACK-6 the way there, by name", await text(price));
  const back = page.locator('[data-request="GET {SHOP}/articles/{req.params.slug}"]').first();
  await back.getByText("→ shop-api").waitFor({ timeout: 5000 });
  await back.click();
  await page.getByText(/go round in a circle/).waitFor({ timeout: 8000 });
  ok("BACK-7 back at the first endpoint: it stops and says so");
  await shot("backends-chain");
  await page.locator(".pv-calls__row", { hasText: "price.findUnique" }).first().click();
  await code.locator(".cm-activeLine", { hasText: "findUnique" }).waitFor({ timeout: 8000 });
  await answered();
  const crumb = dialog.getByRole("button", { name: "shop-api", exact: true });
  const crumbMenu = await menuOf(crumb, "keyboard");
  check(has(crumbMenu, ["Go to its endpoint", "Open shop-api as a project", "Copy its name"]), "a repository in the trail: its menu", crumbMenu);
  await page.keyboard.press("Escape");
  await shot("backends-trail");
  await crumb.click();
  await page.locator('[data-backend-code="src/server.js"] .cm-activeLine', { hasText: "/articles/:slug" }).waitFor({ timeout: 8000 });
  await answered();
  ok("the trail goes back to shop-api's endpoint");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  // several endpoints could answer
  const some = row("GET {API_URL}/orders/{id}");
  await some.click();
  const pick = page.locator(".pv-backend__act", { hasText: "GET /v2/orders/:id" }).first();
  await pick.waitFor({ timeout: 8000 });
  check(/can't be told/.test(await text(page.locator(".pv-backend__says", { has: pick }).first())), "BACK-2 several could answer: all are shown, none is chosen");
  await shot("backends-several");
  await pick.click();
  await page.locator('[data-endpoint="GET /v2/orders/:id"]').first().waitFor({ timeout: 8000 });
  check(readFileSync(join(web, ".pervidere/backends.json"), "utf8").includes('"GET /v2/orders/:id"'), "the pick is kept in the project's file");
  // a server in Python: from its OpenAPI file
  const similar = row("GET {SEARCH}/similar/{slug}");
  await similar.click({ button: "right" });
  await menu.getByRole("menuitem", { name: /Say which backend/ }).click();
  const existing = dialog.locator('[data-backend-row="shop-api"]');
  await existing.getByRole("button", { name: "Use this one: shop-api" }).waitFor({ timeout: 5000 });
  // (the menu that opened the dialog is gone: an Escape for it would close the dialog)
  await menu.waitFor({ state: "hidden" });
  check(/Which backend answers this request\?/.test(await dialog.innerText()) && !(await dialog.locator("[data-backend-form]").isVisible()), "BACK-9 the backends already added come first");
  const useMenu = await menuOf(existing, "keyboard");
  check(has(useMenu, ["This one answers the request", "Change…"]), "a backend to pick: its menu (⇧F10)", useMenu);
  await page.keyboard.press("Escape");
  await shot("backends-existing");
  await dialog.getByRole("button", { name: "Add another backend" }).click();
  await chooseFolder("search");
  await dialog.getByRole("button", { name: "More options" }).click();
  check((await dialog.getByLabel("Only requests to").inputValue()) === "{SEARCH}", "what it answers is under More options");
  await shot("backends-more");
  await add.click();
  await dialog.waitFor({ state: "hidden" });
  await similar.getByText("→ search").waitFor({ timeout: 5000 });
  await similar.click();
  const author = page.locator('[data-field="author"]').first();
  await author.waitFor({ timeout: 15000 });
  check(/openapi\.yaml/.test(await text(page.locator('[data-endpoint="GET /similar/:slug"]').first())) && /score ?: number/.test(await text(page.locator('[data-field="score"]').first())), "a server in Python: its endpoint and the fields it answers with, from OpenAPI", await text(page.locator('[data-field="score"]').first()));
  await author.click();
  await page.locator('[data-field="name"]').first().waitFor({ timeout: 3000 });
  const fieldMenu = await menuOf(author, "keyboard");
  check(has(fieldMenu, ["Hide its fields", "Copy with its fields", "Ask Claude"]), "a field's menu (⇧F10)", fieldMenu);
  await page.keyboard.press("Escape");
  await shot("backends-openapi");
  await page.locator('[data-endpoint="GET /similar/:slug"]').first().click();
  await page.locator('[data-backend-code="docs/openapi.yaml"] .cm-activeLine', { hasText: "get:" }).waitFor({ timeout: 8000 });
  await answered();
  ok("the OpenAPI file opens at the endpoint");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  // the page's Endpoints section
  const section = page.getByRole("region", { name: "Endpoints" });
  const route = page.locator('[data-xsection="routes"] [role=treeitem]', { hasText: ":slug" }).last();
  if (!(await route.isVisible())) for (const c of await page.locator('[data-xsection="routes"] .pv-tree__chev').all()) await c.click({ timeout: 1000 }).catch(() => {});
  if (await route.isVisible().catch(() => false)) {
    await route.click();
    await page.locator(".pv-route-reqs", { hasText: "backend request" }).first().click();
    await section.waitFor({ timeout: 8000 });
    const ep = section.locator('[aria-label="GET {API_URL}/articles/{slug}"]').first();
    check(/→ shop-api/.test(await text(ep)), "Endpoints: the repository's name on the request", await text(ep));
    await ep.click();
    const table = section.locator(".pv-backend__table").first();
    await table.waitFor({ timeout: 8000 });
    check(/^Article reads/.test(await text(table)), "Endpoints: the tables it reads there", await text(table));
    const asks = section.locator('[data-onward="GET {BILLING}/prices/{slug}"]').first();
    await asks.click();
    await section.locator(".pv-backend__table", { hasText: "Price" }).waitFor({ timeout: 8000 });
    ok("Endpoints: on into the next repository, down to its table");
    await shot("backends-endpoints");
  } else fail("the page's route isn't listed");
  // the other side: shop-api opened as a project says who asks its endpoints
  await page.evaluate((dir) => import("/src/lib/projects.ts" as string).then((m) => m.read(dir, {})), api);
  await page.waitForFunction((dir) => (window as any).__pv.getState().snapshot?.rootDir === dir, api, { timeout: 30000 });
  await answered(10000); // as a project it asks again, once it's been looked through
  await page.waitForTimeout(1500);
  // another project's backend, added with one click; then one that is in no repository
  mkdirSync(join(tmp, "local-api"), { recursive: true });
  await page.evaluate((root) => import("/src/lib/backends.ts" as string).then((m) => m.openBackends(root)), api);
  const theirs = dialog.locator('[data-backend-elsewhere="search"]');
  await theirs.waitFor({ timeout: 5000 });
  check((await dialog.locator("[data-backend-elsewhere]").count()) === 1, "BFILE-8 only what this repository doesn't have, and never itself");
  const theirMenu = await menuOf(theirs, "keyboard");
  check(has(theirMenu, ["Open as a project", "Add it to this project", "Copy", "Ask Claude"]), "another project's backend: its menu (⇧F10)", theirMenu);
  await page.keyboard.press("Escape");
  await shot("backends-elsewhere");
  await theirs.getByRole("button", { name: "Add: search" }).click();
  await dialog.locator('[data-backend-row="search"]').getByText("every other address").waitFor({ timeout: 5000 });
  await dialog.getByRole("button", { name: "Add a backend" }).click();
  await chooseFolder("local-api");
  await dialog.getByText(/no repository address others could use/).waitFor({ timeout: 5000 });
  check((await gitField.inputValue()) === "" && (await add.isDisabled()) && /search already takes every other request/.test(await text(answers)), "a second one is asked which requests go to it", await text(answers));
  await dialog.getByLabel("Only requests to").click();
  await page.keyboard.type("{LOCAL}");
  check((await dialog.getByLabel("Only requests to").inputValue()) === "{LOCAL}", "the field stays while it's typed in");
  await shot("backends-second");
  await add.click();
  await dialog.locator('[data-backend-row="local-api"]').getByText(join(tmp, "local-api")).waitFor({ timeout: 5000 });
  check(!readFileSync(join(api, ".pervidere/backends.json"), "utf8").includes(tmp), "BFILE-7 a folder in no repository works, and isn't written into the file");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  const served = page.locator('[data-xsection="routes"] [role=treeitem]', { hasText: "/articles/:slug" }).first();
  for (const c of await page.locator('[data-xsection="routes"] .pv-tree__chev').all()) await c.click({ timeout: 1000 }).catch(() => {});
  const inTree = page.locator('[data-xsection="routes"] [role=treeitem][data-id*="articles"]').last();
  await ((await served.isVisible()) ? served : inTree).click();
  await page.evaluate(() => (window as any).__pv.getState().setFileView("calls"));
  await page.locator('[role=option][data-route*="/articles/:slug"]').first().click();
  const asked = page.getByRole("region", { name: "Asked from other repositories" });
  await asked.waitFor({ timeout: 10000 });
  check(/shop-web/.test(await text(asked)), "BACK-8 the projects that name this repository", await text(asked));
  const askedMenu = await menuOf(asked.locator(".pv-endpoints__head"), "keyboard");
  check(has(askedMenu, ["Show who asks", "Copy the projects' names"]), "its menu (⇧F10)", askedMenu);
  await page.keyboard.press("Escape");
  await asked.locator(".pv-endpoints__head").click();
  const asker = asked.locator('[data-asks="/article/:slug"]').first();
  await asker.waitFor({ timeout: 15000 });
  await shot("backends-asked");
  const askerMenu = await menuOf(asker);
  check(has(askerMenu, ["Open its code, read-only", "Open shop-web as a project", "Copy who asks", "Ask Claude"]), "a page that asks it: its menu", askerMenu);
  await page.keyboard.press("Escape");
  await asker.click();
  await page.locator('[data-backend-code="src/Article.tsx"] .cm-activeLine', { hasText: "/articles/" }).waitFor({ timeout: 8000 });
  await answered();
  ok("the page's code opens at the request, read-only");
  await page.keyboard.press("Escape");
  await trustProject(url, api);
  // comparing: the endpoints the changes reach
  writeFileSync(join(api, "src/articles.js"), readFileSync(join(api, "src/articles.js"), "utf8").replace("body: true", "body: true, id: true"));
  await page.evaluate((dir) => import("/src/lib/projects.ts" as string).then((m) => m.read(dir, { diff: { worktree: true, base: "main" } })), api);
  const reached = page.getByRole("region", { name: "Endpoints these changes reach" });
  await reached.waitFor({ timeout: 30000 });
  await reached.locator(".pv-endpoints__head").click();
  const row1 = reached.locator("[data-changed-endpoint]").first();
  check(/GET \/articles\/:slug/.test(await text(row1)), "Compare: the endpoint the change reaches", await text(row1));
  await row1.click();
  await reached.locator('[data-asks="/article/:slug"]').waitFor({ timeout: 15000 });
  ok("Compare: and who asks it");
  const reachedMenu = await menuOf(row1, "keyboard");
  check(has(reachedMenu, ["Hide who asks it", "Copy the endpoint", "Ask Claude"]), "Compare: an endpoint's menu (⇧F10)", reachedMenu);
  await page.keyboard.press("Escape");
  await shot("backends-compare");
  await reached.locator('[data-asks="/article/:slug"]').click();
  await page.locator('[data-backend-code="src/Article.tsx"] .cm-activeLine').waitFor({ timeout: 8000 });
  await answered();
  await page.keyboard.press("Escape");
  await page.locator("[data-backend-code]").waitFor({ state: "hidden" });
  check(await reached.isVisible(), "Compare: closing the code goes back to the comparison");
} catch (e) {
  fail(String(e));
  await shot("backends-failure");
}
check(errors.length === 0, "no page errors", errors);
await browser.close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
