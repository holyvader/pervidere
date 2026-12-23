import { openTicket, sideViewItem } from "./pluginBridge.ts";
import { openInBrowser } from "./pluginLinks.ts";
import type { TicketRef, TicketSite } from "./ticketLinks.ts";

/* Where a ticket named in the chat opens: in the app while its plugin runs, else in the browser. */

export interface TicketTarget {
  key: string;
  /** Its page. */
  url: string;
  /** The running plugin view that opens it, and its tracker's name; absent: the browser. */
  app?: { view: string; name: string };
}

const runs = (view: string) => {
  const item = sideViewItem(view);
  return !!item?.running && !!item.decl.tabs;
};

/** The place a ticket opens in: the first site whose plugin runs, else the first one's page. */
export function ticketTarget(t: TicketRef, running: (view: string) => boolean = runs): TicketTarget {
  const inApp = t.sites.find((s): s is TicketSite & { view: string } => !!s.view && running(s.view));
  const site = inApp ?? t.sites[0]!;
  return { key: t.key, url: site.url + t.key, ...(inApp ? { app: { view: inApp.view, name: inApp.name ?? "the app" } } : {}) };
}

export function openTicketTarget(t: TicketTarget) {
  if (t.app) openTicket(t.app.view, { row: t.key, title: t.key, kicker: t.key, url: t.url });
  else openInBrowser(t.url);
}
