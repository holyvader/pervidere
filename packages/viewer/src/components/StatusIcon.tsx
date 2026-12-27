import { ActionIconButton } from "@pervidere/design-system";
import type { ReactNode } from "react";

/** The height of a button, chip or field in the status bar. */
export const STATUS_CONTROL = "20px";

/** An icon button in the status bar (20px). */
export function StatusIcon({ pressed, ...props }: { label: string; icon: ReactNode; onClick?: () => void; disabled?: boolean; pressed?: boolean }) {
  return (
    <ActionIconButton
      size="2xs"
      w={STATUS_CONTROL}
      h={STATUS_CONTROL}
      minW={STATUS_CONTROL}
      color="kind.module.fg"
      bg={pressed ? "bg.muted" : undefined}
      aria-pressed={pressed}
      css={{ "& svg": { width: "14px", height: "14px" } }}
      {...props}
    />
  );
}
