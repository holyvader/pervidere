import type { BranchIssue } from "@pervidere/schema/plugins";
import "./tickets.css";

/** A ticket's key in its tracker's colours. */
export const TicketBadge = ({ issue }: { issue: BranchIssue }) => (
  <span className="pv-ticket__badge" data-origin={/linear/i.test(issue.plugin) ? "linear" : "jira"}>
    {issue.kicker}
  </span>
);
