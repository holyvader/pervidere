import { createSystem, defaultConfig, defineConfig } from "@chakra-ui/react";
import { textPx } from "./textSize.ts";
import { KIND_HUES, paperTokens } from "./diagramPalettes.ts";
import { BLAME_AGES, GRAPH_LANES } from "./appThemes.ts";
import { EASE, MOTION, motionVars, motionVarsReduced } from "./motion.ts";
import { CONTRACT_TONES, type ContractTone, DEBUG_TONES, type DebugTone, FIND_COLORS, FIND_CONTRAST, NOTICE_TONES, type NoticeKind, COVERAGE_DELTA_TONES, COVERAGE_NONE, COVERAGE_TONES, DIFF_TONES, HTTP_TONES, type HttpTone, PREVIEW_TONES, PROJECT_TONES, type PreviewTone, type ProjectTone, type TonePair } from "./statusTones.ts";

/**
 * Design tokens for Pervidere (Graphite shell, Paper light mode).
 * Graph node kinds, relations and server/client boundaries get dedicated semantic tokens so the app
 * never hardcodes colours: use e.g. `bg="kind.component.subtle"`.
 * Blue (hue 240–280) is reserved for selection: no kind or relation uses it.
 * Note: no token may be called `value` (Chakra reads any object with a `value` key as a token).
 */
const ok = (l: number, c: number, h: number, a?: number) => `oklch(${l} ${c} ${h}${a != null ? ` / ${a}` : ""})`;
const scaled = (size: string) => `calc(${size} * var(--pv-text-scale, 1))`;
const v = (light: string, dark: string) => ({ value: { _light: light, _dark: dark } });
const tone = ([light, dark]: TonePair) => v(ok(...light), ok(...dark));
/** Another colour token's value (it follows that token: a theme or palette that sets it, both modes). */
const ref = (path: string) => ({ value: `{colors.${path}}` });
const cov = (state: "covered" | "missed", part: "solid" | "subtle" | "fg") => v(ok(...COVERAGE_TONES.light[state][part]), ok(...COVERAGE_TONES.dark[state][part]));
const delta = (state: "gained" | "lost", part: "solid" | "subtle" | "fg") => v(ok(...COVERAGE_DELTA_TONES.light[state][part]), ok(...COVERAGE_DELTA_TONES.dark[state][part]));
const pv = (t: PreviewTone) => ({ solid: v(ok(...PREVIEW_TONES.light[t].solid), ok(...PREVIEW_TONES.dark[t].solid)), subtle: v(ok(...PREVIEW_TONES.light[t].subtle), ok(...PREVIEW_TONES.dark[t].subtle)), fg: v(ok(...PREVIEW_TONES.light[t].fg), ok(...PREVIEW_TONES.dark[t].fg)) });

const hp = (t: HttpTone) => ({ solid: v(ok(...HTTP_TONES.light[t].solid), ok(...HTTP_TONES.dark[t].solid)), subtle: v(ok(...HTTP_TONES.light[t].subtle), ok(...HTTP_TONES.dark[t].subtle)), fg: v(ok(...HTTP_TONES.light[t].fg), ok(...HTTP_TONES.dark[t].fg)) });
const ct = (t: ContractTone) => ({ solid: v(ok(...CONTRACT_TONES.light[t].solid), ok(...CONTRACT_TONES.dark[t].solid)), subtle: v(ok(...CONTRACT_TONES.light[t].subtle), ok(...CONTRACT_TONES.dark[t].subtle)), fg: v(ok(...CONTRACT_TONES.light[t].fg), ok(...CONTRACT_TONES.dark[t].fg)) });
const dbg = (t: DebugTone) => ({ solid: v(ok(...DEBUG_TONES.light[t].solid), ok(...DEBUG_TONES.dark[t].solid)), subtle: v(ok(...DEBUG_TONES.light[t].subtle), ok(...DEBUG_TONES.dark[t].subtle)), fg: v(ok(...DEBUG_TONES.light[t].fg), ok(...DEBUG_TONES.dark[t].fg)) });
const nt = (t: Exclude<NoticeKind, "info">) => ({ solid: v(ok(...NOTICE_TONES.light[t]), ok(...NOTICE_TONES.dark[t])) });
const pj = (t: ProjectTone) => ({ solid: v(ok(...PROJECT_TONES.light[t].solid), ok(...PROJECT_TONES.dark[t].solid)), subtle: v(ok(...PROJECT_TONES.light[t].subtle), ok(...PROJECT_TONES.dark[t].subtle)), fg: v(ok(...PROJECT_TONES.light[t].fg), ok(...PROJECT_TONES.dark[t].fg)) });

const HUE = KIND_HUES;

/** A Chakra colour palette (solid, contrast, fg, muted, subtle, emphasized, focusRing), for `colorPalette`. */
const palette = (name: string, h: number, solid: [string, string], contrast: [string, string]) => ({
  solid: v(...solid),
  contrast: v(...contrast),
  fg: v(ok(0.45, 0.12, h), ok(0.84, 0.09, h)),
  muted: v(ok(0.9, 0.04, h), ok(0.36, 0.06, h)),
  subtle: v(ok(0.965, 0.02, h), ok(0.27, 0.04, h)),
  emphasized: v(ok(0.86, 0.05, h), ok(0.42, 0.08, h)),
  focusRing: v(...solid),
  border: ref(`${name}.emphasized`), // an outline button's edge
});

const config = defineConfig({
  globalCss: {
    // the window never scrolls: panels scroll inside themselves (the viewer's lib/pinShell.ts undoes scrolls by code)
    "html, body, #root": { height: "100%", margin: 0, overflow: "hidden", overscrollBehavior: "none" },
    // motion.ts: the durations as variables, 0ms under reduced motion
    ":root": { ...motionVars, _motionReduce: motionVarsReduced },
    html: { colorScheme: "light" },
    "html.dark": { colorScheme: "dark" },
    // a text field stands on what's behind it: without this the browser paints its own grey (reddish on the green themes)
    "input:not([type=checkbox], [type=radio], [type=range], [type=color], [type=file]), textarea": { backgroundColor: "transparent" },
    body: { fontSize: "12.5px", lineHeight: "18px", ...({ WebkitFontSmoothing: "antialiased", MozOsxFontSmoothing: "grayscale" } as object) },
  },
  theme: {
    tokens: {
      radii: {
        l1: { value: "4px" }, // chips
        l2: { value: "6px" }, // controls
        l3: { value: "8px" }, // cards, frames, popovers
        panel: { value: "14px" }, // dialogs
      },
      shadows: {
        node: { value: "none" },
        nodeDragging: { value: "0 12px 24px -8px rgb(0 0 0 / 0.6)" },
        popover: { value: "0 12px 24px -8px rgb(0 0 0 / 0.6), 0 0 0 1px var(--chakra-colors-border-emphasized)" },
        focusRing: { value: "0 0 0 3px var(--chakra-colors-selection-ring)" },
      },
      fonts: {
        // bundled (@fontsource-variable, imported by the provider): the same in the browser and the app
        body: { value: "'IBM Plex Sans Variable', 'IBM Plex Sans', system-ui, -apple-system, sans-serif" },
        heading: { value: "'IBM Plex Sans Variable', 'IBM Plex Sans', system-ui, -apple-system, sans-serif" },
        mono: { value: "'JetBrains Mono Variable', 'JetBrains Mono', ui-monospace, Menlo, monospace" },
        // code to read or write: the font picked in Settings › Editor (viewer lib/editorPrefs.ts), `mono` until one is
        code: { value: "var(--pv-code-font, var(--chakra-fonts-mono))" },
      },
      // the app's five sizes (textSizes.css), and the library's own names on top of them
      fontSizes: {
        mark: { value: "var(--pv-text-mark)" },
        note: { value: "var(--pv-text-note)" },
        body: { value: "var(--pv-text-body)" },
        head: { value: "var(--pv-text-head)" },
        title: { value: "var(--pv-text-title)" },
        "2xs": { value: "var(--pv-text-note)" },
        xs: { value: "var(--pv-text-note)" },
        sm: { value: "var(--pv-text-body)" },
        md: { value: "var(--pv-text-body)" },
        lg: { value: "var(--pv-text-head)" },
        xl: { value: "var(--pv-text-title)" },
        "2xl": { value: "var(--pv-text-title)" },
      },
      durations: {
        // motion.ts (use its CSS variables, which honour reduced motion)
        hover: { value: `${MOTION.hover}ms` },
        popover: { value: `${MOTION.popover}ms` },
        panel: { value: `${MOTION.panel}ms` },
        relayout: { value: `${MOTION.relayout}ms` },
      },
      easings: {
        standard: { value: EASE },
      },
    },
    // Every size follows the interface text size (`--pv-text-scale`, textSize.ts).
    textStyles: {
      "2xs": { value: { fontSize: "2xs", lineHeight: scaled("0.75rem") } },
      xs: { value: { fontSize: "xs", lineHeight: scaled("1rem") } },
      sm: { value: { fontSize: "sm", lineHeight: scaled("1.25rem") } },
      md: { value: { fontSize: "md", lineHeight: scaled("1.5rem") } },
      lg: { value: { fontSize: "lg", lineHeight: scaled("1.75rem") } },
      panelTitle: { value: { fontSize: "title", lineHeight: textPx(24), fontWeight: 600, letterSpacing: "-0.01em" } },
      cardName: { value: { fontSize: "body", lineHeight: textPx(18), fontWeight: 600 } },
      body: { value: { fontSize: "body", lineHeight: textPx(18), fontWeight: 400 } },
      sectionLabel: { value: { fontSize: "body", lineHeight: textPx(17), fontWeight: 600, letterSpacing: "0.02em" } },
      panelLabel: { value: { fontSize: "note", lineHeight: textPx(14), fontWeight: 600 } },
      caption: { value: { fontSize: "note", lineHeight: textPx(14), fontWeight: 400 } },
      code: { value: { fontFamily: "mono", fontSize: "note", lineHeight: textPx(19) } },
      edgeLabel: { value: { fontFamily: "mono", fontSize: "10.5px", lineHeight: "14px" } },
    },
    semanticTokens: {
      colors: {
        // Chakra's own neutrals, so every stock component (dialogs, menus, inputs) sits in the shell.
        bg: {
          DEFAULT: v("#FFFFFF", "#18191D"),
          panel: v("#FFFFFF", "#18191D"),
          subtle: v("#F7F6F3", "#1B1C20"),
          muted: v("#EEEDE9", "#24262B"),
          emphasized: v("#E2E0DA", "#2A2C32"),
        },
        fg: {
          DEFAULT: v("#1F1E1C", "#E6E7EA"),
          muted: v("#4A4844", "#AEB1B8"),
          subtle: v("#6B6964", "#9A9DA4"),
          disabled: v("#B9B6AE", "#5C5F66"),
        },
        border: {
          DEFAULT: v("#E2E0DA", "#26282D"),
          muted: v("#EBE9E4", "#222429"),
          subtle: v("#EBE9E4", "#222429"),
          emphasized: v("#D9D6CE", "#33353B"),
        },
        shell: { bg: v("#EFEEEA", "#141518"), border: v("#E2E0DA", "#26282D") },
        panel: { bg: v("#FFFFFF", "#18191D") },
        // The diagram's colours are a palette's (diagramPalettes.ts): Paper here, the others override them.
        canvas: { ...paperTokens.canvas, grid: v("#F2F0EB", "#1B1C20") },
        card: paperTokens.card,
        // Selection (selected and related nodes, the selected tree row, the primary action).
        selection: {
          ...paperTokens.selection,
          rowBg: v(ok(0.94, 0.035, 262), ok(0.24, 0.03, 262)),
          treeRow: v(ok(0.9, 0.06, 262), ok(0.3, 0.06, 262)),
        },
        // The Git panel's commit-graph lanes (appThemes.ts GRAPH_LANES; derived per theme there too).
        graph: Object.fromEntries(GRAPH_LANES.light.map((light, i) => [String(i + 1), v(light, GRAPH_LANES.dark[i]!)])),
        // git blame's annotations by age (appThemes.ts BLAME_AGES; a theme's Blame seeds override them)
        blame: { new: v(BLAME_AGES.light.blameAgeNew, BLAME_AGES.dark.blameAgeNew), mid: v(BLAME_AGES.light.blameAgeMid, BLAME_AGES.dark.blameAgeMid), old: v(BLAME_AGES.light.blameAgeOld, BLAME_AGES.dark.blameAgeOld) },
        // The palette of a button without a `colorPalette`: the shell's own neutrals, so it follows every theme
        // (Chakra's are a zinc grey, which all but disappears on a coloured panel).
        gray: {
          fg: ref("fg"),
          border: ref("border.emphasized"),
          subtle: ref("bg.muted"),
          muted: ref("bg.emphasized"),
          solid: ref("fg"),
          contrast: ref("bg"),
          focusRing: ref("fg.subtle"),
        },
        // `colorPalette="accent"`: the primary action (Add, Scan a project…), in the selection blue.
        accent: palette("accent", 262, [ok(0.56, 0.2, 262), ok(0.7, 0.15, 262)], ["#FFFFFF", "#0E1015"]),
        // The logo's shapes (shapes.css): the selected tab's two edges, and what is filled (your messages,
        // the active view). The accent unless a theme's Interface seeds say otherwise (appThemes.ts shapeTokens).
        edge: { top: ref("selection.solid"), cut: ref("selection.solid") },
        filled: { solid: ref("accent.solid"), contrast: ref("accent.contrast") },
        // Kept for `colorPalette="component"` (progress bars).
        component: palette("component", HUE.component, [ok(0.6, 0.12, HUE.component), ok(0.76, 0.12, HUE.component)], ["#FFFFFF", "#0E1015"]),
        kind: {
          module: { solid: v("#6F6C66", "#AEB1B8"), subtle: v("#EEEDE9", "#26282D"), muted: v("#B9B5AC", "#33353B"), fg: v("#3D3B37", "#C7C9CE") },
          ...paperTokens.kind,
        },
        boundary: {
          server: { solid: v("#8A877F", "#AEB1B8"), subtle: v("#EEEDE9", "#26282D"), muted: v("#D9D6CE", "#33353B"), fg: v("#4A4844", "#C7C9CE") },
          client: { solid: v(ok(0.6, 0.1, 215), ok(0.76, 0.1, 215)), subtle: v(ok(0.95, 0.04, 215), ok(0.3, 0.05, 215)), muted: v(ok(0.86, 0.05, 215), ok(0.42, 0.07, 215)), fg: v(ok(0.42, 0.09, 215), ok(0.86, 0.08, 215)) },
          shared: { solid: v(ok(0.6, 0.13, 355), ok(0.76, 0.12, 355)), subtle: v(ok(0.96, 0.025, 355), ok(0.3, 0.06, 355)), muted: v(ok(0.86, 0.05, 355), ok(0.42, 0.08, 355)), fg: v(ok(0.48, 0.13, 355), ok(0.86, 0.08, 355)) },
        },
        // Diff mode: what a branch / pull request added (green), changed (amber), removed (red, as ghosts).
        diff: {
          added: { solid: paperTokens.diff.added, subtle: tone(DIFF_TONES.added.subtle), fg: tone(DIFF_TONES.added.fg) },
          changed: { solid: paperTokens.diff.changed, subtle: tone(DIFF_TONES.changed.subtle), fg: tone(DIFF_TONES.changed.fg) },
          removed: { solid: paperTokens.diff.removed, subtle: tone(DIFF_TONES.removed.subtle), fg: tone(DIFF_TONES.removed.fg) },
          // The base branch (master) when comparing one change with it in place: chip, column header.
          // Not `base`: Chakra reads a `base` key as its base condition, so no diff.base.* variables were made.
          master: { solid: v(ok(0.55, 0.15, 295), ok(0.74, 0.12, 295)), subtle: v(ok(0.95, 0.03, 295), ok(0.3, 0.05, 295)), fg: v(ok(0.45, 0.15, 295), ok(0.84, 0.09, 295)) },
        },
        // Tests (and, in stage 2, coverage): a theme's Tests & coverage seeds override these
        // (appThemes.ts testTokens); unset, they are the diff and quiet-text colours tests always had.
        tests: {
          passed: { solid: ref("diff.added.solid"), fg: ref("diff.added.fg"), subtle: ref("diff.added.subtle") },
          failed: { solid: ref("diff.removed.solid"), fg: ref("diff.removed.fg"), subtle: ref("diff.removed.subtle") },
          skipped: { solid: ref("fg.subtle"), fg: ref("fg.subtle"), subtle: ref("bg.muted") },
          running: { solid: ref("fg.subtle"), fg: ref("fg.subtle"), subtle: ref("bg.muted") },
        },
        // Coverage (the lens, design D1): teal = ran, magenta = never ran, partly = a stripe of covered and
        // `partial` (magenta unless a theme's coveragePartial seed says otherwise), none = not measured /
        // stale. A theme's Tests & coverage seeds override them (appThemes.ts coverageTokens).
        coverage: {
          covered: { solid: cov("covered", "solid"), subtle: cov("covered", "subtle"), fg: cov("covered", "fg") },
          missed: { solid: cov("missed", "solid"), subtle: cov("missed", "subtle"), fg: cov("missed", "fg") },
          partial: { solid: cov("missed", "solid"), subtle: cov("missed", "subtle") },
          none: { solid: v(COVERAGE_NONE[0], COVERAGE_NONE[1]), subtle: ref("bg.muted"), fg: ref("fg.subtle") },
          // comparing two runs (F18): ▲ gained / ▼ lost (a theme's coverageGained / coverageLost seeds override them)
          gained: { solid: delta("gained", "solid"), subtle: delta("gained", "subtle"), fg: delta("gained", "fg") },
          lost: { solid: delta("lost", "solid"), subtle: delta("lost", "subtle"), fg: delta("lost", "fg") },
        },
        // Live preview's address bar: the connection dot and the named addresses' tags (a theme's Live
        // preview seeds override them, appThemes.ts previewTokens).
        // the Projects panel's origin badges (a theme's Projects seeds override them, appThemes.ts projectTokens)
        project: { jira: pj("jira"), linear: pj("linear"), claude: pj("claude"), parallel: pj("parallel"), running: { ...pj("running"), contrast: ref("bg") } },
        // API calls' method chips (endpoints per route; a theme's API calls seeds override them, appThemes.ts httpTokens)
        http: { read: hp("read"), write: hp("write"), delete: hp("delete") },
        // the Contracts view's states (a theme's Contracts seeds override them, appThemes.ts contractTokens)
        // the debugger's marks and find's highlights (a theme's Debugger seeds and Interface's Find ones override them, appThemes.ts debugTokens, findTokens)
        debug: { breakpoint: dbg("breakpoint"), logpoint: dbg("logpoint"), paused: dbg("paused") },
        // notifications (a theme's Notifications seeds override them, appThemes.ts noticeTokens)
        notice: { done: nt("done"), info: { solid: ref("accent.solid") }, warning: nt("warning"), failed: nt("failed") },
        find: { match: { solid: v(FIND_COLORS.findMatch, FIND_COLORS.findMatch) }, current: { solid: v(FIND_COLORS.findCurrent, FIND_COLORS.findCurrent), contrast: v(FIND_CONTRAST, FIND_CONTRAST) } },
        contract: { held: ct("held"), broken: ct("broken"), open: ct("open"), trusted: ct("trusted") },
        preview: { connected: pv("connected"), starting: pv("starting"), failed: pv("failed"), tag1: pv("tag1"), tag2: pv("tag2"), tag3: pv("tag3"), tag4: pv("tag4") },
        // Edge stroke, edge label, filter dot and details badge all use these.
        relation: {
          imports: paperTokens.relation.imports, // dashed when lazy; faint when type-only
          importsMuted: v("#8A877F", "#6E727A"),
          declares: v("#6F6C66", "#8A8D94"),
          renders: paperTokens.relation.renders,
          usesHook: paperTokens.relation.usesHook,
          invokes: paperTokens.relation.invokes,
          invokesAction: paperTokens.relation.invokesAction,
          usesType: paperTokens.relation.usesType,
          navigates: paperTokens.relation.navigates,
          fetches: v(ok(0.5, 0.11, 195), ok(0.78, 0.1, 195)), // dash 6 3
          revalidates: v("#6F6C66", "#8A8D94"), // dash 1 3
          invalidates: v(ok(0.45, 0.15, HUE.hook), ok(0.76, 0.12, HUE.hook)), // dash 1 3
          routeFile: v(ok(0.6, 0.12, 355), ok(0.7, 0.1, 355)), // dash 3 3
          runsBefore: v(ok(0.52, 0.19, 25), ok(0.72, 0.16, 25)),
        },
        // Code tokens (props, signatures, hooks): shared by the node tooltip and the sidebar.
        syntax: {
          name: v("#1F1E1C", "#E6E7EA"),
          type: v(ok(0.48, 0.1, 175), ok(0.8, 0.1, 175)),
          literal: v(ok(0.52, 0.12, 55), ok(0.82, 0.11, 55)),
          keyword: v(ok(0.5, 0.13, 300), ok(0.8, 0.1, 300)),
          punct: v("#A3A097", "#6E727A"),
          comment: v("#6B6964", "#9A9DA4"),
          bg: v("#F7F6F3", "#121316"),
          // the editor's finer colours: Paper's and Graphite's `codeDefaults` (appThemes.ts; a test keeps them equal)
          function: v("#1866a9", "#8bc3fc"),
          property: v("#9a4447", "#f2a6a5"),
          number: v("#447127", "#a5cb90"),
          constant: v("#447127", "#a5cb90"),
          operator: v("#00727d", "#82cbd8"),
          parameter: v("#48311f", "#efd5c5"),
          global: v("#91417a", "#e9a4d2"),
        },
        // the editor's selection: Paper's and Graphite's `editorDefaults` (appThemes.ts; a test keeps them equal)
        editor: {
          selection: v("#c1d3f2", "#384e75"),
          selectionInactive: v("#d3dae6", "#2e3645"),
        },
      },
    },
  },
});

export const system = createSystem(defaultConfig, config);

export type NodeKindToken = "module" | "component" | "hook" | "serverAction" | "function" | "type" | "route" | "external";
export type BoundaryToken = "server" | "client" | "shared";
