import { Check, ListFilter, Search, X } from "lucide-react";
import { type ComponentProps, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref, useRef, useState } from "react";
import { tokenVar } from "../tokens.ts";
import { Popover } from "./Popover.tsx";
import "./filterRow.css";

/**
 * THE filter row of the app (Bart, 2026-12-30): one row under a panel's bar, as high as the bar, the
 * same everywhere, and never a second line. It holds a `FilterField`; a wide view may show the
 * filters that are on beside it.
 */
export function FilterRow({ className, ...rest }: ComponentProps<"div">) {
  return <div className={["pv-filterrow", className].filter(Boolean).join(" ")} {...rest} />;
}

/** A filter that is on, as the Filter button names it. */
export interface ActiveFilter {
  label: string;
  /** Colour token of its name (`tests.failed.fg`). */
  color?: string;
}

export const filterWord = (active: readonly ActiveFilter[], countOnly?: boolean) => (!active.length ? "Filter" : active.length === 1 && !countOnly ? active[0]!.label : `${active.length} ${active.length === 1 ? "filter" : "filters"}`);

export interface FilterButtonProps {
  /** What it opens (`FilterChoices`, fields…). `close` puts it away. */
  menu: (close: () => void) => ReactNode;
  menuWidth?: string;
  /** The filters that are on: one is named on the button, more are counted. */
  active?: readonly ActiveFilter[];
  /** Count them even when it's one (they are named beside the field). */
  countOnly?: boolean;
  onClearFilters?: () => void;
}

/** The Filter button: its menu, what is on, and a ✕ that puts it all off. In a `FilterField`, or alone in a row with no text to search. */
export function FilterButton({ menu, menuWidth = "240px", active = [], countOnly, onClearFilters }: FilterButtonProps) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLSpanElement>(null);
  // inside a dialog its menu is drawn in the dialog, or the dialog's focus trap shuts it out
  const dialog = useRef<HTMLElement | null>(null);
  const change = (o: boolean) => {
    if (o) dialog.current = button.current?.closest<HTMLElement>('[role="dialog"]') ?? null;
    setOpen(o);
  };
  const names = active.map((a) => a.label).join(", ");
  const color = active.length === 1 && !countOnly ? active[0]!.color : undefined;
  return (
    <span ref={button} className="pv-filterbtn" data-on={active.length > 0 || undefined}>
      <Popover
        open={open}
        onOpenChange={change}
        label="Filter"
        placement="bottom-end"
        gutter={6}
        width={menuWidth}
        container={dialog}
        trigger={
          <button type="button" className="pv-filterbtn__open" data-filter-button="" title={active.length ? `Showing only: ${names}` : "Filter"} aria-label={active.length ? `Filter: ${names}` : "Filter"}>
            {!active.length && <ListFilter size={13} aria-hidden />}
            <span style={color ? { color: tokenVar(color) } : undefined}>{filterWord(active, countOnly)}</span>
          </button>
        }
      >
        {/* Escape only shuts the menu: the panel it belongs to doesn't hear it */}
        <div className="pv-filtermenu" onKeyDown={(e) => e.key === "Escape" && e.stopPropagation()}>
          {menu(() => setOpen(false))}
        </div>
      </Popover>
      {active.length > 0 && onClearFilters && (
        <button type="button" className="pv-filterbtn__clear" aria-label={active.length > 1 || countOnly ? "Clear all filters" : `Stop showing only ${active[0]!.label}`} title="Clear" onClick={onClearFilters}>
          <X size={12} />
        </button>
      )}
    </span>
  );
}

export interface FilterFieldProps extends Partial<FilterButtonProps> {
  value: string;
  onValueChange: (value: string) => void;
  placeholder: string;
  /** Accessible name of the text field. */
  label: string;
  inputRef?: Ref<HTMLInputElement>;
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement>) => void;
  /** More of the input's own attributes. */
  input?: Omit<ComponentProps<"input">, "value" | "onChange" | "ref" | "placeholder">;
  /** Between the text and the Filter button: a count, the search's Aa / ab / .* . */
  extra?: ReactNode;
  /** No ✕ for the text (the field has no room, or Escape does it). */
  noClear?: boolean;
  className?: string;
}

/** A search field with the Filter button inside it, at its right end (with a `menu`). */
export function FilterField({ value, onValueChange, placeholder, label, inputRef, onKeyDown, input, extra, noClear, className, menu, ...button }: FilterFieldProps) {
  const field = useRef<HTMLDivElement>(null);
  const focus = () => field.current?.querySelector("input")?.focus();
  return (
    <div ref={field} className={["pv-filterfield", className].filter(Boolean).join(" ")} onClick={(e) => e.target === e.currentTarget && focus()}>
      <Search size={14} aria-hidden />
      <input {...input} ref={inputRef} value={value} placeholder={placeholder} aria-label={label} onChange={(e) => onValueChange(e.target.value)} onKeyDown={onKeyDown} />
      {extra}
      {value && !noClear && (
        <button type="button" className="pv-filterfield__clear" aria-label="Clear the text" title="Clear the text" onClick={() => (onValueChange(""), focus())}>
          <X size={13} />
        </button>
      )}
      {menu && <FilterButton menu={menu} {...button} />}
    </div>
  );
}

export interface FilterChoice {
  value: string;
  label: string;
  on: boolean;
  count?: number;
  /** Colour token of its name. */
  color?: string;
  icon?: ReactNode;
  title?: string;
  /** `data-*` attributes and a right-click of its own. */
  attrs?: Record<`data-${string}`, string | undefined>;
  onContextMenu?: (e: MouseEvent<HTMLButtonElement>) => void;
}

/** A list of choices in the Filter menu: one of them, or with `several` any number. ↑ ↓ move. */
export function FilterChoices({ title, label, choices, several, onPick }: { title?: string; label: string; choices: readonly FilterChoice[]; several?: boolean; onPick: (value: string, e: MouseEvent) => void }) {
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const all = [...(e.currentTarget.closest(".pv-filtermenu") ?? e.currentTarget).querySelectorAll<HTMLElement>(".pv-filterchoice")];
    const at = all.indexOf(document.activeElement as HTMLElement);
    e.preventDefault();
    all[Math.max(0, Math.min(all.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)))]?.focus();
  };
  return (
    <div role={several ? "group" : "radiogroup"} aria-label={label} onKeyDown={move}>
      {title && <div className="pv-filtermenu__title">{title}</div>}
      {choices.map((c) => (
        <button key={c.value} type="button" className="pv-filterchoice" title={c.title} {...(several ? { "aria-pressed": c.on } : { role: "radio", "aria-checked": c.on })} data-value={c.value} data-menu={c.onContextMenu ? "" : undefined} {...c.attrs} onClick={(e) => onPick(c.value, e)} onContextMenu={c.onContextMenu}>
          {several && <span className="pv-filterchoice__tick">{c.on && <Check size={13} aria-hidden />}</span>}
          {c.icon}
          <span className="pv-filterchoice__label" style={c.color ? { color: tokenVar(c.color) } : undefined}>
            {c.label}
          </span>
          {c.count !== undefined && <span className="pv-filterchoice__n">{c.count}</span>}
        </button>
      ))}
    </div>
  );
}
