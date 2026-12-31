/**
 * App themes: the interface's colours (panels, sidebars, text, borders, the diagram's ground, code).
 *
 * A theme is a dozen seed colours (`ThemeColors`); everything else (quieter text, raised rows,
 * hairlines, the canvas's dots, card fills, code colours) is derived from them in OKLab, so a custom
 * theme needs only those. Graphite (dark) and Paper (light) are the theme's own token values
 * (theme.ts): picking them adds no overrides. Any other theme writes its variables under
 * `html[data-theme="…"]` in a plain unlayered <style> (as diagram palettes do: Chakra's layers lose
 * to it), placed before the palettes' so a chosen diagram palette still wins on the canvas. Both are
 * declared again on nested `.light` / `.dark` scopes (`inTokenScopes`: React Flow's root is one).
 *
 * The choice is stored as `pervidere.theme` (an id); `pervidere.themeSync` follows the system's light / dark
 * with `pervidere.themeLight` / `pervidere.themeDark`; custom themes live in `pervidere.customThemes`.
 */
import { useSyncExternalStore } from "react";
import { contrast, distance, isDark, isHex, mix, normalizeHex, oklch, toOklch } from "./color.ts";
import { DEFAULT_DIAGRAM_PALETTE, diagramSelections } from "./diagramPalettes.ts";
import { CONTRACT_TONES, type ContractTone, DEBUG_TONES, type DebugTone, FIND_COLORS, FIND_CONTRAST, NOTICE_TONES, type NoticeKind, COVERAGE_DELTA_TONES, COVERAGE_NONE, COVERAGE_TONES, type CoverageTones, DIFF_TONES, GRAPHITE_CARD_BG, type Oklch, HTTP_TONES, type HttpTone, PREVIEW_TONES, PROJECT_TONES, type PreviewTone, type ProjectTone } from "./statusTones.ts";
import { inTokenScopes } from "./tokens.ts";

const hexOf = ([l, c, h]: Oklch) => oklch(l, c, h);

export type ThemeMode = "light" | "dark";

/** The seeds a theme is made of (all hex). */
export interface ThemeColors {
  /** Panels, dialogs, menus. */
  background: string;
  /** Toolbar, activity bar, tab strips, status bar. */
  sidebar: string;
  text: string;
  border: string;
  /** The diagram's ground (a diagram palette other than Paper sets its own). */
  canvas: string;
  /** The code's ground: editor, peeks, tooltips' code. */
  code: string;
  keyword: string;
  type: string;
  /**
   * The accent, optional: the primary buttons, switches, focus rings and selected rows of the
   * interface, and the editor's selection. Unset: the selection blue. The diagram keeps the blue
   * whatever the accent, since its element kinds use every other hue.
   */
  accent?: string;
  /**
   * The selected tab's band, optional: lit from above like the logo's P, so its top edge and the edge on
   * the cut corner have a colour each. Unset, both are the accent.
   */
  edgeTop?: string;
  edgeCut?: string;
  /** What is filled in the interface: your messages to an assistant, the active view's hexagon. Unset: the accent. */
  filled?: string;
  /** Names: variables (and, in tooltips, props and attributes). */
  name: string;
  /** Strings (and numbers unless `number` is set). */
  string: string;
  punctuation: string;
  comment: string;
  /**
   * Code, optional: the editor's finer colours. Unset, each is derived from the keyword's lightness
   * and chroma on a hue of its own (`codeDefaults`), so every theme, custom ones too, has them.
   */
  /** Function and method names: calls and definitions (definitions bold). */
  function?: string;
  /** Properties, object keys, attributes. */
  property?: string;
  /** Numbers and units. */
  number?: string;
  /** true, false, null, undefined, this, super. */
  constant?: string;
  /** Operators: = => + - || && ! === ?? … */
  operator?: string;
  /** Function parameters, where declared and where used (italic; from the type checker). */
  parameter?: string;
  /** Module-level variables and constants, where declared and where used (from the type checker). */
  global?: string;
  /** The editor's selected text, behind the code (optional; unset: the selection blue mixed into the code background). */
  editorSelection?: string;
  /** The selection while the editor doesn't have the focus. */
  editorSelectionInactive?: string;
  /**
   * Issue trackers (the built-in Jira and Linear plugins, and any plugin view): optional, so themes
   * made before them, and the built-ins, keep the look they had (`ISSUE_DEFAULTS`).
   */
  /** Link badges in a ticket's description and comments. */
  issueLink?: string;
  /** The band behind a ticket's title and fields. */
  issueHeader?: string;
  /** The status badge next to a ticket's key. */
  issueStatus?: string;
  /** Done: status icons and green pills. */
  issueDone?: string;
  /** In progress: status icons and amber pills (e.g. a high priority). */
  issueActive?: string;
  /** Urgent / blocked: status icons and red pills. */
  issueUrgent?: string;
  /** To do: neutral status icons and plain pills. */
  issueTodo?: string;
  /** @mentions of other people in a ticket's description and comments. */
  issueMention?: string;
  /** @mentions of you, the "Mentions you" chip and the comments that mention you. */
  issueMentionYou?: string;
  /** Optional too: the base branch (master) when comparing a change with it in place (chip, header). */
  diffBase?: string;
  /** Optional too: the Git panel's commit-graph lanes 1–8 (unset = `GRAPH_LANES`, kept readable on the background). */
  graphLane1?: string;
  graphLane2?: string;
  graphLane3?: string;
  graphLane4?: string;
  graphLane5?: string;
  graphLane6?: string;
  graphLane7?: string;
  graphLane8?: string;
  /** Optional too: git blame's annotations in the Code view (GT2), by age: the newest commits of a file, the middle, the oldest (between them, mixed). */
  blameAgeNew?: string;
  blameAgeMid?: string;
  blameAgeOld?: string;
  /**
   * Tests & coverage (the Tests workspace, the test bar, the gutter's run markers, the status item):
   * optional too; unset, tests keep the diff and quiet-text colours they always had (`testDefaults`).
   * Stage 2 adds the coverage seeds here: coverageCovered, coverageMissed, coveragePartial (the
   * stripe), coverageNone.
   */
  /** Passed: ✓ icons, run buttons, the passed badge's tint. */
  testPassed?: string;
  /** Failed and errored: ✗ icons, the failure widget, the failed badge's tint. */
  testFailed?: string;
  /** Skipped and todo: ⊘ / ◌ icons. */
  testSkipped?: string;
  /** Running: the spinner and the paused mark. */
  testRunning?: string;
  /** Coverage lens: code that ran (strips, tints, ● glyphs, chips). */
  coverageCovered?: string;
  /** Coverage lens: code that never ran (the loud one: strips, tints, ○ glyphs, underlines). */
  coverageMissed?: string;
  /** Coverage lens: the second stripe of "partly covered" (◐), beside the covered one. */
  coveragePartial?: string;
  /** Coverage lens: not measured, or changed since the run (grey strips and dots). */
  coverageNone?: string;
  /** Comparing two coverage runs (F18): ▲ gained (the delta column, rows, arrows in totals and lists). */
  coverageGained?: string;
  /** Comparing two coverage runs (F18): ▼ lost. */
  coverageLost?: string;
  /** Live preview: the address bar's dot when the page is connected. */
  previewConnected?: string;
  /** Live preview: the dot while the dev server / proxy is starting. */
  previewStarting?: string;
  /** Live preview: the dot when the address can't be reached. */
  previewFailed?: string;
  /** Live preview: the named addresses' tag colours 1–4 (the chip at the address's start). */
  previewTag1?: string;
  previewTag2?: string;
  previewTag3?: string;
  previewTag4?: string;
  /** Projects panel: the badge of a worktree made from a Jira ticket. */
  projectJira?: string;
  /** Projects panel: the badge of a worktree made from a Linear ticket (and other trackers). */
  projectLinear?: string;
  /** Projects panel: a Claude thread's copy. */
  projectClaude?: string;
  /** Projects panel: a parallel step's copy. */
  projectParallel?: string;
  /** Projects panel: what runs in a project now (its label, and Running now over the list). */
  projectRunning?: string;
  /** API calls (endpoints per route): the method chip of reads (GET, HEAD, tRPC queries). */
  httpRead?: string;
  /** API calls: the method chip of writes (POST, PUT, PATCH, tRPC mutations). */
  httpWrite?: string;
  /** API calls: the method chip of DELETE. */
  httpDelete?: string;
  /** Contracts: a line a check or a test holds. */
  contractHeld?: string;
  /** Contracts: a line an import or a failing test breaks. */
  contractBroken?: string;
  /** Contracts: a line nothing checks yet. */
  contractOpen?: string;
  /** Contracts: a line taken on trust. */
  contractTrusted?: string;
  /** Debugger: a breakpoint. */
  debugBreakpoint?: string;
  /** Debugger: a logpoint, and what it logged. */
  debugLogpoint?: string;
  /** Debugger: where the code is paused. */
  debugPaused?: string;
  /** Notifications: something was done. */
  noticeDone?: string;
  /** Notifications: something to know. Unset: the accent. */
  noticeInfo?: string;
  /** Notifications: something in the way, or to do first. */
  noticeWarning?: string;
  /** Notifications: something failed (the card's background and border too). */
  noticeFailed?: string;
  /** Interface: what Find found in a view (drawn see-through). */
  findMatch?: string;
  /** Interface: the match Find is at. */
  findCurrent?: string;
}

export const THEME_COLOR_KEYS = ["background", "sidebar", "text", "border", "canvas", "code", "keyword", "type", "name", "string", "punctuation", "comment"] as const satisfies readonly (keyof ThemeColors)[];

/** The optional seeds of the editor's finer code colours (derived from the theme when unset). */
export const CODE_COLOR_KEYS = ["function", "property", "number", "constant", "operator", "parameter", "global"] as const satisfies readonly (keyof ThemeColors)[];
export type CodeColorKey = (typeof CODE_COLOR_KEYS)[number];

/** The optional seeds of the editor's own surfaces: the selection, focused and not (Code group). */
export const EDITOR_COLOR_KEYS = ["editorSelection", "editorSelectionInactive"] as const satisfies readonly (keyof ThemeColors)[];
export type EditorColorKey = (typeof EDITOR_COLOR_KEYS)[number];

/** The optional seeds for issue trackers (a theme without one keeps the default look). */
export const ISSUE_COLOR_KEYS = ["issueLink", "issueHeader", "issueStatus", "issueDone", "issueActive", "issueUrgent", "issueTodo", "issueMention", "issueMentionYou"] as const satisfies readonly (keyof ThemeColors)[];
export type IssueColorKey = (typeof ISSUE_COLOR_KEYS)[number];

/** The optional seeds for the Git panel's graph lanes, in lane order. */
export const GRAPH_LANE_KEYS = ["graphLane1", "graphLane2", "graphLane3", "graphLane4", "graphLane5", "graphLane6", "graphLane7", "graphLane8"] as const satisfies readonly (keyof ThemeColors)[];

/** The optional seeds of git blame's annotation colours by age (Git log group). */
export const BLAME_AGE_KEYS = ["blameAgeNew", "blameAgeMid", "blameAgeOld"] as const satisfies readonly (keyof ThemeColors)[];
export type BlameAgeKey = (typeof BLAME_AGE_KEYS)[number];

/** Git blame's default age colours (theme.ts `blame.*`): amber for the newest, fading to the background's grey. */
export const BLAME_AGES: Record<ThemeMode, Record<BlameAgeKey, string>> = {
  light: { blameAgeNew: "#b86e00", blameAgeMid: "#9c916c", blameAgeOld: "#c4c0b6" },
  dark: { blameAgeNew: "#f0b341", blameAgeMid: "#a39672", blameAgeOld: "#55575d" },
};

/** The optional seeds for tests (stage 2 adds coverage's here). */
export const TEST_COLOR_KEYS = ["testPassed", "testFailed", "testSkipped", "testRunning"] as const satisfies readonly (keyof ThemeColors)[];
export type TestColorKey = (typeof TEST_COLOR_KEYS)[number];

/** The optional seeds for the coverage lens (design D16), in the same group as the tests'. */
export const COVERAGE_COLOR_KEYS = ["coverageCovered", "coverageMissed", "coveragePartial", "coverageNone"] as const satisfies readonly (keyof ThemeColors)[];
export type CoverageColorKey = (typeof COVERAGE_COLOR_KEYS)[number];

/** The optional seeds of comparing two coverage runs (F18): gained and lost, in the same group. */
export const COVERAGE_DELTA_KEYS = ["coverageGained", "coverageLost"] as const satisfies readonly (keyof ThemeColors)[];
export type CoverageDeltaKey = (typeof COVERAGE_DELTA_KEYS)[number];

/** The optional seeds of Live preview's address bar: the connection dot, the address tags. */
export const PREVIEW_COLOR_KEYS = ["previewConnected", "previewStarting", "previewFailed", "previewTag1", "previewTag2", "previewTag3", "previewTag4"] as const satisfies readonly (keyof ThemeColors)[];
export type PreviewColorKey = (typeof PREVIEW_COLOR_KEYS)[number];

/** The optional seeds of the Projects panel's origin badges. */
export const PROJECT_COLOR_KEYS = ["projectJira", "projectLinear", "projectClaude", "projectParallel", "projectRunning"] as const satisfies readonly (keyof ThemeColors)[];
export type ProjectColorKey = (typeof PROJECT_COLOR_KEYS)[number];

/** The optional seeds of API calls' method chips (endpoints per route). */
export const HTTP_COLOR_KEYS = ["httpRead", "httpWrite", "httpDelete"] as const satisfies readonly (keyof ThemeColors)[];
export type HttpColorKey = (typeof HTTP_COLOR_KEYS)[number];
/** The Contracts view's seeds, optional too (default: CONTRACT_TONES). */
export const CONTRACT_COLOR_KEYS = ["contractHeld", "contractBroken", "contractOpen", "contractTrusted"] as const satisfies readonly (keyof ThemeColors)[];
export type ContractColorKey = (typeof CONTRACT_COLOR_KEYS)[number];

/** The optional seeds of the debugger's marks (default: DEBUG_TONES). */
export const DEBUG_COLOR_KEYS = ["debugBreakpoint", "debugLogpoint", "debugPaused"] as const satisfies readonly (keyof ThemeColors)[];
export type DebugColorKey = (typeof DEBUG_COLOR_KEYS)[number];

/** The optional seeds of the notifications' kinds (default: NOTICE_TONES, and the accent for information). */
export const NOTICE_COLOR_KEYS = ["noticeDone", "noticeInfo", "noticeWarning", "noticeFailed"] as const satisfies readonly (keyof ThemeColors)[];
export type NoticeColorKey = (typeof NOTICE_COLOR_KEYS)[number];

/** The optional seeds of Find's highlights in a view (Interface group; default: FIND_COLORS). */
export const FIND_COLOR_KEYS = ["findMatch", "findCurrent"] as const satisfies readonly (keyof ThemeColors)[];
export type FindColorKey = (typeof FIND_COLOR_KEYS)[number];

/** The optional seed of the interface's accent (Interface group). */
export const ACCENT_COLOR_KEYS = ["accent"] as const satisfies readonly (keyof ThemeColors)[];
export type AccentColorKey = (typeof ACCENT_COLOR_KEYS)[number];

/** The optional seeds of the logo's shapes (Interface group): the selected tab's two edges, the fill. */
export const SHAPE_COLOR_KEYS = ["edgeTop", "edgeCut", "filled"] as const satisfies readonly (keyof ThemeColors)[];
export type ShapeColorKey = (typeof SHAPE_COLOR_KEYS)[number];

/** Every optional seed: the accent, the shapes', the issue trackers', the Changes group's, the Git log's, the tests' and coverage's, Live preview's (a theme without one keeps that part's default look). */
export const OPTIONAL_COLOR_KEYS = [...ACCENT_COLOR_KEYS, ...SHAPE_COLOR_KEYS, ...CODE_COLOR_KEYS, ...EDITOR_COLOR_KEYS, ...ISSUE_COLOR_KEYS, "diffBase", ...GRAPH_LANE_KEYS, ...BLAME_AGE_KEYS, ...TEST_COLOR_KEYS, ...COVERAGE_COLOR_KEYS, ...COVERAGE_DELTA_KEYS, ...PREVIEW_COLOR_KEYS, ...PROJECT_COLOR_KEYS, ...HTTP_COLOR_KEYS, ...CONTRACT_COLOR_KEYS, ...DEBUG_COLOR_KEYS, ...NOTICE_COLOR_KEYS, ...FIND_COLOR_KEYS] as const satisfies readonly (keyof ThemeColors)[];
export type OptionalColorKey = (typeof OPTIONAL_COLOR_KEYS)[number];
export const isOptionalColorKey = (k: string): k is OptionalColorKey => (OPTIONAL_COLOR_KEYS as readonly string[]).includes(k);

export type ThemeColorGroup = "Interface" | "Code" | "Changes" | "Git log" | "Issue trackers" | "Tests & coverage" | "Live preview" | "Projects" | "API calls" | "Contracts" | "Debugger" | "Notifications";

/** The editor's groups, in order. */
export const THEME_COLOR_GROUPS: readonly ThemeColorGroup[] = ["Interface", "Code", "Changes", "Git log", "Issue trackers", "Tests & coverage", "Live preview", "Projects", "API calls", "Contracts", "Debugger", "Notifications"];

/** What each seed is called in the theme editor, by group (THEME_COLOR_GROUPS). */
export const THEME_COLOR_FIELDS: { key: keyof ThemeColors; label: string; group: ThemeColorGroup }[] = [
  { key: "background", label: "Panels", group: "Interface" },
  { key: "sidebar", label: "Toolbar & tab strips", group: "Interface" },
  { key: "text", label: "Text", group: "Interface" },
  { key: "border", label: "Borders", group: "Interface" },
  { key: "canvas", label: "Diagram background", group: "Interface" },
  { key: "accent", label: "Accent (buttons, selected rows)", group: "Interface" },
  { key: "edgeTop", label: "Selected tab: top edge", group: "Interface" },
  { key: "edgeCut", label: "Selected tab: cut edge", group: "Interface" },
  { key: "filled", label: "Your messages, active view", group: "Interface" },
  { key: "code", label: "Code background", group: "Code" },
  { key: "keyword", label: "Keywords", group: "Code" },
  { key: "type", label: "Types & tags", group: "Code" },
  { key: "name", label: "Variables", group: "Code" },
  { key: "function", label: "Functions", group: "Code" },
  { key: "property", label: "Properties & keys", group: "Code" },
  { key: "parameter", label: "Parameters", group: "Code" },
  { key: "global", label: "Module constants", group: "Code" },
  { key: "string", label: "Strings", group: "Code" },
  { key: "number", label: "Numbers", group: "Code" },
  { key: "constant", label: "true, null, this", group: "Code" },
  { key: "operator", label: "Operators", group: "Code" },
  { key: "punctuation", label: "Punctuation", group: "Code" },
  { key: "comment", label: "Comments", group: "Code" },
  { key: "editorSelection", label: "Selection", group: "Code" },
  { key: "editorSelectionInactive", label: "Selection (editor not focused)", group: "Code" },
  { key: "diffBase", label: "Base branch (master)", group: "Changes" },
  ...GRAPH_LANE_KEYS.map((key, i) => ({ key, label: `Lane ${i + 1}`, group: "Git log" as const })),
  { key: "blameAgeNew", label: "Blame: newest", group: "Git log" },
  { key: "blameAgeMid", label: "Blame: middle", group: "Git log" },
  { key: "blameAgeOld", label: "Blame: oldest", group: "Git log" },
  { key: "issueLink", label: "Link badges", group: "Issue trackers" },
  { key: "issueHeader", label: "Ticket header", group: "Issue trackers" },
  { key: "issueStatus", label: "Status badge", group: "Issue trackers" },
  { key: "issueTodo", label: "To do", group: "Issue trackers" },
  { key: "issueActive", label: "In progress & high", group: "Issue trackers" },
  { key: "issueDone", label: "Done & low", group: "Issue trackers" },
  { key: "issueUrgent", label: "Urgent & blocked", group: "Issue trackers" },
  { key: "issueMention", label: "Mentions", group: "Issue trackers" },
  { key: "issueMentionYou", label: "Mentions of you", group: "Issue trackers" },
  { key: "testPassed", label: "Passed", group: "Tests & coverage" },
  { key: "testFailed", label: "Failed", group: "Tests & coverage" },
  { key: "testSkipped", label: "Skipped & todo", group: "Tests & coverage" },
  { key: "testRunning", label: "Running", group: "Tests & coverage" },
  { key: "coverageCovered", label: "Covered", group: "Tests & coverage" },
  { key: "coverageMissed", label: "Not covered", group: "Tests & coverage" },
  { key: "coveragePartial", label: "Partly covered (stripe)", group: "Tests & coverage" },
  { key: "coverageNone", label: "Not measured", group: "Tests & coverage" },
  { key: "coverageGained", label: "Coverage gained ▲", group: "Tests & coverage" },
  { key: "coverageLost", label: "Coverage lost ▼", group: "Tests & coverage" },
  { key: "previewConnected", label: "Connected", group: "Live preview" },
  { key: "previewStarting", label: "Starting", group: "Live preview" },
  { key: "previewFailed", label: "Can't connect", group: "Live preview" },
  ...([1, 2, 3, 4] as const).map((i) => ({ key: `previewTag${i}` as const, label: `Address tag ${i}`, group: "Live preview" as const })),
  { key: "projectJira", label: "Jira ticket", group: "Projects" },
  { key: "projectLinear", label: "Linear ticket", group: "Projects" },
  { key: "projectClaude", label: "Assistant thread", group: "Projects" },
  { key: "projectParallel", label: "Parallel step", group: "Projects" },
  { key: "projectRunning", label: "Running now", group: "Projects" },
  { key: "httpRead", label: "GET (reads)", group: "API calls" },
  { key: "httpWrite", label: "POST / PUT / PATCH", group: "API calls" },
  { key: "httpDelete", label: "DELETE", group: "API calls" },
  { key: "contractHeld", label: "Checked or tested", group: "Contracts" },
  { key: "contractBroken", label: "Broken", group: "Contracts" },
  { key: "contractOpen", label: "No proof", group: "Contracts" },
  { key: "contractTrusted", label: "Assumed", group: "Contracts" },
  { key: "debugBreakpoint", label: "Breakpoint", group: "Debugger" },
  { key: "debugLogpoint", label: "Logpoint", group: "Debugger" },
  { key: "debugPaused", label: "Paused here", group: "Debugger" },
  { key: "noticeDone", label: "Done", group: "Notifications" },
  { key: "noticeInfo", label: "Information", group: "Notifications" },
  { key: "noticeWarning", label: "Warning", group: "Notifications" },
  { key: "noticeFailed", label: "Failed", group: "Notifications" },
  { key: "findMatch", label: "Found text", group: "Interface" },
  { key: "findCurrent", label: "Found text, the current one", group: "Interface" },
];

/**
 * Where on the hue wheel each finer code colour may sit, and its own hue in that range (blue
 * functions, coral properties, green numbers, cyan operators, pink module constants on the default
 * themes). It moves within its range, as little as it can, to keep 30° from the theme's keyword,
 * type and string hues and from the ones already taken.
 */
const CODE_HUES: Record<"function" | "property" | "number" | "operator" | "global", { hue: number; from: number; to: number; chroma: number }> = {
  function: { hue: 250, from: 220, to: 280, chroma: 1 },
  property: { hue: 20, from: -15, to: 45, chroma: 0.9 },
  number: { hue: 135, from: 95, to: 165, chroma: 0.9 },
  operator: { hue: 205, from: 180, to: 240, chroma: 0.75 },
  global: { hue: 340, from: 285, to: 370, chroma: 1 },
};

const hueGap = (a: number, b: number) => {
  const d = Math.abs((((a - b) % 360) + 360) % 360);
  return Math.min(d, 360 - d);
};

/**
 * What a code seed looks like when a theme doesn't set it: the keyword's lightness and chroma on a
 * hue of its own (`CODE_HUES`), kept readable on the code background (≥ 4.5 : 1); constants share the
 * numbers' colour, parameters are the names' colour warmed toward the strings'.
 */
export function codeDefaults(theme: Pick<AppTheme, "colors">): Record<CodeColorKey, string> {
  const c = theme.colors;
  const [l, ch] = toOklch(c.keyword) ?? [0.75, 0.1, 300];
  const chroma = Math.max(0.07, Math.min(ch, 0.16));
  const taken = [c.keyword, c.type, c.string].map((x) => toOklch(x)).filter((x): x is [number, number, number] => !!x && x[1] > 0.03).map((x) => x[2]);
  const pick = (role: keyof typeof CODE_HUES) => {
    const r = CODE_HUES[role];
    // the range's hues, nearest the role's own first; judged by the hue the colour really has (clipped, made readable)
    const hues: number[] = [];
    for (let h = r.from; h <= r.to; h += 5) hues.push(h);
    hues.sort((a, b) => Math.abs(a - r.hue) - Math.abs(b - r.hue));
    let best: { color: string; hue: number; gap: number } | undefined;
    for (const h of hues) {
      const color = ensureContrast(oklch(l, chroma * r.chroma, (h + 360) % 360), c.code, 4.5, c.text);
      const hue = toOklch(color)?.[2] ?? h;
      const gap = Math.min(360, ...taken.map((t) => hueGap(hue, t)));
      if (!best || gap > best.gap) best = { color, hue, gap };
      if (gap >= 30) break;
    }
    taken.push(best!.hue);
    return best!.color;
  };
  const fn = pick("function");
  const property = pick("property");
  const number = pick("number");
  const operator = pick("operator");
  const global = pick("global");
  return { function: fn, property, number, constant: number, operator, parameter: ensureContrast(mix(c.name, c.string, 0.35), c.code, 4.5, c.text), global };
}

/** A theme's code colours: its own seeds, else the derived ones. */
export function codeColors(theme: Pick<AppTheme, "colors">): Record<CodeColorKey, string> {
  const d = codeDefaults(theme);
  return Object.fromEntries(CODE_COLOR_KEYS.map((k) => [k, theme.colors[k] ?? d[k]])) as Record<CodeColorKey, string>;
}

/**
 * The editor's selection when a theme doesn't set it: the accent (the selection blue) mixed into the code
 * background, strongly enough to stand out in dark themes (Bart: the old 28 % tint was too dark),
 * with the code's text still readable on it; unfocused, a quieter tint of the same blue.
 */
export function editorDefaults(theme: Pick<AppTheme, "mode" | "colors">): Record<EditorColorKey, string> {
  const c = theme.colors;
  const dark = theme.mode === "dark";
  const blue = c.accent ?? SELECTION_BLUE[theme.mode];
  return {
    editorSelection: mix(c.code, blue, dark ? 0.45 : 0.24),
    editorSelectionInactive: mix(mix(c.code, c.text, dark ? 0.1 : 0.06), blue, dark ? 0.16 : 0.1),
  };
}

/** A theme's editor selection colours: its own seeds, else the derived ones. */
export function editorColors(theme: Pick<AppTheme, "mode" | "colors">): Record<EditorColorKey, string> {
  const d = editorDefaults(theme);
  return { editorSelection: theme.colors.editorSelection ?? d.editorSelection, editorSelectionInactive: theme.colors.editorSelectionInactive ?? d.editorSelectionInactive };
}

/**
 * What an issue seed looks like when a theme doesn't set it: the colours the plugin views use
 * by default (Chakra's pink / green / orange / red text shades, the neutral chip, a tinted band).
 */
export function issueDefaults(theme: Pick<AppTheme, "mode" | "colors" | "exact">): Record<IssueColorKey, string> {
  const dark = theme.mode === "dark";
  const t = themeTokens({ mode: theme.mode, colors: theme.colors });
  return {
    issueLink: dark ? "#f9a8d4" : "#a41752",
    issueHeader: mix(t["bg.muted"]!, theme.colors.background, 0.35),
    issueStatus: dark ? "#aeb1b8" : "#6f6c66",
    issueTodo: t["fg.muted"]!,
    issueActive: dark ? "#fdba74" : "#92310a",
    issueDone: dark ? "#86efac" : "#116932",
    issueUrgent: dark ? "#fca5a5" : "#991919",
    issueMention: dark ? "#a3cfff" : "#173da6",
    issueMentionYou: dark ? "#fde047" : "#845209",
  };
}

/** `issueDone` → `done`: the token group (`issue.done.fg` …) a seed writes. */
const ISSUE_TOKEN: Record<IssueColorKey, string> = { issueLink: "link", issueHeader: "header", issueStatus: "status", issueDone: "done", issueActive: "active", issueUrgent: "urgent", issueTodo: "todo", issueMention: "mention", issueMentionYou: "you" };

/**
 * The issue tokens a theme sets (only for the seeds it has; the plugin views' CSS falls back to
 * the defaults): a pill's text (readable on the panel), its fill and its outline; the header band
 * and the status chip take the seed as is.
 */
export function issueTokens(theme: Pick<AppTheme, "mode" | "colors">): Record<string, string> {
  const c = theme.colors;
  const dark = theme.mode === "dark";
  const out: Record<string, string> = {};
  for (const k of ISSUE_COLOR_KEYS) {
    const seed = c[k];
    if (!seed) continue;
    const name = ISSUE_TOKEN[k];
    if (k === "issueHeader" || k === "issueStatus") {
      out[`issue.${name}`] = seed;
      continue;
    }
    out[`issue.${name}.fg`] = ensureContrast(seed, c.background, 4.5, c.text);
    out[`issue.${name}.subtle`] = mix(c.background, seed, dark ? 0.2 : 0.12);
    out[`issue.${name}.muted`] = mix(c.background, seed, dark ? 0.38 : 0.3);
  }
  if (c.diffBase) {
    out["diff.master.solid"] = c.diffBase;
    out["diff.master.fg"] = ensureContrast(c.diffBase, c.background, 4.5, c.text);
    out["diff.master.subtle"] = mix(c.background, c.diffBase, dark ? 0.2 : 0.12);
  }
  // a theme's own lane colours, kept readable (lines need 3 : 1) like the defaults
  GRAPH_LANE_KEYS.forEach((k, i) => {
    const seed = c[k];
    if (seed) out[`graph.${i + 1}`] = ensureContrast(seed, c.background, 3, c.text);
  });
  // git blame's ages: the newest is a mark (3 : 1 on the background), the older ones fade on purpose
  if (c.blameAgeNew) out["blame.new"] = ensureContrast(c.blameAgeNew, c.background, 3, c.text);
  if (c.blameAgeMid) out["blame.mid"] = c.blameAgeMid;
  if (c.blameAgeOld) out["blame.old"] = c.blameAgeOld;
  return out;
}

/**
 * What a test seed looks like when a theme doesn't set it: what tests show by default (theme.ts
 * `tests.*`): the diff text colours for passed / failed, the theme's quiet text for skipped / running.
 */
export function testDefaults(theme: Pick<AppTheme, "mode" | "colors">): Record<TestColorKey, string> {
  const side: 0 | 1 = theme.mode === "dark" ? 1 : 0;
  const quiet = themeTokens({ mode: theme.mode, colors: theme.colors })["fg.subtle"]!;
  return {
    testPassed: hexOf(DIFF_TONES.added.fg[side]),
    testFailed: hexOf(DIFF_TONES.removed.fg[side]),
    testSkipped: quiet,
    testRunning: quiet,
  };
}

/** `testFailed` → `failed`: the token group (`tests.failed.fg` …) a seed writes. */
const TEST_TOKEN: Record<TestColorKey, string> = { testPassed: "passed", testFailed: "failed", testSkipped: "skipped", testRunning: "running" };

/**
 * The test tokens a theme sets (only for the seeds it has; theme.ts holds the defaults): `solid` the
 * seed as is (strokes, the failure widget's edge), `fg` icons and text moved until they read on the
 * panel, `subtle` the badge and failure widget tint.
 */
export function testTokens(theme: Pick<AppTheme, "mode" | "colors">): Record<string, string> {
  const c = theme.colors;
  const dark = theme.mode === "dark";
  const out: Record<string, string> = {};
  for (const k of TEST_COLOR_KEYS) {
    const seed = c[k];
    if (!seed) continue;
    const name = TEST_TOKEN[k];
    out[`tests.${name}.solid`] = seed;
    out[`tests.${name}.fg`] = ensureContrast(seed, c.background, 4.5, c.text);
    out[`tests.${name}.subtle`] = mix(c.background, seed, dark ? 0.2 : 0.12);
  }
  return out;
}

/** The high-contrast built-ins have their own coverage triples (design D1); every other theme its mode's. */
const HIGH_CONTRAST: Record<string, keyof typeof COVERAGE_TONES> = { ink: "inkLight", black: "inkDark" };
export function coverageTones(theme: Pick<AppTheme, "mode"> & { id?: string }): CoverageTones {
  return COVERAGE_TONES[(theme.id && HIGH_CONTRAST[theme.id]) || theme.mode];
}

/**
 * What a coverage seed looks like when a theme doesn't set it (design D1 per built-in theme): the
 * teal and magenta solids, magenta as partly's stripe, the muted import grey for not measured.
 */
export function coverageDefaults(theme: Pick<AppTheme, "mode"> & { id?: string }): Record<CoverageColorKey, string> {
  const t = coverageTones(theme);
  return {
    coverageCovered: hexOf(t.covered.solid),
    coverageMissed: hexOf(t.missed.solid),
    coveragePartial: hexOf(t.missed.solid),
    coverageNone: COVERAGE_NONE[theme.mode === "dark" ? 1 : 0],
  };
}

/**
 * The coverage tokens a theme sets (theme.ts holds the light / dark defaults): the high-contrast
 * built-ins write their own triples; a seed writes `solid` as is, `subtle` a tint of it on the panel
 * and `fg` moved until it reads on that tint (≥ 4.5 : 1).
 */
export function coverageTokens(theme: Pick<AppTheme, "mode" | "colors"> & { id?: string }): Record<string, string> {
  const c = theme.colors;
  const dark = theme.mode === "dark";
  const out: Record<string, string> = {};
  if (theme.id && HIGH_CONTRAST[theme.id]) {
    const t = coverageTones(theme);
    for (const st of ["covered", "missed"] as const) for (const part of ["solid", "subtle", "fg"] as const) out[`coverage.${st}.${part}`] = hexOf(t[st][part]);
    out["coverage.partial.solid"] = hexOf(t.missed.solid);
    out["coverage.partial.subtle"] = hexOf(t.missed.subtle);
  }
  const tint = (seed: string) => mix(c.background, seed, dark ? 0.24 : 0.14);
  for (const [key, st] of [["coverageCovered", "covered"], ["coverageMissed", "missed"]] as const) {
    const seed = c[key];
    if (!seed) continue;
    const subtle = tint(seed);
    out[`coverage.${st}.solid`] = seed;
    out[`coverage.${st}.subtle`] = subtle;
    out[`coverage.${st}.fg`] = ensureContrast(ensureContrast(seed, subtle, 4.5, c.text), c.background, 4.5, c.text);
    // partly keeps following "not covered" unless it has its own seed
    if (st === "missed" && !c.coveragePartial) {
      out["coverage.partial.solid"] = seed;
      out["coverage.partial.subtle"] = subtle;
    }
  }
  if (c.coveragePartial) {
    out["coverage.partial.solid"] = c.coveragePartial;
    out["coverage.partial.subtle"] = tint(c.coveragePartial);
  }
  if (c.coverageNone) out["coverage.none.solid"] = c.coverageNone;
  // Graphite's slate cards (R1): each seed lifted until it reads there (3 : 1), its tint on the card
  // and fg on that tint; the palette's card rules read these first and keep their own tones otherwise
  const card = GRAPHITE_CARD_BG[dark ? 1 : 0];
  const onCard = (st: string, seed: string) => {
    const solid = ensureContrast(seed, card, 3, "#ffffff");
    const subtle = mix(card, solid, 0.24);
    out[`card-coverage.${st}.solid`] = solid;
    out[`card-coverage.${st}.subtle`] = subtle;
    out[`card-coverage.${st}.fg`] = ensureContrast(solid, subtle, 4.5, "#ffffff");
  };
  if (c.coverageCovered) onCard("covered", c.coverageCovered);
  if (c.coverageMissed) onCard("missed", c.coverageMissed);
  const partial = c.coveragePartial ?? c.coverageMissed;
  if (partial) onCard("partial", partial);
  return out;
}

/** Gained / lost (F18) when a theme doesn't set them: blue and orange, by mode. */
export function deltaDefaults(theme: Pick<AppTheme, "mode">): Record<CoverageDeltaKey, string> {
  const t = COVERAGE_DELTA_TONES[theme.mode];
  return { coverageGained: hexOf(t.gained.solid), coverageLost: hexOf(t.lost.solid) };
}

/**
 * The gained / lost tokens a theme sets (theme.ts holds the defaults): `solid` the seed (the ▲ ▼ marks,
 * the row's edge), `subtle` its tint on the panel (the delta cell), `fg` moved until it reads on that
 * tint and on the panel (≥ 4.5 : 1: arrows in text).
 */
export function deltaTokens(theme: Pick<AppTheme, "mode" | "colors">): Record<string, string> {
  const c = theme.colors;
  const dark = theme.mode === "dark";
  const out: Record<string, string> = {};
  for (const [key, st] of [["coverageGained", "gained"], ["coverageLost", "lost"]] as const) {
    const seed = c[key];
    if (!seed) continue;
    const subtle = mix(c.background, seed, dark ? 0.24 : 0.14);
    out[`coverage.${st}.solid`] = seed;
    out[`coverage.${st}.subtle`] = subtle;
    out[`coverage.${st}.fg`] = ensureContrast(ensureContrast(seed, subtle, 4.5, c.text), c.background, 4.5, c.text);
  }
  return out;
}

/** `previewTag1` → `tag1`: the token group (`preview.tag1.fg` …) a seed writes. */
const PREVIEW_TOKEN: Record<PreviewColorKey, PreviewTone> = { previewConnected: "connected", previewStarting: "starting", previewFailed: "failed", previewTag1: "tag1", previewTag2: "tag2", previewTag3: "tag3", previewTag4: "tag4" };

/** What a Live preview seed looks like when a theme doesn't set it (theme.ts `preview.*`, PREVIEW_TONES). */
export function previewDefaults(theme: Pick<AppTheme, "mode">): Record<PreviewColorKey, string> {
  const t = PREVIEW_TONES[theme.mode];
  return Object.fromEntries(PREVIEW_COLOR_KEYS.map((k) => [k, hexOf(t[PREVIEW_TOKEN[k]].solid)])) as Record<PreviewColorKey, string>;
}

/**
 * The Live preview tokens a theme sets (only for the seeds it has): `solid` the seed (the dot),
 * `subtle` the chip's tint, `fg` the chip's text, moved until it reads on that tint (≥ 4.5 : 1).
 */
export function previewTokens(theme: Pick<AppTheme, "mode" | "colors">): Record<string, string> {
  const c = theme.colors;
  const dark = theme.mode === "dark";
  const out: Record<string, string> = {};
  for (const k of PREVIEW_COLOR_KEYS) {
    const seed = c[k];
    if (!seed) continue;
    const name = PREVIEW_TOKEN[k];
    const subtle = mix(c.background, seed, dark ? 0.22 : 0.14);
    out[`preview.${name}.solid`] = seed;
    out[`preview.${name}.subtle`] = subtle;
    out[`preview.${name}.fg`] = ensureContrast(ensureContrast(seed, subtle, 4.5, c.text), c.background, 4.5, c.text);
  }
  return out;
}

const PROJECT_TOKEN: Record<ProjectColorKey, ProjectTone> = { projectJira: "jira", projectLinear: "linear", projectClaude: "claude", projectParallel: "parallel", projectRunning: "running" };

/** What a Projects seed looks like when a theme doesn't set it (theme.ts `project.*`, PROJECT_TONES). */
export function projectDefaults(theme: Pick<AppTheme, "mode">): Record<ProjectColorKey, string> {
  const t = PROJECT_TONES[theme.mode];
  return Object.fromEntries(PROJECT_COLOR_KEYS.map((k) => [k, hexOf(t[PROJECT_TOKEN[k]].solid)])) as Record<ProjectColorKey, string>;
}

/** The Projects tokens a theme sets (only for the seeds it has): `solid` the icon, `subtle` the badge's tint, `fg` its text (≥ 4.5 : 1). */
export function projectTokens(theme: Pick<AppTheme, "mode" | "colors">): Record<string, string> {
  const c = theme.colors;
  const dark = theme.mode === "dark";
  const out: Record<string, string> = {};
  for (const k of PROJECT_COLOR_KEYS) {
    const seed = c[k];
    if (!seed) continue;
    const name = PROJECT_TOKEN[k];
    const subtle = mix(c.background, seed, dark ? 0.22 : 0.14);
    out[`project.${name}.solid`] = seed;
    out[`project.${name}.subtle`] = subtle;
    out[`project.${name}.fg`] = ensureContrast(ensureContrast(seed, subtle, 4.5, c.text), c.background, 4.5, c.text);
    // its solid holds text: the ground's colour or the text's, whichever reads
    if (name === "running") out["project.running.contrast"] = contrast(c.background, seed) >= contrast(c.text, seed) ? c.background : c.text;
  }
  return out;
}

const HTTP_TOKEN: Record<HttpColorKey, HttpTone> = { httpRead: "read", httpWrite: "write", httpDelete: "delete" };

/** What an API calls seed looks like when a theme doesn't set it (theme.ts `http.*`, HTTP_TONES). */
export function httpDefaults(theme: Pick<AppTheme, "mode">): Record<HttpColorKey, string> {
  const t = HTTP_TONES[theme.mode];
  return Object.fromEntries(HTTP_COLOR_KEYS.map((k) => [k, hexOf(t[HTTP_TOKEN[k]].solid)])) as Record<HttpColorKey, string>;
}

/** The API calls tokens a theme sets (only for the seeds it has): `solid` the seed, `subtle` the chip's tint, `fg` its text (≥ 4.5 : 1). */
export function httpTokens(theme: Pick<AppTheme, "mode" | "colors">): Record<string, string> {
  const c = theme.colors;
  const dark = theme.mode === "dark";
  const out: Record<string, string> = {};
  for (const k of HTTP_COLOR_KEYS) {
    const seed = c[k];
    if (!seed) continue;
    const name = HTTP_TOKEN[k];
    const subtle = mix(c.background, seed, dark ? 0.22 : 0.14);
    out[`http.${name}.solid`] = seed;
    out[`http.${name}.subtle`] = subtle;
    out[`http.${name}.fg`] = ensureContrast(ensureContrast(seed, subtle, 4.5, c.text), c.background, 4.5, c.text);
  }
  return out;
}

const CONTRACT_TOKEN: Record<ContractColorKey, ContractTone> = { contractHeld: "held", contractBroken: "broken", contractOpen: "open", contractTrusted: "trusted" };

/** What a Contracts seed looks like when a theme doesn't set it (theme.ts `contract.*`, CONTRACT_TONES). */
export function contractDefaults(theme: Pick<AppTheme, "mode">): Record<ContractColorKey, string> {
  const t = CONTRACT_TONES[theme.mode];
  return Object.fromEntries(CONTRACT_COLOR_KEYS.map((k) => [k, hexOf(t[CONTRACT_TOKEN[k]].solid)])) as Record<ContractColorKey, string>;
}

/** The Contracts tokens a theme sets (only for the seeds it has): `solid` the seed, `subtle` the badge's tint, `fg` its text (≥ 4.5 : 1). */
export function contractTokens(theme: Pick<AppTheme, "mode" | "colors">): Record<string, string> {
  const c = theme.colors;
  const dark = theme.mode === "dark";
  const out: Record<string, string> = {};
  for (const k of CONTRACT_COLOR_KEYS) {
    const seed = c[k];
    if (!seed) continue;
    const name = CONTRACT_TOKEN[k];
    const subtle = mix(c.background, seed, dark ? 0.22 : 0.14);
    out[`contract.${name}.solid`] = seed;
    out[`contract.${name}.subtle`] = subtle;
    out[`contract.${name}.fg`] = ensureContrast(ensureContrast(seed, subtle, 4.5, c.text), c.background, 4.5, c.text);
  }
  return out;
}

const DEBUG_TOKEN: Record<DebugColorKey, DebugTone> = { debugBreakpoint: "breakpoint", debugLogpoint: "logpoint", debugPaused: "paused" };

/** What a Debugger seed looks like when a theme doesn't set it (theme.ts `debug.*`, DEBUG_TONES). */
export function debugDefaults(theme: Pick<AppTheme, "mode">): Record<DebugColorKey, string> {
  const t = DEBUG_TONES[theme.mode];
  return Object.fromEntries(DEBUG_COLOR_KEYS.map((k) => [k, hexOf(t[DEBUG_TOKEN[k]].solid)])) as Record<DebugColorKey, string>;
}

/** The Debugger tokens a theme sets (only for the seeds it has): `solid` the mark, `subtle` a badge's or the paused bar's tint, `fg` its text (≥ 4.5 : 1). */
export function debugTokens(theme: Pick<AppTheme, "mode" | "colors">): Record<string, string> {
  const c = theme.colors;
  const dark = theme.mode === "dark";
  const out: Record<string, string> = {};
  for (const k of DEBUG_COLOR_KEYS) {
    const seed = c[k];
    if (!seed) continue;
    const name = DEBUG_TOKEN[k];
    const subtle = mix(c.background, seed, dark ? 0.22 : 0.14);
    out[`debug.${name}.solid`] = seed;
    out[`debug.${name}.subtle`] = subtle;
    out[`debug.${name}.fg`] = ensureContrast(ensureContrast(seed, subtle, 4.5, c.text), c.background, 4.5, c.text);
  }
  return out;
}

const NOTICE_TOKEN: Record<NoticeColorKey, NoticeKind> = { noticeDone: "done", noticeInfo: "info", noticeWarning: "warning", noticeFailed: "failed" };

/** What a Notifications seed looks like when a theme doesn't set it (theme.ts `notice.*`). */
export function noticeDefaults(theme: Pick<AppTheme, "mode" | "colors">): Record<NoticeColorKey, string> {
  const t = NOTICE_TONES[theme.mode];
  return { noticeDone: hexOf(t.done), noticeInfo: theme.colors.accent ?? SELECTION_BLUE[theme.mode], noticeWarning: hexOf(t.warning), noticeFailed: hexOf(t.failed) };
}

/** The Notifications tokens a theme sets (only for the seeds it has): the icon's colour, which a failure's card is tinted with too, kept visible on the background (≥ 3 : 1). */
export function noticeTokens(theme: Pick<AppTheme, "colors">): Record<string, string> {
  const c = theme.colors;
  return Object.fromEntries(NOTICE_COLOR_KEYS.flatMap((k) => (c[k] ? [[`notice.${NOTICE_TOKEN[k]}.solid`, ensureContrast(c[k], c.background, 3, c.text)]] : [])));
}

/** Find's tokens a theme sets (only for the seeds it has): the highlights, and the current match's text (white or near-black, whichever reads). */
export function findTokens(theme: Pick<AppTheme, "colors">): Record<string, string> {
  const { findMatch, findCurrent } = theme.colors;
  return {
    ...(findMatch ? { "find.match.solid": findMatch } : {}),
    ...(findCurrent ? { "find.current.solid": findCurrent, "find.current.contrast": contrast(FIND_CONTRAST, findCurrent) >= contrast("#ffffff", findCurrent) ? FIND_CONTRAST : "#ffffff" } : {}),
  };
}

/** The shapes' colours when a theme doesn't set them: the accent. */
export function shapeDefaults(theme: Pick<AppTheme, "mode" | "colors">): Record<ShapeColorKey, string> {
  const accent = theme.colors.accent ?? SELECTION_BLUE[theme.mode];
  return { edgeTop: accent, edgeCut: accent, filled: accent };
}

/**
 * The shape tokens a theme sets (only for the seeds it has; theme.ts points the rest at the accent).
 * The edges are taken as they are: the tab's fill and its bolder name mark it too.
 */
export function shapeTokens(theme: Pick<AppTheme, "colors">): Record<string, string> {
  const { edgeTop, edgeCut, filled, background } = theme.colors;
  const out: Record<string, string> = {};
  if (edgeTop) out["edge.top"] = edgeTop;
  if (edgeCut) out["edge.cut"] = edgeCut;
  if (filled) {
    const inks = ["#ffffff", isDark(background) ? background : "#0e1015"];
    out["filled.solid"] = filled;
    out["filled.contrast"] = inks.find((ink) => contrast(ink, filled) >= 4.5) ?? (contrast("#ffffff", filled) > contrast("#000000", filled) ? "#ffffff" : "#000000");
  }
  return out;
}

/** The default of any optional seed (the editor's swatch when a theme doesn't set it). */
export function optionalDefaults(theme: Pick<AppTheme, "mode" | "colors" | "exact"> & { id?: string }): Record<OptionalColorKey, string> {
  const lanes = Object.fromEntries(GRAPH_LANE_KEYS.map((k, i) => [k, GRAPH_LANES[theme.mode][i]!])) as Record<(typeof GRAPH_LANE_KEYS)[number], string>;
  return { accent: SELECTION_BLUE[theme.mode], ...shapeDefaults(theme), ...codeDefaults(theme), ...editorDefaults(theme), ...issueDefaults(theme), diffBase: theme.mode === "dark" ? "#b9a3f0" : "#6b3fc0", ...lanes, ...BLAME_AGES[theme.mode], ...testDefaults(theme), ...coverageDefaults(theme), ...deltaDefaults(theme), ...previewDefaults(theme), ...projectDefaults(theme), ...httpDefaults(theme), ...contractDefaults(theme), ...debugDefaults(theme), ...noticeDefaults(theme), ...FIND_COLORS };
}

/** The interface's shapes: square, round, or the logo's cut corners (shapes.css, tabs.css). */
export const THEME_SHAPES = ["simple", "round", "cut"] as const;
export type ThemeShape = (typeof THEME_SHAPES)[number];
export const DEFAULT_SHAPE: ThemeShape = "cut";
export const isShape = (v: unknown): v is ThemeShape => (THEME_SHAPES as readonly unknown[]).includes(v);

export interface AppTheme {
  id: string;
  label: string;
  mode: ThemeMode;
  colors: ThemeColors;
  /** The shape of tabs, switches, buttons, fields, messages and dialogs. Unset: DEFAULT_SHAPE. */
  shape?: ThemeShape;
  hint?: string;
  /** A built-in theme (not editable; duplicate it to change it). */
  builtIn?: boolean;
  /** The theme tokens themselves: nothing is overridden. */
  exact?: boolean;
  /** A plugin's theme (read-only, `plugin-<pluginId>.<themeId>`): the plugin that adds it. */
  plugin?: { id: string; name: string };
}

const DARK_SYNTAX = { keyword: oklch(0.8, 0.1, 300), type: oklch(0.8, 0.1, 175), string: oklch(0.82, 0.11, 55) };
const LIGHT_SYNTAX = { keyword: oklch(0.5, 0.13, 300), type: oklch(0.48, 0.1, 175), string: oklch(0.52, 0.12, 55) };

/** The built-in themes, dark first, in the order the picker shows them. */
export const BUILT_IN_THEMES: readonly AppTheme[] = [
  {
    id: "graphite",
    label: "Graphite",
    mode: "dark",
    hint: "The default dark",
    exact: true,
    colors: { background: "#18191d", sidebar: "#141518", text: "#e6e7ea", border: "#26282d", canvas: "#121316", code: "#121316", ...DARK_SYNTAX, name: "#e6e7ea", punctuation: "#828895", comment: "#9a9da4" },
  },
  {
    id: "midnight",
    label: "Midnight",
    mode: "dark",
    hint: "Deep blue-black",
    colors: { background: "#151b27", sidebar: "#10151f", text: "#dde4ef", border: "#243043", canvas: "#0f141d", code: "#0f141d", keyword: oklch(0.8, 0.11, 320), type: oklch(0.82, 0.1, 195), name: "#dde4ef", string: oklch(0.84, 0.11, 75), punctuation: "#6b7891", comment: "#8591a7" },
  },
  {
    id: "cocoa",
    label: "Cocoa",
    mode: "dark",
    hint: "Warm brown dark",
    colors: { background: "#1f1a17", sidebar: "#1a1512", text: "#ece3d9", border: "#352d27", canvas: "#181310", code: "#181310", keyword: oklch(0.78, 0.11, 350), type: oklch(0.8, 0.09, 150), name: "#ece3d9", string: oklch(0.84, 0.11, 85), punctuation: "#85776a", comment: "#a39383" },
  },
  {
    id: "black",
    label: "High contrast dark",
    mode: "dark",
    hint: "White on black",
    colors: { background: "#000000", sidebar: "#000000", text: "#ffffff", border: "#5a5a5a", canvas: "#000000", code: "#000000", keyword: oklch(0.85, 0.13, 300), type: oklch(0.87, 0.12, 175), name: "#ffffff", string: oklch(0.88, 0.12, 70), punctuation: "#b0b0b0", comment: "#bdbdbd" },
  },
  {
    id: "pervidere",
    label: "Pervidere",
    mode: "dark",
    hint: "The logo's greens on deep green",
    colors: { background: "#0f2a2d", sidebar: "#081b1e", text: "#e8f3f0", border: "#21464a", canvas: "#0b2225", code: "#0b2225", accent: "#00c9a7", edgeTop: "#86efac", edgeCut: "#00c9a7", filled: "#006b50", keyword: "#2bd9ba", type: "#8cc8f2", name: "#e8f3f0", string: "#a5efbf", punctuation: "#7c9c9a", comment: "#8aaba6" },
  },
  {
    id: "paper",
    label: "Paper",
    mode: "light",
    hint: "The default light",
    exact: true,
    colors: { background: "#ffffff", sidebar: "#efeeea", text: "#1f1e1c", border: "#e2e0da", canvas: "#f3f2ee", code: "#f7f6f3", ...LIGHT_SYNTAX, name: "#1f1e1c", punctuation: "#a3a097", comment: "#6b6964" },
  },
  {
    id: "snow",
    label: "Snow",
    mode: "light",
    hint: "Cool white",
    colors: { background: "#ffffff", sidebar: "#f2f5f9", text: "#18202c", border: "#dce2ea", canvas: "#f4f6f9", code: "#fbfcfd", keyword: oklch(0.5, 0.15, 310), type: oklch(0.5, 0.11, 190), name: "#18202c", string: oklch(0.52, 0.13, 50), punctuation: "#8a94a3", comment: "#677181" },
  },
  {
    id: "sepia",
    label: "Sepia",
    mode: "light",
    hint: "Warm cream",
    colors: { background: "#fbf5ea", sidebar: "#f1e8d7", text: "#3a2f23", border: "#e3d5be", canvas: "#f4ecdd", code: "#f8f1e4", keyword: oklch(0.5, 0.13, 340), type: oklch(0.48, 0.1, 160), name: "#3a2f23", string: oklch(0.52, 0.12, 60), punctuation: "#9c8b74", comment: "#76664f" },
  },
  {
    id: "ink",
    label: "High contrast light",
    mode: "light",
    hint: "Black on white",
    colors: { background: "#ffffff", sidebar: "#ffffff", text: "#000000", border: "#5e5e5e", canvas: "#ffffff", code: "#ffffff", keyword: oklch(0.42, 0.18, 300), type: oklch(0.4, 0.12, 190), name: "#000000", string: oklch(0.42, 0.14, 45), punctuation: "#4a4a4a", comment: "#555555" },
  },
  {
    id: "pervidere-light",
    label: "Pervidere light",
    mode: "light",
    hint: "The logo's greens on white",
    colors: { background: "#ffffff", sidebar: "#e9f3ef", text: "#092f2c", border: "#c9ddd6", canvas: "#f5faf8", code: "#ffffff", accent: "#006b50", edgeTop: "#00ad83", edgeCut: "#006b50", filled: "#006b50", keyword: "#00755a", type: "#1c5f9c", name: "#092f2c", string: "#3b6b1e", punctuation: "#587069", comment: "#54736c" },
  },
];

export const DEFAULT_THEME: Record<ThemeMode, string> = { dark: "graphite", light: "paper" };

const SELECTION_BLUE: Record<ThemeMode, string> = { dark: oklch(0.72, 0.16, 262), light: oklch(0.52, 0.21, 262) };

/**
 * The Git panel's 8 lane colours (design §4, D7): hues that skip the selection blue, in an order
 * where neighbouring lanes differ; light `oklch(0.50 0.14 h)`, dark `oklch(0.77 0.13 h)`.
 */
export const GRAPH_LANES: Record<ThemeMode, readonly string[]> = {
  light: ["#2f751d", "#a43b38", "#00768f", "#974d00", "#764aa2", "#007b5f", "#983c75", "#776300"],
  dark: ["#86c878", "#fc928a", "#1acae2", "#eda253", "#c79ef7", "#3ccfaf", "#ef91c7", "#c8b648"],
};

/** `kind.serverAction.solid` → `--chakra-colors-kind-server-action-solid`. */
const cssVar = (path: string) => `--chakra-colors-${path.replace(/\./g, "-").replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;

/** `color` moved toward `toward` until it reads at `ratio` against `on` (or as far as it goes). */
export function ensureContrast(color: string, on: string, ratio: number, toward: string): string {
  if (contrast(color, on) >= ratio) return color;
  for (let t = 0.05; t <= 1.0001; t += 0.05) {
    const c = mix(color, toward, t);
    if (contrast(c, on) >= ratio) return c;
  }
  return toward;
}

/** Every token a theme sets, by token path (`fg.muted`), derived from its seeds. */
export function themeTokens(theme: Pick<AppTheme, "mode" | "colors">): Record<string, string> {
  const c = theme.colors;
  const dark = theme.mode === "dark";
  const bg = c.background;
  const fg = c.text;
  const raised = (t: number) => mix(bg, fg, t);
  const cardBg = dark ? raised(0.045) : mix(bg, "#ffffff", 0.6);
  const blue = c.accent ?? SELECTION_BLUE[theme.mode];
  return {
    bg: bg,
    "bg.panel": bg,
    "bg.subtle": raised(0.025),
    "bg.muted": raised(0.06),
    "bg.emphasized": raised(0.1),
    fg: fg,
    "fg.muted": ensureContrast(mix(fg, bg, 0.22), bg, 7, fg),
    "fg.subtle": ensureContrast(mix(fg, bg, 0.36), bg, 4.5, fg),
    "fg.disabled": mix(fg, bg, 0.62),
    border: c.border,
    "border.muted": mix(c.border, bg, 0.3),
    "border.subtle": mix(c.border, bg, 0.3),
    "border.emphasized": mix(c.border, fg, 0.1),
    "gray.emphasized": mix(c.border, fg, 0.15),
    "shell.bg": c.sidebar,
    "shell.border": c.border,
    "panel.bg": bg,
    "canvas.bg": c.canvas,
    "canvas.grid": mix(c.canvas, fg, 0.03),
    "canvas.dot": mix(c.canvas, fg, dark ? 0.12 : 0.2),
    "card.bg": cardBg,
    "card.bgSelected": mix(cardBg, fg, 0.05),
    "card.frame": mix(c.canvas, bg, 0.6),
    "card.border": ensureContrast(mix(c.border, fg, 0.3), c.canvas, 3, fg),
    "selection.rowBg": mix(bg, blue, dark ? 0.16 : 0.1),
    "selection.treeRow": mix(bg, blue, dark ? 0.3 : 0.2),
    // lanes stay readable (lines need 3 : 1) on any theme, custom and contributed ones too
    ...Object.fromEntries(GRAPH_LANES[theme.mode].map((lane, i) => [`graph.${i + 1}`, ensureContrast(lane, bg, 3, fg)])),
    "syntax.name": c.name,
    "syntax.type": c.type,
    "syntax.literal": c.string,
    "syntax.keyword": c.keyword,
    "syntax.punct": c.punctuation,
    "syntax.comment": c.comment,
    "syntax.bg": c.code,
    ...Object.fromEntries(Object.entries(codeColors(theme)).map(([k, v]) => [`syntax.${k}`, v])),
    "editor.selection": editorColors(theme).editorSelection,
    "editor.selectionInactive": editorColors(theme).editorSelectionInactive,
  };
}

/**
 * The accent tokens a theme sets (only with an `accent` seed): the primary action's palette and the
 * interface's selection. A line or ring needs 3 : 1 on the panels, text 4.5 : 1 on its tint.
 */
export function accentTokens(theme: Pick<AppTheme, "mode" | "colors">): Record<string, string> {
  const c = theme.colors;
  if (!c.accent) return {};
  const dark = theme.mode === "dark";
  const solid = ensureContrast(c.accent, c.background, 3, c.text);
  const subtle = mix(c.background, c.accent, dark ? 0.16 : 0.08);
  const ink = dark ? c.background : "#ffffff";
  return {
    "accent.solid": solid,
    "accent.contrast": contrast(ink, solid) >= 4.5 ? ink : contrast("#ffffff", solid) > contrast("#0e1015", solid) ? "#ffffff" : "#0e1015",
    "accent.fg": ensureContrast(ensureContrast(c.accent, subtle, 4.5, c.text), c.background, 4.5, c.text),
    "accent.subtle": subtle,
    "accent.muted": mix(c.background, c.accent, dark ? 0.28 : 0.16),
    "accent.emphasized": mix(c.background, c.accent, dark ? 0.4 : 0.26),
    "accent.focusRing": solid,
    "selection.solid": solid,
    "selection.related": mix(c.background, solid, 0.7),
    "selection.ring": `color-mix(in srgb, ${solid} ${dark ? 22 : 18}%, transparent)`,
  };
}

/** A theme's CSS variables (none for an exact one). */
export function themeVariables(theme: AppTheme): Record<string, string> {
  if (theme.exact) return {};
  return Object.fromEntries(Object.entries({ ...themeTokens(theme), ...accentTokens(theme), ...shapeTokens(theme), ...issueTokens(theme), ...testTokens(theme), ...coverageTokens(theme), ...deltaTokens(theme), ...previewTokens(theme), ...projectTokens(theme), ...httpTokens(theme), ...contractTokens(theme), ...debugTokens(theme), ...noticeTokens(theme), ...findTokens(theme) }).map(([k, v]) => [cssVar(k), v]));
}

/** A colour that has to be read on another, and how well: WCAG contrast. */
export interface ReadCheck {
  fg: keyof ThemeColors;
  bg: keyof ThemeColors;
  min: number;
  what: string;
}
const fieldLabel = (key: keyof ThemeColors) => THEME_COLOR_FIELDS.find((f) => f.key === key)!.label;

/** What must read on what, for the colours that are set. */
export function readChecks(colors: ThemeColors): ReadCheck[] {
  const onCode = (fg: keyof ThemeColors): ReadCheck => ({ fg, bg: "code", min: 4.5, what: `${fieldLabel(fg)} on code` });
  return [
    { fg: "text", bg: "background", min: 4.5, what: "Text on panels" },
    { fg: "text", bg: "sidebar", min: 4.5, what: "Text on the toolbar" },
    ...(["keyword", "type", "name", "string"] as const).map(onCode),
    ...CODE_COLOR_KEYS.filter((k) => colors[k]).map(onCode),
    { fg: "comment", bg: "code", min: 3, what: "Comments on code" },
    // a pill's text is moved until it reads, but a band too close to the text can't be fixed for it
    ...(colors.issueHeader ? [{ fg: "text", bg: "issueHeader", min: 4.5, what: "Text on the ticket header" } as const] : []),
  ];
}

/** Nearer than this in OKLab, two code colours look the same (the closest pair of a built-in theme is 0.07). */
const ALIKE = 0.05;
/** The main code colours that can't be told apart, by pairs. */
export function alikeCodeColors(colors: ThemeColors): [keyof ThemeColors, keyof ThemeColors][] {
  const keys = ["keyword", "type", "name", "string"] as const;
  return keys.flatMap((a, i) => keys.slice(i + 1).filter((b) => distance(colors[a], colors[b]) < ALIKE).map((b): [keyof ThemeColors, keyof ThemeColors] => [a, b]));
}

/** What a theme does badly, worst first: text that doesn't read on its ground, code colours that look the same. */
export function themeWarnings(colors: ThemeColors): string[] {
  const out: string[] = [];
  for (const c of readChecks(colors)) {
    const r = contrast(colors[c.fg]!, colors[c.bg]!);
    if (r < c.min) out.push(`${c.what}: ${r.toFixed(1)} : 1 (needs ${c.min})`);
  }
  for (const [a, b] of alikeCodeColors(colors)) out.push(`${fieldLabel(a)} and ${fieldLabel(b).toLowerCase()} look the same in code`);
  return out;
}

// ---- custom themes ---------------------------------------------------------------------------

const K = { theme: "pervidere.theme", sync: "pervidere.themeSync", light: "pervidere.themeLight", dark: "pervidere.themeDark", custom: "pervidere.customThemes", legacyMode: "pervidere.colorMode", plugins: "pervidere.pluginThemes" } as const;

function readJson<T>(key: string, fallback: T, valid: (v: unknown) => v is T): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    let v: unknown = raw;
    try {
      v = JSON.parse(raw);
    } catch {
      // a raw string (written before JSON)
    }
    return valid(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage full or unavailable: applied for this session only
  }
}

const isString = (v: unknown): v is string => typeof v === "string";
const isBool = (v: unknown): v is boolean => typeof v === "boolean";

/** A theme read from storage or a pasted file, checked and normalised; undefined when it isn't one. */
export function toAppTheme(v: unknown, id?: string): AppTheme | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as Record<string, unknown>;
  const colors = o.colors as Record<string, unknown> | undefined;
  if (!colors || typeof colors !== "object") return undefined;
  const out = {} as ThemeColors;
  for (const k of THEME_COLOR_KEYS) {
    const value = colors[k];
    if (!isString(value) || !isHex(value)) return undefined;
    out[k] = normalizeHex(value);
  }
  for (const k of OPTIONAL_COLOR_KEYS) {
    const value = colors[k];
    if (isString(value) && isHex(value)) out[k] = normalizeHex(value);
  }
  const label = isString(o.label) && o.label.trim() ? o.label.trim().slice(0, 40) : "Custom theme";
  const mode: ThemeMode = o.mode === "light" || o.mode === "dark" ? o.mode : isDark(out.background) ? "dark" : "light";
  return { id: id ?? (isString(o.id) && /^custom-[a-z0-9]+$/.test(o.id) ? o.id : newThemeId()), label, mode, colors: out, ...(isShape(o.shape) ? { shape: o.shape } : {}) };
}

export const newThemeId = () => `custom-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A theme as a file to share: `{ "label", "mode", "shape", "colors" }`, the format `parseThemeFile` reads. */
export function themeFile(theme: AppTheme): string {
  return JSON.stringify({ $schema: "pervidere-theme/1", label: theme.label, mode: theme.mode, shape: theme.shape, colors: theme.colors }, null, 2);
}

/** JSON with comments and trailing commas (VS Code's theme files) → JSON. */
export function stripJsonc(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"') {
      // a string, escapes and all
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
    } else out += ch;
  }
  return out.replace(/,(\s*[}\]])/g, "$1");
}

/** `#rgb`, `#rrggbb` or `#rrggbbaa` (alpha dropped) → `#rrggbb`; anything else undefined. */
/** A VS Code colour on a ground: `#rrggbbaa` mixed into it by its alpha, a solid one as it is. */
const over = (ground: string, v: unknown): string | undefined => {
  if (!isString(v)) return undefined;
  const m = /^#([0-9a-f]{6})([0-9a-f]{2})$/i.exec(v.trim());
  return m ? mix(ground, `#${m[1]!.toLowerCase()}`, parseInt(m[2]!, 16) / 255) : solidHex(v);
};

export const solidHex = (v: unknown): string | undefined => {
  if (!isString(v)) return undefined;
  const m = /^#([0-9a-f]{6})[0-9a-f]{2}$/i.exec(v.trim());
  const hex = m ? `#${m[1]}` : v.trim();
  return isHex(hex) && hex.startsWith("#") ? normalizeHex(hex) : undefined;
};

/** The built-in a theme's missing colours come from: its mode's default. */
const baseFor = (mode: ThemeMode) => BUILT_IN_THEMES.find((t) => t.id === DEFAULT_THEME[mode])!;

/** A VS Code colour theme (`colors` + `tokenColors`) as our seeds; undefined when it isn't one. */
const definedOnly = <T extends Record<string, string | undefined>>(o: T): Partial<Record<keyof T, string>> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<Record<keyof T, string>>;

export function fromVsCodeTheme(v: unknown): AppTheme | undefined {
  if (!v || typeof v !== "object") return undefined;
  const o = v as { name?: unknown; type?: unknown; colors?: Record<string, unknown>; tokenColors?: unknown };
  const colors = o.colors && typeof o.colors === "object" ? o.colors : undefined;
  const tokens = Array.isArray(o.tokenColors) ? (o.tokenColors as { scope?: unknown; settings?: { foreground?: unknown } }[]) : undefined;
  if (!colors && !tokens) return undefined;
  // not ours: VS Code's keys have dots
  if (colors && !Object.keys(colors).some((k) => k.includes("."))) return undefined;
  const c = (...keys: string[]) => keys.map((k) => solidHex(colors?.[k])).find(Boolean);
  // a token colour: the first rule whose scope starts with one of these
  const scopeColor = (...wanted: string[]) => {
    for (const w of wanted)
      for (const rule of tokens ?? []) {
        const scopes = isString(rule.scope) ? rule.scope.split(",") : Array.isArray(rule.scope) ? rule.scope.filter(isString) : [];
        if (scopes.some((s) => s.trim() === w || s.trim().startsWith(`${w}.`))) {
          const fg = solidHex(rule.settings?.foreground);
          if (fg) return fg;
        }
      }
    return undefined;
  };
  const editorBg = c("editor.background");
  const mode: ThemeMode = o.type === "light" || o.type === "hc-light" ? "light" : o.type === "dark" || o.type === "hc-black" || o.type === "vs-dark" ? "dark" : editorBg && !isDark(editorBg) ? "light" : "dark";
  const base = baseFor(mode).colors;
  const background = c("sideBar.background", "editor.background", "panel.background") ?? base.background;
  const text = c("foreground", "editor.foreground", "sideBar.foreground") ?? base.text;
  const code = editorBg ?? background;
  const theme: AppTheme = {
    id: newThemeId(),
    label: isString(o.name) && o.name.trim() ? o.name.trim().slice(0, 40) : "Imported theme",
    mode,
    colors: {
      background,
      sidebar: c("activityBar.background", "titleBar.activeBackground", "tab.inactiveBackground", "editorGroupHeader.tabsBackground") ?? mix(background, mode === "dark" ? "#000000" : text, 0.06),
      text,
      border: c("panel.border", "sideBar.border", "editorGroup.border", "contrastBorder") ?? mix(background, text, 0.14),
      canvas: code,
      code,
      keyword: scopeColor("keyword", "storage.type", "storage") ?? base.keyword,
      type: scopeColor("entity.name.type", "support.type", "entity.name.class", "entity.name.tag") ?? base.type,
      name: scopeColor("variable", "variable.other", "meta.object-literal.key") ?? c("editor.foreground") ?? text,
      string: scopeColor("string", "constant.numeric") ?? base.string,
      punctuation: scopeColor("punctuation", "meta.brace", "keyword.operator") ?? mix(text, code, 0.45),
      comment: scopeColor("comment", "punctuation.definition.comment") ?? mix(text, code, 0.4),
      // the finer code colours, when the theme has them (else derived like any theme's)
      ...definedOnly({
        function: scopeColor("entity.name.function", "support.function", "meta.function-call"),
        property: scopeColor("variable.other.property", "variable.other.object.property", "meta.object-literal.key", "support.type.property-name"),
        number: scopeColor("constant.numeric"),
        constant: scopeColor("constant.language"),
        operator: scopeColor("keyword.operator"),
        parameter: scopeColor("variable.parameter"),
        global: scopeColor("variable.other.constant"),
        // its selection (a see-through one laid on the code background)
        editorSelection: over(code, colors?.["editor.selectionBackground"]),
        editorSelectionInactive: over(code, colors?.["editor.inactiveSelectionBackground"]),
      }),
    },
  };
  return theme;
}

/**
 * A pasted or opened theme file → a new custom theme, or why not. Ours (`themeFile`), with any
 * missing colour taken from its mode's default theme, or a VS Code colour theme.
 */
export function parseThemeFile(text: string): { theme: AppTheme; filled: string[] } | { error: string } {
  let v: unknown;
  try {
    v = JSON.parse(stripJsonc(text));
  } catch {
    return { error: "Not a theme file: it isn't JSON" };
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return { error: "Not a theme file" };
  const vs = fromVsCodeTheme(v);
  if (vs) return { theme: vs, filled: [] };
  const o = v as { colors?: Record<string, unknown>; mode?: unknown };
  const given = o.colors && typeof o.colors === "object" ? o.colors : {};
  const known = THEME_COLOR_KEYS.filter((k) => solidHex(given[k]));
  if (!known.length) return { error: `No colours found: a theme file has "colors" with ${THEME_COLOR_KEYS.slice(0, 4).join(", ")}…, or is a VS Code colour theme` };
  const background = solidHex(given.background);
  const mode: ThemeMode = o.mode === "light" || o.mode === "dark" ? o.mode : background ? (isDark(background) ? "dark" : "light") : "dark";
  const base = baseFor(mode).colors;
  const filled = THEME_COLOR_KEYS.filter((k) => !solidHex(given[k]));
  const colors = Object.fromEntries(THEME_COLOR_KEYS.map((k) => [k, solidHex(given[k]) ?? base[k]])) as unknown as ThemeColors;
  // issue, base-branch and test colours are optional: kept when given, left to the defaults when not
  for (const k of OPTIONAL_COLOR_KEYS) {
    const hex = solidHex(given[k]);
    if (hex) colors[k] = hex;
  }
  return { theme: toAppTheme({ ...(v as object), mode, colors }, newThemeId())!, filled };
}

// ---- the chosen theme -------------------------------------------------------------------------

export interface ThemeState {
  /** Themes the plugins that are on add (A9: their cache is read at start, so no flash). */
  contributed: AppTheme[];
  /** The theme picked (used unless following the system). */
  id: string;
  sync: boolean;
  light: string;
  dark: string;
  custom: AppTheme[];
  /** The theme in use. */
  active: AppTheme;
}

const listeners = new Set<() => void>();
let state: ThemeState | undefined;

const systemDark = () => typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;

/** A plugin theme's id (A9): `plugin-<pluginId>.<themeId>`, splitting one way (a plugin id has no dot). */
export const PLUGIN_THEME_ID = /^plugin-[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9.-]*$/;

/** A contributed theme, checked like a stored one (only hex colours reach a stylesheet), or undefined. */
function toPluginTheme(v: unknown): AppTheme | undefined {
  const o = v as { id?: unknown; plugin?: { id?: unknown; name?: unknown } } | undefined;
  if (!o || !isString(o.id) || !PLUGIN_THEME_ID.test(o.id)) return undefined;
  const p = o.plugin;
  if (!p || !isString(p.id) || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(p.id) || !isString(p.name)) return undefined;
  const t = toAppTheme(v, o.id);
  return t && { ...t, plugin: { id: p.id, name: p.name.slice(0, 60) } };
}

const storedTheme = ({ id, label, mode, colors, shape }: AppTheme) => ({ id, label, mode, colors, shape });
const storedPluginTheme = ({ id, label, mode, colors, shape, plugin }: AppTheme) => ({ id, label, mode, colors, shape, plugin });

function readState(): Omit<ThemeState, "active"> {
  const contributed = readJson<unknown[]>(K.plugins, [], Array.isArray)
    .map(toPluginTheme)
    .filter((t): t is AppTheme => !!t);
  const custom = readJson<unknown[]>(K.custom, [], Array.isArray)
    .map((t) => toAppTheme(t))
    .filter((t): t is AppTheme => !!t);
  // before themes: a light / dark switch
  const legacy = readJson<string>(K.legacyMode, "dark", isString) === "light" ? "paper" : "graphite";
  return {
    id: readJson(K.theme, legacy, isString),
    sync: readJson(K.sync, false, isBool),
    light: readJson(K.light, DEFAULT_THEME.light, isString),
    dark: readJson(K.dark, DEFAULT_THEME.dark, isString),
    custom,
    contributed,
  };
}

/** The plugin themes in use, for `allThemes` callers that only pass the custom list. */
let contributedNow: readonly AppTheme[] = [];

/** Every theme: built-ins, then the plugins' (those that are on), then custom ones. */
export const allThemes = (custom: readonly AppTheme[], contributed: readonly AppTheme[] = contributedNow): AppTheme[] => [...BUILT_IN_THEMES, ...contributed, ...custom];

function resolve(s: Omit<ThemeState, "active">): AppTheme {
  const all = allThemes(s.custom, s.contributed);
  const find = (id: string) => all.find((t) => t.id === id);
  if (s.sync) {
    const mode: ThemeMode = systemDark() ? "dark" : "light";
    const t = find(mode === "dark" ? s.dark : s.light);
    return t && t.mode === mode ? t : find(DEFAULT_THEME[mode])!;
  }
  return find(s.id) ?? find(DEFAULT_THEME.dark)!;
}

const STYLE_ID = "pv-app-theme";

/** What index.html's inline script paints before the app loads (no flash of the wrong ground). */
const BOOT_KEY = "pervidere.themeBoot";

/** The boot hint: the theme in use, and following the system, each mode's (index.html picks by the OS). */
function writeBoot(s: ThemeState) {
  const all = allThemes(s.custom, s.contributed);
  const bgOf = (id: string, mode: ThemeMode) => (all.find((t) => t.id === id && t.mode === mode) ?? all.find((t) => t.id === DEFAULT_THEME[mode])!).colors.sidebar;
  const boot = JSON.stringify({ mode: s.active.mode, bg: s.active.colors.sidebar, ...(s.sync ? { light: bgOf(s.light, "light"), dark: bgOf(s.dark, "dark") } : {}) });
  try {
    if (localStorage.getItem(BOOT_KEY) !== boot) localStorage.setItem(BOOT_KEY, boot);
  } catch {
    // no storage: the next load starts dark
  }
}

const cssLines = (vars: Record<string, string>) => Object.entries(vars).map(([k, v]) => `  ${k}: ${v};`).join("\n");

/**
 * Where an accent's selection applies: everywhere but the diagram, which keeps its palette's blue. The
 * palettes also set `selection.*` on <html> (`html.dark[data-palette]`, after the theme), so these rules
 * carry the attribute three times: twice only ties with a palette in dark, and the later rule wins.
 */
export function accentRules(theme: AppTheme): string[] {
  const vars = Object.entries(accentTokens(theme)).filter(([k]) => k.startsWith("selection."));
  if (!vars.length) return [];
  const html = `html[data-theme="${theme.id.replace(/"/g, "")}"][data-theme]`;
  return [
    `${inTokenScopes(`${html}[data-theme]`)} {\n${cssLines(Object.fromEntries(vars.map(([k, v]) => [cssVar(k), v])))}\n}`,
    ...diagramSelections(theme.mode).map(([id, own]) => `${html}${id === DEFAULT_DIAGRAM_PALETTE ? "[data-theme]" : `[data-theme][data-palette="${id}"]`} :is(.pv-canvas, .react-flow) {\n${cssLines(own)}\n}`),
  ];
}

function apply(theme: AppTheme) {
  const root = document.documentElement;

  root.classList.toggle("dark", theme.mode === "dark");
  root.classList.toggle("light", theme.mode === "light");
  if (root.style) root.style.backgroundColor = theme.colors.sidebar;
  // the cut corners are the styles' own; the other shapes hang on this
  const shape = theme.shape ?? DEFAULT_SHAPE;
  if (shape === "cut") root.removeAttribute("data-shape");
  else root.setAttribute("data-shape", shape);
  let style = document.getElementById(STYLE_ID);
  if (!style) {
    style = document.createElement("style");
    style.id = STYLE_ID;
    // before the diagram palettes' (same specificity: theirs win on the canvas)
    const palettes = document.getElementById("pv-diagram-palettes");
    if (palettes) palettes.before(style);
    else document.head.appendChild(style);
  }
  const vars = themeVariables(theme);
  if (theme.exact) {
    root.removeAttribute("data-theme");
    if (style.textContent) style.textContent = "";
  } else {
    root.setAttribute("data-theme", theme.id);
    const sel = inTokenScopes(`html[data-theme="${theme.id.replace(/"/g, "")}"]`);
    const text = [`${sel} {\n${cssLines(vars)}\n}`, ...accentRules(theme)].join("\n");
    if (style.textContent !== text) style.textContent = text;
  }
}

function commit(next: Omit<ThemeState, "active">) {
  pending = undefined;
  const prev = state;
  contributedNow = next.contributed;
  state = { ...next, active: resolve(next) };
  apply(state.active);
  writeBoot(state);
  if (prev) for (const l of listeners) l();
}

let watching = false;
function watchSystem() {
  if (watching || typeof matchMedia !== "function") return;
  watching = true;
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (state?.sync) commit(state);
  });
}

/** Applies the stored theme (call once at startup, after the stored settings are loaded). */
export function applyStoredAppTheme() {
  state = undefined;
  commit(readState());
  watchSystem();
}

const current = (): ThemeState => {
  if (!state) applyStoredAppTheme();
  return state!;
};

/**
 * The plugins' themes (A9): replaces the list, writes its cache (`pervidere.pluginThemes`, exactly the
 * applied list: the master switch passes []), re-resolves the theme in use (a plugin turned off
 * falls back for display; its pick is kept) and re-renders every reader.
 */
export function setContributedThemes(themes: readonly AppTheme[]) {
  const s = current();
  const contributed = themes.map(toPluginTheme).filter((t): t is AppTheme => !!t);
  writeJson(K.plugins, contributed.map(storedPluginTheme));
  commit({ ...s, contributed });
}

/** Picks a theme. Following the system, it becomes that mode's theme (and shows if the mode is on). */
export function setAppTheme(id: string) {
  const s = current();
  const theme = allThemes(s.custom).find((t) => t.id === id);
  if (!theme) return;
  writeJson(K.theme, id);
  const next = { ...s, id };
  if (s.sync) {
    next[theme.mode] = id;
    writeJson(theme.mode === "dark" ? K.dark : K.light, id);
  }
  commit(next);
}

/** Picks the theme a mode uses while following the system. */
export function setModeTheme(mode: ThemeMode, id: string) {
  const s = current();
  const theme = allThemes(s.custom).find((t) => t.id === id);
  if (!theme || theme.mode !== mode) return;
  writeJson(mode === "dark" ? K.dark : K.light, id);
  commit({ ...s, [mode]: id });
}

/** Follows the system's light / dark (with the chosen theme for each), or not. */
export function setThemeSync(on: boolean) {
  const s = current();
  writeJson(K.sync, on);
  // the theme in use becomes its mode's choice, so turning it on changes nothing until the system does
  const next = { ...s, sync: on };
  if (on) {
    next[s.active.mode] = s.active.id;
    writeJson(s.active.mode === "dark" ? K.dark : K.light, s.active.id);
  } else {
    next.id = s.active.id;
    writeJson(K.theme, s.active.id);
  }
  commit(next);
}

/** Adds or updates a custom theme (applied at once when it's the one in use). */
export function saveCustomTheme(theme: AppTheme) {
  const s = current();
  const t: AppTheme = { ...theme, builtIn: false, exact: false, mode: isDark(theme.colors.background) ? "dark" : "light" };
  const custom = s.custom.some((c) => c.id === t.id) ? s.custom.map((c) => (c.id === t.id ? t : c)) : [...s.custom, t];
  writeJson(K.custom, custom.map(storedTheme));
  commit({ ...s, custom });
}

let pending: AppTheme | undefined;
let frame = 0;
/**
 * Shows a custom theme's colours while they're being picked: applied at most once a frame, nothing
 * stored or re-rendered (`saveCustomTheme` does that, `endThemePreview` goes back).
 */
export function previewCustomTheme(theme: AppTheme) {
  pending = { ...theme, mode: isDark(theme.colors.background) ? "dark" : "light" };
  if (frame) return;
  const run = () => {
    frame = 0;
    if (pending) apply(pending);
    pending = undefined;
  };
  frame = typeof requestAnimationFrame === "function" ? requestAnimationFrame(run) : (run(), 0);
}

/** Ends a preview without storing it: the theme in use shows as it's stored. */
export function endThemePreview() {
  pending = undefined;
  apply(current().active);
}

/** Removes a custom theme; if it was in use, its mode's default takes over. */
export function deleteCustomTheme(id: string) {
  const s = current();
  const gone = s.custom.find((c) => c.id === id);
  if (!gone) return;
  if (pending?.id === id) pending = undefined;
  const custom = s.custom.filter((c) => c.id !== id);
  writeJson(K.custom, custom.map(storedTheme));
  const next = { ...s, custom };
  const fallback = DEFAULT_THEME[gone.mode];
  if (next.id === id) {
    next.id = fallback;
    writeJson(K.theme, fallback);
  }
  if (next.light === id) {
    next.light = DEFAULT_THEME.light;
    writeJson(K.light, DEFAULT_THEME.light);
  }
  if (next.dark === id) {
    next.dark = DEFAULT_THEME.dark;
    writeJson(K.dark, DEFAULT_THEME.dark);
  }
  commit(next);
}

/** A copy of any theme as a new custom one (not saved). */
export function duplicateTheme(theme: AppTheme, label = `${theme.label} copy`): AppTheme {
  return { id: newThemeId(), label, mode: theme.mode, colors: { ...theme.colors }, ...(theme.shape ? { shape: theme.shape } : {}) };
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

/** The themes and the choice, re-rendering when either changes. */
export const useAppThemes = (): ThemeState => useSyncExternalStore(subscribe, current);

/** The themes and the choice (outside React). */
export const getThemeState = (): ThemeState => current();

/** The theme in use (outside React). */
export const getAppTheme = (): AppTheme => current().active;

/** Subscribes to theme changes (outside React); returns the unsubscribe. */
export const onAppThemeChange = subscribe;
