import { Box, chakra, Flex, Input, type InputProps, Text } from "@chakra-ui/react";
import { ChevronDown, Minus, Plus } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";
import { forwardRef } from "react";
import { textPx } from "../textSize.ts";
import { Tooltip } from "./Tooltip.tsx";

export interface SettingLineProps {
  label: string;
  /** What it means: the tooltip on the label, so the line stays one line. */
  hint?: ReactNode;
  /** What is wrong with the value, under the line. */
  error?: ReactNode;
  /** The control: a plain `Select`, a `LineInput`, a `Stepper`, or what is said when there is nothing to set. */
  children: ReactNode;
}

/** One setting on one line: its name at the left, its value at the right, as text until you point at it. For a panel's settings; a form with room uses `FormField`. */
export function SettingLine({ label, hint, error, children }: SettingLineProps) {
  const name = (
    <Text as="span" color="fg.muted" whiteSpace="nowrap" flexShrink={0} cursor="default">
      {label}
    </Text>
  );
  return (
    <Box data-setting={label}>
      <Flex align="center" justify="space-between" gap="3" minH="var(--pv-row-h)" py="1px" css={{ "& select": { color: "inherit", textAlign: "end" } }}>
        {hint ? <Tooltip content={hint}>{name}</Tooltip> : name}
        <Flex minW="0" flex="0 1 auto" justify="flex-end" align="center" gap="1">
          {children}
        </Flex>
      </Flex>
      {error && (
        <Text fontSize="note" color="diff.removed.fg" pb="1">
          {error}
        </Text>
      )}
    </Box>
  );
}

/** A text field that looks like its text until you point at it or write in it. */
export const LineInput = forwardRef<HTMLInputElement, InputProps>(function LineInput(props, ref) {
  return <Input ref={ref} size="sm" h={textPx(28)} px="2" borderColor="transparent" bg="transparent" _hover={{ borderColor: "border" }} {...props} />;
});

export interface StepperProps {
  /** What is counted: names the control and its buttons ("Fewer rounds"). */
  label: string;
  unit: string;
  /** Undefined: no limit, before the first number. */
  value: number | undefined;
  min?: number;
  max: number;
  /** What stands there with no number; without it there always is one. */
  none?: string;
  onValueChange: (value: number | undefined) => void;
}

/** A small number with − and +; ↑ and ↓ change it too. */
export function Stepper({ label, unit, value, min = 1, max, none, onValueChange }: StepperProps) {
  const less = value === undefined ? undefined : value > min ? value - 1 : none === undefined ? value : undefined;
  const more = value === undefined ? min : Math.min(max, value + 1);
  const button = (name: string, to: number | undefined, icon: ReactNode) => (
    <chakra.button type="button" tabIndex={-1} aria-label={`${name} ${unit}`} disabled={to === value} w={textPx(26)} h={textPx(26)} display="inline-flex" alignItems="center" justifyContent="center" rounded="l2" color="fg.muted" cursor="pointer" _hover={{ bg: "bg.muted", color: "fg" }} _disabled={{ opacity: 0.4, cursor: "default" }} onClick={() => onValueChange(to)}>
      {icon}
    </chakra.button>
  );
  return (
    <Flex align="center" flexShrink={0}>
      {button("Fewer", less, <Minus size={13} />)}
      <chakra.span
        role="spinbutton"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        {...(value === undefined ? {} : { "aria-valuenow": value })}
        aria-valuetext={value === undefined ? none : String(value)}
        minW={textPx(24)}
        textAlign="center"
        rounded="l2"
        whiteSpace="nowrap"
        _focusVisible={{ outline: "1.5px solid var(--chakra-colors-selection-solid)" }}
        onKeyDown={(e) => {
          const to = e.key === "ArrowUp" ? more : e.key === "ArrowDown" ? less : null;
          if (to === null) return;
          e.preventDefault();
          e.stopPropagation();
          if (to !== value) onValueChange(to);
        }}
      >
        {value ?? none}
      </chakra.span>
      {button("More", more, <Plus size={13} />)}
    </Flex>
  );
}

export interface SplitButtonProps {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  title?: string;
  /** Names the arrow: "More ways to run". */
  moreLabel: string;
  /** Opens the menu under the whole button. */
  onMore: (button: HTMLElement) => void;
  onContextMenu?: (e: MouseEvent) => void;
}

/** The main button of a bar with its other ways under an arrow. */
export function SplitButton({ children, onClick, disabled, title, moreLabel, onMore, onContextMenu }: SplitButtonProps) {
  const part = { type: "button", disabled, display: "inline-flex", alignItems: "center", gap: "1.5", h: "full", cursor: "pointer", _hover: { bg: "blackAlpha.200" }, _disabled: { cursor: "default" }, _focusVisible: { outline: "1.5px solid currentColor", outlineOffset: "-3px" } } as const;
  return (
    <Flex className="pv-cut pv-cut--sm" display="inline-flex" flexShrink={0} align="center" h={textPx(28)} overflow="hidden" bg="accent.solid" color="accent.contrast" fontSize="note" fontWeight="semibold" whiteSpace="nowrap" opacity={disabled ? 0.5 : undefined} title={title} onContextMenu={onContextMenu}>
      <chakra.button {...part} px="3" onClick={onClick}>
        {children}
      </chakra.button>
      <chakra.button {...part} px="1.5" borderLeftWidth="1px" borderColor="blackAlpha.400" aria-haspopup="menu" aria-label={moreLabel} onClick={(e) => onMore(e.currentTarget.parentElement!)}>
        <ChevronDown size={13} />
      </chakra.button>
    </Flex>
  );
}
