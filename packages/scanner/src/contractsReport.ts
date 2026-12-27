import { execFileSync } from "node:child_process";
import type { ContractsInfo, ContractTexts } from "@pervidere/schema/contracts";
import { inDir } from "@pervidere/schema/contracts";

/*
 * The contracts outside the app (contractsCli.ts, `bun run contracts`): what fails a pull request, and
 * what a person must look at in it. The app's own check after a turn is viewer/src/lib/contractsTurn.ts.
 */

export interface Finding {
  file: string;
  line?: number;
  text: string;
}
export interface ContractsReport {
  /** The import checks that ran, and the test files that prove a line. */
  rules: number;
  testFiles: string[];
  /** Broken, or nothing proves it any more: fails. */
  errors: Finding[];
}

/** What the code on disk breaks. `skip`: folders whose contracts aren't this project's own (sample projects). */
export function contractsReport(info: ContractsInfo, skip: readonly string[] = []): ContractsReport {
  const ours = (path: string) => !skip.some((d) => inDir(d, path));
  // a contract that can't be read right: a wrong setting, an ID used twice, a check that can't run
  const errors: Finding[] = info.problems.filter((p) => ours(p.file)).map((p) => ({ file: p.file, line: p.line, text: p.message }));
  const testFiles = new Set<string>();
  let rules = 0;
  for (const f of info.folders.filter((x) => ours(x.dir)))
    for (const c of f.files)
      for (const l of c.lines) {
        if (l.imports && !l.unchecked) rules++;
        for (const v of l.imports?.violations ?? []) if (!v.known) errors.push({ file: v.from, line: v.line, text: `${l.id} ${l.text}: this imports ${v.to}` });
        for (const t of l.tests) testFiles.add(t.file);
        const live = l.tests.some((t) => t.mode !== "skip" && t.mode !== "todo");
        if (live || l.checks?.length || l.section === "assumes") continue;
        errors.push({ file: c.file, line: l.line, text: l.tests.length ? `${l.id} ${l.text}: its test is skipped, so nothing proves it` : `${l.id} ${l.text}: nothing proves it. A test does when its name starts with ${l.id}` });
      }
  return { rules, testFiles: [...testFiles].sort(), errors };
}

/** What a change did to the contracts and the tests behind them: allowed, but a person must agree. */
export function toReview(before: ContractTexts, now: ContractTexts, changed: readonly string[], testFiles: readonly string[], skip: readonly string[] = []): Finding[] {
  const ours = (path: string) => !skip.some((d) => inDir(d, path));
  const contracts = [...new Set([...Object.keys(before), ...Object.keys(now)])].filter((f) => ours(f) && before[f] !== now[f]).sort();
  return [
    ...contracts.map((file) => ({ file, text: before[file] === undefined ? "A new contract. Read what it promises" : now[file] === undefined ? "A contract was deleted. Is what it promised no longer true?" : "A contract changed. Read what it promises now" })),
    ...testFiles.filter((f) => changed.includes(f)).map((file) => ({ file, text: "Tests that prove a contract changed. Check that they still prove it" })),
  ];
}

const git = (root: string, ...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });

/** The contracts where `base` and the checkout parted, and the files changed since (paths from `root`). */
export function sinceBase(root: string, base: string): { texts: ContractTexts; changed: string[] } {
  const from = git(root, "merge-base", "--end-of-options", base, "HEAD").trim();
  const files = git(root, "ls-tree", "-r", "-z", "--name-only", from, "--", ".").split("\0");
  // as contracts.ts reads them: the .md files of a .contracts folder itself, and their reasons, not its concepts and skills
  const texts = Object.fromEntries(files.filter((f) => /(^|\/)\.contracts\/(?:why\/)?[^/]+\.md$/.test(f)).map((f) => [f, git(root, "show", `${from}:./${f}`)]));
  return { texts, changed: git(root, "diff", "--relative", "--name-only", "-z", from, "--", ".").split("\0").filter(Boolean) };
}

/** One finding as a line; on GitHub as an annotation of the file (its text can't start a command of its own). */
export function findingLine(kind: "error" | "warning", f: Finding, github: boolean): string {
  if (!github) return `${kind === "error" ? "✖" : "!"} ${f.file}${f.line ? `:${f.line}` : ""}  ${f.text}`;
  const data = (s: string) => s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  const prop = (s: string) => data(s).replace(/:/g, "%3A").replace(/,/g, "%2C");
  return `::${kind} file=${prop(f.file)}${f.line ? `,line=${f.line}` : ""}::${data(f.text)}`;
}
