import { expect, test } from "bun:test";
import { join } from "node:path";

/** Chromium ignores ::-webkit-scrollbar on an element that sets either: the system's bar would be back there. */
test("every scrollbar is the design system's: no scrollbar-width but none, no scrollbar-color", async () => {
  const packages = join(import.meta.dir, "../..");
  const odd: string[] = [];
  for (const file of new Bun.Glob("{viewer,design-system}/src/**/*.{css,ts,tsx}").scanSync(packages)) {
    if (/scrollbars\.css$|\.generated\.ts$/.test(file)) continue;
    const text = await Bun.file(join(packages, file)).text();
    for (const [line] of text.matchAll(/scrollbar-?(?:width|color)["']?\s*[:=].{0,24}/gi)) if (!/^scrollbar-?width["']?\s*[:=]\s*[{"']*none/i.test(line)) odd.push(`${file}: ${line}`);
  }
  expect(odd).toEqual([]);
});
