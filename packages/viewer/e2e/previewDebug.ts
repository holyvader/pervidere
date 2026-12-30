/**
 * Headless end-to-end test of Debug in the live preview. It sets everything up itself: a small React
 * app in a temp folder (its node_modules a link to the viewer's: its own react, react-dom and vite;
 * not inside node_modules itself, which the Code view doesn't open),
 * served by vite on APP_PORT (default 5398), scanned, and the viewer's dev server on PORT (default
 * 5399) — both stopped at the end. With real clicks and keys it turns Debug on, picks a component on
 * the page, reads its live props and hooks, checks the last render's reason, edits a prop in the
 * Edit modal (a typed field and a bad JSON value) and sees the page change. Then the debugger (the
 * browser's debugging port stands in for the desktop app's window): a breakpoint set in the Code
 * view's gutter pauses the page on typing, the Debug tab shows where, the console evaluates in the
 * paused frame, F8 resumes; a logpoint logs with its badge.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/previewDebug.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { fixtureLogin, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const viewer = join(repo, "packages/viewer");
const port = Number(process.env.PORT ?? 5399);
const appPort = Number(process.env.APP_PORT ?? 5398);
const cdpPort = Number(process.env.CDP_PORT ?? 9397);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];

// ── Setup: the app, its scan, both servers ───────────────────────────────────────────────────────
const app = realpathSync(mkdtempSync(join(tmpdir(), "pv-debug-app-")));
symlinkSync(join(viewer, "node_modules"), join(app, "node_modules"), "dir");
const files: Record<string, string> = {
  "package.json": JSON.stringify({ name: "debug-app", private: true, type: "module", dependencies: { react: "*", "react-dom": "*" } }),
  "tsconfig.json": JSON.stringify({ compilerOptions: { jsx: "react-jsx", strict: true, module: "ESNext", moduleResolution: "bundler", target: "ES2022", skipLibCheck: true }, include: ["src"] }),
  // its own optimizer cache (not the viewer's, through the link)
  "vite.config.mjs": "export default { esbuild: { jsx: 'automatic' }, cacheDir: '.vite-cache' };\n",
  "index.html": '<!doctype html><html><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>\n',
  "src/main.tsx": 'import { createRoot } from "react-dom/client";\nimport { App } from "./App";\ncreateRoot(document.getElementById("root")!).render(<App />);\n',
  "src/Badge.tsx": 'export type Tone = "info" | "warn";\nexport function Badge({ tone, label }: { tone: Tone; label: string }) {\n  return <span data-tone={tone}>{label}</span>;\n}\n',
  "src/App.tsx": [
    'import { useState } from "react";',
    'import { Badge } from "./Badge";',
    "export function App() {",
    '  const [filter, setFilter] = useState("");',
    "  return (",
    "    <main>",
    '      <input aria-label="filter" value={filter} onChange={(e) => setFilter(e.target.value)} />',
    '      <Badge tone="info" label={`len ${filter.length}`} />',
    "    </main>",
    "  );",
    "}",
    "",
  ].join("\n"),
};
for (const [f, text] of Object.entries(files)) {
  mkdirSync(join(app, f, ".."), { recursive: true });
  writeFileSync(join(app, f), text);
}
const snapshots = join(app, ".explorer/snapshots");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), app, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const spawnGroup = (cmd: string, args: string[], cwd: string, env: Record<string, string> = {}): ChildProcess => spawn(cmd, args, { cwd, env: { ...process.env, ...env }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
const appServer = spawnGroup(join(viewer, "node_modules/.bin/vite"), ["--port", String(appPort), "--strictPort"], app);
appServer.stdout!.resume();
appServer.stderr!.resume();
const server = spawnGroup("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], repo, { PERVIDERE_SNAPSHOTS: snapshots, PERVIDERE_CDP: String(cdpPort) });
const stop = () => {
  for (const p of [appServer, server])
    try {
      process.kill(-p.pid!, "SIGTERM");
    } catch {
      /* gone */
    }
  rmSync(app, { recursive: true, force: true });
};
process.on("exit", stop);
const waitFor = async (u: string) => {
  for (let i = 0; i < 150; i++) {
    try {
      if ((await fetch(u)).ok) return;
    } catch {
      /* not yet */
    }
    await Bun.sleep(200);
  }
  throw new Error(`${u} didn't start`);
};
await waitFor(`http://localhost:${appPort}/`);
await signIn(server, app);

// ── The browser ──────────────────────────────────────────────────────────────────────────────────
// the preview's page in a process of its own (as in Chrome and Electron; Playwright turns it off), and
// a debugging port for the server's debugger; a Retina screen of its own, not Playwright's emulated one, which
// loses the clicks on a page in another process
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH, args: ["--force-device-scale-factor=2", "--window-size=1500,900", "--site-per-process", `--remote-debugging-port=${cdpPort}`] });
const ctx = await browser.newContext({ viewport: null, httpCredentials: fixtureLogin(url) });
await ctx.addInitScript(([key, target]) => localStorage.setItem(key!, JSON.stringify(target)), [`pervidere.previewTarget:${app}`, `http://localhost:${appPort}`]);
const page = await ctx.newPage();
// the Details in front: the assistant is on the right by default
await page.addInitScript(() => localStorage.getItem("pervidere.agentOpen") ?? localStorage.setItem("pervidere.agentOpen", "false"));
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
const fail = async (why: string): Promise<never> => {
  if (outDir) await page.screenshot({ path: join(outDir, "preview-debug-fail.png") }).catch(() => {});
  console.error(`FAIL: ${why}`);
  process.exit(1);
};
const step = (s: string) => console.log(`✓ ${s}`);

await page.goto(url);
await page.waitForFunction(() => (window as unknown as { __pv?: { getState(): { snapshot?: unknown } } }).__pv?.getState().snapshot, null, { timeout: 30_000 });
await page.evaluate(() => (window as unknown as { __pv: { getState(): { setViewMode(v: string): void } } }).__pv.getState().setViewMode("preview"));
const frame = (await (await page.waitForSelector("iframe.pv-preview__frame", { timeout: 20_000 })).contentFrame())!;
await frame.waitForSelector("input", { timeout: 20_000 });
await page.waitForTimeout(1500);

// the page's errors reach the app (a flow's "App error" step): written, thrown, and a promise nobody awaited
await page.evaluate(async () => {
  const at = "/src/lib/pageProblems.ts";
  const m = (await import(at)) as { pageProblems: Set<(p: { text: string }) => void> };
  (window as unknown as { __heard: string[] }).__heard = [];
  m.pageProblems.add((p) => (window as unknown as { __heard: string[] }).__heard.push(p.text));
});
const quietFrom = errors.length;
await (await (await page.waitForSelector("iframe.pv-preview__frame")).contentFrame())!.evaluate(() => {
  console.error("Bad %s", "seat", new Error("boom"));
  setTimeout(() => {
    throw new TypeError("thrown");
  });
  void Promise.reject(new Error("nobody waits"));
});
await page.waitForTimeout(800);
const heard = await page.evaluate(() => (window as unknown as { __heard: string[] }).__heard);
errors.splice(quietFrom);
if (["Bad seat Error: boom", "TypeError: thrown", "Error: nobody waits"].some((t) => !heard.includes(t))) await fail(`the page's errors: ${JSON.stringify(heard)}`);
step("the page's errors reach the app");

// Debug on, nothing selected: the hint; the next click on the page picks (Inspect turned on)
await page.getByRole("button", { name: /^Debug:/ }).click();
if (!(await page.getByText(/^Debug is on:/).isVisible())) await fail("no hint with Debug on and nothing selected");
step("Debug on: the hint");
await frame.locator("span[data-tone]").click();
await page.locator(".pv-live").waitFor({ timeout: 5000 }).catch(() => fail("no Live values after picking Badge"));
const badge = await page.locator(".pv-live").innerText();
if (!/tone[\s\S]*"info"/.test(badge) || !/label[\s\S]*"len 0"/.test(badge)) await fail(`Badge's props not shown: ${badge}`);
step("pick a component: its live props");

// a render with a reason: typing in the app re-renders Badge with a new label (focused, not clicked:
// with the page in its own process, Playwright places a click in the frame from a stale box once the
// layout around the preview has moved)
await frame.locator("input").focus();
await page.keyboard.type("abc", { delay: 40 });
await page.waitForFunction(() => /Last render: prop label changed/.test(document.querySelector(".pv-live")?.textContent ?? ""), null, { timeout: 5000 }).catch(() => fail("no 'prop label changed' reason"));
step("the last render's reason");

// Edit: a typed field, then save; the page shows it
await page.getByRole("button", { name: /^Edit props…/ }).click();
const dlg = page.getByRole("dialog");
await dlg.getByText("Edit Badge").waitFor();
await dlg.getByRole("combobox", { name: "tone" }).waitFor({ timeout: 10_000 }).catch(() => fail("tone isn't a dropdown of its values"));
const options = await dlg.getByRole("combobox", { name: "tone" }).locator("option").allInnerTexts();
if (options.join(",") !== "info,warn") await fail(`tone's options: ${options.join(",")}`);
await dlg.getByRole("combobox", { name: "tone" }).selectOption({ label: "warn" });
const label = dlg.getByLabel("label");
await label.click();
await page.keyboard.press("ControlOrMeta+a");
await page.keyboard.type("edited");
await dlg.getByRole("button", { name: "Save" }).click();
await frame.locator('span[data-tone="warn"]', { hasText: "edited" }).waitFor({ timeout: 5000 }).catch(() => fail("the page didn't take the edit"));
await page.waitForFunction(() => /your edit/.test(document.querySelector(".pv-live")?.textContent ?? ""), null, { timeout: 5000 }).catch(() => fail("no 'your edit' reason"));
step("Edit: a dropdown of the type's values, applied on Save");

// ── The debugger ──────────────────────────────────────────────────────────────────────────────
// a breakpoint in the gutter on the input's line (App.tsx line 7): it pauses App's render there (a
// line's first statement, as DevTools and VS Code)
type Dev = { __pv: { getState(): { setViewMode(v: string): void } }; __pvCode: { openCode(at: { file: string; line: number }): void } };
await page.evaluate(() => {
  const w = window as unknown as Dev;
  w.__pv.getState().setViewMode("code");
  w.__pvCode.openCode({ file: "src/App.tsx", line: 1 });
});
await page.locator(".cm-pvBpGutter").waitFor({ timeout: 10_000 }).catch(() => fail("no breakpoint gutter in the Code view"));
const gutterAt = async (line: number) => {
  const g = (await page.locator(".cm-pvBpGutter").boundingBox())!;
  const n = (await page.locator(".cm-lineNumbers .cm-gutterElement", { hasText: new RegExp(`^${line}$`) }).boundingBox())!;
  return { x: g.x + g.width / 2, y: n.y + n.height / 2 };
};
let at = await gutterAt(7);
await page.mouse.click(at.x, at.y);
await page.locator('.cm-pvBp[data-kind="bp"]').waitFor({ timeout: 3000 }).catch(() => fail("no breakpoint mark after a click in the gutter"));
// a logpoint on the Badge line (8): right-click → Add logpoint…
at = await gutterAt(8);
await page.mouse.click(at.x, at.y, { button: "right" });
await page.getByRole("menuitem", { name: "Add logpoint…" }).click();
await page.keyboard.type('"typed", filter');
await page.keyboard.press("Enter");
await page.locator('.cm-pvBp[data-kind="log"]').waitFor({ timeout: 3000 }).catch(() => fail("no logpoint mark"));
step("breakpoint and logpoint set in the gutter");

await page.evaluate(() => (window as unknown as Dev).__pv.getState().setViewMode("preview"));
const frame2 = (await (await page.waitForSelector("iframe.pv-preview__frame", { timeout: 20_000 })).contentFrame())!;
await frame2.waitForSelector("input", { timeout: 20_000 });
await page.waitForFunction((root) => fetch("/api/debug", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ op: "status", root }) }).then((r) => r.json()).then((s: { attached: boolean; bindings: { bound: boolean }[] }) => s.attached && s.bindings.some((b) => b.bound)), app, { timeout: 15_000, polling: 500 }).catch(() => fail("the debugger didn't attach to the preview"));
await frame2.locator("input").focus();
// a key the page pauses on: its press isn't answered until it goes on, so it isn't awaited
void page.keyboard.press("x").catch(() => {});
await page.waitForFunction(() => /Paused in .*App\.tsx:7/.test(document.querySelector(".pv-pausedbar")?.textContent ?? ""), null, { timeout: 8000, polling: 200 }).catch(() => fail("no paused bar at App.tsx:7"));
if (!(await page.evaluate(() => /Paused on a breakpoint/.test(document.querySelector(".pv-dbg")?.textContent ?? "")))) await fail("the Debug tab doesn't say it paused on a breakpoint");
if (!(await page.evaluate(() => !!document.querySelector(".cm-pvPausedLine")))) await fail("the paused line isn't marked in the Code view");
step("typing pauses on the breakpoint: paused bar, Debug tab, the line in the Code view");
await page.locator(".pv-dbg__prompt").click();
await page.keyboard.type("filter + '!'");
await page.keyboard.press("Enter");
await page.waitForFunction(() => /abcx!/.test(document.querySelector(".pv-dbg__log")?.textContent ?? ""), null, { timeout: 5000, polling: 200 }).catch(async () => fail(`the console didn't evaluate in the paused frame: ${await page.evaluate(() => document.querySelector(".pv-dbg")?.textContent?.slice(0, 600))}`));
step("the console evaluates in the paused frame");

// D1: hovering a name in the paused file shows its value (in the frame), above its type
const filterAt = await page.evaluate(() => {
  const line = [...document.querySelectorAll(".pv-code-view .cm-line, .cm-content .cm-line")][6];
  const span = [...(line?.querySelectorAll("span") ?? [])].find((x) => x.textContent === "filter" && x.children.length === 0);
  span?.scrollIntoView({ block: "nearest", inline: "center" });
  const r = span?.getBoundingClientRect();
  return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : undefined;
});
if (!filterAt) await fail("no `filter` on line 7 in the Code view");
await page.mouse.move(filterAt!.x, filterAt!.y);
await page.waitForFunction(() => /abcx/.test(document.querySelector(".pv-codev__hover-value")?.textContent ?? ""), null, { timeout: 8000, polling: 200 }).catch(async () => fail(`no value on hover: ${await page.evaluate(() => document.querySelector(".cm-tooltip-hover")?.textContent ?? "(no hover)")}`));
if (outDir) {
  // (page.screenshot waits for the paused frame: the window's own capture instead, with a timeout)
  const cdp = await ctx.newCDPSession(page);
  const shot = (await Promise.race([cdp.send("Page.captureScreenshot", { format: "png" }), Bun.sleep(10_000).then(() => undefined)])) as { data: string } | undefined;
  if (shot) writeFileSync(join(outDir, "hover-value-paused.png"), Buffer.from(shot.data, "base64"));
}
// its row has a right-click menu
await page.locator(".pv-codev__hover-value .pv-live__row").first().click({ button: "right" });
await page.getByRole("menuitem", { name: "Add to Watch" }).waitFor({ timeout: 3000 }).catch(() => fail("no Add to Watch in the hover value's menu"));
await page.keyboard.press("Escape");
step("hover while paused: the name's value above its type, with its menu");
await page.keyboard.press("F8");
await page.waitForFunction(() => !document.querySelector(".pv-pausedbar"), null, { timeout: 5000, polling: 200 }).catch(() => fail("F8 didn't resume"));
await page.waitForFunction(() => [...document.querySelectorAll(".pv-dbg__entry--lp")].some((e) => /typed/.test(e.textContent ?? "") && /logpoint/.test(e.textContent ?? "")), null, { timeout: 5000, polling: 200 }).catch(() => fail("no logpoint entry with its badge"));
step("F8 resumes; the logpoint logged with its badge");
// the breakpoints go (they're kept per project)
await page.getByRole("button", { name: "Remove all" }).click();

// Debug off: gone
await page.getByRole("button", { name: /^Debug:/ }).click();
if (await page.locator(".pv-live").count()) await fail("Live values still shown with Debug off");
step("Debug off");

// L1: Debug off, Badge (still shown in the details) on the page: a row offers Debug, with its menu
const offSection = page.getByRole("button", { name: /^Live values/ });
await offSection.waitFor({ timeout: 5000 }).catch(() => fail("no Live values line in the details with Debug off"));
if (!/Debug is off/.test(await offSection.innerText())) await fail("the closed Live values say that Debug is off");
await offSection.click();
const offRow = page.locator(".pv-live__off");
await offRow.waitFor({ timeout: 5000 }).catch(() => fail("no 'Turn on Debug' row in the details with Debug off"));
if (!/Turn on Debug in Live preview to see and edit live props/.test(await offRow.innerText())) await fail("the Debug-off row's text");
await offRow.click({ button: "right" });
await page.getByRole("menuitem", { name: "Turn on Debug in the Live preview" }).waitFor({ timeout: 3000 }).catch(() => fail("no menu on the Debug-off row"));
await page.keyboard.press("Escape");
step("Debug off: the details' row to turn it on, with its menu");

// L1: a right-click on Badge in the page: Edit props… (it turns Debug on), the modal opens
const frame3 = (await (await page.waitForSelector("iframe.pv-preview__frame", { timeout: 20_000 })).contentFrame())!;
await frame3.evaluate(() => {
  const el = document.querySelector("span[data-tone]")!;
  const r = el.getBoundingClientRect();
  el.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: r.left + 4, clientY: r.top + 4 }));
});
const editEntry = page.getByRole("menuitem", { name: /Edit props…/ });
await editEntry.waitFor({ timeout: 5000 }).catch(() => fail("no Edit props… in the page's component menu"));
if (!/Turns on Debug/.test(await editEntry.innerText())) await fail("Edit props… doesn't say it turns Debug on");
await editEntry.click();
await page.getByRole("dialog").getByText("Edit Badge").waitFor({ timeout: 8000 }).catch(() => fail("Edit props… didn't open the Edit modal"));
await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
await page.getByRole("dialog").waitFor({ state: "detached", timeout: 3000 }).catch(() => fail("the Edit modal didn't close"));
if ((await page.getByRole("button", { name: /^Debug:/ }).getAttribute("aria-pressed")) !== "true") await fail("Edit props… didn't turn Debug on");
step("the page's component menu: Edit props… turns Debug on and opens the modal");

// L1: the element menu (Project tree) has it too while Badge is on the page
await page.getByRole("treeitem", { name: "Badge", exact: true }).first().click({ button: "right" });
await page.getByRole("menuitem", { name: /Edit props…/ }).waitFor({ timeout: 3000 }).catch(() => fail("no Edit props… in the element menu"));
await page.keyboard.press("Escape");
step("the element menu: Edit props…");
await page.getByRole("button", { name: /^Debug:/ }).click();

if (errors.length) await fail(`console errors:\n${errors.join("\n")}`);
await browser.close();
console.log("Preview debug e2e passed");
process.exit(0);
