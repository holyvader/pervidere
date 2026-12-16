/**
 * The diff tints and text colours as OKLCH triples `[l, c, h]`, light then dark: theme.ts writes the
 * `diff.*.subtle|fg` tokens from them, and the Tests & coverage seeds' defaults (appThemes.ts
 * `testDefaults`) are the same colours as hex, so the editor's default swatch is what the app shows.
 */
export type Oklch = readonly [l: number, c: number, h: number];
export type TonePair = readonly [light: Oklch, dark: Oklch];

export const DIFF_TONES = {
  added: { subtle: [[0.95, 0.04, 150], [0.3, 0.06, 150]], fg: [[0.45, 0.13, 150], [0.84, 0.13, 150]] },
  changed: { subtle: [[0.96, 0.05, 85], [0.32, 0.06, 80]], fg: [[0.5, 0.12, 70], [0.86, 0.12, 85]] },
  removed: { subtle: [[0.95, 0.03, 25], [0.3, 0.06, 25]], fg: [[0.5, 0.17, 25], [0.82, 0.12, 25]] },
} as const satisfies Record<string, { subtle: TonePair; fg: TonePair }>;
