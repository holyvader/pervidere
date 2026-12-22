import { useId } from "react";
import { useColorMode } from "../colorMode.ts";

/** The logo's own colours, per mode: fixed by the brand kit, so not theme colours (a theme never tints the logo). */
const FULL = {
  light: { hexagon: "#053936", side: "#00836F", front: "#0AC798", top: "#93EE86" },
  dark: { hexagon: "#0A645B", side: "#11A18E", front: "#3FDCAC", top: "#AAFF97" },
} as const;
const SMALL = { light: "#053936", dark: "#0A7669" } as const;

const HEXAGON = "M581 110.8489 A92 92 0 0 1 673 110.8489L1051 329.0873 A92 92 0 0 1 1097 408.7616L1097 845.2384 A92 92 0 0 1 1051 924.9127L673 1143.1511 A92 92 0 0 1 581 1143.1511L203 924.9127 A92 92 0 0 1 157 845.2384L157 408.7616 A92 92 0 0 1 203 329.0873Z";
// the same with a notch where the P's leg runs off the edge, so no dark line shows beside it
const NOTCHED = (cut: string) => HEXAGON.replace("L203 924.9127", `${cut}L203 924.9127`);
const LOOP = "M354 326.2324 A23 23 0 0 1 365.5 306.3139L503.5 226.6395 A23 23 0 0 1 526.5 226.6395L948.5 470.2813 A23 23 0 0 1 960 490.1999L960 569.8743 A23 23 0 0 1 948.5 589.7928L538 826.7951 L446 773.6789 L354 826.7951 Z";

/**
 * The Pervidere symbol: a folded P in a hexagon, in the colours of the mode it stands on. Up to 24 px
 * it is the kit's small icon (one colour, a bolder P), above that the full symbol. Keep a quarter of
 * its width clear around it, and never recolour, outline or shade it.
 */
export function BrandMark({ size = 24, title = "Pervidere" }: { size?: number; title?: string }) {
  const mode = useColorMode();
  const id = useId();
  // the kit's 1254 canvas, cropped to the hexagon's height
  const svg = { width: size, height: size, viewBox: "92 92 1070 1070", role: "img", "aria-label": title, style: { display: "block", flexShrink: 0 } } as const;
  if (size <= 24) {
    const ground = SMALL[mode];
    return (
      <svg {...svg} data-brand="small">
        <clipPath id={`${id}o`}>
          <path d={HEXAGON} />
        </clipPath>
        <path fill={ground} d={NOTCHED("L521 1108.5101 L521 1000 L366 1000 L366 1019.0208 ")} />
        <g clipPath={`url(#${id}o)`}>
          <path fill="#FFFFFF" d="M366 356.6743 A46 46 0 0 1 435 316.8372L878 572.6033 A46 46 0 0 1 878 652.2777L521 858.3917 L521 1108.5101 L366 1019.0208 Z" />
          <path fill={ground} d="M521 505.0534 A10 10 0 0 1 536 496.3931L722 603.7803 A10 10 0 0 1 722 621.1008L536 728.4879 A10 10 0 0 1 521 719.8277Z" />
        </g>
      </svg>
    );
  }
  const c = FULL[mode];
  return (
    <svg {...svg} data-brand="full">
      <clipPath id={`${id}o`}>
        <path d={HEXAGON} />
      </clipPath>
      <clipPath id={`${id}l`}>
        <path d={LOOP} />
      </clipPath>
      <path fill={c.hexagon} d={NOTCHED("L538 1118.3251 L538 1000 L446 1000 L446 1065.2089 ")} />
      <g clipPath={`url(#${id}o)`}>
        <path fill={c.side} d="M354 336.9534 L446 336.9534 L446 1300 L354 1300 Z" />
        <path fill={c.front} d={LOOP} />
        <g clipPath={`url(#${id}l)`}>
          <path fill={c.side} d="M354 100 L446 100 L446 1100 L354 1100 Z" />
          <path fill={c.top} d="M354 312.9534 L354 100 L960 100 L960 476.9209 L868 530.0371 L515 326.2324 L446 366.0696 Z" />
        </g>
        <path fill="#FFFFFF" d="M446 366.0696 L515 326.2324 L868 530.0371 L446 773.6789 L538 826.7951 L538 1118.3251 L446 1065.2089 Z" />
        <path fill={c.side} d="M538 465.6625 A11.5 11.5 0 0 1 555.25 455.7032L666.75 520.0778 A11.5 11.5 0 0 1 666.75 539.9964L555.25 604.3709 A11.5 11.5 0 0 1 538 594.4116Z" />
      </g>
    </svg>
  );
}
