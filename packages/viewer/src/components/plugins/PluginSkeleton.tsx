/*
 * Skeletons for a plugin's first load (Bart 2026-12-15, variant 3 "Cascade"): grey blocks where the
 * rows, fields and text will land, pulsing down the page block by block. They fade in only after
 * 200 ms (no flash on fast loads) and stand still under reduced motion. A refresh of something
 * already on screen keeps the thin progress bar instead, so the content doesn't jump.
 */

const Block = ({ i, w, h, round }: { i: number; w: string; h?: number; round?: boolean }) => (
  <span className="rae-skel__b" style={{ ["--i" as string]: i, width: w, height: h, borderRadius: round ? "50%" : undefined }} />
);

const LIST_WIDTHS = [78, 62, 85, 55, 70, 66, 74, 58];

/** A side view's issue list: a section header, then two-line rows (key line + title), as design B. */
export function ListSkeleton({ label }: { label: string }) {
  let i = 0;
  return (
    <div className="rae-skel rae-skel--list" role="status" aria-label={`Loading ${label}`}>
      <Block i={i++} w="40%" h={8} />
      {LIST_WIDTHS.map((w, n) => (
        <div key={n} className="rae-skel__row">
          <Block i={i++} w="14px" h={14} round />
          <Block i={i++} w="38%" h={8} />
          <Block i={i++} w={`${w}%`} />
        </div>
      ))}
    </div>
  );
}

/** A ticket's fields, in the header band where the real ones land. */
export function FieldsSkeleton() {
  return (
    <div className="rae-skel rae-skel--fields" aria-hidden="true">
      {[0, 1, 2, 3].map((n) => (
        <div key={n}>
          <Block i={n} w="45%" h={7} />
          <Block i={n} w="70%" h={12} />
        </div>
      ))}
    </div>
  );
}

/** A ticket's description and a comment, under the band. */
export function TicketSkeleton({ label }: { label: string }) {
  let i = 4;
  return (
    <div className="rae-skel rae-skel--doc" role="status" aria-label={`Loading ${label}`}>
      <Block i={i++} w="30%" h={12} />
      {["96%", "92%", "98%", "64%"].map((w) => (
        <Block key={w} i={i++} w={w} />
      ))}
      <span className="rae-skel__gap" />
      <Block i={i++} w="22%" h={12} />
      {["90%", "72%"].map((w) => (
        <Block key={w} i={i++} w={w} />
      ))}
    </div>
  );
}
