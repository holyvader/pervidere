import type { Snapshot } from "@rae/schema";

/*
 * Live preview's address bar (design D, Bart 2026-12-17): one address field (origin + path), the
 * project's named addresses (a tenant each: PL, CZ, dev…) as a chip at its start, each optionally
 * connecting somewhere else than its name (`connect`: localhost:3000 asked as itkpl.ca.local, no
 * /etc/hosts entry needed), the pages of the app as suggestions, recent addresses, and the frame's
 * size (fit the pane, phone, tablet). Pure parts here (unit tested in test/previewAddress.test.ts);
 * the bar is components/views/PreviewAddressBar.tsx.
 */

/** A named address of a project (kept per project, `rae.previewAddresses:<root>`). */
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

/** A recent page (`rae.previewRecent:<root>`): its full URL and when it was shown. */
export interface RecentPage {
  url: string;
  at: number;
}

export const RECENT_MAX = 8;

/** The frame's size: fit the pane, or a device's viewport (CSS px). */
export type FrameSize = "fit" | "phone" | "tablet";
export const FRAME_SIZES: Record<Exclude<FrameSize, "fit">, { width: number; height: number; label: string }> = {
  phone: { width: 390, height: 844, label: "Phone" },
  tablet: { width: 768, height: 1024, label: "Tablet" },
};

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
