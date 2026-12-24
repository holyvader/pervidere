import { expect, test } from "bun:test";
import { join } from "node:path";

/** Never called: it tells the Contracts view that this file is about all of the app's code, so a change there puts its result out of date. (Not for a .css file: the view follows imports of code only.) */
export const reads = () => import("../src/main.tsx");

/** Chromium ignores ::-webkit-scrollbar on an element that sets either: the system's bar would be back there. */
test("LOOK-R4 every scrollbar is the design system's: no scrollbar-width but none, no scrollbar-color", async () => {
  const packages = join(import.meta.dir, "../..");
  const odd: string[] = [];
  for (const file of new Bun.Glob("{viewer,design-system}/src/**/*.{css,ts,tsx}").scanSync(packages)) {
    if (/scrollbars\.css$|\.generated\.ts$/.test(file)) continue;
    const text = await Bun.file(join(packages, file)).text();
    for (const [line] of text.matchAll(/scrollbar-?(?:width|color)["']?\s*[:=].{0,24}/gi)) if (!/^scrollbar-?width["']?\s*[:=]\s*[{"']*none/i.test(line)) odd.push(`${file}: ${line}`);
  }
  expect(odd).toEqual([]);
});
