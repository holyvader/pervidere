import type { Snapshot } from "@pervidere/schema";

/*
 * Live preview's address bar (design D, Bart 2026-12-17): one address field (origin + path), the
 * project's named addresses (a tenant each: PL, CZ, dev…) as a chip at its start, each optionally
 * connecting somewhere else than its name (`connect`: localhost:3000 asked as itkpl.ca.local, no
 * /etc/hosts entry needed), the pages of the app as suggestions, recent addresses, and the frame's
 * size (fit the pane, a phone from the list, responsive). Pure parts here (unit tested in test/previewAddress.test.ts);
 * the bar is components/views/PreviewAddressBar.tsx.
 */

/** A named address of a project (kept per project, `pervidere.previewAddresses:<root>`). */
export interface PreviewAddress {
  id: string;
  /** Short name shown on the chip ("PL"). */
  name: string;
  /** The app's origin as the page sees it: `http://itkpl.ca.local:3000`. */
  url: string;
  /** Where to connect instead (`http://localhost:3000`): the name of `url` is sent as Host. */
  connect?: string;
  /** Which of the theme's address tag colours (Live preview group): 1–4. */
  tag: 1 | 2 | 3 | 4;
}

/** A recent page (`pervidere.previewRecent:<root>`): its full URL and when it was shown. */
export interface RecentPage {
  url: string;
  at: number;
}

export const RECENT_MAX = 8;

/**
 * The frame's size (Bart 2026-12-18): fit the pane, a phone picked from the list (its CSS viewport,
 * upright or turned), or responsive: any width × height, dragged by the frame's edges or typed.
 */
export type FrameSize = "fit" | "phone" | "responsive";

/** A phone's CSS viewport (what `innerWidth` / `innerHeight` report in a full-screen browser, upright). */
export interface Phone {
  id: string;
  name: string;
  brand: "Apple" | "Google" | "Samsung" | "Other";
  width: number;
  height: number;
  /** Device pixel ratio (shown only: the frame can't change the page's). */
  dpr: number;
}

/** Popular phones, newest first in each brand (viewports from screensizechecker.com / yesviz.com, 2026-12). */
export const PHONES: Phone[] = [
  { id: "iphone-17-pro-max", name: "iPhone 17 Pro Max / 16 Pro Max", brand: "Apple", width: 440, height: 956, dpr: 3 },
  { id: "iphone-17-pro", name: "iPhone 17 / 17 Pro / 16 Pro", brand: "Apple", width: 402, height: 874, dpr: 3 },
  { id: "iphone-air", name: "iPhone Air", brand: "Apple", width: 420, height: 912, dpr: 3 },
  { id: "iphone-16-plus", name: "iPhone 16 Plus / 15 Pro Max", brand: "Apple", width: 430, height: 932, dpr: 3 },
  { id: "iphone-16", name: "iPhone 16 / 15 / 15 Pro", brand: "Apple", width: 393, height: 852, dpr: 3 },
  { id: "iphone-16e", name: "iPhone 16e / 14 / 13", brand: "Apple", width: 390, height: 844, dpr: 3 },
  { id: "iphone-13-mini", name: "iPhone 13 mini", brand: "Apple", width: 375, height: 812, dpr: 3 },
  { id: "iphone-se", name: "iPhone SE", brand: "Apple", width: 375, height: 667, dpr: 2 },
  { id: "pixel-10-pro-xl", name: "Pixel 10 Pro XL / 9 Pro XL", brand: "Google", width: 414, height: 921, dpr: 3.25 },
  { id: "pixel-10-pro", name: "Pixel 10 Pro / 9 Pro", brand: "Google", width: 410, height: 914, dpr: 3.125 },
  { id: "pixel-10", name: "Pixel 10 / 9", brand: "Google", width: 412, height: 923, dpr: 2.625 },
  { id: "pixel-8", name: "Pixel 8 / 7", brand: "Google", width: 412, height: 915, dpr: 2.625 },
  { id: "galaxy-s25-ultra", name: "Galaxy S25 Ultra / S25+", brand: "Samsung", width: 412, height: 891, dpr: 3.5 },
  { id: "galaxy-s25", name: "Galaxy S25 / S24", brand: "Samsung", width: 360, height: 780, dpr: 3 },
  { id: "galaxy-z-flip6", name: "Galaxy Z Flip6", brand: "Samsung", width: 393, height: 960, dpr: 2.75 },
  { id: "galaxy-z-fold6-cover", name: "Galaxy Z Fold6 (closed)", brand: "Samsung", width: 323, height: 792, dpr: 3 },
  { id: "galaxy-z-fold6", name: "Galaxy Z Fold6 (open)", brand: "Samsung", width: 619, height: 720, dpr: 3 },
  { id: "xiaomi-15-pro", name: "Xiaomi 15 Pro", brand: "Other", width: 412, height: 914, dpr: 3.5 },
  { id: "oppo-find-x8-pro", name: "OPPO Find X8 Pro", brand: "Other", width: 395, height: 869, dpr: 3.2 },
];
export const DEFAULT_PHONE = "iphone-16";

/** The phone with this id, else the default one. */
export function phoneById(id: string | undefined): Phone {
  return PHONES.find((p) => p.id === id) ?? PHONES.find((p) => p.id === DEFAULT_PHONE)!;
}

/** The phones by brand, in the list's order. */
export function phonesByBrand(): [Phone["brand"], Phone[]][] {
  const out = new Map<Phone["brand"], Phone[]>();
  for (const p of PHONES) out.set(p.brand, [...(out.get(p.brand) ?? []), p]);
  return [...out];
}

/** A size kept by an older version: its "tablet" is responsive now, anything unknown fits the pane. */
export function normalizeFrameSize(v: unknown): FrameSize {
  return v === "phone" || v === "responsive" ? v : v === "tablet" ? "responsive" : "fit";
}

/** Responsive mode's smallest and largest frame (CSS px). */
export const RESPONSIVE_MIN = 200;
export const RESPONSIVE_MAX = 4000;
export const RESPONSIVE_DEFAULT = { width: 768, height: 1024 };

/** A typed or dragged responsive size, rounded and kept within bounds. */
export function clampSize(s: { width: number; height: number }): { width: number; height: number } {
  const c = (n: number) => (Number.isFinite(n) ? Math.min(RESPONSIVE_MAX, Math.max(RESPONSIVE_MIN, Math.round(n))) : RESPONSIVE_MIN);
  return { width: c(s.width), height: c(s.height) };
}

/** How much a device's frame is drawn down to fit the pane's width (1 when it fits; never under a quarter). */
export function frameScaleFor(device: { width: number }, room: { width: number }): number {
  if (room.width <= 0 || device.width <= room.width) return 1;
  return Math.max(0.25, Math.floor((room.width / device.width) * 100) / 100);
}

/** The frame's viewport in CSS px, or undefined when it fits the pane. */
export function frameViewport(f: { size: FrameSize; phone?: string; landscape?: boolean; responsive?: { width: number; height: number } }): { width: number; height: number } | undefined {
  if (f.size === "fit") return undefined;
  if (f.size === "responsive") return clampSize(f.responsive ?? RESPONSIVE_DEFAULT);
  const p = phoneById(f.phone);
  return f.landscape ? { width: p.height, height: p.width } : { width: p.width, height: p.height };
}

/** `http://Host:3000/` → `http://host:3000`; undefined when it isn't an http(s) origin. */
export function originOfUrl(u: string): string | undefined {
  try {
    const url = new URL(u.trim());
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

/**
 * What the address field's text asks for: a whole URL (`itkpl.ca.local:3000/offers`, the scheme
 * optional) gives an origin and a path; a path alone (`/offers`, `offers?x=1`) keeps the origin.
 * A known address's name typed alone ("CZ") switches to it.
 */
export function parseAddressInput(text: string, addresses: PreviewAddress[] = []): { origin?: string; path: string; address?: PreviewAddress } | undefined {
  const t = text.trim();
  if (!t) return undefined;
  const named = addresses.find((a) => a.name.toLowerCase() === t.toLowerCase());
  if (named) return { origin: originOfUrl(named.url), path: "", address: named };
  if (t.startsWith("/")) return { path: t };
  // another scheme (ftp:, file:, javascript:): not something to preview
  if (/^[a-z][\w+.-]*:\/\//i.test(t) && !/^https?:\/\//i.test(t)) return undefined;
  // host[:port][/path], with or without a scheme
  const withScheme = /^https?:\/\//i.test(t) ? t : /^[\w.-]+(:\d+)?(\/|$|\?)/.test(t) && (t.includes(".") || t.includes(":") || t.startsWith("localhost")) ? `http://${t}` : undefined;
  if (!withScheme) return { path: `/${t}` };
  try {
    const u = new URL(withScheme);
    if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
    return { origin: u.origin, path: u.pathname + u.search + u.hash };
  } catch {
    return undefined;
  }
}

/** The address whose origin is `target`'s (the chip shows it), if any. */
export function addressFor(addresses: PreviewAddress[], target: string, id?: string): PreviewAddress | undefined {
  const o = originOfUrl(target);
  if (!o) return undefined;
  return addresses.find((a) => a.id === id && originOfUrl(a.url) === o) ?? addresses.find((a) => originOfUrl(a.url) === o);
}

/** The tag a new address gets: the least used of the four. */
export function nextTag(addresses: PreviewAddress[]): PreviewAddress["tag"] {
  const used = [1, 2, 3, 4].map((t) => addresses.filter((a) => a.tag === t).length);
  return (used.indexOf(Math.min(...used)) + 1) as PreviewAddress["tag"];
}

/** A name for a new address from its URL: the host's first label, upper-cased when short (`itkpl.ca.local` → "itkpl", `localhost` → "dev"). */
export function nameFor(url: string): string {
  try {
    const host = new URL(url).hostname;
    if (host === "localhost" || host === "127.0.0.1" || host === "[::1]") return "dev";
    return host.split(".")[0]!.slice(0, 12);
  } catch {
    return "app";
  }
}

/** Adds or replaces an address (by id), keeping names unique. */
export function saveAddress(addresses: PreviewAddress[], a: PreviewAddress): PreviewAddress[] {
  const others = addresses.filter((x) => x.id !== a.id);
  let name = a.name.trim() || nameFor(a.url);
  for (let i = 2; others.some((x) => x.name.toLowerCase() === name.toLowerCase()); i++) name = `${a.name.trim() || nameFor(a.url)} ${i}`;
  const next = { ...a, name, url: originOfUrl(a.url) ?? a.url, ...(a.connect?.trim() ? { connect: originOfUrl(a.connect) ?? a.connect.trim() } : { connect: undefined }) };
  const at = addresses.findIndex((x) => x.id === a.id);
  return at >= 0 ? addresses.map((x, i) => (i === at ? next : x)) : [...addresses, next];
}

/** The page just shown first in the recent list, each URL once, at most RECENT_MAX. */
export function addRecent(list: RecentPage[], url: string, at = Date.now()): RecentPage[] {
  return [{ url, at }, ...list.filter((r) => r.url !== url)].slice(0, RECENT_MAX);
}

/** A page of the app for the suggestions: its URL pattern and the file serving it. */
export interface PageSuggestion {
  url: string;
  file?: string;
}

/** The app's pages (routes serving a page) whose URL contains what's typed in the path, the closest first. */
export function pageSuggestions(s: Snapshot, typed: string, max = 6): PageSuggestion[] {
  const q = typed.split(/[?#]/)[0]!.toLowerCase();
  const out: (PageSuggestion & { score: number })[] = [];
  const seen = new Set<string>();
  for (const n of Object.values(s.nodes)) {
    const r = n.route;
    if (!r || r.kind !== "page" || seen.has(r.url)) continue;
    const url = r.url.toLowerCase();
    const i = url.indexOf(q);
    if (q && i < 0) continue;
    seen.add(r.url);
    const pageFile = r.files.page ? s.nodes[r.files.page]?.filePath : undefined;
    out.push({ url: r.url, file: pageFile ?? n.filePath, score: (i === 0 ? 0 : 1) * 1000 + url.length });
  }
  return out
    .sort((a, b) => a.score - b.score || a.url.localeCompare(b.url))
    .slice(0, max)
    .map((p) => ({ url: p.url, file: p.file }));
}

/** A route pattern as a path to go to: dynamic segments left for the user (`/offers/[slug]` → `/offers/`). */
export function pathOfPattern(pattern: string): string {
  const cut = pattern.search(/\[|\$|:/);
  return cut < 0 ? pattern : pattern.slice(0, cut);
}

/** The address as shown when the field isn't being edited: host without the scheme (greyed), then the path. */
export function displayParts(target: string, path: string): { host: string; path: string } {
  try {
    const u = new URL(target);
    return { host: u.host, path: path || "/" };
  } catch {
    return { host: target, path: path || "/" };
  }
}
