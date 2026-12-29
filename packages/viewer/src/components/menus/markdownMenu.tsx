import type { MenuEntry } from "@pervidere/design-system";
import { IconCode, IconCopy } from "@pervidere/design-system/icons";
import { linkTarget } from "../../lib/markdownPreview.ts";
import { pathCopySubmenu } from "./fileMenu.tsx";
import { copyText, groups, I } from "./menuParts.ts";
import { linkGroup, selectionGroup } from "./textMenu.tsx";

/** What was right-clicked on a Markdown page. */
export interface PagePlace {
  file: string;
  /** The file's text (undefined: still read). */
  text?: string;
  href?: string;
  selected: string;
  /** The code of the block. */
  code?: string;
  /** The source line of the block. */
  line?: number;
}

/** A Markdown page's menu: its link, the selected text, the block's source, then what can be copied. Exported for the unit test. */
export function markdownPageEntries(p: PagePlace, act: { open: (file: string) => void; heading: (id: string) => void; source: (line: number) => void }): MenuEntry[] {
  const to = p.href === undefined ? undefined : linkTarget(p.file, p.href);
  const link: MenuEntry[] =
    to?.kind === "external"
      ? linkGroup(to.url)
      : to?.kind === "file"
        ? [
            { type: "item", value: "open-file", label: "Open file", onSelect: () => act.open(to.file) },
            { type: "item", value: "copy-path", label: "Copy path", onSelect: () => copyText(to.file, "the path") },
          ]
        : to?.kind === "anchor"
          ? [
              { type: "item", value: "go", label: "Go to heading", onSelect: () => act.heading(to.id) },
              { type: "item", value: "copy-anchor", label: "Copy link to heading", onSelect: () => copyText(`${p.file}#${to.id}`, "the link") },
            ]
          : [];
  return groups(
    link,
    selectionGroup(p.selected),
    p.line !== undefined && [{ type: "item", value: "source", label: "Show in the code", icon: <IconCode size={I} />, onSelect: () => act.source(p.line!) }],
    [
      ...(p.code === undefined ? [] : [{ type: "item" as const, value: "copy-code", label: "Copy code block", icon: <IconCopy size={I} />, onSelect: () => copyText(p.code!, "the code") }]),
      { type: "item", value: "copy-all", label: "Copy as Markdown", disabled: !p.text, onSelect: () => copyText(p.text ?? "", "the Markdown") },
    ],
    [pathCopySubmenu(p.file)],
  );
}
