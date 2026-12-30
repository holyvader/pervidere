/**
 * Headless smoke test of the viewer.
 * Starts its own dev server on the next-app fixture; VIEWER_URL + VIEWER_PASSWORD use a running one (e2e/session.ts).
 * Run: bun packages/viewer/e2e/smoke.ts [outDir]
 * Browser: PW_CHROMIUM_PATH=<chromium binary>, otherwise Playwright's default lookup.
 */
import { chromium } from "playwright-core";
import { fixtureLogin, openViewer, sessionFetch, trustWhenAsked } from "./session.ts";

const url = await openViewer();
const outDir = process.argv[2];
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 }, httpCredentials: fixtureLogin(url) });
// the Details in front: the assistant is on the right by default
await page.addInitScript(() => localStorage.getItem("pervidere.agentOpen") ?? localStorage.setItem("pervidere.agentOpen", "false"));
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

const fail = (msg: string) => {
  console.error(`✖ ${msg}`);
  process.exitCode = 1;
};

// A server without snapshots shows the welcome screen, never the diagram: say why up front.
const list = (await (await sessionFetch(`${url}api/snapshots`)).json()) as { dir: string; snapshots: unknown[] };
if (!list.snapshots.length)
  throw new Error(`the server has no snapshots in ${list.dir}: PERVIDERE_SNAPSHOTS is relative to the repo root (packages/fixtures/next-app/.explorer/snapshots), and run \`bun run scan packages/fixtures/next-app --no-merge --out packages/fixtures/next-app/.explorer/snapshots\` first`);

// The app reads the open project again on start (a quiet refresh that replaces the snapshot and
// deletes older ones): keep it unmerged, as the test needs files holding declarations.
// Earlier runs open react-app from the UI into the same folder: start from next-app's newest snapshot.
const nextApp = (list.snapshots as { file: string; rootDir?: string; createdAt: string }[])
  .filter((x) => x.rootDir?.endsWith("next-app"))
  .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
if (!nextApp) throw new Error("no next-app snapshot: run `bun run scan packages/fixtures/next-app --no-merge --out packages/fixtures/next-app/.explorer/snapshots` first");
// (only before the app has stored its own: a reload later must keep what it shows)
await page.addInitScript((file) => {
  localStorage.setItem("pervidere.scanMerge", "false");
  if (!localStorage.getItem("pervidere.lastSnapshot")) localStorage.setItem("pervidere.lastSnapshot", JSON.stringify(file));
}, nextApp.file);
await trustWhenAsked(page);
await page.goto(url);
// It opens the last snapshot shown (set above).
const store = <T,>(read: string) => page.evaluate((r) => new Function("s", `return ${r}`)((window as any).__pv.getState()), read) as Promise<T>;
await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 15000 });
if (!(await store<string>("s.snapshot.rootDir")).endsWith("next-app")) throw new Error("next-app's snapshot didn't open");
// …and lets that refresh finish (it starts within a moment of the page), so the snapshot isn't swapped mid-test
for (let t = 0, seen = false; t < 120; t++) {
  const phase = await store<string | undefined>("s.scan?.phase");
  if (phase) seen = true;
  if ((seen && ["typed", "failed", "cancelled"].includes(phase!)) || (!seen && t >= 10)) break;
  await page.waitForTimeout(500);
}
await page
  .waitForFunction(() => !!(window as any).__pv.getState().snapshot?.nodes["components/TodoItem.tsx#TodoItem"], null, { timeout: 15000 })
  .catch(() => {
    throw new Error("the snapshot merged single-declaration files: scan with `--no-merge`");
  });
// the Diagram is a right panel beside the editor: open (whatever an earlier run left)
await page.evaluate(() => (window as any).__pv.getState().setPanel("diagram", true));
await page.getByText("Drag from the Project tree").waitFor();
// Adding goes through the Project tree, or the diagram's own Add elements (Space; e2e/welcome.ts adds with it).
// The left activity bar: Explorer, Search, Changes, Scripts, Settings.
await page.getByRole("tab", { name: /^Explorer/ }).waitFor();
await page.getByRole("tab", { name: /^Changes/ }).waitFor();
// Rows are dragged onto the canvas (no + on them).
const addFromTree = async (filter: string, id: string) => {
  await page.locator('input[aria-label="Filter files"]').fill(filter);
  await page.locator(`[role=treeitem][data-id="${id}"]`).dragTo(page.locator(".react-flow__pane"), { targetPosition: { x: 300, y: 200 } });
};
if ((await page.locator(".pv-tree__add").count()) !== 0) fail("tree rows must have no +");
await page.locator(".react-flow__pane").click({ position: { x: 20, y: 20 } });
await page.keyboard.press(" ");
await page.locator(".pv-add").waitFor({ timeout: 3000 }).catch(() => fail("Space must open Add elements"));
await page.keyboard.press("Escape");
await page.locator(".pv-add").waitFor({ state: "hidden", timeout: 3000 }).catch(() => fail("Escape must close Add elements"));
await addFromTree("HomePage", "app/page.tsx#HomePage");
// One element dropped is selected: the details panel opens.
await page.locator('.react-flow__node[data-id="app/page.tsx#HomePage"]').waitFor();
// (its Render tree section, not the editor's view of that name)
const detailsSection = page.locator(':text-is("Render tree"):not([role=radio] *, [role=tab] *)');
await detailsSection.first().waitFor({ timeout: 5000 }).catch(() => {});
if ((await detailsSection.count()) === 0) fail("details panel did not open");
// A declaration comes with its file (Settings → "Add with their file"): drawn as the file's row.
if ((await page.locator('.react-flow__node-frame[data-id="app/page.tsx"]').count()) !== 1) fail("adding a component must draw it in its file");
if ((await store<string[]>("s.visible")).length !== 2) fail("adding a component must draw it and its file only");

// One level at a time from the node's actions — in the details panel now, none on the node's hover.
const nodeActions = page.getByRole("toolbar", { name: "Node actions" });
await page.locator('.react-flow__node[data-id="app/page.tsx#HomePage"]').hover();
if ((await page.locator('.react-flow__node[data-id="app/page.tsx#HomePage"]').getByRole("button", { name: /^Renders \(/ }).count()) !== 0) fail("the node shows no expand actions on hover");
if ((await page.locator('.react-flow__node[data-id="app/page.tsx#HomePage"]').getByRole("button", { name: "Show the code" }).count()) !== 1) fail("the node's tab shows its code button");
await nodeActions.getByRole("button", { name: /^Renders \(/ }).click();
await page.waitForTimeout(600);
const onCanvas = await store<number>("s.visible.length");
if (!(onCanvas > 2)) fail(`expected expansion to add nodes, got ${onCanvas}`);
if ((await nodeActions.getByRole("button", { name: "Show the render tree" }).count()) + (await store<number>("s.visible.length")) === 0) fail("the render tree should be offered");
if (outDir) await page.screenshot({ path: `${outDir}/smoke.png` });

if ((await page.locator('.react-flow__node[data-id="ext:react"]').count()) !== 0) fail("react should be hidden by default");
// Read-only diagram: no handle can start a connection.
if ((await page.locator(".react-flow__handle.connectable").count()) !== 0) fail("handles must not be connectable");

// A file dropped comes with everything it declares: TodoItem in a frame of its file.
// Folders are nodes of their own: never drawn automatically around files.
await addFromTree("TodoItem", "components/TodoItem.tsx");
await page.locator('.react-flow__node[data-id="components/TodoItem.tsx#TodoItem"]').waitFor({ state: "attached" });
await page.locator('.react-flow__node-frame[data-id="components/TodoItem.tsx"]').waitFor({ state: "attached" });
if ((await page.locator('.react-flow__node[data-id^="dir:"]').count()) !== 0) fail("no folder should be drawn around the file");

const frame = page.locator('.react-flow__node[data-id="components/TodoItem.tsx"]');
const card = page.locator('.react-flow__node[data-id="components/TodoItem.tsx#TodoItem"]');
await page.getByRole("button", { name: "Fit everything" }).click();
await page.waitForTimeout(500);

// A file's only element is placed automatically and can't be dragged: dragging it pans instead.
{
  const f0 = (await frame.boundingBox())!;
  const c0 = (await card.boundingBox())!;
  await page.mouse.move(c0.x + 40, c0.y + 12);
  await page.mouse.down();
  await page.mouse.move(c0.x + 140, c0.y + 80, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  const f1 = (await frame.boundingBox())!;
  const c1 = (await card.boundingBox())!;
  if (Math.abs(c1.x - f1.x - (c0.x - f0.x)) > 1 || Math.abs(c1.y - f1.y - (c0.y - f0.y)) > 1) fail("the only element in a file should not move inside it");
  await page.getByRole("button", { name: "Fit everything" }).click();
  await page.waitForTimeout(500);
}

// …and a frame's content area acts as empty canvas: a click there clears the selection.
{
  // (select something first, so there's a selection to clear)
  await card.click();
  await page.getByRole("button", { name: "Fit everything" }).click();
  await page.waitForTimeout(400);
  const room = (await page.locator('.react-flow__node[data-id="components/TodoItem.tsx"] .pv-frame__room').boundingBox())!;
  await page.mouse.click(room.x + 6, room.y + room.height - 5);
  await page.waitForTimeout(200);
  const sel = await page.evaluate(() => (window as unknown as { __pv: { getState: () => { selection: string[] } } }).__pv.getState().selection);
  if (sel.length) fail(`clicking a frame's content should clear the selection, got ${JSON.stringify(sel)}`);
}

// Selecting highlights related nodes and edges; the rest fades.
await card.click();
await page.waitForTimeout(200);
if ((await page.locator(".pv-canvas[data-selection]").count()) !== 1) fail("selection should mark the canvas");
if ((await page.locator(".react-flow__node.pv-related").count()) === 0) fail("selecting should highlight related nodes");

// Right-click: actions and relations (e.g. "Components rendering it"), each listing related
// elements, with "Show all" first (it asks before adding many).
// Relations sit under Uses ▸ / Used by ▸. The menu has the shared groups: Show details first,
// Copy ▸ and Show in ▸, Remove last.
await card.click({ button: "right" });
{
  const items = await page.getByRole("menuitem").allInnerTexts();
  if (!/^Show details/.test(items[0] ?? "")) fail(`the element menu should start with Show details, got ${items[0]}`);
  if (!/Remove/.test(items.at(-1) ?? "")) fail(`the element menu should end with Remove, got ${items.at(-1)}`);
  if (!items.some((t) => /^Copy/.test(t)) || !items.some((t) => /^Show in/.test(t))) fail("the element menu should have Copy ▸ and Show in ▸");
}
await page.getByRole("menuitem", { name: /^Used by/ }).hover();
await page.waitForTimeout(300);
await page.getByRole("menuitem", { name: /^Components rendering it/ }).hover();
await page.waitForTimeout(300);
if ((await page.getByRole("menuitem", { name: /^Show all|^All shown/ }).count()) === 0) fail("relation menus should offer Show all");
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");

// ⇧F10 opens the selected element's menu from the keyboard
await page.locator(".react-flow__pane").click({ position: { x: 5, y: 5 }, force: true }).catch(() => {});
await card.click();
await page.keyboard.press("Shift+F10");
await page.waitForTimeout(200);
if ((await page.getByRole("menuitem", { name: /^Show details/ }).count()) === 0) fail("⇧F10 should open the selected element's menu");
await page.keyboard.press("Escape");

// The empty diagram has a menu of its own (fit, re-layout, select all…)
{
  const pane = await page.locator(".react-flow__pane").boundingBox();
  if (pane) await page.mouse.click(pane.x + pane.width - 30, pane.y + pane.height / 2, { button: "right" });
  await page.waitForTimeout(200);
  if ((await page.getByRole("menuitem", { name: /^Fit everything/ }).count()) === 0) fail("a right-click on the empty diagram should open its menu");
  await page.keyboard.press("Escape");
}

// Dragging inside a frame's empty room pans the diagram.
const room = page.locator('.react-flow__node-frame[data-id="components/TodoItem.tsx"] .pv-frame__room').first();
const rb = await room.boundingBox();
const viewport = () => page.evaluate(() => document.querySelector(".react-flow__viewport")!.getAttribute("style"));
if (rb) {
  const v0 = await viewport();
  await page.mouse.move(rb.x + 6, rb.y + 6);
  await page.mouse.down();
  await page.mouse.move(rb.x + 106, rb.y + 56, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(200);
  if ((await viewport()) === v0) fail("dragging inside a frame should pan the diagram");
}

// Right-click on the empty canvas opens nothing (quick add is off).
await page.locator(".react-flow__pane").click({ button: "right", position: { x: 30, y: 120 } });
await page.waitForTimeout(200);
if ((await page.getByLabel("Filter elements").count()) !== 0) fail("a right-click on empty space must not open the picker");

// The activity bar: Changes without a comparison lists your changes (against HEAD), and below, what
// to compare with; the active icon again folds the panel.
await page.getByRole("tab", { name: /^Changes/ }).click();
await page.getByRole("radiogroup", { name: "Compare the files with" }).waitFor();
await page.getByRole("button", { name: "Compare a branch or pull request" }).click();
await page.getByText("Compare with").first().waitFor();
await page.getByRole("tab", { name: /^Changes/ }).click();
if (await store<boolean>("s.treeOpen")) fail("the active view's icon should fold the panel");
await page.getByRole("tab", { name: /^Explorer/ }).click();
if (!(await store<boolean>("s.treeOpen")) || (await store<string>("s.treeView")) !== "project") fail("Explorer should open the file tree");

// Delete removes the selection; undo brings it back, redo removes it again.
const count = () => page.locator(".react-flow__node").count();
// Esc clears the selection (clicking a selected node again would let go of it).
await page.keyboard.press("Escape");
await page.waitForTimeout(350); // let any glide settle before clicking
await card.click();
const selected = await page.evaluate(() => (window as unknown as { __pv: { getState: () => { selection: string[] } } }).__pv.getState().selection);
if (!selected.includes("components/TodoItem.tsx#TodoItem")) fail(`clicking the card should select it, got ${JSON.stringify(selected)}`);
const withCard = await count();
await page.keyboard.press("Delete");
await page.waitForTimeout(300);
if ((await count()) >= withCard) fail("Delete should remove the selected node");
await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
await page.waitForTimeout(300);
if ((await count()) !== withCard) fail("undo should restore the removed node");
await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+z" : "Control+y");
await page.waitForTimeout(300);
if ((await count()) >= withCard) fail("redo should remove it again");
await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
await page.waitForTimeout(400);

// A reload starts with an empty diagram; the last one is stored and comes back with "Bring back last
// diagram" (compared in the store, since only elements in the viewport are rendered).
const drawnIds = () => page.evaluate(() => (window as unknown as { __pv: { getState: () => { visible: string[] } } }).__pv.getState().visible.slice().sort().join(","));
const stored = await drawnIds();
await page.reload();
await page.waitForFunction(() => (window as any).__pv?.getState().snapshot, null, { timeout: 15000 });
await page.waitForTimeout(500);
if ((await drawnIds()) !== "") fail("the diagram must start empty");
await page.evaluate(() => (window as any).__pv.getState().setPanel("diagram", true));
// the panel has just opened: it takes the focus as it settles, and a menu opened before that closes
await page.waitForTimeout(800);
await page.locator(".react-flow__pane").click({ button: "right", position: { x: 40, y: 40 } });
await page.getByRole("menuitem", { name: "Bring back last diagram" }).click();
await page.locator(".react-flow__node").first().waitFor();
await page.waitForTimeout(500);
if ((await drawnIds()) !== stored) fail("Bring back last diagram didn't restore it");

// Libraries filter: showing react brings it back into relation lists.
await page.getByRole("tab", { name: /^Settings/ }).click();
const settings = page.getByRole("dialog", { name: "Settings" });
await settings.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Diagram", exact: true }).click();
if (outDir) await page.screenshot({ path: `${outDir}/settings.png` });
await settings.getByRole("button", { name: "Choose…" }).click();
const dialog = page.getByRole("dialog", { name: "3rd-party libraries" });
await dialog.getByText("react", { exact: true }).click();
if (!(await dialog.getByRole("checkbox", { name: "react", exact: true }).isChecked())) fail("react checkbox did not toggle on");
await page.keyboard.press("Escape");
// Esc closed only the libraries: the settings, under it, show the new count
if ((await settings.getByText("All shown", { exact: true }).count()) !== 1) fail("settings should count only the hidden libraries the project has");
// searching lists matches from every section
await settings.getByRole("textbox", { name: "Search settings" }).fill("editor");
if ((await settings.getByText("Format on save", { exact: true }).count()) !== 1) fail("search should find the editor setting");
await settings.getByRole("textbox", { name: "Search settings" }).fill("");
// themes: a tile applies a theme; a language picks its own editor colours (its preview shows them)
const rootVar = (name: string) => page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim().toLowerCase(), name);
await settings.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Appearance", exact: true }).click();
await settings.getByRole("radio", { name: /Midnight/ }).click();
if ((await rootVar("--chakra-colors-bg")) !== "#151b27") fail(`Midnight should set the panels' colour, got ${await rootVar("--chakra-colors-bg")}`);
if (outDir) await page.screenshot({ path: `${outDir}/themes.png` });
await settings.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Editor colours", exact: true }).click();
await settings.getByLabel("CSS colours").selectOption("sepia");
const cssPreviewBg = await settings.locator('.pv-editor-preview[data-pv-lang="css"]').evaluate((el) => getComputedStyle(el).backgroundColor);
if (cssPreviewBg !== "rgb(248, 241, 228)") fail(`CSS in Sepia should show in its preview, got ${cssPreviewBg}`);
await settings.getByRole("button", { name: "Reset", exact: true }).click();
await settings.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Appearance", exact: true }).click();
await settings.getByRole("radio", { name: /Graphite/ }).click();
if (await page.evaluate(() => document.documentElement.hasAttribute("data-theme"))) fail("Graphite should drop the theme's overrides");
// ⌘, closes it
await page.keyboard.press("Meta+Comma");
await page.waitForTimeout(300);
if ((await page.getByRole("dialog", { name: "Settings" }).count()) !== 0) fail("⌘, should close the settings");

// Opening a project from the UI: the react-app fixture, its path typed in the Open dialog.
const reactApp = new URL("../../fixtures/react-app", import.meta.url).pathname;
await page.getByRole("button", { name: /Switch folder|Open a folder/ }).click();
await page.getByText("Browse for a folder…").click();
await page.getByRole("dialog").getByRole("button", { name: "Edit path" }).click();
await page.getByPlaceholder(/path\/to\/app/).fill(reactApp);
await page.getByRole("dialog").getByRole("button", { name: "Go", exact: true }).click();
if (outDir) await page.screenshot({ path: `${outDir}/scan-modal.png` });
await page.getByRole("dialog").getByRole("button", { name: "Open react-app", exact: true }).click();
// The dialog closes right away; the status bar's right end follows files, then types.
await page.getByRole("dialog").waitFor({ state: "hidden", timeout: 30000 });
await page.getByRole("status").filter({ hasText: "react-app is ready" }).waitFor({ state: "attached", timeout: 60000 });
// (the status bar says so a moment before the project is on screen)
await page.waitForFunction(() => (window as any).__pv.getState().snapshot?.rootDir.endsWith("react-app"), null, { timeout: 15000 }).catch(() => {});
if (outDir) await page.screenshot({ path: `${outDir}/scan-done.png` });
const typed = await page.evaluate(() => (window as any).__pv.getState().snapshot.stats.types);
if (!typed) fail("the typed snapshot should replace the structure-only one after the type pass");
const root = await store<string>("s.snapshot.rootDir");
if (!root.endsWith("react-app")) fail(`expected scanned react-app snapshot to be loaded, got "${root}"`);
// the Diagram was open: the other project comes with it, empty (IDE-120, IDE-5); closed here, for the editor to have the room
if (!(await store<boolean>("s.panels.diagram && !s.visible.length"))) fail("the Diagram should stay open and be empty for the other project");
await page.evaluate(() => (window as any).__pv.getState().setPanel("diagram", false));
// The toolbar's View menu: the call tree (kept), then the render tree, then back.
const pickView = async (name: string) => {
  // the main view switch, or in the editor the open file's (Code · Render tree · Call tree)
  await page.getByRole("radiogroup", { name: /^View( of this file)?$/ }).filter({ visible: true }).first().getByRole("radio", { name }).click();
};
// the call tree is a view of the open file: App's file opened (as a Project tree click would) starts it
// there; the Callers toggle shows who calls it instead
await page.evaluate(() => {
  const st = (window as any).__pv.getState();
  const app = Object.values(st.snapshot.nodes).find((n: any) => n.kind === "component" && n.name === "App") as { filePath: string };
  st.setViewMode("code");
  (window as any).__pvCode.openCode({ file: app.filePath, line: 1 });
});
// (the project's saved tabs and workspace can come back a moment after it opens: App.tsx stays the one shown)
const activeName = () => page.evaluate(() => document.querySelector(".pv-codev .pv-rtree__tab[aria-selected=true] .pv-codev__tab-name")?.textContent);
for (let t = 0, steady = 0; t < 20 && steady < 3; t++) {
  if ((await activeName()) === "App.tsx") steady++;
  else {
    steady = 0;
    await page.evaluate(() => (window as any).__pvCode.openCode({ file: "src/App.tsx", line: 1 }));
  }
  await page.waitForTimeout(400);
}
if ((await activeName()) !== "App.tsx") fail("App.tsx should be the file shown");
await pickView("Call tree");
if ((await page.evaluate(() => localStorage.getItem("pervidere.viewMode"))) !== '"calls"') fail("the view should be kept in localStorage");
await page.getByRole("tree", { name: "What App calls" }).waitFor();
if ((await page.locator(".pv-calls__title .pv-calls__name").textContent()) !== "<App />") fail("the call tree should start from the selected component");
await page.getByText("Callers", { exact: true }).click();
await page.locator(".pv-calls__callers").waitFor({ timeout: 3000 }).catch(() => fail("the Callers toggle should show who calls it"));
await page.getByText("Callees", { exact: true }).click();
await page.getByRole("tree", { name: "What App calls" }).waitFor();
// the render tree: the same entry points, as a tree; a row shows its details
await pickView("Render tree");
const rtree = page.getByRole("tree", { name: "Render tree" });
await rtree.getByRole("treeitem").first().waitFor();
// (on its name: the row's code button opens the code instead)
await rtree.getByRole("treeitem").nth(1).locator(".pv-rtree__name").first().click();
if (!(await store<string | undefined>("s.inspectedId ?? s.selectedId"))) fail("a render tree row should show its element's details");
// the Code view: entered with nothing open, it opens the element shown (App) in a tab; a ⌃-click on a
// name goes to its declaration (TypeScript's checker), ⇧F12 lists its usages, ⌃[ goes back
await page.evaluate(() => localStorage.removeItem(`pervidere.codeTabs:${(window as any).__pv.getState().snapshot.rootDir}`));
await page.evaluate(() => {
  const st = (window as any).__pv.getState();
  const app = Object.values(st.snapshot.nodes).find((n: any) => n.kind === "component" && n.name === "App") as { id: string };
  st.select(undefined);
  st.inspect(app.id);
});
// (the Diagram's panel closed: the editor has the width these clicks on words expect)
await page.evaluate(() => (window as any).__pv.getState().setPanel("diagram", false));
await pickView("Code");
const activeTab = page.locator(".pv-codev .pv-rtree__tab[aria-selected=true] .pv-codev__tab-name");
await activeTab.waitFor();
if ((await activeTab.textContent()) !== "App.tsx") fail("the Code view should open the element shown");
// a word on a line of the code shown (CodeMirror): its middle on screen
const wordAt = (line: number, word: string) =>
  page.evaluate(
    ([line, word]) => {
      const el = document.querySelectorAll(".pv-codev .cm-line")[(line as number) - 1];
      if (!el) return undefined;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const nodes: Text[] = [];
      for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text);
      const text = nodes.map((n) => n.data).join("");
      const at = new RegExp(`\\b${word}\\b`).exec(text)?.index;
      if (at === undefined) return undefined;
      let offset = 0;
      for (const n of nodes) {
        if (at < offset + n.data.length) {
          const range = document.createRange();
          range.setStart(n, at - offset);
          range.setEnd(n, Math.min(at - offset + (word as string).length, n.data.length));
          const r = range.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }
        offset += n.data.length;
      }
      return undefined;
    },
    [line, word] as const,
  );
const clickWord = async (line: number, word: string, modifiers: ("ControlOrMeta" | "Alt")[] = []) => {
  await page.locator(".pv-codev .cm-line").nth(line - 1).waitFor();
  const at = await wordAt(line, word);
  if (!at) return fail(`no "${word}" on line ${line} of the code`);
  const mod = modifiers.includes("ControlOrMeta") ? (process.platform === "darwin" ? "Meta" : "Control") : undefined;
  if (mod) await page.keyboard.down(mod);
  await page.mouse.click(at.x, at.y);
  if (mod) await page.keyboard.up(mod);
};
await clickWord(2, "Button", ["ControlOrMeta"]);
await page.waitForFunction(() => document.querySelector(".pv-codev .pv-rtree__tab[aria-selected=true] .pv-codev__tab-name")?.textContent === "Button.tsx", null, { timeout: 30000 }).catch(() => fail("⌘-click should open the declaration's file"));
await page.waitForFunction(() => document.querySelector(".pv-codev .cm-activeLine")?.textContent?.includes("Button"), null, { timeout: 10000 }).catch(() => fail("the caret should sit on the declaration's line"));
await page.keyboard.press("Shift+F12");
await page.locator(".pv-codev__results .pv-codev__hit").first().waitFor({ timeout: 30000 }).catch(() => fail("⇧F12 should list the usages"));
if (outDir) await page.screenshot({ path: `${outDir}/code-view.png` });
// hover: the name's type from the checker
{
  const at = await wordAt(7, "label");
  if (!at) fail('no "label" on line 7 of Button.tsx');
  else await page.mouse.move(at.x, at.y);
}
await page.locator(".cm-tooltip .pv-codev__hover").waitFor({ timeout: 15000 }).catch(() => fail("hovering a name should show its type"));
if (!((await page.locator(".cm-tooltip .pv-codev__hover").textContent()) ?? "").includes("string")) fail("the hover should show the name's type");
await page.mouse.move(5, 500);
// editing: a change marks the tab unsaved (●), undo makes it clean again (nothing is saved here)
await page.keyboard.press("End");
await page.keyboard.type(" ");
await page.locator(".pv-codev__tab-close[data-dirty]").waitFor({ timeout: 5000 }).catch(() => fail("an edit should mark the tab unsaved"));
await page.keyboard.press("ControlOrMeta+z");
await page.waitForFunction(() => !document.querySelector(".pv-codev__tab-close[data-dirty]"), null, { timeout: 5000 }).catch(() => fail("undo should make the tab clean again"));
await page.keyboard.press("ControlOrMeta+BracketLeft");
await page.waitForFunction(() => document.querySelector(".pv-codev .pv-rtree__tab[aria-selected=true] .pv-codev__tab-name")?.textContent === "App.tsx", null, { timeout: 5000 }).catch(() => fail("⌘[ should go back to App.tsx"));
// ⌥F12: peek the declaration under the line; ⇧⌘F: find in files, starting from the caret's name
await clickWord(2, "Button");
await page.keyboard.press("Alt+F12");
await page.locator(".cm-editor .pv-codev__peek").waitFor({ timeout: 15000 }).catch(() => fail("⌥F12 should peek the declaration"));
await page.keyboard.press("Escape");
await page.keyboard.press("ControlOrMeta+Shift+f");
await page.locator(".pv-codev__results .pv-codev__hit").first().waitFor({ timeout: 15000 }).catch(() => fail("⇧⌘F should find the caret's name in files"));
await page.locator('.pv-codev__hit-text [class*="pv-hl-"]').first().waitFor({ timeout: 10000 }).catch(() => fail("the lines found should have the editor's colours"));
await page.keyboard.press("Escape");
// ⌘P: a file by name; ⌃G: a line
await page.locator(".pv-codev .cm-content").focus();
await page.keyboard.press("ControlOrMeta+p");
await page.locator(".pv-codev__palette-input").fill("setti");
await page.keyboard.press("Enter");
await page.waitForFunction(() => document.querySelector(".pv-codev .pv-rtree__tab[aria-selected=true] .pv-codev__tab-name")?.textContent === "Settings.tsx", null, { timeout: 5000 }).catch(() => fail("⌘P should open the file picked"));
await page.keyboard.press("Control+g");
await page.locator(".pv-codev__palette-input").fill("2");
await page.keyboard.press("Enter");
await page.waitForFunction(() => document.querySelector(".pv-codev .cm-lineNumbers .cm-activeLineGutter")?.textContent === "2", null, { timeout: 5000 }).catch(() => fail("⌃G should put the caret on the line"));
// JSX editing in Settings.tsx: after `<` and a letter, ⌃Space offers a component to import, its props
// beside the list; picking it fills the required one (`label=""`); renaming a tag renames its
// partner; typing `>` closes the tag. Then the file's text again (nothing is saved).
{
  const editor = "window.__pvEditor";
  const docText = () => page.evaluate((e) => (new Function(`return ${e}`)() as any).state.doc.toString() as string, editor);
  const caret = (at: number, head = at) => page.evaluate(([e, a, h]) => { const v = new Function(`return ${e}`)() as any; v.dispatch({ selection: { anchor: a, head: h } }); v.focus(); }, [editor, at, head] as const);
  const original = await docText();
  const open = original.indexOf("<label>");
  if (open < 0) fail("Settings.tsx should hold a <label>");
  else {
    // (on a line of its own: with code after it on the line, the tag is left as picked)
    await page.evaluate(([e, at]) => { const v = new Function(`return ${e}`)() as any; v.dispatch({ changes: { from: at, insert: "\n    \n    " }, selection: { anchor: at + 5 } }); v.focus(); }, [editor, open + "<label>".length] as const);
    await page.keyboard.type("<Butt", { delay: 40 });
    await page.keyboard.press("Control+Space");
    await page.locator(".cm-tooltip-autocomplete li", { hasText: "Button" }).first().waitFor({ timeout: 30000 }).catch(() => fail("⌃Space after <Butt should offer Button"));
    await page.locator(".cm-completionInfo", { hasText: "label" }).waitFor({ timeout: 15000 }).catch(() => fail("the docs beside the list should show Button's props"));
    // CodeMirror ignores Enter for 75 ms after the list opens (autocompletion's interactionDelay), and
    // the docs can show within that: Enter then adds a line instead of picking Button
    await page.waitForTimeout(150);
    await page.keyboard.press("Enter");
    await page.waitForFunction((e) => /<Button label="" \/>/.test((new Function(`return ${e}`)() as any).state.doc.toString()), editor, { timeout: 15000 }).catch(async () => fail(`picking Button should fill its required prop: ${JSON.stringify((await docText()).split("\n").filter((l) => /Button|label|Butt/.test(l)))}`));
    if (!(await docText()).includes('from "./Button"')) fail("picking Button should import it");
    await page.keyboard.press("Escape");
    const now = await docText();
    const name = now.indexOf("<label>") + 1;
    await caret(name, name + "label".length);
    await page.keyboard.type("span", { delay: 40 });
    if (!/<span>[\s\S]*<\/span>/.test(await docText())) fail("renaming a tag should rename its closing tag");
    await caret((await docText()).indexOf("<span>") + "<span>".length);
    await page.keyboard.type("<b>", { delay: 40 });
    await page.keyboard.press("Escape");
    if (!(await docText()).includes("<span><b></b>")) fail("typing > should close the tag");
    await page.evaluate(([e, text]) => { const v = new Function(`return ${e}`)() as any; v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } }); }, [editor, original] as const);
    await page.waitForFunction(() => !document.querySelector(".pv-codev__tab-close[data-dirty]"), null, { timeout: 5000 }).catch(() => fail("the file's own text should make the tab clean again"));
  }
}
// ⌥↵ in Settings.tsx: context actions at the caret (a string's quotes), Esc closes them; the
// JetBrains keys: Ctrl+W extends the selection (⌥↑ on macOS). Then theme.css: a property picked
// lists only its values (never property names), a digit lists units. Nothing is saved.
{
  const doc = () => page.evaluate(() => (window as any).__pvEditor.state.doc.toString() as string);
  const put = (a: number, h = a) => page.evaluate(([a, h]) => { const v = (window as any).__pvEditor; v.dispatch({ selection: { anchor: a, head: h } }); v.focus(); }, [a, h] as const);
  const text = await doc();
  const str = text.indexOf('"light"');
  if (str < 0) fail('Settings.tsx should hold "light"');
  else {
    await put(str + 3);
    await page.keyboard.press("Alt+Enter");
    await page.locator(".pv-ctx", { hasText: "Replace with single-quoted string" }).waitFor({ timeout: 5000 }).catch(async () => fail(`⌥↵ should list the context actions at the caret: ${JSON.stringify(await page.locator(".cm-tooltip").allTextContents())}`));
    await page.keyboard.press("Escape");
    if (await page.locator(".pv-ctx").count()) fail("Esc should close the context actions");
    await put(str + 3);
    await page.keyboard.press("Control+w");
    const sel = await page.evaluate(() => { const s = (window as any).__pvEditor.state; const r = s.selection.main; return s.sliceDoc(r.from, r.to) as string; });
    if (sel !== "light") fail(`Ctrl+W should extend the selection to the string's inside: "${sel}"`);
  }
  // (a file the snapshot doesn't list: opened by its path)
  await page.evaluate(() => (window as any).__pvCode.openCode({ file: "src/theme.css", line: 1, col: 0 }));
  await page.waitForFunction(() => document.querySelector(".pv-codev .pv-rtree__tab[aria-selected=true] .pv-codev__tab-name")?.textContent === "theme.css", null, { timeout: 5000 }).catch(() => fail("theme.css should open in the Code view"));
  await page.waitForTimeout(500);
  const css = await doc();
  await put(css.indexOf("gap: 8px;") + "gap: 8px;".length);
  await page.keyboard.press("Enter");
  await page.keyboard.type("max-wi", { delay: 40 });
  await page.locator(".cm-tooltip-autocomplete li", { hasText: "max-width" }).first().waitFor({ timeout: 5000 }).catch(() => fail("a stylesheet should complete property names"));
  await page.waitForTimeout(300);
  await page.keyboard.press("Enter");
  await page.locator(".cm-tooltip-autocomplete li", { hasText: "max-content" }).first().waitFor({ timeout: 5000 }).catch(async () => fail(`picking max-width should list its values: ${JSON.stringify((await doc()).split("\n").slice(0, 6))} ${JSON.stringify(await page.locator(".cm-tooltip-autocomplete li").allTextContents())}`));
  const values = await page.locator(".cm-tooltip-autocomplete li").allTextContents();
  if (values.some((v) => /accent-color|align-content/.test(v))) fail(`a value list shouldn't hold property names: ${values.slice(0, 6).join(", ")}`);
  await page.keyboard.type("4", { delay: 40 });
  await page.locator(".cm-tooltip-autocomplete li", { hasText: "rem" }).first().waitFor({ timeout: 5000 }).catch(() => fail("a number should list units"));
  await page.keyboard.press("Escape");
  await page.evaluate((t) => { const v = (window as any).__pvEditor; v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: t } }); }, css);
}
// ⌘\: split editor — a second group with the file, closing it leaves one
await page.locator(".pv-codev .cm-content").first().focus();
await page.keyboard.press("ControlOrMeta+Backslash");
await page.waitForFunction(() => document.querySelectorAll(".pv-codev__group-pane .cm-editor").length === 2, null, { timeout: 5000 }).catch(() => fail("⌘\\ should split the editor"));
await page.locator(".pv-codev__group-pane").nth(1).getByRole("button", { name: "Close this group" }).click();
if ((await page.locator(".pv-codev__group-pane").count()) !== 1) fail("closing a group should leave one");
// Code to the side of the call tree (per-file views: the editor splits, one group in the Call tree, the
// other in Code): a pick elsewhere opens its file in the Code group, the call tree stays
{
  const openFile = (file: string) => page.evaluate((f) => (window as any).__pvCode.openCode({ file: f, line: 1 }), file);
  await openFile("src/App.tsx");
  await pickView("Call tree");
  await page.evaluate(() => (window as any).__pvCode.openCodeToSide());
  const panes = page.locator(".pv-codev__group-pane");
  await page.waitForFunction(() => document.querySelectorAll(".pv-codev__group-pane").length === 2, null, { timeout: 5000 }).catch(() => fail("Code to the side should split the editor"));
  const callsPane = panes.filter({ has: page.locator(".pv-calls") });
  const codePane = panes.filter({ has: page.locator(".cm-editor") });
  if ((await callsPane.count()) !== 1 || (await codePane.count()) !== 1) fail("one group should show the call tree, the other Code");
  const codeTab = (name: string, why: string) =>
    page
      .waitForFunction((n) => [...document.querySelectorAll(".pv-codev__group-pane")].some((p) => p.querySelector(".cm-editor") && p.querySelector(".pv-rtree__tab[aria-selected=true] .pv-codev__tab-name")?.textContent === n), name, { timeout: 5000 })
      .catch(() => fail(why));
  await page.evaluate(() => {
    const st = (window as any).__pv.getState();
    (window as any).__pvCode.showNodeCode((Object.values(st.snapshot.nodes) as any[]).find((n) => n.kind === "component" && n.name === "Button").id);
  });
  if (await store<unknown>("s.codeView")) fail("Show code with a Code group shouldn't open a dialog");
  await codeTab("Button.tsx", "Show code should open in the Code group");
  if ((await callsPane.locator(".pv-rtree__tab[aria-selected=true] .pv-codev__tab-name").textContent()) !== "App.tsx") fail("the call tree group should keep its file");
  await panes.nth(1).getByRole("button", { name: "Close this group" }).click();
}
// the Diagram is a right panel: its toggle at the editor strip's end hides and shows it, the editor stays
const diagramPanel = page.locator('.pv-dock__panel[data-panel="diagram"]');
if (!(await diagramPanel.isVisible())) await page.getByRole("button", { name: /^Show the Diagram/ }).first().click();
// (in a narrow editor the strip's buttons are folded into its "…" menu)
const hideDiagram = page.getByRole("button", { name: /^Hide the Diagram/ }).locator("visible=true");
if (await hideDiagram.count()) await hideDiagram.first().click();
else {
  await page.getByRole("button", { name: "Editor views and navigation" }).locator("visible=true").first().click();
  await page.getByRole("menuitem", { name: /^Hide Diagram/ }).click();
}
await diagramPanel.waitFor({ state: "hidden", timeout: 3000 }).catch(() => {});
if (await diagramPanel.isVisible()) fail("Hide the Diagram should close its panel");
await page.getByRole("button", { name: /^Show the Diagram/ }).first().click();
await diagramPanel.waitFor({ timeout: 3000 }).catch(() => fail("Show the Diagram should open its panel"));
if (!(await page.locator(".pv-codev").isVisible())) fail("the editor should stay beside the Diagram");
// IDE-131: a menu opened while a file is still loading stays open once it's there; an entry that opens a file gives the code the focus
{
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  const slow = (u: URL) => u.pathname === "/api/git/source" && !!u.searchParams.get("file")?.endsWith("IconButton.tsx");
  let asked = 0;
  await page.route(slow, async (r) => (asked++, await held, r.continue()));
  await pickView("Code");
  await page.evaluate(() => (window as any).__pvCode.openCode({ file: "src/components/IconButton.tsx", line: 1 }));
  await page.locator('[role=treeitem][data-id="src/main.tsx"]').click({ button: "right" });
  const menu = page.locator('[role=menu][data-state="open"]');
  await menu.first().waitFor({ timeout: 3000 });
  if (!asked) fail("the file's text should still be on its way");
  release();
  await page.waitForFunction(() => (window as any).__pvEditor?.state.doc.toString().includes("IconButton"), null, { timeout: 5000 }).catch(() => fail("IconButton.tsx should load"));
  await page.waitForTimeout(300);
  if ((await menu.count()) !== 1) fail("IDE-131 the menu should stay open when the file has loaded");
  await page.unroute(slow);
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached", timeout: 3000 });
  // twice: the first time the file is read, the second time it's at hand
  for (const name of ["read", "at hand"]) {
    await page.evaluate(() => (window as any).__pvCode.openCode({ file: "src/App.tsx", line: 1 }));
    await page.waitForTimeout(300);
    await page.locator('[role=treeitem][data-id="src/main.tsx"]').click({ button: "right" });
    await page.getByRole("menuitem", { name: /^Show file code/ }).click();
    await page.waitForFunction(() => (window as any).__pvEditor?.state.doc.toString().includes("createRoot"), null, { timeout: 5000 }).catch(() => fail(`Show file code should open main.tsx (${name})`));
    await page.waitForFunction(() => document.activeElement?.closest(".cm-editor"), null, { timeout: 2000 }).catch(() => fail(`Show file code should give the code the focus (${name})`));
  }
}
if (errors.length) fail(`console errors:\n${errors.join("\n")}`);
if (!process.exitCode) console.log(`✔ viewer smoke test passed (${onCanvas} nodes on canvas)`);
await browser.close();
