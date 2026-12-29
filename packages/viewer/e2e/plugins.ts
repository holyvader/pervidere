/**
 * Plugins end to end (spec-v1 F0–F8 with review A1–A22 and design D1–D16), driven by the fixture
 * plugins in packages/fixtures/plugins. It sets everything up itself: a copy of
 * packages/fixtures/next-app in a temp folder with `app/demo.graphql` (imported by a page, so it's
 * an asset in the snapshot) and `app/notes.gql` (imported by nothing, A16), the fixture plugins
 * copied to `<tmp>/plugins` with __ORIGIN__ / __PROBE__ filled in, a scan, and a dev server on PORT
 * (default 5198) with PERVIDERE_PLUGINS_DIR pointing there — stopped at the end (its process group).
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/plugins.ts [outDir]
 * Fails on any console error except the CSP reports the hostile plugin causes on purpose (A19).
 * KEEP=1 leaves the server and the folder for a look afterwards.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { fixtureLogin, sessionFetch, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5198);
const origin = `http://localhost:${port}`;
const url = `${origin}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";
const PROBE = `p${Math.random().toString(36).slice(2, 10)}`;

// ── Setup (F0) ───────────────────────────────────────────────────────────────────────────────────
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-plugins-e2e-")));
const proj = join(tmp, "next-app");
cpSync(join(repo, "packages/fixtures/next-app"), proj, { recursive: true, filter: (src) => !src.includes(".explorer") });
writeFileSync(join(proj, "app/demo.graphql"), `# note\nquery Viewer($id: ID!) {\n  user(id: $id) { name }\n}\n"text"\n`);
writeFileSync(join(proj, "app/notes.gql"), `# not imported anywhere\ntype Note { id: ID! }\n`);
// over the 2 MB the server reads: it opens truncated, so read only (F8.4)
writeFileSync(join(proj, "app/big.json"), `{"hello": [${'"word word word word",\n'.repeat(110_000)}""]}\n`);
const page0 = readFileSync(join(proj, "app/page.tsx"), "utf8");
writeFileSync(join(proj, "app/page.tsx"), `import "./demo.graphql";\n${page0}`);
const pluginsDir = join(tmp, "plugins");
const copyPlugins = (from: string, to: string) => {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    const src = join(from, name);
    const dst = join(to, name);
    if (statSync(src).isDirectory()) copyPlugins(src, dst);
    else writeFileSync(dst, readFileSync(src, "utf8").replaceAll("__ORIGIN__", origin).replaceAll("__PROBE__", PROBE));
  }
};
// fresh at first (the built-in Linear and Jira only); the fixtures are copied in once that is checked
mkdirSync(pluginsDir, { recursive: true });
const snapshots = join(proj, ".explorer", "snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), proj, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
  cwd: repo,
  env: { ...process.env, PERVIDERE_SNAPSHOTS: snapshots, PERVIDERE_PLUGINS_DIR: pluginsDir },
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

let failures = 0;
const fail = (msg: string) => {
  failures++;
  console.error(`✖ ${msg}`);
  process.exitCode = 1;
};
const ok = (msg: string) => console.log(`✓ ${msg}`);
const check = (cond: unknown, msg: string) => (cond ? ok(msg) : fail(msg));

// ── F1: the API, from Bun ────────────────────────────────────────────────────────────────────────
type Info = { id: string; errors: string[]; incompatible?: boolean; integrity: string; hasCode: boolean; builtin?: true; overridesBuiltin?: true };
// built in (the repo's plugins/): a fresh plugins folder lists Linear and Jira, valid, and they can't be removed
const fresh = (await sessionFetch(`${url}api/plugins`).then((r) => r.json())) as { plugins: Info[]; builtinDir?: string };
check(fresh.plugins.map((p) => `${p.id}:${p.builtin}:${p.errors.length}`).join() === "claude:true:0,codex:true:0,gemini:true:0,jira:true:0,linear:true:0", `BI1 a fresh plugins folder lists the built-in ones, valid (${fresh.plugins.map((p) => p.id).join()})`);
check(fresh.builtinDir === join(repo, "plugins"), "BI1 from source, the built-in folder is the repo's plugins/");
const rmBuiltin = await sessionFetch(`${url}api/plugins/remove`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: "linear" }) });
check(rmBuiltin.status === 400 && readdirSync(join(repo, "plugins")).includes("linear"), "BI2 /remove refuses a built-in id (400), its folder stays");
copyPlugins(join(repo, "packages/fixtures/plugins"), pluginsDir);
const listRes = await sessionFetch(`${url}api/plugins`);
const list = (await listRes.json()) as { plugins: Info[] };
const byId = new Map(list.plugins.map((p) => [p.id, p]));
check(list.plugins.filter((p) => !p.builtin).map((p) => p.id).sort().join() === readdirSync(join(repo, "packages/fixtures/plugins")).sort().join(), "F1.1 the user plugins are exactly the fixture folders");
check(list.plugins.filter((p) => p.builtin).map((p) => p.id).join() === "claude,codex,gemini,jira,linear", "BI1 … plus the built-in ones");
check(["aurora-themes", "graphql-lang", "word-count", "hostile"].every((id) => byId.get(id)?.errors.length === 0), "F1.1 the four valid plugins have no errors");
check(listRes.headers.get("cache-control") === "no-store", "F1 the list is not cached");
check(byId.get("broken-json")?.errors.some((e) => e.includes("isn't JSON")), "F1.1 broken-json: isn't JSON");
check(byId.get("too-new")?.incompatible === true, "F1.1 too-new: incompatible");
check(byId.get("mismatch")?.errors.some((e) => e.includes("something-else")) && byId.get("Bad_Name")?.errors.some((e) => e.includes("Bad_Name")), "F1.1 mismatch and Bad_Name: invalid, naming the id");
const escape = byId.get("escape")!;
check(escape.errors.some((e) => e.includes("outside the plugin's folder")) && !JSON.stringify(escape).includes("101a2c"), "F1.2 escape: outside the plugin's folder, no byte of its target");
const code = await sessionFetch(`${url}api/plugins/code?id=word-count`);
const codeBody = (await code.json()) as { code: string; integrity: string };
check(code.ok && codeBody.code.includes("count-words") && codeBody.integrity === byId.get("word-count")!.integrity, "F1.5 /code returns word-count's text and the list's integrity");
check((await sessionFetch(`${url}api/plugins/code?id=aurora-themes`)).status === 404, "F1.5 /code on a declarative plugin: 404");
check((await sessionFetch(`${url}api/plugins/code?id=..%2Fx`)).status === 400, "F1.5 /code with ../x: 400");
for (const [h, v] of [["Origin", "null"], ["Sec-Fetch-Site", "cross-site"]] as const) {
  for (const route of ["api/plugins", "api/plugins/code?id=word-count", `api/fs?path=/&probe=${PROBE}-forged`]) {
    const r = await sessionFetch(`${url}${route}`, { headers: { [h]: v } });
    check(r.status === 403, `F1.6 ${h}: ${v} on /${route.split("?")[0]} → 403`);
  }
}
check((await sessionFetch(`${url}api/code/files?path=${encodeURIComponent(proj)}&ext=.gql`).then((r) => r.json()) as { files: string[] }).files.includes("app/notes.gql"), "A16 /api/code/files lists app/notes.gql");

// ── The browser ──────────────────────────────────────────────────────────────────────────────────
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const context = await browser.newContext({ viewport: { width: 1500, height: 920 }, httpCredentials: fixtureLogin(url) });
const page = await context.newPage();
const errors: string[] = [];
const requests: string[] = [];
const responses: string[] = [];
context.on("request", (r) => requests.push(r.url()));
context.on("response", (r) => responses.push(r.url()));
page.on("pageerror", (e) => errors.push(e.message));
// A19: CSP lines from any frame or worker are expected (the hostile plugin's probes); nothing else
const CSP_TEXT = /Content Security Policy|Content-Security-Policy|violates the following/i;
page.on("console", (m) => {
  if (m.type() === "error" && !CSP_TEXT.test(m.text()) && !/Failed to load resource/.test(m.text())) errors.push(m.text());
});
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));
await page.addInitScript(() => {
  // (it runs in every frame: the plugins' sandboxed frames have no storage)
  try {
    if (!localStorage.getItem("pervidere.scanMerge")) localStorage.setItem("pervidere.scanMerge", "false");
  } catch {
    /* a sandboxed frame */
  }
});

const store = <T,>(read: string) => page.evaluate((r) => new Function("s", `return ${r}`)((window as any).__pv.getState()), read) as Promise<T>;
async function open(p: Page = page) {
  await p.goto(url);
  await p.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 30000 });
  for (let t = 0, seen = false; t < 60; t++) {
    const phase = await store<string | undefined>("s.scan?.phase");
    if (phase) seen = true;
    if ((seen && ["typed", "failed", "cancelled"].includes(phase!)) || (!seen && t >= 6)) break;
    await p.waitForTimeout(500);
  }
}
const until = async (fn: () => Promise<unknown>, ms = 8000) => {
  for (let t = 0; t < ms; t += 200) {
    if (await fn().catch(() => false)) return true;
    await page.waitForTimeout(200);
  }
  return false;
};
const frames = () => page.locator("iframe[data-pv-plugin]").count();
const dialog = () => page.getByRole("dialog", { name: "Settings" });
const row = (name: string) => dialog().getByRole("listitem", { name });
const toggle = (name: string) => row(name).getByRole("switch", { name: `Turn ${name} on` }).or(row(name).getByRole("checkbox", { name: `Turn ${name} on` }));
const theme = () => page.evaluate(() => document.documentElement.getAttribute("data-theme"));
const cssVar = (name: string) => page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);
const notice = () => page.locator(".chakra-alert__title").allInnerTexts();

async function palette(text: string) {
  await page.keyboard.press("Escape");
  await page.locator("body").click({ position: { x: 5, y: 400 } }).catch(() => {});
  await page.keyboard.press("Control+Shift+P");
  const input = page.locator(".pv-codev__palette-input");
  await input.waitFor({ timeout: 5000 });
  await input.fill(`>${text}`);
  return page.locator(".pv-codev__palette-item");
}
async function settings(section: string) {
  if (!(await dialog().isVisible().catch(() => false))) {
    const items = await palette("Manage Plugins");
    await items.filter({ hasText: "Plugins: Manage Plugins" }).first().click();
    await dialog().waitFor({ timeout: 5000 });
  }
  await dialog().getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: section, exact: true }).click();
}
const closeSettings = async () => {
  if (await dialog().isVisible().catch(() => false)) await page.keyboard.press("Escape");
  await dialog().waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
};

await open();
// F0.3 a fresh profile: every plugin off
check((await frames()) === 0, "F0.3 no plugin iframe on a fresh profile");
check(!(await theme())?.startsWith("plugin-"), "F0.3 no plugin theme on a fresh profile");

// F2: the page, through "Plugins: Manage Plugins" (D1)
await settings("Plugins");
await row("Aurora Themes").waitFor({ timeout: 8000 });
check(await dialog().getByRole("list", { name: "Installed plugins" }).isVisible(), "F2.1 the Plugins page lists the plugins");
check((await toggle("Bad_Name").isDisabled()) && (await row("Bad_Name").innerText()).includes("Can't load"), "F2.1 an invalid plugin shows Can't load and a disabled switch");
check((await row("From The Future").innerText()).includes("Needs a newer Pervidere"), "F1.1 too-new reads Incompatible");
for (const name of ["Linear", "Jira"]) {
  check((await row(name).innerText()).includes("Built in") && !(await toggle(name).isChecked()), `BI3 ${name}: listed with a Built in chip, off`);
  check((await row(name).getByRole("button", { name: "Remove" }).count()) === 0, `BI3 ${name}: no Remove button`);
}
await shot("plugins-page");

// F4: themes
await toggle("Aurora Themes").click({ force: true });
check(!(await page.getByRole("dialog", { name: /^Allow/ }).isVisible().catch(() => false)), "F2.2 a declarative plugin turns on with no dialog");
await settings("Appearance");
const group = dialog().getByRole("radiogroup", { name: "Plugins themes" });
check(await until(() => group.isVisible()), "F4.1 a Plugins themes group");
check((await group.getByRole("radio", { name: /Aurora Dark/ }).count()) === 1 && (await group.getByRole("radio", { name: /Aurora Day/ }).count()) === 1, "F4.1 with Aurora Dark and Aurora Day");
await group.getByRole("radio", { name: /Aurora Day/ }).click();
check((await theme()) === "plugin-aurora-themes.aurora-day" && (await page.evaluate(() => document.documentElement.classList.contains("light"))) && (await cssVar("--chakra-colors-syntax-bg")) === "#fdf6e3", "F4.3 Aurora Day (VS Code format): light, code ground #fdf6e3");
await group.getByRole("radio", { name: /Aurora Dark/ }).click();
check((await theme()) === "plugin-aurora-themes.aurora-dark" && (await cssVar("--chakra-colors-panel-bg")) === "#101a2c", "F4.2 Aurora Dark applies: panel.bg #101a2c");
await settings("Editor colours");
await dialog().getByRole("combobox", { name: "Editor default" }).or(dialog().getByLabel("Editor default")).first().click();
check((await page.getByRole("option", { name: "Aurora Dark" }).count()) > 0, "F4.5 the editor-colour selects list the plugin themes");
await page.keyboard.press("Escape");
await closeSettings();
const themeCmd = await palette("Color Theme: Aurora");
check((await themeCmd.filter({ hasText: "Preferences: Color Theme: Aurora Dark" }).count()) === 1, "F4.5 the palette lists Preferences: Color Theme: Aurora Dark");
await page.keyboard.press("Escape");

// F4.4: after a reload, applied before the list arrives
await page.route("**/api/plugins", async (r) => {
  await new Promise((ok) => setTimeout(ok, 2000));
  await r.continue().catch(() => {});
});
await page.goto(url);
await page.locator('[aria-label="Status bar"]').waitFor({ timeout: 20000 });
check((await theme()) === "plugin-aurora-themes.aurora-dark", "F4.4 the plugin theme is applied before /api/plugins answers");
await page.unroute("**/api/plugins");
await open();

// F4.6: off while in use → the default; on → back
await settings("Plugins");
await toggle("Aurora Themes").click({ force: true });
check(await until(async () => !(await theme())?.startsWith("plugin-")), "F4.6 turned off: the default dark theme shows");
await toggle("Aurora Themes").click({ force: true });
check(await until(async () => (await theme()) === "plugin-aurora-themes.aurora-dark"), "F4.6 turned on again: Aurora Dark is back");

// F5: languages
await toggle("GraphQL Language").click({ force: true });
await closeSettings();
const fileTree = page.getByRole("tree").first();
const appFolder = page.locator('[role="treeitem"][aria-level="1"]').filter({ hasText: /^app/ }).first();
if ((await appFolder.getAttribute("aria-expanded").catch(() => null)) === "false") await appFolder.click();
check(await until(async () => (await page.getByRole("treeitem").filter({ hasText: "demo.graphql" }).count()) > 0), "F5.1 / A17 demo.graphql is in the project tree");
const qo = async (q: string) => {
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+P");
  const input = page.locator(".pv-codev__palette-input");
  await input.waitFor({ timeout: 5000 });
  await input.fill(q);
  return page.locator(".pv-codev__palette-item");
};
let items = await qo("demo.graphql");
check((await items.filter({ hasText: "demo.graphql" }).count()) === 1, "F5.1 demo.graphql is in quick open");
items = await qo("notes");
const notes = items.filter({ hasText: "notes.gql" });
check(await until(async () => (await notes.count()) === 1 && (await notes.innerText()).includes("not imported")), "A16 notes.gql (not imported) is in quick open, marked");
await page.keyboard.press("Escape");
void fileTree;
await page.evaluate(() => (window as any).__pv.getState().setViewMode("code"));
// B2: a not-imported file open in a tab is listed once by an empty quick open (no duplicate key)
await page.evaluate(() => (window as any).__pvCode.openCode({ file: "app/notes.gql", line: 1 }));
await until(async () => (await page.locator(".pv-codev__code").first().getAttribute("aria-label")) === "Code of app/notes.gql");
items = await qo("");
const notesRows = items.filter({ hasText: "notes.gql" });
check(await until(async () => (await notesRows.count()) === 1 && (await notesRows.innerText()).includes("not imported")), "B2 an open not-imported file is listed once in quick open, still marked");
await page.keyboard.press("Escape");
await page.evaluate(() => (window as any).__pvCode.openCode({ file: "app/demo.graphql", line: 1 }));
const ground = page.locator(".pv-codev__code").first();
check(await until(async () => (await ground.getAttribute("data-pv-lang")) === "graphql"), "F5.1 the editor's ground has data-pv-lang=graphql");
await until(async () => (await page.locator(".cm-line").first().innerText()).includes("# note"));
const colours = () =>
  page.evaluate(() => {
    const g = document.querySelector(".pv-codev__code")!;
    const probe = (v: string) => {
      const el = document.createElement("span");
      el.style.color = v;
      g.appendChild(el);
      const c = getComputedStyle(el).color;
      el.remove();
      return c;
    };
    const spanOf = (text: string) => [...document.querySelectorAll(".cm-line span")].find((s) => s.textContent === text);
    const col = (text: string) => (spanOf(text) ? getComputedStyle(spanOf(text)!).color : "none");
    return {
      query: col("query"),
      comment: col("# note"),
      string: col('"text"'),
      keyword: probe("var(--pv-ed-keyword, var(--chakra-colors-syntax-keyword))"),
      commentC: probe("var(--pv-ed-comment, var(--chakra-colors-syntax-comment))"),
      stringC: probe("var(--pv-ed-string, var(--pv-ed-literal, var(--chakra-colors-syntax-literal)))"),
    };
  });
let c = await colours();
check(c.query === c.keyword && c.comment === c.commentC && c.string === c.stringC, `F5.2 keyword / comment / string colours (${JSON.stringify(c)})`);
await shot("graphql");
// F5.3: ⌘/ comments a line with "# "; "{" closes
const editorDoc = () => page.evaluate(() => (window as any).__pvEditor.state.doc.toString() as string);
const put = (a: number) => page.evaluate((a) => {
  const v = (window as any).__pvEditor;
  v.dispatch({ selection: { anchor: a } });
  v.focus();
}, a);
const before = await editorDoc();
const line2 = before.indexOf("query");
await put(line2);
await page.keyboard.press("Control+/");
check((await editorDoc()).includes("# query Viewer"), "F5.3 toggle comment adds # ");
await page.keyboard.press("Control+/");
await put((await editorDoc()).length);
await page.keyboard.type("{");
check((await editorDoc()).endsWith("{}"), "F5.3 typing { inserts }");
await page.keyboard.press("Backspace");
// F6.1: snippets: "que" + ⌃Space offers query; accepting selects the first placeholder; Tab moves on
await page.keyboard.type("\nque");
await page.keyboard.press("Control+Space");
const option = page.locator(".cm-tooltip-autocomplete li").filter({ hasText: "query" });
check(await until(() => option.first().isVisible(), 4000), "F6.1 que + ⌃Space offers the query snippet");
check((await option.first().innerText()).includes("A named query"), "D8 with its description");
await page.keyboard.press("Enter");
const selected = () => page.evaluate(() => { const s = (window as any).__pvEditor.state; const r = s.selection.main; return s.sliceDoc(r.from, r.to) as string; });
check((await selected()) === "Name", "F6.1 accepted: the first placeholder is selected");
await page.keyboard.press("Tab");
check((await selected()) === "field", "F6.1 Tab moves to the next");
await page.evaluate((text) => { const v = (window as any).__pvEditor; v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } }); }, before);
// F5.4: off with the tab open → no token colours; on → back
await settings("Plugins");
await toggle("GraphQL Language").click({ force: true });
c = await colours();
check(c.query === "none" || c.query !== c.keyword, "F5.4 turned off: the text loses its token colours without a reload");
await toggle("GraphQL Language").click({ force: true });
check(await until(async () => ((c = await colours()), c.query === c.keyword)), "F5.4 turned on: the colours return");
// F5.5: the Editor colours row
await settings("Editor colours");
check(await until(() => dialog().getByText(".graphql .gql · from GraphQL Language").isVisible()), "F5.5 / D8 Editor colours lists GraphQL from its plugin");
check((await dialog().getByLabel("Preview of graphql code").count()) === 1, "F5.5 with a preview of its sample");

// F2.3 / F7: word-count, with consent
await settings("Plugins");
await toggle("Word Count").click({ force: true });
const allow = page.getByRole("dialog", { name: "Allow Word Count" });
check(await until(() => allow.isVisible()), "F2.3 turning Word Count on asks first");
const allowText = await allow.innerText();
check(allowText.includes("Read the file open in the editor") && allowText.includes("Change the text in the editor"), "F2.3 the dialog names both permissions");
await allow.getByRole("button", { name: "Cancel" }).click();
const cancelled = { frames: await frames(), checked: await toggle("Word Count").isChecked(), dialog: await allow.isVisible() };
check(cancelled.frames === 0 && !cancelled.checked && !cancelled.dialog, `F2.3 Cancel: off, no iframe (${JSON.stringify(cancelled)})`);
await toggle("Word Count").click({ force: true });
await allow.getByRole("button", { name: "Allow and turn on" }).click();
check(await until(async () => (await row("Word Count").innerText()).includes("Running")), "F2.3 Allow: Running");
check((await page.locator('iframe[data-pv-plugin="word-count"]').count()) === 1, "F2.3 one iframe[data-pv-plugin=word-count]");
// D3 / B1: the chips are tinted, the permission chips amber (not the contribution chips' grey)
const chip = (text: string | RegExp) => row("Word Count").getByText(text, { exact: true }).first().evaluate((el) => ({ fg: getComputedStyle(el).color, bg: getComputedStyle(el).backgroundColor }));
const [permChip, addChip] = [await chip("Reads the editor"), await chip(/^\d+ commands?$/)];
check(permChip.bg !== "rgba(0, 0, 0, 0)" && addChip.bg !== "rgba(0, 0, 0, 0)" && permChip.fg !== addChip.fg && permChip.bg !== addChip.bg, `D3 tinted chips, permission chips unlike the others (${JSON.stringify({ permChip, addChip })})`);
const attrs = await page.locator('iframe[data-pv-plugin="word-count"]').evaluate((f) => ({ sandbox: f.getAttribute("sandbox"), allow: f.getAttribute("allow"), src: f.getAttribute("src"), hidden: (f as HTMLIFrameElement).hidden }));
check(attrs.sandbox === "allow-scripts" && attrs.allow === null && attrs.src === null && attrs.hidden, "A4 the iframe: sandbox=allow-scripts, hidden, no allow, no src");
await closeSettings();

// F8: palette, status bar, editor menu (app/page.tsx open)
await page.evaluate(() => (window as any).__pvCode.openCode({ file: "app/page.tsx", line: 1 }));
await until(async () => (await page.locator(".pv-codev__code").first().getAttribute("aria-label")) === "Code of app/page.tsx");
await page.waitForTimeout(500);
const pageText = await editorDoc();
const words = (pageText.match(/\S+/g) ?? []).length;
const cmd = await palette("count");
check((await cmd.filter({ hasText: "Word Count: Count Words" }).count()) === 1, "F8.1 the palette has Word Count: Count Words");
check((await cmd.filter({ hasText: "Word Count: Count Words" }).innerText()).includes("plugin"), "A18 / D10 with detail plugin");
await page.keyboard.press("Enter");
check(await until(async () => (await notice()).some((n) => n === `Word Count: ${words} words in app/page.tsx`), 12000), `F8.1 the notice "${words} words in app/page.tsx"`);
const status = page.getByRole("toolbar", { name: "Status bar" }).getByLabel(/^Word Count: \d+ words$/);
check(await until(async () => (await status.innerText()) === `${words} words`), "F8.2 the status bar shows N words");
await put(0);
await page.keyboard.type("hello ");
check(await until(async () => (await status.innerText()) === `${words + 1} words`, 2000), "F8.2 typing a word updates it within the budget");
// F8.3: select hello, right-click → Uppercase Selection → HELLO; ⌘Z → hello; unsaved, the disk unchanged
await page.evaluate(() => {
  const v = (window as any).__pvEditor;
  v.dispatch({ selection: { anchor: 0, head: 5 } });
  v.focus();
});
const firstLine = page.locator(".cm-line").first();
const box = (await firstLine.boundingBox())!;
await page.mouse.click(box.x + 10, box.y + box.height / 2, { button: "right" });
const menuItem = page.getByRole("menuitem", { name: /Uppercase Selection/ });
check(await until(() => menuItem.isVisible()), "F8.3 the editor menu has Uppercase Selection");
check((await menuItem.innerText()).includes("Word Count"), "D11 with the plugin's name as its hint");
await menuItem.click();
check(await until(async () => (await editorDoc()).startsWith("HELLO ")), "F8.3 the selection is uppercased");
await page.evaluate(() => (window as any).__pvEditor.focus());
await page.keyboard.press("Control+z");
check(await until(async () => (await editorDoc()).startsWith("hello ")), "F8.3 ⌘Z restores it");
check((await store<number>("Object.keys(s.snapshot ? {} : {}).length")) === 0 && !readFileSync(join(proj, "app/page.tsx"), "utf8").startsWith("hello"), "F8.3 nothing was written to disk");
check(await page.evaluate(() => Object.keys((window as any).__pvCodeStore.getState().dirty).length > 0), "F8.3 the tab is unsaved");
// put the text back as it was
await page.evaluate(() => {
  const v = (window as any).__pvEditor;
  v.dispatch({ changes: { from: 0, to: 6, insert: "" } });
});

// F8.4: a read-only tab: the entry runs, nothing changes, the app says why
await page.evaluate(() => (window as any).__pvCode.openCode({ file: "app/big.json", line: 1 }));
await until(async () => (await page.locator(".pv-codev__code").first().getAttribute("aria-label")) === "Code of app/big.json");
await until(() => page.evaluate(() => (window as any).__pvEditor.state.doc.length > 1000), 15000);
const bigHead = () => page.evaluate(() => (window as any).__pvEditor.state.sliceDoc(0, 30) as string);
const headBefore = await bigHead();
await page.evaluate(() => (window as any).__pvEditor.dispatch({ selection: { anchor: 2, head: 7 } }));
const bigLine = (await page.locator(".cm-line").first().boundingBox())!;
await page.mouse.click(bigLine.x + 10, bigLine.y + bigLine.height / 2, { button: "right" });
await page.getByRole("menuitem", { name: /Uppercase Selection/ }).click();
check(await until(async () => (await notice()).includes("app/big.json is read-only, so Word Count can't change it.")), `F8.4 read only: the app says so (${JSON.stringify(await notice())})`);
check((await bigHead()) === headBefore && headBefore.startsWith('{"hello"'), "F8.4 nothing changed");
await page.evaluate(() => (window as any).__pvCode.openCode({ file: "app/page.tsx", line: 1 }));
await until(async () => (await page.locator(".pv-codev__code").first().getAttribute("aria-label")) === "Code of app/page.tsx");

// F7: the hostile plugin
await settings("Plugins");
await toggle("Hostile Probe").click({ force: true });
const allowHostile = page.getByRole("dialog", { name: "Allow Hostile Probe" });
await allowHostile.waitFor({ timeout: 5000 });
check((await allowHostile.innerText()).includes("It asks for no permissions."), "D5 a plugin with no permissions says so");
await allowHostile.getByRole("button", { name: "Allow and turn on" }).click();
await closeSettings();
let probe: Record<string, string> | undefined;
await until(async () => {
  const n = (await notice()).find((t) => t.startsWith("Hostile Probe: probe "));
  if (n) probe = JSON.parse(n.slice("Hostile Probe: probe ".length));
  return !!probe;
}, 20000);
check(probe, `F7.1 the hostile plugin's probe notice shows (${await page.evaluate(() => JSON.stringify((window as any).__pvPlugins.getState().runtime))}, ${JSON.stringify(await notice())})`);
if (probe) {
  check(["f", "nc", "xhr", "ws", "is", "im", "db"].every((k) => probe![k] === "no"), `F7.1 fetch, XHR, WebSocket, importScripts, import(), IndexedDB all fail (${JSON.stringify(probe)})`);
  check(probe.text === "denied" && probe.method === "unknown" && probe.cmd === "invalid" && probe.write === "denied", "F7.1 getText denied, unknown method unknown, undeclared command invalid, write denied");
}
check(!responses.some((r) => r.includes(PROBE)), `F7.2 / A19 no request with the probe's token reached a server (${requests.filter((r) => r.includes(PROBE)).length} tried, blocked)`);
const hostileFrame = page.frames().find((f) => f.parentFrame() === page.mainFrame() && f.name() === "" && f.url() !== page.url() && f !== page.mainFrame());
const frameUrls = await page.locator('iframe[data-pv-plugin="hostile"]').count();
check(frameUrls === 1 && hostileFrame && page.frames().filter((f) => f !== page.mainFrame()).every((f) => f.url() === "about:srcdoc"), "A6 the plugin frames are still about:srcdoc");
await settings("Plugins");
const hostileRow = await row("Hostile Probe").innerText();
check(/Running[\s\S]*message[s]? dropped|Failed/.test(hostileRow), `F7.3 the 1 MB message is dropped: Running with a dropped count, or Failed (${hostileRow.replace(/\n/g, " | ")})`);

// F2.4: a changed plugin needs review
appendFileSync(join(pluginsDir, "word-count/main.js"), "\n");
await dialog().getByRole("button", { name: "Reload" }).click();
check(await until(async () => (await row("Word Count").innerText()).includes("Changed since you allowed it")), "F2.4 changed on disk: Changed since you allowed it");
check((await page.locator('iframe[data-pv-plugin="word-count"]').count()) === 0, "F2.4 its iframe is gone");
await closeSettings();
const noCmd = await palette("Word Count");
check((await noCmd.filter({ hasText: "Word Count:" }).count()) === 0, "F2.4 its commands are not in the palette");
await page.keyboard.press("Escape");
await settings("Plugins");
await row("Word Count").getByRole("button", { name: "Review" }).click();
const review = page.getByRole("dialog", { name: "Allow Word Count again" });
check(await until(() => review.isVisible()), "D5 Review opens 'Allow Word Count again'");
check((await review.innerText()).includes("Its files changed since you allowed it."), "D5 with the warning");
await review.getByRole("button", { name: "Allow", exact: true }).click();
check(await until(async () => (await row("Word Count").innerText()).includes("Running")), "F2.4 Review → Allow: Running");

// F2.5: the master switch
await dialog().getByText("Turn all plugins off").click();
check(await until(async () => (await frames()) === 0 && !(await theme())?.startsWith("plugin-")), "F2.5 all off: no iframe, no plugin theme");
check(await until(async () => (await page.locator(".pv-codev__code").first().getAttribute("data-pv-lang")) !== "graphql"), "F2.5 all off: no plugin language");
// S5 / D4: under the master switch a row keeps its switch (checked, disabled) and its own state
const wcAllOff = { text: await row("Word Count").innerText(), checked: await toggle("Word Count").isChecked(), disabled: await toggle("Word Count").isDisabled() };
check(wcAllOff.text.includes("On · all off") && !wcAllOff.text.includes("Starting") && wcAllOff.checked && wcAllOff.disabled, `D4 all off: Word Count reads On · all off, its switch on but disabled (${JSON.stringify({ ...wcAllOff, text: wcAllOff.text.replace(/\n/g, " | ") })})`);
await dialog().getByText("Turn all plugins off").click();
check(await until(async () => (await frames()) === 2 && (await theme()) === "plugin-aurora-themes.aurora-dark"), "F2.5 back on: as before, without a reload");

// F7.4 / F8.5: Word Count off → no iframe, palette entry, menu entry or status item
await until(async () => (await row("Word Count").innerText()).includes("Running"));
await toggle("Word Count").click({ force: true });
check(await until(async () => (await page.locator('iframe[data-pv-plugin="word-count"]').count()) === 0), "F7.4 turned off: its iframe is gone");
await toggle("Word Count").click({ force: true });
await page.getByRole("dialog", { name: "Allow Word Count" }).getByRole("button", { name: "Allow and turn on" }).click().catch(() => {});
check(await until(async () => (await page.locator('iframe[data-pv-plugin="word-count"]').count()) === 1), "F7.4 on again: exactly one iframe");
await toggle("Word Count").click({ force: true });
await closeSettings();
const gone = await palette("Word Count");
check((await gone.filter({ hasText: "Word Count:" }).count()) === 0, "F8.5 off: no palette entry");
await page.keyboard.press("Escape");
check((await page.getByRole("toolbar", { name: "Status bar" }).getByLabel(/^Word Count:/).count()) === 0, "F8.5 off: no status item");
await page.mouse.click(box.x + 10, box.y + box.height / 2, { button: "right" });
check((await page.getByRole("menuitem", { name: /Uppercase Selection/ }).count()) === 0, "F8.5 off: no menu entry");
await page.keyboard.press("Escape");
// F3: install from a folder, replace, remove
const two = join(tmp, "upload", "aurora-two");
cpSync(join(repo, "packages/fixtures/plugins/aurora-themes"), two, { recursive: true });
writeFileSync(join(two, "plugin.json"), readFileSync(join(two, "plugin.json"), "utf8").replace('"aurora-themes"', '"aurora-two"').replace('"Aurora Themes"', '"Aurora Two"'));
await settings("Plugins");
await dialog().getByLabel("Plugin folder").setInputFiles(two);
check(await until(() => row("Aurora Two").isVisible()), "F3.1 installed from a folder: listed");
check(!(await toggle("Aurora Two").isChecked()) && statSync(join(pluginsDir, "aurora-two/themes/aurora-dark.json")).isFile(), "F3.1 off, and its folder is in the plugins folder");
check((await dialog().getByRole("status").innerText()).includes("Installed Aurora Two. It's off until you turn it on."), "D15 the status line says so");
await toggle("Aurora Two").click({ force: true });
await dialog().getByLabel("Plugin folder").setInputFiles(two);
const replace = page.getByRole("dialog", { name: "Replace Aurora Two?" });
check(await until(() => replace.isVisible()), "F3.2 installing it again asks to replace (409)");
await replace.getByRole("button", { name: "Replace" }).click();
check(await until(async () => !(await toggle("Aurora Two").isChecked())), "F3.2 replaced: off again");
await row("Aurora Two").getByRole("button", { name: "Remove" }).click();
const rm = page.getByRole("dialog", { name: "Remove Aurora Two?" });
await rm.getByRole("button", { name: "Remove" }).click();
check(await until(async () => !(await row("Aurora Two").count())), "F3.3 removed: no longer listed");
check(!readdirSync(pluginsDir).includes("aurora-two") && !(await page.evaluate(() => "aurora-two" in JSON.parse(localStorage.getItem("pervidere.plugins") ?? "{}"))), "F3.3 its folder and its pervidere.plugins entry are gone");
// a user-folder plugin with a built-in id overrides it (development): marked, removable, and removing it brings the built-in one back
const jiraOverride = join(pluginsDir, "jira");
cpSync(join(repo, "plugins/jira"), jiraOverride, { recursive: true });
writeFileSync(join(jiraOverride, "plugin.json"), readFileSync(join(jiraOverride, "plugin.json"), "utf8").replace(/"version": "[^"]+"/, '"version": "9.9.9"'));
await dialog().getByRole("button", { name: "Reload" }).click();
check(await until(async () => (await row("Jira").innerText()).includes("9.9.9")), "BI4 a jira folder in the plugins folder is used instead of the built-in one");
check((await row("Jira").innerText()).includes("Overrides the built-in plugin") && !(await row("Jira").innerText()).includes("Built in"), "BI4 its row says Overrides the built-in plugin (no Built in chip)");
check((await dialog().getByRole("listitem", { name: "Jira" }).count()) === 1, "BI4 Jira is listed once");
await row("Jira").getByRole("button", { name: "Remove" }).click();
const rmJira = page.getByRole("dialog", { name: "Remove Jira?" });
check((await rmJira.innerText()).includes("built-in plugin with the same id takes its place"), "BI4 removing it says the built-in one takes its place");
await rmJira.getByRole("button", { name: "Remove" }).click();
check(await until(async () => (await row("Jira").innerText()).includes("Built in")), "BI4 removed: the built-in Jira is back");
check(!readdirSync(pluginsDir).includes("jira") && readdirSync(join(repo, "plugins")).includes("jira"), "BI4 only the override's folder was deleted");
await closeSettings();

// D6 / A20: the app closed while starting code plugins → they are paused on the next load, until "Start them now"
// (a crash leaves the mark: set it from a page of the same origin that isn't the app, as leaving the app clears it)
await page.goto(`${url}api/plugins`);
await page.evaluate(() => localStorage.setItem("pervidere.pluginsStarting", String(Date.now())));
await open();
check(await until(async () => (await notice()).includes("Plugins with code were paused because the app closed while starting them.")), "D6 paused: the app says so on load");
await page.waitForTimeout(1500);
check((await page.locator('iframe[data-pv-plugin="hostile"]').count()) === 0, "D6 paused: no code plugin runs");
// D9: the app's pause notice carries "Open plugins", which opens Settings › Plugins
await page.getByRole("button", { name: "Open plugins" }).click();
check(await until(() => dialog().getByRole("list", { name: "Installed plugins" }).isVisible()), "D9 the notice's Open plugins opens Settings › Plugins");
const startNow = dialog().getByRole("button", { name: "Start them now" });
check(await until(() => startNow.isVisible()), "D6 the Plugins page has the paused banner with Start them now");
await startNow.click();
check(await until(async () => (await page.locator('iframe[data-pv-plugin="hostile"]').count()) === 1 && !(await startNow.isVisible())), "D6 Start them now: the code plugins run, the banner goes");
await closeSettings();
// S3: reloading right after the code plugins started (within 10 s) isn't a crash: nothing is paused
await open();
await page.waitForTimeout(1500);
check(!(await notice()).some((n) => n.includes("paused")) && (await until(async () => (await page.locator('iframe[data-pv-plugin="hostile"]').count()) === 1)), `S3 a reload within 10 s of starting: not paused, the code plugins run (${JSON.stringify(await notice())})`);
await shot("end");

// a fresh plugins folder again (every fixture gone): Linear and Jira are still listed, built in, without Remove
await closeSettings();
for (const name of readdirSync(pluginsDir)) rmSync(join(pluginsDir, name), { recursive: true, force: true });
await open();
await settings("Plugins");
check(await until(async () => (await dialog().getByRole("list", { name: "Installed plugins" }).getByRole("listitem").count()) === 5), "BI5 a fresh plugins folder: the list has the five built-in rows");
for (const name of ["Claude", "Codex", "Gemini", "Linear", "Jira"]) check((await row(name).innerText()).includes("Built in") && (await row(name).getByRole("button", { name: "Remove" }).count()) === 0, `BI5 ${name}: Built in, no Remove`);
check((await dialog().getByText("No plugins yet").count()) === 0, "BI5 no empty state");
await shot("builtin-fresh");
await closeSettings();

check(errors.length === 0, `no console errors${errors.length ? `: ${errors.slice(0, 5).join(" | ")}` : ""}`);
await browser.close();
if (failures) console.error(`\n${failures} failed\n${serverLog.split("\n").slice(-20).join("\n")}`);
else console.log("\nAll plugin checks passed");
process.exit(failures ? 1 : 0);
