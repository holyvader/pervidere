import { webUrl } from "@pervidere/schema/plugins";
import { create } from "zustand";
import { TICKET_PREFIX_RE } from "./pluginViews.ts";
import { readSetting, writeSetting } from "./settings.ts";

/*
 * Ticket numbers in the Claude chat (Bart 2026-12-23). Only numbers of a project or team the app
 * knows become links (`ACME-101`, never `UTF-8`): the ones a tracker plugin listed, kept in
 * `pervidere.ticketSites` so they still open in the browser once the plugin is off, and the ones from
 * the links pasted in Settings › Project › Ticket links. Where a click goes is lib/openTicketLink.ts.
 * The matching is pure; tested in test/ticketLinks.test.ts.
 */

/** Tickets with an address: `url` + a number is its page, for the prefixes in `keys`. */
export interface TicketSite {
  /** The plugin view that opens them (`jira/issues`); absent: from Settings, browser only. */
  view?: string;
  /** The tracker's name (Jira). */
  name?: string;
  url: string;
  keys: string[];
}
/** A ticket named in the chat. `sites`: every place it may be, the plugins' first. */
export interface TicketRef {
  key: string;
  sites: TicketSite[];
}

const NUMBER = "[1-9][0-9]{0,8}";
/** A ticket number as a word of its own: not in a path, a branch name (`ACME-1-fix`), a file name or an address. */
const IN_TEXT = new RegExp(`(?<![\\w/\\\\.@#&=%:-])([A-Z][A-Z0-9_]{0,19}-${NUMBER})(?![\\w/\\\\-]|\\.\\w)`, "g");
const prefixOf = (key: string) => key.slice(0, key.lastIndexOf("-"));

export function ticketOf(key: string, sites: readonly TicketSite[]): TicketRef | undefined {
  const prefix = prefixOf(key);
  const found = sites.filter((s) => s.keys.includes(prefix));
  return found.length ? { key, sites: found } : undefined;
}

/** Text as plain parts and the known tickets it names. */
export function ticketSegments(text: string, sites: readonly TicketSite[]): (string | TicketRef)[] {
  if (!sites.length || !text.includes("-")) return [text];
  const out: (string | TicketRef)[] = [];
  let last = 0;
  for (const m of text.matchAll(IN_TEXT)) {
    const t = ticketOf(m[1]!, sites);
    if (!t) continue;
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(t);
    last = m.index + m[0].length;
  }
  if (last < text.length || !out.length) out.push(text.slice(last));
  return out;
}

/** The ticket a web link is the page of (`https://acme.atlassian.net/browse/ACME-101?…`), whatever its project. */
export function ticketOfUrl(raw: string, sites: readonly TicketSite[]): TicketRef | undefined {
  const url = webUrl(raw);
  if (!url) return undefined;
  const found = sites.filter((s) => url.startsWith(s.url));
  const m = found.length ? new RegExp(`^([A-Za-z][A-Za-z0-9_]{0,19}-${NUMBER})(?=$|[/?#])`).exec(url.slice(found[0]!.url.length)) : null;
  return m ? { key: m[1]!.toUpperCase(), sites: found.filter((s) => s.url === found[0]!.url) } : undefined;
}

/** The ticket links pasted in Settings, as sites: each teaches an address and one project; what isn't a ticket link is `bad`. */
export function parseTicketLinks(text: string): { sites: TicketSite[]; bad: string[] } {
  const byUrl = new Map<string, TicketSite>();
  const bad: string[] = [];
  for (const part of text.split(/[\s,;]+/).filter(Boolean)) {
    const url = webUrl(part);
    const m = url ? new RegExp(`^(https?://[^?#]*?/)([A-Z][A-Z0-9_]{0,19})-${NUMBER}(?=$|[/?#])`).exec(url) : null;
    if (!m) {
      bad.push(part);
      continue;
    }
    const s = byUrl.get(m[1]!) ?? { url: m[1]!, keys: [] };
    if (!s.keys.includes(m[2]!)) s.keys.push(m[2]!);
    byUrl.set(m[1]!, s);
  }
  return { sites: [...byUrl.values()], bad };
}

// ── What the app knows ───────────────────────────────────────────────────────────────────────────

const SITES_KEY = "pervidere.ticketSites";
export const TICKET_LINKS_KEY = "pervidere.ticketLinks";

function savedSites(): TicketSite[] {
  const all = readSetting<Record<string, Partial<TicketSite>>>(SITES_KEY, {});
  return Object.entries(all && typeof all === "object" ? all : {}).flatMap(([view, s]) => {
    const url = webUrl(s?.url);
    const keys = Array.isArray(s?.keys) ? s.keys.filter((k) => typeof k === "string" && TICKET_PREFIX_RE.test(k)) : [];
    return url && keys.length ? [{ view, url, keys, ...(typeof s.name === "string" ? { name: s.name } : {}) }] : [];
  });
}
const sitesNow = () => [...savedSites(), ...parseTicketLinks(readSetting(TICKET_LINKS_KEY, "")).sites];

export const useTicketSites = create<{ sites: TicketSite[] }>(() => ({ sites: sitesNow() }));

/** A plugin's view said which tickets it opens: kept, so their numbers stay links when it is off. */
export function rememberTickets(view: string, t: { name: string; url: string; keys: string[] }) {
  const all = readSetting<Record<string, unknown>>(SITES_KEY, {});
  const next = { name: t.name, url: t.url, keys: t.keys };
  if (JSON.stringify(all[view]) === JSON.stringify(next)) return;
  writeSetting(SITES_KEY, { ...all, [view]: next });
  useTicketSites.setState({ sites: sitesNow() });
}

/** Settings › Project › Ticket links. */
export function saveTicketLinks(text: string) {
  writeSetting(TICKET_LINKS_KEY, text.trim() || undefined);
  useTicketSites.setState({ sites: sitesNow() });
}
