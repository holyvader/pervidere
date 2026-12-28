import { ActionIconButton } from "@pervidere/design-system";
import { IconChevronDown, IconChevronUp, IconClose } from "@pervidere/design-system/icons";
import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import "./findBar.css";

/**
 * The find bar (⌘F): a field, "3 of 12", previous / next and close, in its area's top-right corner.
 * Enter: the next match, ⇧Enter: the previous, Esc: close. What's searched is the owner's.
 */
export function FindBar({
  query,
  onQuery,
  count,
  at,
  onStep,
  onClose,
  placeholder,
  inputRef,
  place,
}: {
  query: string;
  onQuery: (q: string) => void;
  count: number;
  /** The current match (0-based), if any. */
  at?: number;
  onStep: (by: 1 | -1) => void;
  onClose: () => void;
  placeholder: string;
  inputRef: RefObject<HTMLInputElement | null>;
  /** "code": under the code diff dialog's navigation row, not over it. */
  place?: "code";
}) {
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [inputRef]);
  // Esc in the field closes the bar, not the dialog around it: a dialog hears Esc on the document's
  // capture phase, before the field does, so it's stopped earlier, on the window's
  const close = useRef(onClose);
  useLayoutEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.target !== inputRef.current) return;
      e.preventDefault();
      e.stopPropagation();
      close.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [inputRef]);
  return (
    <div className="pv-find" data-place={place} role="search">
      <input
        ref={inputRef}
        className="pv-find__input"
        value={query}
        placeholder={placeholder}
        aria-label={placeholder}
        spellCheck={false}
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onStep(e.shiftKey ? -1 : 1);
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }
        }}
      />
      <span className="pv-find__count" aria-live="polite">
        {query ? (count ? `${(at ?? 0) + 1} of ${count}` : "No matches") : ""}
      </span>
      <ActionIconButton label="Previous match (⇧ Enter)" icon={<IconChevronUp />} size="2xs" disabled={!count} onClick={() => onStep(-1)} />
      <ActionIconButton label="Next match (Enter)" icon={<IconChevronDown />} size="2xs" disabled={!count} onClick={() => onStep(1)} />
      <ActionIconButton label="Close (Esc)" icon={<IconClose />} size="2xs" onClick={onClose} />
    </div>
  );
}
