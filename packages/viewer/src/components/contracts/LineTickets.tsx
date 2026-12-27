import { TicketLink } from "../agent/TicketLink.tsx";
import { useProjectRemote } from "../../lib/chatRemote.ts";
import { ticketPage } from "../../lib/contractsView.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { openInBrowser } from "../../lib/pluginLinks.ts";
import { ticketOf, ticketOfUrl, useTicketSites } from "../../lib/ticketLinks.ts";
import { ticketNoteMenu } from "./contractsMenu.tsx";

/** The tickets a line names: one of a tracker the app knows opens like in the chat, an issue of the project's host in the browser. */
export function LineTickets({ tickets }: { tickets: readonly string[] }) {
  const sites = useTicketSites((s) => s.sites);
  const remote = useProjectRemote();
  return (
    <ul className="pv-ct__tickets">
      {tickets.map((t) => {
        const known = ticketOf(t, sites) ?? ticketOfUrl(t, sites);
        const url = known ? undefined : ticketPage(t, remote);
        return (
          <li key={t}>
            {known ? (
              <TicketLink ticket={known} />
            ) : url ? (
              <button type="button" className="pv-tests__link" data-menu="" title={`${url}\nOpens in your browser`} onClick={() => openInBrowser(url)} onContextMenu={(e) => openMenu(e, () => ticketNoteMenu(t, url), t)}>
                {t}
              </button>
            ) : (
              <span data-menu="" tabIndex={0} title="To open it, add a link to one of these tickets in Settings › Project › Ticket links" onContextMenu={(e) => openMenu(e, () => ticketNoteMenu(t), t)}>
                {t}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
