import { NativeSelect } from "@chakra-ui/react";

export interface SelectOption {
  value: string;
  label: string;
  /** Options with the same group are listed together under it, groups in order of first appearance. */
  group?: string;
  /** SearchSelect: the first line in the list, in parts (`dim` quiet, `strong` bold); `label` otherwise. */
  parts?: { text: string; tone?: "dim" | "strong" }[];
  /** SearchSelect: a second, quieter line under it (also searched)… */
  detail?: string;
  /** …led by this, a little heavier (an author's name). */
  detailLead?: string;
  /** SearchSelect: small solid pills at the row's end (`bg`: a colour token, e.g. `diff.added.solid`), e.g. what changed inside. */
  badges?: { text: string; bg: string; title?: string }[];
  /** Listed but can't be picked. */
  disabled?: boolean;
}

export interface SelectProps {
  value: string;
  onValueChange: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  size?: "xs" | "sm" | "md";
  width?: string;
  /** Only as wide as what's picked, and narrower (…) when its place is. */
  fit?: boolean;
  /** Accessible name (when no visible label is tied to it). */
  label?: string;
  disabled?: boolean;
  /** `plain`: no box, for a quiet row of options (the Claude panel's under the message box). */
  variant?: "outline" | "plain";
  /** Its place has a right-click menu: ⇧F10 opens it from here (`data-menu`). */
  menu?: boolean;
}

export function Select({ value, onValueChange, options, placeholder, size = "sm", width, fit, label, disabled, variant, menu }: SelectProps) {
  return (
    <NativeSelect.Root size={size} variant={variant} width={fit ? "fit-content" : width} maxW={fit ? "full" : undefined} disabled={disabled}>
      <NativeSelect.Field data-menu={menu ? "" : undefined} {...(fit ? { css: { fieldSizing: "content" }, minW: "0", textOverflow: "ellipsis" } : {})} {...(variant === "plain" ? { color: "fg.muted", rounded: "l3", cursor: "pointer", _hover: { bg: "bg.muted" } } : {})} value={value} placeholder={placeholder} aria-label={label} onChange={(e) => onValueChange(e.currentTarget.value)}>
        {groupsOf(options).map(([group, items]) => {
          const rows = items.map((o) => (
            <option key={o.value} value={o.value} disabled={o.disabled}>
              {o.label}
            </option>
          ));
          return group === undefined ? rows : (
            <optgroup key={group} label={group}>
              {rows}
            </optgroup>
          );
        })}
      </NativeSelect.Field>
      <NativeSelect.Indicator />
    </NativeSelect.Root>
  );
}

function groupsOf(options: SelectOption[]): [string | undefined, SelectOption[]][] {
  const groups = new Map<string | undefined, SelectOption[]>();
  for (const o of options) groups.set(o.group, [...(groups.get(o.group) ?? []), o]);
  return [...groups];
}
