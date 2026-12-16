/**
 * Headless end-to-end test of several projects, Claude threads and AI settings (areas 1–3),
 * against the fake agent (RAE_FAKE_AGENT=1): no login, no network.
 * It sets everything up itself: copies of packages/fixtures/next-app and react-app in a temp folder
 * (git repos; next-app gets `rae-sleep` and `rae-serve` scripts and a second commit, so a comparison
 * exists), scanned with --no-merge, and a dev server on PORT (default 5198) with RAE_FAKE_AGENT=1,
 * RAE_SNAPSHOTS and RAE_THREADS_DIR in the temp folder — stopped at the end (its process group).
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/workspace.ts [outDir]
 * Fails on any console error. KEEP=1 leaves the server and the folder for a look afterwards.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5198);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";

// ── Setup (F0.3): two fixture copies, their scans, the server ──────────────────────────────────
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "rae-ws-e2e-")));
const next = join(tmp, "next-app");
const react = join(tmp, "react-app");
const snapshots = join(tmp, "snapshots");
const threadsDir = join(tmp, "threads");
const gitIn = (cwd: string) => (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });
for (const [from, to] of [["next-app", next], ["react-app", react]] as const) {
  cpSync(join(repo, "packages/fixtures", from), to, { recursive: true, filter: (src) => !src.includes(".explorer") });
  writeFileSync(join(to, ".gitignore"), ".explorer/\nnode_modules/\n");
}
{
  const pkg = JSON.parse(readFileSync(join(next, "package.json"), "utf8"));
  writeFileSync(join(next, "package.json"), JSON.stringify({ ...pkg, version: "1.2.0", packageManager: "bun@1", scripts: { ...pkg.scripts, "rae-sleep": "sleep 600", "rae-serve": "node rae-serve.mjs" } }, null, 2) + "\n");
  writeFileSync(
    join(next, "rae-serve.mjs"),
    [
      `import { createServer } from "node:http";`,
      `const s = createServer((_, res) => { res.setHeader("Content-Type", "text/html"); res.end("<!doctype html><html><body><h1>rae-serve</h1><p id=cwd>" + process.cwd() + "</p></body></html>"); });`,
      `s.listen(0, "127.0.0.1", () => console.log("Local: http://localhost:" + s.address().port + "/"));`,
    ].join("\n") + "\n",
  );
}
for (const dir of [next, react]) {
  const git = gitIn(dir);
  git("init", "-q", "-b", "main");
  git("add", "-A");
  git("commit", "-qm", "init");
}
{
  // a second commit in next-app (one changed component): a comparison exists
  const file = join(next, "components/Header.tsx");
  writeFileSync(file, readFileSync(file, "utf8") + "\nexport const HeaderNote = () => null;\n");
  gitIn(next)("commit", "-qam", "second");
}
for (const dir of [react, next]) execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), dir, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });

const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], {
  cwd: repo,
  env: { ...process.env, RAE_FAKE_AGENT: "1", RAE_SNAPSHOTS: snapshots, RAE_THREADS_DIR: threadsDir },
  detached: true,
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout!.on("data", (d) => (serverLog += d));
server.stderr!.on("data", (d) => (serverLog += d));
const stopServer = () => {
  if (keep) return console.log(`(KEEP=1: server pid ${server.pid} on ${url}, folder ${tmp})`);
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(tmp, { recursive: true, force: true });
};
process.on("exit", stopServer);
for (let i = 0; i < 100; i++) {
  try {
    if ((await fetch(`${url}api/agent`)).ok) break;
  } catch {
    /* not yet */
  }
  await Bun.sleep(200);
}

// ── The browser ──────────────────────────────────────────────────────────────────────────────────
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page: Page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
const allowed: RegExp[] = [];
page.on("console", (m) => {
  if (m.type() !== "error") return;
  const i = allowed.findIndex((r) => r.test(m.text()));
  if (i >= 0) allowed.splice(i, 1);
  else errors.push(m.text());
});
/** Every request the page made (F1.1.b, F1.1.d). */
const requests: string[] = [];
page.on("request", (r) => requests.push(`${r.method()} ${r.url().replace(url, "/")}`));
// refusals are said in the output (a console error names no URL)
page.on("response", (r) => r.status() >= 400 && console.log(`  (HTTP ${r.status()} ${r.request().method()} ${r.url().replace(url, "/")})`));
page.on("dialog", (d) => void d.accept());
let failures = 0;
const fail = (msg: string) => {
  failures++;
  console.error(`✖ ${msg}`);
  process.exitCode = 1;
};
const ok = (msg: string) => console.log(`✓ ${msg}`);
const check = (cond: boolean, msg: string) => (cond ? ok(msg) : fail(msg));
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));
const until = async (fn: () => Promise<boolean>, ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(100)) if (await fn().catch(() => false)) return true;
  return false;
};
await page.addInitScript(() => {
  if (!localStorage.getItem("rae.scanMerge")) localStorage.setItem("rae.scanMerge", "false");
});
const store = <T,>(read: string) => page.evaluate((r) => new Function("s", `return ${r}`)((window as any).__rae.getState()), read) as Promise<T>;
const api = async <T,>(path: string) => (await (await fetch(`${url}${path}`)).json()) as T;
async function settle() {
  for (let t = 0, seen = false; t < 60; t++) {
    const phase = await store<string | undefined>("s.scan?.phase");
    if (phase) seen = true;
    if ((seen && ["typed", "failed", "cancelled"].includes(phase!)) || (!seen && t >= 6)) break;
    await page.waitForTimeout(500);
  }
}
async function open() {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__rae?.getState().snapshot, null, { timeout: 20000 });
  await settle();
}
const root = () => store<string>("s.snapshot?.rootDir");

try {
  await open();
  const status = await api<{ claude: string; fake?: boolean }>("api/agent");
  check(status.fake === true, "F0 the fake agent answers");
  check((await root()) === next, `F0 next-app is open (${await root()})`);
  // ── sections are appended below as the features land ──

  // ── Area 1: several projects ───────────────────────────────────────────────────────────────────
  const tablist = () => page.getByRole("tablist", { name: "Open projects" });
  // tabs are named from package.json: "fixture-next-app 1.2.0", "fixture-react-app" (no version)
  const NEXT_LABEL = "fixture-next-app 1.2.0";
  const projTab = (name: string) => tablist().getByRole("tab", { name: new RegExp(`^(fixture-)?${name}`) });
  check((await tablist().count()) === 0 && (await page.getByRole("button", { name: /^Folder: .*next-app/ }).count()) === 1, "F1.2.d one project: no tablist, one button named after it");
  // the diagram: two elements added, one undone; Code: a file with unsaved text
  await page.evaluate(() => {
    const s = (window as any).__rae.getState();
    s.addNodes(["components/TodoItem.tsx#TodoItem"]);
    s.addNodes(["components/Header.tsx#Header"], { select: "components/Header.tsx#Header" });
    s.undo();
  });
  await page.evaluate(() => (window as any).__rae.getState().setViewMode("code"));
  await page.evaluate(() => (window as any).__raeCode.openCode({ file: "components/TodoItem.tsx", line: 1, col: 1 }));
  await page.locator(".cm-content").first().waitFor({ timeout: 10000 });
  await page.locator(".cm-content").first().click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("// x\n");
  await page.waitForTimeout(400);
  const snapA = await store<{ visible: string[]; past: number; sel?: string }>("({ visible: s.visible, past: s.past.length, sel: s.selectedId })");
  const codeA = await page.evaluate(() => { const c = (window as any).__raeCodeStore.getState(); return { tabs: c.tabs, active: c.active, dirty: c.dirty }; });
  check(!!codeA.dirty["components/TodoItem.tsx"], "F1.1.a the edited file is unsaved before the switch");
  // open react-app through ⌘O → pick
  await page.keyboard.press("Control+o");
  const sw = page.getByRole("dialog", { name: "Switch folder" });
  await sw.waitFor();
  await until(async () => (await sw.getByText("fixture-react-app", { exact: true }).count()) > 0, 5000);
  check((await sw.getByText("fixture-react-app", { exact: true }).count()) > 0, "P1 the recent folder is named from its package.json");
  await sw.getByText("fixture-react-app", { exact: true }).first().click();
  await until(async () => (await root()) === react, 15000);
  await settle();
  check((await root()) === react, "F1.1 react-app opened from the folder switcher");
  check((await tablist().getByRole("tab").count()) === 2, "F1.2.a two project tabs");
  check((await projTab("react-app").getAttribute("aria-selected")) === "true", "F1.2.a the active tab is aria-selected");
  check((await projTab("next-app").getAttribute("data-unsaved")) === "true", "F1.2.b next-app's tab says unsaved");
  {
    const names = await tablist().locator(".rae-ttab__name").allInnerTexts();
    check(JSON.stringify(names) === JSON.stringify([NEXT_LABEL, "fixture-react-app"]), `P1 tabs show package.json name + version, no 0.0.0 / missing version (${JSON.stringify(names)})`);
    // the package.json changes on disk: the tab follows (react-app on screen: the watcher; next-app behind: the 5 s poll)
    const rtext = readFileSync(join(react, "package.json"), "utf8");
    const rpkg = JSON.parse(rtext);
    writeFileSync(join(react, "package.json"), JSON.stringify({ ...rpkg, version: "2.0.0" }));
    await until(async () => (await projTab("react-app").locator(".rae-ttab__name").innerText()) === "fixture-react-app 2.0.0", 10000);
    check((await projTab("react-app").locator(".rae-ttab__name").innerText()) === "fixture-react-app 2.0.0", "P2 a version bump in package.json shows in the tab");
    writeFileSync(join(react, "package.json"), JSON.stringify({ ...rpkg, version: "0.0.0" }));
    await until(async () => (await projTab("react-app").locator(".rae-ttab__name").innerText()) === "fixture-react-app", 10000);
    check((await projTab("react-app").locator(".rae-ttab__name").innerText()) === "fixture-react-app", "P2 …and version 0.0.0 drops it again");
    writeFileSync(join(react, "package.json"), rtext); // the working tree clean again for what follows
    await settle();
    await projTab("react-app").click({ button: "right" });
    const m = page.locator("[role=menu]").last();
    await m.waitFor({ timeout: 3000 }).catch(() => {});
    const mt = (await m.innerText().catch(() => "")).replace(/\s+/g, " ");
    check(mt.includes("Open package.json") && mt.includes("Copy"), `P3 a project tab's menu has Open package.json and Copy (${mt.slice(0, 120)})`);
    await page.keyboard.press("Escape");
  }
  await shot("project-tabs");
  // D8: the tab strip takes the room it needs (tabs never squeeze); short of room it scrolls with an edge
  // fade and the active tab stays whole
  {
    const strip = async () =>
      page.evaluate(() => {
        const el = document.querySelector<HTMLElement>('[role="tablist"][aria-label="Open projects"]')!;
        const r = el.getBoundingClientRect();
        const tabs = [...el.querySelectorAll<HTMLElement>('[role="tab"]')].map((t) => t.getBoundingClientRect());
        const a = el.querySelector<HTMLElement>('[aria-selected="true"]')!.getBoundingClientRect();
        return { allWhole: tabs.every((t) => t.left >= r.left - 1.5 && t.right <= r.right + 1.5), activeWhole: a.left >= r.left - 1.5 && a.right <= r.right + 1.5, clipped: el.scrollWidth > el.clientWidth + 1, fade: el.getAttribute("data-fade") };
      });
    // (the names come from package.json, "fixture-next-app 1.2.0": longer than the folders' at 720px)
    for (const w of [1280, 900]) {
      await page.setViewportSize({ width: w, height: 950 });
      await page.waitForTimeout(300);
      const m = await strip();
      check(m.allWhole && !m.clipped, `D8 at ${w}px both project tabs are shown whole (${JSON.stringify(m)})`);
    }
    for (const w of [720, 520]) {
      await page.setViewportSize({ width: w, height: 950 });
      await page.waitForTimeout(300);
      const narrow = await strip();
      check(narrow.activeWhole && (!narrow.clipped || !!narrow.fade), `D8 at ${w}px the active tab is whole and a clipped strip fades (${JSON.stringify(narrow)})`);
    }
    await page.setViewportSize({ width: 1600, height: 950 });
    await page.waitForTimeout(300);
  }
  // back to next-app: nothing fetched, nothing lost
  let mark = requests.length;
  let loadingSeen = false;
  const watchLoading = setInterval(() => void page.locator("[data-loading-screen]").count().then((n) => n && (loadingSeen = true)).catch(() => {}), 30);
  await projTab("next-app").click();
  await until(async () => (await root()) === next, 5000);
  await page.waitForTimeout(300);
  clearInterval(watchLoading);
  const after = requests.slice(mark);
  // a stay of more than 2 s in react-app (its open and settle often take that) reads next-app again
  // quietly on return (F1.4, by design): that read's snapshot is the only one it may fetch
  const reread = after.some((r) => r.startsWith("POST /api/scan"));
  check(!after.some((r) => (!reread && /\/api\/snapshots\/[^?]+\.json/.test(r)) || r.includes("/api/agent/history")), `F1.1.b the switch back fetched no snapshot (but a quiet re-read's) and no history (${after.filter((r) => r.includes("/api/snapshots/") || r.includes("/api/scan") || r.includes("history")).join(", ")})`);
  check(!loadingSeen, "F1.1.b no loading screen");
  const snapB = await store<{ visible: string[]; past: number; sel?: string }>("({ visible: s.visible, past: s.past.length, sel: s.selectedId })");
  const codeB = await page.evaluate(() => { const c = (window as any).__raeCodeStore.getState(); return { tabs: c.tabs, active: c.active, dirty: c.dirty }; });
  check(JSON.stringify(snapA) === JSON.stringify(snapB), `F1.1.a diagram, undo and selection kept (${JSON.stringify(snapA)} vs ${JSON.stringify(snapB)})`);
  check(JSON.stringify(codeA) === JSON.stringify(codeB), `F1.1.a Code tabs, active tab and dirty kept (${JSON.stringify(codeB)})`);
  await page.waitForTimeout(500);
  check((await page.locator(".cm-content").first().innerText()).includes("// x"), "F1.1.a the editor's text still has // x");
  // ⌃Tab with the editor focused: switches, no tab character typed
  await page.locator(".cm-content").first().click();
  const textBefore = await page.locator(".cm-content").first().innerText();
  await page.keyboard.press("Control+Tab");
  await until(async () => (await root()) === react, 3000);
  check((await root()) === react, "F1.3.c ⌃Tab switches the project");
  await page.keyboard.press("Control+Tab");
  await until(async () => (await root()) === next, 3000);
  await page.waitForTimeout(300);
  check((await page.locator(".cm-content").first().innerText()) === textBefore, "F1.3.c …and inserts no tab in the file");
  // ⌘2 is still a view
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Control+2");
  await page.waitForTimeout(200);
  check((await root()) === next && (await store<string>("s.viewMode")) !== "code", `F1.3.d Ctrl+2 switches the view, not the project (${await store<string>("s.viewMode")})`);
  // the palette: Switch Project
  await page.keyboard.press("Control+Shift+P");
  await page.keyboard.type("Switch Project", { delay: 5 });
  await page.waitForTimeout(300);
  await page.keyboard.press("Enter");
  await until(async () => (await root()) === react, 3000);
  check((await root()) === react, "F1.3.b ⌘⇧P → Switch Project: react-app");
  await projTab("next-app").click();
  await until(async () => (await root()) === next, 3000);
  // close with unsaved files: a confirm names the file; Cancel keeps everything
  await projTab("next-app").hover();
  await tablist().getByRole("button", { name: `Close ${NEXT_LABEL}` }).click({ force: true });
  const confirm = page.getByRole("dialog", { name: `Close ${NEXT_LABEL}?` });
  await confirm.waitFor({ timeout: 3000 }).catch(() => {});
  check((await confirm.innerText().catch(() => "")).includes("components/TodoItem.tsx"), "F1.2.b closing asks, naming the unsaved file");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await page.waitForTimeout(200);
  check((await tablist().getByRole("tab").count()) === 2 && (await root()) === next, "F1.2.b Cancel leaves everything as it was");
  // F1.1.d a comparison kept for ⌃⇧G survives a round trip to another project
  {
    await page.evaluate((dir) => (window as any).__raeProjects.read(dir, { diff: { base: "main~1", head: "main" } }), next);
    await until(async () => !!(await store<boolean>("!!s.snapshot?.diff")), 30000);
    await settle();
    check(await store<boolean>("!!s.snapshot?.diff"), "F1.1.d a comparison is open in next-app");
    await page.keyboard.press("Control+Shift+G");
    await until(async () => !(await store<boolean>("!!s.snapshot?.diff")), 5000);
    mark = requests.length;
    await projTab("react-app").click();
    await page.waitForTimeout(2600);
    await projTab("next-app").click();
    await page.waitForTimeout(300);
    const parked = await page.evaluate(() => !!(window as any).__raeWorkspace.getState().parked);
    check(parked, "F1.1.d parked is set after the round trip");
    check(!requests.slice(mark).some((r) => r.includes("/api/git/trees/remove")), "F1.1.d no trees/remove during the round trip");
    await page.keyboard.press("Control+Shift+G");
    if (!(await until(() => store<boolean>("!!s.snapshot?.diff && Object.keys(s.snapshot.nodes).length > 0"), 5000)))
      console.log("DEBUG", await page.evaluate(() => JSON.stringify({ ws: Object.entries((window as any).__raeWorkspace.getState()).map(([k, v]) => [k, typeof v === "object" ? !!v : v]), diff: !!(window as any).__rae.getState().snapshot?.diff, n: Object.keys((window as any).__rae.getState().snapshot?.nodes ?? {}).length, active: document.activeElement?.outerHTML.slice(0, 160) })));
    check(await store<boolean>("!!s.snapshot?.diff && Object.keys(s.snapshot.nodes).length > 0"), "F1.1.d ⌃⇧G shows the comparison again with its nodes");
    await page.keyboard.press("Control+Shift+G");
    await until(async () => !(await store<boolean>("!!s.snapshot?.diff")), 5000);
  }
  // F1.4.a a script keeps running in the background; the console is as it was
  {
    await page.evaluate(() => (window as any).__raeScripts.getState().run("rae-sleep"));
    await until(async () => (await page.evaluate(() => (window as any).__raeScripts.getState().runs["rae-sleep"]?.summary.status)) === "running", 5000);
    const id = await page.evaluate(() => (window as any).__raeScripts.getState().runs["rae-sleep"]?.summary.id);
    await projTab("react-app").click();
    await page.waitForTimeout(500);
    await projTab("next-app").click();
    await page.waitForTimeout(800);
    const back = await page.evaluate(() => (window as any).__raeScripts.getState().runs["rae-sleep"]?.summary);
    check(back?.id === id && back?.status === "running", `F1.4.a the console lists the same run, still running (${back?.id} ${back?.status})`);
  }
  // F1.4.b a change on disk while away is read on return, quietly; F1.1.a undo, redo, selection and
  // the diagram survive that re-read
  {
    await page.evaluate(() => {
      const s = (window as any).__rae.getState();
      // from a known diagram, so both additions below are steps of their own (earlier checks may have shown them)
      s.hideNodes(["components/TodoItem.tsx#TodoItem", "components/Header.tsx#Header"]);
      s.addNodes(["components/TodoItem.tsx#TodoItem"], { select: "components/TodoItem.tsx#TodoItem" });
      s.addNodes(["components/Header.tsx#Header"]);
      s.undo();
    });
    const keptState = "({ visible: s.visible, past: s.past.length, future: s.future.length, sel: s.selectedId })";
    const beforeAway = await store<{ past: number; future: number }>(keptState);
    await projTab("react-app").click();
    await page.waitForTimeout(300);
    writeFileSync(join(next, "components/LateAdded.tsx"), "export function LateAdded() { return <div />; }\n");
    await page.waitForTimeout(2100);
    await projTab("next-app").click();
    let quietSeen = false;
    const got = await until(async () => {
      if (await store<boolean>("!!s.scan?.quiet")) quietSeen = true;
      return await store<boolean>("!!s.snapshot.nodes['components/LateAdded.tsx']");
    }, 8000);
    check(got, "F1.4.b the new component is in the snapshot after the switch back");
    check(quietSeen && (await page.locator("[data-loading-screen]").count()) === 0, "F1.4.b read quietly, no loading screen");
    await settle();
    const afterAway = await store<{ past: number; future: number }>(keptState);
    check(beforeAway.past > 0 && beforeAway.future > 0 && JSON.stringify(afterAway) === JSON.stringify(beforeAway), `F1.1.a after more than 2 s away the quiet re-read keeps undo, redo, selection and the diagram (${JSON.stringify(beforeAway)} vs ${JSON.stringify(afterAway)})`);
    await page.evaluate(() => (window as any).__rae.getState().undo());
    check((await store<number>("s.past.length")) === beforeAway.past - 1, "F1.1.a …and Undo still undoes");
  }
  // F1.1.f a reload keeps both tabs and the active one
  await open();
  check((await tablist().getByRole("tab").count()) === 2 && (await root()) === next, `F1.1.f after a reload both tabs are back and next-app is active (${await root()})`);
  {
    // N1 (re-check): a plain mouse wheel over the project strip scrolls it sideways when it overflows
    const strip = tablist();
    await strip.evaluate((el) => {
      el.style.minWidth = "0";
      el.style.width = "120px";
      el.scrollLeft = 0;
    });
    const box = await strip.boundingBox();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.wheel(0, 200);
    await page.waitForTimeout(200);
    const scrolled = await strip.evaluate((el) => ({ left: el.scrollLeft, over: el.scrollWidth > el.clientWidth }));
    const pageY = await page.evaluate(() => window.scrollY);
    check(scrolled.over && scrolled.left > 0 && pageY === 0, `N1 a vertical wheel scrolls the overflowing project strip sideways (scrollLeft ${scrolled.left}, overflow ${scrolled.over})`);
    await strip.evaluate((el) => {
      el.style.minWidth = "";
      el.style.width = "";
    });
    await open(); // the strip measured afresh
  }
  // ── Area 2: Claude threads ──────────────────────────────────────────────────────────────────
  const panel = () => page.getByRole("complementary", { name: "Claude" });
  const box = () => panel().getByRole("textbox", { name: "Message to Claude" });
  const threadTabs = () => page.getByRole("tablist", { name: "Claude threads" });
  const threadTab = (title: string) => threadTabs().getByRole("tab", { name: new RegExp(`^${title}`) });
  const stateOf = (title: string) => threadTab(title).getAttribute("data-claude");
  const logText = () => panel().getByRole("log", { name: "Conversation with Claude" }).innerText();
  const openPanel = async () => {
    if (await box().isVisible().catch(() => false)) return;
    await page.getByRole("button", { name: /^Claude \(/ }).click();
    await box().waitFor({ timeout: 10000 });
  };
  const say = async (text: string) => {
    await box().click();
    await page.keyboard.type(text, { delay: 2 });
    await page.keyboard.press("Enter");
  };
  type Rec = { id: string; title: string; dir?: string; branch?: string; archived?: string; isolated: boolean };
  const threadsOf = async (dir: string) => (await api<{ threads: Rec[] }>(`api/threads?path=${encodeURIComponent(dir)}`)).threads ?? [];
  const newThread = async (title: string) => {
    await threadTabs().waitFor();
    await panel().getByRole("button", { name: "New thread" }).click();
    const dlg = page.getByRole("dialog", { name: /^New thread/ });
    await dlg.getByRole("textbox", { name: /^Title/ }).fill(title);
    await page.waitForTimeout(400); // the git line (isolated needs git)
    await dlg.getByRole("button", { name: "Create thread" }).click();
    await dlg.waitFor({ state: "hidden" });
    await until(async () => (await threadTab(title).getAttribute("aria-selected")) === "true", 5000);
  };

  {
    // D11: with only Main, idle, the status bar still says so (always visible idle)
    const g = page.getByRole("group", { name: "Claude activity" });
    const text = (await g.first().innerText().catch(() => "")).replace(/\s+/g, " ");
    check((await g.count()) === 1 && /Claude · idle/.test(text), `D11 Main alone: the status bar says "Claude · idle" (${text})`);
  }
  await openPanel();
  check((await threadTab("Main").count()) === 1, "F2.3.a the Claude panel's thread strip lists Main");
  await newThread("Fix header");
  const fix = (await threadsOf(next)).find((t) => t.title === "Fix header");
  check(!!fix?.isolated && !!fix.dir && existsSync(fix.dir) && /^rae\/fix-header-/.test(fix.branch ?? ""), `F2.3 "Fix header" is isolated, with its folder and branch (${fix?.branch} ${fix?.dir})`);
  // F2.3.d the next message goes to that thread: [[where]] answers its branch
  await say("[[where]]");
  await until(async () => (await stateOf("Fix header")) === "done", 15000);
  const where = await logText();
  check(where.includes(fix?.branch ?? "??") && /worktree[^\n]*true/.test(where), `F2.3.d [[where]] in the thread answers its branch and a worktree (${where.split("\n").filter((l) => l.includes("fake-where") || l.includes("branch")).join(" | ").slice(0, 200)})`);
  // F2.3.c two threads working at once
  await say("[[sleep 6000]]");
  await until(async () => (await stateOf("Fix header")) === "working", 5000);
  await threadTab("Main").click();
  await until(async () => (await threadTab("Main").getAttribute("aria-selected")) === "true", 3000);
  check(!(await logText()).includes(fix?.branch ?? "??"), "F2.3.d Main's conversation is its own");
  await say("[[sleep 6000]]");
  await until(async () => (await stateOf("Main")) === "working", 5000);
  const agentNow = await api<{ running?: { root: string; thread: string }[] }>("api/agent");
  check((await stateOf("Fix header")) === "working" && (await stateOf("Main")) === "working" && agentNow.running?.length === 2, `F2.3.c both tabs say working, the server runs two (${JSON.stringify(agentNow.running)})`);
  // the status bar: one Claude indicator with the summary, in every view, with the panel closed
  await page.keyboard.press("Escape");
  for (const v of ["diagram", "code", "tree", "preview"]) {
    await page.evaluate((m) => (window as any).__rae.getState().setViewMode(m), v);
    await page.waitForTimeout(150);
    const groups = page.getByRole("group", { name: "Claude activity" });
    const text = (await groups.first().innerText().catch(() => "")).replace(/\s+/g, " ");
    check((await groups.count()) === 1 && /Claude · 2 working/.test(text), `F2.3.a ${v}: one Claude group in the status bar with the summary (${text})`);
    if (v === "diagram") {
      const claudeButtons = await groups.getByRole("button", { name: /^Claude/ }).count();
      const spinners = await page.locator(".rae-status .chakra-spinner").count();
      const onWorking = await groups.locator('[data-state="working"] .chakra-spinner').count();
      check(claudeButtons === 1 && spinners === 1 && onWorking === 1, `D2 while working: one Claude control, one spinner in the status bar, on the working count (buttons ${claudeButtons}, spinners ${spinners}, on working ${onWorking})`);
    }
  }
  await page.evaluate(() => (window as any).__rae.getState().setViewMode("diagram"));
  await until(async () => (await api<{ running?: unknown[] }>("api/agent")).running?.length === 0, 15000);
  await openPanel();
  check((await stateOf("Fix header")) === "done" && (await stateOf("Main")) === "done", `F2.3.b both end done (${await stateOf("Fix header")}, ${await stateOf("Main")})`);
  // F2.3.b needs input: [[bash ls]] in Ask before edits, Allow → done
  await threadTab("Fix header").click();
  const prevMode = await page.evaluate(() => (window as any).__raeAgent.getState().mode);
  await page.evaluate(() => (window as any).__raeAgent.getState().setMode("default"));
  await say("[[bash ls]]");
  await until(async () => (await stateOf("Fix header")) === "needs-input", 8000);
  check((await stateOf("Fix header")) === "needs-input", "F2.3.b [[bash ls]] in Ask before edits → needs-input");
  {
    // D11: the summary's click opens the Claude tab on the waiting thread, focus on the strip
    await threadTab("Main").click();
    await until(async () => (await threadTab("Main").getAttribute("aria-selected")) === "true", 3000);
    await page.keyboard.press("Escape");
    await box().waitFor({ state: "hidden", timeout: 3000 }).catch(() => {});
    const closed = !(await box().isVisible().catch(() => false));
    await page.getByRole("group", { name: "Claude activity" }).getByRole("button", { name: /^Claude/ }).click();
    await until(async () => (await threadTab("Fix header").getAttribute("aria-selected")) === "true", 3000);
    const focused = await page.evaluate(() => document.activeElement?.closest('[role="tablist"]')?.getAttribute("aria-label") + "|" + document.activeElement?.getAttribute("aria-selected"));
    check(closed && (await box().isVisible()) && (await threadTab("Fix header").getAttribute("aria-selected")) === "true" && focused === "Claude threads|true", `D11 the summary's click opens the Claude tab on the needs-you thread and focuses the strip (closed before: ${closed}, focus ${focused})`);
  }
  const t0 = Date.now();
  await panel().getByRole("button", { name: /^Allow/ }).first().click();
  await until(async () => (await stateOf("Fix header")) === "done", 8000);
  check((await stateOf("Fix header")) === "done", `F2.3.b Allow → done (${Date.now() - t0}ms)`);
  // F2.3.f two threads sleeping, a third asking, rae-sleep running: answering and listing stay quick
  await threadTab("Main").click();
  await say("[[sleep 6000]]");
  await threadTab("Fix header").click();
  await say("[[sleep 6000]]");
  await newThread("Ask first");
  await say("[[bash ls]]");
  await until(async () => (await stateOf("Ask first")) === "needs-input", 8000);
  await shot("threads");
  const sleeping = (await page.evaluate(() => (window as any).__raeScripts.getState().runs["rae-sleep"]?.summary.status)) === "running";
  const working = (await stateOf("Main")) === "working" && (await stateOf("Fix header")) === "working";
  const t1 = Date.now();
  await panel().getByRole("button", { name: /^Allow/ }).first().click();
  await until(async () => (await stateOf("Ask first")) === "done", 3000);
  const allowMs = Date.now() - t1;
  const t2 = Date.now();
  await threadsOf(next);
  const listMs = Date.now() - t2;
  check(working && sleeping && (await stateOf("Ask first")) === "done" && allowMs < 1000 && listMs < 1000, `F2.3.f with two threads sleeping and rae-sleep running, Allow completes in ${allowMs}ms and GET /api/threads in ${listMs}ms (working=${working} rae-sleep=${sleeping})`);
  await until(async () => (await api<{ running?: unknown[] }>("api/agent")).running?.length === 0, 10000);
  await page.evaluate((m) => (window as any).__raeAgent.getState().setMode(m), prevMode);
  await threadTab("Fix header").click();
  // F2.2.c a turn goes on across a project switch
  await say("[[sleep 3000]] [[write a.txt]]");
  await until(async () => (await stateOf("Fix header")) === "working", 5000);
  await projTab("react-app").click();
  await until(async () => (await root()) === react, 5000);
  // F1.2.c the background project's tab says Claude is working there
  await until(async () => (await projTab("next-app").getAttribute("data-claude")) === "working", 2000);
  check((await projTab("next-app").getAttribute("data-claude")) === "working", `F1.2.c next-app's tab says working while react-app is on screen (${await projTab("next-app").getAttribute("data-claude")})`);
  await page.waitForTimeout(3000);
  await projTab("next-app").click();
  await until(async () => (await root()) === next, 5000);
  await openPanel();
  await until(async () => (await stateOf("Fix header")) === "done", 8000);
  const conv = await logText();
  check((await stateOf("Fix header")) === "done" && conv.includes("a.txt") && !/stopped/i.test(conv.split("[[sleep 3000]] [[write a.txt]]").pop() ?? ""), "F2.2.c the thread finished while away: done, with its edit, nothing aborted");
  check(existsSync(join(fix!.dir!, "a.txt")) && !existsSync(join(next, "a.txt")), "F2.2.c the edit is in the thread's folder, not the project's");
  // F2.5.a / F2.5.e Open workspace: the thread's own tab, scripts and preview
  await panel().getByRole("group", { name: "Finish the thread" }).getByRole("button", { name: /Open workspace/ }).click();
  await until(async () => (await root()) === fix!.dir, 15000);
  await settle();
  check((await root()) === fix!.dir && (await tablist().getByRole("tab").count()) === 3, `F2.5.a a third tab on the thread's folder (${await root()})`);
  check((await tablist().getByRole("tab", { name: /^Fix header, thread of next-app/ }).count()) === 1, "F2.5.a the tab is named after the thread and its project");
  await openPanel();
  check((await threadTab("Fix header").getAttribute("aria-selected")) === "true" && (await logText()).includes("[[sleep 3000]] [[write a.txt]]"), "F2.5.d the workspace tab's panel shows its thread and its conversation");
  await page.evaluate((d) => (window as any).__raeScripts.getState().load(d), fix!.dir);
  const info = await until(async () => !!(await page.evaluate(() => (window as any).__raeScripts.getState().info?.scripts?.["rae-serve"])), 8000);
  check(info, "F2.5.a the Scripts console lists the thread's own rae-serve");
  await page.evaluate(() => (window as any).__raeScripts.getState().run("rae-serve"));
  await until(async () => !!(await page.evaluate(() => (window as any).__raeScripts.getState().runs["rae-serve"]?.summary.url)), 15000);
  const run = await page.evaluate(() => (window as any).__raeScripts.getState().runs["rae-serve"]?.summary);
  check(run?.dir === fix!.dir && /^http:\/\/(localhost|127\.0\.0\.1)/.test(run?.url ?? ""), `F2.5.e.1 the run's folder is the tree, with an address (${run?.dir} ${run?.url})`);
  let mark2 = requests.length;
  await page.evaluate(() => (window as any).__rae.getState().setViewMode("preview"));
  await until(async () => requests.slice(mark2).some((r) => r.startsWith("POST /api/preview")), 8000);
  check(requests.slice(mark2).some((r) => r.startsWith("POST /api/preview")), "F2.5.e.2 the thread's preview asked for a proxy");
  const proxied = await (await fetch(run!.url)).text().catch(() => "");
  check(proxied.includes(fix!.dir!), "F2.5.e.3 the thread's server runs from the tree");
  await page.evaluate(() => (window as any).__rae.getState().setViewMode("diagram"));
  await projTab("next-app").click();
  await until(async () => (await root()) === next, 5000);
  await page.waitForTimeout(500);
  const own = await page.evaluate(() => (window as any).__raeScripts.getState().runs["rae-serve"]?.summary.status);
  check(own !== "running", `F2.5.e.4 the project's own tab has no rae-serve run (${own})`);
  // F2.5.b the worktree isn't under Recent
  await page.keyboard.press("Control+o");
  const sw2 = page.getByRole("dialog", { name: "Switch folder" });
  await sw2.waitFor();
  check((await sw2.getByText(fix!.dir!.split("/").at(-1)!, { exact: true }).count()) === 0 && (await sw2.getByText(/rae-ws-e2e.*threads/).count()) === 0, "F2.5.b the thread's folder isn't under Recent");
  await page.keyboard.press("Escape");
  // F2.4.b Discard: confirm, archived, the tree and the workspace tab gone (F2.5.c)
  await openPanel();
  await threadTab("Fix header").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Discard…" }).click();
  await page.getByRole("dialog", { name: /^Discard Fix header/ }).getByRole("button", { name: "Discard" }).click();
  await until(async () => (await threadsOf(next)).find((t) => t.id === fix!.id)?.archived === "discarded", 10000);
  check(!existsSync(fix!.dir!), "F2.4.b discarded: the tree no longer exists");
  await until(async () => (await tablist().getByRole("tab").count()) === 2, 5000);
  check((await tablist().getByRole("tab").count()) === 2, "F2.5.c the workspace tab closed");
  const treeSnaps = async () => (await api<{ snapshots: { rootDir?: string }[] }>("api/snapshots/")).snapshots.filter((s) => s.rootDir === fix!.dir);
  await until(async () => (await treeSnaps()).length === 0, 8000);
  const left = await treeSnaps();
  check(left.length === 0, `F2.5.c its snapshots are gone (${left.length})`);
  // F2.4.a Apply: a second thread writes src/t.txt, Apply puts it in the working tree
  await newThread("Add note");
  await say("[[write src/t.txt]]");
  await until(async () => (await stateOf("Add note")) === "done", 10000);
  await panel().getByRole("group", { name: "Finish the thread" }).getByRole("button", { name: "Apply to my working tree" }).click();
  await until(async () => existsSync(join(next, "src/t.txt")), 8000);
  check(existsSync(join(next, "src/t.txt")), "F2.4.a Apply put src/t.txt in the working tree");
  await until(async () => (await threadTab("Add note").count()) === 0, 5000);
  check((await threadTab("Add note").count()) === 0, "F2.4.a the applied thread leaves the strip");
  {
    // S8: while the git check hasn't answered, the dialog creates nothing (it can't know isolated yet)
    let release!: () => void;
    const held = new Promise<void>((ok) => (release = ok));
    await page.route(/\/api\/git\?/, async (r) => (await held, r.continue().catch(() => {})));
    const before = (await threadsOf(next)).length;
    await panel().getByRole("button", { name: "New thread" }).click();
    const dlg = page.getByRole("dialog", { name: /^New thread/ });
    await dlg.getByRole("textbox", { name: /^Title/ }).fill("Too quick");
    const create = dlg.getByRole("button", { name: "Create thread" });
    const disabled = await create.isDisabled();
    await page.keyboard.press("Control+Enter");
    await page.waitForTimeout(500);
    const after = (await threadsOf(next)).length;
    release();
    await page.unroute(/\/api\/git\?/);
    await until(async () => !(await create.isDisabled()), 5000);
    check(disabled && after === before && !(await create.isDisabled()), `S8 New thread: Create waits for the git check (disabled ${disabled}, threads ${before} → ${after})`);
    await page.keyboard.press("Escape");
    await dlg.waitFor({ state: "hidden" });
  }
  // F2.3.e after a reload the threads are back, none working, and their conversations kept (B1: Create and send)
  await panel().getByRole("button", { name: "New thread" }).click();
  {
    const dlg = page.getByRole("dialog", { name: /^New thread/ });
    await dlg.getByRole("textbox", { name: /^Title/ }).fill("Later");
    await dlg.getByRole("textbox", { name: /^First message/ }).fill("remember this conversation");
    const go = dlg.getByRole("button", { name: "Create and send" });
    await until(async () => !(await go.isDisabled()), 5000);
    await go.click();
    await dlg.waitFor({ state: "hidden" });
  }
  await until(async () => (await stateOf("Later")) === "done", 10000);
  await page.waitForTimeout(800); // the save's 600 ms
  await open();
  await openPanel();
  check((await threadTab("Later").count()) === 1 && ["idle", "done", "failed", null].includes(await stateOf("Main")), `F2.3.e after a reload the thread tabs are back (${await stateOf("Main")})`);
  await threadTab("Later").click();
  await until(async () => (await logText()).includes("remember this conversation"), 5000);
  check((await logText()).includes("remember this conversation"), "B1/F2.3.e a thread started with Create and send keeps its conversation after a reload");
  await threadTab("Main").click();
  await until(async () => (await logText()).includes("[[sleep 6000]]"), 5000);
  check((await logText()).includes("[[sleep 6000]]"), "F2.3.e Main keeps its conversation after a reload");
  // ── Area 3: AI settings, mine and the project's (reduced: Model and Default mode) ─────────────
  const lastLine = async (prefix: string) => (await logText()).split("\n").filter((l) => l.startsWith(prefix)).at(-1) ?? "";
  await threadTab("Main").click();
  await say("[[settings]]");
  await until(async () => (await lastLine("fake-settings")) !== "", 8000);
  const plain = JSON.parse((await lastLine("fake-settings")).slice("fake-settings ".length) || "{}");
  check(plain.model == null && plain.effort == null && !plain.instructions, `F3.1.e every field on default: no model, effort or instructions sent (${JSON.stringify(plain)})`);
  const settingsDlg = page.getByRole("dialog", { name: "Settings" });
  const openClaudeSettings = async () => {
    await page.evaluate(() => (window as any).__rae.getState().setSettingsOpen(true));
    await settingsDlg.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: /^Claude/ }).click();
  };
  await openClaudeSettings();
  await settingsDlg.getByText(`This project (${NEXT_LABEL})`).click();
  await settingsDlg.getByRole("combobox", { name: "Model" }).selectOption("opus");
  await settingsDlg.getByRole("combobox", { name: "Default mode" }).selectOption("plan");
  await page.keyboard.press("Escape");
  await settingsDlg.waitFor({ state: "hidden" });
  check((await page.evaluate(() => (window as any).__raeAgent.getState().mode)) === "plan", "F3.1 the project's Default mode is the composer's mode");
  await page.evaluate(() => (window as any).__raeAgent.getState().setMode("edit"));
  await say("[[settings]]");
  await until(async () => (await lastLine("fake-settings")).includes("opus"), 8000);
  check((await lastLine("fake-settings")).includes('"model":"opus"'), `F3.1.d next-app's project Model is sent (${await lastLine("fake-settings")})`);
  // F3.1.f an isolated thread of next-app gets next-app's settings
  await newThread("Settings check");
  await say("[[settings]]");
  await until(async () => (await lastLine("fake-settings")) !== "", 8000);
  check((await lastLine("fake-settings")).includes('"model":"opus"'), `F3.1.f the isolated thread runs with next-app's settings (${await lastLine("fake-settings")})`);
  // react-app has no project settings: mine (none) apply
  await projTab("react-app").click();
  await until(async () => (await root()) === react, 5000);
  await openPanel();
  await say("[[settings]]");
  await until(async () => (await lastLine("fake-settings")) !== "", 8000);
  check(!(await lastLine("fake-settings")).includes("opus"), `F3.1.d react-app doesn't get next-app's model (${await lastLine("fake-settings")})`);
  // mine: Model sonnet applies in react-app
  await openClaudeSettings();
  await settingsDlg.getByRole("combobox", { name: "Model" }).selectOption("sonnet");
  await page.keyboard.press("Escape");
  await say("[[settings]]");
  await until(async () => (await lastLine("fake-settings")).includes("sonnet"), 8000);
  check((await lastLine("fake-settings")).includes('"model":"sonnet"'), "F3.1.c my Model applies where the project sets none");
  await projTab("next-app").click();
  await until(async () => (await root()) === next, 5000);
  // @@SECTIONS@@
} catch (e) {
  fail(`stopped: ${(e as Error).stack ?? e}`);
  await shot("failure");
}

if (errors.length) fail(`console errors:\n${errors.join("\n")}`);
await browser.close();
if (failures) {
  console.error(`✖ ${failures} failed`);
  if (process.env.SHOW_LOG) console.error(serverLog.slice(-4000));
} else console.log("✔ workspace e2e passed");
void existsSync;
process.exit(process.exitCode ?? 0);
