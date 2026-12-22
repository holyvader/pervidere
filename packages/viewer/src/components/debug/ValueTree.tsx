import type { LivePath, LiveValue } from "@pervidere/schema";
import { ContextMenu } from "@pervidere/design-system";
import { IconChevronDown, IconChevronRight, IconCopy } from "@pervidere/design-system/icons";
import { type ReactNode, useEffect, useState } from "react";
import { childrenOf, copyText, hiddenCount, pathText, preview } from "../../lib/liveValues.ts";
import { usePreviewDebug } from "../../lib/previewDebug.ts";

/*
 * A value from the page as DevTools' Scope pane shows one: `key: preview`, a caret on what opens. A
 * branch the page cut short (`more`) is fetched when opened (`expand` by its path), then kept here.
 */

const KIND_CLASS: Partial<Record<LiveValue["t"], string>> = {
  string: "str",
  number: "num",
  bigint: "num",
  boolean: "kw",
  null: "kw",
  undefined: "kw",
  function: "fn",
  element: "el",
  dom: "el",
};

export function ValueText({ value }: { value: LiveValue }) {
  return <span className={`pv-live__v pv-live__v--${KIND_CLASS[value.t] ?? "obj"}`}>{preview(value)}</span>;
}

/** Where a value is: a section of the instance and the keys down to it (or, in the debugger, a variable). */
type RowPath = { section: string; keys: (string | number)[] };

interface RowProps {
  inst: number;
  path: RowPath;
  label: ReactNode;
  value: LiveValue;
  depth: number;
  /** Marks beside the key (changed in the last render, edited). */
  badges?: ReactNode;
  defaultOpen?: boolean;
  /** Fetches a `more` (the debugger: an object of the paused page by its ref); else the preview's `expand`. */
  load?: (value: LiveValue) => Promise<LiveValue | null>;
}

export function ValueRow({ inst, path, label, value: given, depth, badges, defaultOpen = false, load }: RowProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [loaded, setLoaded] = useState<{ from: LiveValue; value: LiveValue | null }>();
  const hasBridge = usePreviewDebug((s) => !!s.bridge);
  const [menu, setMenu] = useState<{ x: number; y: number }>();
  // a value fetched for a `more` stands until the page sends another for this place, which is fetched
  // again while the row is open (so an opened branch stays open and current)
  const value = loaded && loaded.from === given && loaded.value ? loaded.value : given;
  const kids = childrenOf(value);
  const opens = value.t === "more" || (kids !== undefined && (kids.length > 0 || hiddenCount(value) > 0));
  const pathKey = JSON.stringify(path);
  useEffect(() => {
    if (!open || given.t !== "more" || loaded?.from === given) return;
    const bridge = usePreviewDebug.getState().bridge;
    const fetchIt = load ? () => load(given) : bridge ? () => bridge.expand(inst, JSON.parse(pathKey) as LivePath) : undefined;
    if (!fetchIt) return;
    let alive = true;
    void fetchIt()
      .catch(() => null)
      .then((v) => alive && setLoaded({ from: given, value: v ?? null }));
    return () => {
      alive = false;
    };
  }, [open, given, loaded, inst, pathKey, load]);
  const loading = open && given.t === "more" && loaded?.from !== given && (!!load || hasBridge);
  const toggle = () => {
    if (opens) setOpen(!open);
  };
  const copy = (text: string) => void navigator.clipboard?.writeText(text).catch(() => undefined);
  const hidden = hiddenCount(value);
  return (
    <>
      <div
        className="pv-live__row"
        role="treeitem"
        aria-expanded={opens ? open : undefined}
        aria-level={depth + 1}
        tabIndex={-1}
        style={{ paddingLeft: 4 + depth * 12 }}
        onClick={toggle}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " " || (e.key === "ArrowRight" && !open) || (e.key === "ArrowLeft" && open)) {
            e.preventDefault();
            toggle();
          }
        }}
      >
        <span className="pv-live__caret" aria-hidden>
          {opens ? open ? <IconChevronDown size={11} /> : <IconChevronRight size={11} /> : null}
        </span>
        <span className="pv-live__k">{label}</span>
        <span className="pv-live__colon">:</span>
        {/* opened: the children say it, as DevTools keeps only the kind (`Array(3)`) */}
        {open && kids ? <span className="pv-live__v pv-live__v--obj">{preview(value, 0)}</span> : <ValueText value={value} />}
        {badges}
      </div>
      {/* beside the row, not in it: a pick in the menu mustn't bubble up as a click on the row */}
      {menu && (
      <ContextMenu
        at={menu}
        onClose={() => setMenu(undefined)}
        entries={[
          { type: "item", value: "copy", label: "Copy value", icon: <IconCopy size={14} />, onSelect: () => copy(copyText(value)) },
          { type: "item", value: "path", label: "Copy path", hint: pathText(path), onSelect: () => copy(pathText(path)) },
        ]}
      />
      )}
      {open && loading && (
        <div className="pv-live__row pv-live__row--note" style={{ paddingLeft: 20 + depth * 12 }}>
          Loading…
        </div>
      )}
      {open && loaded?.from === given && loaded.value === null && (
        <div className="pv-live__row pv-live__row--note" style={{ paddingLeft: 20 + depth * 12 }}>
          Gone from the page
        </div>
      )}
      {open &&
        kids?.map((k) => (
          <ValueRow key={String(k.key)} inst={inst} path={{ section: path.section, keys: [...path.keys, k.key] }} label={k.label} value={k.value} depth={depth + 1} load={load} />
        ))}
      {open && hidden > 0 && (
        <div className="pv-live__row pv-live__row--note" style={{ paddingLeft: 20 + depth * 12 }}>
          … {hidden} more not shown
        </div>
      )}
    </>
  );
}
