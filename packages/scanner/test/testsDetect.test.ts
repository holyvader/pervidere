import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { BUN_DEBUG_OFF, browserInstallCommand, browserOfProject, candidatePackages, commandOf, type DetectFs, detectPackages, packageOf, playwrightProjects, publicPackage, versionAtLeast } from "../src/testsDetect.ts";

/* F1: runner detection "based on project setup", over an in-memory filesystem. */
const R = "/p";
function memFs(files: Record<string, string>): DetectFs {
  const all = new Map(Object.entries(files).map(([k, v]) => [join(R, k), v]));
  return {
    read: (p) => all.get(p),
    exists: (p) => all.has(p) || [...all.keys()].some((k) => k.startsWith(`${p}/`)),
    list(dir) {
      const out = new Map<string, boolean>();
      for (const k of all.keys()) {
        if (!k.startsWith(`${dir}/`)) continue;
        const [name, ...rest] = k.slice(dir.length + 1).split("/");
        out.set(name!, out.get(name!) || rest.length > 0);
      }
      return [...out].map(([name, d]) => ({ name, dir: d }));
    },
  };
}
const pj = (o: object) => JSON.stringify(o);
const detect = (files: Record<string, string>, env: Record<string, string> = {}, hasImport?: (d: string, s: string) => boolean, versions: { node?: string; bun?: string } = { node: "22.23.5", bun: "1.4.4" }) => detectPackages(R, { fs: memFs(files), env, versions, ...(hasImport ? { hasImport } : {}) }).packages;
const vitestInstalled = (v = "3.2.4", at = "") => ({ [`${at}node_modules/vitest/package.json`]: pj({ version: v, bin: { vitest: "vitest.mjs" } }) });

describe("F1 detection", () => {
  test("vitest by config, installed: ready with its entry and evidence", () => {
    const [p] = detect({ "package.json": pj({ devDependencies: { vitest: "^3" }, scripts: { test: "vitest run" } }), "vitest.config.ts": "export default {}", ...vitestInstalled() });
    expect(p).toMatchObject({ dir: "", runner: "vitest", state: "ready", version: "3.2.4", entry: "/p/node_modules/vitest/vitest.mjs" });
    expect(p!.evidence).toEqual(["vitest.config.ts", "devDependencies.vitest", "scripts.test: vitest run"]);
    expect(p!.can).toEqual({ run: true, debug: true, coverage: true, branches: true, live: true });
  });
  test("vite.config with a test block counts as vitest", () => {
    const [p] = detect({ "package.json": pj({}), "vite.config.ts": "export default { test: { globals: true } }", ...vitestInstalled() });
    expect(p!.evidence).toEqual(["vite.config.ts (test block)"]);
  });
  test("vitest not installed: notInstalled with the sentence", () => {
    const [p] = detect({ "package.json": pj({ devDependencies: { vitest: "^3" } }) });
    expect(p).toMatchObject({ runner: "vitest", state: "notInstalled", why: "vitest isn't installed here. Run install." });
    expect(p!.can.run).toBe(false);
  });
  test("vitest 2: unsupported", () => {
    const [p] = detect({ "package.json": pj({ devDependencies: { vitest: "^2" } }), ...vitestInstalled("2.1.0") });
    expect(p!.state).toBe("unsupported");
  });
  test("coverage provider missing: the exact install command for the package manager (AC4)", () => {
    const [p] = detect({ "package.json": pj({ packageManager: "bun@1.2.0", devDependencies: { vitest: "^3" } }), ...vitestInstalled() });
    expect(p!.coverageProvider).toEqual({ name: "@vitest/coverage-v8", installed: false, install: "bun add -D @vitest/coverage-v8@3.2.4" });
    const [n] = detect({ "package.json": pj({ devDependencies: { vitest: "^3" } }), "vitest.config.ts": "coverage: { provider: 'istanbul' }", ...vitestInstalled() });
    expect(n!.coverageProvider?.install).toBe("npm install -D @vitest/coverage-istanbul@3.2.4");
  });
  test("jest by the package.json key, a config, a script", () => {
    const [p] = detect({ "package.json": pj({ jest: {}, devDependencies: { jest: "^29" }, scripts: { test: "cross-env CI=1 jest --ci" } }), "node_modules/jest/package.json": pj({ version: "29.7.0", bin: "./bin/jest.js" }) });
    expect(p).toMatchObject({ runner: "jest", state: "ready", version: "29.7.0", notCarried: ["--ci"] });
    expect(p!.evidence).toEqual(['package.json "jest"', "devDependencies.jest", "scripts.test: cross-env CI=1 jest --ci"]);
    expect(p!.can.live).toBe(false);
  });
  test("a script's --config inside the package is carried; one outside is not (AC3)", () => {
    const base = { "node_modules/jest/package.json": pj({ version: "29.7.0" }), "jest.unit.js": "" };
    expect(detect({ ...base, "package.json": pj({ scripts: { test: "jest --config jest.unit.js" } }) })[0]!.config).toBe("jest.unit.js");
    const out = detect({ ...base, "package.json": pj({ scripts: { test: "jest --config=../shared/jest.js" } }) })[0]!;
    expect(out.config).toBeUndefined();
    expect(out.notCarried).toEqual(["--config=../shared/jest.js"]);
  });
  test("CRA's react-scripts test: unsupported", () => {
    const [p] = detect({ "package.json": pj({ scripts: { test: "react-scripts test" } }) });
    expect(p).toMatchObject({ runner: "jest", state: "unsupported" });
  });
  test("bun: by script, by bunfig [test], by a bun:test import beside a bun.lock; debug off with the reason and the command (F3.4)", () => {
    expect(detect({ "package.json": pj({ scripts: { test: "bun test" } }) })[0]).toMatchObject({ runner: "bun", state: "ready", can: { debug: false, branches: false }, debugNote: { why: BUN_DEBUG_OFF, command: "bun test --inspect-wait" } });
    expect(detect({ "package.json": pj({}), "bunfig.toml": "[test]\npreload = []" })[0]!.evidence).toEqual(["bunfig.toml [test]"]);
    expect(detect({ "package.json": pj({}), "bun.lock": "" }, {}, (_d, s) => s === "bun:test")[0]!.evidence).toEqual(["bun.lock + a test file imports bun:test"]);
    expect(detect({ "package.json": pj({}) }, {}, (_d, s) => s === "bun:test")).toEqual([]);
  });
  test("node --test: ready on Node 20+, with the script's args; Node 18 unsupported with its version (AC1.1, AC1.8)", () => {
    const [p] = detect({ "package.json": pj({ scripts: { test: "node --import tsx --test test/" } }) });
    expect(p).toMatchObject({ runner: "node", state: "ready", version: "22.23.5", can: { run: true, debug: true, coverage: true, branches: true, live: false }, scriptArgs: ["--import", "tsx", "test/"] });
    expect(detect({ "package.json": pj({ scripts: { test: "node --test" } }) }, {}, undefined, { node: "18.19.0" })[0]).toMatchObject({ state: "unsupported", why: "Node 20 or newer needed (found 18.19.0)", can: { run: false } });
    expect(detect({ "package.json": pj({}) }, {}, (_d, s) => s === "node:test")[0]).toMatchObject({ runner: "node", state: "ready", evidence: ["a test file imports node:test"] });
  });
  test("fake playing node / playwright (F0): the real runner's entry, played by the fake", () => {
    const env = { PERVIDERE_FAKE_TESTS: "1" };
    const node = detect({ "package.json": pj({ scripts: { test: "node --test" } }), "pv-fake.json": '{"runner":"node"}' }, env)[0]!;
    expect(node).toMatchObject({ runner: "node", state: "ready", fakeAs: "node" });
    const pw = detect({ "package.json": pj({}), "playwright.config.ts": "export default { projects: [{ name: 'chromium' }, { name: 'webkit' }] }", "pv-fake.json": '{"runner":"playwright"}' }, env);
    expect(pw.map((p) => `${p.runner}:${p.state}:${p.fakeAs}`)).toEqual(["playwright:ready:playwright"]);
    expect(pw[0]!.can.browsers).toEqual([{ name: "chromium", installed: true }, { name: "webkit", installed: true }]);
    expect(publicPackage(pw[0]!)).not.toHaveProperty("fakeAs");
  });
  test("vitest wins over jest when both have evidence", () => {
    const [p] = detect({ "package.json": pj({ devDependencies: { vitest: "^3", jest: "^29" } }), ...vitestInstalled() });
    expect(p!.runner).toBe("vitest");
    expect(p!.evidence).toEqual(["devDependencies.vitest"]);
  });
  test("playwright and cypress: separate entries next to a unit runner; playwright notInstalled until installed (AC2.1)", () => {
    const ps = detect({ "package.json": pj({ devDependencies: { "@playwright/test": "1", cypress: "13", vitest: "^3" } }), "playwright.config.ts": "export default { testDir: './specs' }", ...vitestInstalled() });
    expect(ps.map((p) => `${p.runner}:${p.state}`)).toEqual(["playwright:notInstalled", "cypress:unsupported", "vitest:ready"]);
    expect(ps[0]!.e2eDirs).toEqual(["specs"]);
  });
  test("playwright installed: ready, cli.js entry, projects as browsers, no debug / coverage; old versions unsupported; missing browsers → install hint (AC2.1, AC2.7, AC2.9)", () => {
    const cfg = "export default defineConfig({ testDir: 'e2e', projects: [{ name: 'chromium', use: {} }, { name: 'Mobile Safari' }] })";
    const files = { "package.json": pj({ devDependencies: { "@playwright/test": "^1.66" } }), "playwright.config.ts": cfg, "node_modules/@playwright/test/package.json": pj({ version: "1.66.1" }), "node_modules/playwright/package.json": pj({ version: "1.66.1" }) };
    const [p] = detect(files, { HOME: "/p/home/u" });
    expect(p).toMatchObject({ runner: "playwright", state: "ready", version: "1.66.1", entry: "/p/node_modules/playwright/cli.js", can: { run: true, debug: false, coverage: false, browsers: [{ name: "chromium", installed: false }, { name: "Mobile Safari", installed: false }] }, debugNote: { why: "Not available for end-to-end tests" } });
    expect(p!.installHint).toEqual({ command: "npx playwright install chromium webkit", why: "Browsers aren't installed for chromium, webkit" });
    const [q] = detect({ ...files, "home/u/.cache/ms-playwright/chromium-1243/x": "" }, { HOME: "/p/home/u" });
    expect(q!.can.browsers).toEqual([{ name: "chromium", installed: true }, { name: "Mobile Safari", installed: false }]);
    expect(q!.installHint).toBeUndefined();
    const [old] = detect({ ...files, "node_modules/@playwright/test/package.json": pj({ version: "1.39.0" }) });
    expect(old).toMatchObject({ state: "unsupported", why: "Playwright 1.39.0: 1.40 or newer is needed" });
  });
  test("helpers: versionAtLeast, playwrightProjects, browserOfProject, browserInstallCommand", () => {
    expect([versionAtLeast("1.4.4", "1.4.4"), versionAtLeast("1.10.0", "1.4.4"), versionAtLeast("1.3.99", "1.4.4"), versionAtLeast("v22.18.0", "20"), versionAtLeast(undefined, "1")]).toEqual([true, true, false, true, false]);
    expect(playwrightProjects("projects: [ { name: \"a b\" }, { name: `c` } ]")).toEqual(["a b", "c"]);
    expect(["firefox", "Mobile Safari", "webkit", "chromium", "Mobile Chrome"].map(browserOfProject)).toEqual(["firefox", "webkit", "webkit", "chromium", "chromium"]);
    expect([browserInstallCommand("bun", ["chromium"]), browserInstallCommand("pnpm", ["firefox"])]).toEqual(["bunx playwright install chromium", "pnpm exec playwright install firefox"]);
  });
  test("the fake runner only with the flag, ahead of everything", () => {
    const files = { "package.json": pj({ scripts: { test: "pv-fake" }, devDependencies: { vitest: "^3" } }), "pv-fake.json": "{}", ...vitestInstalled() };
    expect(detect(files)[0]!.runner).toBe("vitest");
    expect(detect(files, { PERVIDERE_FAKE_TESTS: "1" })[0]).toMatchObject({ runner: "fake", state: "ready", evidence: ["pv-fake.json", "scripts.test: pv-fake"] });
  });
  test("workspaces (array, {packages}, pnpm-workspace.yaml) and the walk without them", () => {
    const pkgs = { "a/x/package.json": pj({ name: "x" }), "a/y/package.json": pj({}), "z/package.json": pj({}) };
    expect(candidatePackages(memFs({ "package.json": pj({ workspaces: ["a/*"] }), ...pkgs }), R).dirs).toEqual(["/p", "/p/a/x", "/p/a/y"]);
    expect(candidatePackages(memFs({ "package.json": pj({ workspaces: { packages: ["z"] } }), ...pkgs }), R).dirs).toEqual(["/p", "/p/z"]);
    expect(candidatePackages(memFs({ "package.json": pj({}), "pnpm-workspace.yaml": "packages:\n  - 'a/**'\n  - '!a/y'\n", ...pkgs }), R).dirs).toEqual(["/p", "/p/a/x", "/p/a/y"]);
    expect(candidatePackages(memFs({ "package.json": pj({}), ...pkgs, "node_modules/q/package.json": "{}" }), R).dirs).toEqual(["/p", "/p/a/x", "/p/a/y", "/p/z"]);
  });
  test("a runner installed only at the root of a monorepo is found from a package; never above the project", () => {
    const ps = detect({ "package.json": pj({ workspaces: ["w"] }), "w/package.json": pj({ devDependencies: { vitest: "^3" } }), ...vitestInstalled() });
    expect(ps[0]).toMatchObject({ dir: "w", state: "ready" });
  });
  test("commandOf drops wrappers", () => {
    expect(commandOf("cross-env A=1 npx vitest run")).toEqual(["vitest", "run"]);
    expect(commandOf("pnpm exec jest --ci")).toEqual(["jest", "--ci"]);
    expect(commandOf("NODE_ENV=test bunx vitest")).toEqual(["vitest"]);
  });
  test("packageOf: the nearest unit package; a playwright file goes to its e2e entry", () => {
    const ps = detect({ "package.json": pj({ workspaces: ["w"], devDependencies: { vitest: "^3", "@playwright/test": "1" } }), "w/package.json": pj({ devDependencies: { vitest: "^3" } }), ...vitestInstalled() });
    expect(packageOf(ps, "w/a.test.ts")?.dir).toBe("w");
    expect(packageOf(ps, "src/a.test.ts")?.runner).toBe("vitest");
    expect(packageOf(ps, "e2e/login.spec.ts")?.runner).toBe("playwright");
    expect(packageOf(ps, "src/b.spec.ts", () => "import { test } from '@playwright/test'")?.runner).toBe("playwright");
  });
});
