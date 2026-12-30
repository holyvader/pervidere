import { IconCheck, IconWatch } from "@pervidere/design-system/icons";
import "./tests.css";
import { showTests, useTests } from "../../lib/tests.ts";
import { failedWords } from "../../lib/statusItems.ts";
import { watchLine } from "../../lib/testsWatch.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { statusItemMenu } from "./testsMenu.tsx";

/**
 * The status bar's Tests item (design §2.15): "1 test failed" or a green tick after a run, `Tests 3 / 7` while one runs;
 * with watch on (spec test-watch F3) an eye and "Watching" first, "Watch paused (debug)" while a debug
 * run holds it. A click shows Tests; right-click / ⇧F10: Show in Tests │ Run all · Stop · Watch… │ Copy.
 */
export function TestsStatusItem() {
  const run = useTests((s) => s.run);
  const done = useTests((s) => (s.run ? s.run.files.filter((f) => s.done[f]).length : 0));
  const watch = useTests((s) => s.watch);
  if (!run && !watch.on) return null;
  const busy = run?.status === "running";
  const label = !run ? "" : busy ? `Tests ${done} / ${run.files.length}` : `${run.counts.passed} passed, ${run.counts.failed} failed`;
  const w = watch.on ? (watch.state === "error" ? "error" : watch.paused ? "paused" : "on") : undefined;
  const wText = w === "error" ? "Watch disconnected" : watch.paused === "debug" ? "Watch paused (debug)" : watch.paused === "loop" ? "Watch paused" : "Watching";
  const aria = [w ? watchLine(watch) : "", !run ? "" : busy ? `Tests running, ${done} of ${run.files.length} files` : `Tests: ${label}`].filter(Boolean).join(". ");
  return (
    <button type="button" className="pv-status__tests" aria-label={aria} title={label ? `${label}. Show Tests` : "Show Tests"} data-st={run?.status} data-menu="" onClick={() => showTests()} onContextMenu={(e) => openMenu(e, statusItemMenu, "Tests")}>
      {w && (
        <span data-watch={w}>
          <IconWatch size={12} aria-hidden /> {wText}
          {run ? " ·" : ""}
        </span>
      )}
      {!run ? null : busy ? (
        <>Tests {done} / {run.files.length}</>
      ) : (
        <>
          {run.counts.failed > 0 ? (
            <span data-bad="">{failedWords(run.counts.failed)}</span>
          ) : run.status === "crashed" ? (
            <span data-bad="">Tests crashed</span>
          ) : run.status === "stopped" ? (
            "Tests stopped"
          ) : (
            <IconCheck data-ok="" size={13} aria-hidden />
          )}
        </>
      )}
    </button>
  );
}
