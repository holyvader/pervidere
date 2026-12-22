#!/usr/bin/env bun
/**
 * Renders background.html to the .dmg window's background: background.png (660 × 400) and
 * background@2x.png (1320 × 800, Retina; appdmg combines the two). Run after changing the HTML and commit the PNGs (the
 * build doesn't render them):
 *   bun packages/desktop/dmg/render.ts
 * Chromium: PW_CHROMIUM_PATH, otherwise Playwright's default lookup.
 */
import { chromium } from "playwright-core";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const here = import.meta.dir;
// the artwork's text is outlined, so it needs no font
const page = join(here, "background.html");

const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM_PATH });
try {
  for (const [scale, name] of [
    [1, "background.png"],
    [2, "background@2x.png"],
  ] as const) {
    const p = await browser.newPage({ viewport: { width: 660, height: 400 }, deviceScaleFactor: scale });
    await p.goto(pathToFileURL(page).href);
    await p.locator(".window").screenshot({ path: join(here, name) });
    await p.close();
    console.log(`✔ ${name}`);
  }
} finally {
  await browser.close();
}
