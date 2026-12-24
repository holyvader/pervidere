import { ActionIconButton, FormField } from "@pervidere/design-system";
import { IconClose, IconTicket } from "@pervidere/design-system/icons";
import type { BranchIssue } from "@pervidere/schema/plugins";
import { openTicketPick } from "../../lib/ticketPick.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { TicketBadge } from "./TicketBadge.tsx";
import { fieldMenu } from "./ticketMenus.tsx";
import "./tickets.css";

/** The optional ticket of a branch about to be made (New worktree, New branch): picked in the ticket picker. */
export function TicketField({ issue, onChange }: { issue?: BranchIssue; onChange: (issue: BranchIssue | undefined) => void }) {
  const pick = () => openTicketPick({ current: issue, onPick: (i) => onChange(i) });
  const remove = () => onChange(undefined);
  return (
    <FormField label={<>Ticket <span className="pv-ticket__optional">(optional)</span></>} hint="Search Jira and Linear by number or title, or paste a link.">
      <div className="pv-ticket__field pv-cut" onContextMenu={(e) => openMenu(e, () => fieldMenu(issue, { pick, remove }), issue?.kicker ?? "Ticket")}>
        <button type="button" data-menu="" data-ticket-field="" aria-label={issue ? `Ticket: ${issue.kicker} ${issue.title}. Change it` : "Attach a ticket"} onClick={pick}>
          {issue ? <TicketBadge issue={issue} /> : <IconTicket size={14} />}
          <span>{issue?.title ?? "Attach a ticket…"}</span>
        </button>
        {issue && <ActionIconButton label="Remove the ticket" icon={<IconClose />} size="2xs" color="fg.subtle" onClick={remove} />}
      </div>
    </FormField>
  );
}
