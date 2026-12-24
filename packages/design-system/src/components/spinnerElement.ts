import "./spinner.css";

/** The P as one line, from its foot round to where it closes (in a 24 box). */
export const LINE = "M4.55 22V7.7L12 3.4 19.45 7.7V16.3L12 20.6 7.1 17.8";

/** The small loading icon as a plain element, in the text's colour, for what React doesn't draw (the editor's gutters): `<Spinner size="xs" mono />`. */
export function spinnerElement(px = 14): SVGSVGElement {
  const make = (name: string, attrs: Record<string, string>) => {
    const el = document.createElementNS("http://www.w3.org/2000/svg", name);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  };
  const svg = make("svg", { class: "pv-spinner", "data-mono": "true", width: String(px), height: String(px), viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "2.6", "aria-hidden": "true" });
  svg.append(make("path", { opacity: "0.24", d: LINE }), make("path", { class: "pv-spinner__line", pathLength: "1", "stroke-dasharray": "1 1", d: LINE }));
  return svg as SVGSVGElement;
}
