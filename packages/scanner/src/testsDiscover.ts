import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseSync } from "oxc-parser";
import { isTestFile, type TestFile, type TestLink, type TestNode, type TestResult, testId } from "@rae/schema/tests";

/*
 * Test discovery (F2) and source ↔ test matching (F5). Test files come from the project's files
 * (`git ls-files -co`, else a walk), kept by name (`*.test.*`, `*.spec.*`, `__tests__/`); each is
 * parsed with oxc (the scanner's parser, never executed) for its describe / it tree and its relative
 * imports. Cached per root by each file's mtime-size stamp.
 */

const MAX_FILES = 5000;
const SCRIPT = /\.[cm]?[jt]sx?$/;
const SUITES = new Set(["describe", "suite", "context", "xdescribe", "fdescribe", "xcontext"]);
const TESTS = new Set(["it", "test", "specify", "xit", "xtest", "fit", "xspecify"]);
const MODS = new Set(["skip", "only", "todo", "concurrent", "sequential", "each", "skipIf", "runIf", "fails", "failing"]);
const EXTS = [".ts", ".tsx", ".js", ".jsx", ".mts", ".mjs", ".cts", ".cjs"];

type Ast = { type: string; start: number; end: number; [k: string]: unknown };
const isNode = (v: unknown): v is Ast => !!v && typeof v === "object" && typeof (v as Ast).type === "string";

/** What a call's callee says: a suite or a test, its mode, whether it's built at run time (`.each`). */
function calleeOf(callee: Ast): { kind: "suite" | "test"; mode?: "skip" | "todo" | "only"; template?: true } | undefined {
  const mods: string[] = [];
  let at: Ast | undefined = callee;
  // `test.each([...])(...)`, `describe.skipIf(x)(...)`: the callee is itself a call
  if (at.type === "CallExpression") {
    const inner = at.callee as Ast;
    if (inner?.type !== "MemberExpression") return undefined;
    const p = (inner.property as Ast & { name?: string }).name;
    if (p !== "each" && p !== "skipIf" && p !== "runIf" && p !== "for") return undefined;
    mods.push(p);
    at = inner.object as Ast;
  }
  while (at?.type === "MemberExpression") {
    const p = (at.property as Ast & { name?: string }).name;
    if (!p || !MODS.has(p)) return undefined;
    mods.push(p);
    at = at.object as Ast;
  }
  if (at?.type !== "Identifier") return undefined;
  // `test.each(table)` alone is not the test: the call made with its result is
  if (callee.type !== "CallExpression" && mods.some((m) => m === "each" || m === "for" || m === "skipIf" || m === "runIf")) return undefined;
  const name = (at as Ast & { name: string }).name;
  const kind = SUITES.has(name) ? "suite" : TESTS.has(name) ? "test" : undefined;
  if (!kind) return undefined;
  const mode = mods.includes("todo") ? "todo" : mods.includes("skip") || name.startsWith("x") ? "skip" : mods.includes("only") || name.startsWith("f") ? "only" : undefined;
  return { kind, ...(mode ? { mode } : {}), ...(mods.includes("each") || mods.includes("for") ? { template: true as const } : {}) };
}

/** Parses one test file's text: its tree and its relative import specifiers. */
export function parseTestFile(file: string, text: string): { nodes: TestNode[]; specifiers: string[]; parseError?: string } {
  const lang = /\.[cm]?tsx$/.test(file) ? "tsx" : /\.[cm]?ts$/.test(file) ? "ts" : /\.jsx$/.test(file) ? "jsx" : "js";
  let program: Ast;
  let errors: { message: string }[];
  try {
    const r = parseSync(file, text, { lang });
    program = r.program as unknown as Ast;
    errors = r.errors as { message: string }[];
  } catch (e) {
    return { nodes: [], specifiers: [], parseError: (e as Error).message };
  }
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) lineStarts.push(i + 1);
  const lineOf = (pos: number) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid]! <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  const specifiers: string[] = [];
  const spec = (v: unknown) => {
    const s = isNode(v) && v.type === "Literal" && typeof v.value === "string" ? v.value : undefined;
    if (s && (s.startsWith("./") || s.startsWith("../"))) specifiers.push(s);
  };
  const seen = new Map<string, number>();
  const top: TestNode[] = [];
  const visit = (node: unknown, parent: TestNode | undefined) => {
    if (Array.isArray(node)) return node.forEach((n) => visit(n, parent));
    if (!isNode(node)) return;
    switch (node.type) {
      case "ImportDeclaration":
      case "ExportNamedDeclaration":
      case "ExportAllDeclaration":
        spec(node.source);
        break;
      case "ImportExpression":
        spec(node.source);
        break;
    }
    if (node.type === "CallExpression") {
      const callee = node.callee as Ast;
      const args = (node.arguments as Ast[]) ?? [];
      if (callee.type === "Identifier" && (callee as Ast & { name: string }).name === "require") spec(args[0]);
      const what = calleeOf(callee);
      if (what && args.length) {
        const a = args[0]!;
        let title: string;
        let template = what.template;
        if (a.type === "Literal" && typeof a.value === "string") title = a.value;
        else if (a.type === "TemplateLiteral" && !(a.expressions as unknown[]).length) title = ((a.quasis as { value: { cooked: string } }[])[0]?.value.cooked ?? "");
        else {
          // built at run time: shown as written (a template literal without its backticks)
          title = a.type === "TemplateLiteral" ? text.slice(a.start + 1, a.end - 1) : text.slice(a.start, a.end);
          template = true;
        }
        const titles = [...(parent?.titles ?? []), title];
        let id = testId(file, titles);
        const n = (seen.get(id) ?? 0) + 1;
        seen.set(id, n);
        if (n > 1) id = `${id}\u0000#${n}`;
        const tn: TestNode = { id, kind: what.kind, title, titles, line: lineOf(node.start), ...(what.mode ? { mode: what.mode } : {}), ...(template ? { template: true } : {}), found: "static", ...(what.kind === "suite" ? { children: [] } : {}) };
        (parent?.children ?? top).push(tn);
        // the callback's body holds the nested ones (the rest of the arguments for anything else)
        for (const arg of args.slice(1)) visit(arg, what.kind === "suite" ? tn : parent);
        return;
      }
    }
    for (const [k, v] of Object.entries(node)) if (k !== "type" && k !== "start" && k !== "end" && v && typeof v === "object") visit(v, parent);
  };
  visit(program, undefined);
  return { nodes: top, specifiers, ...(errors.length ? { parseError: errors[0]!.message.split("\n")[0]! } : {}) };
}

/** Tests in a tree (a template counts once). */
export function countTests(nodes: readonly TestNode[]): number {
  let n = 0;
  for (const t of nodes) n += t.kind === "test" ? 1 : countTests(t.children ?? []);
  return n;
}

/** A relative import of `from` resolved against the project's files. */
export function resolveImport(from: string, specifier: string, files: ReadonlySet<string>): string | undefined {
  const dir = from.split("/").slice(0, -1);
  for (const part of specifier.split("/")) {
    if (part === "." || part === "") continue;
    if (part === "..") {
      if (!dir.length) return undefined;
      dir.pop();
    } else dir.push(part);
  }
  const base = dir.join("/");
  if (files.has(base) && SCRIPT.test(base)) return base;
  // `./x.js` written for a `.ts` file (TypeScript's ESM style)
  const noExt = base.replace(/\.[cm]?jsx?$/, "");
  for (const x of EXTS) if (files.has(noExt + x)) return noExt + x;
  for (const x of EXTS) if (files.has(base + x)) return base + x;
  for (const x of EXTS) if (files.has(`${base}/index${x}`)) return `${base}/index${x}`;
  return undefined;
}

interface Cached {
  stamp: string;
  parsed: ReturnType<typeof parseTestFile>;
}
const caches: Map<string, Map<string, Cached>> = ((globalThis as { __raeTestsDiscover?: Map<string, Map<string, Cached>> }).__raeTestsDiscover ??= new Map());

/**
 * Discovers the test files of `root` among `files` (project-relative). `packageOf(file, text)` names
 * each one's package dir (undefined: no runner, left out). Changed files only are parsed again.
 */
export function discoverTests(root: string, files: readonly string[], packageOf: (file: string, text: () => string) => string | undefined): { files: TestFile[]; truncated: boolean } {
  const all = new Set(files);
  const tests = files.filter((f) => SCRIPT.test(f) && isTestFile(f) && !f.split("/").includes("node_modules")).sort();
  const cache: Map<string, Cached> = caches.get(root) ?? new Map<string, Cached>();
  caches.set(root, cache);
  const out: TestFile[] = [];
  const keep = new Set<string>();
  for (const file of tests.slice(0, MAX_FILES)) {
    const abs = join(root, file);
    let stamp: string;
    try {
      const st = statSync(abs);
      if (!st.isFile() || st.size > 2_000_000) continue;
      stamp = `${st.mtimeMs}-${st.size}`;
    } catch {
      continue;
    }
    keep.add(file);
    let hit = cache.get(file);
    let text: string | undefined;
    if (!hit || hit.stamp !== stamp) {
      text = readFileSync(abs, "utf8");
      hit = { stamp, parsed: parseTestFile(file, text) };
      cache.set(file, hit);
    }
    const pkg = packageOf(file, () => {
      try {
        return (text ??= readFileSync(abs, "utf8"));
      } catch {
        return "";
      }
    });
    if (pkg === undefined) continue;
    const sources = [...new Set(hit.parsed.specifiers.map((s) => resolveImport(file, s, all)).filter((s): s is string => !!s && !isTestFile(s)))];
    out.push({ file, package: pkg, tests: countTests(hit.parsed.nodes), nodes: hit.parsed.nodes, ...(hit.parsed.parseError ? { parseError: hit.parsed.parseError } : {}), sources });
  }
  for (const k of cache.keys()) if (!keep.has(k)) cache.delete(k);
  return { files: out, truncated: tests.length > MAX_FILES };
}

const stripTest = (name: string) => name.replace(/\.(test|spec)(\.[cm]?[jt]sx?)$/, "$2");
const extOf = (f: string) => /\.[cm]?[jt]sx?$/.exec(f)?.[0] ?? "";
const stemOf = (f: string) => f.replace(/\.[cm]?[jt]sx?$/, "");

/**
 * Source ↔ test links (F5): per test file, the first name rule that finds a source wins
 * (same folder · `__tests__` child · mirror folder · `index`); then its direct relative imports
 * (`by: "import"`), except for a file more than 10 test files import (a shared helper).
 */
export function linkTests(testFiles: readonly TestFile[], allFiles: readonly string[], packageDirs: readonly string[] = [""]): Record<string, TestLink[]> {
  const sources = new Set(allFiles.filter((f) => SCRIPT.test(f) && !isTestFile(f) && !f.endsWith(".d.ts")));
  const byStem = new Map<string, string[]>();
  for (const f of sources) {
    const k = stemOf(f);
    const list = byStem.get(k);
    if (list) list.push(f);
    else byStem.set(k, [f]);
  }
  const find = (stem: string, ext: string): string | undefined => {
    const list = byStem.get(stem);
    if (!list) return undefined;
    return list.find((f) => extOf(f) === ext) ?? list.find((f) => extOf(f).replace("x", "") === ext.replace("x", "")) ?? list[0];
  };
  const links: Record<string, TestLink[]> = {};
  const add = (src: string, test: string, by: TestLink["by"]) => {
    const list = (links[src] ??= []);
    if (!list.some((l) => l.test === test)) list.push({ test, by });
  };
  const importers = new Map<string, number>();
  for (const t of testFiles) for (const s of t.sources) importers.set(s, (importers.get(s) ?? 0) + 1);
  for (const t of testFiles) {
    const parts = t.file.split("/");
    const name = parts.pop()!;
    const dir = parts.join("/");
    const ext = extOf(name);
    const stemName = stemOf(stripTest(name));
    const join2 = (...p: string[]) => p.filter(Boolean).join("/");
    let found: string | undefined;
    // 1 same folder
    found = find(join2(dir, stemName), ext);
    // 2 __tests__ child
    if (!found && parts.at(-1) === "__tests__") found = find(join2(parts.slice(0, -1).join("/"), stemName), ext);
    // 3 mirror folder: tests/ test/ __tests__/ spec/ at the package's top → src/ lib/ app/ or nothing
    if (!found) {
      const pkg = [...packageDirs].sort((a, b) => b.length - a.length).find((p) => p === "" || t.file.startsWith(`${p}/`)) ?? "";
      const rel = (pkg ? t.file.slice(pkg.length + 1) : t.file).split("/");
      if (rel.length > 1 && ["tests", "test", "__tests__", "spec"].includes(rel[0]!)) {
        let rest = rel.slice(1, -1);
        if (rest[0] === "unit" || rest[0] === "integration") rest = rest.slice(1);
        for (const to of ["src", "lib", "app", ""]) {
          found = find(join2(pkg, to, ...rest, stemName), ext);
          if (found) break;
        }
      }
    }
    // 4 index: Button/index.test.tsx or Button/Button.test.tsx ↔ Button/index.tsx
    if (!found && (stemName === "index" || stemName === parts.at(-1))) found = find(join2(dir, "index"), ext);
    if (found) add(found, t.file, "name");
  }
  for (const t of testFiles) for (const s of t.sources) if ((importers.get(s) ?? 0) <= 10 && sources.has(s)) add(s, t.file, "import");
  for (const list of Object.values(links)) list.sort((a, b) => (a.by === b.by ? 0 : a.by === "name" ? -1 : 1));
  return links;
}

/** A template title as a regex (placeholders `%s %d %i %f %j %o %# %%`, `$name` and `${expr}` → `.*`). */
export function templateRe(title: string): string {
  return title
    .split(/(%[sdifjo#%]|\$\{[^}]*\}|\$[\w.]+)/)
    .map((part, i) => (i % 2 ? ".*" : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    .join("");
}

/**
 * Results merged into the static tree (F2): a result matching a static node updates it; one matching
 * a template becomes its child (`found: "run"`); anything else is added under its suite. Returns a new tree.
 */
export function mergeResults(file: string, nodes: readonly TestNode[], results: readonly Pick<TestResult, "titles" | "id">[]): TestNode[] {
  const clone = (n: TestNode): TestNode => ({ ...n, ...(n.children ? { children: n.children.map(clone) } : {}) });
  const tree = nodes.map(clone);
  const byId = new Map<string, TestNode>();
  const walk = (list: TestNode[]) => list.forEach((n) => (byId.set(n.id, n), n.children && walk(n.children)));
  walk(tree);
  for (const r of results) {
    if (byId.has(testId(file, r.titles)) || byId.has(r.id)) continue;
    const parentTitles = r.titles.slice(0, -1);
    const parent = parentTitles.length ? byId.get(testId(file, parentTitles)) : undefined;
    const siblings = parent ? (parent.children ??= []) : tree;
    const last = r.titles.at(-1)!;
    const template = siblings.find((s) => s.template && s.kind === "test" && new RegExp(`^${templateRe(s.title)}$`).test(last));
    const node: TestNode = { id: testId(file, r.titles), kind: "test", title: last, titles: [...r.titles], found: "run" };
    if (template) (template.children ??= []).push(node);
    else siblings.push(node);
    byId.set(node.id, node);
  }
  return tree;
}
