import "./spinner.css";

/** Drawn px by size: `xs` beside text, `sm` in a small area, `md` and `lg` where a whole panel or screen loads. */
const PX = { xs: 14, sm: 20, md: 28, lg: 48 } as const;

/** The full symbol's facets (docs/brand/pervidere-iso.svg), in painting order; spinner.css has when each opens. */
const FACETS: [name: string, fill: string, d: string][] = [
  ["base", "#006B50", "M-5 -5 -3 -3 -3 3 0 6 3 3 5 5 0 10 -3 7 -3 9 -4 10 -5 9Z"],
  ["inner", "#00AD83", "M-4 -5 0 -9 4 -5 4.5 -4.5 4.5 4.5 4 4 3 3 3 -3 0 -6 -3 -3 -3 3 -4 4Z"],
  ["foot", "#00AD83", "M-4 6 -3 7 -3 9 -4 10Z"],
  ["crown", "#86EFAC", "M-5 -5 0 -10 5 -5 4 -4 0 -8 -4 -4Z"],
  ["right", "#00C9A7", "M4 -4 5 -5 5 5 4 4Z"],
  ["return", "#00C9A7", "M-4 4 -3 3 0 6 3 3 4 4 0 8Z"],
];

/** The P as one line, from its foot round to where it closes (in a 24 box). */
const LINE = "M4.55 22V7.7L12 3.4 19.45 7.7V16.3L12 20.6 7.1 17.8";

export interface SpinnerProps {
  size?: keyof typeof PX;
  /** On a filled button: in the text's colour (the accent and the logo's greens would disappear on the fill). */
  mono?: boolean;
  /** Read by screen readers. Unset, it's hidden from them: the words beside it say what loads. */
  label?: string;
}

/**
 * The app's one loading icon (Bart, 2026-12-23), in two drawings. Small (`xs`, `sm`): the P writes itself
 * from its foot as one line in the accent, over its faint self, holds and clears. Big (`md`, `lg`): the logo
 * builds itself facet by facet and comes apart, in two orders that take turns, in its fixed colours
 * (BrandMark). Under reduced motion both stand still, whole.
 */
export function Spinner({ size = "md", mono, label }: SpinnerProps) {
  const px = PX[size];
  const small = size === "xs" || size === "sm";
  const props = { className: "pv-spinner", "data-mono": mono || undefined, width: px, height: px, ...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true }) };
  if (small)
    return (
      <svg {...props} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.6}>
        <path opacity={0.24} d={LINE} />
        <path className="pv-spinner__line" pathLength={1} strokeDasharray="1 1" d={LINE} />
      </svg>
    );
  return (
    <svg {...props} viewBox="0 0 512 512">
      <g transform="translate(256 256) scale(39.837168574 23)">
        {FACETS.map(([name, fill, d]) => (
          <path key={name} className="pv-spinner__facet" data-f={name} fill={mono ? "currentColor" : fill} d={d} />
        ))}
      </g>
    </svg>
  );
}
