/*
 * A path too long for its line in the conversation (contract IDE-61): folders in its middle give way to "...",
 * the file's name (with its line) and as many folders at both ends as fit stay. The room is the line's, not
 * the text's own box: a chat bubble is as wide as what it holds, so it would never grow back.
 */

/** What stands for the folders left out. */
export const DOTS = "...";

/** A path cut in the middle: `head` + DOTS + `tail` is shown; `head` + `gone` + `tail` is the whole path. */
export interface CutPath {
  head: string;
  gone: string;
  tail: string;
}

/** Written as one path with a folder to leave out: not a command, a pattern or a web address. */
export const isLongPath = (text: string) => !/[\s"'`<>|*{},;=?]|:\/\//.test(text) && /[^/]\/+[^/]+\/+[^/]/.test(text);

/** The path with as few folders left out as `fits` allows (just the last part when nothing does); undefined: it has no folder to leave out. */
export function cutPath(path: string, fits: (shown: string) => boolean): CutPath | undefined {
  // the first folder keeps what the path starts from: /, ~/, ./ or ../
  const parts = path.match(/^(?:~?\/|(?:\.{1,2}\/)+)?[^/]+\/|[^/]+(?:\/+$)?|\//g)?.reduce<string[]>((all, p) => {
    if (p === "/" && all.length) all[all.length - 1] += p;
    else all.push(p);
    return all;
  }, []);
  if (!parts || parts.join("") !== path || parts.length < 2) return undefined;
  const folders = parts.length - 1;
  let last: CutPath | undefined;
  for (let kept = folders - 1; kept >= 0; kept--) {
    // most even first, the odd folder at the start; the first folder is the last one to go
    const splits = Array.from({ length: kept + 1 }, (_, head) => head).filter((h) => h || !kept).sort((a, b) => Math.abs(a - kept / 2) - Math.abs(b - kept / 2) || b - a);
    for (const h of splits) {
      const gone = parts.slice(h, folders - (kept - h)).join("");
      const cut = { head: parts.slice(0, h).join(""), gone: gone.slice(0, -1), tail: `/${parts.slice(folders - (kept - h)).join("")}` };
      if (cut.gone.length <= DOTS.length) continue;
      last = cut;
      if (fits(cut.head + DOTS + cut.tail)) return cut;
    }
  }
  return last;
}

const px = (v: string) => Number.parseFloat(v) || 0;

/** The width a line has inside `el`, worked out from the conversation's own width (`root`) down. */
function lineRoom(el: HTMLElement, root: HTMLElement): number {
  const s = getComputedStyle(el);
  const pad = px(s.paddingLeft) + px(s.paddingRight);
  if (el === root) return el.clientWidth - pad;
  const parent = el.parentElement!;
  let room: number;
  const table = s.display === "table-cell" ? el.closest<HTMLElement>("[data-md=table]") : null;
  // a cell is as wide as its text: an even share of the table's room instead
  if (table) room = lineRoom(table, root) / parent.children.length;
  else {
    room = lineRoom(parent, root);
    const p = getComputedStyle(parent);
    if (p.display.endsWith("flex") && p.flexDirection.startsWith("row") && p.flexWrap === "nowrap")
      for (const c of parent.children) if (c !== el && c.getClientRects().length && getComputedStyle(c).position !== "absolute") room -= c.getBoundingClientRect().width + px(p.columnGap);
  }
  if (s.maxWidth.endsWith("%")) room *= px(s.maxWidth) / 100;
  else if (s.maxWidth.endsWith("px")) room = Math.min(room, px(s.maxWidth));
  // borders, and a scrollbar that takes room (an inline element has no client width)
  const edges = s.display === "inline" ? px(s.borderLeftWidth) + px(s.borderRightWidth) : el.offsetWidth - el.clientWidth;
  return room - pad - edges - px(s.marginLeft) - px(s.marginRight);
}

let canvas: CanvasRenderingContext2D | null | undefined;

/** How `path` is drawn in `el`: whole (`cut` undefined) or cut, and whether that is on one line. Undefined: can't tell (hidden, or outside a conversation). */
export function fitPath(el: HTMLElement, path: string): { cut?: CutPath; fits: boolean } | undefined {
  const root = el.closest<HTMLElement>("[data-path-room]");
  if (!root?.clientWidth || !el.parentElement) return undefined;
  const room = lineRoom(el.parentElement, root) - 1;
  if (room <= 0) return undefined;
  canvas ??= document.createElement("canvas").getContext("2d");
  if (!canvas) return undefined;
  // `font` itself is empty when a font feature is set on the text
  const s = getComputedStyle(el);
  canvas.font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
  const fits = (shown: string) => canvas!.measureText(shown).width <= room;
  if (fits(path)) return { fits: true };
  const cut = cutPath(path, fits);
  return { cut, fits: !!cut && fits(cut.head + DOTS + cut.tail) };
}

/** Everyone measured in a conversation, told together when its width changes: one observer, and one layout read for all. */
const rooms = new Map<Element, Set<() => void>>();
const all = () => rooms.forEach((fns) => fns.forEach((f) => f()));
let widths: ResizeObserver | undefined;

/** Calls `measure` when the conversation `el` is in gets another width, and when the text's size or font changes. */
export function watchRoom(el: HTMLElement, measure: () => void): () => void {
  const root = el.closest("[data-path-room]");
  if (!root) return () => {};
  if (!widths) {
    const seen = new WeakMap<Element, number>();
    widths = new ResizeObserver((entries) => {
      for (const { target, contentRect } of entries) {
        // it also grows with every line written
        if (seen.get(target) === contentRect.width) continue;
        seen.set(target, contentRect.width);
        rooms.get(target)?.forEach((f) => f());
      }
    });
    // the text size is a variable on <html> (design-system/src/textSize.ts)
    new MutationObserver(all).observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
    document.fonts.addEventListener("loadingdone", all);
  }
  let fns = rooms.get(root);
  if (!fns) {
    rooms.set(root, (fns = new Set()));
    widths.observe(root);
  }
  fns.add(measure);
  return () => {
    fns.delete(measure);
    if (fns.size || rooms.get(root) !== fns) return;
    rooms.delete(root);
    widths!.unobserve(root);
  };
}
