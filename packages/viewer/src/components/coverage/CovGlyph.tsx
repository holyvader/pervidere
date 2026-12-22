import type { CoverageState } from "@pervidere/schema/coverage";
import "./coverage.css";

/*
 * The coverage glyphs (design §1.2, D8): inline SVG in a 12-unit box, never Unicode text (the app's
 * fonts have no ◐). ● covered, ◐ partly, ○ not covered, · not measured. aria-hidden: the owner says
 * the state in words.
 */

export function CovGlyph({ state, size = 12 }: { state: CoverageState; size?: number }) {
  return (
    <svg className="pv-cov-glyph" data-cov={state} width={size} height={size} viewBox="0 0 12 12" aria-hidden="true">
      {state === "covered" ? (
        <circle cx="6" cy="6" r="4.5" fill="var(--cov-covered)" />
      ) : state === "partial" ? (
        <>
          <path d="M6 1.8a4.2 4.2 0 0 0 0 8.4z" fill="var(--cov-covered)" />
          <circle cx="6" cy="6" r="4.2" fill="none" stroke="var(--cov-partial)" strokeWidth="1.6" />
        </>
      ) : state === "missed" ? (
        <circle cx="6" cy="6" r="4.2" fill="none" stroke="var(--cov-missed)" strokeWidth="1.6" />
      ) : (
        <circle cx="6" cy="6" r="1.2" fill="var(--cov-none)" />
      )}
    </svg>
  );
}

/** A coverage chip: the glyph and its words ("60%", "0×", "0 of 1"). */
export function CovChip({ state, text, title, className = "", derived }: { state: CoverageState; text: string; title?: string; className?: string; derived?: boolean }) {
  return (
    <span className={`pv-cov ${className}`} data-cov={state} data-derived={derived || undefined} title={title}>
      <CovGlyph state={state} size={10} />
      {text}
    </span>
  );
}
