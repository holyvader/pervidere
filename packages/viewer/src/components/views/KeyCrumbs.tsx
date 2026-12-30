import { ContextMenu, type MenuEntry } from "@pervidere/design-system";
import { Fragment, type MouseEvent, useLayoutEffect, useRef, useState } from "react";
import { useCodeEditor } from "../../lib/codeEditor.ts";
import { shownState } from "../../lib/codeEditorSession.ts";
import { keyPathOf, keySiblings } from "../../lib/keyLevels.ts";
import { keyLevelEntries, keyPickEntries } from "../menus/keyMenu.tsx";

/**
 * The keys and list items around the caret of a YAML or JSON file, after its name in the breadcrumb. A click
 * lists what stands beside one, a right-click copies its path. The deepest one stays in sight: a path
 * with no room is cut at its start.
 */
export function KeyCrumbs({ file }: { file: string }) {
  const levels = useCodeEditor((s) => s.levels[file]);
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; entries: MenuEntry[]; title: string }>();
  const last = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const row = last.current?.parentElement;
    if (!row) return;
    const toEnd = () => {
      row.scrollLeft = row.scrollWidth;
      row.toggleAttribute("data-cut", row.scrollLeft > 0);
    };
    toEnd();
    const size = new ResizeObserver(toEnd);
    size.observe(row);
    return () => {
      size.disconnect();
      row.scrollLeft = 0;
      row.removeAttribute("data-cut");
    };
  }, [levels]);
  if (!levels?.length) return null;
  const pick = (e: MouseEvent<HTMLElement>, depth: number) => {
    const state = shownState(file);
    if (!state) return;
    const r = e.currentTarget.getBoundingClientRect();
    const level = levels[depth]!;
    setMenu({ at: { x: r.left, y: r.bottom + 2 }, entries: keyPickEntries(file, state, keySiblings(state, state.selection.main.head, depth), level.from), title: keyPathOf(levels.slice(0, depth)) || file.split("/").pop()! });
  };
  return (
    <>
      {levels.map((l, i) => (
        <Fragment key={i}>
          <span className="pv-crumbs__sep">›</span>
          <button
            ref={i === levels.length - 1 ? last : undefined}
            type="button"
            className="pv-crumbs__seg"
            data-key-level=""
            data-menu=""
            data-last={i === levels.length - 1 || undefined}
            title={l.item ? "The items of its list" : "The keys beside it"}
            onClick={(e) => pick(e, i)}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setMenu({ at: { x: e.clientX, y: e.clientY }, entries: keyLevelEntries(file, levels.slice(0, i + 1)), title: keyPathOf(levels.slice(0, i + 1)) });
            }}
          >
            {l.label}
          </button>
        </Fragment>
      ))}
      <ContextMenu at={menu?.at ?? null} onClose={() => setMenu(undefined)} title={menu?.title} entries={menu?.entries ?? []} />
    </>
  );
}
