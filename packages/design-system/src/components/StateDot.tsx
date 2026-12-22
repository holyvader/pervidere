import { Box, Spinner } from "@chakra-ui/react";

/** A Claude thread's (or a project's) state, as the dot shows it. */
export type DotState = "idle" | "working" | "needs-input" | "done" | "failed" | "lost" | "script";

const COLOR: Record<DotState, string> = {
  idle: "fg.subtle",
  working: "accent.solid",
  "needs-input": "diff.changed.solid",
  done: "diff.added.solid",
  failed: "diff.removed.solid",
  lost: "fg.disabled",
  script: "diff.added.solid",
};

export interface StateDotProps {
  state: DotState;
  /** A done thread already looked at: a ring. */
  seen?: boolean;
  size?: 6 | 8;
  /** Working shows the spinner (the status bar's one animated thing). */
  spin?: boolean;
}

/** One small dot per state (always aria-hidden: its owner says the state in words). */
export function StateDot({ state, seen, size = 8, spin }: StateDotProps) {
  if (state === "working" && spin) return <Spinner size="xs" color="accent.solid" aria-hidden flexShrink={0} />;
  const ring = state === "lost" || (state === "done" && seen);
  return (
    <Box
      as="span"
      aria-hidden
      data-dot={state}
      display="inline-block"
      flexShrink={0}
      className="pv-hex"
      w={`${size}px`}
      h={`${size + 1}px`}
      bg={ring ? "transparent" : COLOR[state]}
      borderWidth={ring ? "1.5px" : 0}
      borderColor={COLOR[state]}
    />
  );
}
