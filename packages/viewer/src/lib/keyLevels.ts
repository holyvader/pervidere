import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";

/*
 * Where a place in a YAML or JSON file is: the keys and list items around it, outermost first
 * (`jobs › test › steps › [0] › uses`). The breadcrumb and the pinned lines (sticky scroll) show it.
 */

type Tree = ReturnType<typeof syntaxTree>;
type SyntaxNode = ReturnType<Tree["resolveInner"]>;

/** A key or a list item, and the lines it takes. */
export interface KeyLevel {
  /** The key as written, without its quotes; an item's place in its list, `[0]`. */
  label: string;
  item: boolean;
  /** 1-based lines, 0-based column. */
  line: number;
  col: number;
  endLine: number;
  /** The offsets it starts and ends at. */
  from: number;
  to: number;
}

/** As much of the tree as reaches `upTo`, unless that takes too long (then what's parsed so far). */
const treeOf = (state: EditorState, upTo: number) => ensureSyntaxTree(state, upTo, 50) ?? syntaxTree(state);

function unquoted(text: string): string {
  const quote = text[0];
  return text.length > 1 && (quote === '"' || quote === "'") && text.endsWith(quote) ? text.slice(1, -1) : text;
}

/** A key and its value: YAML's `Pair`, JSON's `Property`. */
const keyOf = (n: SyntaxNode) => (n.name === "Pair" ? n.getChild("Key") : n.name === "Property" ? n.getChild("PropertyName") : null);
const JSON_VALUES = new Set(["Object", "Array", "String", "Number", "True", "False", "Null"]);
/** A list's item: YAML has a node for it, in JSON it is any value right in an array. */
const isItem = (n: SyntaxNode) => n.name === "Item" || (JSON_VALUES.has(n.name) && n.parent?.name === "Array");
const isLevel = (n: SyntaxNode) => isItem(n) || !!keyOf(n);

/** Where an item's text starts (its node may take the space after the dash too). */
function startOf(state: EditorState, n: SyntaxNode): number {
  const dash = n.name === "Item" ? n.prevSibling : null;
  return dash?.name === "-" ? dash.from : n.from + /^\s*/.exec(state.sliceDoc(n.from, Math.min(n.to, n.from + 200)))![0].length;
}

function levelOf(state: EditorState, n: SyntaxNode, index: number): KeyLevel {
  const from = startOf(state, n);
  const line = state.doc.lineAt(from);
  const key = keyOf(n);
  return {
    label: key ? unquoted(state.sliceDoc(key.from, key.to).trim()) : `[${index}]`,
    item: !key,
    line: line.number,
    col: from - line.from,
    endLine: state.doc.lineAt(Math.max(from, n.to)).number,
    from,
    to: Math.max(from, n.to),
  };
}

/** Each list's items (where they start), counted once per tree: a data file's list may have many thousands. */
const lists = new WeakMap<Tree, Map<number, Map<number, number>>>();

function indexOf(tree: Tree, item: SyntaxNode): number {
  const list = item.parent!;
  let known = lists.get(tree);
  if (!known) lists.set(tree, (known = new Map()));
  let places = known.get(list.from);
  if (!places) {
    places = new Map();
    for (let n = list.firstChild; n; n = n.nextSibling) if (isItem(n)) places.set(n.from, places.size);
    known.set(list.from, places);
  }
  return places.get(item.from) ?? 0;
}

/** The nodes of the levels around an offset, outermost first. */
function levelNodes(state: EditorState, pos: number): { tree: Tree; nodes: SyntaxNode[] } {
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
  // on a comma: what it ends
  if (node.name === ",") node = node.prevSibling ?? node;
  const out: SyntaxNode[] = [];
  for (; node; node = node.parent) if (isLevel(node)) out.unshift(node);
  return { tree, nodes: out };
}

/** The keys and list items around an offset, outermost first; none at the top of the file. */
export function keyLevels(state: EditorState, pos: number): KeyLevel[] {
  const { tree, nodes } = levelNodes(state, pos);
  return nodes.map((n) => levelOf(state, n, isItem(n) ? indexOf(tree, n) : 0));
}

/** What stands beside the level at `depth` around an offset: the keys of the same map, the items of the same list. */
export function keySiblings(state: EditorState, pos: number, depth: number): KeyLevel[] {
  const node = levelNodes(state, pos).nodes[depth];
  return node?.parent ? childLevels(state, node.parent) : [];
}

/** The file's top keys (every YAML document's), or its items when it is a list. */
export function topKeys(state: EditorState): KeyLevel[] {
  const under = (parent: SyntaxNode): KeyLevel[] => {
    const own = childLevels(state, parent);
    if (own.length) return own;
    let out: KeyLevel[] = [];
    for (let n = parent.firstChild; n; n = n.nextSibling) out = out.concat(under(n));
    return out;
  };
  return under(treeOf(state, state.doc.length).topNode);
}

function childLevels(state: EditorState, parent: SyntaxNode): KeyLevel[] {
  const out: KeyLevel[] = [];
  let index = 0;
  for (let n = parent.firstChild; n; n = n.nextSibling) if (isLevel(n)) out.push(levelOf(state, n, isItem(n) ? index++ : 0));
  return out;
}

/** The levels as one path, as yq and JSONPath write it: `jobs.test.steps[0].uses`, `on["pull request"]`. */
export function keyPathOf(levels: readonly KeyLevel[]): string {
  return levels.reduce((path, l) => path + (l.item ? l.label : /^[\w$-]+$/.test(l.label) ? `${path ? "." : ""}${l.label}` : `[${JSON.stringify(l.label)}]`), "");
}
