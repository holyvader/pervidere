import { chakra } from "@pervidere/design-system";
import { designId } from "@pervidere/schema/designs";
import { Fragment, type ReactNode } from "react";
import { chatSegments } from "../../lib/chatLinks.ts";
import { openDesign } from "../../lib/designs.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { chatLinkMenu } from "./chatLinkMenu.tsx";
import { TicketText } from "./TicketLink.tsx";

/** A link to a claude.ai design: a click opens it in its own window. `plain`: in the text's own colour (your message, on a filled bubble). */
export function DesignLink({ url, plain, children }: { url: string; plain?: boolean; children?: ReactNode }) {
  return (
    <chakra.a href={url} target="_blank" rel="noopener noreferrer" color={plain ? "inherit" : "accent.fg"} textDecoration="underline" title={`${url}\nOpens in its own window`} data-chat-link="design" data-menu="" onClick={(e) => (e.preventDefault(), openDesign(url))} onContextMenu={(e) => openMenu(e, chatLinkMenu(url))}>
      {children ?? url}
    </chakra.a>
  );
}

/** Your message: its designs and the known ticket numbers as links. */
export function SaidText({ text }: { text: string }) {
  if (!text.includes("https://claude.ai/")) return <TicketText text={text} plain />;
  // (other addresses stay text, joined back to what's around them)
  const parts: { text: string; design?: true }[] = [];
  for (const s of chatSegments(text)) {
    const last = parts.at(-1);
    if ("url" in s && designId(s.url)) parts.push({ text: s.url, design: true });
    else if (last && !last.design) last.text += s.text;
    else parts.push({ text: s.text });
  }
  return parts.map((p, i) => <Fragment key={i}>{p.design ? <DesignLink url={p.text} plain /> : <TicketText text={p.text} plain />}</Fragment>);
}
