import { existsSync, readFileSync, statSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { Framework } from "@pervidere/schema";
import { detectFrameworks, frameworkLabel, type DetectedFramework } from "./frameworks/index.ts";

export interface ProjectInfo {
  rootDir: string;
  entry: string;
  /** Files to start the scan from. */
  initialFiles: string[];
  /** The snapshot's label (`next-app`, `next-pages`, `react`): see frameworks/. */
  framework: Framework;
  /** The framework adapters active in the project, with what each found (plain data). */
  frameworks: DetectedFramework[];
  tsconfig?: string;
}

const DEFAULT_EXCLUDE = [
  "**/node_modules/**",
  "**/.next/**",
  "**/dist/**",
  "**/build/**",
  "**/out/**",
  "**/coverage/**",
  "**/.explorer/**",
  "**/.turbo/**",
  "**/*.d.ts",
  "**/*.test.*",
  "**/*.spec.*",
  "**/__tests__/**",
  "**/__mocks__/**",
  "**/*.stories.*",
  "**/*.config.*",
];

function findUp(start: string, name: string, stopAt?: string): string | undefined {
  let dir = start;
  while (true) {
    const p = join(dir, name);
    if (existsSync(p)) return p;
    const parent = dirname(dir);
    if (parent === dir || dir === stopAt) return undefined;
    dir = parent;
  }
}

function readJson(path: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

/** The dependencies the package.json files above a folder declare, the nearest first to say; up to the repository's root. */
function depsAbove(rootDir: string): Record<string, string> {
  let out: Record<string, string> = {};
  for (let dir = rootDir; !existsSync(join(dir, ".git")) && dirname(dir) !== dir; ) {
    dir = dirname(dir);
    const pkg = readJson(join(dir, "package.json"));
    if (pkg) out = { ...(pkg.dependencies as object), ...(pkg.devDependencies as object), ...out };
  }
  return out;
}

export async function discoverProject(
  input: string,
  opts: { tsconfig?: string; include?: string[]; exclude?: string[] } = {},
): Promise<ProjectInfo> {
  // Real paths: the resolver returns them, so a project reached through a symlink (macOS /var →
  // /private/var, linked workspaces) must be rooted at its real path too, or ids go `../../…`.
  const abs = realpathSync(resolve(input));
  const isFile = statSync(abs).isFile();
  const startDir = isFile ? dirname(abs) : abs;

  const tsconfig = opts.tsconfig
    ? resolve(opts.tsconfig)
    : (findUp(startDir, "tsconfig.json") ?? findUp(startDir, "jsconfig.json"));

  const pkgPath = findUp(startDir, "package.json");
  // entry-file mode: the project is the package around it — or, without one, its tsconfig's folder
  const rootDir = isFile ? (pkgPath ? dirname(pkgPath) : tsconfig ? dirname(tsconfig) : startDir) : abs;
  const pkg = pkgPath ? readJson(pkgPath) : undefined;
  const deps = { ...(pkg?.dependencies as object), ...(pkg?.devDependencies as object) } as Record<string, string>;

  const frameworks = detectFrameworks({
    rootDir,
    deps,
    above: depsAbove(rootDir),
    exists: (rel) => existsSync(join(rootDir, rel)),
    readText: (rel) => {
      try {
        return readFileSync(join(rootDir, rel), "utf8");
      } catch {
        return undefined;
      }
    },
  });

  let initialFiles: string[];
  if (isFile) {
    initialFiles = [abs];
  } else {
    const include = opts.include?.length ? opts.include : ["**/*.{ts,tsx,js,jsx,mjs,cjs,mts,cts,vue,svelte}"];
    const exclude = [...DEFAULT_EXCLUDE, ...(opts.exclude ?? [])].map((g) => new Bun.Glob(g));
    initialFiles = [];
    for (const pattern of include) {
      for await (const f of new Bun.Glob(pattern).scan({ cwd: abs, onlyFiles: true, dot: false })) {
        if (exclude.some((g) => g.match(f))) continue;
        initialFiles.push(join(abs, f));
      }
    }
    initialFiles.sort();
  }

  return {
    rootDir,
    entry: isFile ? relative(rootDir, abs) : ".",
    initialFiles,
    framework: frameworkLabel({ frameworks }),
    frameworks,
    tsconfig,
  };
}
