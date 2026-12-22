import { ActionIconButton, ContextMenu, type MenuEntry } from "@pervidere/design-system";
import { IconChevronDown } from "@pervidere/design-system/icons";
import { type RefObject, useEffect, useState } from "react";
import { keyHint } from "../../lib/keymap.ts";
import { useWheelScrollX } from "../../lib/wheelScroll.ts";

/**
 * A tab strip's overflow: the shown tab is scrolled into sight when it changes (a file opened from the
 * tree could sit past the edge), a mouse wheel scrolls the strip, and once the tabs don't fit a ▾
 * button lists them all.
 */
export function OpenTabsMenu({ strip, active, entries }: { strip: RefObject<HTMLDivElement | null>; active?: string; entries: () => MenuEntry[] }) {
  const [cut, setCut] = useState(false);
  const [at, setAt] = useState<{ x: number; y: number }>();
  useWheelScrollX(strip);
  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    const measure = () => setCut(el.scrollWidth > el.clientWidth + 1);
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    // (the tabs themselves: one opened or closed doesn't resize the strip)
    const mo = new MutationObserver(measure);
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, [strip]);
  // (again when the ▾ appears: it takes the strip's last pixels)
  useEffect(() => {
    strip.current?.querySelector('[role="tab"][aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [strip, active, cut]);
  if (!cut) return null;
  return (
    <span
      className="pv-codev__tabs-more"
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        setAt({ x: r.left, y: r.bottom });
      }}
    >
      <ActionIconButton label={`Open files (${keyHint("recentFiles")}: the recent ones)`} icon={<IconChevronDown />} size="2xs" aria-haspopup="menu" />
      <ContextMenu at={at ?? null} onClose={() => setAt(undefined)} entries={at ? entries() : []} />
    </span>
  );
}
