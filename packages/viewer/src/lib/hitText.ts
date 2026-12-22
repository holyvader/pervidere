/** A hit's line before its match: from the line's first letter, or, far into a long line, from a little before the match (it was cut off past the panel's edge). */
export function beforeMatch(text: string, col: number, max = 48): string {
  const lead = text.slice(0, col).trimStart();
  if (lead.length <= max) return lead;
  const cut = lead.slice(-max);
  // (from a word's start when there's one near)
  const word = /^\S*\s+/.exec(cut)?.[0].length ?? 0;
  return `…${cut.slice(word < max - 8 ? word : 0)}`;
}
