import { expect, test } from "bun:test";
import { join } from "node:path";

/** What a file imports before its own code runs (types aside). */
const importsOf = async (file: string) => new Bun.Transpiler({ loader: "tsx" }).scanImports(await Bun.file(join(import.meta.dir, "../src", file)).text()).filter((i) => i.kind === "import-statement").map((i) => i.path);

// a store reads its settings as its module loads: one loaded with the entry file finds none on the desktop
test("IDE-150 only what brings the stored settings back loads before them", async () => {
  expect(await importsOf("main.tsx")).toEqual(["./lib/storage.ts"]);
  expect(await importsOf("lib/storage.ts")).toEqual(["@pervidere/schema/legacy"]);
  const main = await Bun.file(join(import.meta.dir, "../src/main.tsx")).text();
  expect(main.indexOf("await syncStorage()")).toBeGreaterThan(0);
  expect(main.indexOf('import("./start.tsx")')).toBeGreaterThan(main.indexOf("await syncStorage()"));
});
