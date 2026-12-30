import { IconCoverage, type Icon, IconPermission, IconRescan, IconShield, IconShieldAlert, IconShieldMinus, IconShieldX } from "@pervidere/design-system/icons";
import { type ProofState, STATE_WORD } from "@pervidere/schema/contracts";
import { holds, TONE } from "../../lib/contractsView.ts";

/** Told apart by shape too, not only by colour. */
const ICON: Record<ProofState, Icon> = { broken: IconShieldX, running: IconRescan, known: IconShieldAlert, noproof: IconShieldAlert, notrun: IconShield, outdated: IconRescan, assumed: IconPermission, exempt: IconShieldMinus, tested: IconCoverage, checked: IconCoverage };

/** Whether a line holds, as an icon in its state's colour. */
export function StateIcon({ state, size = 16 }: { state: ProofState; size?: number }) {
  const I = ICON[state];
  return <I size={size} className="pv-ct__mark" data-tone={TONE[state]} role="img" aria-label={STATE_WORD[state]} />;
}

/** The icon and its word. `quiet`: good news is the green icon alone, its words in the tooltip. */
export function StateBadge({ state, text, quiet, icon = true }: { state: ProofState; text?: string; quiet?: boolean; icon?: boolean }) {
  const word = text ?? STATE_WORD[state];
  const said = !(quiet && holds(state));
  return (
    <span className="pv-ct__badge" data-state={state} data-tone={TONE[state]} title={said ? undefined : word}>
      {icon && <StateIcon state={state} size={14} />}
      {said && word}
    </span>
  );
}
