import { Spinner } from "@pervidere/design-system";
import type { Status } from "../../lib/testsView.ts";
import "./tests.css";

/** A status as a glyph (plain CSS, drawn by the hundred); `paused` shows ‖ (D14), `stale` dims it (D13). */
export function StatusIcon({ status, paused, stale }: { status: Status; paused?: boolean; stale?: boolean }) {
  const glyph = { passed: "✓", failed: "✗", skipped: "⊘", todo: "◌", notrun: "○", running: "", error: "!" }[status];
  return (
    <span className="pv-tests__st" data-st={status} data-paused={(paused && status === "running") || undefined} data-stale={stale || undefined} title={stale ? "Edited since this run" : undefined} aria-hidden>
      {status === "running" ? (paused ? "‖" : <Spinner size="xs" mono />) : glyph}
    </span>
  );
}
