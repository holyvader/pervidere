import type { Tone } from "../../lib/pluginViews.ts";

/** Tones never use blue (blue is selection): design §8. */
export const TONE_COLOR: Record<Tone, string> = {
  default: "var(--chakra-colors-fg-muted)",
  muted: "var(--chakra-colors-fg-subtle)",
  success: "var(--chakra-colors-diff-added-fg)",
  warning: "var(--chakra-colors-diff-changed-fg)",
  danger: "var(--chakra-colors-diff-removed-fg)",
};
