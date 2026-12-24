import { ActionIconButton, Popover } from "@pervidere/design-system";
import { IconHide, IconPlus, IconTrash } from "@pervidere/design-system/icons";
import type { Snapshot } from "@pervidere/schema";
import { useEffect, useMemo, useRef, useState } from "react";
import { isLocaleParam, routeParamNames } from "../../lib/preview.ts";
import { copyText } from "../menus/elementMenu.tsx";
import { openMenu } from "../../lib/menuHost.ts";

/*
 * The live preview's hidden segments (route bar, right): route parameters a proxy or middleware fills
 * in that the URL doesn't show (`/something/test` served by `/[var1]/[lang]/test`), each with its value
 * when known. Declared ones are left out of every route that has them when matching the path on screen
 * (lib/preview.ts `resolveRoute`). Kept per project (`pervidere.hiddenParams:<rootDir>`, PreviewView).
 */

export function HiddenParams({
  snapshot,
  hidden,
  lang,
  onChange,
  open,
  focus,
  onOpenChange,
}: {
  snapshot: Snapshot;
  hidden: Record<string, string>;
  /** The page's `<html lang>`: a locale parameter's value when none is set. */
  lang?: string;
  onChange: (hidden: Record<string, string>) => void;
  open: boolean;
  /** The parameter to focus when it opens. */
  focus?: string;
  onOpenChange: (open: boolean) => void;
}) {
  const names = useMemo(() => routeParamNames(snapshot), [snapshot]);
  const declared = Object.keys(hidden);
  const [adding, setAdding] = useState("");
  const firstInput = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open || !focus) return;
    const t = setTimeout(() => body.current?.querySelector<HTMLInputElement>(`input[data-param="${CSS.escape(focus)}"]`)?.focus(), 30);
    return () => clearTimeout(t);
  }, [open, focus]);
  const add = () => {
    const n = adding.trim().replace(/^\[|\]$/g, "").replace(/^\$/, "");
    if (!n || n in hidden) return;
    onChange({ ...hidden, [n]: "" });
    setAdding("");
  };
  const remove = (n: string) => {
    const next = { ...hidden };
    delete next[n];
    onChange(next);
  };
  const count = declared.length;

  const trigger = (
    <button
      type="button"
      className="pv-crumbs__item pv-hidden__trigger"
      onContextMenu={(e) =>
        openMenu(e, [
          { type: "item", value: "edit", label: "Edit hidden segments", onSelect: () => onOpenChange(true) },
          { type: "item", value: "copy", label: "Copy them", disabled: !count, onSelect: () => copyText(declared.map((n) => `[${n}]${hidden[n] ? `=${hidden[n]}` : ""}`).join(" "), "the segments") },
          { type: "separator" },
          { type: "item", value: "clear", label: "Clear all", disabled: !count, onSelect: () => onChange({}) },
        ])
      }
      title="Route parameters a proxy or middleware fills in that the URL doesn't show (a locale…)">
      <IconHide size={12} aria-hidden />
      <span>Hidden segments{count ? ` · ${count}` : ""}</span>
    </button>
  );

  return (
    <Popover open={open} onOpenChange={onOpenChange} trigger={trigger} label="Hidden segments" placement="bottom-start" width="360px" initialFocusEl={focus ? undefined : firstInput}>
      <div className="pv-hidden" ref={body}>
        <div className="pv-hidden__title">Hidden segments</div>
        <p className="pv-hidden__hint">
          Route parameters a proxy or middleware fills in, so the URL doesn't show them: <code>/something/test</code> is served by <code>/[var1]/[lang]/test</code>. They're left out when matching the path. The value is optional.
        </p>
        {declared.length > 0 && (
          <ul className="pv-hidden__rows">
            {declared.map((n) => (
              <li
                key={n}
                onContextMenu={(e) =>
                  !(e.target as HTMLElement).closest("input") &&
                  openMenu(e, [
                    { type: "item", value: "copy", label: "Copy name", onSelect: () => copyText(n, "the name") },
                    { type: "item", value: "remove", label: "Stop treating it as hidden", onSelect: () => remove(n) },
                  ])
                }
              >
                <code className="pv-hidden__name">[{n}]</code>
                <input
                  className="pv-preview__path pv-hidden__value"
                  data-param={n}
                  aria-label={`${n}'s value`}
                  placeholder={lang && isLocaleParam(n) ? `${lang} (the page's language)` : "value (optional)"}
                  value={hidden[n] ?? ""}
                  onChange={(e) => onChange({ ...hidden, [n]: e.currentTarget.value })}
                />
                <ActionIconButton label={`Stop treating [${n}] as hidden`} icon={<IconTrash />} size="2xs" onClick={() => remove(n)} />
              </li>
            ))}
          </ul>
        )}
        <form
          className="pv-hidden__add"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <input
            ref={firstInput}
            className="pv-preview__path pv-hidden__value"
            aria-label="Parameter name"
            placeholder="parameter, e.g. lang"
            list="pv-hidden-names"
            value={adding}
            onChange={(e) => setAdding(e.currentTarget.value)}
          />
          <datalist id="pv-hidden-names">
            {names
              .filter((n) => !(n in hidden))
              .map((n) => (
                <option key={n} value={n} />
              ))}
          </datalist>
          <ActionIconButton label="Add hidden segment" icon={<IconPlus />} size="2xs" type="submit" disabled={!adding.trim()} />
        </form>
      </div>
    </Popover>
  );
}
