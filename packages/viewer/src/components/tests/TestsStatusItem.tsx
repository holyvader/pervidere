import "./tests.css";
import { showTests, useTests } from "../../lib/tests.ts";

/**
 * The status bar's Tests item (design §2.15): `✓ 4 ✗ 1` after a run, `◌ Tests 3 / 7` while one runs;
 * a plain one-action button (Show Tests), exempt from the menu rule (D15, A45).
 */
export function TestsStatusItem() {
  const run = useTests((s) => s.run);
  const done = useTests((s) => (s.run ? s.run.files.filter((f) => s.done[f]).length : 0));
  if (!run) return null;
  const busy = run.status === "running";
  const label = busy ? `Tests ${done} / ${run.files.length}` : `${run.counts.passed} passed, ${run.counts.failed} failed`;
  return (
    <button type="button" className="rae-status__tests" aria-label={busy ? `Tests running, ${done} of ${run.files.length} files` : `Tests: ${label}`} title="Show Tests" data-st={run.status} onClick={() => showTests()}>
      {busy ? (
        <>◌ Tests {done} / {run.files.length}</>
      ) : (
        <>
          <span data-ok="">✓ {run.counts.passed}</span>
          {run.counts.failed > 0 && <span data-bad=""> ✗ {run.counts.failed}</span>}
          {run.status === "crashed" && <span data-bad=""> !</span>}
        </>
      )}
    </button>
  );
}
