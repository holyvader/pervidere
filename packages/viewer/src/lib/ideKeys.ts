import { copyLineDown, cursorMatchingBracket, deleteLine, insertBlankLine, moveLineDown, moveLineUp, toggleBlockComment } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { nextDiagnostic, previousDiagnostic } from "@codemirror/lint";
import { selectNextOccurrence, selectSelectionMatches } from "@codemirror/search";
import { Annotation, EditorSelection, type EditorState, type Extension } from "@codemirror/state";
import { type Command, EditorView, keymap } from "@codemirror/view";
import { isMac } from "./keymap.ts";

/*
 * IntelliJ's editing keys (its macOS keymap, and the Windows / Linux one elsewhere), when the
 * JetBrains keymap is picked: each command says no under the VS Code one, which leaves the key to
 * CodeMirror's own (VS Code's) binding.
 *
 * ⌥↑ / ⌥↓ (Ctrl+W / Ctrl+Shift+W)   extend / shrink selection, by the syntax tree
 * ⌥⇧↑ / ⌥⇧↓                          move line
 * ⇧⌘↑ / ⇧⌘↓ (Ctrl+Shift+↑ / ↓)      move statement (a line when it isn't one)
 * ⌘D (Ctrl+D)                         duplicate line or selection
 * ⌃G / ⌃⇧G / ⌃⌘G (Alt+J …)          add next occurrence / unselect it / select all
 * ⌘⌫ (Ctrl+Y)                        delete line
 * ⌥⌘/ (Ctrl+Shift+/)                 block comment
 * F2 / ⇧F2                            next / previous problem
 * ⇧↵, ⌥⌘↵ (Ctrl+Alt+↵)              start a new line below / above
 * ⇧⌘U (Ctrl+Shift+U)                 toggle case
 * ⌃⇧J (Ctrl+Shift+J)                 join lines
 * ⇧⌘M (Ctrl+Shift+M)                 matching bracket
 * Ctrl+↑ / ↓ (not macOS)              scroll a line, the caret where it is
 */

/** Marks extend / shrink's own selections (any other change forgets the way back). */
const stepped = Annotation.define<boolean>();
/** The selections extend went through, per editor: shrink walks back along them. */
const trail = new WeakMap<EditorView, readonly EditorSelection[]>();
const forget = EditorView.updateListener.of((u) => {
  if (u.transactions.some((tr) => !tr.annotation(stepped) && (tr.docChanged || tr.selection))) trail.delete(u.view);
});

type Node = { from: number; to: number; name: string; parent: Node | null; firstChild: Node | null; lastChild: Node | null };
const OPEN = new Set(["{", "(", "[", "<", '"', "'", "`"]);

/** The next larger range around `from`–`to`: a word, a bracket's or quote's inside, a node. */
export function growRange(state: EditorState, from: number, to: number): { from: number; to: number } | undefined {
  const tree = syntaxTree(state);
  const candidates: { from: number; to: number }[] = [];
  // a word first (a caret in one)
  const word = state.wordAt(from);
  if (word && from === to) candidates.push({ from: word.from, to: word.to });
  for (let node: Node | null = tree.resolveInner(from, 1) as unknown as Node; node; node = node.parent) {
    if (node.from > from || node.to < to) continue;
    const first = node.firstChild;
    const last = node.lastChild;
    const text = state.sliceDoc(node.from, Math.min(node.to, node.from + 1));
    // `{ a }`, `(a, b)`, `"text"`: the inside (trimmed), before the brackets / quotes too
    if (first && last && first !== last && OPEN.has(state.sliceDoc(first.from, first.to))) {
      const inner = trim(state, first.to, last.from);
      if (inner) candidates.push(inner);
    } else if ((text === '"' || text === "'" || text === "`") && node.to - node.from >= 2) {
      candidates.push({ from: node.from + 1, to: node.to - 1 });
    }
    candidates.push({ from: node.from, to: node.to });
  }
  candidates.push({ from: 0, to: state.doc.length });
  let best: { from: number; to: number } | undefined;
  for (const c of candidates) {
    if (c.from > from || c.to < to || (c.from === from && c.to === to)) continue;
    if (!best || c.to - c.from < best.to - best.from) best = c;
  }
  return best;
}

function trim(state: EditorState, from: number, to: number) {
  const text = state.sliceDoc(from, to);
  const lead = /^\s*/.exec(text)![0].length;
  const tail = /\s*$/.exec(text)![0].length;
  return lead + tail >= text.length ? undefined : { from: from + lead, to: to - tail };
}

export const extendSelection: Command = (view) => {
  const { state } = view;
  const next = state.selection.ranges.map((r) => {
    const g = growRange(state, r.from, r.to);
    return g ? EditorSelection.range(g.from, g.to) : r;
  });
  const sel = EditorSelection.create(next, state.selection.mainIndex);
  if (sel.eq(state.selection)) return true;
  const before = [...(trail.get(view) ?? []), state.selection];
  view.dispatch({ selection: sel, annotations: stepped.of(true), scrollIntoView: true, userEvent: "select.extend" });
  trail.set(view, before);
  return true;
};

export const shrinkSelection: Command = (view) => {
  const stack = trail.get(view);
  if (!stack?.length) return true;
  view.dispatch({ selection: stack[stack.length - 1]!, annotations: stepped.of(true), scrollIntoView: true, userEvent: "select.extend" });
  trail.set(view, stack.slice(0, -1));
  return true;
};

/** Statements a move swaps: the children of these. */
const LISTS = new Set(["Script", "Block", "ClassBody", "ObjectExpression", "ArrayExpression", "JSXElement", "SwitchBody", "StyleSheet"]);
const PUNCT = new Set(["{", "}", "(", ")", "[", "]", ",", ";", "JSXStartTag", "JSXEndTag", "JSXOpenTag", "JSXCloseTag", "JSXSelfClosingTag", "JSXText", "LineComment", "BlockComment"]);

/**
 * The statement (or object property, array item, JSX child, CSS declaration) the caret is in, as
 * whole lines, and its neighbour that way; `edge`: the first / last of its list (IntelliJ stays put);
 * none: not in such a list, or the two share a line (a line move then).
 */
interface StatementLines { from: number; to: number; end?: number; comma?: number }
export function statementSwap(state: EditorState, pos: number, dir: -1 | 1): { a: StatementLines; b: StatementLines } | "edge" | undefined {
  let node = syntaxTree(state).resolveInner(pos, 1) as unknown as Node | null;
  // (a caret at a line's indent: the line's first node)
  const line = state.doc.lineAt(pos);
  const indent = line.from + (/^\s*/.exec(line.text)?.[0].length ?? 0);
  if (pos < indent) node = syntaxTree(state).resolveInner(indent, 1) as unknown as Node;
  const lines = (n: Node) => ({ from: state.doc.lineAt(n.from).from, to: state.doc.lineAt(n.to).to });
  // the innermost list item with its own lines (`b` in `{ a: 1, b: 2 }` on one line: the statement around it)
  for (; node && node.parent; node = node.parent) {
    if (!LISTS.has(node.parent.name) || PUNCT.has(node.name)) continue;
    const siblings: Node[] = [];
    for (let c = node.parent.firstChild; c; c = (c as Node & { nextSibling: Node | null }).nextSibling) {
      if (!PUNCT.has(c.name) || (c.name === "JSXText" && state.sliceDoc(c.from, c.to).trim())) siblings.push(c);
    }
    const here = node;
    const i = siblings.findIndex((s) => s.from === here.from && s.to === here.to);
    if (i < 0) continue;
    const a = lines(node);
    // sharing a line with a neighbour: not a line-sized item
    if (siblings.some((s, j) => j !== i && lines(s).from <= a.to && lines(s).to >= a.from)) continue;
    const other = siblings[i + dir];
    if (!other) return "edge";
    if (node.parent.name !== "ArrayExpression" && node.parent.name !== "ObjectExpression") return { a, b: lines(other) };
    // Only exchange complete items. Delimiters belonging to the enclosing list must stay put.
    const list = node.parent;
    const item = (n: Node): StatementLines | undefined => {
      const range = lines(n);
      if (range.from <= list.from || range.to >= list.to || siblings.some((x) => x !== n && x.from <= range.to && x.to >= range.from)) return;
      const result: StatementLines = { ...range, end: n.to };
      for (let c = list.firstChild; c; c = (c as Node & { nextSibling: Node | null }).nextSibling) {
        if (c.name === "," && c.from >= n.to && c.from < range.to) {
          if (result.comma !== undefined) return;
          result.comma = c.from;
        }
      }
      return result;
    };
    const left = item(siblings[i]!);
    const right = item(other);
    if (!left || !right) return "edge";
    const [first, second] = dir === 1 ? [left, right] : [right, left];
    if (first.comma === undefined || state.sliceDoc(first.to, second.from).includes(",")) return "edge";
    return { a: left, b: right };
  }
  return undefined;
}

/** Keep the comma at its list position, before any trailing comment. */
function atPosition(state: EditorState, item: StatementLines, dest: StatementLines) {
  const text = state.sliceDoc(item.from, item.to);
  if (item.end === undefined || (item.comma === undefined) === (dest.comma === undefined)) return text;
  const at = (item.comma ?? item.end) - item.from;
  return text.slice(0, at) + (item.comma === undefined ? "," : "") + text.slice(at + (item.comma === undefined ? 0 : 1));
}

export const moveStatement = (dir: -1 | 1): Command => (view) => {
  const { state } = view;
  const head = state.selection.main.head;
  const swap = statementSwap(state, head, dir);
  if (swap === "edge") return true;
  if (!swap) return (dir < 0 ? moveLineUp : moveLineDown)(view);
  const { a, b } = swap;
  const ta = atPosition(state, a, b);
  const tb = atPosition(state, b, a);
  const [first, second] = dir < 0 ? [b, a] : [a, b];
  const between = state.sliceDoc(first.to, second.from);
  const text = dir < 0 ? ta + between + tb : tb + between + ta;
  const offset = Math.min(ta.length, head - a.from);
  const at = dir < 0 ? first.from + offset : first.from + tb.length + between.length + offset;
  view.dispatch({ changes: { from: first.from, to: second.to, insert: text }, selection: { anchor: at }, scrollIntoView: true, userEvent: "move.line" });
  return true;
};

/** ⌘D: the selection again after it; none: the line again below. */
const duplicate: Command = (view) => {
  const { state } = view;
  if (state.selection.ranges.every((r) => r.empty)) return copyLineDown(view);
  view.dispatch(
    state.changeByRange((r) => {
      if (r.empty) return { range: r };
      const text = state.sliceDoc(r.from, r.to);
      return { changes: { from: r.to, insert: text }, range: EditorSelection.range(r.to, r.to + text.length) };
    }),
    { userEvent: "input.duplicate", scrollIntoView: true },
  );
  return true;
};

/** The occurrences ⌃G added, last at the end (⌃⇧G takes them back in that order). */
const added = new WeakMap<EditorView, number[]>();
const addOccurrence: Command = (view) => {
  const before = view.state.selection;
  if (!selectNextOccurrence(view)) return false;
  const after = view.state.selection;
  // a caret becomes its word (the first press): nothing added yet
  if (after.ranges.length > before.ranges.length) {
    const fresh = after.ranges.find((r) => !before.ranges.some((b) => b.from === r.from && b.to === r.to));
    if (fresh) added.set(view, [...(added.get(view) ?? []), fresh.from]);
  } else added.delete(view);
  return true;
};
const unselectOccurrence: Command = (view) => {
  const sel = view.state.selection;
  if (sel.ranges.length < 2) return false;
  // the last one added that is still selected (none: the main one)
  const stack = [...(added.get(view) ?? [])];
  let drop = -1;
  while (stack.length && drop < 0) {
    const from = stack.pop()!;
    drop = sel.ranges.findIndex((r) => r.from === from);
  }
  added.set(view, stack);
  if (drop < 0) drop = sel.mainIndex;
  const ranges = sel.ranges.filter((_, i) => i !== drop);
  view.dispatch({ selection: EditorSelection.create(ranges, ranges.length - 1), scrollIntoView: true });
  return true;
};
/** ⌃⌘G: every occurrence of the selection (a caret: of its word). */
const selectAllOccurrences: Command = (view) => {
  const r = view.state.selection.main;
  if (r.empty) {
    const w = view.state.wordAt(r.head);
    if (!w) return false;
    view.dispatch({ selection: { anchor: w.from, head: w.to } });
  }
  return selectSelectionMatches(view);
};

/** Where functions, methods and CSS rules start (⌃↑ / ⌃↓ go between them, as IntelliJ's previous / next method). */
const DECLS = new Set(["FunctionDeclaration", "MethodDeclaration", "ClassDeclaration", "RuleSet", "KeyframesStatement", "MediaStatement"]);
export function declarationStarts(state: EditorState): number[] {
  const out: number[] = [];
  syntaxTree(state).iterate({
    enter: (n) => {
      if (DECLS.has(n.name)) out.push(n.from);
      // `const Card = () => …`, `const f = function …`: the declaration
      else if (n.name === "VariableDeclaration") {
        const value = n.node.getChild("ArrowFunction") ?? n.node.getChild("FunctionExpression");
        if (value) out.push(n.from);
      } else if (n.name === "Property" && (n.node.getChild("ArrowFunction") || n.node.getChild("FunctionExpression"))) out.push(n.from);
    },
  });
  // (an `export` before one: the line's start)
  return [...new Set(out.map((p) => {
    const line = state.doc.lineAt(p);
    return /^\s*export\b/.test(line.text) && p - line.from < 40 ? line.from + (/^\s*/.exec(line.text)?.[0].length ?? 0) : p;
  }))].sort((a, b) => a - b);
}
const toDeclaration = (dir: -1 | 1, extend = false): Command => (view) => {
  const head = view.state.selection.main.head;
  const starts = declarationStarts(view.state);
  const at = dir > 0 ? starts.find((p) => p > head) : [...starts].reverse().find((p) => p < head);
  if (at === undefined) return true;
  view.dispatch({ selection: extend ? { anchor: view.state.selection.main.anchor, head: at } : { anchor: at }, scrollIntoView: true, userEvent: "select" });
  return true;
};

/** ⌥⌘[ / ⌥⌘]: the start / end of the block the caret is in (then of the one around it). */
const toBlockEdge = (dir: -1 | 1, extend = false): Command => (view) => {
  const head = view.state.selection.main.head;
  for (let n = syntaxTree(view.state).resolveInner(head, dir) as unknown as Node | null; n; n = n.parent) {
    const first = n.firstChild;
    const last = n.lastChild;
    if (!first || !last || first === last || !OPEN.has(view.state.sliceDoc(first.from, first.to)) || first.name === '"') continue;
    const at = dir < 0 ? first.to : last.from;
    if (at === head) continue;
    view.dispatch({ selection: extend ? { anchor: view.state.selection.main.anchor, head: at } : { anchor: at }, scrollIntoView: true, userEvent: "select" });
    return true;
  }
  return true;
};

const toggleCase: Command = (view) => {
  const { state } = view;
  view.dispatch(
    state.changeByRange((r) => {
      const w = r.empty ? state.wordAt(r.head) : r;
      if (!w) return { range: r };
      const text = state.sliceDoc(w.from, w.to);
      const next = text === text.toUpperCase() ? text.toLowerCase() : text.toUpperCase();
      return { changes: { from: w.from, to: w.to, insert: next }, range: r.empty ? r : EditorSelection.range(w.from, w.to) };
    }),
    { userEvent: "input.case" },
  );
  return true;
};

/** ⌃⇧J: the next line (each selected line) onto this one, one space between. */
const joinLines: Command = (view) => {
  const { state } = view;
  const changes: { from: number; to: number; insert: string }[] = [];
  let caret = state.selection.main.head;
  const seen = new Set<number>();
  for (const r of state.selection.ranges) {
    const start = state.doc.lineAt(r.from).number;
    const end = Math.max(start, state.doc.lineAt(r.to).number - (r.empty ? 0 : 1));
    for (let n = start; n <= end && n < state.doc.lines; n++) {
      if (seen.has(n)) continue;
      seen.add(n);
      const line = state.doc.line(n);
      const next = state.doc.line(n + 1);
      const tail = /\s*$/.exec(line.text)![0].length;
      const lead = /^\s*/.exec(next.text)![0].length;
      const rest = next.text.slice(lead);
      const sep = !rest || /^[)\]},;.]/.test(rest) || /[([{]$/.test(line.text.trimEnd()) ? "" : " ";
      changes.push({ from: line.to - tail, to: next.from + lead, insert: sep });
      if (r.empty) caret = line.to - tail;
    }
  }
  if (!changes.length) return false;
  view.dispatch({ changes, selection: { anchor: caret }, userEvent: "delete.join" });
  return true;
};

/** ⌥⌘↵: a blank line above this one, indented as it. */
const newLineAbove: Command = (view) => {
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  const indent = /^\s*/.exec(line.text)![0];
  view.dispatch({ changes: { from: line.from, insert: `${indent}\n` }, selection: { anchor: line.from + indent.length }, scrollIntoView: true, userEvent: "input" });
  return true;
};

const scrollBy = (lines: number): Command => (view) => {
  view.scrollDOM.scrollTop += lines * view.defaultLineHeight;
  return true;
};

/** The IntelliJ layer; `active()` says whether the JetBrains keymap is the one picked. */
export function intellijKeys(active: () => boolean, extra: { optimizeImports?: Command } = {}): Extension {
  const jb = (run: Command): Command => (view) => active() && run(view);
  // (one that edits: not in a read-only file)
  const ed = (run: Command): Command => jb((view) => !view.state.readOnly && run(view));
  return [
    forget,
    keymap.of([
      { key: "Ctrl-w", mac: "Alt-ArrowUp", run: jb(extendSelection) },
      { key: "Ctrl-Shift-w", mac: "Alt-ArrowDown", run: jb(shrinkSelection) },
      { key: "Shift-Alt-ArrowUp", run: ed(moveLineUp) },
      { key: "Shift-Alt-ArrowDown", run: ed(moveLineDown) },
      { key: "Mod-Shift-ArrowUp", run: ed(moveStatement(-1)) },
      { key: "Mod-Shift-ArrowDown", run: ed(moveStatement(1)) },
      { key: "Mod-d", run: ed(duplicate) },
      // (⇧ as the same key's shift: a letter's shifted name is its capital)
      { key: "Alt-j", mac: "Ctrl-g", run: jb(addOccurrence), shift: jb(unselectOccurrence) },
      { key: "Ctrl-Alt-Shift-j", mac: "Mod-Ctrl-g", run: jb(selectAllOccurrences) },
      // previous / next method (⌃↑ / ⌃↓; Alt+↑ / ↓ elsewhere), ⇧ extends
      { key: "Alt-ArrowUp", mac: "Ctrl-ArrowUp", run: jb(toDeclaration(-1)), shift: jb(toDeclaration(-1, true)) },
      { key: "Alt-ArrowDown", mac: "Ctrl-ArrowDown", run: jb(toDeclaration(1)), shift: jb(toDeclaration(1, true)) },
      // code block start / end (macOS: ⌥⌘[ ⌥⌘]; elsewhere Ctrl+[ ] is the app's Back / Forward)
      ...(isMac ? [{ key: "Mod-Alt-[", run: jb(toBlockEdge(-1)), shift: jb(toBlockEdge(-1, true)) }, { key: "Mod-Alt-]", run: jb(toBlockEdge(1)), shift: jb(toBlockEdge(1, true)) }] : []),
      { key: "Ctrl-y", mac: "Mod-Backspace", run: ed(deleteLine) },
      { key: "Mod-Shift-/", mac: "Mod-Alt-/", run: ed(toggleBlockComment) },
      { key: "F2", run: jb(nextDiagnostic) },
      { key: "Shift-F2", run: jb(previousDiagnostic) },
      { key: "Shift-Enter", run: ed(insertBlankLine) },
      { key: "Ctrl-Alt-Enter", mac: "Mod-Alt-Enter", run: ed(newLineAbove) },
      { key: "Mod-Shift-u", run: ed(toggleCase) },
      { key: "Ctrl-Shift-j", run: ed(joinLines) },
      { key: "Mod-Shift-m", run: jb(cursorMatchingBracket) },
      ...(isMac ? [] : [{ key: "Ctrl-ArrowUp", run: jb(scrollBy(-1)) }, { key: "Ctrl-ArrowDown", run: jb(scrollBy(1)) }]),
      ...(extra.optimizeImports ? [{ key: "Ctrl-Alt-o", mac: "Mod-Alt-o", run: jb(extra.optimizeImports) }] : []),
    ]),
  ];
}
