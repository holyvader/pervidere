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

/**
 * Coverage colours (design D1): teal for code that ran, magenta for code that never ran, apart in
 * lightness as well as hue so they stay apart for every colour-vision type. Light themes, dark themes,
 * and the two high-contrast themes (pure white / black grounds) have their own triples. theme.ts
 * writes `coverage.*` from the light / dark ones; appThemes.ts `coverageDefaults` gives them as the
 * editor's default seeds and `coverageTokens` writes the high-contrast ones.
 */
export interface CoverageTones {
  covered: { solid: Oklch; subtle: Oklch; fg: Oklch };
  missed: { solid: Oklch; subtle: Oklch; fg: Oklch };
}
export const COVERAGE_TONES: Record<"light" | "dark" | "inkLight" | "inkDark", CoverageTones> = {
  light: { covered: { solid: [0.56, 0.1, 185], subtle: [0.955, 0.035, 185], fg: [0.42, 0.085, 185] }, missed: { solid: [0.44, 0.19, 340], subtle: [0.925, 0.05, 340], fg: [0.44, 0.19, 340] } },
  dark: { covered: { solid: [0.82, 0.11, 185], subtle: [0.31, 0.05, 185], fg: [0.87, 0.09, 185] }, missed: { solid: [0.66, 0.19, 340], subtle: [0.29, 0.08, 340], fg: [0.84, 0.12, 340] } },
  inkLight: { covered: { solid: [0.5, 0.1, 185], subtle: [0.93, 0.05, 185], fg: [0.36, 0.08, 185] }, missed: { solid: [0.36, 0.18, 340], subtle: [0.91, 0.06, 340], fg: [0.38, 0.17, 340] } },
  inkDark: { covered: { solid: [0.86, 0.12, 185], subtle: [0.27, 0.06, 185], fg: [0.92, 0.08, 185] }, missed: { solid: [0.72, 0.2, 340], subtle: [0.25, 0.09, 340], fg: [0.9, 0.1, 340] } },
};
/**
 * Comparing two coverage runs (F18): gained (▲, blue, hue 225) and lost (▼, orange, hue 50), apart from
 * the diff's 150 / 85 / 25, the selection's 240–280 and the lens's own teal / magenta, and apart from
 * each other for every colour-vision type (blue against orange). Light then dark.
 */
export interface DeltaTones {
  gained: { solid: Oklch; subtle: Oklch; fg: Oklch };
  lost: { solid: Oklch; subtle: Oklch; fg: Oklch };
}
export const COVERAGE_DELTA_TONES: Record<"light" | "dark", DeltaTones> = {
  light: { gained: { solid: [0.52, 0.13, 225], subtle: [0.95, 0.035, 225], fg: [0.44, 0.12, 225] }, lost: { solid: [0.58, 0.15, 50], subtle: [0.95, 0.04, 50], fg: [0.47, 0.13, 50] } },
  dark: { gained: { solid: [0.76, 0.12, 225], subtle: [0.3, 0.06, 225], fg: [0.86, 0.09, 225] }, lost: { solid: [0.75, 0.14, 55], subtle: [0.31, 0.06, 50], fg: [0.86, 0.1, 55] } },
};
/**
 * Live preview (address bar D, 2026-12-17): the connection dot (connected green 150, starting amber 75,
 * failed red 25) and the four address tag colours (teal 195, orange 50, pink 350, lime 125: no blue,
 * hue 240–280 is selection's), each solid / subtle / fg, light then dark.
 */
export type PreviewTone = "connected" | "starting" | "failed" | "tag1" | "tag2" | "tag3" | "tag4";
const previewHue: Record<PreviewTone, number> = { connected: 150, starting: 75, failed: 25, tag1: 195, tag2: 50, tag3: 350, tag4: 125 };
const previewTone = (h: number, dark: boolean): { solid: Oklch; subtle: Oklch; fg: Oklch } =>
  dark ? { solid: [0.75, 0.14, h], subtle: [0.31, 0.06, h], fg: [0.85, 0.1, h] } : { solid: [0.6, 0.15, h], subtle: [0.95, 0.04, h], fg: [0.45, 0.13, h] };
export const PREVIEW_TONES: Record<"light" | "dark", Record<PreviewTone, { solid: Oklch; subtle: Oklch; fg: Oklch }>> = {
  light: Object.fromEntries(Object.entries(previewHue).map(([k, h]) => [k, previewTone(h, false)])) as Record<PreviewTone, { solid: Oklch; subtle: Oklch; fg: Oklch }>,
  dark: Object.fromEntries(Object.entries(previewHue).map(([k, h]) => [k, previewTone(h, true)])) as Record<PreviewTone, { solid: Oklch; subtle: Oklch; fg: Oklch }>,
};

/**
 * The Projects panel (2026-12-18): where a worktree came from. Jira ticket (cyan 215), Linear ticket
 * (violet 300), Claude thread (orange 45), parallel step (teal 170): no blue, hue 240–280 is selection's.
 * And what runs there now (green 150): its solid holds text, so it is darker in light themes.
 */
export type ProjectTone = "jira" | "linear" | "claude" | "parallel" | "running";
const projectHue: Record<ProjectTone, number> = { jira: 215, linear: 300, claude: 45, parallel: 170, running: 150 };
export const PROJECT_TONES: Record<"light" | "dark", Record<ProjectTone, { solid: Oklch; subtle: Oklch; fg: Oklch }>> = {
  light: Object.fromEntries(Object.entries(projectHue).map(([k, h]) => [k, k === "running" ? { ...previewTone(h, false), solid: [0.48, 0.13, h] } : previewTone(h, false)])) as Record<ProjectTone, { solid: Oklch; subtle: Oklch; fg: Oklch }>,
  dark: Object.fromEntries(Object.entries(projectHue).map(([k, h]) => [k, previewTone(h, true)])) as Record<ProjectTone, { solid: Oklch; subtle: Oklch; fg: Oklch }>,
};

/** Not measured / stale: the muted import grey (relation.importsMuted), light then dark. */
export const COVERAGE_NONE = ["#8a877f", "#6e727a"] as const;

/** Graphite's slate card fill, by mode (light, dark): what a custom coverage seed is lifted to read on (R1). */
export const GRAPHITE_CARD_BG = ["#323943", "#3A414C"] as const;

/**
 * API calls (endpoints per route, 2026-12-21): the HTTP method chips. Reads (GET, HEAD, a tRPC query:
 * green 155), writes (POST, PUT, PATCH, a tRPC mutation: amber 70), deletes (DELETE: red 25). No blue,
 * hue 240–280 is selection's.
 */
export type HttpTone = "read" | "write" | "delete";
const httpHue: Record<HttpTone, number> = { read: 155, write: 70, delete: 25 };
export const HTTP_TONES: Record<"light" | "dark", Record<HttpTone, { solid: Oklch; subtle: Oklch; fg: Oklch }>> = {
  light: Object.fromEntries(Object.entries(httpHue).map(([k, h]) => [k, previewTone(h, false)])) as Record<HttpTone, { solid: Oklch; subtle: Oklch; fg: Oklch }>,
  dark: Object.fromEntries(Object.entries(httpHue).map(([k, h]) => [k, previewTone(h, true)])) as Record<HttpTone, { solid: Oklch; subtle: Oklch; fg: Oklch }>,
};

/**
 * Contracts (the Contracts view, 2026-12-22): what stands behind a line. Held by a check or a test
 * (green 155), broken (red 25), nothing checks it (amber 70), taken on trust (violet 300). No blue,
 * hue 240–280 is selection's.
 */
export type ContractTone = "held" | "broken" | "open" | "trusted";
const contractHue: Record<ContractTone, number> = { held: 155, broken: 25, open: 70, trusted: 300 };
export const CONTRACT_TONES: Record<"light" | "dark", Record<ContractTone, { solid: Oklch; subtle: Oklch; fg: Oklch }>> = {
  light: Object.fromEntries(Object.entries(contractHue).map(([k, h]) => [k, previewTone(h, false)])) as Record<ContractTone, { solid: Oklch; subtle: Oklch; fg: Oklch }>,
  dark: Object.fromEntries(Object.entries(contractHue).map(([k, h]) => [k, previewTone(h, true)])) as Record<ContractTone, { solid: Oklch; subtle: Oklch; fg: Oklch }>,
};

/**
 * The debugger (Code's gutter, the Debug panel, the paused bar): a breakpoint (red 23), a logpoint (pink 346),
 * where it's paused (amber 73; darker in light themes, where the bright one didn't show). No blue, hue 240–280 is
 * selection's.
 */
export type DebugTone = "breakpoint" | "logpoint" | "paused";
export const DEBUG_TONES: Record<"light" | "dark", Record<DebugTone, { solid: Oklch; subtle: Oklch; fg: Oklch }>> = {
  light: { breakpoint: { ...previewTone(23, false), solid: [0.626, 0.193, 23] }, logpoint: { ...previewTone(346, false), solid: [0.617, 0.208, 346] }, paused: previewTone(73, false) },
  dark: { breakpoint: { ...previewTone(23, true), solid: [0.626, 0.193, 23] }, logpoint: { ...previewTone(346, true), solid: [0.617, 0.208, 346] }, paused: { ...previewTone(73, true), solid: [0.784, 0.159, 73] } },
};

/**
 * Notifications (NoticeCard): done (green 150), a warning (amber 75), a failure (red 25). Information is the
 * accent. Light then dark.
 */
export type NoticeKind = "done" | "info" | "warning" | "failed";
export const NOTICE_TONES: Record<"light" | "dark", Record<Exclude<NoticeKind, "info">, Oklch>> = {
  light: { done: previewTone(150, false).solid, warning: previewTone(75, false).solid, failed: previewTone(25, false).solid },
  dark: { done: previewTone(150, true).solid, warning: previewTone(75, true).solid, failed: previewTone(25, true).solid },
};

/** Find in a view: every match (yellow, drawn see-through) and the current one (orange, with dark text), in both modes. */
export const FIND_COLORS = { findMatch: "#facc15", findCurrent: "#f97316" } as const;
export const FIND_CONTRAST = "#0e1015";
