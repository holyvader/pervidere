import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, normalize, relative } from "node:path";
import type { PackageManager } from "@pervidere/schema";
import type { TestPackage, TestRunnerId } from "@pervidere/schema/tests";
import { fakeTestsOn } from "./fakeTests.ts";
import { managerOf } from "./scripts.ts";

/*
 * Runner detection "based on project setup" (F1): which packages of a project have tests and how
 * they run, with the evidence. Pure over a small `DetectFs`, so the unit tests need no disk.
 */

export interface DetectFs {
  /** A file's text, or undefined. */
  read(path: string): string | undefined;
  exists(path: string): boolean;
  /** Folder entries (names) and whether each is a folder; [] when it isn't one. */
  list(dir: string): { name: string; dir: boolean }[];
}

export const nodeFs: DetectFs = {
  read(p) {
    try {
      return readFileSync(p, "utf8");
    } catch {
      return undefined;
    }
  },
  exists: existsSync,
  list(dir) {
    try {
      return readdirSync(dir, { withFileTypes: true }).map((e) => ({ name: e.name, dir: e.isDirectory() || (e.isSymbolicLink() && isDir(join(dir, e.name))) }));
    } catch {
      return [];
    }
  },
};
function isDir(p: string) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** A detected package, with what only the server needs. */
export interface DetectedPackage extends TestPackage {
  /** Absolute folder. */
  abs: string;
  /** The runner's entry file (node runners), when installed. */
  entry?: string;
  /** Playwright / Cypress: their test folders (relative to the package), kept out of the unit trees. */
  e2eDirs?: string[];
  /** node --test: the script's own arguments (files / globs, --import / --require flags). */
  scriptArgs?: string[];
  /** PERVIDERE_FAKE_TESTS=1 with `{"runner": …}` in pv-fake.json: that runner's shape, played by the fake. */
  fakeAs?: "node" | "playwright" | "bun";
}

/** pv-fake.json's `runner` (F0), read through the detection's filesystem. */
function fakeRunnerOf(fs: DetectFs, dir: string): "node" | "playwright" | "bun" | undefined {
  try {
    const r = (JSON.parse(fs.read(join(dir, "pv-fake.json")) ?? "{}") as { runner?: unknown }).runner;
    return r === "node" || r === "playwright" || r === "bun" ? r : undefined;
  } catch {
    return undefined;
  }
}

/** Bun's Debug fallback (F3.4): the reason shown when it's off. */
export const BUN_DEBUG_OFF = "Bun's inspector uses a different protocol (WebKit) than this debugger; use `bun test --inspect-wait` and attach an external debugger";
/** `a` ≥ `b`, dotted numbers. */
export function versionAtLeast(a: string | undefined, b: string): boolean {
  if (!a) return false;
  const x = a.replace(/^v/, "").split(/[.-]/).map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < y.length; i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (Number.isNaN(d)) return false;
    if (d) return d > 0;
  }
  return true;
}
const toolCache = new Map<string, string | undefined>();
/** `node --version` / `bun --version` once per process (undefined: not found). */
export function toolVersion(tool: "node" | "bun"): string | undefined {
  if (!toolCache.has(tool)) {
    let v: string | undefined;
    try {
      v = execFileSync(tool, ["--version"], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim().replace(/^v/, "");
    } catch {
      v = undefined;
    }
    toolCache.set(tool, v);
  }
  return toolCache.get(tool);
}

/** The browser a Playwright project runs (by its name, the way the default config names them). */
export const browserOfProject = (name: string) => (/firefox/i.test(name) ? "firefox" : /webkit|safari/i.test(name) ? "webkit" : "chromium");
/** Project names written in a Playwright config (`projects: [{ name: 'chromium', … }]`). */
export function playwrightProjects(config: string): string[] {
  const block = /projects\s*:\s*\[([\s\S]*)\]/.exec(config)?.[1] ?? "";
  return [...new Set([...block.matchAll(/\bname\s*:\s*['"`]([^'"`]+)['"`]/g)].map((m) => m[1]!))];
}
/** Installed Playwright browsers: the folder names under PLAYWRIGHT_BROWSERS_PATH or ~/.cache/ms-playwright. */
export function installedBrowsers(fs: DetectFs, env: Record<string, string | undefined>): Set<string> {
  const dir = env.PLAYWRIGHT_BROWSERS_PATH && env.PLAYWRIGHT_BROWSERS_PATH !== "0" ? env.PLAYWRIGHT_BROWSERS_PATH : join(env.HOME ?? homedir(), process.platform === "darwin" ? "Library/Caches/ms-playwright" : ".cache/ms-playwright");
  const out = new Set<string>();
  for (const e of fs.list(dir)) if (e.dir) out.add(e.name.replace(/[-_]\d+$/, "").replace(/_headless_shell$/, ""));
  return out;
}
/** The install line for the missing browsers (shown with Copy command; the app never runs it). */
export const browserInstallCommand = (pm: PackageManager, browsers: string[]) => `${pm === "npm" ? "npx" : pm === "bun" ? "bunx" : `${pm} exec`} playwright install ${browsers.join(" ")}`.trim();

const SKIP = new Set(["node_modules", "dist", "build", ".next", "out", "coverage", ".git", ".explorer", ".turbo"]);
const MAX_PACKAGES = 200;
const CONFIG_EXT = ["ts", "mts", "cts", "js", "mjs", "cjs"];

interface Pkg {
  name?: string;
  scripts?: Record<string, unknown>;
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
  workspaces?: unknown;
  jest?: unknown;
  packageManager?: string;
}
const readPkg = (fs: DetectFs, dir: string): Pkg | undefined => {
  const t = fs.read(join(dir, "package.json"));
  if (t === undefined) return undefined;
  try {
    const v = JSON.parse(t) as unknown;
    return v && typeof v === "object" ? (v as Pkg) : {};
  } catch {
    return {};
  }
};

/** `*` and `**` globs (as workspaces write them) → folders under root holding a package.json. */
function expandGlob(fs: DetectFs, root: string, glob: string): string[] {
  const parts = glob.replace(/^\.\//, "").replace(/\/$/, "").split("/").filter(Boolean);
  const out: string[] = [];
  const walk = (dir: string, i: number, depth: number) => {
    if (out.length > MAX_PACKAGES || depth > 8) return;
    if (i === parts.length) {
      if (fs.exists(join(dir, "package.json"))) out.push(dir);
      return;
    }
    const part = parts[i]!;
    if (part === "**") {
      walk(dir, i + 1, depth);
      for (const e of fs.list(dir)) if (e.dir && !SKIP.has(e.name) && !e.name.startsWith(".")) walk(join(dir, e.name), i, depth + 1);
      return;
    }
    if (!part.includes("*")) return walk(join(dir, part), i + 1, depth + 1);
    const re = new RegExp(`^${part.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
    for (const e of fs.list(dir)) if (e.dir && !SKIP.has(e.name) && re.test(e.name)) walk(join(dir, e.name), i + 1, depth + 1);
  };
  walk(root, 0, 0);
  return out;
}

/** The package folders of a project: the root, its workspaces (or package.json files up to 3 deep). */
export function candidatePackages(fs: DetectFs, root: string): { dirs: string[]; truncated: boolean } {
  const pkg = readPkg(fs, root);
  let globs: string[] = [];
  const ws = pkg?.workspaces;
  if (Array.isArray(ws)) globs = ws.filter((g): g is string => typeof g === "string");
  else if (ws && typeof ws === "object" && Array.isArray((ws as { packages?: unknown }).packages)) globs = ((ws as { packages: unknown[] }).packages).filter((g): g is string => typeof g === "string");
  const pnpm = fs.read(join(root, "pnpm-workspace.yaml"));
  if (pnpm) {
    const block = /^packages:\s*\n((?:\s+-.*\n?)+)/m.exec(pnpm)?.[1] ?? "";
    for (const m of block.matchAll(/-\s*['"]?([^'"\n]+?)['"]?\s*$/gm)) if (!m[1]!.startsWith("!")) globs.push(m[1]!.trim());
  }
  const found = new Set<string>([root]);
  if (globs.length) for (const g of globs) for (const d of expandGlob(fs, root, g)) found.add(d);
  else {
    const walk = (dir: string, depth: number) => {
      if (depth > 3 || found.size > MAX_PACKAGES) return;
      for (const e of fs.list(dir)) {
        if (!e.dir || SKIP.has(e.name) || e.name.startsWith(".")) continue;
        const d = join(dir, e.name);
        if (fs.exists(join(d, "package.json"))) found.add(d);
        walk(d, depth + 1);
      }
    };
    walk(root, 1);
  }
  const dirs = [...found].sort((a, b) => (a === root ? -1 : b === root ? 1 : a.localeCompare(b)));
  return { dirs: dirs.slice(0, MAX_PACKAGES), truncated: dirs.length > MAX_PACKAGES };
}

/** A script's command with wrappers dropped: `cross-env A=1 npx vitest run` → `vitest run`. */
export function commandOf(script: string): string[] {
  const words = script.trim().split(/\s+/);
  let i = 0;
  for (;;) {
    const w = words[i];
    if (!w) break;
    if (w === "cross-env" || w === "npx" || w === "bunx" || w === "yarn" || w === "env") i++;
    else if (w === "pnpm" && words[i + 1] === "exec") i += 2;
    else if (/^[A-Z_][A-Z0-9_]*=/.test(w)) i++;
    else break;
  }
  return words.slice(i);
}

/** The installed package.json of `name` looked up from `from` up to `root` (Node's lookup, kept inside the project). */
export function installed(fs: DetectFs, from: string, root: string, name: string): { dir: string; pkg: { version?: string; bin?: unknown } } | undefined {
  for (let at = from; ; at = dirname(at)) {
    const dir = join(at, "node_modules", name);
    const t = fs.read(join(dir, "package.json"));
    if (t !== undefined) {
      try {
        return { dir, pkg: JSON.parse(t) };
      } catch {
        return { dir, pkg: {} };
      }
    }
    if (at === root || dirname(at) === at || relative(root, at).startsWith("..")) return undefined;
  }
}

const major = (v?: string) => Number(/^(\d+)/.exec(v ?? "")?.[1] ?? NaN);
const installCmd = (pm: PackageManager, spec: string) => (pm === "npm" ? `npm install -D ${spec}` : `${pm} add -D ${spec}`);

/** A script's `--config x` / `-c x` / `--config=x`, and the arguments not carried. */
function configOf(fs: DetectFs, pkgDir: string, words: string[]): { config?: string; notCarried: string[] } {
  const notCarried: string[] = [];
  let config: string | undefined;
  for (let i = 1; i < words.length; i++) {
    const w = words[i]!;
    let v: string | undefined;
    if (w === "--config" || w === "-c") v = words[++i];
    else if (w.startsWith("--config=")) v = w.slice(9);
    else {
      if (w !== "run" && w !== "test") notCarried.push(w);
      continue;
    }
    if (v && !isAbsolute(v) && !normalize(v).startsWith("..") && fs.exists(join(pkgDir, v))) config = normalize(v);
    else if (v) notCarried.push(`--config=${v}`);
  }
  return { ...(config ? { config } : {}), notCarried };
}

/** Detects the test packages of `root`. `hasImport(pkgDir, spec)`: a test file of that package imports `spec` (bun:test, node:test). */
export function detectPackages(root: string, opts: { fs?: DetectFs; env?: Record<string, string | undefined>; hasImport?: (pkgDir: string, spec: string) => boolean; versions?: { node?: string; bun?: string } } = {}): { packages: DetectedPackage[]; truncated: boolean } {
  const fs = opts.fs ?? nodeFs;
  const fake = fakeTestsOn(opts.env ?? process.env);
  const { dirs, truncated } = candidatePackages(fs, root);
  const out: DetectedPackage[] = [];
  for (const abs of dirs) {
    const pkg = readPkg(fs, abs) ?? {};
    const rel = relative(root, abs).split("\\").join("/");
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    const depKind = (n: string) => (pkg.devDependencies && n in pkg.devDependencies ? "devDependencies" : "dependencies");
    const scripts = Object.entries(pkg.scripts ?? {}).filter((e): e is [string, string] => typeof e[1] === "string");
    const names = new Set(fs.list(abs).filter((e) => !e.dir).map((e) => e.name));
    const configs = (base: string, exts = CONFIG_EXT) => exts.map((x) => `${base}.${x}`).filter((f) => names.has(f));
    const manager = managerOf(abs, pkg);
    const base = { dir: rel, ...(typeof pkg.name === "string" ? { name: pkg.name } : {}), manager, abs };
    const scriptWith = (first: string, second?: string) => scripts.find(([, cmd]) => {
      const w = commandOf(cmd);
      return w[0] === first && (!second || w[1] === second);
    });

    // e2e runners: entries of their own
    const pw = [...configs("playwright.config"), ...("@playwright/test" in deps ? [`${depKind("@playwright/test")}.@playwright/test`] : [])];
    if (pw.length) {
      const cfg = configs("playwright.config")[0];
      const testDir = cfg ? /testDir\s*:\s*['"]([^'"]+)['"]/.exec(fs.read(join(abs, cfg)) ?? "")?.[1] : undefined;
      const e2eDirs = testDir ? [testDir.replace(/^\.\//, "").replace(/\/$/, "")] : ["e2e", "tests/e2e"];
      const projects = cfg ? playwrightProjects(fs.read(join(abs, cfg)) ?? "") : [];
      const have = installedBrowsers(fs, opts.env ?? process.env);
      const browsers = (projects.length ? projects : ["chromium"]).map((name) => ({ name, installed: fake ? true : have.has(browserOfProject(name)) }));
      const off = { debug: false, coverage: false, branches: false, live: true, browsers };
      const why = "Not available for end-to-end tests";
      const missing = [...new Set(browsers.filter((b) => !b.installed).map((b) => browserOfProject(b.name)))];
      const hint = !fake && missing.length && missing.length === new Set(browsers.map((b) => browserOfProject(b.name))).size ? { installHint: { command: browserInstallCommand(manager, missing), why: `Browsers aren't installed for ${missing.join(", ")}` } } : {};
      if (fake && fakeRunnerOf(fs, abs) === "playwright") out.push({ ...base, runner: "playwright", evidence: [...pw, "pv-fake.json (runner: playwright)"], state: "ready", can: { run: true, ...off }, debugNote: { why }, e2eDirs, fakeAs: "playwright" });
      else {
        const inst = installed(fs, abs, root, "@playwright/test");
        const version = typeof inst?.pkg.version === "string" ? inst.pkg.version : undefined;
        if (!inst) out.push({ ...base, runner: "playwright", evidence: pw, state: "notInstalled", why: "@playwright/test isn't installed here. Run install.", can: { run: false, ...off }, e2eDirs });
        else if (version && !versionAtLeast(version, "1.40")) out.push({ ...base, runner: "playwright", version, evidence: pw, state: "unsupported", why: `Playwright ${version}: 1.40 or newer is needed`, can: { run: false, ...off }, e2eDirs });
        else {
          const pwCli = installed(fs, abs, root, "playwright");
          const entryFile = pwCli ? join(pwCli.dir, "cli.js") : join(inst.dir, "cli.js");
          out.push({ ...base, runner: "playwright", ...(version ? { version } : {}), evidence: pw, state: "ready", can: { run: true, ...off }, debugNote: { why }, ...hint, e2eDirs, entry: entryFile });
        }
      }
    }
    const cy = [...configs("cypress.config"), ...("cypress" in deps ? [`${depKind("cypress")}.cypress`] : [])];
    if (cy.length) out.push({ ...base, runner: "cypress", evidence: cy, state: "unsupported", why: "End-to-end tests (Cypress) are listed, not run from here yet", can: { run: false, debug: false, coverage: false, branches: false, live: false }, e2eDirs: ["cypress"] });

    // unit runners, strongest evidence first; the first runner with any evidence wins
    const ev: Partial<Record<TestRunnerId, string[]>> = {};
    let script: string[] | undefined;
    const fakeRunner = fake && names.has("pv-fake.json") ? fakeRunnerOf(fs, abs) : undefined;
    // (bun is played by the plain fake: its debug shim is checked against real bun, spec F3)
    const fakeAs = fakeRunner === "bun" ? undefined : fakeRunner;
    if (fake && names.has("pv-fake.json") && !fakeAs) ev.fake = ["pv-fake.json", ...scripts.filter(([, c]) => c.trim() === "pv-fake").map(([n, c]) => `scripts.${n}: ${c}`)];
    const vite = configs("vite.config").find((f) => /\btest\s*:/.test(fs.read(join(abs, f)) ?? ""));
    const vs = scriptWith("vitest");
    const vitest = [...configs("vitest.config"), ...configs("vitest.workspace", [...CONFIG_EXT, "json"]), ...(vite ? [`${vite} (test block)`] : []), ...("vitest" in deps ? [`${depKind("vitest")}.vitest`] : []), ...(vs ? [`scripts.${vs[0]}: ${vs[1]}`] : [])];
    if (vitest.length) ev.vitest = vitest;
    const js = scriptWith("jest");
    const cra = scriptWith("react-scripts", "test");
    const jest = [...configs("jest.config", ["ts", "js", "mjs", "cjs", "json"]), ...(pkg.jest !== undefined ? ['package.json "jest"'] : []), ...("jest" in deps ? [`${depKind("jest")}.jest`] : []), ...(js ? [`scripts.${js[0]}: ${js[1]}`] : []), ...(cra ? [`scripts.${cra[0]}: ${cra[1]}`] : [])];
    if (jest.length) ev.jest = jest;
    const bs = scriptWith("bun", "test");
    const bunfig = /^\s*\[test\]/m.test(fs.read(join(abs, "bunfig.toml")) ?? "");
    const lock = (() => {
      for (let at = abs; ; at = dirname(at)) {
        if (fs.exists(join(at, "bun.lock")) || fs.exists(join(at, "bun.lockb"))) return true;
        if (at === root || dirname(at) === at) return false;
      }
    })();
    const bunImport = lock && !!opts.hasImport?.(abs, "bun:test");
    const bun = [...(bs ? [`scripts.${bs[0]}: ${bs[1]}`] : []), ...(bunfig ? ["bunfig.toml [test]"] : []), ...(bunImport ? ["bun.lock + a test file imports bun:test"] : [])];
    if (bun.length) ev.bun = bun;
    const ns = scripts.find(([, c]) => /\bnode\s+(?:[^\s]+\s+)*--test\b/.test(c));
    const node = [...(ns ? [`scripts.${ns[0]}: ${ns[1]}`] : []), ...(opts.hasImport?.(abs, "node:test") ? ["a test file imports node:test"] : [])];
    if (node.length) ev.node = node;
    if (fakeAs === "node") ev.node = ["pv-fake.json (runner: node)", ...(ev.node ?? [])];
    const runner = fakeAs === "node" ? "node" : (["fake", "vitest", "jest", "bun", "node"] as const).find((r) => ev[r]);
    if (!runner) continue;
    const evidence = ev[runner] ?? [];
    const firstScript = runner === "vitest" ? vs : runner === "jest" ? js : runner === "bun" ? bs : undefined;
    if (firstScript) script = commandOf(firstScript[1]).slice(runner === "bun" ? 1 : 0);
    const { config, notCarried } = script ? configOf(fs, abs, script) : { notCarried: [] as string[] };
    const can = { run: true, debug: runner === "vitest" || runner === "jest" || runner === "fake", coverage: runner !== "node", branches: runner !== "bun" && runner !== "node", live: runner === "vitest" || runner === "fake" };
    const entry: DetectedPackage = { ...base, runner, evidence, ...(config ? { config } : {}), ...(notCarried.length ? { notCarried } : {}), state: "ready", can };
    if (runner === "fake") {
      out.push(entry);
      continue;
    }
    if (runner === "node") {
      // F1: Node's own runner; its junit / lcov reporters need Node 20
      const nodeV = fakeAs ? "22.23.5" : (opts.versions?.node ?? toolVersion("node"));
      const args = ns ? commandOf(ns[1]).slice(1).filter((w) => w !== "--test") : [];
      const nodeEntry: DetectedPackage = { ...entry, ...(nodeV ? { version: nodeV } : {}), can: { run: true, debug: true, coverage: true, branches: true, live: false }, ...(args.length ? { scriptArgs: args } : {}), ...(fakeAs ? { fakeAs } : {}) };
      if (!nodeV) out.push({ ...nodeEntry, state: "notInstalled", why: "node isn't installed (or not on your PATH)", can: { ...nodeEntry.can, run: false, debug: false, coverage: false } });
      else if (!versionAtLeast(nodeV, "20")) out.push({ ...nodeEntry, state: "unsupported", why: `Node 20 or newer needed (found ${nodeV})`, can: { ...nodeEntry.can, run: false, debug: false, coverage: false } });
      else out.push(nodeEntry);
      continue;
    }
    if (runner === "jest" && cra && !js && !("jest" in deps)) {
      out.push({ ...entry, state: "unsupported", why: "Create React App runs jest through react-scripts; not supported yet", can: { ...can, run: false, debug: false, coverage: false } });
      continue;
    }
    if (runner === "bun") {
      // F3.4: the spike (F3.0) paused and stepped, but bun's breakpoints land on transpiled lines and
      // WebKit can't hold a script before it runs; Debug stays off, with the honest reason and the command
      const bunV = opts.versions?.bun;
      out.push({ ...entry, ...(bunV ? { version: bunV } : {}), debugNote: { why: BUN_DEBUG_OFF, command: "bun test --inspect-wait" } });
      continue;
    }
    const inst = installed(fs, abs, root, runner);
    if (!inst) {
      out.push({ ...entry, state: "notInstalled", why: `${runner} isn't installed here. Run install.`, can: { ...can, run: false, debug: false, coverage: false, live: false } });
      continue;
    }
    const version = typeof inst.pkg.version === "string" ? inst.pkg.version : undefined;
    const bin = inst.pkg.bin;
    const binPath = typeof bin === "string" ? bin : bin && typeof bin === "object" ? (bin as Record<string, unknown>)[runner] : undefined;
    const file = typeof binPath === "string" ? join(inst.dir, binPath) : join(inst.dir, runner === "vitest" ? "vitest.mjs" : "bin/jest.js");
    const done: DetectedPackage = { ...entry, ...(version ? { version } : {}), entry: file };
    if (runner === "vitest") {
      if (major(version) < 3) {
        out.push({ ...done, state: "unsupported", why: "vitest 2 and older: running from here comes later", can: { ...can, run: false, debug: false, coverage: false, live: false } });
        continue;
      }
      const cfgText = [...configs("vitest.config"), ...(vite ? [vite] : [])].map((f) => fs.read(join(abs, f)) ?? "").join("\n");
      const provider = /provider\s*:\s*['"](v8|istanbul)['"]/.exec(cfgText)?.[1] ?? "v8";
      const name = `@vitest/coverage-${provider}`;
      const has = !!installed(fs, abs, root, name);
      done.coverageProvider = { name, installed: has, ...(has ? {} : { install: installCmd(manager, `${name}@${version ?? "latest"}`) }) };
    }
    out.push(done);
  }
  return { packages: out, truncated };
}

/** The package a test file belongs to: the nearest one above it with a unit runner (or the e2e entry whose folder holds it). */
export function packageOf(packages: readonly DetectedPackage[], file: string, text?: () => string): DetectedPackage | undefined {
  let best: DetectedPackage | undefined;
  for (const p of packages) {
    const inPkg = p.dir === "" || file.startsWith(`${p.dir}/`);
    if (!inPkg) continue;
    const rel = p.dir ? file.slice(p.dir.length + 1) : file;
    if (p.e2eDirs) {
      const e2e = p.e2eDirs.some((d) => rel.startsWith(`${d}/`)) || (p.runner === "playwright" && !!text && /from\s+['"]@playwright\/test['"]/.test(text()));
      if (e2e) return p;
      continue;
    }
    if (!best || p.dir.length > best.dir.length) best = p;
  }
  return best;
}

/** What the API shows of a package (no absolute paths, no entry file). */
export function publicPackage(p: DetectedPackage): TestPackage {
  const { abs: _a, entry: _e, e2eDirs: _d, scriptArgs: _s, fakeAs: _f, ...rest } = p;
  return rest;
}
