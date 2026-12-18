import { Box, chakra, Text, textPx } from "@rae/design-system";
import { Fragment, type ReactNode } from "react";
import { parseBlocks } from "../../lib/markdown.ts";
import { openInBrowser } from "../../lib/pluginLinks.ts";
import { Mention } from "./Mention.tsx";

/** Which diagram element a file mention stands for (undefined: not a link). */
export type LinkOf = (mention: string) => string | undefined;

/** A file path written in prose: `src/App.tsx`, `app/(shop)/page.tsx:12`. */
const PATH = /((?:\.{0,2}\/)?(?:[\w@()[\].-]+\/)+[\w@()[\].-]+\.[a-z]{1,5}(?::\d+(?:-\d+)?)?)/g;

/** Plain text with the file paths it names as links. */
function prose(text: string, linkOf?: LinkOf): ReactNode[] {
  if (!linkOf) return [text];
  return text.split(PATH).map((part, i) => {
    const id = i % 2 ? linkOf(part) : undefined;
    return id ? (
      <Mention key={i} id={id}>
        {part}
      </Mention>
    ) : (
      <Fragment key={i}>{part}</Fragment>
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

function inline(text: string, linkOf?: LinkOf): ReactNode[] {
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
        code
      );
    }
    // emphasis can hold code (`**Created `a.tsx`**`): its inside is read the same way
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) return <strong key={i}>{inline(part.slice(2, -2), linkOf)}</strong>;
    if (part.startsWith("*") && part.endsWith("*") && part.length > 2) return <em key={i}>{inline(part.slice(1, -1), linkOf)}</em>;
    if (part.startsWith("~~") && part.endsWith("~~") && part.length > 4) return <del key={i}>{inline(part.slice(2, -2), linkOf)}</del>;
    // a web link (http/https only): opens outside the app, never in the panel
    const link = part.match(LINK);
    if (link)
      return (
        <chakra.a key={i} href={link[2]} target="_blank" rel="noopener noreferrer" color="accent.fg" textDecoration="underline" title={link[2]} onClick={(e) => (e.preventDefault(), openInBrowser(link[2]!))}>
          {link[1]}
        </chakra.a>
      );
    return <Fragment key={i}>{prose(part, linkOf)}</Fragment>;
  });
}

export function Markdown({ text, linkOf }: { text: string; linkOf?: LinkOf }) {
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
                <li key={j}>{inline(it, linkOf)}</li>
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
                        {inline(h, linkOf)}
                      </chakra.th>
                    ))}
                  </chakra.tr>
                </thead>
                <tbody>
                  {b.rows.map((r, j) => (
                    <tr key={j}>
                      {r.map((c, k) => (
                        <td key={k} style={{ textAlign: b.align[k] }}>
                          {inline(c, linkOf)}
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
              {inline(b.text, linkOf)}
            </Text>
          );
        if (b.kind === "h")
          return (
            <Text key={i} fontWeight="semibold">
              {inline(b.text, linkOf)}
            </Text>
          );
        return (
          <Text key={i} whiteSpace="pre-wrap">
            {inline(b.text, linkOf)}
          </Text>
        );
      })}
    </Box>
  );
}
