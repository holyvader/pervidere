import { Box, chakra, Text } from "@pervidere/design-system";
import { Fragment, memo, type ReactNode, useMemo } from "react";
import { type ChatRemote, chatSegments, requestOfUrl } from "../../lib/chatLinks.ts";
import { openChatLink, useProjectRemote } from "../../lib/chatRemote.ts";
import { answerBubbles } from "../../lib/conversationGroups.ts";
import { FLOW_FENCE } from "../../lib/flowDraft.ts";
import { type Block, parseBlocks } from "../../lib/markdown.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { chatLinkMenu } from "./chatLinkMenu.tsx";
import { FitPath } from "./FitPath.tsx";
import { WORKTREE_FENCE } from "@pervidere/schema";
import { designId } from "@pervidere/schema/designs";
import { FlowCard } from "./FlowCard.tsx";
import { WorktreeCard } from "./WorktreeCard.tsx";
import { DesignLink } from "./DesignLink.tsx";
import { Mention } from "./Mention.tsx";
import { TicketCode, TicketLink, TicketText } from "./TicketLink.tsx";
import { ticketOfUrl, useTicketSites } from "../../lib/ticketLinks.ts";

/** Which diagram element a file mention stands for (undefined: not a link). */
export type LinkOf = (mention: string) => string | undefined;

/** A file path written in prose: `src/App.tsx`, `app/(shop)/page.tsx:12`. */
const PATH = /((?:\.{0,2}\/)?(?:[\w@()[\].-]+\/)+[\w@()[\].-]+\.[a-z]{1,5}(?::\d+(?:-\d+)?)?)/g;

/**
 * A web link in a reply (AI5): a pull / merge request of the project's own remote opens in the Compare
 * dialog, a claude.ai design in its own window (DesignLink.tsx), a ticket's page in its plugin while that is on (TicketLink.tsx), any other link in the browser; right-click: Open in browser, Copy link.
 */
function ChatLink({ url, children, remote }: { url: string; children: ReactNode; remote?: ChatRemote }) {
  const request = requestOfUrl(url, remote);
  const sites = useTicketSites((s) => s.sites);
  if (designId(url)) return <DesignLink url={url}>{children}</DesignLink>;
  const ticket = request ? undefined : ticketOfUrl(url, sites);
  if (ticket) return <TicketLink ticket={ticket} page={url}>{children}</TicketLink>;
  return (
    <chakra.a href={url} target="_blank" rel="noopener noreferrer" color="accent.fg" textDecoration="underline" title={request ? `${url}\nOpens in Compare` : url} data-chat-link={request ? "request" : "web"} data-menu="" onClick={(e) => (e.preventDefault(), openChatLink(url))} onContextMenu={(e) => openMenu(e, chatLinkMenu(url, request))}>
      {children}
    </chakra.a>
  );
}

/** Text with its bare web addresses as links, the rest as prose. */
function linked(text: string, linkOf?: LinkOf, remote?: ChatRemote): ReactNode[] {
  if (!text.includes("http")) return prose(text, linkOf);
  return chatSegments(text).map((s, i) => {
    if ("url" in s)
      return (
        <ChatLink key={i} url={s.url} remote={remote}>
          {s.text}
        </ChatLink>
      );
    return <Fragment key={i}>{prose(s.text, linkOf)}</Fragment>;
  });
}

/** Plain text with the file paths and the ticket numbers it names as links. */
function prose(text: string, linkOf?: LinkOf): ReactNode[] {
  return text.split(PATH).map((part, i) => {
    if (!(i % 2)) return <TicketText key={i} text={part} />;
    const id = linkOf?.(part);
    return id ? (
      <Mention key={i} id={id} path={part}>
        <FitPath path={part} plain />
      </Mention>
    ) : (
      <FitPath key={i} path={part}>
        <TicketText text={part} />
      </FitPath>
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
      const said = part.slice(1, -1);
      const id = linkOf?.(said);
      const code = (
        <chakra.code key={i} fontFamily="code" fontSize="note" bg="bg.muted" px="1" py="0.5" rounded="l1">
          <FitPath path={said} plain={!!id} />
        </chakra.code>
      );
      return id ? (
        <Mention key={i} id={id} path={said}>
          {code}
        </Mention>
      ) : (
        <TicketCode key={i} text={said}>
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

export const Markdown = memo(function Markdown({ text, linkOf }: { text: string; linkOf?: LinkOf }) {
  const remote = useProjectRemote();
  const blocks = useMemo(() => parseBlocks(text), [text]);
  return <Blocks blocks={blocks} linkOf={linkOf} remote={remote} />;
});

/** An answer, plain on the panel, a long one in its sections (memoized: only the answer being written draws again). */
export const Answer = memo(function Answer({ text, linkOf }: { text: string; linkOf?: LinkOf }) {
  const remote = useProjectRemote();
  const bubbles = useMemo(() => answerBubbles(parseBlocks(text)), [text]);
  return bubbles.map((blocks, i) => (
    <Box key={i} className="pv-ai-answer" w="full" minW="0" px="1">
      <Blocks blocks={blocks} linkOf={linkOf} remote={remote} airy />
    </Box>
  ));
});

/** What an assistant says in a frame of its own (an error). Code and tables sit on the panel's own background in it, to stay readable. */
export function Bubble({ children, tone }: { children: ReactNode; tone?: "error" }) {
  return (
    <Box
      className="pv-ai-bubble pv-cut pv-cut--lg"
      maxW="full"
      minW="0"
      px="4"
      py="3"
      bg={tone === "error" ? "diff.removed.subtle" : "bg.muted"}
      color={tone === "error" ? "diff.removed.fg" : undefined}
      css={{ "& :not(pre) > code": { bg: "bg.emphasized" }, "& pre, & [data-md=table]": { bg: "bg.panel" } }}
    >
      {children}
    </Box>
  );
}

/** An answer's blocks (Markdown, a bubble, a dock bubble's start of one). */
export function Blocks({ blocks, linkOf, remote, airy }: { blocks: Block[]; linkOf?: LinkOf; remote?: ChatRemote; /** More room between things (a bubble). */ airy?: boolean }) {
  return (
    <Box display="flex" flexDirection="column" gap={airy ? "2.5" : "2"} css={{ overflowWrap: "anywhere" }}>
      {blocks.map((b, i) => {
        if (b.kind === "code" && b.lang === FLOW_FENCE) return <FlowCard key={i} text={`${b.text}\n`} />;
        if (b.kind === "code" && b.lang === WORKTREE_FENCE) return <WorktreeCard key={i} text={`${b.text}\n`} />;
        if (b.kind === "code")
          return (
            <chakra.pre key={i} fontFamily="code" fontSize="note" lineHeight="1.5" bg="bg.subtle" borderWidth="1px" borderColor="border.muted" rounded="l2" px="2.5" py="2" overflowX="auto" whiteSpace="pre">
              {b.text}
            </chakra.pre>
          );
        if (b.kind === "list") {
          const List = b.ordered ? chakra.ol : chakra.ul;
          return (
            <List key={i} ps="4.5" display="flex" flexDirection="column" gap={airy ? "2" : "1"} css={airy && !b.ordered ? { "& > li::marker": { color: "accent.solid" } } : undefined} listStyleType={b.ordered ? "decimal" : "disc"}>
              {b.items.map((it, j) => (
                <li key={j}>{inline(it, linkOf, remote)}</li>
              ))}
            </List>
          );
        }
        if (b.kind === "table")
          return (
            <Box key={i} overflowX="auto" borderWidth="1px" borderColor="border.muted" rounded="l2" data-md="table">
              <chakra.table w="full" fontSize="note" css={{ borderCollapse: "collapse", "& th, & td": { px: "2", py: "1", textAlign: "left", verticalAlign: "top" }, "& tr + tr td, & tbody tr:first-of-type td": { borderTopWidth: "1px", borderColor: "border.muted" } }}>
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
