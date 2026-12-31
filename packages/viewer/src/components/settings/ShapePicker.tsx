import { DEFAULT_SHAPE, Text, THEME_SHAPES, type ThemeShape } from "@pervidere/design-system";
import type { KeyboardEvent } from "react";
import { openMenu } from "../../lib/menuHost.ts";
import { SHAPE_LABEL, shapeMenu } from "./themeMenus.tsx";

/** The selected tab's outline and its top line in each shape, on a 96 × 30 strip. */
const TAB: Record<ThemeShape, { body: string; line: string }> = {
  simple: { body: "M12 3H72V30H12Z", line: "M12 4H72" },
  round: { body: "M12 30V9A6 6 0 0 1 18 3H66A6 6 0 0 1 72 9V30Z", line: "M13 9A5 5 0 0 1 18 4H66A5 5 0 0 1 71 9" },
  cut: { body: "M12 3H58L72 11V30H12Z", line: "M12 4.5H58" },
};

/** The theme's shape (AppTheme.shape): one of three, each drawn as the selected tab it gives. */
export function ShapePicker({ value = DEFAULT_SHAPE, onValueChange }: { value?: ThemeShape; onValueChange: (shape: ThemeShape) => void }) {
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const at = (THEME_SHAPES.indexOf(value) + step + THEME_SHAPES.length) % THEME_SHAPES.length;
    onValueChange(THEME_SHAPES[at]!);
    e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[at]?.focus();
  };
  return (
    <div onContextMenu={(e) => openMenu(e, () => shapeMenu(value, onValueChange), "Shape")}>
      <Text>Shape</Text>
      <div className="pv-shapepick" role="radiogroup" aria-label="Shape" onKeyDown={onKeyDown}>
        {THEME_SHAPES.map((s) => (
          <button key={s} type="button" role="radio" aria-checked={s === value} tabIndex={s === value ? 0 : -1} className="pv-shapepick__one" data-menu="" onClick={() => onValueChange(s)}>
            <svg viewBox="0 0 96 30" preserveAspectRatio="xMidYMax meet" aria-hidden fill="none">
              <path d={TAB[s].body} fill="var(--chakra-colors-panel-bg)" />
              <path d={TAB[s].line} stroke="var(--chakra-colors-edge-top)" strokeWidth={s === "cut" ? 3 : 2} />
              {s === "cut" && <path d="M58 4.5L72 12.5" stroke="var(--chakra-colors-edge-cut)" strokeWidth={3} />}
            </svg>
            <span>{SHAPE_LABEL[s]}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
