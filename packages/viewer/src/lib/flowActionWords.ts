import type { FlowActionKind, FlowTone } from "@pervidere/schema";

/** The words of a flow's action steps (what they do: lib/flowActions.ts). */
export const ACTIONS: Record<FlowActionKind, { label: string; second: string; doing: string; about: string }> = {
  commit: { label: "Commit changes", second: "Commits what the flow changed", doing: "committing…", about: "Commits what changed, with a message the assistant writes. When only the flow's own steps changed those files it commits at once; when some were changed before the flow or by anything else, it shows you the list and asks. Git hooks run." },
  push: { label: "Push branch", second: "Asks you first", doing: "asking to push…", about: "Pushes the checked-out branch, published on the remote if it isn't there yet. It always asks you first and never forces." },
  request: { label: "Open PR / MR", second: "Asks you first", doing: "reading what would be opened…", about: "Opens a pull or merge request from the checked-out branch to the repository's main branch, through gh or glab. It always shows you the title and asks first. The branch has to be pushed; one that is open already counts as done." },
  notify: { label: "Send notification", second: "Shows a message in the app", doing: "sending…", about: "Shows your message in the app, whatever view is open, and as a system notification while Pervidere is in the background. The flow doesn't wait for you." },
};
/** The kinds of a flow's notification, as the editor names them. */
export const TONE_WORDS: Record<FlowTone, string> = { done: "Done", info: "Information", warning: "Warning", failed: "Failed" };
export const ACTION_KINDS = Object.keys(ACTIONS) as FlowActionKind[];
