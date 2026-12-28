/** The app's chevron (IconChevronDown / IconChevronRight) as a plain element, in the text's colour, for what React doesn't draw (the editor's gutters). */
export function chevronElement(to: "down" | "right"): SVGSVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2.4", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(k, v);
  const path = document.createElementNS(NS, "path");
  path.setAttribute("d", to === "down" ? "m6 9 6 6 6-6" : "m9 18 6-6-6-6");
  svg.append(path);
  return svg;
}
