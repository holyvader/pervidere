import { type ProofState, STATE_WORD } from "@pervidere/schema/contracts";
import { TONE } from "../../lib/contractsView.ts";

/** Told apart without colour too. */
const GLYPH: Record<ProofState, string> = { broken: "✗", running: "…", known: "≈", noproof: "○", notrun: "◌", outdated: "↻", assumed: "∴", exempt: "–", tested: "✓", checked: "✓" };

export function StateBadge({ state, text }: { state: ProofState; text?: string }) {
  return (
    <span className="pv-ct__badge" data-state={state} data-tone={TONE[state]}>
      <span aria-hidden>{GLYPH[state]}</span> {text ?? STATE_WORD[state]}
    </span>
  );
}
