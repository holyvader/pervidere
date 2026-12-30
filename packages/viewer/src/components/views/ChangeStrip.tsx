import { type CSSProperties, type KeyboardEvent, type MouseEvent, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { markPlace, placeMarks, type RowMark, type StripItem } from "../../lib/changeStrip.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { ElementMenuTitle } from "../menus/ElementMenuTitle.tsx";
import { changeStepEntries, rowMarkEntries } from "./changeStripMenu.tsx";
import { viewMenuEntries } from "./viewMenu.tsx";
import "./changeStrip.css";

/** How long the change a mark led to stays lit (ms). */
export const LIT_MS = 1600;

/** Where the strip goes: left of the scrollbar, as high as what the scroller shows. */
interface Box {
  top: number;
  right: number;
  view: number;
  content: number;
}
const sameBox = (a: Box | undefined, b: Box) => !!a && a.top === b.top && a.right === b.right && a.view === b.view && a.content === b.content;

function boxOf(scroller: HTMLElement, host: HTMLElement): Box {
  const s = scroller.getBoundingClientRect();
  const h = host.getBoundingClientRect();
  // (what's right of the content: the scrollbar, none while nothing scrolls)
  return { top: s.top - h.top, right: h.right - s.right + (scroller.offsetWidth - scroller.clientWidth), view: scroller.clientHeight, content: scroller.scrollHeight };
}

/**
 * The change marks beside the scrollbar (contracts IDE-101, LOOK-R18), in the Code view, the call
 * tree and the render tree: a mark per change at its place in the whole file or tree. Pointing at one
 * says what changed, a click goes there, a right-click has its menu; from the keyboard it is one stop,
 * ↑ / ↓ move between the marks. Nothing changed: no strip, and the view keeps its width.
 */
export function ChangeStrip({ box, items, go, menu }: { box: Box | undefined; items: readonly StripItem[]; go: (at: number) => void; menu: (at: number, e: MouseEvent) => void }) {
  const marks = useMemo(() => (box ? placeMarks(items, box.content, box.view) : []), [items, box]);
  const [hover, setHover] = useState<number>();
  const [stop, setStop] = useState(0);
  if (!box || !marks.length) return null;
  const tip = hover === undefined ? undefined : marks[hover];
  const tab = Math.min(stop, marks.length - 1);
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const to = e.key === "ArrowDown" ? tab + 1 : e.key === "ArrowUp" ? tab - 1 : e.key === "Home" ? 0 : e.key === "End" ? marks.length - 1 : undefined;
    if (to === undefined) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.querySelectorAll<HTMLElement>(".pv-changes-strip__mark")[Math.max(0, Math.min(to, marks.length - 1))]?.focus();
  };
  return (
    <div className="pv-changes-strip" role="toolbar" aria-orientation="vertical" aria-label="Changes" style={{ top: box.top, right: box.right, height: box.view }} onKeyDown={keys}>
      {marks.map((m, i) => (
        <button
          key={items[m.first]!.key}
          type="button"
          className="pv-changes-strip__mark"
          data-menu=""
          data-change={m.kind}
          data-inside={m.inside || undefined}
          tabIndex={i === tab ? 0 : -1}
          aria-label={`${m.label}, ${markPlace(m, items.length)}`}
          style={{ top: m.top, height: m.height }}
          onMouseEnter={() => setHover(i)}
          onMouseLeave={() => setHover(undefined)}
          onFocus={() => (setStop(i), setHover(i))}
          onBlur={() => setHover(undefined)}
          onClick={() => go(m.first)}
          onContextMenu={(e) => menu(m.first, e)}
        />
      ))}
      {tip && (
        <div className="pv-changes-strip__tip" aria-hidden data-change={tip.kind} style={{ "--at": `${tip.top + tip.height / 2}px` } as CSSProperties}>
          {tip.label}
          <span className="pv-changes-strip__place">{markPlace(tip, items.length)}</span>
        </div>
      )}
    </div>
  );
}

/** The scroller's box, kept as it, its content or the panel changes size. `measured` runs with it. */
export function useStripBox(scroller: () => HTMLElement | null | undefined, on: boolean, measured?: () => void) {
  const [box, setBox] = useState<Box>();
  const latest = useRef({ scroller, measured });
  useLayoutEffect(() => {
    latest.current = { scroller, measured };
  });
  const measure = useCallback(() => {
    const el = latest.current.scroller();
    const host = el?.closest<HTMLElement>("[data-strip-host]");
    if (!el || !host) return;
    const next = boxOf(el, host);
    setBox((b) => (sameBox(b, next) ? b : next));
    latest.current.measured?.();
  }, []);
  useLayoutEffect(() => {
    const el = latest.current.scroller();
    if (!on || !el) return;
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    for (const c of el.children) seen.observe(c);
    return () => seen.disconnect();
  }, [on, measure]);
  return { box: on ? box : undefined, measure };
}

const sameItems = (a: readonly StripItem[], b: readonly StripItem[]) => a.length === b.length && a.every((x, i) => x.key === b[i]!.key && x.kind === b[i]!.kind && x.top === b[i]!.top && x.height === b[i]!.height && x.label === b[i]!.label && x.inside === b[i]!.inside);
/** Keeps the old list when nothing in it changed (measured on every scroll: no draw for that). */
export const keepItems = (next: StripItem[]) => (old: StripItem[]) => (sameItems(old, next) ? old : next);

/** A tree's strip: `marks` by row key, each such row carrying `data-strip={key}`. */
export function TreeChangeStrip({ scroller, marks }: { scroller: RefObject<HTMLElement | null>; marks: ReadonlyMap<string, RowMark> }) {
  const [items, setItems] = useState<StripItem[]>([]);
  const { box, measure } = useStripBox(
    () => scroller.current,
    marks.size > 0,
    () => {
      const el = scroller.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top - el.scrollTop;
      const next = [...el.querySelectorAll<HTMLElement>("[data-strip]")].flatMap((row): StripItem[] => {
        const m = marks.get(row.dataset.strip!);
        const r = row.getBoundingClientRect();
        return m ? [{ key: row.dataset.strip!, kind: m.kind, label: m.label, inside: m.inside, top: r.top - top, height: r.height }] : [];
      });
      setItems(keepItems(next));
    },
  );
  useLayoutEffect(measure, [marks, measure]);
  const [lit, setLit] = useState<{ key: string }>();
  useEffect(() => {
    const row = lit && scroller.current?.querySelector<HTMLElement>(`[data-strip="${CSS.escape(lit.key)}"]`);
    if (!row) return;
    row.scrollIntoView({ block: "center", inline: "nearest" });
    row.dataset.stripLit = marks.get(lit.key)?.kind ?? "changed";
    const off = () => void delete row.dataset.stripLit;
    const t = setTimeout(off, LIT_MS);
    return () => (clearTimeout(t), off());
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per press
  }, [lit]);
  const go = (at: number) => items[at] && setLit({ key: items[at].key });
  const menu = (at: number, e: MouseEvent) => {
    const id = items[at] && marks.get(items[at].key)?.id;
    openMenu(e, () => rowMarkEntries(changeStepEntries(at, items.length, go), id ? viewMenuEntries(id) : []), id ? <ElementMenuTitle id={id} /> : items[at]?.label);
  };
  return <ChangeStrip box={box} items={items} go={go} menu={menu} />;
}
