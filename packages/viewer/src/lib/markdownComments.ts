import type MarkdownIt from "markdown-it";

const OPEN = "<!--";
/** A whole comment at the place looked at; `<!-->` and `<!--->` are comments too (CommonMark). */
const COMMENT = /<!--(?:-?>|[\s\S]*?-->)/y;
const COMMENTS = new RegExp(COMMENT.source, "g");

const commentEnd = (text: string, at: number): number | undefined => {
  COMMENT.lastIndex = at;
  return COMMENT.test(text) ? COMMENT.lastIndex : undefined;
};

/** Text without its HTML comments. */
export const withoutComments = (text: string) => text.replace(COMMENTS, "");

/**
 * A markdown-it plugin: HTML comments are left out of what is drawn, while `html: false` keeps all other
 * raw HTML as text. Comments in code stay. One that is never closed shows as written, so typing `<!--`
 * doesn't blank the rest of the preview.
 */
export function markdownComments(md: InstanceType<typeof MarkdownIt>) {
  // a comment that starts a line; it may hold blank lines, which would end a paragraph
  md.block.ruler.before(
    "html_block",
    "comment_block",
    (state, startLine, endLine, silent) => {
      if (state.sCount[startLine]! - state.blkIndent >= 4) return false;
      if (!state.src.startsWith(OPEN, state.bMarks[startLine]! + state.tShift[startLine]!)) return false;
      // its lines in the block it is in: a list item or a quote ends it
      let last = startLine + 1;
      while (last < endLine && (state.isEmpty(last) || state.sCount[last]! >= state.blkIndent)) last++;
      const text = state.getLines(startLine, last, state.blkIndent, false).trimStart();
      const end = commentEnd(text, 0);
      if (end === undefined) return false;
      if (silent) return true;
      const next = startLine + text.slice(0, end).split("\n").length;
      // what follows the comment on its last line
      const rest = text.slice(end).split("\n", 1)[0]!.trim();
      state.line = next;
      if (withoutComments(rest).trim()) {
        state.push("paragraph_open", "p", 1).map = [startLine, next];
        const inline = state.push("inline", "", 0);
        inline.content = rest;
        inline.map = [startLine, next];
        inline.children = [];
        state.push("paragraph_close", "p", -1);
      }
      return true;
    },
    { alt: ["paragraph", "reference", "blockquote"] },
  );
  md.inline.ruler.before("html_inline", "comment_inline", (state) => {
    if (!state.src.startsWith(OPEN, state.pos)) return false;
    const end = commentEnd(state.src, state.pos);
    if (end === undefined || end > state.posMax) return false;
    state.pos = end;
    return true;
  });
}
