import { chakra, Flex, Text, type FlexProps } from "@chakra-ui/react";
import type { MouseEvent, ReactNode } from "react";
import { textPx } from "../textSize.ts";
import { tokenVar } from "../tokens.ts";
import { Tooltip } from "./Tooltip.tsx";

export interface ToggleItem {
  value: string;
  label: ReactNode;
  /** Colour token for the leading swatch. */
  color?: string;
  /** The swatch's shape (the second cue after colour): square (default), circle or diamond. */
  shape?: "square" | "circle" | "diamond";
  on: boolean;
}

/**
 * A row of on/off toggles (e.g. the relation filters on the canvas), each with a colour swatch:
 * on, a filled swatch on a raised chip (in a `vertical` list, just the filled swatch); off, a hollow square in quiet text.
 */
export function SegmentedToggles({
  items,
  onToggle,
  label,
  title,
  vertical,
}: {
  items: ToggleItem[];
  onToggle: (value: string) => void;
  label: string;
  title?: ReactNode;
  /** One toggle per line, without the frame (a list inside a popover). */
  vertical?: boolean;
}) {
  const frame = vertical ? { flexDirection: "column" as const, align: "stretch", p: "1.5" } : { align: "center", bg: "bg.subtle", borderWidth: "1px", borderColor: "card.border", rounded: "l3", p: "1" };
  return (
    <Flex role="group" aria-label={label} gap="0.5" fontSize="12px" {...frame}>
      {title && (
        <Text as="span" pl="1.5" pr="2" color="fg.subtle" fontWeight="medium" whiteSpace="nowrap">
          {title}
        </Text>
      )}
      {items.map((it) => (
        <chakra.button
          key={it.value}
          type="button"
          aria-pressed={it.on}
          onClick={() => onToggle(it.value)}
          display="inline-flex"
          alignItems="center"
          gap="1.5"
          h={vertical ? "7" : "6"}
          px="2"
          rounded="5px"
          whiteSpace="nowrap"
          cursor="pointer"
          color={it.on ? "fg" : "fg.subtle"}
          bg={it.on && !vertical ? "panel.bg" : "transparent"}
          boxShadow={it.on && !vertical ? "0 1px 2px rgb(0 0 0 / 0.22), 0 0 0 1px var(--chakra-colors-border-emphasized)" : undefined}
          _hover={{ color: "fg", bg: it.on && !vertical ? "panel.bg" : "bg.muted" }}
          _focusVisible={{ outline: "1.5px solid var(--chakra-colors-selection-solid)", outlineOffset: "0" }}
        >
          {it.color && <Swatch color={it.color} shape={it.shape} on={it.on} />}
          {it.label}
        </chakra.button>
      ))}
    </Flex>
  );
}

function Swatch({ color, shape = "square", on }: { color: string; shape?: ToggleItem["shape"]; on: boolean }) {
  if (!on) return <chakra.span w="2" h="2" rounded="2px" borderWidth="1.5px" borderColor="syntax.punct" flexShrink={0} />;
  return (
    <chakra.span
      w="2"
      h="2"
      flexShrink={0}
      rounded={shape === "circle" ? "full" : "2px"}
      transform={shape === "diamond" ? "rotate(45deg) scale(0.85)" : undefined}
      style={{ background: tokenVar(color) }}
    />
  );
}

export interface SegmentOption {
  value: string;
  label: ReactNode;
  /** Drawn before the label. */
  icon?: ReactNode;
  /** Shown but not pickable (say why in `title`). */
  disabled?: boolean;
  /** The segment's tooltip: plain text (the browser's), or `tooltip` for a rich one. */
  title?: string;
  tooltip?: ReactNode;
  /** A second state short of chosen (e.g. the view open beside): an outlined segment. */
  marked?: boolean;
}

/**
 * THE switch of the app: one choice of a few, side by side (a radio group drawn as a segmented
 * control): an inset well with two cut corners (shapes.css), the chosen segment raised in the same shape. Every mode switch uses it
 * (the views in each editor strip, the All changes dialog, diff Split / Inline, settings…), so a
 * switch never looks like a tab. `tone` colours the chosen segment with a colour token family
 * (`diff.changed` → its `fg` / `subtle`). `compact`: segments not chosen show only their icon (name
 * in the tooltip). `labelClassName` goes on every label (e.g. a class that hides it when narrow).
 * `look="line"`: flat on the bar it's in, as high as the bar, the chosen segment underlined on the
 * bar's own edge (the file views in the editor's path row; the bar stretches it).
 */
export function SegmentedControl({
  value,
  options,
  onValueChange,
  label,
  tone,
  compact,
  look = "well",
  labelClassName,
  className,
  onSegmentContextMenu,
}: {
  value: string;
  options: SegmentOption[];
  onValueChange: (value: string) => void;
  label: string;
  tone?: string;
  compact?: boolean;
  look?: "well" | "line";
  labelClassName?: string;
  className?: string;
  onSegmentContextMenu?: (value: string, e: MouseEvent) => void;
}) {
  const line = look === "line";
  const well = {
    alignSelf: "center",
    gap: "2px",
    p: "2px",
    h: textPx(28),
    css: { "--cut-round": "4px" },
    borderWidth: "1px",
    borderColor: tone ? "transparent" : "border",
    bg: tone ? `${tone}.subtle` : "bg.muted",
  };
  return (
    <Flex
      role="radiogroup"
      aria-label={label}
      className={[!line && "pv-cut", className].filter(Boolean).join(" ") || undefined}
      align="stretch"
      boxSizing="border-box"
      flexShrink={0}
      {...(line ? { alignSelf: "stretch", gap: "4px" } : well)}
    >
      {options.map((o) => {
        const on = o.value === value;
        // an icon alone (compact, or no label at all) sits in the middle: no empty label beside it
        const named = (!compact || on || !o.icon) && o.label !== "" && o.label != null;
        const button = (
          <chakra.button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={typeof o.label === "string" ? o.label : undefined}
            disabled={o.disabled}
            title={o.tooltip ? undefined : o.title}
            data-on={on || undefined}
            className={line ? undefined : "pv-cut pv-cut--sm"}
            onClick={() => onValueChange(o.value)}
            onContextMenu={onSegmentContextMenu ? (e) => onSegmentContextMenu(o.value, e) : undefined}
            display="inline-flex"
            alignItems="center"
            justifyContent="center"
            gap="6px"
            px={on && named ? "9px" : "7px"}
            lineHeight="1"
            fontSize={textPx(12)}
            fontWeight={on ? "semibold" : "medium"}
            whiteSpace="nowrap"
            cursor="pointer"
            color={on ? (tone && !line ? "bg" : "fg") : o.marked || line ? "fg.muted" : tone ? `${tone}.fg` : "fg.subtle"}
            bg={on && !line ? (tone ? `${tone}.fg` : "panel.bg") : "transparent"}
            boxShadow={
              line
                ? on
                  ? "inset 0 -2px 0 var(--chakra-colors-selection-solid)"
                  : o.marked
                    ? "inset 0 -2px 0 var(--chakra-colors-border-emphasized)"
                    : undefined
                : on && !tone
                ? "0 1px 2px rgb(0 0 0 / 0.22), 0 0 0 1px var(--chakra-colors-border-emphasized)"
                : o.marked
                  ? "inset 0 0 0 1px var(--chakra-colors-border-emphasized)"
                  : undefined
            }
            // hover eases; the switch itself is instant
            transition={on ? undefined : "background-color var(--pv-dur-hover, 100ms) ease, color var(--pv-dur-hover, 100ms) ease"}
            _hover={on || o.disabled ? undefined : { color: tone ? `${tone}.fg` : "fg", bg: line ? "bg.subtle" : tone ? "blackAlpha.200" : "bg.emphasized" }}
            _disabled={{ opacity: 0.4, cursor: "default" }}
            _focusVisible={{ outline: "1.5px solid var(--chakra-colors-selection-solid)", outlineOffset: line ? "-2px" : "1px" }}
            // the label's box trimmed to cap height and baseline, so the text sits in the optical middle
            css={{ "& svg": { flexShrink: 0 }, "& > span": { textBox: "trim-both cap alphabetic" } }}
          >
            {o.icon}
            {named && <span className={labelClassName}>{o.label}</span>}
          </chakra.button>
        );
        return o.tooltip ? (
          <Tooltip key={o.value} content={o.tooltip}>
            {button}
          </Tooltip>
        ) : (
          button
        );
      })}
    </Flex>
  );
}

/** Groups related toolbar controls (icon buttons side by side). */
export function ToolGroup({ children, ...rest }: FlexProps) {
  return (
    <Flex align="center" gap="0.5" {...rest}>
      {children}
    </Flex>
  );
}
