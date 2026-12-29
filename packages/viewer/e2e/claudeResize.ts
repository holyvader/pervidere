/**
 * How smooth the Claude panel's width drag is with a long conversation: a drag of the sidebar's edge,
 * one pointer move per frame, with the frame times and where the time went (scripts, styles, layout).
 * Also checks what a drag must keep: the width follows the pointer, is remembered at the end, and the
 * conversation re-renders nothing.
 * Starts its own dev server on the next-app fixture; VIEWER_URL + VIEWER_PASSWORD use a running one (e2e/session.ts).
 * Run: PW_CHROMIUM_PATH=<chromium> bun packages/viewer/e2e/claudeResize.ts [turns]
 */
import { chromium } from "playwright-core";
import { fixtureLogin, openViewer } from "./session.ts";

const url = await openViewer();
const turns = Number(process.argv[2] ?? 60);
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, httpCredentials: fixtureLogin(url) });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto(url);
await page.waitForFunction(() => (window as any).__pv?.getState().snapshot && (window as any).__pvAgent, null, { timeout: 60000 });
await page.waitForTimeout(3000);
await page.getByRole("tab", { name: /^(Show )?Claude/ }).first().click();
await page.getByRole("textbox", { name: "Message to Claude" }).waitFor();
await page.evaluate((n) => {
  const reply = [
    "I committed the work, pushed it, and opened the draft: https://example.com/acme/shop/pull/12",
    "",
    "- **Branch:** `feature/mobile-navigation-like-www`, rebased onto the current `origin/master` (`5a39a5ea`).",
    "- **Commit:** `6936742b feat: mobile navigation bar like the rest of the website`. It holds 45 files, *including* the earlier rewrite in `components/Header.tsx`.",
    "- **Checks:** the hooks (eslint, prettier, `tsc`) passed, and 2 test files with 8 tests passed.",
    "",
    "**Still to do before review:**",
    "",
    "| Where | What | Who |",
    "| --- | --- | --- |",
    "| `app/page.tsx` | Screenshots in both languages, logged out and logged in | you |",
    "| `app/layout.tsx` | The icon in Safari's engine | me |",
    "",
    "```ts",
    "export const items = navigation.filter((item) => item.visible && !item.disabled).map(toMobileItem);",
    "```",
  ].join("\n");
  const items: unknown[] = [];
  for (let i = 0; i < n; i++) {
    items.push({ kind: "user", text: `Turn ${i}: commit it and create the request` }, { kind: "text", text: "Before committing, I need the full set of uncommitted changes and a key for the branch and title." });
    for (let t = 0; t < 3; t++) items.push({ kind: "tool", id: `t${i}-${t}`, name: "Bash", summary: "git status", status: "done" });
    for (let f = 0; f < 12; f++) items.push({ kind: "tool", id: `e${i}-${f}`, name: "Edit", summary: `components/part${f}/index${f}.tsx`, status: "done" });
    items.push({ kind: "text", text: reply }, { kind: "end", ok: true, ms: 145000, costUsd: 0.5 });
  }
  (window as any).__pvAgent.setState({ items });
  // room for the drag: the sidebar folds when the editor and a panel don't fit beside it
  (window as any).__pv.getState().setPanel("diagram", false);
}, turns);
await page.waitForTimeout(1500);

const sash = (await page.getByRole("separator", { name: /^Resize the sidebar/ }).boundingBox())!;
const x = sash.x + sash.width / 2;
const y = 500;
const width = () => page.evaluate(() => (window as any).__pv.getState().sidebarWidth as number);
const before = await width();
const cdp = await page.context().newCDPSession(page);
await cdp.send("Performance.enable");
const metrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));

await page.mouse.move(x, y);
await page.mouse.down();
const start = await metrics();
// one move per frame, dispatched in the page: the frame rate is the page's own, not the test driver's
const run = await page.evaluate(
  async ({ x, y }) => {
    const el = document.querySelector('[role=separator][data-dragging]')!;
    const log = document.querySelector('[role=log][aria-label="Conversation with Claude"]')!;
    let writes = 0;
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (...a) {
      if (String(a[0]).endsWith("sidebarWidth")) writes++;
      return setItem.apply(this, a);
    };
    const frame = () => new Promise<number>((r) => requestAnimationFrame(r));
    const times: number[] = [];
    let lag = 0;
    let last = await frame();
    for (let i = 1; i <= 90; i++) {
      const dx = -Math.round(220 * Math.sin((i / 90) * Math.PI)) - (i === 90 ? 60 : 0);
      el.dispatchEvent(new PointerEvent("pointermove", { clientX: x + dx, clientY: y, pointerId: 1, bubbles: true }));
      const now = await frame();
      times.push(now - last);
      last = now;
      const r = el.getBoundingClientRect();
      lag = Math.max(lag, Math.abs(r.left + r.width / 2 - (x + dx)));
    }
    Storage.prototype.setItem = setItem;
    return { times, lag, writes, nodes: log.querySelectorAll("*").length };
  },
  { x, y },
);
const end = await metrics();
await page.mouse.move(x - 60, y);
await page.mouse.up();
await page.waitForTimeout(400);
const ms = (k: string) => (((end[k]! - start[k]!) * 1000) / run.times.length).toFixed(1);
const sorted = [...run.times].sort((a, b) => a - b);
console.log(`${turns} turns, ${run.nodes} elements`);
console.log(`frames: median ${sorted[45]!.toFixed(1)} ms, p95 ${sorted[85]!.toFixed(1)} ms, worst ${sorted.at(-1)!.toFixed(1)} ms`);
console.log(`per move: scripts ${ms("ScriptDuration")} ms, styles ${ms("RecalcStyleDuration")} ms, layout ${ms("LayoutDuration")} ms; ${run.writes} settings writes`);

const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "✓" : "✖"} ${what}`);
  if (!ok) process.exitCode = 1;
};
const after = await width();
const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("pervidere.sidebarWidth") ?? "0"));
check(run.lag <= 1.5, `the edge stays under the pointer (${run.lag.toFixed(1)} px off at most)`);
check(run.writes === 0, "nothing is written to the settings while dragging");
check(after === before + 60 && saved === after, `the width is kept at the end (${before} → ${after}, saved ${saved})`);

// with a panel beside it, a wide drag folds the sidebar for lack of room: the same drag brings it back
await page.evaluate((w) => {
  (window as any).__pv.getState().setSidebarWidth(w);
  (window as any).__pv.getState().setPanel("diagram", true);
}, before);
await page.waitForTimeout(500);
const edge = (await page.getByRole("separator", { name: /^Resize the sidebar/ }).boundingBox())!;
await page.mouse.move(edge.x + 3, y);
await page.mouse.down();
await page.mouse.move(edge.x - 300, y, { steps: 6 });
await page.waitForTimeout(300);
const folded = await page.locator('[data-container="right"]').getAttribute("aria-hidden");
await page.mouse.move(edge.x + 23, y, { steps: 6 });
await page.waitForTimeout(300);
await page.mouse.up();
await page.waitForTimeout(300);
check(folded === "true" && (await width()) === before - 20, `a drag that folds the sidebar goes on (folded ${folded}, ${before} → ${await width()})`);
check(!errors.length, `no page errors ${errors.join("; ")}`);
await browser.close();
