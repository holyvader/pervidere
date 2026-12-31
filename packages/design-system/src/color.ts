/**
 * Colour arithmetic for themes: hex in and out, mixing in OKLab (what the eye reads as halfway),
 * WCAG 2.x contrast. Plain functions, no DOM, so themes can be derived and checked in tests.
 */

export type Rgb = readonly [r: number, g: number, b: number];

/** `#rgb`, `#rrggbb` (or without the #) → 0–255 channels; undefined when it isn't one. */
export function parseHex(hex: string): Rgb | undefined {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return undefined;
  const h = m[1]!.length === 3 ? [...m[1]!].map((c) => c + c).join("") : m[1]!;
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

export const isHex = (s: string): boolean => parseHex(s) !== undefined;

/** 0–255 channels → `#rrggbb` (lowercase). */
export function toHex([r, g, b]: Rgb): string {
  const c = (n: number) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}

/** `#abc` → `#aabbcc`; anything unreadable as is. */
export const normalizeHex = (hex: string): string => {
  const rgb = parseHex(hex);
  return rgb ? toHex(rgb) : hex;
};

const toLinear = (c: number) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const fromLinear = (l: number) => 255 * (l <= 0.0031308 ? 12.92 * l : 1.055 * Math.max(0, l) ** (1 / 2.4) - 0.055);

function toOklab([r, g, b]: Rgb): [number, number, number] {
  const [lr, lg, lb] = [toLinear(r), toLinear(g), toLinear(b)];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

function fromOklab([L, a, b]: [number, number, number]): Rgb {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s), fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s), fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)];
}

/** `a` moved `t` (0–1) of the way to `b`, in OKLab; both hex, the result hex. */
export function mix(a: string, b: string, t: number): string {
  const x = parseHex(a);
  const y = parseHex(b);
  if (!x || !y) return a;
  const p = toOklab(x);
  const q = toOklab(y);
  return toHex(fromOklab([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t]));
}

/** How far apart two hex colours look (OKLab: 0 the same, 1 black and white). */
export function distance(a: string, b: string): number {
  const [x, y] = [parseHex(a), parseHex(b)];
  if (!x || !y) return 1;
  const [p, q] = [toOklab(x), toOklab(y)];
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

/** WCAG relative luminance (0 black – 1 white). */
export function luminance(hex: string): number {
  const rgb = parseHex(hex);
  if (!rgb) return 0;
  return 0.2126 * toLinear(rgb[0]) + 0.7152 * toLinear(rgb[1]) + 0.0722 * toLinear(rgb[2]);
}

/** WCAG contrast ratio of two hex colours (1 – 21). */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

/** Whether a background reads as dark (its text should be light). */
export const isDark = (hex: string): boolean => luminance(hex) < 0.18;

/** `oklch(l c h)` as hex (clipped into sRGB), for writing theme colours the way theme.ts does. */
export function oklch(l: number, c: number, h: number): string {
  const r = (h * Math.PI) / 180;
  return toHex(fromOklab([l, c * Math.cos(r), c * Math.sin(r)]));
}

/** A hex colour as `[l, c, h]` in OKLCH (h in degrees, 0 for greys), the inverse of `oklch`. */
export function toOklch(hex: string): [number, number, number] | undefined {
  const rgb = parseHex(hex);
  if (!rgb) return undefined;
  const [l, a, b] = toOklab(rgb);
  const c = Math.hypot(a, b);
  const h = c < 1e-4 ? 0 : ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
  return [l, c, h];
}
