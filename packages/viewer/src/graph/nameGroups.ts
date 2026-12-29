import type { TreeNode } from "./tree.ts";

/*
 * Neighbours in the Files tree whose names start with the same word, under one row (`Holding…`) and
 * without that word: HoldingGallery, HoldingSearch, HoldingHeader → Gallery, Header, Search. Only
 * rows of the list: nothing on disk is moved or renamed, and each row keeps its key, path and name.
 */

/** This many different names make a group; two are as easy to read as they are. */
export const GROUP_MIN = 3;

/** First words that say what a thing does, not what it belongs to (use-cart, use-user, get-price…). */
const VERBS = new Set(["use", "get", "set", "is", "has", "with", "on", "to", "create"]);

/** The part of a row's name that is compared: without its extensions, or what a folder row holds (`Holding/parts`). */
const stemOf = (name: string) => name.split(/[./]/, 1)[0]!;

/** A name's words with what joins them (`Holding`, `Gallery`; `holding-`, `gallery`); none when it isn't written in words. */
export function nameWords(name: string): string[] {
  const stem = stemOf(name);
  if (/^[a-z][a-z0-9]*(-[a-z0-9]+)+$/.test(stem)) return VERBS.has(stem.split("-", 1)[0]!) ? [] : stem.match(/[a-z0-9]+-?/g)!;
  const words = stem.match(/[A-Z]+(?![a-z])[0-9]*|[A-Z][a-z0-9]+/g) ?? [];
  return words.join("") === stem ? words : [];
}

/** The word without the dash it ends with: `holding-` and a folder called just `holding` belong together. */
const bare = (word: string | undefined) => word?.replace(/-$/, "");

const joins = (n: TreeNode) => (n.kind === "folder" || n.kind === "file" || (n.kind === "decl" && !!n.file)) && !n.ignored && !n.placeholder;

/** A folder's rows grouped, `depth` words of their names already taken by the groups they are in. */
function groupRows(rows: TreeNode[], dir: string, depth: number, except: ReadonlySet<string>): TreeNode[] {
  const wordsOf = (n: TreeNode) => (joins(n) ? nameWords(n.name) : []);
  const byWord = new Map<string, TreeNode[]>();
  for (const n of rows) {
    // (a folder called just `holding` is one lower-case word, which nameWords leaves alone)
    const word = bare(wordsOf(n)[depth]) ?? (depth === 0 && joins(n) && /^[a-z][a-z0-9]*$/.test(stemOf(n.name)) ? stemOf(n.name) : undefined);
    if (word) byWord.set(word, [...(byWord.get(word) ?? []), n]);
  }
  const at = new Map<TreeNode, TreeNode | null>();
  for (const members of byWord.values()) {
    // a component's own files (Card.tsx, Card.test.tsx, Card.css) are one name, not three
    if (new Set(members.map((n) => stemOf(n.name))).size < GROUP_MIN) continue;
    // as many words as they all share: one group HoldingHomepage…, not Holding… with only Homepage… in it
    const first = wordsOf(members.find((n) => wordsOf(n).length) ?? members[0]!);
    let end = depth + 1;
    while (end < first.length && members.every((n) => bare(wordsOf(n)[end]) === bare(first[end]))) end++;
    const prefix = first.slice(0, end).join("");
    const label = bare(prefix)!;
    const key = `group:${dir}|${label}`;
    if (!prefix || except.has(key)) continue;
    const short = members.map((n): TreeNode => (n.name.length > prefix.length && stemOf(n.name).startsWith(prefix) && stemOf(n.name) !== label ? { ...n, short: n.name.slice(prefix.length) } : { ...n, short: undefined }));
    // the one called just Holding first
    const children = [...short.filter((n) => !n.short), ...short.filter((n) => n.short)];
    const group: TreeNode = { key, kind: "group", name: label, short: `${bare(first.slice(depth, end).join(""))}…`, path: "", children: groupRows(children, dir, end, except) };
    members.forEach((n, i) => at.set(n, i ? null : group));
  }
  return rows.flatMap((n) => {
    const g = at.get(n);
    return g === undefined ? [n] : g ? [g] : [];
  });
}

/** The tree with same-named neighbours grouped, in every folder; `except`: the keys of groups not wanted. */
export function groupByName(roots: TreeNode[], except: ReadonlySet<string> = new Set()): TreeNode[] {
  const inside = (n: TreeNode): TreeNode => (n.kind === "folder" && !n.ignored && n.children.length ? { ...n, children: walk(n.children, n.path) } : n);
  const walk = (rows: TreeNode[], dir: string) => groupRows(rows.map(inside), dir, 0, except);
  return walk(roots, "");
}

/** The rows a group stands for, those of the groups in it too. */
export function groupMembers(group: TreeNode): TreeNode[] {
  return group.children.flatMap((n) => (n.kind === "group" ? groupMembers(n) : [n]));
}

/** What a row reads as: its name, or what's left of it in its group. */
export const rowName = (n: TreeNode) => n.short ?? n.name;
