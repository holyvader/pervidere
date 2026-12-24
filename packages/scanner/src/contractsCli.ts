#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { contractsCheck } from "./contracts.ts";
import { contractsReport, type Finding, findingLine, sinceBase, toReview } from "./contractsReport.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    base: { type: "string" },
    skip: { type: "string", multiple: true, default: [] },
    "no-tests": { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
});
if (values.help) {
  console.log(`Usage: bun run contracts [dir] [options]

Checks a project's .contracts folders and fails when a line is broken: an import against a rule, a
line nothing proves, a contract that can't be read, a linked test that fails (run with bun test).

Options:
  --base <ref>   also say which contracts, and tests behind them, changed since this branch or commit
  --skip <dir>   leave out the contracts in this folder (repeatable)
  --no-tests     only read the code, run no tests`);
  process.exit(0);
}

const root = resolve(positionals[0] ?? ".");
const github = process.env.GITHUB_ACTIONS === "true";
const say = (kind: "error" | "warning", list: readonly Finding[]) => list.forEach((f) => console.log(findingLine(kind, f, github)));

const { info, texts } = await contractsCheck(root);
const report = contractsReport(info, values.skip);
if (!report.rules && !report.testFiles.length && !report.errors.length) {
  // a folder without contracts, or a check that sees none: never a silent pass
  console.log("No contracts found.");
  process.exit(1);
}
say("error", report.errors);
if (values.base) {
  const since = sinceBase(root, values.base);
  say("warning", toReview(since.texts, texts, since.changed, report.testFiles, values.skip));
}
let failed = report.errors.length > 0;
if (!values["no-tests"] && report.testFiles.length) {
  // "./": a path, not a filter that could match other files
  const run = spawnSync("bun", ["test", ...report.testFiles.map((f) => `./${f}`)], { cwd: root, stdio: "inherit" });
  if (run.status !== 0) {
    failed = true;
    say("error", [{ file: ".contracts", text: "A test that proves a contract fails: its name starts with the line's ID, see the log" }]);
  }
}
console.log(failed ? "✖ The contracts don't hold." : `✓ The contracts hold: ${report.rules} import rules checked${values["no-tests"] ? "" : `, ${report.testFiles.length} test files passed`}.`);
process.exit(failed ? 1 : 0);
