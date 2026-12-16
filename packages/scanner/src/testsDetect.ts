import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, normalize, relative } from "node:path";
import type { PackageManager } from "@rae/schema";
import type { TestPackage, TestRunnerId } from "@rae/schema/tests";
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
}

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
export function detectPackages(root: string, opts: { fs?: DetectFs; env?: Record<string, string | undefined>; hasImport?: (pkgDir: string, spec: string) => boolean } = {}): { packages: DetectedPackage[]; truncated: boolean } {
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
      out.push({ ...base, runner: "playwright", evidence: pw, state: "unsupported", why: "End-to-end tests (Playwright) are listed, not run from here yet", can: { run: false, debug: false, coverage: false, branches: false, live: false }, e2eDirs: testDir ? [testDir.replace(/^\.\//, "").replace(/\/$/, "")] : ["e2e", "tests/e2e"] });
    }
    const cy = [...configs("cypress.config"), ...("cypress" in deps ? [`${depKind("cypress")}.cypress`] : [])];
    if (cy.length) out.push({ ...base, runner: "cypress", evidence: cy, state: "unsupported", why: "End-to-end tests (Cypress) are listed, not run from here yet", can: { run: false, debug: false, coverage: false, branches: false, live: false }, e2eDirs: ["cypress"] });

    // unit runners, strongest evidence first; the first runner with any evidence wins
    const ev: Partial<Record<TestRunnerId, string[]>> = {};
    let script: string[] | undefined;
    if (fake && names.has("rae-fake.json")) ev.fake = ["rae-fake.json", ...scripts.filter(([, c]) => c.trim() === "rae-fake").map(([n, c]) => `scripts.${n}: ${c}`)];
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
    const runner = (["fake", "vitest", "jest", "bun", "node"] as const).find((r) => ev[r]);
    if (!runner) continue;
    const evidence = (["fake", "vitest", "jest", "bun", "node"] as const).flatMap((r) => (r === runner ? ev[r]! : []));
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
      out.push({ ...entry, state: "unsupported", why: "node --test is detected; running it comes later", can: { ...can, run: false, debug: false, coverage: false } });
      continue;
    }
    if (runner === "jest" && cra && !js && !("jest" in deps)) {
      out.push({ ...entry, state: "unsupported", why: "Create React App runs jest through react-scripts; not supported yet", can: { ...can, run: false, debug: false, coverage: false } });
      continue;
    }
    if (runner === "bun") {
      out.push(entry);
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
  const { abs: _a, entry: _e, e2eDirs: _d, ...rest } = p;
  return rest;
}
