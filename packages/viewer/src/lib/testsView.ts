import { isE2eRunner, isTestFile, mergeResults, type TestFile, type TestFileResult, type TestNode, type TestPackage, type TestResult, type TestRunSummary, type TestsInfo, testId } from "@pervidere/schema/tests";

/*
 * The Tests workspace's pure parts (no store, no DOM): statuses rolled up the tree, the summary line,
 * the filter, the test bar's matching and words. lib/tests.ts holds the state; components/tests/ draw.
 */


export type Status = "passed" | "failed" | "skipped" | "todo" | "notrun" | "running" | "error";
export type StatusFilter = "failed" | "passed" | "skipped" | "notrun";

/** What a status is called (row names, tooltips). */
export const STATUS_WORD: Record<Status, string> = { passed: "passed", failed: "failed", skipped: "skipped", todo: "todo", notrun: "not run", running: "running", error: "error in the file" };

/** What the workspace needs to know about the run on screen. */
export interface RunCtx {
  results: Record<string, TestResult>;
  fileResults: Record<string, TestFileResult>;
  run?: TestRunSummary;
  /** Files of the running run whose results are in. */
  done: Record<string, true>;
}

export const isRunning = (run?: TestRunSummary) => run?.status === "running";

/** A file is running: in the running run's scope and not done yet. */
export const fileRunning = (c: RunCtx, file: string) => isRunning(c.run) && c.run!.files.includes(file) && !c.done[file];

/** Folds child statuses: failed wins, then running, error, passed, then all skipped / todo, else not run. */
export function rollup(list: readonly Status[]): Status {
  if (!list.length) return "notrun";
  if (list.includes("failed")) return "failed";
  if (list.includes("error")) return "error";
  if (list.includes("running")) return "running";
  if (list.includes("passed")) return "passed";
  if (list.every((s) => s === "todo")) return "todo";
  if (list.every((s) => s === "skipped" || s === "todo")) return "skipped";
  return "notrun";
}

/** A node's status from the stored results (its template's cases, its suite's tests). */
export function nodeStatus(n: TestNode, file: string, c: RunCtx): Status {
  const r = c.results[n.id] ?? c.results[testId(file, n.titles)];
  if (r) {
    // results of an earlier run while this one is on the file: still "running" until this run says
    if (fileRunning(c, file) && r.run !== c.run!.id) return "running";
    return r.status;
  }
  if (n.children?.length) {
    const s = rollup(n.children.map((x) => nodeStatus(x, file, c)));
    return s === "notrun" && fileRunning(c, file) ? "running" : s;
  }
  return fileRunning(c, file) ? "running" : "notrun";
}

/** A file's merged tree (static + what runs reported) and its status. */
export function fileView(f: TestFile, c: RunCtx): { nodes: TestNode[]; status: Status } {
  const mine = Object.values(c.results).filter((r) => r.file === f.file);
  const nodes = mine.length ? mergeResults(f.file, f.nodes, mine) : f.nodes;
  const fr = c.fileResults[f.file];
  if (fr?.status === "failed" && fr.errors?.length && !(fileRunning(c, f.file) && fr.run !== c.run!.id)) return { nodes, status: "error" };
  const s = rollup(nodes.map((n) => nodeStatus(n, f.file, c)));
  return { nodes, status: s === "notrun" && fileRunning(c, f.file) ? "running" : s };
}

/**
 * Test files of a package entry, in path order. A folder may have a unit runner and an e2e one (two
 * entries, one `dir`, B1): a dir alone means its unit runner's files.
 */
export const filesOf = (info: TestsInfo | undefined, pkg: string | Pick<TestPackage, "dir" | "runner">) => {
  const dir = typeof pkg === "string" ? pkg : pkg.dir;
  const e2e = typeof pkg !== "string" && isE2eRunner(pkg.runner);
  return (info?.files ?? []).filter((f) => f.package === dir && !!f.e2e === e2e);
};
/** The package entry a test file belongs to (its unit runner, or the e2e entry for an e2e file). */
export const packageOfFile = (info: TestsInfo | undefined, f: Pick<TestFile, "package" | "e2e">): TestPackage | undefined => info?.packages.find((p) => p.dir === f.package && isE2eRunner(p.runner) === !!f.e2e);

/** Packages that hold test files or say why they can't run (a runner with no files and nothing to say is left out). */
export function shownPackages(info: TestsInfo | undefined): TestPackage[] {
  return (info?.packages ?? []).filter((p) => p.state !== "ready" || filesOf(info, p).length > 0 || isE2eRunner(p.runner));
}

export interface Counts {
  passed: number;
  failed: number;
  skipped: number;
  todo: number;
  notrun: number;
}
/** Leaf counts over files (templates count their cases once run, else once). */
export function countLeaves(files: readonly TestFile[], c: RunCtx): Counts {
  const out: Counts = { passed: 0, failed: 0, skipped: 0, todo: 0, notrun: 0 };
  const walk = (nodes: readonly TestNode[], file: string) => {
    for (const n of nodes) {
      if (n.kind === "suite" || n.children?.length) walk(n.children ?? [], file);
      else {
        const s = nodeStatus(n, file, c);
        if (s === "passed" || s === "failed" || s === "skipped" || s === "todo") out[s]++;
        else out.notrun++;
      }
    }
  };
  for (const f of files) walk(fileView(f, c).nodes, f.file);
  return out;
}

/** A test file's test count (the bar's "7 tests", F5.5): a template counts once until a run lists its cases. */
export function testCount(f: TestFile, c: RunCtx): number {
  const k = countLeaves([f], c);
  return k.passed + k.failed + k.skipped + k.todo + k.notrun;
}

/** "1.6 s", "4 ms". */
export function dur(ms?: number): string {
  if (ms === undefined) return "";
  return ms >= 1000 ? `${(ms / 1000).toFixed(1).replace(/\.0$/, "")} s` : `${Math.round(ms)} ms`;
}
/** "just now", "2 min ago", "3 h ago". */
export function ago(at: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
}

/** "4 passed · 1 failed · 1 skipped · 1 todo". */
export function countWords(c: { passed: number; failed: number; skipped: number; todo: number }): string {
  return [c.passed && `${c.passed} passed`, c.failed && `${c.failed} failed`, c.skipped && `${c.skipped} skipped`, c.todo && `${c.todo} todo`].filter(Boolean).join(" · ") || "No tests ran";
}

/** The Debug tab's line once a debug test run is over (spec F7, design §2.5: "The test run ended"), else nothing. */
export function debugRunLine(run: TestRunSummary | undefined): string | undefined {
  if (run?.mode !== "debug" || run.status === "running") return undefined;
  const how = run.status === "stopped" ? "stopped" : run.status === "crashed" ? "crashed" : countWords(run.counts);
  return `The test run ended: ${run.label} · ${how}`;
}

/** The workspace's empty state with nothing picked (design §1, tester m8): no test files, not run, or pick one. */
export function emptyCopy(info: TestsInfo | undefined, run: TestRunSummary | undefined): { title: string; description: string; run: boolean } {
  if (info && !info.files.length) return { title: "No test files yet", description: "Looked for *.test.* / *.spec.* / __tests__/", run: false };
  if (run) return { title: "Pick a test", description: "Its result, the failure and the stack show here.", run: false };
  return { title: "Not run yet", description: "Run the tests to see their results here.", run: true };
}

/** The one summary line (D9): running, crashed, stopped, finished, or not run yet. */
export function summaryLine(run: TestRunSummary | undefined, c: RunCtx, now = Date.now(), paused?: string): string {
  if (!run) return "Not run yet";
  if (run.status === "running") {
    if (paused) return `Paused at ${paused}`;
    const done = run.files.filter((f) => c.done[f]).length;
    return `Running… ${done} of ${run.files.length}`;
  }
  if (run.status === "crashed") return `Run crashed${run.note ? `: ${run.note}` : ""}`;
  if (run.status === "stopped") return "Stopped · showing the previous result";
  const took = run.endedAt ? dur(run.endedAt - run.startedAt) : "";
  return [countWords(run.counts), took, run.endedAt ? ago(run.endedAt, now) : "", run.note].filter(Boolean).join(" · ");
}

/** The tree filter: text over file paths and titles, and a status. A file shows when it or any test matches. */
export interface Filter {
  text: string;
  status?: StatusFilter;
}
const statusOk = (s: Status, f?: StatusFilter) => !f || (f === "failed" ? s === "failed" || s === "error" : f === "skipped" ? s === "skipped" || s === "todo" : f === "notrun" ? s === "notrun" : s === f);
/** Nodes kept by the filter (a suite stays when a child does); undefined = the whole file goes. */
export function filterNodes(nodes: readonly TestNode[], file: string, c: RunCtx, f: Filter): TestNode[] {
  const q = f.text.trim().toLowerCase();
  const fileHit = !!q && file.toLowerCase().includes(q);
  const keep = (n: TestNode): TestNode | undefined => {
    const leaf = n.kind === "test" && !n.children?.length;
    const titleHit = !q || fileHit || n.title.toLowerCase().includes(q);
    if (leaf) return titleHit && statusOk(nodeStatus(n, file, c), f.status) ? n : undefined;
    // a suite whose own title matches keeps all its tests (the status still filters them)
    if (q && !fileHit && n.title.toLowerCase().includes(q)) {
      const kids = filterNodes(n.children ?? [], file, c, { ...(f.status ? { status: f.status } : {}), text: "" });
      return kids.length || (!f.status && !n.children?.length) ? { ...n, children: kids } : undefined;
    }
    const kids = (n.children ?? []).map(keep).filter((x): x is TestNode => !!x);
    return kids.length ? { ...n, children: kids } : undefined;
  };
  return nodes.map(keep).filter((x): x is TestNode => !!x);
}
export function fileShown(fv: { nodes: TestNode[]; status: Status }, file: string, c: RunCtx, f: Filter): boolean {
  if (!f.text.trim() && !f.status) return true;
  if (f.status && fv.status === "error") return statusOk("error", f.status) && (!f.text.trim() || file.toLowerCase().includes(f.text.trim().toLowerCase()));
  if (!fv.nodes.length) return statusOk(fv.status, f.status) && (!f.text.trim() || file.toLowerCase().includes(f.text.trim().toLowerCase()));
  return filterNodes(fv.nodes, file, c, f).length > 0;
}

/**
 * A package row under the filter (F4.7, tester m3): no filter shows them all; a runnable package shows
 * when any of its files does; one that can't run here (not installed, unsupported, e2e) has no results,
 * so a status chip hides it and text shows it only when it names the package (its folder or runner).
 */
export function packageShown(p: Pick<TestPackage, "dir" | "runner" | "state">, shownFiles: number, f: Filter): boolean {
  const q = f.text.trim().toLowerCase();
  if (!q && !f.status) return true;
  if (p.state === "ready") return shownFiles > 0;
  return !f.status && (p.dir.toLowerCase().includes(q) || p.runner.toLowerCase().includes(q));
}

/** The test bar's match for a file open in Code (F6). */
export type BarMatch =
  | { kind: "test"; file: TestFile; sources: string[] }
  | { kind: "source"; tests: TestFile[]; byImport: boolean };
export function barMatch(info: TestsInfo | undefined, file: string): BarMatch | undefined {
  if (!info) return undefined;
  if (isTestFile(file)) {
    const f = info.files.find((x) => x.file === file);
    if (!f) return undefined;
    const sources = Object.entries(info.links).filter(([, ls]) => ls.some((l) => l.test === file && l.by === "name")).map(([s]) => s);
    return { kind: "test", file: f, sources };
  }
  const links = info.links[file];
  if (!links?.length) return undefined;
  const tests = links.map((l) => info.files.find((f) => f.file === l.test)).filter((f): f is TestFile => !!f);
  if (!tests.length) return undefined;
  return { kind: "source", tests, byImport: links.every((l) => l.by === "import") };
}

/** The tree's one tab stop (roving tabindex, S8): the picked row when it's shown, else the first row. */
export const rovingKey = (keys: readonly string[], picked: string | undefined): string | undefined => (picked !== undefined && keys.includes(picked) ? picked : keys[0]);

/** The package of a set of test files: the first one's (a run takes one package). */
export const packageOfFiles = (files: readonly TestFile[]) => files[0]?.package;

/** The test bar's status words for its files (D2 copy). */
export function barStatus(files: readonly TestFile[], c: RunCtx, now = Date.now(), paused?: string): string {
  const names = new Set(files.map((f) => f.file));
  const run = c.run;
  if (run && run.status === "running" && run.files.some((f) => names.has(f))) {
    if (paused) return `Paused at ${paused}`;
    const mine = run.files.filter((f) => names.has(f));
    if (mine.length === 1) {
      const f = files.find((x) => x.file === mine[0])!;
      const done = Object.values(c.results).filter((r) => r.file === f.file && r.run === run.id).length;
      return `Running… ${done} of ${f.tests}`;
    }
    return `Running… ${mine.filter((f) => c.done[f]).length} of ${mine.length}`;
  }
  const mineResults = Object.values(c.results).filter((r) => names.has(r.file));
  if (run && names.size && run.files.some((f) => names.has(f))) {
    if (run.status === "crashed") return `Run crashed${run.note ? ` · ${run.note}` : ""}`;
    if (run.status === "stopped") return mineResults.length ? `Stopped · showing the previous result: ${countWords(tally(mineResults))}` : "Stopped";
  }
  if (!mineResults.length) return "Not run yet";
  const last = Math.max(...mineResults.map((r) => r.at));
  const took = mineResults.reduce((n, r) => n + (r.durationMs ?? 0), 0);
  return [countWords(tally(mineResults)), took ? dur(took) : "", ago(last, now)].filter(Boolean).join(" · ");
}
/** The bar's finished result as counts, or nothing when words are needed (running, stopped, crashed, never run). */
export function barCounts(files: readonly TestFile[], c: RunCtx): { passed: number; failed: number; notrun: number } | undefined {
  const names = new Set(files.map((f) => f.file));
  const run = c.run;
  if (run && ["running", "stopped", "crashed"].includes(run.status) && run.files.some((f) => names.has(f))) return undefined;
  if (!Object.values(c.results).some((r) => names.has(r.file))) return undefined;
  const k = countLeaves(files, c);
  return { passed: k.passed, failed: k.failed, notrun: k.skipped + k.todo + k.notrun };
}
export function tally(results: readonly TestResult[]): { passed: number; failed: number; skipped: number; todo: number } {
  const t = { passed: 0, failed: 0, skipped: 0, todo: 0 };
  for (const r of results) t[r.status]++;
  return t;
}

/** D13: the file was written after the results on screen were made. */
export function isStale(f: TestFile, c: RunCtx): boolean {
  if (!f.mtimeMs) return false;
  const times = Object.values(c.results).filter((r) => r.file === f.file).map((r) => r.at);
  const fr = c.fileResults[f.file];
  if (fr) times.push(fr.at);
  return times.length > 0 && Math.max(...times) < f.mtimeMs;
}

/** Leaf tests of a file at a line: the gutter's marker (a test, or a suite's `▶▶`). */
export function nodesAtLines(nodes: readonly TestNode[]): { line: number; node: TestNode }[] {
  const out: { line: number; node: TestNode }[] = [];
  const walk = (list: readonly TestNode[]) => {
    for (const n of list) {
      if (n.line && n.found === "static") out.push({ line: n.line, node: n });
      if (n.children && n.kind === "suite") walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

/**
 * The test or suite around a line (F6 keys: the caret in a test file): the innermost static node whose
 * lines (its call, `line`…`endLine`) hold it; undefined outside every test (then the whole file).
 */
export function testAtLine(nodes: readonly TestNode[], line: number): TestNode | undefined {
  for (const n of nodes) {
    if (n.found !== "static" || !n.line || line < n.line || line > (n.endLine ?? n.line)) continue;
    return (n.kind === "suite" && n.children && testAtLine(n.children, line)) || n;
  }
  return undefined;
}

/**
 * What ⌃⇧R / ⌃⇧D run for the file in Code (F6 keys, F10): in a test file the innermost test, else the
 * suite, around the caret's line, else the whole file; in a source file its linked test files.
 */
export function codeScope(info: TestsInfo | undefined, file: string, line: number | undefined): { tests: string[] } | { files: string[] } | undefined {
  if (!info) return undefined;
  const own = info.files.find((f) => f.file === file);
  if (own) {
    const at = line !== undefined ? testAtLine(own.nodes, line) : undefined;
    return at ? { tests: [at.id] } : { files: [own.file] };
  }
  const linked = (info.links[file] ?? []).map((l) => l.test);
  return linked.length ? { files: linked } : undefined;
}

/** Finds a node by id in a tree. */
export function findNode(nodes: readonly TestNode[], id: string): TestNode | undefined {
  for (const n of nodes) {
    if (n.id === id) return n;
    const k = n.children && findNode(n.children, id);
    if (k) return k;
  }
  return undefined;
}

/** "price.test.ts › price › vip (nested)": a node's crumbs. */
export const crumbs = (file: string, titles: readonly string[]) => [file.split("/").pop() ?? file, ...titles.slice(0, -1)];

/** A frame's snippet: ±4 lines around `line` (1-based), the line marked. */
export function snippet(text: string, line: number, around = 4): { n: number; text: string; at: boolean }[] {
  const lines = text.split("\n");
  const from = Math.max(1, line - around);
  const to = Math.min(lines.length, line + around);
  const out: { n: number; text: string; at: boolean }[] = [];
  for (let n = from; n <= to; n++) out.push({ n, text: lines[n - 1] ?? "", at: n === line });
  return out;
}

/** Expected / received as two columns; a line only one side has is marked. */
export function sideBySide(expected: string, actual: string): { e?: string; a?: string; eOnly: boolean; aOnly: boolean }[] {
  const el = expected.split("\n");
  const al = actual.split("\n");
  const eSet = new Set(el);
  const aSet = new Set(al);
  const rows: { e?: string; a?: string; eOnly: boolean; aOnly: boolean }[] = [];
  for (let i = 0; i < Math.max(el.length, al.length); i++) {
    const e = el[i];
    const a = al[i];
    rows.push({ ...(e !== undefined ? { e } : {}), ...(a !== undefined ? { a } : {}), eOnly: e !== undefined && !aSet.has(e), aOnly: a !== undefined && !eSet.has(a) });
  }
  return rows;
}

/**
 * Path:line pieces of a run's output (A19 links): plain text and links, in order. A folder may hold
 * Next's `[param]` and `(group)` names (not as the path's first character, so a stack frame's `(` stays
 * outside); never from the middle of a word or URL (`localhost:3000/_next/…` isn't a path); `file://` and `webpack-internal:///(rsc)/` in front are left out of the path.
 */
export const LINK_RE =
  /(?<![\w:/.@-])(?:file:\/\/|webpack-internal:\/\/\/(?:\([\w-]+\)\/)?)?((?:\.{0,2}\/)?[\w@.\-[][\w@.\-[\]()]*(?:\/[\w@.\-[\]()]+)*\.(?:[cm]?[jt]sx?|mdx?|css|scss|json|vue|svelte|astro)):(\d+)(?::(\d+))?/g;
export function linkPieces(text: string): ({ text: string } | { text: string; file: string; line: number; col?: number })[] {
  const out: ({ text: string } | { text: string; file: string; line: number; col?: number })[] = [];
  let at = 0;
  for (const m of text.matchAll(LINK_RE)) {
    if (m.index! > at) out.push({ text: text.slice(at, m.index) });
    out.push({ text: m[0], file: m[1]!.replace(/^\.\//, ""), line: Number(m[2]), ...(m[3] ? { col: Number(m[3]) } : {}) });
    at = m.index! + m[0].length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

/** The run's label for a scope picked in the UI (the server says the same when it starts). */
export function runTitle(kind: "all" | "failed" | "file" | "test", what?: string): string {
  return kind === "all" ? "Run all" : kind === "failed" ? "Run failed" : kind === "file" ? `Run ${what ?? "file"}` : `Run ${what ?? "test"}`;
}

/** The Tests keys (design §3): ⌃⇧R / ⌃⇧D on the Mac, Ctrl+Shift+F10 / Ctrl+Shift+F9 elsewhere. */
export function testKeyOf(e: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "shiftKey" | "metaKey" | "altKey">, mac: boolean): "run" | "debug" | undefined {
  if (!e.ctrlKey || !e.shiftKey || e.metaKey || e.altKey) return undefined;
  if (mac) return e.code === "KeyR" ? "run" : e.code === "KeyD" ? "debug" : undefined;
  return e.key === "F10" ? "run" : e.key === "F9" ? "debug" : undefined;
}

/** ⌃⇧L (Ctrl+Shift+F8 off the Mac): the coverage lens (F10). */
export function lensKeyOf(e: Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "shiftKey" | "metaKey" | "altKey">, mac: boolean): boolean {
  if (!e.ctrlKey || !e.shiftKey || e.metaKey || e.altKey) return false;
  return mac ? e.code === "KeyL" : e.key === "F8";
}
