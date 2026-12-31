/* Small helpers the plugin UI shares (no React): links to the browser, focus, times, the secret field's rules. */

import { useExplorer } from "../store.ts";
import { openRequestPage } from "./openPage.ts";

/**
 * A plugin's link (already checked against its sites, A1) through `openPage` (review A1): a new
 * browser tab (`noopener,noreferrer`); in the desktop app the server hands it to the system browser.
 */
export const openInBrowser = (url: string) => void openRequestPage(url).catch((e: Error) => useExplorer.getState().notify(e.message, "failed"));

/** Moves focus to the shown ticket's title once it is drawn. */
export function focusTicketTitle() {
  let tries = 0;
  const go = () => {
    const h = document.querySelector<HTMLElement>(".pv-pspace .pv-pdoc__title");
    if (h) return h.focus();
    if (++tries < 30) requestAnimationFrame(go);
  };
  requestAnimationFrame(go);
}

/** "2 hours ago", "yesterday", "Dec 19, 2026" (dates without a time). */
export function relTime(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  const s = Math.round((now - t) / 1000);
  if (s < 0) return new Date(t).toLocaleString();
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? "" : "s"} ago`;
  const d = Math.round(h / 24);
  if (d === 1) return "yesterday";
  if (d < 30) return `${d} days ago`;
  return new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

/** The secret field's rules, as the server's secretValueError (shown in the dialog, the value kept). `noun`: "token" for a basic secret. */
export function secretFieldError(v: string, noun = "key"): string | undefined {
  if (!v) return `Paste the ${noun} first.`;
  if ([...v].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) return `The ${noun} can't contain line breaks or control characters.`;
  if (v.length > 4096) return "That's longer than 4,096 characters.";
  return undefined;
}

export const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
};
