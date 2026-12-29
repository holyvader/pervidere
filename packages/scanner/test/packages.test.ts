import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PackageFolder, PackagesInfo } from "@pervidere/schema";
import { gitBranchRequest } from "../src/gitBranchRoutes.ts";
import { coveredBy, neverInstalled, outdatedPackages, yamlMaps } from "../src/packages.ts";

/* Installed against asked for, on folders written by hand in each manager's format (none is run). */

const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pv-packages-")));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
function project(files: Record<string, string | object>, installed: Record<string, string> = {}) {
  const dir = join(tmp, `p${n++}`);
  const all = { ...files, ...Object.fromEntries(Object.entries(installed).map(([path, version]) => [`${path}/package.json`, { name: path, version }])) };
  for (const [f, text] of Object.entries(all)) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), typeof text === "string" ? text : JSON.stringify(text, null, 2));
  }
  return dir;
}
const said = (folders: PackageFolder[]) => folders.map((f) => [f.path, f.command, ...f.changes.map((c) => `${c.name} ${c.have ?? "-"} > ${c.want}${c.unlocked ? " (package.json)" : ""} @${c.in.join(",")}`), ...(f.others ? [`+${f.others}`] : [])]);
const check = async (dir: string, subfolders = true) => said(await outdatedPackages(dir, undefined, subfolders));

const PKG = { name: "app", dependencies: { a: "^1.0.0", "@s/b": "2.0.0" }, optionalDependencies: { mac: "1.0.0" } };
const npmLock = (a: string, extra: object = {}) => ({
  lockfileVersion: 3,
  packages: {
    "": { dependencies: PKG.dependencies, optionalDependencies: PKG.optionalDependencies },
    "node_modules/a": { version: a },
    "node_modules/@s/b": { version: "2.0.0" },
    "node_modules/a/node_modules/deep": { version: "5.0.0" },
    "node_modules/mac": { version: "1.0.0", optional: true, os: ["darwin"] },
    ...extra,
  },
});
const HAVE = { "node_modules/a": "1.0.0", "node_modules/@s/b": "2.0.0", "node_modules/a/node_modules/deep": "5.0.0" };

describe("npm", () => {
  test("in step: nothing, another system's package left out", async () => {
    expect(await check(project({ "package.json": PKG, "package-lock.json": npmLock("1.0.0") }, HAVE))).toEqual([]);
  });
  test("the lockfile moved, a package is missing, one they use moved", async () => {
    const { "node_modules/@s/b": _, ...have } = HAVE;
    expect(await check(project({ "package.json": PKG, "package-lock.json": npmLock("1.2.0") }, { ...have, "node_modules/a/node_modules/deep": "4.0.0" }))).toEqual([["", "npm install", "@s/b - > 2.0.0 @", "a 1.0.0 > 1.2.0 @", "+1"]]);
  });
  test("package.json moved and the lockfile didn't: only when what is installed doesn't fit", async () => {
    const to = (a: string) => project({ "package.json": { ...PKG, dependencies: { ...PKG.dependencies, a } }, "package-lock.json": npmLock("1.0.0") }, HAVE);
    expect(await check(to("^2.0.0"))).toEqual([["", "npm install", "a 1.0.0 > ^2.0.0 (package.json) @"]]);
    expect(await check(to("^1.0.0 || ^2.0.0"))).toEqual([]);
  });
  test("linked folders, tags and URLs have no version to go by; overrides win over the range", async () => {
    const deps = { a: "file:./vendor/a", b: "latest", c: "github:x/c", d: "^1.0.0" };
    const lock = { lockfileVersion: 3, packages: { "": { dependencies: deps }, "node_modules/a": { link: true, resolved: "vendor/a" }, "node_modules/d": { version: "3.0.0" } } };
    expect(await check(project({ "package.json": { dependencies: deps, overrides: { d: "3.0.0" } }, "package-lock.json": lock }, { "node_modules/a": "9.0.0", "node_modules/b": "1.0.0", "node_modules/c": "1.0.0", "node_modules/d": "3.0.0" }))).toEqual([]);
  });
  test("never installed isn't behind; no lockfile leaves the ranges; one that can't be read too", async () => {
    expect(await check(project({ "package.json": PKG, "package-lock.json": npmLock("1.2.0") }))).toEqual([]);
    for (const lock of [{}, { "package-lock.json": "<<<<<<< HEAD" }] as Record<string, string>[]) expect(await check(project({ "package.json": PKG, ...lock }, { ...HAVE, "node_modules/@s/b": "1.9.0" }))).toEqual([["", "npm install", "@s/b 1.9.0 > 2.0.0 @"]]);
  });
});

const pnpmLock = (a: string, inner: string) => `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true

importers:

  .:
    dependencies:
      '@s/b':
        specifier: 2.0.0
        version: 2.0.0(react@19.0.0)
      a:
        specifier: ^1.0.0
        version: ${a}
    optionalDependencies:
      mac:
        specifier: 1.0.0
        version: 1.0.0

  packages/ui:
    dependencies:
      a:
        specifier: ^1.0.0
        version: ${a}
      app:
        specifier: workspace:*
        version: link:../..
      other:
        specifier: npm:real@^3.0.0
        version: real@3.1.0

packages:

  '@s/b@2.0.0':
    resolution: {integrity: x}

  a@${a}:
    resolution: {integrity: x}
    engines: {node: '>=18'}

  deep@${inner}:
    resolution: {integrity: x}

  mac@1.0.0:
    resolution: {integrity: x}
    os: [darwin]

snapshots:

  a@${a}: {}
`;
const UI = { name: "ui", dependencies: { a: "^1.0.0", app: "workspace:*", other: "npm:real@^3.0.0" } };
const PNPM_HAVE = { "node_modules/a": "1.0.0", "node_modules/@s/b": "2.0.0", "packages/ui/node_modules/a": "1.0.0", "packages/ui/node_modules/app": "0.0.0", "packages/ui/node_modules/other": "3.1.0" };

describe("pnpm", () => {
  const at = (a: string, inner: string, have: Record<string, string> = PNPM_HAVE) =>
    project({ "package.json": PKG, "packages/ui/package.json": UI, "pnpm-workspace.yaml": "packages:\n  - 'packages/*'\n", "pnpm-lock.yaml": pnpmLock(a, inner), "node_modules/.pnpm/lock.yaml": pnpmLock("1.0.0", "5.0.0") }, have);
  test("in step", async () => expect(await check(at("1.0.0", "5.0.0"))).toEqual([]));
  test("a package two workspaces use is one line; what they use is counted", async () => {
    expect(await check(at("1.2.0", "6.0.0"))).toEqual([["", "pnpm install", "a 1.0.0 > 1.2.0 @,packages/ui", "+1"]]);
    expect(await check(at("1.0.0", "6.0.0"))).toEqual([["", "pnpm install", "+1"]]);
  });
  test("under another name", async () => expect(await check(at("1.0.0", "5.0.0", { ...PNPM_HAVE, "packages/ui/node_modules/other": "3.0.0" }))).toEqual([["", "pnpm install", "other 3.0.0 > 3.1.0 @packages/ui"]]));
  test("the project is one workspace: its own packages, installed from there", async () => {
    const dir = at("1.2.0", "6.0.0");
    const got = await outdatedPackages(join(dir, "packages/ui"), dir);
    expect(got).toEqual([{ dir: join(dir, "packages/ui"), path: "", manager: "pnpm", command: "pnpm install", changes: [{ name: "a", have: "1.0.0", want: "1.2.0", in: [""], line: 4 }], others: 0 }]);
  });
});

describe("bun and Yarn", () => {
  test("bun.lock: its own trailing commas, a workspace's own version", async () => {
    const lock = `{ "lockfileVersion": 1, "workspaces": { "": { "name": "app", "dependencies": { "a": "^1.0.0", }, }, "packages/ui": { "name": "ui", "dependencies": { "a": "2.0.0", }, }, }, "packages": { "a": ["a@1.1.0", "", {}, "sha"], "mac": ["mac@1.0.0", "", { "os": "darwin", "dependencies": { "only-mac": "1" }, }, "sha"], "only-mac": ["only-mac@1.0.0", "", {}, "sha"], "ui/a": ["a@2.0.0", "", {}, "sha"], }, }`;
    const files = { "package.json": { name: "app", workspaces: ["packages/*"], dependencies: { a: "^1.0.0" } }, "packages/ui/package.json": { name: "ui", dependencies: { a: "2.0.0" } }, "bun.lock": lock };
    expect(await check(project(files, { "node_modules/a": "1.1.0", "packages/ui/node_modules/a": "2.0.0" }))).toEqual([]);
    expect(await check(project(files, { "node_modules/a": "1.0.0" }))).toEqual([["", "bun install", "a 1.0.0 > 1.1.0 @", "a 1.0.0 > 2.0.0 @packages/ui"]]);
  });
  test("Yarn 1: what it wrote down it installed", async () => {
    const lock = `# yarn lockfile v1\n\n\n"@s/b@2.0.0":\n  version "2.0.0"\n  resolved "https://r/b-2"\n\na@^1.0.0, a@^1.1.0:\n  version "1.2.0"\n  resolved "https://r/a-1.2"\n\ndeep@^5.0.0:\n  version "5.1.0"\n  resolved "https://r/deep-5.1"\n`;
    const was = { lockfileEntries: { "@s/b@2.0.0": "https://r/b-2", "a@^1.0.0": "https://r/a-1.0", "deep@^5.0.0": "https://r/deep-5.0" } };
    expect(await check(project({ "package.json": PKG, "yarn.lock": lock, "node_modules/.yarn-integrity": was }, HAVE))).toEqual([["", "yarn install", "a 1.0.0 > 1.2.0 @", "+1"]]);
  });
  test("Yarn 2+: node_modules, and Plug'n'Play", async () => {
    const lock = `__metadata:\n  version: 8\n\n"@s/b@npm:2.0.0":\n  version: 2.0.0\n  resolution: "@s/b@npm:2.0.0"\n\n"a@npm:^1.0.0":\n  version: 1.2.0\n  resolution: "a@npm:1.2.0"\n\n"app@workspace:.":\n  version: 0.0.0-use.local\n  resolution: "app@workspace:."\n`;
    expect(await check(project({ "package.json": PKG, "yarn.lock": lock }, HAVE))).toEqual([["", "yarn install", "a 1.0.0 > 1.2.0 @"]]);
    const pnp = (a: string) => `const RAW = '["a", "npm:${a}"],\\\n ["@s/b", "npm:2.0.0"]'`;
    expect(await check(project({ "package.json": PKG, "yarn.lock": lock, ".pnp.cjs": pnp("1.0.0") }))).toEqual([["", "yarn install", "a 1.0.0 > 1.2.0 @"]]);
    expect(await check(project({ "package.json": PKG, "yarn.lock": lock, ".pnp.cjs": pnp("1.2.0") }))).toEqual([]);
  });
});

describe("folders", () => {
  const sub = { "tools/package.json": { dependencies: { a: "1.0.0" } }, "tools/yarn.lock": "", "examples/x/package.json": { dependencies: { a: "7.0.0" } } };
  test("a subfolder with its own lockfile installs by itself; one nothing covers isn't looked at", async () => {
    const dir = project({ "package.json": PKG, "package-lock.json": npmLock("1.0.0"), ...sub }, { ...HAVE, "tools/node_modules/a": "0.9.0" });
    expect(await check(dir)).toEqual([["tools", "yarn install", "a 0.9.0 > 1.0.0 @"]]);
    expect(await check(dir, false)).toEqual([]);
  });
  test("what the packages use is named too; a folder nothing was installed in says all it asks for", async () => {
    const files = { "package.json": PKG, "package-lock.json": npmLock("1.0.0") };
    const behind = project(files, { ...HAVE, "node_modules/a/node_modules/deep": "4.0.0" });
    expect((await outdatedPackages(behind, undefined))[0]).toMatchObject({ others: 1, otherNames: ["deep"] });
    expect(neverInstalled(behind, undefined)).toBeUndefined();
    const fresh = project(files);
    expect(neverInstalled(fresh, undefined)).toMatchObject({ dir: fresh, command: "npm install", changes: [{ name: "@s/b", want: "2.0.0", in: [""] }, { name: "a", want: "^1.0.0", in: [""] }] });
    expect(neverInstalled(project({ "package.json": { name: "x" } }), undefined)).toBeUndefined();
  });
  test("workspace lists", () => {
    expect(coveredBy(["packages/*", "!packages/old"], "packages/ui")).toBe(true);
    expect(coveredBy(["packages/*", "!packages/old"], "packages/old")).toBe(false);
    expect(coveredBy(["packages/*"], "packages/ui/test")).toBe(false);
    expect(coveredBy(["apps/**"], "apps/a/b")).toBe(true);
  });
  test("the route: a project the app has read, by POST", async () => {
    const dir = project({ "package.json": PKG, "package-lock.json": npmLock("1.2.0") }, HAVE);
    const ctx = { threadsRoot: join(tmp, "t"), worktreesRoot: join(tmp, "w"), dataDir: tmp, knownRoot: () => true };
    const ok = await gitBranchRequest("/packages", "POST", "application/json", { path: dir }, ctx);
    expect((ok.body as PackagesInfo).folders[0]?.changes).toEqual([{ name: "a", have: "1.0.0", want: "1.2.0", in: [""], line: 4 }]);
    expect((await gitBranchRequest("/packages", "POST", "application/json", { path: dir }, { ...ctx, knownRoot: () => false })).status).toBe(400);
  });
  test("the YAML lockfiles use", () => {
    expect(yamlMaps("a: 1\n'@s/b':\n  c: 'x y'\n  \"d\": {}\nstop:\n  e: 1\n", /^stop$/)).toEqual({ a: "1", "@s/b": { c: "x y", d: "{}" } });
  });
});
