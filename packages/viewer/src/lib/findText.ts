/**
 * Find in text on the page, marked without touching React's DOM: the CSS Custom Highlight API
 * (`::highlight(rae-find)` / `::highlight(rae-find-current)` in index.css). Each scope (a code line,
 * an element's name) is searched as one string, so a match may span its token spans.
 */
export function findRanges(root: ParentNode, query: string, scopes: string): Range[] {
  const q = query.toLowerCase();
  if (!q) return [];
  const out: Range[] = [];
  for (const scope of root.querySelectorAll(scopes)) {
    const nodes: Text[] = [];
    const starts: number[] = [];
    let text = "";
    const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
      nodes.push(n);
      starts.push(text.length);
      text += n.data;
    }
    const lower = text.toLowerCase();
    // the text node holding an offset, and the offset in it
    const at = (pos: number, end: boolean): [Text, number] => {
      let i = nodes.length - 1;
      while (i > 0 && (end ? starts[i]! >= pos : starts[i]! > pos)) i--;
      return [nodes[i]!, pos - starts[i]!];
    };
    for (let i = lower.indexOf(q); i >= 0; i = lower.indexOf(q, i + q.length)) {
      const r = new Range();
      r.setStart(...at(i, false));
      r.setEnd(...at(i + q.length, true));
      out.push(r);
    }
  }
  return out;
}

type HighlightCtor = new (...ranges: Range[]) => unknown;
const registry = () => (globalThis.CSS as unknown as { highlights?: Map<string, unknown> } | undefined)?.highlights;

/** Marks the ranges under a highlight's name (none: clears it). A browser without the API marks nothing. */
export function paintRanges(name: string, ranges: Range[]) {
  const H = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight;
  const reg = registry();
  if (!H || !reg) return;
  if (ranges.length) reg.set(name, new H(...ranges));
  else reg.delete(name);
}

/** ⌘F / Ctrl+F (not with Shift or Alt). */
export const isFindKey = (e: KeyboardEvent) => (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "f";

/** Opens the view's find (ViewFind) from a tool button: `window.dispatchEvent(new Event(OPEN_FIND))`. */
export const OPEN_FIND = "rae:open-find";

/*
 * Who answers ⌘F besides the views: a dialog's own find (the Code dialog, All changes' Code tab),
 * the latest one mounted first. In the desktop app ⌘F is the menu's Edit › Find accelerator, so the
 * page never sees the key: the menu calls `runFindHandler` first (appMenu.ts), then the views' find.
 */
const findHandlers: (() => boolean)[] = [];

/** Registers a find for as long as it's mounted (returns the unregister). It returns false to pass. */
export function pushFindHandler(open: () => boolean): () => void {
  findHandlers.push(open);
  return () => {
    const i = findHandlers.lastIndexOf(open);
    if (i >= 0) findHandlers.splice(i, 1);
  };
}

/** ⌘F from the menu: the latest registered find that takes it (false: none did). */
export function runFindHandler(): boolean {
  for (let i = findHandlers.length - 1; i >= 0; i--) if (findHandlers[i]!()) return true;
  return false;
}
