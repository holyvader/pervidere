import { Box, chakra, Text, textPx } from "@pervidere/design-system";
import { Fragment, type ReactNode, useEffect } from "react";
import { type ChatRemote, chatSegments, requestOfNumber, requestOfUrl } from "../../lib/chatLinks.ts";
import { ensureChatRemote, openChatLink, openChatRequest, useChatRemote } from "../../lib/chatRemote.ts";
import { parseBlocks } from "../../lib/markdown.ts";
import { useExplorer } from "../../store.ts";
import { openMenu } from "../menus/menuHost.ts";
import { chatLinkMenu } from "./chatLinkMenu.tsx";
import { Mention } from "./Mention.tsx";
import { TicketCode, TicketLink, TicketText } from "./TicketLink.tsx";
import { ticketOfUrl, useTicketSites } from "../../lib/ticketLinks.ts";

/** Which diagram element a file mention stands for (undefined: not a link). */
export type LinkOf = (mention: string) => string | undefined;

/** A file path written in prose: `src/App.tsx`, `app/(shop)/page.tsx:12`. */
const PATH = /((?:\.{0,2}\/)?(?:[\w@()[\].-]+\/)+[\w@()[\].-]+\.[a-z]{1,5}(?::\d+(?:-\d+)?)?)/g;

/**
 * A web link in a reply (AI5): a pull / merge request of the project's own remote opens in the Compare
 * dialog, a ticket's page in its plugin while that is on (TicketLink.tsx), any other link in the browser; right-click: Open, Open in browser, Copy link.
 */
function ChatLink({ url, children, remote }: { url: string; children: ReactNode; remote?: ChatRemote }) {
  const request = requestOfUrl(url, remote);
  const sites = useTicketSites((s) => s.sites);
  const ticket = request ? undefined : ticketOfUrl(url, sites);
  if (ticket) return <TicketLink ticket={ticket} page={url}>{children}</TicketLink>;
  return (
    <chakra.a href={url} target="_blank" rel="noopener noreferrer" color="accent.fg" textDecoration="underline" title={request ? `${url}\nOpens in Compare` : url} data-chat-link={request ? "request" : "web"} data-menu="" onClick={(e) => (e.preventDefault(), openChatLink(url))} onContextMenu={(e) => openMenu(e, chatLinkMenu(url, request))}>
      {children}
    </chakra.a>
  );
}

/** Text with its bare web addresses (and a GitLab remote's `!N`) as links, the rest as prose. */
function linked(text: string, linkOf?: LinkOf, remote?: ChatRemote): ReactNode[] {
  if (!text.includes("http") && !(remote?.provider === "gitlab" && text.includes("!"))) return prose(text, linkOf);
  return chatSegments(text, remote?.provider).map((s, i) => {
    if ("url" in s)
      return (
        <ChatLink key={i} url={s.url} remote={remote}>
          {s.text}
        </ChatLink>
      );
    if ("request" in s) {
      const r = requestOfNumber(s.request, remote);
      if (!r) return <Fragment key={i}>{s.text}</Fragment>;
      return (
        <chakra.a key={i} href={r.url} color="accent.fg" textDecoration="underline" title={`${r.url}\nOpens in Compare`} data-chat-link="request" data-menu="" onClick={(e) => (e.preventDefault(), void openChatRequest(r))} onContextMenu={(e) => openMenu(e, chatLinkMenu(r.url, r))}>
          {s.text}
        </chakra.a>
      );
    }
    return <Fragment key={i}>{prose(s.text, linkOf)}</Fragment>;
  });
}

/** Plain text with the file paths and the ticket numbers it names as links. */
function prose(text: string, linkOf?: LinkOf): ReactNode[] {
  if (!linkOf) return [<TicketText key="0" text={text} />];
  return text.split(PATH).map((part, i) => {
    const id = i % 2 ? linkOf(part) : undefined;
    return id ? (
      <Mention key={i} id={id}>
        {part}
      </Mention>
    ) : (
      <TicketText key={i} text={part} />
    );
  });
}

/*
 * Claude's replies as React elements (never HTML), so a reply can't inject anything: the blocks from
 * lib/markdown.ts, then `code`, **bold** and *italic* inside them.
 */

// bold first (it may hold `code`), then code, links, strikethrough, then italic
const INLINE = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\)|~~[^~\n]+~~|\*[^*\s][^*\n]*\*)/g;
const LINK = /^\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)$/;

function inline(text: string, linkOf?: LinkOf, remote?: ChatRemote): ReactNode[] {
  return text.split(INLINE).map((part, i) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      const code = (
        <chakra.code key={i} fontFamily="mono" fontSize="0.92em" bg="bg.muted" px="1" py="0.5" rounded="l1">
          {part.slice(1, -1)}
        </chakra.code>
      );
      const id = linkOf?.(part.slice(1, -1));
      return id ? (
        <Mention key={i} id={id}>
          {code}
        </Mention>
      ) : (
        <TicketCode key={i} text={part.slice(1, -1)}>
          {code}
        </TicketCode>
      );
    }
    // emphasis can hold code (`**Created `a.tsx`**`): its inside is read the same way
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) return <strong key={i}>{inline(part.slice(2, -2), linkOf, remote)}</strong>;
    if (part.startsWith("*") && part.endsWith("*") && part.length > 2) return <em key={i}>{inline(part.slice(1, -1), linkOf, remote)}</em>;
    if (part.startsWith("~~") && part.endsWith("~~") && part.length > 4) return <del key={i}>{inline(part.slice(2, -2), linkOf, remote)}</del>;
    // a web link (http/https only): a request of the project's remote opens in Compare, others in the browser
    const link = part.match(LINK);
    if (link)
      return (
        <ChatLink key={i} url={link[2]!} remote={remote}>
          {link[1]}
        </ChatLink>
      );
    return <Fragment key={i}>{linked(part, linkOf, remote)}</Fragment>;
  });
}

export function Markdown({ text, linkOf }: { text: string; linkOf?: LinkOf }) {
  const root = useExplorer((s) => s.snapshot?.rootDir);
  const remoteDir = useChatRemote((s) => s.dir);
  const remoteNow = useChatRemote((s) => s.remote);
  const remote = remoteDir && remoteDir === root ? remoteNow : undefined;
  // the project's remote, read once per project (links to its requests open in Compare)
  useEffect(() => ensureChatRemote(), [root]);
  return (
    <Box display="flex" flexDirection="column" gap="2" css={{ overflowWrap: "anywhere" }}>
      {parseBlocks(text).map((b, i) => {
        if (b.kind === "code")
          return (
            <chakra.pre key={i} fontFamily="mono" fontSize={textPx(11.5)} lineHeight="1.5" bg="bg.subtle" borderWidth="1px" borderColor="border.muted" rounded="l2" px="2.5" py="2" overflowX="auto" whiteSpace="pre">
              {b.text}
            </chakra.pre>
          );
        if (b.kind === "list") {
          const List = b.ordered ? chakra.ol : chakra.ul;
          return (
            <List key={i} ps="4.5" display="flex" flexDirection="column" gap="1" listStyleType={b.ordered ? "decimal" : "disc"}>
              {b.items.map((it, j) => (
                <li key={j}>{inline(it, linkOf, remote)}</li>
              ))}
            </List>
          );
        }
        if (b.kind === "table")
          return (
            <Box key={i} overflowX="auto" borderWidth="1px" borderColor="border.muted" rounded="l2" data-md="table">
              <chakra.table w="full" fontSize={textPx(12)} css={{ borderCollapse: "collapse", "& th, & td": { px: "2", py: "1", textAlign: "left", verticalAlign: "top" }, "& tr + tr td, & tbody tr:first-of-type td": { borderTopWidth: "1px", borderColor: "border.muted" } }}>
                <thead>
                  <chakra.tr bg="bg.subtle">
                    {b.head.map((h, k) => (
                      <chakra.th key={k} fontWeight="semibold" style={{ textAlign: b.align[k] }}>
                        {inline(h, linkOf, remote)}
                      </chakra.th>
                    ))}
                  </chakra.tr>
                </thead>
                <tbody>
                  {b.rows.map((r, j) => (
                    <tr key={j}>
                      {r.map((c, k) => (
                        <td key={k} style={{ textAlign: b.align[k] }}>
                          {inline(c, linkOf, remote)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </chakra.table>
            </Box>
          );
        if (b.kind === "hr") return <Box key={i} as="hr" borderColor="border.muted" />;
        if (b.kind === "quote")
          return (
            <Text key={i} whiteSpace="pre-wrap" color="fg.muted" borderLeftWidth="2px" borderColor="border.emphasized" pl="2.5">
              {inline(b.text, linkOf, remote)}
            </Text>
          );
        if (b.kind === "h")
          return (
            <Text key={i} fontWeight="semibold">
              {inline(b.text, linkOf, remote)}
            </Text>
          );
        return (
          <Text key={i} whiteSpace="pre-wrap">
            {inline(b.text, linkOf, remote)}
          </Text>
        );
      })}
    </Box>
  );
}
