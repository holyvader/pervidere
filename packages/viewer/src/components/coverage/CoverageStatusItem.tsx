import { pctText } from "@pervidere/schema/coverage";
import { setCoverageMode, toggleCoverageLens, useCoverage } from "../../lib/coverage.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { CovGlyph } from "./CovGlyph.tsx";
import { coverageStatusMenu } from "./coverageMenus.tsx";

/**
 * The status bar's coverage item (F10, design §2.15): `◐ 69.2%`, the shown run's branch % (lines for
 * bun), pressed while the lens is on; a click toggles the lens. It stands for a mode, so it has a menu.
 */
export function CoverageStatusItem() {
  const shown = useCoverage((s) => Object.values(s.summaries).sort((a, b) => b.snapshot.at - a.snapshot.at)[0]);
  const on = useCoverage((s) => s.mode !== "off");
  if (!shown) return null;
  const t = shown.snapshot.total;
  const c = t.branches ?? t.lines;
  const p = pctText(c);
  const state = c.total === 0 ? "none" : c.covered === c.total ? "covered" : c.covered === 0 ? "missed" : "partial";
  const what = t.branches ? "branches" : "lines";
  return (
    <button
      type="button"
      className="pv-status__tests pv-covstatus"
      aria-pressed={on}
      data-menu=""
      title={`Coverage: ${p}% of ${what} (${shown.snapshot.scope.label}). Click: the coverage lens ${on ? "off" : "on"}`}
      aria-label={`Coverage ${p}% of ${what}, lens ${on ? "on" : "off"}`}
      onClick={() => (on ? setCoverageMode("off") : toggleCoverageLens())}
      onContextMenu={(e) => openMenu(e, coverageStatusMenu, "Coverage")}
    >
      <CovGlyph state={state} size={11} />
      {p === "–" ? "–" : `${p}%`}
    </button>
  );
}
