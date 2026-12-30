/**
 * YAML and JSON in Code, end to end, in Chromium against the Vite dev server (PORT, default 5624): colours,
 * folding, the breadcrumb's keys with their picker and menu, the pinned lines.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/keyCrumbs.ts [outDir]   (KEEP=1 leaves server and folder)
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { chromium, type Page } from "playwright-core";
import { fixtureLogin, givenViewer, signIn } from "./session.ts";

const service = (name: string, port: number) => `  ${name}:
    image: "ghcr.io/acme/${name}:1.4"
    restart: true
    environment:
      NODE_ENV: production
      PORT: ${port}
      DATABASE_URL: postgres://db:5432/${name}
      EMPTY: null
    ports:
      - "${port}:${port}"
    healthcheck:
      test: [CMD, curl, "-f", "http://localhost:${port}/health"]
      retries: 3
`;
const COMPOSE = `# What runs beside the app
name: shop
x-logging: &logging
  driver: json-file
services:
${["web", "api", "worker", "search"].map((n, i) => service(n, 3000 + i)).join("")}volumes:
  data: {}
`;
const STEPS = `name: ci
on:
  push:
    branches: [main]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
${Array.from({ length: 8 }, (_, i) => `      - name: Step ${i}
        uses: actions/setup-node@v4
        with:
          node-version: ${i}
          cache: npm
          script: |
${Array.from({ length: 8 }, (_, j) => `            echo "line ${j}"`).join("\n")}
`).join("")}`;
const TASKS = JSON.stringify({ name: "shop", tasks: Array.from({ length: 8 }, (_, i) => ({ title: `Task ${i}`, run: { command: "bun", args: Array.from({ length: 12 }, (_, j) => `--flag-${j}`) } })) }, null, 2);
const FILES: Record<string, string> = {
  "config/tasks.json": TASKS,
  "package.json": JSON.stringify({ name: "shop", dependencies: { react: "19.0.0" } }),
  "src/App.tsx": "export function App() {\n  return <p>Shop</p>;\n}\n",
  "docker-compose.yml": COMPOSE,
  ".github/workflows/ci.yaml": STEPS,
};

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5624);
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";
let url = givenViewer() ?? `http://localhost:${port}/`;
let server: ChildProcess | undefined;
let tmp: string | undefined;

if (!process.env.VIEWER_URL) {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-yaml-e2e-")));
  const project = join(tmp, "app");
  for (const [path, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(project, path)), { recursive: true });
    writeFileSync(join(project, path), text);
  }
  const snapshots = join(tmp, "snapshots");
  mkdirSync(snapshots, { recursive: true });
  execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), project, "--no-types", "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });
  server = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env: { ...process.env, PERVIDERE_SNAPSHOTS: snapshots }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  url = `http://localhost:${port}/`;
  process.on("exit", () => {
    if (keep) return console.log(`(KEEP=1: server pid ${server!.pid} on ${url}, folder ${tmp})`);
    try {
      process.kill(-server!.pid!, "SIGTERM");
    } catch {
      /* gone */
    }
    rmSync(tmp!, { recursive: true, force: true });
  });
  await signIn(server!, project);
}

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page: Page = await browser.newPage({ viewport: { width: 1600, height: 950 }, deviceScaleFactor: 2, httpCredentials: fixtureLogin(url) });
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

const crumbs = () => page.locator("[data-key-level]").allInnerTexts();
const pins = async () => (await page.locator(".pv-codev__sticky-text").allInnerTexts()).map((t) => t.trim());
const settle = () => page.waitForTimeout(250);
const open = async (file: string, line: number, col = 0) => {
  await page.evaluate((at) => (window as any).__pvCode.openCode(at), { file, line, col });
  await page.locator(`.pv-codev__code[aria-label="Code of ${file}"] .cm-line`).first().waitFor({ timeout: 8000 });
  await settle();
};
const lineOf = (text: string, part: string) => text.slice(0, text.indexOf(part)).split("\n").length;
const scrollTo = async (top: number) => {
  await page.locator(".cm-scroller").first().evaluate((el, y) => void (el.scrollTop = y), top);
  await settle();
};
/** The height of a line of code (the Density setting's). */
const lineHeight = () => page.locator(".cm-line").nth(1).evaluate((el) => el.getBoundingClientRect().height);
const colour = (text: string) =>
  page.evaluate((t) => {
    const el = [...document.querySelectorAll(".cm-line span")].find((s) => s.textContent === t);
    return el ? getComputedStyle(el).color : undefined;
  }, text);

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot && (window as any).__pvCode, null, { timeout: 20000 });
  await page.waitForTimeout(4000);
  const compose = "docker-compose.yml";
  await open(compose, lineOf(COMPOSE, "PORT: 3001"), 8);
  const got = await crumbs();
  check(got.join(" › ") === "services › api › environment › PORT", "IDE-55 the breadcrumb goes on with the keys around the caret", got);
  await shot("yaml-breadcrumb");

  // colours: each kind its own, not the plain text's
  await scrollTo(0);
  const plain = await page.locator(".cm-content").first().evaluate((el) => getComputedStyle(el).color);
  const kinds = await Promise.all(["services", "production", "true", "3000", "# What runs beside the app"].map(colour));
  check(kinds.every((c) => c && c !== plain) && new Set(kinds).size >= 4, "keys, text, numbers and comments each have a colour (true may share the numbers', as in JSON)", { plain, kinds });

  // folding, from the gutter
  const lines = () => page.locator(".cm-line").allInnerTexts();
  const web = lineOf(COMPOSE, "  web:");
  const foldAt = (line: number) =>
    page.evaluate((n) => {
      const no = [...document.querySelectorAll<HTMLElement>(".cm-lineNumbers .cm-gutterElement")].find((e) => e.textContent === String(n) && e.style.visibility !== "hidden")!.getBoundingClientRect();
      const mark = [...document.querySelectorAll<HTMLElement>(".cm-foldGutter .cm-gutterElement")].find((e) => e.style.visibility !== "hidden" && Math.abs(e.getBoundingClientRect().top - no.top) < 3)!;
      mark.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: mark.getBoundingClientRect().x + 3, clientY: no.top + 8 }));
    }, line);
  await foldAt(web);
  await settle();
  const folded = await lines();
  check(!folded.some((l) => l.includes("acme/web")) && folded.some((l) => l.includes("acme/api")), "a key folds from the gutter, the next one stays", folded.slice(0, 9));
  // the arrows: the folded one always, an open block's with the pointer over the gutter
  const arrows = (sel: string) => page.locator(sel).evaluateAll((els) => els.map((e) => getComputedStyle(e).opacity));
  await page.mouse.move(5, 5);
  await settle();
  const label = await page.locator(".cm-foldPlaceholder").allInnerTexts();
  const hidden = service("web", 3000).trimEnd().split("\n").length - 1;
  check(label.join() === `${hidden} lines`, "IDE-60 folded code says how many lines it hides", label);
  check((await arrows(".cm-pvFold:not([data-open]):visible")).includes("1") && (await arrows(".cm-pvFold[data-open]")).every((o) => o === "0"), "IDE-60 only the folded arrow is in sight away from the gutter");
  await shot("yaml-folded");
  const arrow = page.locator(".cm-foldGutter .cm-gutterElement:visible .cm-pvFold:not([data-open])").last();
  await arrow.hover();
  await settle();
  check((await arrows(".cm-pvFold[data-open]")).every((o) => o === "1"), "IDE-60 the pointer over the gutter shows the open blocks' arrows");
  await shot("yaml-fold-hover");
  await arrow.click({ button: "right" });
  await menu.waitFor({ state: "visible" });
  const foldMenu = (await menu.locator("[role=menuitem]").allInnerTexts()).map((t) => t.trim().split("\n")[0]!.trim());
  check(foldMenu.slice(0, 3).join() === "Unfold,Fold All,Unfold All" && foldMenu.some((t) => t.startsWith("Ask Claude about line")), "an arrow's menu", foldMenu);
  await menu.getByRole("menuitem", { name: "Unfold", exact: true }).click();
  await settle();
  check((await lines()).some((l) => l.includes("acme/web")), "Unfold in the menu opens it");
  await foldAt(web);
  await settle();
  await page.locator(".cm-foldPlaceholder").click();
  await settle();
  check((await lines()).some((l) => l.includes("acme/web")), "a click on the label opens it");

  // sticky lines
  const ci = ".github/workflows/ci.yaml";
  check((await pins()).length === 0, "nothing pinned at the top of a file", await pins());
  await open(ci, 1);
  await scrollTo(0);
  check((await pins()).length === 0, "nothing pinned at the top of a file whose keys are all in sight", await pins());
  await scrollTo((await lineHeight()) * (lineOf(STEPS, "- name: Step 3") + 7));
  const p = await pins();
  check(p.join(" | ") === "jobs: | test: | steps: | - name: Step 3 | with:", "IDE-55 scrolled, the lines around the top stay pinned, a line per level, at most five", p);
  await page.evaluate(() => {
    const at = document.querySelector(".pv-codev__stickies")!.getBoundingClientRect().bottom;
    const line = [...document.querySelectorAll(".cm-line")].find((l) => l.getBoundingClientRect().top > at + 4)!.getBoundingClientRect();
    (window as any).__at = { x: line.x + 200, y: line.y + 8 };
  });
  const spot = await page.evaluate(() => (window as any).__at as { x: number; y: number });
  await page.mouse.click(spot.x, spot.y);
  await settle();
  const deep = await crumbs();
  check(deep.join(" ") === "jobs test steps [3] with script", "a list item is in the breadcrumb by its place", deep);
  await shot("yaml-sticky");
  const lefts = await page.evaluate(() => {
    const x = (el: Element) => {
      const r = document.createRange();
      r.selectNodeContents(el);
      return r.getBoundingClientRect().x;
    };
    const pin = [...document.querySelectorAll(".pv-codev__sticky-text")].find((e) => e.textContent!.trim() === "with:")!;
    const line = [...document.querySelectorAll(".cm-line")].find((e) => e.textContent!.trim() === "with:")!;
    return x(pin) - x(line);
  });
  check(Math.abs(lefts) < 1.5, "a pinned line's text stands where the code's does", lefts);
  await page.locator(".pv-codev__sticky", { hasText: "steps:" }).click();
  await settle();
  const under = await page.evaluate(() => {
    const steps = [...document.querySelectorAll(".cm-line")].find((l) => l.textContent === "    steps:")!.getBoundingClientRect();
    const box = document.querySelector(".pv-codev__stickies")?.getBoundingClientRect();
    return { gap: steps.top - (box?.bottom ?? 0), active: document.querySelector(".cm-activeLine")?.textContent };
  });
  check(Math.abs(under.gap) < 6 && under.active === "    steps:", "a click on a pinned line shows it right under the ones around it", under);

  // ↑ never hides the caret under the pinned lines
  await open(ci, lineOf(STEPS, "- name: Step 6") + 6);
  await scrollTo((await lineHeight()) * (lineOf(STEPS, "- name: Step 6") + 1));
  for (let i = 0; i < 12; i++) await page.keyboard.press("ArrowUp");
  await settle();
  const caret = await page.evaluate(() => document.querySelector(".cm-activeLine")!.getBoundingClientRect().top - (document.querySelector(".pv-codev__stickies")?.getBoundingClientRect().bottom ?? 0));
  check(caret >= -2, "moving up keeps the caret under the pinned lines", caret);

  // menus
  const entries = async () => (await menu.locator("[role=menuitem]").allInnerTexts()).map((t) => t.trim().split("\n")[0]!.trim());
  await open(ci, lineOf(STEPS, "- name: Step 2") + 3, 12);
  const step = page.locator("[data-key-level]", { hasText: "[2]" });
  await step.click();
  await menu.waitFor({ state: "visible" });
  check((await entries())[1] === "[1] name: Step 1", "a click on a level lists what stands beside it", await entries());
  await shot("yaml-picker");
  await menu.getByRole("menuitem", { name: /Step 5/ }).click();
  await settle();
  check((await crumbs()).join(" ").startsWith("jobs test steps [5]"), "picking one goes to it", await crumbs());
  const wanted = "Go to it,Copy,Ask Claude about [5]";
  for (const how of ["mouse", "keyboard"] as const) {
    const five = page.locator("[data-key-level]", { hasText: "[5]" });
    if (how === "mouse") await five.click({ button: "right" });
    else {
      await five.focus();
      await page.keyboard.press("Shift+F10");
    }
    await menu.waitFor({ state: "visible" });
    check((await entries()).join() === wanted, `a level's menu, by the ${how}`, await entries());
    await page.keyboard.press("Escape");
    await settle();
  }
  await page.locator(".pv-codev__sticky").first().click({ button: "right" });
  await menu.waitFor({ state: "visible" });
  check((await entries()).join() === "Go to it,Copy,Ask Claude about jobs", "a pinned line's menu", await entries());
  await page.keyboard.press("Escape");

  // JSON: the same breadcrumb, picker, menu and pinned lines
  const tasks = "config/tasks.json";
  const flag = lineOf(TASKS, "Task 3") + 10;
  await open(tasks, flag, 12);
  check((await crumbs()).join(" ") === "tasks [3] run args [6]", "IDE-55 a JSON file's keys and items are in the breadcrumb", await crumbs());
  await scrollTo((await lineHeight()) * flag);
  check((await pins()).join(" | ") === '"tasks": [ | "run": { | "args": [', "IDE-55 a JSON file's keys stay pinned; a line that is only a bracket doesn't", await pins());
  await shot("json-sticky");
  await page.locator("[data-key-level]", { hasText: "[3]" }).click();
  await menu.waitFor({ state: "visible" });
  check((await entries())[5]!.startsWith('[5] "title": "Task 5"'), "a JSON item is told by its first fields", await entries());
  await settle();
  await shot("json-picker");
  await menu.getByRole("menuitem", { name: /Task 5/ }).click();
  await settle();
  check((await crumbs()).join(" ") === "tasks [5]", "picking a JSON item goes to it", await crumbs());
  await page.locator("[data-key-level]", { hasText: "[5]" }).click({ button: "right" });
  await menu.waitFor({ state: "visible" });
  check((await entries()).join() === wanted, "a JSON level's menu", await entries());
  await page.keyboard.press("Escape");
  await settle();

  // scripts still pin one line, and no keys follow their name
  await open("src/App.tsx", 2);
  check((await page.locator("[data-key-level]").count()) === 0 && /App\.tsx$/.test(await page.locator(".pv-codev__crumbs").innerText()), "IDE-133 a script's breadcrumb ends with the file");
} catch (e) {
  fail(String(e));
  await shot("yaml-failure");
}
check(errors.length === 0, "no page errors", errors);
await browser.close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
