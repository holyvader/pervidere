/**
 * The theme's shape in the browser (LOOK-R43, LOOK-R44): a custom theme picks Simple, Round and Cut in its
 * editor; tabs, the switch, buttons, a field, a message and the dialog are measured in each, dark and light.
 *
 *   bun packages/viewer/e2e/themeShapes.ts        SHOTS=<folder> keeps a picture of each
 */
import { join } from "node:path";
import { chromium } from "playwright-core";
import { fixtureLogin, openViewer } from "./session.ts";

const url = await openViewer();
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? "/opt/pw-browsers/chromium" });
const problems: string[] = [];
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "✓" : "✗"} ${what}`);
  if (!ok) problems.push(what);
};

type Win = { __pv: { getState(): { snapshot?: unknown } }; __pvCode: { openCode(o: { file: string; line: number }): void }; __pvAgent: { setState(s: object): void } };

async function run(mode: "dark" | "light") {
  const page = await browser.newPage({ viewport: { width: 1280, height: 760 }, deviceScaleFactor: process.env.SHOTS ? 2 : 1, httpCredentials: fixtureLogin(url) });
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (e) => check(false, `${mode}: no page error (${e.message})`));
  await page.addInitScript((theme) => localStorage.getItem("pervidere.theme") ?? localStorage.setItem("pervidere.theme", theme), mode === "dark" ? "pervidere" : "pervidere-light");
  await page.goto(url);
  await page.waitForFunction(() => { const w = window as unknown as Win; return !!w.__pv?.getState().snapshot && !!w.__pvCode && !!w.__pvAgent; }, null, { timeout: 40_000 });
  await page.evaluate(() => (window as unknown as Win).__pvCode.openCode({ file: "components/TodoItem.tsx", line: 1 }));
  await page.keyboard.press("Control+j");
  await page.locator(".pv-bpanel__tab").first().waitFor();
  await page.evaluate(() => (window as unknown as Win).__pvAgent.setState({ items: [{ kind: "user", text: "Show how many todos are left", at: Date.now() }] }));
  await page.locator(".pv-cut--mirror").first().waitFor();

  await page.keyboard.press("Control+,");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: /^New theme from/ }).click();
  const shape = dialog.getByRole("radiogroup", { name: "Shape" });
  const pick = (name: string) => shape.getByRole("radio", { name }).click();

  /** What is on screen: each part's four corners, and how far a tab is under its strip's top. */
  const look = () =>
    page.evaluate(() => {
      const of = (selector: string) => {
        const el = document.querySelector(selector);
        if (!el) return undefined;
        const s = getComputedStyle(el);
        const r = (c: string) => Math.round(parseFloat(s.getPropertyValue(`border-${c}-radius`)));
        return [r("top-left"), r("top-right"), r("bottom-right"), r("bottom-left")].join(" ");
      };
      const gap = (tab: string, strip: string) => {
        const t = document.querySelector(tab);
        const s = t?.closest(strip);
        return t && s ? Math.round(t.getBoundingClientRect().top - s.getBoundingClientRect().top - s.clientTop) : undefined;
      };
      return {
        file: of('.pv-rtree__tab[aria-selected="true"]'),
        panel: of('.pv-bpanel__tab[aria-selected="true"]'),
        sample: of('.pv-ttab[aria-selected="true"]'),
        well: of('.pv-theme-interface__switch [role="radiogroup"]'),
        segment: of('.pv-theme-interface__switch [role="radio"]'),
        button: of('[role="dialog"] button.pv-cut:not([role="radio"])'),
        field: of('[role="dialog"] input[aria-label="Theme name"]'),
        message: of(".pv-cut--mirror.pv-cut--lg"),
        dialog: of('[role="dialog"].pv-cut--xl, [role="dialog"] .pv-cut--xl'),
        bevel: getComputedStyle(document.querySelector('.pv-rtree__tab[aria-selected="true"]')!).getPropertyValue("corner-top-right-shape"),
        gaps: [gap(".pv-rtree__tab", ".pv-rtree__tabs"), gap(".pv-bpanel__tab", ".pv-bpanel__tabs"), gap(".pv-ttab", ".pv-theme-interface__tabs")].join(" "),
      };
    });
  const four = (n: number) => `${n} ${n} ${n} ${n}`;
  const want: Record<string, object> = {
    Simple: { file: four(0), panel: four(0), sample: four(0), well: four(0), segment: four(0), button: four(0), field: four(0), message: four(0), dialog: four(0) },
    Round: { file: "6 6 0 0", panel: "6 6 0 0", sample: "6 6 0 0", well: four(8), segment: four(6), button: four(6), message: four(12), dialog: four(14) },
    Cut: { file: "0 14 0 0", panel: "0 14 0 0", sample: "0 14 0 0", bevel: "superellipse(0)" },
  };
  for (const [name, parts] of Object.entries(want)) {
    await pick(name);
    await page.waitForTimeout(400);
    const got = await look();
    const off = Object.entries(parts).filter(([k, v]) => got[k as keyof typeof got] !== v);
    check(!off.length, `LOOK-R43 ${mode}, ${name}: every part has the shape${off.length ? ` (${off.map(([k, v]) => `${k}: ${got[k as keyof typeof got]}, not ${v}`).join("; ")})` : ""}`);
    check(got.gaps === "3 3 3", `LOOK-R44 ${mode}, ${name}: a tab starts 3px under the top of its strip (${got.gaps})`);
    check((await dialog.getByText("Selected tab: cut edge").count()) === (name === "Cut" ? 1 : 0), `${mode}, ${name}: the cut edge's colour is offered for Cut only`);
    if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, `editor-${name.toLowerCase()}-${mode}.png`) });
  }
  // the keyboard and the right-click menu pick one too
  await shape.getByRole("radio", { name: "Cut" }).press("ArrowLeft");
  check((await shape.getByRole("radio", { name: "Round" }).getAttribute("aria-checked")) === "true", `${mode}: the arrows move the pick`);
  await shape.getByRole("radio", { name: "Round" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Use Simple" }).click();
  check((await shape.getByRole("radio", { name: "Simple" }).getAttribute("aria-checked")) === "true", `${mode}: the right-click menu picks a shape`);
  await pick("Round");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await page.reload();
  await page.waitForFunction(() => document.documentElement.getAttribute("data-shape") === "round", null, { timeout: 20_000 });
  check(true, `${mode}: the shape is kept with the theme after a reload`);
  if (process.env.SHOTS) {
    await page.waitForFunction(() => !!(window as unknown as Win).__pv?.getState().snapshot, null, { timeout: 40_000 });
    await page.waitForTimeout(2500);
    await page.screenshot({ path: join(process.env.SHOTS, `app-round-${mode}.png`) });
  }
  await page.close();
}

const done = await Promise.allSettled([run("dark"), run("light")]);
for (const d of done) if (d.status === "rejected") check(false, String(d.reason).slice(0, 600));
await browser.close();
console.log(problems.length ? `${problems.length} problem(s)` : "All good");
process.exit(problems.length ? 1 : 0);
