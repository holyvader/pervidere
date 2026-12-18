/*
 * The little Markdown Claude's replies use, as blocks: paragraphs, `-` / `1.` lists, ``` code
 * blocks, # headings, GitHub tables, > quotes and --- rules. What isn't understood stays as written
 * (components/agent/Markdown.tsx draws it).
 */

export type Align = "left" | "center" | "right" | undefined;
export type Block =
  | { kind: "p" | "h" | "quote"; text: string }
  | { kind: "code"; text: string; lang: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "table"; head: string[]; align: Align[]; rows: string[][] }
  | { kind: "hr" };

/** A table row's cells: `| a | b |` → ["a", "b"] (a `\|` stays in its cell). */
export function tableCells(line: string): string[] {
  const t = line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  return t.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
}
/** The line under a table's head: `|---|:-:|--:|`. */
const DELIMITER = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;
const alignOf = (c: string): Align => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : c.startsWith(":") ? "left" : undefined);

const LIST_ITEM = /^\s*(?:[-*•]|(\d+)[.)])\s+(.*)$/;

export function parseBlocks(md: string): Block[] {
  const blocks: Block[] = [];
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: "p", text: para.join("\n") });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = line.match(/^\s*```(\S*)/);
    if (fence) {
      flush();
      const code: string[] = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]!); i++) code.push(lines[i]!);
      blocks.push({ kind: "code", text: code.join("\n"), lang: fence[1] ?? "" });
      continue;
    }
    const item = line.match(LIST_ITEM);
    if (item) {
      flush();
      const ordered = !!item[1];
      const last = blocks.at(-1);
      if (last?.kind === "list" && last.ordered === ordered) last.items.push(item[2]!);
      else blocks.push({ kind: "list", ordered, items: [item[2]!] });
      continue;
    }
    // a table: a row with pipes, then the delimiter row, then rows while they have pipes
    if (line.includes("|") && i + 1 < lines.length && DELIMITER.test(lines[i + 1]!) && lines[i + 1]!.includes("-")) {
      const head = tableCells(line);
      const align = tableCells(lines[i + 1]!).map(alignOf);
      if (head.length === align.length || lines[i + 1]!.includes("|")) {
        flush();
        const rows: string[][] = [];
        for (i += 2; i < lines.length && lines[i]!.includes("|") && lines[i]!.trim(); i++) rows.push(tableCells(lines[i]!));
        i--;
        blocks.push({ kind: "table", head, align: head.map((_, k) => align[k]), rows: rows.map((r) => head.map((_, k) => r[k] ?? "")) });
        continue;
      }
    }
    if (/^\s*(?:-\s*){3,}$|^\s*(?:\*\s*){3,}$|^\s*(?:_\s*){3,}$/.test(line)) {
      flush();
      blocks.push({ kind: "hr" });
      continue;
    }
    const quote = line.match(/^\s*>\s?(.*)$/);
    if (quote) {
      flush();
      const last = blocks.at(-1);
      if (last?.kind === "quote" && /^\s*>/.test(lines[i - 1] ?? "")) last.text += `\n${quote[1]}`;
      else blocks.push({ kind: "quote", text: quote[1]! });
      continue;
    }
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (heading) {
      flush();
      blocks.push({ kind: "h", text: heading[1]! });
      continue;
    }
    if (!line.trim()) flush();
    else if (blocks.at(-1)?.kind === "list" && /^\s{2,}\S/.test(line) && !para.length) {
      const list = blocks.at(-1) as Extract<Block, { kind: "list" }>;
      list.items[list.items.length - 1] += ` ${line.trim()}`;
    } else para.push(line);
  }
  flush();
  return blocks;
}

