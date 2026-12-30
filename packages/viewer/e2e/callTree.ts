/**
 * The Call tree's look, end to end, in Chromium against the Vite dev server (PORT, default 5641): its switch
 * beside the file's (LOOK-R11), its line numbers' column (LOOK-R12), what the two numbers open (IDE-80), the
 * editor's colours and the switch's right-click menu. Self-contained: a small app with a class far down a long file.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/callTree.ts [outDir]   (KEEP=1 leaves server and folder)
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { fixtureLogin, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5641);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const keep = process.env.KEEP === "1";
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-calltree-e2e-")));
const proj = join(tmp, "shop");
const blank = (n: number) => "//\n".repeat(n);
const FILES: Record<string, string> = {
  "package.json": `{ "name": "shop", "dependencies": { "next": "16.0.0" } }`,
  "src/Cart.tsx": `const Row = () => <li>one</li>;\nexport function Cart() {\n  return <ul><Row /></ul>;\n}\n`,
  "src/hooks/useBooking.ts": `import { getBooking } from "../server/booking";\nimport { revalidate } from "../server/revalidate";\n\nexport function useBooking(id: string) {\n  revalidate();\n  return getBooking(id, "EUR");\n}\n`,
  "src/server/revalidate.ts": `import { revalidatePath } from "next/cache";\n\nexport function revalidate() {\n  revalidatePath("/cart");\n}\n`,
  "src/server/booking.ts": `import { AccountService } from "./client";\nimport { logger } from "./logger";\n${blank(38)}export function getBooking(id: string, currency?: string) {\n  logger.info("booking");\n  return AccountService.getBooking({ id, currency });\n}\n`,
  "src/server/logger.ts": `export const logger = {\n  info(msg: string, meta?: object) {\n    write(msg);\n  },\n};\nexport function write(msg: string) {\n  return msg.length;\n}\n`,
  "src/server/client.ts": `import { headers } from "next/headers";\nimport { Configuration } from "./runtime";\nimport { fetchWithTimeout } from "./fetchWithTimeout";\n${blank(170)}export class AccountService {\n  static getBooking({ id, currency = "EUR", retry = false, tries = 3 }: { id: string; currency?: string; retry?: boolean; tries?: number }) {\n    AccountService.initialize({ token: id });\n    return fetchWithTimeout(\`/bookings/\${id}\`, 10);\n  }\n${blank(1580)}  static initialize({ token, withoutAuthorization = false }: { token: string; withoutAuthorization?: boolean }) {\n    headers();\n    return new Configuration(token);\n  }\n}\n`,
  "src/server/runtime.ts": `${blank(50)}export class Configuration {\n  constructor(private token: string) {\n    querystring({ token });\n  }\n}\n${blank(250)}export function querystring(params: object, prefix = "") {\n  return single(prefix, params);\n}\nexport function single(key: string, value: unknown) {\n  return key + value;\n}\n`,
  "src/server/fetchWithTimeout.ts": `${blank(12)}export async function fetchWithTimeout(input: string, timeout: number) {\n  const res = await fetch(input);\n  if (!res.ok) throw new TimeoutError(timeout);\n  return res;\n}\nexport class TimeoutError extends Error {}\n`,
};
for (const [path, text] of Object.entries(FILES)) {
  mkdirSync(dirname(join(proj, path)), { recursive: true });
  writeFileSync(join(proj, path), text);
}
const snapshots = join(tmp, "snapshots");
mkdirSync(snapshots);
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), proj, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });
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
await signIn(server, proj);

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1500, height: 900 }, deviceScaleFactor: 2, httpCredentials: fixtureLogin(url) });
await page.addInitScript(() => localStorage.getItem("pervidere.agentOpen") ?? localStorage.setItem("pervidere.agentOpen", "false"));
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
let failed = 0;
const check = (cond: boolean, msg: string, detail?: unknown) => {
  if (!cond) failed++;
  console[cond ? "log" : "error"](`${cond ? "✓" : "✖"} ${msg}${cond || detail === undefined ? "" : ` — got ${JSON.stringify(detail)}`}`);
};
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));

const open = async (file: string) => {
  await page.evaluate((f) => (window as any).__pvCode.openCode({ file: f, line: 1 }), file);
  await page.evaluate(() => (window as any).__pv.getState().setFileView("calls"));
  await page.locator(".pv-calls__code").waitFor({ timeout: 8000 });
};
/** Where each row's gutter ends, its arrow is and its code starts: one value each when they line up. */
const columns = () =>
  page.locator(".pv-calls__code").evaluate((tree) => {
    const at = (sel: string, side: "left" | "right") => [...new Set([...tree.querySelectorAll(`.pv-calls__row > ${sel}`)].map((e) => Math.round(e.getBoundingClientRect()[side])))];
    return { numbers: at(".pv-calls__ln", "right"), folds: at(".pv-calls__fold", "left"), code: at(".pv-calls__src", "left") };
  });

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot && (window as any).__pvCode, null, { timeout: 30000 });
  await page.waitForTimeout(1500);
  await open("src/hooks/useBooking.ts");
  const folded = await columns();
  await page.getByRole("button", { name: "Expand all" }).first().click();
  await page.locator(".pv-calls__row", { hasText: "single" }).first().waitFor({ timeout: 5000 });
  const all = await columns();
  await shot("callees");
  const lines = await page.locator(".pv-calls__code button.pv-calls__ln").allInnerTexts();
  check(new Set(lines.map((l) => l.trim().length)).size >= 3, "the tree has numbers of one to four digits", lines);
  check([all.numbers, all.folds, all.code].every((c) => c.length === 1), "LOOK-R12 numbers, arrows and code each in one column", all);
  check(JSON.stringify(folded) === JSON.stringify(all), "LOOK-R12 opening the folds moves nothing", { folded, all });

  // Settings › Editor › Code font: the trees' too, and back to the app's
  const fontOf = (sel: string) => page.locator(sel).first().evaluate((e) => getComputedStyle(e).fontFamily);
  const setFont = (font: string) => page.evaluate(async (fontFamily) => (await import("/src/lib/editorPrefs.ts" as string)).setEditorPrefs({ fontFamily }), font);
  const appFont = await fontOf(".pv-calls__src");
  await setFont("DejaVu Sans Mono");
  const callFonts = [await fontOf(".pv-calls__src"), await fontOf(".pv-calls__ln"), await fontOf(".pv-calls__place")];
  check(callFonts.every((f) => f.startsWith('"DejaVu Sans Mono"')), "IDE-86 the Call tree is in the code font", callFonts);
  const lined = await columns();
  check([lined.numbers, lined.folds, lined.code].every((c) => c.length === 1), "LOOK-R12 in columns with it too", lined);
  await shot("code-font");
  // every other place with code: what its rule gives, then two of them for real
  const places = ["pv-code", "pv-cdiff", "pv-tip__code", "pv-qdiff__code", "pv-base-peek__code", "pv-codev__hit", "pv-codev__peek-code", "pv-log", "pv-dbg__log", "pv-term__probe", "pv-testsws__snippet", "pv-covmiss__snippet"];
  const notCode = await page.evaluate((classes) => classes.filter((c) => {
    const el = document.body.appendChild(Object.assign(document.createElement("div"), { className: c }));
    const font = getComputedStyle(el).fontFamily;
    el.remove();
    return !font.startsWith('"DejaVu Sans Mono"');
  }), places);
  check(notCode.length === 0, "IDE-86 diffs, peeks, search results, output and snippets are in the code font", notCode);
  await page.evaluate(() => {
    const st = (window as any).__pv.getState();
    st.select((Object.values(st.snapshot.nodes) as any[]).find((n) => n.name === "getBooking" && n.filePath.endsWith("booking.ts")).id);
  });
  await page.locator(".pv-code").first().waitFor({ timeout: 5000 });
  check((await fontOf(".pv-code")).startsWith('"DejaVu Sans Mono"'), "IDE-86 a signature in Details");
  const mono = await page.locator(".pv-dcrumbs").first().evaluate((e) => getComputedStyle(e).fontFamily);
  check(mono.includes("JetBrains Mono") && !mono.includes("DejaVu"), "IDE-86 a path keeps the app's font", mono);
  await shot("code-font-details");
  await page.evaluate(() => (window as any).__pvCode.openCode({ file: "src/Cart.tsx", line: 1 }));
  await page.evaluate(() => (window as any).__pv.getState().setFileView("tree"));
  await page.locator(".pv-rtree__name").first().waitFor({ timeout: 8000 });
  const renderFont = await fontOf(".pv-rtree__name");
  check(renderFont.startsWith('"DejaVu Sans Mono"'), "IDE-86 and the Render tree", renderFont);
  await page.locator(".pv-rtree__name", { hasText: "Cart" }).first().click();
  // (Details' Render tree starts as one line: LOOK-R23)
  const section = page.locator("button[data-part=trigger]", { hasText: "Render tree" }).filter({ has: page.locator("[data-section-summary]") });
  await section.waitFor({ timeout: 5000 });
  check((await section.getAttribute("aria-expanded")) === "false" && (await section.locator("[data-section-summary]").innerText()).length > 0, "LOOK-R23 a closed section says what is in it");
  await section.click();
  await page.locator(".pv-codefont").waitFor({ timeout: 5000 });
  check((await fontOf(".pv-codefont span")).startsWith('"DejaVu Sans Mono"'), "IDE-86 and the one in Details");
  await shot("code-font-render");
  await setFont("");
  check(!(await fontOf(".pv-rtree__name")).includes("DejaVu"), "IDE-86 the app's font again in the Render tree");
  await open("src/hooks/useBooking.ts");
  check((await fontOf(".pv-calls__src")) === appFont && appFont.includes("JetBrains Mono"), "IDE-86 and in the Call tree", appFont);
  await page.waitForTimeout(400); // the switches' colours fade in

  // the two switches
  const look = (name: string) =>
    page.getByRole("radiogroup", { name }).evaluate((g) => {
      const on = getComputedStyle(g.querySelector("[aria-checked=true]")!);
      const off = getComputedStyle(g.querySelector("[aria-checked=false]")!);
      const box = g.getBoundingClientRect();
      const row = g.closest(".pv-codev__path, .pv-crumbs")!.getBoundingClientRect();
      return { right: Math.round(box.right), fills: row.height - box.height <= 1.5, on: [on.color, on.fontWeight, on.boxShadow, on.fontSize, on.backgroundColor], off: [off.color, off.fontWeight, off.backgroundColor] };
    });
  const [views, calls] = [await look("View of this file"), await look("Call hierarchy")];
  check(calls.fills && JSON.stringify([views.on, views.off]) === JSON.stringify([calls.on, calls.off]), "LOOK-R11 Callees / Callers look like the file's views", { views, calls });
  check(Math.abs(views.right - calls.right) <= 2, "LOOK-R11 and end at the same edge", [views.right, calls.right]);

  // the colours: each kind its own, the editor's
  const colour = (row: string, text: string) =>
    page.locator(".pv-calls__row", { hasText: row }).first().locator(".pv-calls__tok", { hasText: new RegExp(`^${text}$`) }).first().evaluate((e) => getComputedStyle(e).color);
  const init = "AccountService.initialize";
  const seen = [await colour(init, "AccountService"), await colour(init, "initialize"), await colour(init, "token"), await colour(init, "false"), await colour(init, "="), await colour("logger.info", "logger"), await colour("Configuration", "new ")];
  check(new Set(seen).size === seen.length, "a class, a function, a parameter, a constant, an operator, an object and a keyword have seven colours", seen);

  // the two numbers
  const row = page.locator(".pv-calls__row", { hasText: init }).first();
  const site = (await row.locator(".pv-calls__ln").innerText()).trim();
  const place = (await row.locator(".pv-calls__place").innerText()).trim();
  const src = FILES["src/server/client.ts"]!.split("\n");
  check(src[Number(site) - 1]!.includes("AccountService.initialize(") && src[Number(place.split(":")[1]) - 1]!.includes("static initialize("), "IDE-80 the call's line at the left, the method's after the file's name", { site, place });
  const active = () => page.locator(".pv-codev .cm-activeLine").first().innerText({ timeout: 8000 });
  await row.locator(".pv-calls__place").click();
  await page.locator(".cm-activeLine", { hasText: "static initialize(" }).first().waitFor({ timeout: 8000 }).catch(() => {});
  check((await active()).includes("static initialize("), "IDE-80 the file's number opens where it's written", await active());
  await open("src/hooks/useBooking.ts");
  await page.getByRole("button", { name: "Expand all" }).first().click();
  await row.locator(".pv-calls__ln").click();
  await page.locator(".cm-activeLine", { hasText: "AccountService.initialize(" }).first().waitFor({ timeout: 8000 }).catch(() => {});
  check((await active()).includes("AccountService.initialize("), "IDE-80 the left one opens the call", await active());

  // right-click on the switch, and Callers
  await open("src/server/booking.ts");
  const dir = page.getByRole("radiogroup", { name: "Call hierarchy" });
  await dir.getByRole("radio", { name: "Callers" }).click({ button: "right" });
  const menu = page.locator("[role=menu]").last();
  await menu.waitFor({ state: "visible", timeout: 3000 });
  const entries = (await menu.locator("[role=menuitem]").allInnerTexts()).map((t) => t.trim());
  check(JSON.stringify(entries) === JSON.stringify(["Callees ✓", "Callers", "Expand all", "Collapse all", "Filter…"]), "the switch's right-click menu", entries);
  const before = await dir.boundingBox();
  await menu.getByRole("menuitem", { name: "Callers" }).click();
  await page.locator(".pv-calls__callers").waitFor({ timeout: 3000 });
  const after = await dir.boundingBox();
  check(Math.abs(before!.x + before!.width - after!.x - after!.width) < 1, "the switch keeps its place when the direction changes", { before, after });
  await shot("callers");
  // a caller pressed: the tree starts there, and the open file's name leads back
  await page.locator(".pv-calls__caller-open", { hasText: "useBooking" }).click();
  await page.locator(".pv-calls__title", { hasText: "useBooking" }).waitFor({ timeout: 4000 }).catch(() => {});
  check((await page.locator(".pv-calls__title").innerText()).includes("useBooking"), "IDE-81 a press on a caller starts the tree at it");
  const crumb = page.locator(".pv-calls .pv-crumbs button", { hasText: "booking.ts" });
  await shot("started-at-caller");
  await crumb.focus();
  await page.keyboard.press("Shift+F10");
  await menu.waitFor({ state: "visible", timeout: 3000 });
  await menu.getByRole("menuitem", { name: "Back to booking.ts" }).click();
  await page.locator(".pv-calls__title", { hasText: "getBooking" }).waitFor({ timeout: 4000 }).catch(() => {});
  check((await page.locator(".pv-calls__title").innerText()).includes("getBooking") && (await crumb.count()) === 0, "IDE-81 Back to booking.ts (its ⇧F10 menu) shows the file's tree again");
  await dir.getByRole("radio", { name: "Callees" }).click();
} catch (e) {
  check(false, String(e));
  await shot("failure");
}
check(errors.length === 0, "no page errors", errors);
await browser.close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
