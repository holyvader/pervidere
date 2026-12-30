/**
 * Headless end-to-end test of scrolling in the live preview. It sets everything up itself: a small
 * React app with a long page (200 rows), served by vite on APP_PORT (default 5427), scanned, and the
 * viewer's dev server on PORT (default 5426), both stopped at the end. The page must stay where the
 * user scrolled it: when the project is read again after a file changed, and when a component on it
 * is picked; a component selected elsewhere still scrolls it into view. A click in the page keeps the
 * keyboard there when a file opened in the editor finishes loading after it.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/previewScroll.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { fixtureLogin, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const viewer = join(repo, "packages/viewer");
const port = Number(process.env.PORT ?? 5426);
const appPort = Number(process.env.APP_PORT ?? 5427);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];

// ── The app and its scan ─────────────────────────────────────────────────────────────────────────
const app = realpathSync(mkdtempSync(join(tmpdir(), "pv-preview-scroll-")));
symlinkSync(join(viewer, "node_modules"), join(app, "node_modules"));
const files: Record<string, string> = {
  "package.json": JSON.stringify({ name: "scroll-app", private: true, type: "module", dependencies: { react: "*", "react-dom": "*" } }),
  "tsconfig.json": JSON.stringify({ compilerOptions: { jsx: "react-jsx", module: "esnext", moduleResolution: "bundler", strict: true }, include: ["src"] }),
  "index.html": '<div id="root"></div><script type="module" src="/src/main.tsx"></script>',
  "src/main.tsx": 'import { createRoot } from "react-dom/client";\nimport { App } from "./App";\ncreateRoot(document.getElementById("root")!).render(<App />);\n',
  "src/Title.tsx": "export function Title() {\n  return <h1>Rows</h1>;\n}\n",
  "src/Row.tsx": "export function Row({ n }: { n: number }) {\n  return <p style={{ height: 40 }}>Row {n}</p>;\n}\n",
  "src/App.tsx": [
    'import { Row } from "./Row";',
    'import { Title } from "./Title";',
    "export function App() {",
    "  return (",
    "    <main>",
    "      <Title />",
    "      {Array.from({ length: 200 }, (_, n) => (",
    "        <Row key={n} n={n} />",
    "      ))}",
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
const snapshots = join(app, "snapshots-e2e");
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), app, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const spawnGroup = (cmd: string, args: string[], cwd: string, env: Record<string, string> = {}): ChildProcess => spawn(cmd, args, { cwd, env: { ...process.env, ...env }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
const appServer = spawnGroup(join(viewer, "node_modules/.bin/vite"), ["--port", String(appPort), "--strictPort"], app);
appServer.stdout!.resume();
appServer.stderr!.resume();
const server = spawnGroup("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], repo, { PERVIDERE_SNAPSHOTS: snapshots });
process.on("exit", () => {
  for (const p of [appServer, server])
    try {
      process.kill(-p.pid!, "SIGTERM");
    } catch {
      /* gone */
    }
  rmSync(app, { recursive: true, force: true });
});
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
await Promise.all([waitFor(`http://localhost:${appPort}/`), signIn(server, app)]);

// ── The browser: the preview's page in a process of its own, as in Chrome and Electron ───────────
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH, args: ["--site-per-process"] });
const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 }, httpCredentials: fixtureLogin(url) });
await ctx.addInitScript(([key, target]) => localStorage.setItem(key!, JSON.stringify(target)), [`pervidere.previewTarget:${app}`, `http://localhost:${appPort}`]);
const page = await ctx.newPage();
let failed = 0;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "✓" : "✖"} ${what}`);
  if (!ok) failed++;
};

type Store = { snapshot?: { createdAt?: string; nodes: Record<string, { id: string; name: string; kind: string }> }; setPanel(id: string, on: boolean): void; addNodes(ids: string[], opts: { select: string }): void };
type Win = { __pv: { getState(): Store }; __pvCode: { openCode(at: { file: string; line: number }): void } };
await page.goto(url);
await page.waitForFunction(() => (window as unknown as Partial<Win>).__pv?.getState().snapshot, null, { timeout: 30_000 });
await page.evaluate(() => (window as unknown as Win).__pv.getState().setPanel("preview", true));
const frame = (await (await page.waitForSelector("iframe.pv-preview__frame", { timeout: 20_000 })).contentFrame())!;
await frame.waitForSelector("text=Row 199", { timeout: 20_000, state: "attached" });
await page.waitForTimeout(1500);

const select = (name: string) =>
  page.evaluate((name) => {
    const s = (window as unknown as Win).__pv.getState();
    const id = Object.values(s.snapshot!.nodes).find((n) => n.kind === "component" && n.name === name)!.id;
    s.addNodes([id], { select: id });
  }, name);
const top = () => frame.evaluate(() => Math.round(scrollY));
/** The page's middle, in the window. */
const middle = async () => {
  const b = (await page.locator("iframe.pv-preview__frame").boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};
const wheel = async (by: number) => {
  const m = await middle();
  await page.mouse.move(m.x, m.y);
  await page.mouse.wheel(0, by);
  await page.waitForTimeout(500);
  return top();
};

// the project read again: the page stays
await select("Title");
await page.waitForTimeout(800);
let at = await wheel(2000);
check(at > 1500, `the wheel scrolls the page (${at})`);
const loaded = () => page.evaluate(() => Object.values((window as unknown as Win).__pv.getState().snapshot!.nodes).map((n) => n.name));
writeFileSync(join(app, "src/Extra.tsx"), "export function Extra() {\n  return <i>new</i>;\n}\n");
for (let i = 0; i < 60 && !(await loaded()).includes("Extra"); i++) await page.waitForTimeout(250);
check((await loaded()).includes("Extra"), "a new file: the project is read again");
await page.waitForTimeout(1200);
check((await top()) === at, `the page stays where it was scrolled when the project is read again (${at} → ${await top()})`);

// a component picked on the page (⌥-click): the page stays, though its first copy is far above
// (with the tour on its preview step: this pick is what ticks it, a component selected in the app isn't)
type Tour = { __pvIntro: { getState(): { record: { done: string[] } }; setState(f: (s: { record: object }) => object): void } };
await page.evaluate(() => (window as unknown as Tour).__pvIntro.setState((s) => ({ record: { ...s.record, state: "on", open: false, face: "step", at: "preview", done: [] } })));
const ticked = () => page.evaluate(() => (window as unknown as Tour).__pvIntro.getState().record.done.includes("preview"));
await page.locator('[role="treeitem"]').filter({ hasText: "src" }).first().click();
check(!(await ticked()), "a row clicked in the Explorer doesn't tick the tour's step");
// (on a row, not in the space between two of them)
const inFrame = (await page.locator("iframe.pv-preview__frame").boundingBox())!;
const rowAt = await frame.evaluate(() => { const r = [...document.querySelectorAll("p")].find((e) => e.getBoundingClientRect().top > innerHeight / 2)!.getBoundingClientRect(); return { x: r.left + 20, y: r.top + r.height / 2 }; });
const m = { x: inFrame.x + rowAt.x, y: inFrame.y + rowAt.y };
await page.keyboard.down("Alt");
await page.mouse.click(m.x, m.y);
await page.keyboard.up("Alt");
await page.locator(".pv-crumbs__item[aria-current=true]", { hasText: "Row" }).waitFor({ timeout: 5000 }).catch(() => check(false, "⌥-click picks the row"));
await page.waitForTimeout(1200);
check((await top()) === at, `the page stays when a component on it is picked (${at} → ${await top()})`);
check(await ticked(), "a component picked on the page ticks the tour's step");

// one selected elsewhere, out of sight: the page goes to it
await select("Title");
await page.waitForTimeout(1500);
check((await top()) < 100, `a component selected elsewhere is scrolled into view (${await top()})`);

// a file opened, then a click in the page before its text arrives: the keys stay in the page
let held = 0;
await page.route("**/api/git/source**", async (r) => {
  held++;
  await Bun.sleep(1500);
  await r.continue();
});
await page.evaluate(() => (window as unknown as Win).__pvCode.openCode({ file: "src/main.tsx", line: 1 }));
await page.waitForTimeout(200);
const c = await middle();
await page.mouse.click(c.x, c.y);
await page.locator(".cm-content", { hasText: "createRoot" }).waitFor({ timeout: 10_000 });
await page.waitForTimeout(500);
check(held > 0, "the file's text arrived after the click");
check((await page.evaluate(() => document.activeElement?.tagName)) === "IFRAME", "the page keeps the keyboard when the editor's file has loaded");
at = await top();
await page.keyboard.press("PageDown");
await page.waitForTimeout(700);
check((await top()) > at, "Page Down scrolls the page");

if (failed && outDir) await page.screenshot({ path: join(outDir, "preview-scroll-fail.png") }).catch(() => {});
await browser.close();
console.log(failed ? `${failed} checks failed` : "Preview scroll e2e passed");
process.exit(failed ? 1 : 0);
