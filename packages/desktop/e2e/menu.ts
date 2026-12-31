import { fixtureLogin, ready, waitFor } from "../../scanner/test/localSession.ts";
/**
 * The desktop app's menu bar end to end (spec F0–F6, owner feedback OF1 / OF2), headless on Linux:
 * the real Electron shell (main.cjs from source) on the real sidecar from source with the production
 * viewer build. It reads the live application menu in the main process, clicks its items, presses
 * keys through the window (`sendInputEvent`) and checks the page with Playwright.
 *
 *   bun --cwd packages/desktop e2e            (re-runs itself under `xvfb-run -a` when there's no display)
 *
 * Needs Electron's binary (`node install.js` in node_modules/electron once) and, on Linux, xvfb-run.
 * VDIST=<dir> reuses a viewer build; KEEP=1 leaves the temp folder. Exits non-zero on any failure and
 * leaves no Electron or server process behind (it stops what it started, by pid).
 */
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron, type ElectronApplication, type Page } from "playwright-core";

const desktop = resolve(import.meta.dir, "..");
const repo = resolve(desktop, "../..");

// no display on Linux: the same script again under a virtual one
if (process.platform === "linux" && !process.env.DISPLAY && !process.env.PERVIDERE_E2E_XVFB) {
  const r = spawnSync("xvfb-run", ["-a", "bun", import.meta.path, ...process.argv.slice(2)], { stdio: "inherit", env: { ...process.env, PERVIDERE_E2E_XVFB: "1" } });
  process.exit(r.status ?? 1);
}

const electronBin = createRequire(join(desktop, "package.json"))("electron") as unknown as string;
const keep = process.env.KEEP === "1";
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-menu-e2e-")));
const children: ChildProcess[] = [];
const apps: ElectronApplication[] = [];
let failures = 0;
const fail = (msg: string) => {
  failures++;
  console.error(`✖ ${msg}`);
};
const ok = (msg: string) => console.log(`✓ ${msg}`);
const check = (cond: unknown, msg: string) => (cond ? ok(msg) : fail(msg));

async function cleanup() {
  for (const a of apps) await a.close().catch(() => {});
  for (const c of children) {
    if (c.exitCode !== null || c.signalCode !== null) continue;
    const gone = new Promise((r) => c.once("exit", r));
    try {
      process.kill(c.pid!, "SIGTERM");
    } catch {
      /* gone */
    }
    // waited for, so nothing it started outlives the run
    await Promise.race([gone, Bun.sleep(5000)]);
  }
  if (!keep) rmSync(tmp, { recursive: true, force: true });
  else console.log(`(KEEP=1: ${tmp})`);
}

// ── fixtures: two projects (one outside git, one a repository), their scans, the viewer build ───
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "init.defaultBranch=main", "-c", "commit.gpgsign=false", ...args], { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" }, encoding: "utf8" });
const template = join(repo, "packages/fixtures/react-app");
const appDir = join(tmp, "plain-app");
const repoDir = join(tmp, "repo-app");
for (const [dir, name] of [[appDir, "plain-app"], [repoDir, "repo-app"]] as const) {
  cpSync(template, dir, { recursive: true });
  // a script that runs until it's stopped (Run → Run Script / Stop Script)
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name, private: true, scripts: { wait: "sleep 300" }, dependencies: { react: "*", "react-dom": "*" } }, null, 2));
  writeFileSync(join(dir, "package-lock.json"), "{}\n");
}
git(repoDir, "init", "-q");
git(repoDir, "add", "-A");
git(repoDir, "commit", "-qm", "first");
const store = join(tmp, "store");
const snapshots = join(store, "snapshots");
mkdirSync(snapshots, { recursive: true });
// the plain folder last: the newest snapshot is the one the app opens first
for (const dir of [repoDir, appDir]) execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), dir, "--no-types", "--out", snapshots], { cwd: repo, stdio: "ignore" });
let vdist = process.env.VDIST;
if (!vdist) {
  vdist = join(tmp, "vdist");
  execFileSync(join(repo, "packages/viewer/node_modules/.bin/vite"), ["build", "--outDir", vdist, "--emptyOutDir"], { cwd: join(repo, "packages/viewer"), stdio: "ignore" });
}

// ── the sidecar from source ─────────────────────────────────────────────────────────────────────
const server = spawn("bun", [join(repo, "packages/server/src/server.ts"), "--port", "0", "--snapshots", snapshots, "--static", vdist], { cwd: repo, env: { ...process.env, PERVIDERE_FAKE_AGENT: "1" }, stdio: ["pipe", "pipe", "pipe"] });
children.push(server);
const sidecar = await waitFor(server, /PERVIDERE_SERVER_URL=(\S+)/, 30000, appDir);
await ready(sidecar, repoDir);
// ── Electron ────────────────────────────────────────────────────────────────────────────────────
async function launch(sidecarUrl: string) {
  const app = await _electron.launch({
    executablePath: electronBin,
    args: ["--no-sandbox", `--user-data-dir=${join(tmp, `electron-${apps.length}`)}`, desktop],
    env: { ...process.env, PERVIDERE_SIDECAR_URL: sidecarUrl, ELECTRON_DISABLE_SECURITY_WARNINGS: "1" },
    timeout: 30000,
  });
  apps.push(app);
  if (sidecarUrl === sidecar) {
    await app.context().setHTTPCredentials(fixtureLogin(sidecar));
    await (await app.firstWindow()).goto(sidecar);
  }
  return app;
}

type Item = { label: string; enabled: boolean; checked: boolean; accelerator: string | null; type: string; submenu: string[] | null };
/** The live item at a path of labels ("View", "Panel"), or null. */
async function item(app: ElectronApplication, path: string[]): Promise<Item | null> {
  return app.evaluate(({ Menu }, path) => {
    let items = Menu.getApplicationMenu()?.items ?? [];
    let found: Electron.MenuItem | undefined;
    for (const label of path) {
      found = items.find((i) => i.label === label);
      if (!found) return null;
      items = found.submenu?.items ?? [];
    }
    if (!found) return null;
    return { label: found.label, enabled: found.enabled, checked: found.checked, accelerator: (found.accelerator as string | undefined) ?? null, type: found.type, submenu: found.submenu ? found.submenu.items.map((i) => i.label || i.role || i.type) : null };
  }, path);
}
/** Clicks the live item at a path, as a person choosing it in the menu would. */
async function click(app: ElectronApplication, path: string[]) {
  const done = await app.evaluate(({ Menu, BrowserWindow }, path) => {
    let items = Menu.getApplicationMenu()?.items ?? [];
    let found: Electron.MenuItem | undefined;
    for (const label of path) {
      found = items.find((i) => i.label === label);
      if (!found) return false;
      items = found.submenu?.items ?? [];
    }
    if (!found || !found.enabled) return false;
    const win = BrowserWindow.getAllWindows()[0];
    (found.click as (e?: unknown, w?: unknown, wc?: unknown) => void)(undefined, win, win?.webContents);
    return true;
  }, path);
  if (!done) fail(`couldn't click ${path.join(" → ")} (missing or disabled)`);
  return done;
}
async function until(what: string, fn: () => Promise<unknown>, ms = 5000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn().catch(() => false)) return true;
    await Bun.sleep(100);
  }
  fail(`timed out: ${what}`);
  return false;
}
/** A key through the window, as the OS would deliver it (before-input-event, then the page). */
async function press(app: ElectronApplication, keyCode: string, modifiers: string[] = []) {
  await app.evaluate(({ BrowserWindow }, { keyCode, modifiers }) => {
    const wc = BrowserWindow.getAllWindows()[0]!.webContents;
    wc.sendInputEvent({ type: "keyDown", keyCode, modifiers: modifiers as Electron.InputEvent["modifiers"] });
    wc.sendInputEvent({ type: "char", keyCode, modifiers: modifiers as Electron.InputEvent["modifiers"] });
    wc.sendInputEvent({ type: "keyUp", keyCode, modifiers: modifiers as Electron.InputEvent["modifiers"] });
  }, { keyCode, modifiers });
}
/** Focus in the Code view's shown editor (the visible one). */
async function focusEditor(page: Page) {
  await page.evaluate(() => {
    const all = [...document.querySelectorAll<HTMLElement>(".pv-codev .cm-content")].filter((e) => e.offsetParent && e.getBoundingClientRect().width > 0);
    all.at(-1)?.focus();
  });
}
const calls = (page: Page) => page.evaluate(() => (window as unknown as { __pvMenu: { calls: () => number } }).__pvMenu.calls());
const appCommands = (app: ElectronApplication) =>
  app.evaluate(({ Menu }) => {
    const out: { label: string; enabled: boolean }[] = [];
    const walk = (items: Electron.MenuItem[]) => {
      for (const i of items) {
        if (i.id && !i.id.startsWith("sub:")) out.push({ label: i.label, enabled: i.enabled });
        if (i.submenu) walk(i.submenu.items);
      }
    };
    walk(Menu.getApplicationMenu()?.items ?? []);
    return out;
  });

try {
  if (process.env.ONLY !== "background")
  // ── F1.11: on the loading page (a refused PERVIDERE_SIDECAR_URL) every app command is disabled ────────
  {
    const app = await launch("http://example.com:80");
    const page = await app.firstWindow();
    await page.waitForLoadState("domcontentloaded");
    check(page.url().startsWith("file:"), "F0.5 a non-loopback PERVIDERE_SIDECAR_URL is refused: the window stays on the loading page");
    await Bun.sleep(800);
    const cmds = await appCommands(app);
    check(cmds.length > 60 && cmds.every((c) => !c.enabled), `F1.11 on the loading page every app command is disabled (${cmds.filter((c) => c.enabled).length} of ${cmds.length} enabled)`);
    check((await item(app, ["Edit", "Copy"]))?.enabled === true, "F0.3 the roles stay enabled on the loading page (Edit → Copy)");
    const clicked = await app.evaluate(({ Menu }) => {
      const panel = Menu.getApplicationMenu()?.getMenuItemById("panel.toggle");
      return panel ? panel.enabled : null;
    });
    check(clicked === false, "F1.11 Panels → Bottom Panel can't be chosen there (disabled)");
    await app.close();
    apps.pop();
  }

  if (process.env.ONLY !== "background")
  // ── review #1: a navigation that starts and is then refused (another site in the window:
  // will-navigate) never commits, so the page and its menu carry on. Its own window: Playwright keeps
  // its waits pending on a page it saw start navigating, so the checks here use evaluate only ──────
  {
    const app = await launch(sidecar);
    const page = await app.firstWindow();
    await until("the window reaches the sidecar", async () => page.url().startsWith(sidecar), 20000);
    await until("the page publishes the menu's state", async () => (await item(app, ["Panels", "Bottom Panel"]))?.enabled, 20000);
    await until("the project opens", async () => page.evaluate(() => !!document.querySelector(".pv-codev, .react-flow, .pv-rtree")), 20000);
    await page.evaluate(() => ((window as unknown as { __e2eAlive: number }).__e2eAlive = 1));
    // "Claude is waiting" (viewer lib/attention.ts): the app itself may notify, a previewed app in its frame may not
    check((await page.evaluate(() => Notification.permission)) === "granted", "the page may show notifications");
    // Settings › Editor › Code font (viewer lib/codeFonts.ts)
    check(await page.evaluate(async () => (await (window as unknown as { queryLocalFonts: () => Promise<unknown[]> }).queryLocalFonts()).length > 0), "the page may list the installed fonts");
    const refused = await app.evaluate(({ BrowserWindow }) => new Promise<boolean>((done) => {
      const wc = BrowserWindow.getAllWindows()[0]!.webContents;
      const t = setTimeout(() => done(false), 5000);
      wc.once("will-navigate", () => {
        clearTimeout(t);
        setTimeout(() => done(true), 300);
      });
      void wc.executeJavaScript(`location.href = "http://example.com/"`);
    }));
    check(refused, "review #1 the page started a navigation to another site (refused by will-navigate)");
    await Bun.sleep(1500);
    check(await page.evaluate(() => (window as unknown as { __e2eAlive?: number }).__e2eAlive === 1), "review #1 a refused navigation leaves the page where it was");
    check((await item(app, ["Panels", "Bottom Panel"]))?.enabled === true, "review #1 after a refused navigation the app's items stay enabled");
    const open = () => page.evaluate(() => !!document.querySelector('section.pv-bpanel[aria-label="Panel"]'));
    const kept = await open();
    await click(app, ["Panels", "Bottom Panel"]);
    if (await until("Panels → Bottom Panel works after a refused navigation", async () => (await open()) !== kept)) ok("review #1 after a refused navigation Panels → Bottom Panel still works");
    await click(app, ["Panels", "Bottom Panel"]);
    await until("the panel goes back", async () => (await open()) === kept);
    await app.close();
    apps.pop();
  }

  // ── flows with the window closed (background.cjs): it hides, the flow still runs, Quit quits ─────
  {
    mkdirSync(join(appDir, ".claude/loops"), { recursive: true });
    const flow = { version: 7, name: "tick", max: 5, layout: "LR", start: "s", nodes: [{ id: "s", kind: "event", label: "Schedule", on: "schedule", every: { every: "hours", hours: 1 }, x: 0, y: 0 }, { id: "look", kind: "agent", label: "look", agent: "", instructions: "[[say Still here.]]", x: 220, y: 0 }], edges: [{ id: "c1", from: "s", to: "look", when: "always" }] };
    writeFileSync(join(appDir, ".claude/loops/tick.json"), JSON.stringify(flow));
    const app = await launch(sidecar);
    const page = await app.firstWindow();
    await until("the window reaches the sidecar", async () => page.url().startsWith(sidecar), 20000);
    await until("the page publishes the menu's state", async () => (await item(app, ["Panels", "Bottom Panel"]))?.enabled, 20000);
    const visible = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible() ?? null);
    const closeWindow = () => app.evaluate(({ BrowserWindow }) => void BrowserWindow.getAllWindows()[0]!.close());
    // the question's answers, one after the other, and what it said
    await app.evaluate(({ dialog, BrowserWindow }) => {
      const g = globalThis as unknown as { __asked: string[]; __answers: { response: number; checkboxChecked: boolean }[]; __quits: number };
      g.__asked = [];
      g.__answers = [{ response: 2, checkboxChecked: false }, { response: 0, checkboxChecked: true }];
      (dialog as unknown as { showMessageBox: (w: unknown, o: { detail: string }) => Promise<unknown> }).showMessageBox = async (_w, o) => (g.__asked.push(o.detail), g.__answers.shift());
      void BrowserWindow;
    });
    const asked = () => app.evaluate(() => (globalThis as unknown as { __asked: string[] }).__asked);
    await page.getByRole("tab", { name: /^(Flows|Agents & flows)/ }).click();
    const row = page.locator(".pv-fl-side").getByRole("listitem", { name: "tick", exact: true });
    await row.waitFor({ timeout: 15000 });
    await row.locator("[data-part=control], label").last().click();
    await page.getByRole("radio", { name: /^The project folder/ }).check();
    await page.getByRole("button", { name: "Turn on", exact: true }).click();
    await Bun.sleep(500);
    await closeWindow();
    await until("it asks before closing", async () => (await asked()).length === 1);
    check((await visible()) === true && (await asked())[0]!.startsWith("1 flow is on in plain-app."), `BG the question says what goes on; Cancel leaves the window (${(await asked())[0]})`);
    await closeWindow();
    if (await until("the window hides", async () => (await visible()) === false)) ok("BG Keep Running hides the window, the app stays");
    // its time comes with the window hidden: as if it was last looked at two hours ago
    await page.evaluate(() => {
      const k = "pervidere.flowsTimes";
      const all = JSON.parse(localStorage.getItem(k)!) as Record<string, { on: number; seen: number }>;
      localStorage.setItem(k, JSON.stringify(Object.fromEntries(Object.entries(all).map(([id, t]) => [id, { ...t, seen: Date.now() - 2 * 3_600_000 }]))));
      location.reload();
    });
    type Run = { flow: string; state: string };
    const runs = () => page.evaluate(() => Object.values(JSON.parse(localStorage.getItem("pervidere.flowRuns") ?? "{}") as Record<string, Run[]>).flat());
    if (await until("the flow runs with the window hidden", async () => (await runs()).some((r) => r.flow === "tick" && r.state === "passed"), 40000)) ok("BG its time came with the window hidden: it ran to its end");
    check((await visible()) === false, "BG and the window stayed hidden");
    // the Dock icon, then closing again: no question any more
    await app.evaluate(({ app }) => void app.emit("activate"));
    if (await until("the window comes back", visible)) ok("BG the Dock icon brings the window back");
    await until("the page is back", async () => (await item(app, ["Panels", "Bottom Panel"]))?.enabled, 20000);
    await closeWindow();
    await until("it hides again", async () => (await visible()) === false);
    check((await asked()).length === 2, "BG \"Don't ask again\" is kept");
    // Quit with the window hidden
    const gone = app.waitForEvent("close", { timeout: 10000 }).then(() => true, () => false);
    await app.evaluate(({ app }) => void setTimeout(() => app.quit(), 0));
    check(await gone, "BG Quit ends the app with the window hidden");
    apps.pop();
    rmSync(join(appDir, ".claude"), { recursive: true, force: true });
  }
  if (process.env.ONLY === "background") throw new Error("done");

  // ── the app on the sidecar ───────────────────────────────────────────────────────────────────
  const app = await launch(sidecar);
  const page = await app.firstWindow();
  page.on("pageerror", (e) => fail(`page error: ${e.message}${process.env.PERVIDERE_E2E_STACK ? "\n" + e.stack : ""}`));
  await until("the window reaches the sidecar", async () => page.url().startsWith(sidecar), 20000);
  await until("the page publishes the menu's state", async () => (await item(app, ["Panels", "Bottom Panel"]))?.enabled, 20000);

  // F0.4: the bar
  const tops = await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items.map((i) => i.label));
  check(JSON.stringify(tops) === JSON.stringify(["File", "Edit", "View", "Panels", "Go", "Run", "Git", "Develop", "Window", "Help"]), `F0.4 the bar's menus (Linux, from source): ${tops.join(", ")}`);
  await page.locator(".pv-codev, .react-flow, .pv-rtree").first().waitFor({ timeout: 20000 }).catch(() => fail("the project should open"));

  // ── F1.9: Panels → Bottom Panel toggles the bottom panel; the mark follows ──────────────────────────────
  const panel = page.locator('section.pv-bpanel[aria-label="Panel"]');
  const panelOpen = async () => (await panel.count()) > 0 && (await panel.first().isVisible());
  const wasOpen = await panelOpen();
  await click(app, ["Panels", "Bottom Panel"]);
  await until("Panels → Bottom Panel shows the bottom panel", async () => (await panelOpen()) !== wasOpen);
  if (await until("the Panel item's mark follows within 2 s", async () => (await item(app, ["Panels", "Bottom Panel"]))?.checked === !wasOpen, 2000)) ok("F1.9 Panels → Bottom Panel toggles the panel and its mark follows");
  await click(app, ["Panels", "Bottom Panel"]);
  await until("Panels → Bottom Panel again hides it", async () => (await panelOpen()) === wasOpen);
  await until("the mark follows back", async () => (await item(app, ["Panels", "Bottom Panel"]))?.checked === wasOpen, 2000);
  // IDE-221: the panels and full views, each shown and hidden, its mark following
  for (const label of ["Search", "Details", "Overview"]) {
    const mark = async () => (await item(app, ["Panels", label]))?.checked;
    const first = await mark();
    await click(app, ["Panels", label]);
    if (await until(`${label}'s mark follows`, async () => (await mark()) === !first, 3000)) ok(`IDE-221 Panels → ${label} ${first ? "hides" : "shows"} it, and its mark follows`);
    await click(app, ["Panels", label]);
    if (await until(`${label}'s mark follows back`, async () => (await mark()) === first, 3000)) ok(`IDE-221 Panels → ${label} again ${first ? "shows" : "hides"} it`);
  }
  await click(app, ["Panels", "Explorer"]);
  await until("Explorer is on screen again", async () => (await item(app, ["Panels", "Explorer"]))?.checked, 3000);

  // ── F1.10: after a reload the state comes back and the items still work ─────────────────────
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.reload());
  await until("the state comes back after a reload", async () => (await item(app, ["Panels", "Bottom Panel"]))?.enabled, 20000);
  await page.locator(".pv-codev, .react-flow, .pv-rtree").first().waitFor({ timeout: 20000 }).catch(() => fail("the project should open again after the reload"));
  const before = await panelOpen();
  await click(app, ["Panels", "Bottom Panel"]);
  if (await until("Panels → Bottom Panel works after the reload", async () => (await panelOpen()) !== before)) ok("F1.10 after a reload Panels → Bottom Panel still works");
  await click(app, ["Panels", "Bottom Panel"]);
  await until("the panel goes back", async () => (await panelOpen()) === before);

  // ── review #1: a reload the user cancels ("Stay" in the beforeunload prompt) keeps the menu alive ──
  // (the prompt answered "Stay" by the test; the page asks because something is running)
  await app.evaluate(({ dialog }) => {
    (dialog as unknown as { showMessageBoxSync: () => number }).showMessageBoxSync = () => 1;
  });
  await page.locator("body").click({ position: { x: 5, y: 300 } }).catch(() => {}); // a user gesture: Chromium asks only then
  await page.evaluate(() => {
    (window as unknown as { __e2eStay: (e: BeforeUnloadEvent) => void }).__e2eStay = (e) => e.preventDefault();
    window.addEventListener("beforeunload", (window as unknown as { __e2eStay: (e: BeforeUnloadEvent) => void }).__e2eStay);
    (window as unknown as { __e2eAlive: number }).__e2eAlive = 1;
  });
  const prompted = await app.evaluate(({ BrowserWindow }) => new Promise<boolean>((done) => {
    const wc = BrowserWindow.getAllWindows()[0]!.webContents;
    const t = setTimeout(() => done(false), 5000);
    wc.once("will-prevent-unload", () => {
      clearTimeout(t);
      setTimeout(() => done(true), 300);
    });
    wc.reload();
  }));
  check(prompted, "review #1 the page asked before the reload (beforeunload)");
  await Bun.sleep(1500);
  check(await page.evaluate(() => (window as unknown as { __e2eAlive?: number }).__e2eAlive === 1), "review #1 \"Stay\": the page wasn't reloaded");
  check((await item(app, ["Panels", "Bottom Panel"]))?.enabled === true, "review #1 after a cancelled reload the app's items stay enabled");
  const stayed = await panelOpen();
  await click(app, ["Panels", "Bottom Panel"]);
  if (await until("Panels → Bottom Panel works after a cancelled reload", async () => (await panelOpen()) !== stayed)) ok("review #1 after a cancelled reload Panels → Bottom Panel still works");
  await click(app, ["Panels", "Bottom Panel"]);
  await until("the panel goes back", async () => (await panelOpen()) === stayed);
  await page.evaluate(() => window.removeEventListener("beforeunload", (window as unknown as { __e2eStay: (e: BeforeUnloadEvent) => void }).__e2eStay));

  // ── F2.3: Go to File's key opens quick open once, never through the menu ─────────────────────
  check((await item(app, ["Go", "Go to File…"]))?.accelerator === "Ctrl+P", "F2 Go to File… shows the page's key (Ctrl+P)");
  const n0 = await calls(page);
  await page.locator("body").click({ position: { x: 5, y: 300 } }).catch(() => {});
  await press(app, "P", ["control"]);
  const palette = page.locator(".pv-quickopen");
  if (await until("Ctrl+P opens quick open", async () => (await palette.count()) === 1)) ok("F2.3 Ctrl+P opens quick open once");
  check((await calls(page)) === n0, "F2.3 the key never went through the menu (the dispatcher's counter is unchanged)");
  await page.keyboard.press("Escape");
  await until("quick open closes", async () => (await palette.count()) === 0);

  // ── F2.4: in a text field the role's Select All works and Go to File does nothing ───────────
  await page.evaluate(() => {
    const f = document.createElement("input");
    f.id = "e2e-field";
    f.value = "hello menu";
    f.style.cssText = "position:fixed;top:0;left:0;z-index:99999";
    document.body.appendChild(f);
    f.focus();
    f.setSelectionRange(0, 0);
  });
  await press(app, "A", ["control"]);
  const sel = await page.evaluate(() => {
    const f = document.getElementById("e2e-field") as HTMLInputElement;
    return [f.selectionStart, f.selectionEnd, f.value.length];
  });
  check(sel[0] === 0 && sel[1] === sel[2], `F2.4 Ctrl+A in a text field selects its text (the role's path): ${sel.join(",")}`);
  await press(app, "P", ["control"]);
  await Bun.sleep(400);
  check((await palette.count()) === 0, "F2.4 Ctrl+P in a text field does nothing (the page's own rule)");
  await page.evaluate(() => document.getElementById("e2e-field")?.remove());

  // ── OF2: the Git menu outside a repository, Initialize, then the repository's items ─────────
  await until("the Git menu knows the folder isn't a repository", async () => (await item(app, ["Git", "Initialize Git Repository"]))?.enabled, 15000);
  check((await item(app, ["Git", "Not a Git Repository"]))?.enabled === false, "OF2 outside a repository the Git menu says so");
  check((await item(app, ["Git", "Commit…"]))?.enabled === false && (await item(app, ["Git", "Show Git Log"]))?.enabled === false, "OF2 the repository's items are greyed outside one");
  await click(app, ["Git", "Initialize Git Repository"]);
  if (await until("the Git menu flips to the repository's items", async () => !!(await app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById("git.branch")?.label.startsWith("Branch: "))), 15000))
    ok("OF2 Git → Initialize Git Repository: the menu flips to the branch");
  check((await item(app, ["Git", "Initialize Git Repository"]))?.enabled === false, "OF2 Initialize is greyed once it's a repository");
  await until("Show Git Log is enabled in the new repository", async () => (await item(app, ["Git", "Show Git Log"]))?.enabled, 10000);
  check(spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd: appDir, encoding: "utf8" }).stdout.trim() === appDir, "OF2 the folder is a git repository on disk");
  await click(app, ["Git", "Show Git Log"]);
  await page.locator('.pv-gitlog__state[data-state="No commits yet"]').waitFor({ timeout: 10000 }).then(() => ok("OF2 Git → Show Git Log opens the panel on the new repository (no commits yet)"), () => fail("the Git panel should show the new repository"));
  // (no commit yet: every file is new, so the first commit can be made — review #3; New Branch… waits for it)
  if (await until("Git → Commit… is enabled for the first commit", async () => (await item(app, ["Git", "Commit…"]))?.enabled, 10000)) ok("review #3 Git → Commit… is enabled in the new repository (the files are new)");
  check((await item(app, ["Git", "New Branch…"]))?.enabled === false, "review #3 Git → New Branch… waits for the first commit (greyed)");
  await click(app, ["Panels", "Bottom Panel"]);

  // ── F3: the Code view's commands ─────────────────────────────────────────────────────────────
  await click(app, ["Go", "Go to File…"]);
  await palette.waitFor({ timeout: 5000 }).then(() => ok("F3.3 Go → Go to File… opens quick open"), () => fail("Go to File… should open quick open"));
  await page.keyboard.type("Button");
  await page.keyboard.press("Enter");
  await page.locator(".pv-codev .cm-content").first().waitFor({ timeout: 10000 }).catch(() => fail("a file should open in Code"));
  await until("Code is checked in View", async () => (await item(app, ["View", "Code"]))?.checked, 3000);
  // the radio mark follows a pick in both directions (test-report bug 1: back to Code kept the old mark)
  await click(app, ["View", "Call Tree"]);
  await until("Call Tree is checked after View → Call Tree", async () => (await item(app, ["View", "Call Tree"]))?.checked && !(await item(app, ["View", "Code"]))?.checked, 5000);
  await click(app, ["View", "Code"]);
  if (await until("Code is checked again after View → Code", async () => (await item(app, ["View", "Code"]))?.checked && !(await item(app, ["View", "Call Tree"]))?.checked, 5000))
    ok("bug 1 View → Call Tree → Code moves the radio mark both ways");
  await page.locator(".pv-codev .cm-content").first().waitFor({ timeout: 10000 }).catch(() => fail("Code should show the file again"));
  await until("File → Save is enabled in Code", async () => (await item(app, ["File", "Save"]))?.enabled, 5000);
  await focusEditor(page);
  await page.keyboard.press("End");
  await page.keyboard.type(" ");
  await page.locator(".pv-codev__tab-close[data-dirty]").waitFor({ timeout: 5000 }).catch(() => fail("an edit should mark the tab unsaved"));
  await click(app, ["File", "Save"]);
  await page.waitForFunction(() => !document.querySelector(".pv-codev__tab-close[data-dirty]"), null, { timeout: 8000 }).then(() => ok("F3.3 File → Save clears the dirty mark"), () => fail("File → Save should save the file"));
  await click(app, ["Edit", "Find"]);
  await page.locator(".cm-search").first().waitFor({ timeout: 5000 }).then(() => ok("F3.3 Edit → Find opens the editor's search"), () => fail("Edit → Find should open the search panel"));
  await page.keyboard.press("Escape");
  // a second file, then Back
  await click(app, ["Go", "Go to File…"]);
  // (typed any sooner, it lands in the editor)
  await palette.waitFor({ timeout: 5000 });
  await page.keyboard.type("App.tsx");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector(".pv-codev .pv-rtree__tab[aria-selected=true] .pv-codev__tab-name")?.textContent === "App.tsx", null, { timeout: 8000 }).catch(() => fail("App.tsx should open"));
  await until("Go → Back is enabled", async () => (await item(app, ["Go", "Back"]))?.enabled, 3000);
  await click(app, ["Go", "Back"]);
  await page.waitForFunction(() => document.querySelector(".pv-codev .pv-rtree__tab[aria-selected=true] .pv-codev__tab-name")?.textContent === "Button.tsx", null, { timeout: 8000 }).then(() => ok("F3.3 Go → Back returns to the previous tab"), () => fail("Go → Back should return to Button.tsx"));

  // ── F2.5: the keymap picked in Settings changes the live shortcut ───────────────────────────
  const declKey = async () => (await item(app, ["Go", "Go to Declaration"]))?.accelerator ?? null;
  const k0 = await declKey();
  // ── F5.3: Help → Keyboard Shortcuts opens the settings on Editor ─────────────────────────────
  await click(app, ["Help", "Keyboard Shortcuts"]);
  const keymapControl = page.getByRole("radiogroup", { name: "Shortcuts shown in menus" });
  await keymapControl.waitFor({ timeout: 5000 }).then(() => ok("F5.3 Help → Keyboard Shortcuts opens the settings on Editor"), () => fail("Help → Keyboard Shortcuts should show the Editor settings"));
  await keymapControl.getByText(k0 === "F12" ? "JetBrains" : "VS Code", { exact: true }).click().catch(() => fail("couldn't pick the other keymap"));
  if (await until("Go to Declaration's shortcut follows the keymap", async () => (await declKey()) !== k0, 2000)) ok(`F2.5 the keymap switch changes Go to Declaration's shortcut (${k0} → ${await declKey()})`);
  await page.keyboard.press("Escape");
  await until("the settings close", async () => (await keymapControl.count()) === 0, 3000);
  await click(app, ["File", "Settings…"]);
  await page.getByRole("dialog").filter({ hasText: "Shortcuts shown in menus" }).first().waitFor({ timeout: 5000 }).catch(() => {});
  check((await page.getByRole("dialog").count()) > 0, "F5.3 File → Settings… opens the settings (Linux: in File)");
  await page.keyboard.press("Escape");

  // ── F3.4: Switch Project… and Open Folder… ──────────────────────────────────────────────────
  await click(app, ["File", "Switch Project…"]);
  await page.getByText("Browse for a folder…").first().waitFor({ timeout: 5000 }).then(() => ok("F3.4 File → Switch Project… opens the folder switcher"), () => fail("Switch Project… should open the folder switcher"));
  await page.keyboard.press("Escape");
  await Bun.sleep(300);
  await click(app, ["File", "Open Folder…"]);
  await page.getByRole("dialog").first().waitFor({ timeout: 5000 }).then(() => ok("F3.4 File → Open Folder… opens the open dialog"), () => fail("Open Folder… should open the dialog"));
  await page.keyboard.press("Escape");
  await Bun.sleep(300);

  // ── F4.6: Run → Run Script → wait; checked; Stop Script lists it and stops it ───────────────
  await until("Run Script lists the scripts", async () => ((await item(app, ["Run", "Run Script"]))?.submenu ?? []).includes("wait"), 10000);
  await click(app, ["Run", "Run Script", "wait"]);
  if (await until("the script runs and its item is checked", async () => (await item(app, ["Run", "Run Script", "wait"]))?.checked, 10000)) ok("F4.6 Run → Run Script → wait starts it and its item is checked");
  check(((await item(app, ["Run", "Stop Script"]))?.submenu ?? []).includes("wait"), "F4.6 Stop Script lists the running script");
  await page.locator(".pv-bpanel").getByText("wait").first().waitFor({ timeout: 5000 }).then(() => ok("F4.6 the Scripts panel shows it"), () => fail("the Scripts panel should show the run"));
  await click(app, ["Run", "Stop Script", "wait"]);
  if (await until("the script stops", async () => (await item(app, ["Run", "Run Script", "wait"]))?.checked === false, 10000)) ok("F4.6 Run → Stop Script → wait stops it");

  // ── F4.7: two open projects in Window; picking the other switches and moves the mark ────────
  await until("Open Recent lists the other project", async () => ((await item(app, ["File", "Open Recent"]))?.submenu ?? []).length > 0, 10000);
  const recent = (await item(app, ["File", "Open Recent"]))!.submenu!;
  await click(app, ["File", "Open Recent", recent[0]!]);
  await until("Window lists two projects", async () => {
    const w = (await item(app, ["Window"]))!.submenu!;
    return w.includes("plain-app") && w.includes("repo-app");
  }, 15000);
  await until("repo-app is the checked one", async () => (await item(app, ["Window", "repo-app"]))?.checked, 10000);
  await until("the Git menu shows repo-app's branch", async () => !!(await app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById("git.branch")?.label === "Branch: main")), 15000);
  await click(app, ["Window", "plain-app"]);
  if (await until("Window → plain-app switches back and the mark moves", async () => (await item(app, ["Window", "plain-app"]))?.checked && !(await item(app, ["Window", "repo-app"]))?.checked, 15000)) ok("F4.7 Window → the other project switches to it and the mark moves");

  // ── F6 / OF1: ⌘W (Ctrl+W here) closes the tab while one is open, then the window ────────────
  // (the project switched back: its Code tabs and editor restored first)
  await page.locator(".pv-codev .cm-content").first().waitFor({ timeout: 10000 }).catch(() => fail("the Code view should come back with the project"));
  await Bun.sleep(1000);
  await until("Close Tab is enabled with Ctrl+W", async () => (await item(app, ["File", "Close Tab"]))?.accelerator === "Ctrl+W", 10000);
  check((await item(app, ["Window", "Close"]))?.accelerator === "Ctrl+Shift+W" || (await app.evaluate(({ Menu }) => {
    let acc: unknown = null;
    for (const m of Menu.getApplicationMenu()!.items) for (const i of m.submenu?.items ?? []) if (i.role === "close") acc = i.accelerator;
    return acc;
  })) === "Ctrl+Shift+W", "F6.1 Close Window moves to Ctrl+Shift+W while a tab is open");
  const tabs = async () => page.locator(".pv-codev .pv-codev__tab-name").count();
  const t0 = await tabs();
  await focusEditor(page);
  await press(app, "W", ["control"]);
  if (await until("Ctrl+W closes a tab", async () => (await tabs()) < t0, 5000)) ok(`F6.2 Ctrl+W closes the tab (${t0} → ${await tabs()}) and the window stays`);
  check(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length === 1), "F6.2 the window is still open");
  await click(app, ["File", "Close All Tabs"]);
  await until("no tab left: Close Window has Ctrl+W again", async () => (await item(app, ["File", "Close Tab"]))?.accelerator === null, 5000);
  const closed = app.waitForEvent("close", { timeout: 10000 }).then(() => true, () => false);
  await press(app, "W", ["control"]);
  check(await closed, "F6.2 with no tab Ctrl+W closes the window (the app quits)");
  apps.pop();
} catch (e) {
  if ((e as Error).message !== "done") fail(`crashed: ${(e as Error).stack ?? e}`);
} finally {
  await cleanup();
}
console.log(failures ? `\n${failures} failure(s)` : "\nall menu checks passed");
process.exit(failures ? 1 : 0);
