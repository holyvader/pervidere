import type { MenuEntry } from "@pervidere/design-system";
import { IconAgent, IconCopy, IconOpen, IconPullRequest, IconTicket } from "@pervidere/design-system/icons";
import { designId } from "@pervidere/schema/designs";
import { type ChatRequest, requestMark } from "../../lib/chatLinks.ts";
import { openChatRequest } from "../../lib/chatRemote.ts";
import { buildDesign, openDesign } from "../../lib/designs.ts";
import { openTicketTarget, type TicketTarget } from "../../lib/openTicketLink.ts";
import { openInBrowser } from "../../lib/pluginLinks.ts";
import { copyText, groups, I, later } from "../menus/menuParts.ts";
import { ticketLinesEntry } from "../contracts/contractsMenu.tsx";
import { askClaudeAbout } from "../menus/textMenu.tsx";

/**
 * A link in Claude's reply (AI5): Open in Compare (a request of the project's remote) · Open in browser │ Copy link (· Number for a request) │ Ask Claude about it, for a request.
 * A claude.ai design: Open in its own window · Open in browser │ Copy link │ Build this with Claude (Claude alone can read it: lib/assistantMenus.ts).
 */
export function chatLinkMenu(url: string, request?: ChatRequest): MenuEntry[] {
  const kind = request?.provider === "gitlab" ? "merge request" : "pull request";
  const design = !!designId(url);
  return groups(
    [
      ...(design ? [{ type: "item" as const, value: "open-design", label: "Open in its own window", icon: <IconOpen size={I} />, onSelect: () => openDesign(url) }] : []),
      ...(request ? [{ type: "item" as const, value: "open", label: `Open ${requestMark(request)} in Compare`, icon: <IconPullRequest size={I} />, onSelect: later(() => void openChatRequest(request)) }] : []),
      { type: "item", value: "open-browser", label: "Open in browser", icon: design ? undefined : <IconOpen size={I} />, onSelect: () => openInBrowser(request?.url ?? url) },
    ],
    [
      { type: "item", value: "copy-link", label: "Copy link", icon: <IconCopy size={I} />, onSelect: () => copyText(request?.url ?? url, "the link") },
      ...(request ? [{ type: "item" as const, value: "copy-number", label: "Copy number", onSelect: () => copyText(requestMark(request), "the number") }] : []),
    ],
    request ? [{ type: "item", value: "ask", label: `Ask Claude about this ${kind}`, icon: <IconAgent size={I} />, onSelect: () => askClaudeAbout(`${kind} ${requestMark(request)} (${request.url})`) }] : [],
    design ? [{ type: "item", value: "build-design", label: "Build this with Claude", icon: <IconAgent size={I} />, onSelect: () => buildDesign(url) }] : [],
  );
}

/** A ticket in the chat: Open in Jira (while its plugin is on) · Open in browser │ Show its contract lines │ Copy key · Copy link │ Ask Claude about it. */
export function ticketMenu(t: TicketTarget): MenuEntry[] {
  return groups(
    [
      ...(t.app ? [{ type: "item" as const, value: "open", label: `Open in ${t.app.name}`, icon: <IconTicket size={I} />, onSelect: later(() => openTicketTarget(t)) }] : []),
      { type: "item", value: "open-browser", label: "Open in browser", icon: <IconOpen size={I} />, onSelect: () => openInBrowser(t.url) },
    ],
    ticketLinesEntry(t.key),
    [
      { type: "item", value: "copy-key", label: "Copy key", icon: <IconCopy size={I} />, onSelect: () => copyText(t.key, "the key") },
      { type: "item", value: "copy-link", label: "Copy link", onSelect: () => copyText(t.url, "the link") },
    ],
    [{ type: "item", value: "ask", label: `Ask Claude about ${t.key}`, icon: <IconAgent size={I} />, onSelect: () => askClaudeAbout(`${t.key} (${t.url})`) }],
  );
}
