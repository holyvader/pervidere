/**
 * The project's code formatter and linter, for the Code view's editor: which formatter a file falls
 * under (the nearest config: oxfmt, Biome, Prettier, dprint), the indentation it asks for (else
 * .editorconfig's), and a text formatted with it — its linter's safe fixes first (Biome's `check
 * --write`: lint fixes + import sorting; else ESLint's `--fix`, when configured) — through the
 * project's own install (node_modules/.bin), as their CLIs do on stdin. As VS Code with the project's
 * extensions, it always runs: the project's own code, like its scripts (the Scripts view). Its launchers are JS (`#!/usr/bin/env node`): run with this process's runtime, so
 * neither Node nor Bun has to be on PATH (the desktop app's sidecar runs as `bun`: BUN_BE_BUN).
 */
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, lstatSync, readFileSync, readSync, realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

export type FormatterName = "oxfmt" | "biome" | "prettier" | "dprint";

export interface FormatterInfo {
  /** The formatter the file falls under (its nearest config); none: the editor's defaults. */
  name?: FormatterName;
  /** Its config file. */
  config?: string;
  /** Configured but not installed (no node_modules/.bin/<it>): formatting can't run. */
  missing?: boolean;
  /** The launcher that runs (node_modules/.bin/<it>). */
  bin?: string;
  /** ESLint's config, when the file falls under one and ESLint is installed: its fixes run before formatting (Biome lints itself). */
  eslint?: { config: string; bin: string };
  /** Indentation: the formatter's, else .editorconfig's, else 2 spaces. */
  indent: { tabs: boolean; width: number };
}

const CONFIGS: [FormatterName, string[]][] = [
  ["oxfmt", [".oxfmtrc.json", ".oxfmtrc.jsonc", "oxfmt.config.ts", "oxfmt.config.js", "oxfmt.config.mjs"]],
  ["biome", ["biome.json", "biome.jsonc"]],
  ["prettier", [".prettierrc", ".prettierrc.json", ".prettierrc.json5", ".prettierrc.yaml", ".prettierrc.yml", ".prettierrc.toml", ".prettierrc.js", ".prettierrc.cjs", ".prettierrc.mjs", "prettier.config.js", "prettier.config.cjs", "prettier.config.mjs", "prettier.config.ts"]],
  ["dprint", ["dprint.json", ".dprint.json", "dprint.jsonc", ".dprint.jsonc"]],
];

/** Each directory from `dir` up to `stop` (included; never above it: nothing outside the repo counts). */
function* upFrom(dir: string, stop: string): Generator<string> {
  let d = resolve(dir);
  if (d !== stop && !d.startsWith(stop + sep)) return;
  for (;;) {
    yield d;
    if (d === stop) return;
    const up = dirname(d);
    if (up === d) return;
    d = up;
  }
}

/**
 * How far up configs and formatters are looked for: the git repository the project is in (a
 * monorepo's config sits at its root, above the package opened), else the project's folder.
 */
function boundaryOf(root: string): string {
  const r = resolve(root);
  let d = r;
  for (;;) {
    if (existsSync(join(d, ".git"))) return d;
    const up = dirname(d);
    if (up === d) return r;
    d = up;
  }
}

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return undefined;
  }
};

/** JSON with comments and trailing commas (configs are JSONC), or undefined. */
function readJsonc(path: string): Record<string, unknown> | undefined {
  try {
    const st = lstatSync(path);
    if (!st.isFile() || st.size > 2 * 1024 * 1024) return;
    const text = readFileSync(path, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:"'\\])\/\/.*$/gm, "$1")
      .replace(/,(\s*[}\]])/g, "$1");
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/** The nearest formatter config above a file (a package.json's "prettier" key counts). */
function findConfig(file: string, stop: string): { name: FormatterName; config: string } | undefined {
  for (const d of upFrom(dirname(file), stop)) {
    for (const [name, files] of CONFIGS) for (const f of files) if (existsSync(join(d, f))) return { name, config: join(d, f) };
    const pkg = join(d, "package.json");
    if (existsSync(pkg) && readJsonc(pkg)?.prettier !== undefined) return { name: "prettier", config: pkg };
  }
  return undefined;
}

const ESLINT_CONFIGS = ["eslint.config.js", "eslint.config.mjs", "eslint.config.cjs", "eslint.config.ts", "eslint.config.mts", "eslint.config.cts", ".eslintrc.js", ".eslintrc.cjs", ".eslintrc.json", ".eslintrc.yaml", ".eslintrc.yml", ".eslintrc"];

/** The nearest ESLint config above a file (a package.json's "eslintConfig" key counts). */
function findEslintConfig(file: string, stop: string): string | undefined {
  for (const d of upFrom(dirname(file), stop)) {
    for (const f of ESLINT_CONFIGS) if (existsSync(join(d, f))) return join(d, f);
    const pkg = join(d, "package.json");
    if (existsSync(pkg) && readJsonc(pkg)?.eslintConfig !== undefined) return pkg;
  }
  return undefined;
}

/** A launcher in the nearest node_modules/.bin above the file; one leading out of the repo (a link elsewhere) doesn't count. */
function findBin(file: string, name: string, stop: string): string | undefined {
  const top = real(stop) ?? stop;
  for (const d of upFrom(dirname(file), stop)) {
    const bin = join(d, "node_modules", ".bin", name);
    if (!existsSync(bin)) continue;
    const to = real(bin);
    return to && to.startsWith(top + sep) ? bin : undefined;
  }
  return undefined;
}

/** Indentation a config asks for (only JSON configs are read; a JS one: unknown). */
function indentOf(name: FormatterName, config: string): { tabs?: boolean; width?: number } {
  const c = config.endsWith("package.json") ? (readJsonc(config)?.prettier as Record<string, unknown> | undefined) : /\.(json5?|jsonc)$|rc$/.test(config) ? readJsonc(config) : undefined;
  if (!c || typeof c !== "object") return name === "biome" ? { tabs: true, width: 2 } : {};
  const num = (v: unknown) => (typeof v === "number" ? v : undefined);
  if (name === "biome") {
    const f = (c.formatter ?? {}) as Record<string, unknown>;
    const js = ((c.javascript as Record<string, unknown> | undefined)?.formatter ?? {}) as Record<string, unknown>;
    const style = (js.indentStyle ?? f.indentStyle ?? "tab") as string;
    return { tabs: style === "tab", width: num(js.indentWidth) ?? num(f.indentWidth) ?? 2 };
  }
  if (name === "dprint") return { tabs: c.useTabs === true ? true : undefined, width: num(c.indentWidth) };
  // Prettier and oxfmt (Prettier's options)
  return { tabs: c.useTabs === true ? true : c.useTabs === false ? false : undefined, width: num(c.tabWidth) };
}

/** .editorconfig's indentation for a TS/JS file: its `[*]` section, then any naming ts / js. */
function editorconfigIndent(file: string, stop: string): { tabs?: boolean; width?: number } {
  for (const d of upFrom(dirname(file), stop)) {
    const p = join(d, ".editorconfig");
    if (!existsSync(p)) continue;
    const st = lstatSync(p, { throwIfNoEntry: false });
    if (!st?.isFile() || st.size > 256 * 1024) continue;
    const out: { tabs?: boolean; width?: number } = {};
    let applies = false;
    for (const raw of readFileSync(p, "utf8").split("\n")) {
      const line = raw.trim();
      const section = /^\[(.+)\]$/.exec(line);
      if (section) {
        applies = section[1] === "*" || /\b(ts|tsx|js|jsx)\b/.test(section[1]!);
        continue;
      }
      const kv = /^(indent_style|indent_size|tab_width)\s*=\s*(\S+)/i.exec(line);
      if (!applies || !kv) continue;
      if (kv[1] === "indent_style") out.tabs = kv[2] === "tab";
      else if (Number(kv[2])) out.width = Number(kv[2]);
    }
    return out;
  }
  return {};
}

const infos = new Map<string, FormatterInfo>();

/** The formatter a file of the project at `root` falls under, and its indentation (cached per directory). */
export function formatterFor(root: string, file: string): FormatterInfo {
  const key = `${resolve(root)}\u0000${dirname(resolve(file))}`;
  const known = infos.get(key);
  if (known) return known;
  const stop = boundaryOf(root);
  const found = findConfig(file, stop);
  const fmt = found ? indentOf(found.name, found.config) : {};
  const ec = editorconfigIndent(file, stop);
  const bin = found && findBin(file, found.name, stop);
  const eslintConfig = found?.name === "biome" ? undefined : findEslintConfig(file, stop);
  const eslintBin = eslintConfig && findBin(file, "eslint", stop);
  const info: FormatterInfo = {
    ...(found ? { name: found.name, config: found.config, ...(bin ? { bin } : { missing: true }) } : {}),
    ...(eslintConfig && eslintBin ? { eslint: { config: eslintConfig, bin: eslintBin } } : {}),
    indent: { tabs: fmt.tabs ?? ec.tabs ?? false, width: fmt.width ?? ec.width ?? 2 },
  };
  infos.set(key, info);
  return info;
}

/** Forgets what's known (a config written, a formatter installed). */
export const forgetFormatters = () => infos.clear();

/** How each formatter reads a file from stdin and writes it formatted (Biome: with its linter's safe fixes and import sorting, as its editor extension does on save). */
function argsFor(name: FormatterName, file: string): string[] {
  if (name === "oxfmt") return [`--stdin-filepath=${file}`];
  if (name === "biome") return ["check", "--write", `--stdin-file-path=${file}`];
  if (name === "prettier") return ["--stdin-filepath", file];
  return ["fmt", "--stdin", file];
}

const FORMAT_TIMEOUT_MS = 15_000;

/**
 * How a launcher runs: a JS one (`#!/usr/bin/env node`) with this runtime; a shell shim (pnpm's and
 * npm's `#!/bin/sh` launchers: `exec node "$basedir/../prettier/bin/prettier.cjs" "$@"`) by the
 * script it execs, with this runtime too (run as JS it's a syntax error, and Node needn't be on
 * PATH); a native one (dprint) as it is. A shim whose script can't be read runs under `sh`.
 */
export function launchOf(bin: string, args: string[]): [string, string[]] {
  const head = Buffer.alloc(4096);
  const fd = openSync(bin, "r");
  let n = 0;
  try {
    n = readSync(fd, head, 0, head.length, 0);
  } finally {
    closeSync(fd);
  }
  const text = head.subarray(0, n).toString("utf8");
  if (!text.startsWith("#!")) return [bin, args];
  const shebang = text.slice(0, text.indexOf("\n") >>> 0);
  if (/\b(node|bun)\b/.test(shebang)) return [process.execPath, [bin, ...args]];
  const script = shimTarget(bin, text);
  return script ? [process.execPath, [script, ...args]] : ["/bin/sh", [bin, ...args]];
}

/** The JS file a shell shim execs (`"$basedir/<path>.js"`), when it's there. */
function shimTarget(bin: string, text: string): string | undefined {
  for (const m of text.matchAll(/"\$basedir\/([^"$]+\.[cm]?js)"/g)) {
    const to = resolve(dirname(bin), m[1]!);
    if (existsSync(to)) return to;
  }
  return undefined;
}

/** A launcher run on stdin (`launchOf`). */
function runOnStdin(bin: string, args: string[], cwd: string, text: string): Promise<{ code: number | null; out: string; err: string }> {
  const [cmd, argv] = launchOf(bin, args);
  return new Promise((done) => {
    const child = spawn(cmd, argv, { cwd, env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, LANG: process.env.LANG, SystemRoot: process.env.SystemRoot, BUN_BE_BUN: "1" }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), FORMAT_TIMEOUT_MS);
    let remaining = 16 * 1024 * 1024;
    const take = (d: Buffer) => {
      remaining -= d.length;
      if (remaining >= 0) return d.toString("utf8");
      child.kill("SIGKILL");
      done({ code: -1, err: "Formatter output limit reached", out: "" });
      return "";
    };
    child.stdout.on("data", (d: Buffer) => (out += take(d)));
    child.stderr.on("data", (d: Buffer) => (err += take(d)));
    child.on("error", (e) => {
      clearTimeout(timer);
      done({ code: -1, out: "", err: e.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, out, err });
    });
    child.stdin.end(text);
  });
}

const firstLines = (s: string) => s.trim().split("\n").slice(0, 6).join("\n");

/** ESLint's fixes for a text (`--fix-dry-run` on stdin: nothing written); what's left unfixed is only reported by it. */
async function eslintFix(eslint: { config: string; bin: string }, file: string, text: string): Promise<{ text?: string; error?: string }> {
  const r = await runOnStdin(eslint.bin, ["--stdin", "--stdin-filename", file, "--fix-dry-run", "--format", "json"], dirname(eslint.config), text);
  // 1: problems left (still fixed what it could); 2: a crash or a bad config
  if (r.code !== 0 && r.code !== 1) return { error: firstLines(r.err || r.out) || `eslint exited with ${r.code}` };
  try {
    const [res] = JSON.parse(r.out) as { output?: string }[];
    return { text: res?.output ?? text };
  } catch {
    return { error: firstLines(r.err || r.out) || "eslint said nothing readable" };
  }
}

/**
 * A text as the project's linter fixes it and its formatter writes it; `text` undefined when it
 * couldn't (no formatter or linter, not installed, a syntax error…). ESLint failing doesn't stop
 * formatting: said in `lintError`.
 */
export async function formatText(root: string, file: string, text: string): Promise<{ text?: string; formatter?: FormatterName; error?: string; lintError?: string }> {
  const info = formatterFor(root, file);
  let lintError: string | undefined;
  if (info.eslint) {
    const fixed = await eslintFix(info.eslint, file, text);
    if (fixed.text !== undefined) text = fixed.text;
    else lintError = `ESLint: ${fixed.error}`;
  }
  const extra = lintError ? { lintError } : {};
  if (!info.name) return info.eslint && !lintError ? { text } : { error: "No formatter is configured for this file (oxfmt, Biome, Prettier or dprint).", ...extra };
  const bin = info.bin;
  if (!bin) return { formatter: info.name, error: `${info.name} is configured (${info.config}) but not installed in this repository: node_modules/.bin/${info.name} is missing.`, ...extra };
  const name = info.name;
  const r = await runOnStdin(bin, argsFor(name, file), dirname(info.config!), text);
  // nothing written for a text that isn't empty: an ignored file (left as it is) or a failure
  if (r.code === 0 && (r.out || !text)) return { text: r.out, formatter: name, ...extra };
  return { formatter: name, error: firstLines(r.err) || `${name} exited with ${r.code}`, ...extra };
}
