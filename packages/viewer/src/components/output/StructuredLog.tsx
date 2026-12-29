import type { MenuEntry } from "@pervidere/design-system";
import { IconSearch } from "@pervidere/design-system/icons";
import { type ReactNode, useDeferredValue, useLayoutEffect, useMemo, useRef, useState } from "react";
import { eventKeys, filterEvents, type LogEvent, type LogKindFilter, logCounts, parseLog, signature } from "../../lib/logParse.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { copyText, groups } from "../menus/menuParts.ts";
import { selectedTextAt } from "../menus/textMenu.tsx";
import { isClearKey, runLogMenu } from "../scripts/runLogMenu.tsx";
import { LogEventRow } from "./LogEvents.tsx";
import { logEventMenu } from "./logMenu.tsx";
import "./output.css";

/** Events drawn at most (the latest); Raw shows all the output kept. */
const SHOWN_MAX = 1500;

export interface OutputView {
  query: string;
  kind: LogKindFilter;
  group: boolean;
  /** Signatures of events hidden by Hide lines like this. */
  hidden: ReadonlySet<string>;
}

/** The run's own screen, when it has one: shown or not, and whether the script waits there for an answer. */
export interface OutputScreen {
  on: boolean;
  asks: boolean;
  set: (on: boolean) => void;
}

/** The Scripts output's toolbar: filter box, kind chips with counts, Group repeats, Raw, Terminal (the run's own screen, where none of the others apply). */
export function OutputToolbar({ log, view, onView, raw, onRaw, screen }: { log: string; view: OutputView; onView: (v: Partial<OutputView>) => void; raw: boolean; onRaw: (raw: boolean) => void; screen?: OutputScreen }) {
  const deferred = useDeferredValue(log);
  const counts = useMemo(() => logCounts(parseLog(deferred, { group: false })), [deferred]);
  const chip = (kind: LogKindFilter, label: string, n: number, cls = "") => (
    <button type="button" className={`pv-logbar__chip ${cls}`} aria-pressed={view.kind === kind} data-some={n > 0 || undefined} onClick={() => onView({ kind: view.kind === kind ? "all" : kind })}>
      {label} {n}
    </button>
  );
  const terminal = screen && (
    <label className="pv-logbar__toggle" title="The script's own screen: what you type there goes to the script">
      <input type="checkbox" checked={screen.on} onChange={(e) => screen.set(e.target.checked)} /> Terminal
    </label>
  );
  if (screen?.on)
    return (
      <div className="pv-logbar" role="toolbar" aria-label="Output">
        <span className={screen.asks ? "pv-logbar__asks" : "pv-logbar__hidden"} role="status">
          {screen.asks ? "Waiting for your answer: type it here" : "What you type here goes to the script"}
        </span>
        <span className="pv-logbar__spacer" />
        {terminal}
      </div>
    );
  return (
    <div className="pv-logbar" role="toolbar" aria-label="Output filters">
      {screen?.asks && (
        <button type="button" className="pv-logbar__chip pv-logbar__answer" onClick={() => screen.set(true)}>
          Waiting for your answer
        </button>
      )}
      <label className="pv-logbar__search">
        <IconSearch size={12} />
        <input aria-label="Filter output" placeholder="Filter · tenant:shop-pl · status:5xx · -word" value={view.query} disabled={raw} onChange={(e) => onView({ query: e.target.value })} />
      </label>
      {!raw && (
        <>
          {chip("errors", "Errors", counts.errors, "pv-logbar__chip--error")}
          {chip("warnings", "Warnings", counts.warnings)}
          {chip("requests", "Requests", counts.requests)}
          {counts.browser > 0 && chip("browser", "Browser", counts.browser)}
          {view.hidden.size > 0 && (
            <button type="button" className="pv-logbar__chip" onClick={() => onView({ hidden: new Set() })} title="Show the lines hidden with Hide lines like this">
              {view.hidden.size} hidden · show
            </button>
          )}
        </>
      )}
      <span className="pv-logbar__spacer" />
      {!raw && (
        <label className="pv-logbar__toggle">
          <input type="checkbox" checked={view.group} onChange={(e) => onView({ group: e.target.checked })} /> Group repeats
        </label>
      )}
      <label className="pv-logbar__toggle" title="The output exactly as printed">
        <input type="checkbox" checked={raw} onChange={(e) => onRaw(e.target.checked)} /> Raw
      </label>
      {terminal}
    </div>
  );
}

/**
 * A run's output as events (design A): rows that open in place, links that open in Code, follows
 * the end unless scrolled up. Right-click: the event's menu (a link's Open at line first), else
 * Copy all · Select all · Clear output.
 */
export function StructuredLog({
  log,
  view,
  onView,
  root,
  resetKey,
  empty,
  label,
  onLink,
  onClear,
  onShowRaw,
}: {
  log: string;
  view: OutputView;
  onView: (v: Partial<OutputView>) => void;
  root?: string;
  resetKey?: string;
  empty?: ReactNode;
  label?: string;
  onLink?: (file: string, line: number, col?: number) => void;
  onClear?: () => void;
  onShowRaw?: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const deferred = useDeferredValue(log);
  const events = useMemo(() => parseLog(deferred, { group: view.group }), [deferred, view.group]);
  const shown = useMemo(() => filterEvents(events, view.query, view.kind, view.hidden), [events, view.query, view.kind, view.hidden]);
  const keys = useMemo(() => eventKeys(shown), [shown]);
  const [open, setOpen] = useState<{ reset?: string; keys: ReadonlySet<string> }>({ keys: new Set() });
  const openKeys = open.reset === resetKey ? open.keys : new Set<string>();
  const toggle = (k: string) =>
    setOpen(() => {
      const next = new Set(openKeys);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      return { reset: resetKey, keys: next };
    });
  useLayoutEffect(() => {
    const el = box.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [shown, resetKey]);
  const from = Math.max(0, shown.length - SHOWN_MAX);
  const byKey = new Map(keys.map((k, i) => [k, shown[i]!] as const));

  const selectAll = () => {
    const el = box.current;
    if (!el) return;
    const range = document.createRange();
    range.selectNodeContents(el);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  };
  const linkAt = (target: EventTarget) => {
    const link = (target as HTMLElement).closest<HTMLElement>("[data-log-file]");
    return link ? { file: link.dataset.logFile!, line: Number(link.dataset.logLine), ...(link.dataset.logCol ? { col: Number(link.dataset.logCol) } : {}) } : undefined;
  };
  const menu = (e: React.MouseEvent) => {
    const t = e.target as HTMLElement;
    const at = linkAt(t);
    const row = t.closest<HTMLElement>("[data-log-event]");
    const ev: LogEvent | undefined = row ? byKey.get(row.dataset.logEvent!) : undefined;
    const fieldEl = t.closest<HTMLElement>("[data-log-field]");
    const selection = selectedTextAt(e.target);
    openMenu(e, (): MenuEntry[] => {
      const linkItems: MenuEntry[] =
        at && onLink
          ? [
              { type: "item", value: "open-at", label: "Open at line", onSelect: () => onLink(at.file, at.line, at.col) },
              { type: "item", value: "copy-line", label: "Copy path:line", onSelect: () => copyText(`${at.file}:${at.line}`, "path and line") },
            ]
          : [];
      if (!ev) return groups(linkItems, runLogMenu({ selection, log, selectAll, onClear }));
      const k = row!.dataset.logEvent!;
      return groups(
        linkItems,
        logEventMenu(ev, {
          ...(onLink ? { open: onLink } : {}),
          toggle: () => toggle(k),
          expanded: openKeys.has(k),
          filterBy: (term) => onView({ query: view.query.trim() ? `${view.query.trim()} ${term}` : term }),
          hideLike: () => onView({ hidden: new Set([...view.hidden, signature(ev)]) }),
          ...(onShowRaw ? { showRaw: onShowRaw } : {}),
          ...(onClear ? { clear: onClear } : {}),
          ...(fieldEl ? { field: [fieldEl.dataset.logField!, fieldEl.dataset.logValue!] as [string, string] } : {}),
          selection,
        }),
      );
    });
  };
  return (
    <div
      ref={box}
      className="pv-log"
      role="log"
      aria-label={label}
      tabIndex={-1}
      data-menu=""
      onContextMenu={menu}
      onScroll={(e) => {
        const el = e.currentTarget;
        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
      onKeyDown={(e) => {
        if (onClear && isClearKey(e)) {
          e.preventDefault();
          e.stopPropagation();
          onClear();
        }
      }}
      onClick={(e) => {
        const at = linkAt(e.target);
        if (at && onLink && !window.getSelection()?.toString()) onLink(at.file, at.line, at.col);
      }}
    >
      {!log ? (
        <div className="pv-log__empty">{empty}</div>
      ) : shown.length === 0 ? (
        <div className="pv-log__empty">Nothing matches the filter.</div>
      ) : (
        <>
          {from > 0 && <div className="pv-log__more">{from} earlier events not shown (Raw shows the whole output)</div>}
          {shown.slice(from).map((ev, i) => {
            const k = keys[from + i]!;
            return <LogEventRow key={k} e={ev} ekey={k} open={openKeys.has(k)} onToggle={() => toggle(k)} root={root} group={view.group} />;
          })}
        </>
      )}
    </div>
  );
}
