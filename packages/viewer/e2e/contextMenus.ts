/**
 * Right-click menus everywhere (CLAUDE.md's standing rule): each place opens its own menu, never
 * nothing or the browser's, and inside a dialog the menu renders in the dialog.
 * Starts its own dev server on the next-app fixture; VIEWER_URL + VIEWER_PASSWORD use a running one (e2e/session.ts).
 * Run: bun packages/viewer/e2e/contextMenus.ts
 * Browser: PW_CHROMIUM_PATH=<chromium binary>, otherwise Playwright's default lookup.
 */
import { chromium, type Locator, type Page } from "playwright-core";
import { fixtureLogin, openViewer, sessionFetch } from "./session.ts";

const url = await openViewer();
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page: Page = await browser.newPage({ viewport: { width: 1600, height: 950 }, httpCredentials: fixtureLogin(url) });
// the Details in front: the assistant is on the right by default
await page.addInitScript(() => localStorage.getItem("pervidere.agentOpen") ?? localStorage.setItem("pervidere.agentOpen", "false"));
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
let failed = 0;
const fail = (msg: string) => {
  console.error(`✖ ${msg}`);
  failed++;
  process.exitCode = 1;
};
const ok = (msg: string) => console.log(`✔ ${msg}`);
const check = (cond: boolean, msg: string) => (cond ? ok(msg) : fail(msg));

const list = (await (await sessionFetch(`${url}api/snapshots`)).json()) as { snapshots: { file: string; rootDir?: string; createdAt: string }[] };
const nextApp = list.snapshots.filter((x) => x.rootDir?.endsWith("next-app")).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
if (!nextApp) throw new Error("no next-app snapshot: run `bun run scan packages/fixtures/next-app --no-merge --out packages/fixtures/next-app/.explorer/snapshots` first");
await page.addInitScript((file) => {
  localStorage.setItem("pervidere.scanMerge", "false");
  if (!localStorage.getItem("pervidere.lastSnapshot")) localStorage.setItem("pervidere.lastSnapshot", JSON.stringify(file));
}, nextApp.file);
// a finished "e2e-out" run with a file link in its output, so the Scripts output's link menu and Clear show
await page.route(/\/api\/scripts\?/, async (route) => {
  const res = await route.fetch();
  const data = await res.json();
  if (data.scripts) {
    data.scripts["e2e-out"] = "echo out";
    data.runs = [{ id: "e2e-run", dir: data.dir, script: "e2e-out", command: "echo out", status: "exited", exitCode: 0, startedAt: Date.now() - 2000, endedAt: Date.now(), url: null }, ...(data.runs ?? [])];
  }
  await route.fulfill({ response: res, json: data });
});
await page.route(/\/api\/scripts\/log\?id=e2e-run/, (route) =>
  route.fulfill({ contentType: "application/x-ndjson", body: `${JSON.stringify({ type: "out", seq: 0, stream: "stderr", text: '{"level":"error","message":"boom in json","tenant":{"id":"t1"}}\nError: boom\n    at Page (src/app/page.tsx:3:5)\n' })}\n` }),
);
await page.goto(url);
await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 15000 });
await page.getByRole("tab", { name: /^Explorer/ }).waitFor();
await page.waitForTimeout(1500);

const menu = page.locator("[role=menu]").last();
/** Right-clicks `target` and checks the menu that opens holds `items` (by their text). */
/** After a start the code editor takes the focus once it has loaded, which closes a menu that is already open. */
const editorReady = () => page.waitForFunction(() => document.activeElement?.matches(".cm-content"), null, { timeout: 4000 }).catch(() => {});

async function expectMenu(what: string, target: Locator, items: (string | RegExp)[], opts: { inDialog?: boolean; position?: { x: number; y: number } } = {}) {
  if (await menu.isVisible()) await page.keyboard.press("Escape");
  try {
    await target.first().click({ button: "right", timeout: 5000, ...(opts.position ? { position: opts.position } : {}) });
  } catch {
    return fail(`${what}: not on screen`);
  }
  try {
    await menu.waitFor({ state: "visible", timeout: 3000 });
  } catch {
    return fail(`${what}: no menu opened`);
  }
  const text = (await menu.innerText()).replace(/\s+/g, " ");
  const missing = items.filter((i) => (typeof i === "string" ? !text.includes(i) : !i.test(text)));
  if (missing.length) return (await page.keyboard.press("Escape"), fail(`${what}: menu lacks ${missing.join(", ")} (has: ${text.slice(0, 200)})`));
  if (opts.inDialog && !(await menu.evaluate((el) => !!el.closest("[role=dialog]")))) return fail(`${what}: menu isn't inside the dialog`);
  ok(what);
  // (a person reads the menu first: Escape during its opening animation isn't one)
  await page.waitForTimeout(250);
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden", timeout: 2000 }).catch(async () => {
    const st = await page.evaluate(() => ({ menus: [...document.querySelectorAll("[role=menu]")].map((m) => [m.textContent?.slice(0, 40), (m as HTMLElement).dataset.state]), active: document.activeElement?.outerHTML.slice(0, 100) }));
    fail(`${what}: Escape didn't close the menu ${JSON.stringify(st)}`);
  });
}

// a message of the app (it goes by itself after 7 s)
await page.evaluate(() => (window as any).__pv.getState().notify("Attached `ENG-107` to `main`", "done", { label: "Undo", run: () => {} }));
await expectMenu("a message", page.locator(".pv-notice"), ["Undo", "Copy message", "Close"]);
await page.evaluate(() => (window as any).__pv.getState().notify(undefined));

// an element on the diagram, so the details and the breadcrumb show it
// (the Diagram is a right panel: open, whatever an earlier run left)
await page.evaluate(() => (window as any).__pv.getState().setPanel("diagram", true));
await page.locator('input[aria-label="Filter files"]').fill("HomePage");
await page.locator('[role=treeitem][data-id="app/page.tsx#HomePage"]').dragTo(page.locator(".react-flow__pane"), { targetPosition: { x: 300, y: 200 } });
await page.locator('.react-flow__node[data-id="app/page.tsx#HomePage"]').waitFor();
await page.locator('input[aria-label="Filter files"]').fill("");

// details panel: anywhere in it is the element's menu
await expectMenu("details panel (a section)", page.locator(':text-is("Render tree"):not([role=radio] *, [role=tab] *)').first(), ["Show code", "Copy", "Ask Claude about this"]);
// the diagram's breadcrumb
await expectMenu("diagram breadcrumb element", page.locator(`nav[aria-label="Where the element shown is"] button.pv-crumbs__seg`), ["Show details", "Copy"]);
// (its folders show while there is room: over the whole editor)
await page.evaluate(() => (window as any).__pv.getState().setDockMax(true));
await expectMenu("diagram breadcrumb folder", page.locator('nav[aria-label="Where the element shown is"] span.pv-crumbs__seg').nth(1), ["Copy"]);
await page.evaluate(() => (window as any).__pv.getState().setDockMax(false));
// the Projects panel (activity bar: Projects): a row, a repository's header, the empty area; then back to the files
await page.locator("[data-activity-bar]").getByRole("tab", { name: "Projects" }).click();
await page.locator('[data-projects-panel] [data-proj-item][data-state="screen"]').waitFor({ timeout: 15000 }).catch(() => {});
await expectMenu("Projects panel: the open project's row", page.locator('[data-projects-panel] [data-proj-item][data-state="screen"]'), ["Shown", "Copy", /Ask Claude about this (worktree|project)/]);
if (await page.locator("[data-projects-panel] [data-group]").count()) await expectMenu("Projects panel: a repository header", page.locator("[data-projects-panel] [data-group]"), ["Open main checkout", "New worktree…", "Copy", "Ask Claude about this project"]);
else console.log("· the fixture isn't in git: no repository header");
{
  const list = page.locator("[data-projects-panel] [role=tree]");
  const h = (await list.boundingBox())?.height ?? 40;
  await expectMenu("Projects panel: the empty area", list, ["Open folder…", "Show", "Read again"], { position: { x: 20, y: h - 6 } });
}
await page.locator("[data-activity-bar]").getByRole("tab", { name: /^Explorer/ }).click();
// the project switcher in the title bar
await expectMenu("project switcher", page.locator('[aria-haspopup="dialog"][aria-label^="Folder:"]'), ["Switch folder…", "Open package.json", "Copy"]);
// the switcher's list: the current project's row (named from its package.json), then Manage projects' rows (a dialog)
await page.keyboard.press(process.platform === "darwin" ? "Meta+o" : "Control+o");
const switcher = page.getByRole("dialog", { name: "Switch folder" });
await switcher.waitFor({ timeout: 5000 }).catch(() => {});
await expectMenu("folder switcher: current project", switcher.locator('[data-proj-item][data-state="screen"]'), ["Shown", "Read again", "Copy"], { inDialog: true });
await switcher.getByText("Manage projects…").click().catch(() => {});
const manage = page.getByRole("dialog", { name: "Projects" });
await manage.waitFor({ timeout: 5000 }).catch(() => {});
await expectMenu("Manage projects row (in its dialog)", manage.locator("[data-menu]").filter({ hasText: "fixture-next-app" }), ["Select", "Open package.json", "Copy", "Remove…"], { inDialog: true });
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
// the Explorer's section header
await expectMenu("Explorer section header", page.locator(".pv-xsection__head"), [/Collapse section|Expand section/]);
// the bottom panel: its tabs, the Scripts list and output
await page.keyboard.press(process.platform === "darwin" ? "Meta+j" : "Control+j");
await page.locator(".pv-bpanel__tab").first().waitFor({ timeout: 5000 }).catch(() => {});
if (await page.locator(".pv-bpanel__tab").count()) {
  await expectMenu("bottom panel tab", page.locator(".pv-bpanel__tab"), ["Minimize the panel"]);
  await page.locator(".pv-bpanel__tab", { hasText: "Scripts" }).click();
  await page.locator(".pv-scripts__row").first().waitFor({ timeout: 8000 }).catch(() => {});
  if (await page.locator(".pv-scripts__row").count()) {
    await expectMenu("script row", page.locator(".pv-scripts__row"), [/Run|Install|Stop/, "Copy command", "Open package.json"]);
    // a run's output as events (design A): a link opens in Code, an event has its own menu, Raw shows the text
    await page.locator(".pv-scripts__row", { hasText: "e2e-out" }).locator(".pv-scripts__pick").click();
    await page.locator(".pv-log .pv-log__ev").first().waitFor({ timeout: 5000 }).catch(() => {});
    await expectMenu("script output event", page.locator(".pv-log__ev--json .pv-log__head"), ["Expand", "Hide lines like this", "Copy", "Show in Raw", "Ask Claude about this error", "Clear output"]);
    await expectMenu("script output field chip", page.locator(".pv-log__ev--json .pv-log__rowfield"), ["Filter by tenant.id = t1"]);
    await page.locator(".pv-log__ev--error .pv-log__head").first().click();
    await expectMenu("script output link", page.locator(".pv-log .pv-runlog__link"), ["Open at line", "Copy path:line", "Open first app frame", "Clear output"]);
    const logBox = await page.locator(".pv-log").boundingBox();
    await expectMenu("script output, empty area", page.locator(".pv-log"), ["Copy all output", "Select all", "Clear output"], { position: { x: 40, y: Math.max(10, (logBox?.height ?? 40) - 8) } });
    // Raw is in the output's Filter menu
    const showRaw = async () => {
      await page.locator(".pv-scripts [data-filter-button]").click();
      await page.locator(".pv-filterchoice[data-value=raw]").click();
      await page.keyboard.press("Escape");
    };
    await expectMenu("the script's bar", page.locator(".pv-scripts__bar"), ["Copy command", "Clear output", "Dismiss this run"]);
    await showRaw();
    await expectMenu("script output, raw", page.locator(".pv-scripts__log"), ["Copy all output", "Clear output"]);
    await showRaw();
    await expectMenu("script row with a run", page.locator(".pv-scripts__row", { hasText: "e2e-out" }), ["Show output", "Copy command", "Clear output", "Dismiss this run"]);
    await page.locator(".pv-scripts__row", { hasText: "e2e-out" }).click({ button: "right" });
    await menu.getByText("Clear output").click();
    await page.waitForTimeout(200);
    if ((await page.locator(".pv-scripts").innerText()).includes("boom")) fail("Clear output left the output");
    else ok("Clear output empties the script output");
    // the Debug console: %c styles, a parsed stack's link has Open at line
    await page.locator(".pv-bpanel__tab", { hasText: "Debug" }).click();
    await page.evaluate(async () => {
      const path = "/src/lib/debugger.ts";
      const m = (await import(/* @vite-ignore */ path)) as { useDebugger: { setState: (s: unknown) => void } };
      const S = (v: string) => ({ t: "string" as const, v });
      m.useDebugger.setState({ console: [
        { seq: 9001, level: "log", args: [S("%cSTOP!"), S("color:red;font-size:48px")], time: 1 },
        { seq: 9002, level: "error", args: [S("Error: boom\n    at Page (src/app/page.tsx:3:5)\n    at Other (src/app/b.tsx:1:1)")], time: 2 },
      ] });
    });
    await page.locator(".pv-dbg__parsed .pv-log__head").first().click().catch(() => {});
    const big = await page.locator(".pv-dbg__fmt .pv-dbg__str", { hasText: "STOP!" }).evaluate((el) => getComputedStyle(el).fontSize).catch(() => "");
    if (big === "32px") ok("Debug console applies %c styles");
    else fail(`Debug console %c: font-size ${big || "not found"}`);
    await expectMenu("debug console link", page.locator(".pv-dbg__log .pv-runlog__link"), ["Open at line", "Copy path:line", "Copy console", "Clear console"]);
  } else fail("scripts list didn't load");
} else fail("bottom panel didn't open");
// Settings, a dialog: a theme tile's menu renders inside it; selected text gets Copy (the dialog's fallback)
await page.keyboard.press(process.platform === "darwin" ? "Meta+," : "Control+,");
await page.getByRole("dialog").waitFor();
const themes = page.getByRole("dialog").getByText(/^Themes?$|^Appearance$/).first();
if (await themes.count()) await themes.click().catch(() => {});
await page.locator(".pv-theme-tile").first().waitFor({ timeout: 5000 }).catch(() => {});
if (await page.locator(".pv-theme-tile").count()) await expectMenu("theme tile (in the Settings dialog)", page.locator(".pv-theme-tile"), ["Apply", "Duplicate", "Export file"], { inDialog: true });
else fail("no theme tiles in Settings");
// a custom theme's editor: the Interface sample (tabs, hexagon, message) has its group's menu
await page.getByRole("dialog").getByRole("button", { name: /^New theme from/ }).click();
await expectMenu("theme editor: Interface sample", page.locator('[data-theme-sample="Interface"]'), ["Reset Interface colours"], { inDialog: true });
await expectMenu("theme editor: Shape", page.getByRole("dialog").getByRole("radio", { name: "Round" }), ["Use Simple", "Use Round", "Copy", "Reset Shape to the default"], { inDialog: true });
await expectMenu("theme editor: its bar of buttons", page.locator("[role=dialog] [data-dialog-actions]"), ["Save", "Cancel", "Duplicate", "Export file", "Copy", "Delete"], { inDialog: true });
await expectMenu("a dialog's edge", page.locator('[role=dialog] .pv-dialog-edge[data-edge="right"]'), ["Reset the width", "Reset the height"], { inDialog: true });
await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
await page.getByRole("dialog").getByRole("button", { name: "Delete for good?" }).click();
const para = page.getByRole("dialog").locator("p, label").filter({ hasText: /\w{4,}/ }).first();
await para.evaluate((el) => {
  const r = document.createRange();
  r.selectNodeContents(el);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(r);
});
await expectMenu("selected text in a dialog", para, ["Copy", "Ask Claude about selection"], { inDialog: true });
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
// quick open (⌘P): a scanned file row is an element (the shared menu), a command row and the empty list have the palette's own
const quickOpen = async (text: string) => {
  await page.keyboard.press(process.platform === "darwin" ? "Meta+p" : "Control+p");
  await page.locator(".pv-quickopen input").waitFor({ timeout: 5000 }).catch(() => {});
  await page.locator(".pv-quickopen input").fill(text).catch(() => {});
  await page.waitForTimeout(200);
};
await quickOpen("page");
await expectMenu("quick open: file row", page.locator(".pv-quickopen .pv-codev__palette-item"), ["Show file code", "Copy"]);
await quickOpen(">");
await expectMenu("quick open: command row", page.locator(".pv-quickopen .pv-codev__palette-item"), ["Run command", "Copy"]);
await quickOpen("zzqqxxnomatch");
await expectMenu("quick open: empty list", page.locator(".pv-quickopen .pv-codev__palette-empty"), ["Go to file…", "Go to line…", "Close"]);
await page.keyboard.press("Escape");
// a link outside any menu of its own: Open link / Copy link (the window's fallback)
await page.evaluate(() => {
  const a = document.createElement("a");
  a.href = "https://example.com/";
  a.textContent = "an outside link";
  a.id = "pv-e2e-link";
  Object.assign(a.style, { position: "fixed", left: "700px", top: "500px", zIndex: "9999", background: "white" });
  document.body.appendChild(a);
});
await expectMenu("a web link (fallback)", page.locator("#pv-e2e-link"), ["Open link", "Copy link"]);

await page.evaluate(() => document.getElementById("pv-e2e-link")?.remove());
// Live preview's address bar (design D): the field, a named address's chip, a suggestion row, the frame-size switch, ⋯
await page.evaluate(() => {
  const st = (window as any).__pv.getState();
  const root = st.snapshot.rootDir;
  localStorage.setItem(`pervidere.previewAddresses:${root}`, JSON.stringify([{ id: "pl", name: "PL", url: "http://127.0.0.1:9", tag: 1 }, { id: "cz", name: "CZ", url: "http://127.0.0.1:8", connect: "http://localhost:8", tag: 2 }]));
  localStorage.setItem(`pervidere.previewAddress:${root}`, JSON.stringify("pl"));
  localStorage.setItem(`pervidere.previewTarget:${root}`, JSON.stringify("http://127.0.0.1:9"));
});
await page.reload();
await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 15000 });
await editorReady();
await page.evaluate(() => (window as any).__pv.getState().setViewMode("preview"));
await page.locator(".pv-addr").waitFor({ timeout: 5000 }).catch(() => {});
await expectMenu("live preview: address field", page.locator(".pv-addr__show"), ["Reload", "Hard reload", "Switch to", "Edit address", "Edit “PL”…", "Size", "Logins", "Copy", "Clear cookies and storage"]);
await expectMenu("live preview: saved logins key", page.getByRole("button", { name: "Save a login for this address" }), ["Save a login…"]);
await expectMenu("live preview: address chip", page.locator(".pv-addr > .pv-addr__chip"), ["Edit…", "Duplicate", "New address…", "Copy", "Delete"]);
await expectMenu("live preview: tools row", page.locator(".pv-preview__toolrow"), ["Reload"], { position: { x: 200, y: 3 } });
await expectMenu("live preview: Outline", page.getByRole("toolbar", { name: "Live preview tools" }).getByRole("button", { name: /^Outline/ }), [/Changed components/, "All components", "None"]);
await expectMenu("live preview: frame size", page.locator('[aria-label="Frame size"] [role=radio]').nth(1), ["Fit the pane", "Phone", /Responsive \(\d+ × \d+\)/, "Turn to landscape"]);
// phone: the picker (popular phones by brand) · turn · copy the size; responsive: widths · fill/swap · copy · fit
await page.locator('[aria-label="Frame size"] [role=radio]').nth(1).click().catch(() => {});
await expectMenu("live preview: phone picker", page.locator(".pv-addr__device"), [/Apple/i, "iPhone 16 / 15 / 15 Pro", /Google/i, /Samsung/i, "Turn to landscape", "Copy size"]);
await page.locator('[aria-label="Frame size"] [role=radio]').nth(2).click().catch(() => {});
await expectMenu("live preview: responsive size", page.locator(".pv-addr__resp"), ["Small phone", "Tablet", "Desktop", "Swap width and height", "Copy size", "Fit the pane"], { position: { x: 54, y: 10 } });
await page.locator('[aria-label="Frame size"] [role=radio]').nth(0).click().catch(() => {});
await page.locator(".pv-addr__show").click().catch(() => {});
await expectMenu("live preview: suggestion row", page.locator(".pv-addr__row"), ["Go", "Copy address"]);
await page.locator(".pv-addr__show, .pv-addr__input").first().click().catch(() => {});
await expectMenu("live preview: address in the suggestions", page.locator(".pv-addr__drop .pv-addr__chip >> text=CZ"), ["Switch to CZ", "Edit…", "Delete"]);
await page.keyboard.press("Escape");
await page.getByRole("button", { name: /^More: hard reload/ }).click().catch(() => fail("live preview: ⋯ button not on screen"));
try {
  await menu.waitFor({ state: "visible", timeout: 3000 });
  const t = await menu.innerText();
  if (!/Hard reload/.test(t) || !/Clear cookies and storage/.test(t) || !/Fit the pane/.test(t)) fail(`live preview: ⋯ menu lacks entries (has ${t.slice(0, 120)})`);
  else ok("live preview: ⋯ menu");
  await page.keyboard.press("Escape");
} catch {
  fail("live preview: ⋯ opened no menu");
}

// the file view switch (Code · Render tree · Call tree of the open file) and the notice when a file has no such view
await page.keyboard.press("Escape");
await page.evaluate(() => {
  const ex = (window as any).__pv.getState();
  ex.setFileView("code");
  ex.setViewMode("code");
  (window as any).__pvCode.openCode({ file: "lib/format.ts", line: 1 });
});
await page.locator(".pv-codev__tab-name", { hasText: "format.ts" }).first().waitFor({ timeout: 5000 }).catch(() => fail("editor: format.ts didn't open"));
await page.waitForTimeout(300);
await expectMenu("editor: file view switch", page.locator(".pv-fileview-switch"), ["Code", "Render tree", "Call tree", "Open App Root in the Render Tree", /Show Diagram|Hide Diagram/, /Show Live preview|Hide Live preview/]);
// the switch ends the file's path row in every view, and always names the view shown
for (const [view, name] of [["code", "Code"], ["tree", "Render tree"], ["calls", "Call tree"]] as const) {
  await page.evaluate((v) => {
    (window as any).__pvCode.openCode({ file: "components/TodoItem.tsx", line: 9 });
    (window as any).__pv.getState().setFileView(v);
  }, view);
  const chosen = page.locator(".pv-codev__path .pv-fileview-switch").getByRole("radio", { checked: true });
  await chosen.filter({ hasText: name }).waitFor({ timeout: 5000 }).catch(() => {});
  const end = await page.locator(".pv-codev__path").first().evaluate((row) => row.getBoundingClientRect().right - row.querySelector(".pv-fileview-switch")!.getBoundingClientRect().right);
  check((await chosen.innerText().catch(() => "")).includes(name) && end >= 0 && end < 16, `editor: the view switch ends the path row and names ${name}`);
}
await page.evaluate(() => {
  (window as any).__pv.getState().setFileView("code");
  (window as any).__pvCode.openCode({ file: "lib/format.ts", line: 1 });
});
await page.waitForTimeout(300);
await page.evaluate(() => (window as any).__pv.getState().setFileView("tree"));
await expectMenu("editor: no render tree notice", page.locator(".pv-fileview__notice"), ["Stay on Code", "Copy message"]);
// format.ts calls nothing: its Call tree is off the same way
check(await page.locator(".pv-fileview-switch").getByRole("radio", { name: "Call tree" }).isDisabled(), "editor: Call tree disabled for a file that calls nothing");
await page.evaluate(() => (window as any).__pv.getState().setFileView("calls"));
check((await page.locator(".pv-fileview__notice").innerText()).includes("format.ts calls nothing of the project's or a library's: it has no call tree"), "editor: the notice says format.ts calls nothing");
await expectMenu("editor: no call tree notice", page.locator(".pv-fileview__notice"), ["Stay on Code", "Copy message"]);
await page.evaluate(() => (window as any).__pv.getState().setFileView("code"));

// the right dock: a panel's name, the dock's edge, the sash between the two panels
await page.evaluate(() => {
  const ex = (window as any).__pv.getState();
  ex.setPanel("diagram", true);
  ex.setPanel("preview", true);
});
await expectMenu("dock: Diagram panel name", page.locator('.pv-dock__panel[data-panel="diagram"] .pv-dock__title'), ["Hide Diagram", "Hide Live preview", "Reset the Panel Width"]);
// L2: the Live preview has no strip of its own: its menu is on the address bar row (its empty space), its close at the row's end
check((await page.locator('.pv-dock__panel[data-panel="preview"] .pv-dock__title').count()) === 0, "dock: the Live preview has no title strip (L2)");
await expectMenu("dock: Live preview address bar row", page.locator('.pv-dock__panel[data-panel="preview"] .pv-preview__bar'), ["Reload", "Hide Live preview", "Hide Diagram", "Reset the Panel Width"], { position: { x: 4, y: 4 } });
check(await page.locator('.pv-dock__panel[data-panel="preview"] .pv-preview__bar').getByRole("button", { name: /^Hide Live preview/ }).isVisible(), "dock: the Live preview's close is on its address bar row (L2)");
await expectMenu("dock: its edge", page.locator(".pv-dock__sash"), ["Reset the Panel Width", "Hide Diagram", "Hide Live preview"]);
await expectMenu("dock: between the panels", page.locator(".pv-dock__hsash"), ["Share the Height Equally", "Hide Diagram", "Hide Live preview"]);
await page.evaluate(() => (window as any).__pv.getState().setPanel("preview", false));

// IDE-58 / IDE-59: Show details brings the Details in front of the assistant's tab; Show file code opens the Code view, no dialog
const pickIn = async (id: string, item: RegExp) => {
  await page.locator(`.pv-filetree [data-id="${id}"]`).first().click({ button: "right" });
  await menu.getByRole("menuitem", { name: item }).first().click();
};
const target = await page.evaluate(() => {
  const st = (window as any).__pv.getState();
  st.setDetailsOpen(true);
  st.setFileView("tree");
  st.setTreeView("project");
  return (Object.values(st.snapshot.nodes) as any[]).find((n) => n.kind === "module" && /^app\/page\.tsx$|^src\/app\/page\.tsx$/.test(n.filePath)).id as string;
});
await page.evaluate((id) => (window as any).__pv.getState().inspect(id), target);
await page.waitForTimeout(400);
const sideTitle = (view: string) => page.locator(`[data-container="right"] [data-view-title="${view}"]`).first();
await page.locator('[data-rail] [role=tab][data-view="claude"]').click();
await sideTitle("claude").waitFor({ timeout: 3000 }).catch(() => {});
check(!(await sideTitle("details").isVisible()), "the assistant is in front");
await pickIn(target, /^Show details/);
await page.waitForTimeout(400);
check(await sideTitle("details").isVisible(), "IDE-58 Show details brings the Details in front");
await page.evaluate(() => (window as any).__pv.getState().setDetailsOpen(false));
await pickIn(target, /^Show details/);
await page.waitForTimeout(400);
check(await sideTitle("details").isVisible(), "IDE-58 Show details opens the folded sidebar");
await pickIn(target, /^Show file code/);
await page.waitForTimeout(600);
const after = await page.evaluate(() => ({ view: (window as any).__pv.getState().viewMode, file: (window as any).__pvCode.useCodeEditor.getState().active, dialogs: document.querySelectorAll("[role=dialog]").length }));
check(after.view === "code" && after.file === target && after.dialogs === 0, `IDE-59 Show file code opens the file in the Code view (${JSON.stringify(after)})`);
// R4: the sidebar's title, and its rail
await expectMenu("sidebar: the view's title", sideTitle("details"), ["Details", "Claude", "Minimize the sidebar"]);
await expectMenu("sidebar: a rail icon", page.locator('[data-rail] [role=tab][data-view="claude"]'), ["Show Details", "Show Claude", "Move to", "Hide the icon rail"]);

// the status bar's warnings (a formatter failing on a file): the chip, then a row in its dropdown
await page.keyboard.press("Escape");
await page.evaluate(() => (window as any).__pvWarn({ key: "format:e2e", title: "Prettier couldn't format payments.json", detail: "error: Expected \")\"", file: "app/page.tsx", source: "Prettier" }));
await expectMenu("status bar: warnings chip", page.locator(".pv-status__warnings"), ["Show warnings", "Copy all warnings", "Clear all warnings"]);
await page.locator(".pv-status__warnings").click().catch(() => fail("status bar: warnings chip not on screen"));
await page.locator(".pv-warnings__row").first().waitFor({ timeout: 3000 }).catch(() => fail("status bar: warnings dropdown didn't open"));
if (!(await page.locator(".pv-warnings__detail").first().innerText().catch(() => "")).includes("Expected")) fail("status bar: warning row lacks its details");
await expectMenu("status bar: warning row", page.locator(".pv-warnings__row"), ["Open page.tsx", "Copy", "Ask Claude about this warning", "Dismiss"]);
await page.keyboard.press("Escape");

// the desktop app's update (the web server has none: its answer is the page's own here): Settings, chip, dialog
{
  const release = { version: "99.0.0", page: "https://github.com/holyvader/pervidere/releases", size: 160_000_000, changelog: "## 99.0.0\n- New: A test release\n  With details.\n" };
  await page.route(/\/api\/app-update/, (route) => route.fulfill({ json: { supported: true, phase: "available", version: "0.8.0", release, checkedAt: Date.now() } }));
  await page.reload();
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 15000 });
  await editorReady();
  const chip = page.locator('[data-testid="update-chip"]');
  await chip.waitFor({ timeout: 10000 }).catch(() => fail("update: no status bar chip"));
  await expectMenu("status bar: update chip", chip, ["Show the update", "Check again", "Open release page", "Update settings…", "Skip this version"]);
  await page.keyboard.press("Escape");
  await chip.click().catch(() => {});
  await page.locator('[data-testid="app-update"]').waitFor({ timeout: 5000 }).catch(() => fail("update: the chip didn't open the dialog"));
  await expectMenu("update: a change", page.locator("[data-whats-new-row] button"), ["Show details", "Copy", "Ask Claude about this change"], { inDialog: true });
  await expectMenu("update: the dialog", page.getByRole("dialog").getByText("Pervidere 99.0.0 is available"), ["Check again", "Skip this version"], { inDialog: true });
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.evaluate(() => (window as any).__pv.getState().setSettingsOpen(true, "Updates"));
  await expectMenu("settings: update row", page.locator('[data-setting="update-now"]'), ["Check for updates now", "Copy setting name"], { inDialog: true });
  await page.unroute(/\/api\/app-update/);
  await page.reload();
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 15000 });
  await editorReady();
}

// Settings › Updates, the What changed chip and dialog
await page.keyboard.press("Escape");
await page.evaluate(() => (window as any).__pv.getState().setSettingsOpen(true, "Updates"));
await expectMenu("settings: Target branch row", page.locator('[data-setting="what-changed-target"]'), ["Reset to default", "Copy setting name"], { inDialog: true });

// Settings › Editor › Code font: the fonts of this computer; the one picked is the code's, the menu goes back to the app's
await page.keyboard.press("Escape");
await page.context().grantPermissions(["local-fonts"]);
await page.evaluate(() => (window as any).__pv.getState().setSettingsOpen(true, "Editor"));
{
  const font = page.getByRole("combobox", { name: "Code font", exact: true });
  const codeFont = () => page.evaluate(() => document.documentElement.style.getPropertyValue("--pv-code-font"));
  const mono = font.locator('optgroup[label="Code fonts"] option');
  await mono.first().waitFor({ state: "attached", timeout: 10000 }).catch(() => fail("IDE-86 the code font's list has this computer's fixed-width fonts"));
  const name = (await mono.first().textContent())!;
  await font.selectOption(name);
  check((await codeFont()).startsWith(`"${name}"`), `IDE-86 the font picked is the code's (${name}, ${await mono.count()} code fonts, ${await font.locator('optgroup[label="Other fonts"] option').count()} others)`);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  await expectMenu("settings: Code font row", page.locator('[data-setting="code-font"]'), ["Reset to default", "Copy setting name"], { inDialog: true });
  await font.focus();
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menuitem", { name: "Reset to default" }).click();
  check((await codeFont()) === "", "Code font: ⇧F10 opens its menu, Reset gives the app's font again");
}
await page.keyboard.press("Escape");
await page.evaluate(() => (window as any).__pv.getState().setSettingsOpen(true, "Updates"));
{
  const sh = (...args: string[]) => Bun.spawnSync(["git", ...args], { cwd: new URL("../../..", import.meta.url).pathname }).stdout.toString().trim();
  const branch = sh("rev-parse", "--abbrev-ref", "HEAD");
  const from = sh("rev-parse", "HEAD~2");
  const to = sh("rev-parse", "HEAD");
  const dir = await page.evaluate(() => (window as any).__pv.getState().snapshot?.rootDir as string);
  await page.evaluate(
    ([dir, branch, from, to]) => {
      localStorage.setItem(`pervidere.syncLast:${dir}`, JSON.stringify({ dir, branch, from, to, target: branch, count: 2, at: Date.now() }));
      localStorage.setItem("pervidere.whatChangedTarget", JSON.stringify(branch));
    },
    [dir, branch, from, to],
  );
  await page.reload();
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 15000 });
  await editorReady();
  const chip = page.locator('[data-testid="sync-chip"]');
  await chip.waitFor({ timeout: 15000 }).catch(() => fail("What changed: no status bar chip for the kept sync"));
  await expectMenu("status bar: What changed chip", chip, ["Show what changed", "Show all 2 on diagram", "Open in Git log", "Dismiss"]);
  await chip.click().catch(() => {});
  await page.locator('[data-testid="what-changed"]').waitFor({ timeout: 5000 }).catch(() => fail("What changed: the chip didn't open the dialog"));
  if (branch !== "HEAD") {
    await page.locator("[data-sync-commit]").first().waitFor({ timeout: 8000 }).catch(() => fail("What changed: no commits listed"));
    await expectMenu("What changed: a commit", page.locator("[data-sync-commit]"), ["Show on diagram", "Show in Git log", "Copy", "Ask Claude about this commit"], { inDialog: true });
  }
  await expectMenu("What changed: the dialog", page.getByRole("dialog").getByText(/brought \d+ new commit/), ["Show all", "Open in Git log", "What changed settings…", "Dismiss"], { inDialog: true });
  await page.keyboard.press("Escape");
  await page.evaluate((dir) => localStorage.removeItem(`pervidere.syncLast:${dir}`), dir);
}

// the window never scrolls (lib/pinShell.ts): a scroll by code on the page, #root or the shell is undone
await page.keyboard.press("Escape");
const slid = await page.evaluate(async () => {
  const boxes = [document.scrollingElement!, document.getElementById("root")!, document.querySelector("[data-shell]")!];
  // something past the shell's edge (as a panel's content can be), brought into view by code
  const tall = document.createElement("div");
  tall.style.cssText = "height:1200px;flex-shrink:0";
  boxes[2].append(tall);
  tall.scrollIntoView({ block: "end" });
  for (const b of boxes) b.scrollTop = 400;
  await new Promise((r) => setTimeout(r, 100));
  const at = boxes.map((b) => b.scrollTop).concat([Math.round(document.querySelector("[data-shell]")!.getBoundingClientRect().top)]);
  tall.remove();
  return at;
});
if (slid.every((n) => n === 0)) ok("the window doesn't scroll past the app");
else fail(`the window scrolled: ${slid.join(", ")}`);

if (errors.length) fail(`page errors: ${errors.join(" | ")}`);
console.log(failed ? `${failed} failed` : "all right-click checks passed");
await browser.close();
