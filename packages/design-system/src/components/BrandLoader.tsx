/**
 * The Explorer mark as a loading animation ("Write", Bart's pick 2026-12-15): each line of the mark is
 * written out from the left, the code half then its amber half, row by row; the whole mark then
 * fades and starts again. Kept in the design system for later: nothing uses it yet (the issue
 * trackers load with skeletons). Same artwork and colours as BrandMark; stands still at 75% under
 * reduced motion. `label` is read by screen readers ("Loading" by default).
 */
const ROWS: [number, number, number, number][] = [
  [396, 154, 594, 44],
  [323, 197, 564, 137],
  [250, 240, 534, 240],
  [323, 137, 504, 197],
  [396, 44, 474, 154],
];

const CSS = `
.rae-brandloader rect{transform-box:fill-box;transform-origin:left center;animation:rae-brandloader-write 2.2s cubic-bezier(.3,.7,.3,1) infinite}
@keyframes rae-brandloader-write{0%{transform:scaleX(0);opacity:1}26%{transform:scaleX(1)}72%{transform:scaleX(1);opacity:1}88%,100%{transform:scaleX(1);opacity:0}}
@media (prefers-reduced-motion:reduce){.rae-brandloader rect{animation:none}.rae-brandloader{opacity:.75}}
`;

export function BrandLoader({ size = 48, label = "Loading", color }: { size?: number; label?: string; color?: string }) {
  const left = "currentColor";
  const right = "var(--chakra-colors-diff-changed-solid, #E8B84E)";
  return (
    <svg
      className="rae-brandloader"
      width={size}
      height={size}
      viewBox="222 222 580 580"
      role="img"
      aria-label={label}
      style={{ display: "block", flexShrink: 0, overflow: "visible", color: color ?? "var(--chakra-colors-fg)" }}
    >
      <style>{CSS}</style>
      {ROWS.map(([lx, lw, rx, rw], r) => {
        const y = 264 + r * 113;
        return [
          <rect key={`${r}l`} x={lx} y={y} width={lw} height={44} rx={22} fill={left} style={{ animationDelay: `${r * 0.11}s` }} />,
          <rect key={`${r}r`} x={rx} y={y} width={rw} height={44} rx={22} fill={right} style={{ animationDelay: `${r * 0.11 + 0.16}s` }} />,
        ];
      })}
    </svg>
  );
}
