import type { MenuEntry } from "@rae/design-system";
import { IconArrowDown, IconArrowUp, IconChevronLeft, IconChevronRight, IconClose, IconCodeDiff, IconDiff, IconSplit, IconUndo } from "@rae/design-system/icons";
import { Fragment, type MouseEvent as ReactMouseEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  type BaseWhere,
  allChangesSinceBase,
  changedOrder,
  closeBaseCompare,
  diffInCode,
  fileDiffWithBase,
  goToChange,
  stepHunk,
  toggleBaseCompare,
  useBaseChange,
  useBaseCompare,
} from "../../lib/baseCompare.ts";
import { DELTA_GROUPS, type DeltaRow, type ElementDelta } from "../../lib/baseDelta.ts";
import type { DiffLine } from "../../lib/lineDiff.ts";
import { lexSource } from "../../lib/syntax.ts";
import { CHANGE_LETTER } from "../../lib/diff.ts";
import { keyHint } from "../../lib/keymap.ts";
import { useExplorer } from "../../store.ts";
import { I } from "../menus/elementMenu.tsx";
import { openMenu } from "../menus/menuHost.ts";
import { Section } from "../Section.tsx";
import { baseMenu, useBaseDelta } from "./baseMenu.tsx";
import "./baseCompare.css";

/*
 * Compare with master, in place (lib/baseCompare.ts): the letter every view puts on an element
 * changed since the base branch, and the comparison it opens: the diagram's popover, the render
 * tree's strip, the details' section. Colours: diff.added / diff.changed for the letters and rows,
 * diff.master for the base's chip (a theme key, "Base branch" in the themes editor).
 */


/**
 * M / A after an element's name: changed or added since the base. A click (or ⌥⇧D) opens the
 * comparison where it is; right-click falls through to the element's own menu (its Compare with ▸).
 */
export function BaseLetter({ id, where, variant = "inline", row }: { id: string; where: BaseWhere; variant?: "inline" | "row" | "card"; row?: string }) {
  const change = useBaseChange(id);
  const base = useBaseCompare((s) => s.base);
  const open = useBaseCompare((s) => s.open?.id === id && s.open.where === where && (!row || !s.open.row || s.open.row === row));
  if (!change || !base) return null;
  const label = `${change === "added" ? "Added" : "Changed"} since ${base}: compare (${keyHint("compareBase")})`;
  return (
    <button
      type="button"
      className={`rae-base-letter nodrag nopan rae-base-letter--${variant}`}
      data-change={change}
      aria-pressed={open}
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        toggleBaseCompare(id, where, { row, anchor: e.currentTarget });
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {CHANGE_LETTER[change]}
    </button>
  );
}

/** The base's chip: "vs master · 1a2b3c4". */
export function BaseChip({ short }: { short?: boolean }) {
  const base = useBaseCompare((s) => s.base);
  const sha = useBaseCompare((s) => s.sha);
  if (!base) return null;
  return (
    <span className="rae-base-chip" title={`Compared with ${base} where this branch left it (the merge-base ${sha?.slice(0, 7)}), uncommitted changes included`}>
      vs {base}
      {!short && sha && <code>{sha.slice(0, 7)}</code>}
    </span>
  );
}

/** "+3 −1": the element's lines added and removed since the base. */
export function DeltaStat({ delta }: { delta: ElementDelta }) {
  return (
    <span className="rae-base-stat" aria-label={`${delta.added} lines added, ${delta.removed} removed`}>
      <span data-sign="+">+{delta.added}</span> <span data-sign="-">−{delta.removed}</span>
    </span>
  );
}

const SIGN_WORD = { "+": "added", "-": "removed", "~": "changed" } as const;

/** One row of what changed: `+ compact?: boolean`, `~ formatTitle(…)` with what it was under it. */
function DeltaLine({ row, inline }: { row: DeltaRow; inline?: boolean }) {
  return (
    <div className="rae-base-row" data-sign={row.sign} title={`${row.group}: ${row.text} ${SIGN_WORD[row.sign]}${row.was ? ` (was ${row.was})` : ""}`}>
      <span className="rae-base-row__sign" aria-label={SIGN_WORD[row.sign]}>
        {row.sign === "-" ? "−" : row.sign}
      </span>
      <code className="rae-base-row__text">{row.text}</code>
      {row.was && (
        <span className={inline ? "rae-base-row__was rae-base-row__was--inline" : "rae-base-row__was"}>
          was <code>{row.was}</code>
        </span>
      )}
    </div>
  );
}

/** What changed, by kind (Props, Hooks, Renders, Calls); a body-only change says so. */
export function DeltaRows({ delta, inline }: { delta: ElementDelta; inline?: boolean }) {
  if (delta.change === "added" && !delta.rows.length) return <p className="rae-base-note">New since the base: {delta.added} lines.</p>;
  if (!delta.rows.length) return <p className="rae-base-note">Only its body changed: +{delta.added} −{delta.removed} lines (no props, hooks, renders or calls).</p>;
  return (
    <div className={inline ? "rae-base-rows rae-base-rows--inline" : "rae-base-rows"}>
      {DELTA_GROUPS.map((g) => {
        const rows = delta.rows.filter((r) => r.group === g);
        if (!rows.length) return null;
        return (
          <div key={g} className="rae-base-group">
            <span className="rae-base-group__name">{g}</span>
            <div className="rae-base-group__rows">
              {rows.map((r, i) => (
                <DeltaLine key={`${r.sign}${r.name}${i}`} row={r} inline={inline} />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

const menuFor = (id: string, where: BaseWhere, extra?: MenuEntry[]) => (e: ReactMouseEvent) => openMenu(e, () => baseMenu(id, where, extra), "Compare with master");

/** ‹ 2 / 5 ›: between the changed elements. */
function Stepper({ id }: { id: string }) {
  const order = changedOrder();
  if (order.length < 2) return null;
  return (
    <span className="rae-base-step">
      <button type="button" className="rae-base-icon" aria-label="Previous change (⇧F7)" title="Previous change (⇧F7)" onClick={() => goToChange(-1)}>
        <IconChevronLeft size={13} />
      </button>
      <span className="rae-base-step__at">
        {order.indexOf(id) + 1} / {order.length}
      </span>
      <button type="button" className="rae-base-icon" aria-label="Next change (F7)" title="Next change (F7)" onClick={() => goToChange(1)}>
        <IconChevronRight size={13} />
      </button>
    </span>
  );
}

/** The buttons under a comparison. */
function Actions({ id, where, close = true }: { id: string; where: BaseWhere; close?: boolean }) {
  return (
    <div className="rae-base-actions">
      {where !== "code" && (
        <button type="button" className="rae-base-btn" onClick={() => diffInCode(id)}>
          <IconCodeDiff size={12} /> Diff in Code
        </button>
      )}
      <button type="button" className="rae-base-btn" onClick={() => fileDiffWithBase(id)}>
        <IconSplit size={12} /> File diff
      </button>
      <button type="button" className="rae-base-btn" onClick={allChangesSinceBase}>
        <IconDiff size={12} /> All changes
      </button>
      <span className="rae-base-gap" />
      <Stepper id={id} />
      {close && (
        <button type="button" className="rae-base-icon" aria-label="Close (Esc)" title="Close (Esc)" onClick={closeBaseCompare}>
          <IconClose size={13} />
        </button>
      )}
    </div>
  );
}

/** Name, letter, "vs master", +a −d. */
function Head({ id, delta }: { id: string; delta: ElementDelta }) {
  const n = useExplorer((s) => s.snapshot?.nodes[id]);
  return (
    <div className="rae-base-head">
      <span className="rae-base-letter rae-base-letter--inline" data-change={delta.change} aria-hidden>
        {CHANGE_LETTER[delta.change]}
      </span>
      <b className="rae-base-head__name">{n?.kind === "component" ? `<${n.name} />` : (n?.name ?? id)}</b>
      <BaseChip />
      <span className="rae-base-gap" />
      <DeltaStat delta={delta} />
    </div>
  );
}

/** The diagram's comparison: a popover under the card, following it as the diagram moves. */
function DiagramPopover({ id, at }: { id: string; at?: { x: number; y: number } }) {
  const delta = useBaseDelta(id);
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(at);
  useLayoutEffect(() => {
    let frame = 0;
    const tick = () => {
      const el = document.querySelector(`.react-flow__node[data-id="${CSS.escape(id)}"]`);
      const r = el?.getBoundingClientRect();
      const w = box.current?.offsetWidth ?? 360;
      const h = box.current?.offsetHeight ?? 200;
      if (r && r.width) {
        // under the card, kept inside the window (above it when there's no room below)
        const x = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
        const below = r.bottom + 6;
        const y = below + h > window.innerHeight - 8 && r.top - h - 6 > 8 ? r.top - h - 6 : Math.min(below, window.innerHeight - h - 8);
        setPos((p) => (p && Math.abs(p.x - x) < 0.5 && Math.abs(p.y - y) < 0.5 ? p : { x, y }));
      }
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [id]);
  // a click outside (not on a letter, not in a menu) closes it
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const t = e.target as HTMLElement | null;
      if (!t || box.current?.contains(t) || t.closest(".rae-base-letter, [role=menu]")) return;
      closeBaseCompare();
    };
    window.addEventListener("pointerdown", down, true);
    return () => window.removeEventListener("pointerdown", down, true);
  }, []);
  if (!delta || !pos) return null;
  return (
    <div ref={box} className="rae-base-pop" role="dialog" aria-label="Compare with master" style={{ left: pos.x, top: pos.y }} onContextMenu={menuFor(id, "diagram")} data-menu>
      <Head id={id} delta={delta} />
      <DeltaRows delta={delta} />
      <Actions id={id} where="diagram" />
    </div>
  );
}

/** The render tree's comparison: a strip under the row (rows inline). */
export function BaseStrip({ id, indent = 0 }: { id: string; indent?: number }) {
  const delta = useBaseDelta(id);
  if (!delta) return null;
  return (
    <div className="rae-base-strip" role="group" aria-label="Compared with master" style={{ marginLeft: indent }} onContextMenu={menuFor(id, "tree")} onClick={(e) => e.stopPropagation()} data-menu tabIndex={-1}>
      <Head id={id} delta={delta} />
      <DeltaRows delta={delta} inline />
      <Actions id={id} where="tree" />
    </div>
  );
}

/** The details' section body: what changed since master, with the actions (no close: it's always there). */
export function BaseSectionBody({ id }: { id: string }) {
  const delta = useBaseDelta(id);
  if (!delta) return null;
  return (
    <div className="rae-base-section" onContextMenu={menuFor(id, "details")} data-menu tabIndex={-1}>
      <div className="rae-base-head">
        <BaseChip />
        <span className="rae-base-gap" />
        <DeltaStat delta={delta} />
      </div>
      <DeltaRows delta={delta} />
      <Actions id={id} where="details" close={false} />
    </div>
  );
}

/** The details' header: "M vs master", a click goes to the section (the panel's own Compare). */
export function BaseHeaderChip({ id }: { id: string }) {
  const change = useBaseChange(id);
  const base = useBaseCompare((s) => s.base);
  if (!change || !base) return null;
  return (
    <button
      type="button"
      className="rae-base-hchip"
      data-change={change}
      title={`${change === "added" ? "Added" : "Changed"} since ${base}: see what changed (${keyHint("compareBase")})`}
      onClick={() => useBaseCompare.setState({ open: { id, where: "details" } })}
      onContextMenu={menuFor(id, "details")}
      data-menu
    >
      <span className="rae-base-letter" data-change={change} aria-hidden>
        {CHANGE_LETTER[change]}
      </span>
      vs {base}
    </button>
  );
}

/** The details' "Changed since master" section, first under the header; scrolled to when asked for. */
export function BaseDetailsSection({ id }: { id: string }) {
  const change = useBaseChange(id);
  const base = useBaseCompare((s) => s.base);
  const asked = useBaseCompare((s) => s.open?.where === "details" && s.open.id === id);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (asked) ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [asked]);
  if (!change || !base) return null;
  return (
    <div ref={ref} className="rae-base-dsection" data-asked={asked || undefined}>
      <Section id="Changed since base" title={`Changed since ${base}`}>
        <BaseSectionBody id={id} />
      </Section>
    </div>
  );
}

/** The call tree's strip over its lines: what the diff marks, and Done. */
export function BaseCallsStrip({ id }: { id: string }) {
  const delta = useBaseDelta(id);
  if (!delta) return null;
  const calls = delta.rows.filter((r) => r.group === "Calls" || r.group === "Hooks");
  const count = (s: DeltaRow["sign"]) => calls.filter((r) => r.sign === s).length;
  const parts: ReactNode[] = [
    count("+") > 0 && <span key="+" data-sign="+">+{count("+")} new</span>,
    count("-") > 0 && <span key="-" data-sign="-">−{count("-")} gone</span>,
    count("~") > 0 && <span key="~" data-sign="~">~{count("~")} changed</span>,
  ].filter(Boolean);
  return (
    <div className="rae-base-callstrip" role="status" onContextMenu={menuFor(id, "calls")} data-menu tabIndex={-1}>
      <span className="rae-base-letter rae-base-letter--inline" data-change={delta.change} aria-hidden>
        {CHANGE_LETTER[delta.change]}
      </span>
      <BaseChip short />
      <span className="rae-base-callstrip__counts">
        {parts.length
          ? parts.map((p, i) => (
              <Fragment key={i}>
                {i > 0 && " · "}
                {p}
              </Fragment>
            ))
          : "no call changed"}
      </span>
      <span className="rae-base-gap" />
      <Stepper id={id} />
      <button type="button" className="rae-base-btn" onClick={() => diffInCode(id)}>
        <IconCodeDiff size={12} /> Diff in Code
      </button>
      <button type="button" className="rae-base-btn" onClick={closeBaseCompare}>
        Done
      </button>
    </div>
  );
}

function CodeText({ text }: { text: string }) {
  const toks = lexSource(text)[0] ?? [];
  return (
    <span className="rae-base-peek__text rae-code">
      {toks.map((t, j) => (
        <span key={j} className={`rae-tok--${t.k}`}>
          {t.t}
        </span>
      ))}
    </span>
  );
}

/**
 * Code: the base's lines under the change, removed (red) and as they are now (green); ↑ ↓ between
 * the element's changed runs, Revert to master puts the run back as it was (an edit: ⌘Z undoes it).
 */
export function BasePeek({ id, hunks, at, onRevert, width }: { id: string; hunks: DiffLine[][]; at: number; onRevert?: (hunk: DiffLine[]) => void; width?: number }) {
  const n = useExplorer((s) => s.snapshot?.nodes[id]);
  const hunk = hunks[at];
  if (!hunk) return null;
  const extra: MenuEntry[] = [
    ...(hunks.length > 1
      ? [
          { type: "item" as const, value: "base-down", label: "Next changed lines", icon: <IconArrowDown size={I} />, onSelect: () => stepHunk(1, hunks.length) },
          { type: "item" as const, value: "base-up", label: "Previous changed lines", icon: <IconArrowUp size={I} />, onSelect: () => stepHunk(-1, hunks.length) },
        ]
      : []),
    ...(onRevert ? [{ type: "item" as const, value: "base-revert", label: "Revert these lines to master", icon: <IconUndo size={I} />, onSelect: () => onRevert(hunk) }] : []),
  ];
  return (
    <div className="rae-base-peek" style={width ? { width } : undefined} onContextMenu={menuFor(id, "code", extra)} data-menu tabIndex={-1}>
      <div className="rae-base-peek__bar">
        <b>{n?.name ?? id}</b>
        <BaseChip />
        {hunks.length > 1 && (
          <span className="rae-base-step">
            <button type="button" className="rae-base-icon" aria-label="Previous changed lines" title="Previous changed lines" onClick={() => stepHunk(-1, hunks.length)}>
              <IconArrowUp size={13} />
            </button>
            <span className="rae-base-step__at">
              {at + 1} / {hunks.length}
            </span>
            <button type="button" className="rae-base-icon" aria-label="Next changed lines" title="Next changed lines" onClick={() => stepHunk(1, hunks.length)}>
              <IconArrowDown size={13} />
            </button>
          </span>
        )}
        <span className="rae-base-gap" />
        {onRevert && (
          <button type="button" className="rae-base-btn" onClick={() => onRevert(hunk)} title="Put these lines back as master has them (⌘Z undoes it)">
            <IconUndo size={12} /> Revert to master
          </button>
        )}
        <button type="button" className="rae-base-btn" onClick={() => fileDiffWithBase(id)}>
          <IconSplit size={12} /> File diff
        </button>
        <Stepper id={id} />
        <button type="button" className="rae-base-icon" aria-label="Close (Esc)" title="Close (Esc)" onClick={closeBaseCompare}>
          <IconClose size={13} />
        </button>
      </div>
      <div className="rae-base-peek__code">
        {hunk.map((l, i) => (
          <div key={i} className="rae-base-peek__line" data-sign={l.type === "add" ? "+" : l.type === "del" ? "-" : undefined}>
            <span className="rae-base-peek__no" aria-hidden>
              {l.type === "del" ? l.a : l.b}
            </span>
            <span className="rae-base-peek__sign" aria-label={l.type === "add" ? "added" : l.type === "del" ? "removed" : undefined}>
              {l.type === "add" ? "+" : l.type === "del" ? "−" : " "}
            </span>
            <CodeText text={l.text} />
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Mounted once (App.tsx): the diagram's popover, and the keys while a comparison is open (Esc
 * closes it, F7 / ⇧F7 go to the next / previous changed element).
 */
export function BaseCompareHost() {
  const open = useBaseCompare((s) => s.open);
  const viewMode = useExplorer((s) => s.viewMode);
  const diagram = useExplorer((s) => s.panels.diagram);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.key === "Escape" && !document.querySelector("[role=menu]")) {
        closeBaseCompare();
        e.preventDefault();
      } else if (e.key === "F7" && !e.altKey && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        goToChange(e.shiftKey ? -1 : 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  // the view changed under it: closed (Details' section stays, it's no popover)
  useEffect(() => {
    const o = useBaseCompare.getState().open;
    // (the diagram's popover stays while its panel is open; a tree's or Code's while the editor shows that view)
    if (o && o.where !== "details" && (o.where === "diagram" ? !diagram : o.where !== viewMode)) closeBaseCompare();
  }, [viewMode, diagram]);
  if (!open || open.where !== "diagram" || !diagram) return null;
  return <DiagramPopover key={open.id} id={open.id} at={open.at} />;
}
