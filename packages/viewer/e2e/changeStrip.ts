/**
 * The change marks beside the scrollbar, end to end, in Chromium against the Vite dev server (PORT, default 5647):
 * where they are, what they say, a click, the keyboard and the right-click menu, in Code, Call tree and Render tree
 * (contracts IDE-101, LOOK-R18). Self-contained: a small shop with changes that aren't committed.
 * Run: PW_CHROMIUM_PATH=<chromium binary> bun packages/viewer/e2e/changeStrip.ts [outDir]
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { changeFixture } from "./changeFixture.ts";
import { fixtureLogin, signIn } from "./session.ts";

const repo = resolve(import.meta.dir, "../../..");
const port = Number(process.env.PORT ?? 5647);
const url = `http://localhost:${port}/`;
const outDir = process.argv[2];
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-strip-e2e-")));
const proj = join(tmp, "shop");
const snapshots = join(tmp, "snapshots");
mkdirSync(snapshots);
changeFixture(proj);
execFileSync("bun", [join(repo, "packages/scanner/src/cli.ts"), proj, "--no-merge", "--out", snapshots], { cwd: repo, stdio: "ignore" });
const server: ChildProcess = spawn("bun", ["run", "dev", "--", "--port", String(port), "--strictPort"], { cwd: repo, env: { ...process.env, PERVIDERE_SNAPSHOTS: snapshots }, detached: true, stdio: ["ignore", "pipe", "pipe"] });
process.on("exit", () => {
  try {
    process.kill(-server.pid!, "SIGTERM");
  } catch {
    /* gone */
  }
  rmSync(tmp, { recursive: true, force: true });
});
await signIn(server, proj);

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH, ignoreDefaultArgs: ["--hide-scrollbars"] });
const page = await browser.newPage({ viewport: { width: 1400, height: 640 }, deviceScaleFactor: 2, httpCredentials: fixtureLogin(url) });
await page.addInitScript(() => localStorage.getItem("pervidere.agentOpen") ?? localStorage.setItem("pervidere.agentOpen", "false"));
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
let failed = 0;
const check = (cond: boolean, msg: string, detail?: unknown) => {
  if (!cond) failed++;
  console[cond ? "log" : "error"](`${cond ? "✓" : "✖"} ${msg}${cond || detail === undefined ? "" : ` — got ${JSON.stringify(detail)}`}`);
};
const shot = async (name: string) => outDir && (mkdirSync(outDir, { recursive: true }), await page.screenshot({ path: join(outDir, `${name}.png`) }));
const marks = page.locator(".pv-changes-strip__mark");
const tip = page.locator(".pv-changes-strip__tip");
const labels = () => marks.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label") ?? ""));
const open = async (view: "code" | "calls" | "tree", file = "src/checkout/Checkout.tsx") => {
  await page.evaluate((f) => (window as any).__pvCode.openCode({ file: f, line: 1 }), file);
  await page.evaluate((v) => (window as any).__pv.getState().setFileView(v), view);
};
/** The strip against its view's scrollbar: how far its right edge is from the content's, and the view's own size. */
const place = (sel: string) =>
  page.locator(sel).first().evaluate((s) => {
    const strip = document.querySelector(".pv-changes-strip")!.getBoundingClientRect();
    const r = s.getBoundingClientRect();
    return { gap: Math.round(r.left + s.clientWidth - strip.right), width: Math.round(strip.width), tops: Math.round(strip.top - r.top), high: Math.round(strip.height - s.clientHeight), scrolls: s.scrollHeight > s.clientHeight, bar: (s as HTMLElement).offsetWidth - s.clientWidth };
  });
const beside = (p: Awaited<ReturnType<typeof place>>) => p.gap === 0 && p.width === 3 && p.tops === 0 && Math.abs(p.high) <= 1;
/** Is what's lit in the middle part of the view? */
const litSeen = (scroller: string, lit: string) =>
  page.waitForFunction(([s, l]) => {
    const box = document.querySelector(s!)!.getBoundingClientRect();
    const r = document.querySelector(l!)?.getBoundingClientRect();
    return !!r && r.top >= box.top && r.top < box.bottom;
  }, [scroller, lit], { timeout: 3000 }).then(() => true, () => false);
const menuItems = () => page.getByRole("menuitem").allInnerTexts().then((t) => t.map((x) => x.trim().split("\n")[0]!));

try {
  await page.goto(url);
  await page.waitForFunction(() => (window as any).__pv?.getState().snapshot && (window as any).__pvCode, null, { timeout: 30000 });

  // ── Code ──
  await open("code");
  await marks.first().waitFor({ timeout: 10000 });
  await page.waitForTimeout(500);
  const code = await labels();
  check(["Added · line", "Changed · line"].every((w) => code.some((l) => l.startsWith(w))), "IDE-101 Code marks what was added and changed", code);
  const codeAt = await place(".cm-scroller");
  check(beside(codeAt) && codeAt.scrolls && codeAt.bar > 0, "LOOK-R18 the strip is left of the scrollbar, as high as the view", codeAt);
  await marks.last().hover();
  check(/^(Added|Changed|Removed) · .*\d+ of \d+$/.test((await tip.innerText()).replace(/\s+/g, " ")), "IDE-101 pointing at a mark says what changed", await tip.innerText());
  await shot("code");
  await marks.last().click();
  check(await litSeen(".cm-scroller", ".cm-pvLit"), "IDE-101 a click goes to the change and lights its lines");
  check(await page.locator(".cm-scroller").evaluate((s) => s.scrollTop > 0), "the file scrolled there");
  await shot("code-lit");
  await page.waitForTimeout(1900);
  check((await page.locator(".cm-pvLit").count()) === 0, "the light goes out");
  await marks.first().click();
  await page.keyboard.press("ArrowDown");
  check(await marks.nth(1).evaluate((e) => e === document.activeElement), "IDE-101 ↓ goes to the next mark");
  await page.keyboard.press("Shift+F10");
  await page.getByRole("menuitem", { name: "Next change" }).waitFor({ timeout: 3000 });
  const codeMenu = await menuItems();
  check(["Show change", "Previous change", "Next change", "Copy old text", "Revert this change"].every((w) => codeMenu.includes(w)) && codeMenu.filter((w) => w === "Next change").length === 1, "IDE-101 a mark's menu: the steps and the change's own actions", codeMenu);
  await page.keyboard.press("Escape");
  // an edit moves and adds marks
  const before = (await labels()).length;
  await page.locator(".cm-content").click({ position: { x: 200, y: 6 } });
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("// first\n");
  // (it is "Changed" until the line's break is typed)
  await page.waitForFunction(() => document.querySelector(".pv-changes-strip__mark")?.getAttribute("aria-label")?.startsWith("Added · line 1,"), null, { timeout: 4000 }).catch(() => undefined);
  check((await labels())[0]?.startsWith("Added · line 1,") === true && (await labels()).length > before, "IDE-101 typing marks at once", await labels());
  await page.keyboard.press("Control+z");
  await open("code", "src/checkout/totals.ts");
  await page.locator(".pv-changes-strip__mark[data-change=removed]").waitFor({ timeout: 5000 }).catch(() => undefined);
  const totals = await labels();
  check(totals.length === 2 && totals[0]!.startsWith("Removed · after line 6"), "IDE-101 and what was removed, where it was", totals);
  await shot("code-removed");
  // nothing changed: no strip
  await open("code", "src/checkout/types.ts");
  await page.waitForTimeout(1200);
  check((await page.locator(".pv-changes-strip").count()) === 0, "LOOK-R18 a file without changes has no strip");

  // a new file: its lines keep their bars, but no strip, in any view
  for (const view of ["code", "calls", "tree"] as const) {
    await open(view, "src/checkout/Gift.tsx");
    const own = view === "code" ? ".cm-pvDiff[data-diff=added]" : ".pv-view__scroll .pv-base-letter";
    const marked = await page.locator(own).first().waitFor({ timeout: 6000 }).then(() => true, () => false);
    await page.waitForTimeout(500);
    check(marked && (await page.locator(".pv-changes-strip").count()) === 0, `IDE-101 a new file has no marks beside the scrollbar (${view})`, { marked });
    await shot(`new-${view}`);
  }

  // ── the trees ──
  for (const [view, name] of [["calls", "Call tree"], ["tree", "Render tree"]] as const) {
    await open(view);
    await page.locator(".pv-rtree__row").first().waitFor({ timeout: 8000 });
    await page.evaluate(() => {
      const s = (window as any).__pv.getState();
      s.select((Object.values(s.snapshot.nodes) as any[]).find((n) => n.name === "Checkout" && n.filePath.endsWith("Checkout.tsx")).id);
    });
    await page.waitForTimeout(500);
    await page.getByRole("button", { name: "Expand all" }).first().click();
    await marks.first().waitFor({ timeout: 8000 });
    await page.waitForTimeout(400);
    const all = await labels();
    const letters = await page.locator(".pv-view__scroll .pv-base-letter").count();
    check(all.length > 1 && letters > 0 && (await page.locator(".pv-view__scroll [data-strip]").count()) === letters, `IDE-101 ${name}: the marked rows are the rows with a letter`, { all, letters });
    const at = await place(".pv-view__scroll");
    check(beside(at) && at.scrolls, `LOOK-R18 ${name}: beside the scrollbar`, at);
    await marks.last().hover();
    await shot(view);
    await marks.last().click();
    check(await litSeen(".pv-view__scroll", "[data-strip-lit]"), `IDE-101 ${name}: a click goes to the row and lights it`);
    await marks.last().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Previous change" }).waitFor({ timeout: 3000 });
    const menu = await menuItems();
    check(["Show change", "Previous change", "Next change"].every((w, i) => menu[i] === w) && menu.length > 5, `IDE-101 ${name}: a mark's menu, then the element's own`, menu);
    await shot(`${view}-menu`);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Collapse all" }).first().click();
    await page.waitForFunction(() => document.querySelector(".pv-changes-strip__mark[data-inside]"), null, { timeout: 4000 }).catch(() => undefined);
    const closed = await marks.evaluateAll((els) => els.filter((e) => e.hasAttribute("data-inside")).map((e) => e.getAttribute("aria-label")));
    const own = await labels();
    check(closed.some((l) => / inside /.test(l ?? "")) || own.some((l) => / more inside/.test(l)), `IDE-101 ${name}: closed, the row says what it hides`, own);
    await shot(`${view}-closed`);
  }
  check(errors.length === 0, "no page errors", errors);
} catch (e) {
  failed++;
  console.error("✖", e);
  await shot("failed");
}
await browser.close();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
