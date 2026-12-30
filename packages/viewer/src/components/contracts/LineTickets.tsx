import { TicketLink } from "../agent/TicketLink.tsx";
import { useProjectRemote } from "../../lib/chatRemote.ts";
import { ticketPage } from "../../lib/contractsView.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { openInBrowser } from "../../lib/pluginLinks.ts";
import { ticketOf, ticketOfUrl, useTicketSites } from "../../lib/ticketLinks.ts";
import { ticketNoteMenu } from "./contractsMenu.tsx";

/** The tickets and pull requests a line names. */
export function LineTickets({ tickets }: { tickets: readonly string[] }) {
  return (
    <ul className="pv-ct__tickets">
      {tickets.map((t) => (
        <li key={t}>
          <LineTicket t={t} />
        </li>
      ))}
    </ul>
  );
}

/** One of a tracker the app knows opens like in the chat, an issue of the project's host in the browser. */
export function LineTicket({ t }: { t: string }) {
  const sites = useTicketSites((s) => s.sites);
  const remote = useProjectRemote();
  const known = ticketOf(t, sites) ?? ticketOfUrl(t, sites);
  if (known) return <TicketLink ticket={known} />;
  const url = ticketPage(t, remote);
  const short = t.replace(/^https?:\/\/.*\/(?=[^/]+\/?$)/, "");
  return url ? (
    <button type="button" className="pv-link" data-menu="" title={`${url}\nOpens in your browser`} onClick={() => openInBrowser(url)} onContextMenu={(e) => openMenu(e, () => ticketNoteMenu(t, url), t)}>
      {short}
    </button>
  ) : (
    <span data-menu="" tabIndex={0} title="To open it, add a link to one of these tickets in Settings › Project › Ticket links" onContextMenu={(e) => openMenu(e, () => ticketNoteMenu(t), t)}>
      {short}
    </span>
  );
}
