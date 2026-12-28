import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";

/*
 * Where a place in a YAML file is: the keys and list items around it, outermost first
 * (`jobs › test › steps › [0] › uses`). The breadcrumb and the pinned lines (sticky scroll) show it.
 */

type SyntaxNode = ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]>;

/** A key or a list item, and the lines it takes. */
export interface YamlLevel {
  /** The key as written, without its quotes; an item's place in its list, `[0]`. */
  label: string;
  item: boolean;
  /** 1-based lines, 0-based column. */
  line: number;
  col: number;
  endLine: number;
  /** The offset it starts at. */
  from: number;
}

/** As much of the tree as reaches `upTo`, unless that takes too long (then what's parsed so far). */
const treeOf = (state: EditorState, upTo: number) => ensureSyntaxTree(state, upTo, 50) ?? syntaxTree(state);

function unquoted(text: string): string {
  const quote = text[0];
  return text.length > 1 && (quote === '"' || quote === "'") && text.endsWith(quote) ? text.slice(1, -1) : text;
}

const isLevel = (n: SyntaxNode) => n.name === "Item" || (n.name === "Pair" && !!n.getChild("Key"));

/** Where an item's text starts (its node may take the space after the dash too). */
function startOf(state: EditorState, n: SyntaxNode): number {
  const dash = n.name === "Item" ? n.prevSibling : null;
  return dash?.name === "-" ? dash.from : n.from + /^\s*/.exec(state.sliceDoc(n.from, Math.min(n.to, n.from + 200)))![0].length;
}

function levelOf(state: EditorState, n: SyntaxNode, index: number): YamlLevel {
  const from = startOf(state, n);
  const line = state.doc.lineAt(from);
  const key = n.name === "Pair" ? n.getChild("Key")! : undefined;
  return {
    label: key ? unquoted(state.sliceDoc(key.from, key.to).trim()) : `[${index}]`,
    item: !key,
    line: line.number,
    col: from - line.from,
    endLine: state.doc.lineAt(Math.max(from, n.to)).number,
    from,
  };
}

function indexOf(item: SyntaxNode): number {
  let i = 0;
  for (let n = item.prevSibling; n; n = n.prevSibling) if (n.name === "Item") i++;
  return i;
}

/** The nodes of the levels around an offset, outermost first. */
function levelNodes(state: EditorState, pos: number): SyntaxNode[] {
  // the indent, and the space after the text, belong to what the line says
  const line = state.doc.lineAt(pos);
  const text = line.text.trimEnd();
  const start = line.from + (text.length - text.trimStart().length);
  const end = line.from + text.length;
  const at = text ? Math.max(start, Math.min(pos, end)) : pos;
  const tree = treeOf(state, line.to);
  let node: SyntaxNode | null = tree.resolveInner(at, at === end && text ? -1 : 1);
  // on an item's dash: the item
  if (node.name === "-") node = node.nextSibling ?? node;
  const out: SyntaxNode[] = [];
  for (; node; node = node.parent) if (isLevel(node)) out.unshift(node);
  return out;
}

/** The keys and list items around an offset, outermost first; none at the top of the file. */
export const yamlLevels = (state: EditorState, pos: number): YamlLevel[] => levelNodes(state, pos).map((n) => levelOf(state, n, n.name === "Item" ? indexOf(n) : 0));

/** What stands beside the level at `depth` around an offset: the keys of the same map, the items of the same list. */
export function yamlSiblings(state: EditorState, pos: number, depth: number): YamlLevel[] {
  const node = levelNodes(state, pos)[depth];
  return node?.parent ? childLevels(state, node.parent) : [];
}

/** The file's top keys (every document's), or its items when it is a list. */
export function yamlTop(state: EditorState): YamlLevel[] {
  const out: YamlLevel[] = [];
  for (let doc = treeOf(state, state.doc.length).topNode.firstChild; doc; doc = doc.nextSibling)
    for (let n = doc.firstChild; n; n = n.nextSibling) out.push(...childLevels(state, n));
  return out;
}

function childLevels(state: EditorState, parent: SyntaxNode): YamlLevel[] {
  const out: YamlLevel[] = [];
  let index = 0;
  for (let n = parent.firstChild; n; n = n.nextSibling) if (isLevel(n)) out.push(levelOf(state, n, n.name === "Item" ? index++ : 0));
  return out;
}

/** The levels as one path, as yq and JSONPath write it: `jobs.test.steps[0].uses`, `on["pull request"]`. */
export function yamlPath(levels: readonly YamlLevel[]): string {
  return levels.reduce((path, l) => path + (l.item ? l.label : /^[\w$-]+$/.test(l.label) ? `${path ? "." : ""}${l.label}` : `[${JSON.stringify(l.label)}]`), "");
}
