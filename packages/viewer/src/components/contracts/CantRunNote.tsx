import { Button } from "@pervidere/design-system";
import { useMemo } from "react";
import { cantRun, type LineView } from "../../lib/contractsView.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { installRunner } from "../../lib/tests.ts";
import { cantRunMenu, showOutput } from "./contractsMenu.tsx";
import "../tests/tests.css";
import "./contracts.css";

const REASONS_SHOWN = 3;
/** Why some tests of these lines couldn't run: a run that ends that way would otherwise leave the list as it was. */
export function CantRunNote({ lines }: { lines: readonly LineView[] }) {
  const reasons = useMemo(() => cantRun(lines), [lines]);
  if (!reasons.length) return null;
  return (
    <section className="pv-ct__cant" role="status" aria-label="Tests that couldn't run">
      {reasons.slice(0, REASONS_SHOWN).map((r) => (
        <div key={r.title} className="pv-ct__cant-row" data-menu="" tabIndex={-1} onContextMenu={(e) => openMenu(e, () => cantRunMenu(r))}>
          <div className="pv-ct__cant-text">
            <b>
              {r.tests} {r.tests === 1 ? "test" : "tests"} couldn't run
            </b>
            <span title={r.message}>{r.title}</span>
          </div>
          {r.install && (
            <Button size="xs" variant="outline" data-act="install" onClick={installRunner}>
              Install packages
            </Button>
          )}
          <Button size="xs" variant="outline" data-act="show-output" onClick={showOutput}>
            Show output
          </Button>
        </div>
      ))}
      {reasons.length > REASONS_SHOWN && <p className="pv-ct__hint">And {reasons.length - REASONS_SHOWN} more: pick a line to see its error.</p>}
    </section>
  );
}
