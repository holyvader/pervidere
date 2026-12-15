import type { Tone } from "../../lib/pluginViews.ts";

/**
 * Tones never use blue (blue is selection): design §8. A theme can recolour them (its issue
 * colours write `--chakra-colors-issue-*`); without one the defaults below apply.
 */
export const TONE_COLOR: Record<Tone, string> = {
  default: "var(--chakra-colors-issue-todo-fg, var(--chakra-colors-fg-muted))",
  muted: "var(--chakra-colors-fg-subtle)",
  success: "var(--chakra-colors-issue-done-fg, var(--chakra-colors-diff-added-fg))",
  warning: "var(--chakra-colors-issue-active-fg, var(--chakra-colors-diff-changed-fg))",
  danger: "var(--chakra-colors-issue-urgent-fg, var(--chakra-colors-diff-removed-fg))",
};

/** The status badge's colour (a theme's `issueStatus`, else the neutral chip's). */
export const STATUS_CHIP_COLOR = "var(--chakra-colors-issue-status, var(--chakra-colors-kind-module-solid))";
