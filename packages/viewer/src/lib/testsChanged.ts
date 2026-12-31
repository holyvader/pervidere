import type { TestRunMode } from "@pervidere/schema/tests";
import { useExplorer } from "../store.ts";
import { covDiffSource } from "./coverageChanged.ts";
import { runChangedFiles } from "./tests.ts";

/*
 * Run tests for my changes (F17): the changed files of the lens's diff source (or the ones given),
 * sent to POST /api/tests/run-changed; the server adds the linked tests and starts one run.
 */
export function runChangedTests(mode: TestRunMode = "run", files?: readonly string[]) {
  const list = files ?? (() => {
    const src = covDiffSource();
    return "disabled" in src ? [] : src.files.map((f) => f.path);
  })();
  if (!list.length) return void useExplorer.getState().notify("No changes to run tests for", "info");
  return runChangedFiles(list, mode);
}
