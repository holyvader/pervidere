import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { closeCodeNav, fileProblems, findDefinition } from "../src/codeNav.ts";
import { legacyConfigLayer, rewriteLegacyConfig } from "../src/tsconfigCompat.ts";

afterAll(() => closeCodeNav());

const OPTIONS = { module: "ESNext", moduleResolution: "bundler", strict: true, noEmit: true };
const MONEY = "export class Money {\n  constructor(public n: number) {}\n}\n";

/** A project with `files` (path → text; objects are written as JSON). */
function project(files: Record<string, string | object>): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pv-alias-")));
  for (const [p, t] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), typeof t === "string" ? t : JSON.stringify(t));
  }
  return dir;
}

describe("TypeScript 5 configs (baseUrl) under TypeScript 7", () => {
  test("a config without baseUrl is left as it is", () => {
    const dir = project({ "tsconfig.json": { compilerOptions: { ...OPTIONS, paths: { "@/*": ["./src/*"] } } } });
    expect(rewriteLegacyConfig(join(dir, "tsconfig.json"))).toBeUndefined();
    expect(legacyConfigLayer(dir)).toEqual({});
  });

  test("paths are made relative to the config, baseUrl becomes a catch-all", () => {
    const dir = project({ "tsconfig.json": '{\n  // comment\n  "compilerOptions": { "baseUrl": "./src", "paths": { "@/*": ["*"], "~lib": ["lib/index.ts"] }, },\n  "include": ["src"]\n}' });
    const json = JSON.parse(rewriteLegacyConfig(join(dir, "tsconfig.json"))!);
    expect(json.compilerOptions.baseUrl).toBeUndefined();
    expect(json.compilerOptions.paths).toEqual({ "@/*": ["./src/*"], "~lib": ["./src/lib/index.ts"], "*": ["./src/*"] });
    expect(json.include).toEqual(["src"]);
  });

  test("an inherited baseUrl re-roots the paths into each config's folder", () => {
    const dir = project({
      "config/base.json": { compilerOptions: { baseUrl: "..", paths: { "@/*": ["src/*"] } } },
      "tsconfig.json": { extends: "./config/base.json", compilerOptions: OPTIONS },
    });
    const layer = legacyConfigLayer(dir);
    expect(JSON.parse(layer[join(dir, "tsconfig.json")]!).compilerOptions.paths).toEqual({ "@/*": ["./src/*"], "*": ["./*"] });
    expect(JSON.parse(layer[join(dir, "config/base.json")]!).compilerOptions.paths).toEqual({ "@/*": ["../src/*"], "*": ["../*"] });
  });

  const cases: [string, Record<string, string | object>, string][] = [
    ["baseUrl + paths", { "tsconfig.json": { compilerOptions: { ...OPTIONS, baseUrl: "./src", paths: { "@/*": ["*"] } }, include: ["src"] } }, "@/models/Money"],
    ["baseUrl alone", { "tsconfig.json": { compilerOptions: { ...OPTIONS, baseUrl: "src" }, include: ["src"] } }, "models/Money"],
    ["baseUrl in an extended config", { "cfg/base.json": { compilerOptions: { baseUrl: "..", paths: { "@/*": ["src/*"] } } }, "tsconfig.json": { extends: "./cfg/base.json", compilerOptions: OPTIONS, include: ["src"] } }, "@/models/Money"],
  ];
  for (const [name, files, spec] of cases)
    test(`the Code view resolves aliases: ${name}`, async () => {
      const dir = project({ ...files, "src/models/Money.ts": MONEY, "src/app/page.ts": `import { Money } from '${spec}';\nexport const m = new Money(1);\n` });
      const { problems, error } = await fileProblems(dir, "src/app/page.ts", "a");
      expect(error).toBeUndefined();
      expect(problems).toEqual([]);
      const def = await findDefinition(dir, "src/app/page.ts", 2, 22, "a");
      expect(def.locations[0]).toMatchObject({ file: "src/models/Money.ts", line: 1 });
    }, 60_000);
});
