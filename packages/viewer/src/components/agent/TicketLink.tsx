import { chakra } from "@pervidere/design-system";
import { Fragment, type ReactNode } from "react";
import { openTicketTarget, type TicketTarget, ticketTarget } from "../../lib/openTicketLink.ts";
import { usePlugins } from "../../lib/pluginsStore.ts";
import { type TicketRef, ticketOf, ticketSegments, useTicketSites } from "../../lib/ticketLinks.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { ticketMenu } from "./chatLinkMenu.tsx";

/** Where a ticket opens now; follows its plugin being turned on or off. */
function useTicketTarget(ticket: TicketRef): TicketTarget {
  usePlugins((s) => s.list);
  usePlugins((s) => s.consents);
  usePlugins((s) => s.runtime);
  usePlugins((s) => s.masterOff);
  return ticketTarget(ticket);
}

/**
 * A ticket in the chat: a click opens it in the app while its plugin is on, else in the browser; right-click
 * has both. `page`: the link as written (it may point at a comment), for the browser. `plain`: in the
 * text's own colour (your message, on a filled bubble).
 */
export function TicketLink({ ticket, page, plain, children }: { ticket: TicketRef; page?: string; plain?: boolean; children?: ReactNode }) {
  const target = useTicketTarget(ticket);
  const t = page ? { ...target, url: page } : target;
  return (
    <chakra.a href={t.url} target="_blank" rel="noopener noreferrer" color={plain ? "inherit" : "accent.fg"} textDecoration="underline" title={`${t.url}\nOpens in ${t.app?.name ?? "your browser"}`} data-chat-link="ticket" data-menu="" onClick={(e) => (e.preventDefault(), openTicketTarget(t))} onContextMenu={(e) => openMenu(e, ticketMenu(t), t.key)}>
      {children ?? t.key}
    </chakra.a>
  );
}

/** Text with the known ticket numbers in it as links. */
export function TicketText({ text, plain }: { text: string; plain?: boolean }) {
  const sites = useTicketSites((s) => s.sites);
  return <>{ticketSegments(text, sites).map((s, i) => (typeof s === "string" ? <Fragment key={i}>{s}</Fragment> : <TicketLink key={i} ticket={s} plain={plain} />))}</>;
}

/** `children` as a link when `text` is exactly a known ticket number (a number written as code). */
export function TicketCode({ text, children }: { text: string; children: ReactNode }) {
  const sites = useTicketSites((s) => s.sites);
  const t = ticketOf(text, sites);
  return t && /-[1-9][0-9]{0,8}$/.test(text) ? <TicketLink ticket={t}>{children}</TicketLink> : <>{children}</>;
}
