import { type RefObject, useEffect, useRef, useState } from "react";
import { findRanges, isFindKey, paintRanges, pushFindHandler } from "../lib/findText.ts";
import { FindBar } from "./FindBar.tsx";

/** A line of code as the code and diff tabs draw it: what's searched (a match stays within a line). */
const LINES = ".pv-code-view__line .pv-code, .pv-cdiff__code";

/**
 * ⌘F in the code diff dialog and All changes: find in the code shown, every match marked, the current one
 * stronger and scrolled to. Enter / ⇧Enter step, Esc closes (the dialog stays). Follows the code as
 * it loads or changes (another element, the other tab).
 */
export function CodeFind({ area, place = "code" }: { area: RefObject<HTMLElement | null>; place?: "code" | "top" }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const [count, setCount] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const ranges = useRef<Range[]>([]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isFindKey(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(true);
      input.current?.focus();
      input.current?.select();
    };
    window.addEventListener("keydown", onKey, true);
    // the desktop menu's Edit › Find (its ⌘F never reaches the page)
    const pop = pushFindHandler(() => {
      setOpen(true);
      requestAnimationFrame(() => (input.current?.focus(), input.current?.select()));
      return true;
    });
    return () => {
      window.removeEventListener("keydown", onKey, true);
      pop();
    };
  }, []);

  // the matches: again when the code changes; the current one kept in range
  useEffect(() => {
    const el = area.current;
    if (!open || !el) return;
    let frame = 0;
    const find = () => {
      frame = 0;
      ranges.current = query ? findRanges(el, query, LINES) : [];
      setCount(ranges.current.length);
      setAt((a) => (a < ranges.current.length ? a : 0));
    };
    find();
    const watch = new MutationObserver(() => (frame ||= requestAnimationFrame(find)));
    watch.observe(el, { subtree: true, childList: true, characterData: true });
    return () => {
      watch.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [open, query, area]);

  // the marks, and the current match brought into view
  useEffect(() => {
    if (!open) return;
    const all = ranges.current;
    const current = all[at];
    paintRanges("pv-find", all.filter((r) => r !== current));
    paintRanges("pv-find-current", current ? [current] : []);
    current?.startContainer.parentElement?.scrollIntoView({ block: "center" });
    return () => {
      paintRanges("pv-find", []);
      paintRanges("pv-find-current", []);
    };
  }, [open, at, count, query]);

  if (!open) return null;
  return (
    <FindBar
      query={query}
      onQuery={(q) => {
        setQuery(q);
        setAt(0);
      }}
      count={count}
      at={at}
      onStep={(by) => count && setAt((a) => (a + by + count) % count)}
      onClose={() => setOpen(false)}
      placeholder="Find in the code"
      inputRef={input}
      place={place === "code" ? "code" : undefined}
    />
  );
}
