---
name: design-system
description: Build or change UI components in @rae/design-system (Chakra UI v3 wrapper; the ONLY place allowed to import Chakra, Emotion or lucide icons), its theme tokens (node-kind and server/client boundary colors) and icons. Use whenever the viewer needs a UI element that doesn't exist yet, or when styling/theming changes.
---

# Design system (`packages/design-system`)

**Hard rule:** `@chakra-ui/react`, `@emotion/*` and `lucide-react` are imported **only** inside `packages/design-system`. Apps import from `@rae/design-system` and `@rae/design-system/icons`. The viewer's lint (`no-restricted-imports`) enforces this.

## Structure
```
src/index.ts          public API, the only entry apps use
src/primitives.ts     curated Chakra re-exports (Box, Flex, Stack, Text, Button, Badge, Code, Kbd, Link, …)
src/theme.ts          createSystem(defaultConfig, config): fonts + semantic tokens
src/provider.tsx      DesignSystemProvider (wrap the app root once)
src/colorMode.ts      dark / light: useColorMode, setColorMode, applyStoredColorMode
src/icons.ts          curated lucide icons, renamed Icon<Name> (IconPlus, IconComponent…)
src/components/       composed components: Modal, Tooltip, ActionIconButton, SearchInput, Select, SearchSelect (filterable grouped dropdown, not portalled so it works in dialogs), SwitchField (a setting row whose label and hint toggle the switch),
                      Panel/PanelBar/PanelHeader/PanelSection, EmptyState, PropertyList, DataTable, KindChip/BoundaryChip/CodeChip,
                      Switch, Checkbox, Alert, ContextMenu (point-anchored, nested submenus),
                      ShortcutList (keys + what they do, for a popover), Popover (anchored to a trigger or a point),
                      KindTile (a node kind's icon in its colour), CodeToken, TagChip (4px tinted chip,
                      a <span> unless clickable), FormField (a labelled field: hint, error, required, `locked` = kept as written), Eyebrow, SegmentedToggles (`vertical` for a list in a popover), SegmentedControl (THE app's one switch: a radio group as segments in an inset well, chosen one raised as a pill; options take `icon`, `tooltip`, `marked`; `compact` = icon only unless chosen; `tone` colours the chosen one, e.g. `diff.changed`. Every mode switch uses it, never hand-rolled buttons or tab styles), ToolGroup
src/tokens.ts         tokenVar(token) → CSS variable of any colour token
```

## Brand & shell ("Explorer Final" in Claude Design: Graphite dark, Paper light)
- **BrandMark** (`components/BrandMark.tsx`): five lines of code whose ends draw < and >, cut by a slash: left halves `currentColor` (`fg` by default), right halves amber (`diff.changed.solid`; #E8B84E on the icon). Drawn on the app icon's 1024 grid: the mark alone is its middle 580 (`viewBox 222 222 580 580`); `tile` draws it on the app-icon tile (`100 100 824 824`). Used in the toolbar (22px + the "RAE" wordmark, 13/700 in `fg`; aria-label "React App Explorer") and the welcome empty state. The same artwork is `packages/viewer/public/favicon.svg`, the desktop loading page and `packages/desktop/icon.svg` (the app icon: `icons/icon.png` and `icon.icns` are rendered from it, 1024 px then `sips` + `iconutil`), and, in darker inks, the dmg background's footer (`dmg/background.html`, re-render with `dmg/render.ts`).
- **BrandLoader** (`components/BrandLoader.tsx`): the BrandMark as a loading animation ("Write": each line written out from the left, row by row, then the mark fades and repeats; still at 75% under reduced motion). Bart picked it 2026-12-15 to keep for later: **not used anywhere yet** (issue trackers use skeletons).
- App icon: render `packages/desktop/icon.svg` (1024 artwork; icon-grid margin: 824px body, rx 186, drop shadow) to a 1024 PNG (e.g. a headless Chromium screenshot with `omitBackground`), save it as `packages/desktop/icons/icon.png`, then make `icons/icon.icns` from it with `sips` (16–1024 px, @2x included, into an `icon.iconset/`) and `iconutil -c icns`.
- Fonts are bundled: `@fontsource-variable/ibm-plex-sans` and `@fontsource-variable/jetbrains-mono`, imported by `DesignSystemProvider` (same type in the browser and the desktop app, offline). Families `'IBM Plex Sans Variable'` / `'JetBrains Mono Variable'`. Text styles: `panelTitle`, `cardName`, `body`, `sectionLabel`, `panelLabel` (uppercase), `caption`, `code`, `edgeLabel`.
- Text size (`textSize.ts`): `useTextSize()`, `setTextSize()` (Small 1× · Medium 1.1×, the default · Large 1.2× · Extra large 1.32×; stored as `rae.textSize`), `applyStoredTextSize()` (main.tsx). It sets `--rae-text-scale` on <html>: the theme's `fontSizes` (2xs–2xl) and text styles are `calc(… * var(--rae-text-scale, 1))`, so chrome sized with tokens follows it. **A font size written in px must go through `textPx(12.5)`** (CSS: `calc(12.5px * var(--rae-text-scale, 1))`, as in picker.css). The diagram (canvas.css, the canvas's own overlays) keeps fixed px sizes. Chosen in Settings (⌘,).
- Colour mode: dark by default (`<html class="dark">` in index.html), light on request. `colorMode.ts`: `useColorMode()`, `setColorMode()` (stored as `rae.colorMode`), `applyStoredColorMode()` (main.tsx, after `syncStorage`). Settings (⌘,) has the switch.
- The shell is docked and flush: a 44px toolbar (`panel.bg`, bottom border), then file tree | canvas | details with hairlines between, no gaps, radii or shadows. `Panel` draws a side panel that way (its resize handle sits on the hairline, highlighted in `selection.solid`). `PanelBar` is a panel's 34px top bar (uppercase label + icon actions), `PanelHeader` the title block, `PanelSection` a collapsible row (32px at 1× text; height, chevron, `sectionLabel` 12.5 and the mono count on the right all follow the text size). `collapse={{ collapsed, strip }}` folds a panel to a `PANEL_STRIP` (40px) strip: the width animates (200ms, `cubic-bezier(0.22, 1, 0.36, 1)`; never while dragging), the content keeps its full width and fades out, the strip fades in; the hidden side is `inert`.
- Motion: nodes instant, re-layout glide 320ms (JS, canvas/useGlide.ts), panels 200ms, popovers/menus/tooltips 140ms (tooltip delay 600ms), dialogs 180ms.

- `PanelSection` `storageKey`: remembers open / closed in localStorage (`defaultOpen` until the user chooses);
  the viewer's `Section` (components/Section.tsx) keys it by title (`rae.section:<title>` or `id`), so a
  section collapsed for one element is collapsed for all.

## Tokens
- Neutrals (Chakra's own `bg`, `bg.panel|subtle|muted|emphasized`, `fg`, `fg.muted|subtle|disabled`, `border`, `border.muted|emphasized`, so stock components fit), plus `shell.*`, `panel.bg`, `canvas.{bg,grid,dot}`, `card.{bg,bgSelected,border,frame}`.
- `selection.{solid,related,ring,rowBg,treeRow}`: **blue (hue 262) is reserved for selection**; no kind or relation may use hues 240–280. `colorPalette="accent"` (the same blue) is for the one primary action (Add, Scan a project, Add to diagram), switches and checkboxes.
- `kind.<module|component|hook|serverAction|function|type|route|external>.{solid,subtle,muted,fg}`: hue carries the meaning, shape the second cue.
- **Diagram palettes** (`src/diagramPalettes.ts`): the diagram's colours (`canvas.bg|dot`, `card.*`, `selection.solid|related|ring`, `kind.*` except module, the kind-hued `relation.*` + `imports`, `diff.*.solid`) come from a palette. **Paper** (the default) is the theme's own values (`paperTokens`, read by theme.ts); **Tinted**, **High contrast** (`ink`, its own kind hues) and **Graphite** override the same CSS variables under `html[data-palette="…"]` / `html.dark[data-palette="…"]`. Settings → Diagram colours (`useDiagramPalette`, `setDiagramPalette`, `applyStoredDiagramPalette` in main.tsx; stored as `rae.palette`). The overrides are a plain unlayered `<style id="rae-diagram-palettes">`, **not `globalCss`**: Chakra puts globalCss in `@layer base`, before its tokens layer, so it never wins. Palettes and app themes write each `html[…]` rule through `inTokenScopes()` (tokens.ts): Chakra re-declares its built-in token values on any `.light` / `.dark` element (React Flow's root carries its colour mode), so an override set on <html> alone never reaches the canvas. Tinted fills cards via a canvas.css rule (each card redefines `card-bg`/`card-bg-selected` as its `--k-soft`, `--line` as `--k-mid`); Graphite makes nodes solid slate blocks (dark slate with light text in light mode, mid slate in dark): `GRAPHITE_CARDS` sets the fill, outline (`--line`), text (`fg.*`, the canvas aliases `--fg*` and `color` itself: the canvas sets its colour once, so cards must set theirs), kind icons and captions, chips and diff tints on `.rae-card` only, so tooltips, frames and the sidebar keep theirs. Every palette clears WCAG in both modes: text ≥ 4.5 : 1 (card names, kind captions, frame titles), ≥ 3 : 1 for card/frame outlines on the canvas, kind icons on cards, edges on canvas and frames, selection and diff marks; recheck when changing a value.
- `boundary.<server|client|shared>.{solid,subtle,muted,fg}` (server grey, client cyan, shared pink)
- `diff.master.{solid,subtle,fg}` (violet, hue 295; not `diff.base`: Chakra reads a `base` key as its base condition and makes no variables for it): the base branch (master) when comparing a change with it in place (the chip, the popover's top edge, master beside Live preview). Its seed is the optional theme key `diffBase`, "Base branch (master)" in the themes editor's **Changes** group (`OPTIONAL_COLOR_KEYS`, `optionalDefaults` in appThemes.ts: unset = the default look, like the Issue trackers group).
- **Every new colour is a theme colour key** (Bart's standing rule): a new token gets a seed in `ThemeColors` (optional for anything added after the twelve core seeds, with a default in `optionalDefaults`), a field in `THEME_COLOR_FIELDS` under its group, and its tokens written by `issueTokens`/`themeVariables`, so a custom theme can change it.
- `relation.<imports|importsMuted|declares|renders|usesHook|invokes|invokesAction|usesType|navigates|fetches|revalidates|invalidates|routeFile|runsBefore>`: edge stroke, arrow, label, filter swatch and details badge share one value
- `syntax.<name|type|literal|keyword|punct|bg>`: code colours shared by the node tooltip (CSS vars) and the sidebar (CodeToken)
- Radii: `l1` 4px chips, `l2` 6px controls, `l3` 8px cards / frames / popovers, `panel` 14px dialogs. Shadows: `node` none, `nodeDragging`, `popover`, `focusRing`.
- **No token may be named `value`**: Chakra reads any object with a `value` key as a token definition, which silently drops the whole group.
- Use them as Chakra style props (`bg="kind.hook.subtle"`). Outside Chakra (React Flow), use CSS vars: `var(--chakra-colors-kind-hook-solid)` (`tokenVar()`).
- Every token has a light (Paper) and a dark (Graphite) value: use tokens, never raw colours, so both modes work.
- **Every new colour is a theme seed** (Bart, 2026-12-16; binding). A new meaning that needs its own colour (a status, a mark, a tint) goes into `appThemes.ts`: an optional `ThemeColors` key whose default equals today's built-in look (`issueDefaults` / `testDefaults`, so built-in themes don't change), a `THEME_COLOR_FIELDS` entry in a named `ThemeColorGroup` (+ `THEME_COLOR_GROUPS`, `OPTIONAL_COLOR_KEYS`), tokens derived from it (`issueTokens` / `testTokens` → `--chakra-colors-<group>-*`, defaults in theme.ts that the seed overrides). UI uses those tokens, never raw colours or another meaning's tokens (no `diff.*` for test status, no `#3b82f6` fallbacks). The theme editor shows the group with a live sample (real classes, right-click menu) and Reset per seed; extend the WCAG test (icons ≥ 3 : 1, text ≥ 4.5 : 1 on tints) in themes.test.ts. Examples: **Issue trackers** (`issue*`), **Tests & coverage** (`testPassed|Failed|Skipped|Running` → `tests.<status>.{solid,fg,subtle}`; `coverageCovered|Missed|Partial|None` → `coverage.<state>.{solid,subtle,fg}`, defaults `COVERAGE_TONES` in statusTones.ts = design D1 per light / dark and per diagram palette (graphite cards get `GRAPHITE_MISSED`); test/coverageTokens.test.ts checks hue distance, colour-blind distance and WCAG on bg / card / canvas).

## Adding a component
1. Prefer a **re-export** in `primitives.ts` when the Chakra primitive is usable as is.
2. Wrap Chakra v3 **compound components** (`Dialog.*`, `Tooltip.*`, `Switch.*`, `Checkbox.*`, `Alert.*`, `NativeSelect.*`, `Collapsible.*`, `Table.*`, `DataList.*`, `EmptyState.*`) in a simple props API (`open`/`onOpenChange`, `value`/`onValueChange`) so apps never see slots. Overlays render inside `<Portal>`.
3. Icon-only buttons go through `ActionIconButton` (`label` = aria-label + tooltip).
4. Export the component and its props type from `src/index.ts`.
5. New icon: add an aliased export to `icons.ts` (`Foo as IconFoo`). Apps never import lucide directly.
6. Anything the user can point at gets a right-click menu (`ContextMenu`, pass `container` inside a dialog); a component that takes clicks takes `onContextMenu` too. See the standing rule in CLAUDE.md. When a `ContextMenu` closes and leaves focus on nothing (Escape, an entry that opens nothing), focus goes back to where it was at the right-click / ⇧F10 (recorded in the capture phase), so the keyboard carries on from that row; an entry that opens a dialog or another menu keeps its focus.
7. Run `tsc -p packages/design-system --noEmit`, then `tsc -p packages/viewer --noEmit` and `bun run lint`.

## Performance rule
Design-system components are for chrome (toolbar, sidebar, dialogs, menus). Things rendered by the hundred and re-rendered per frame (diagram nodes/edges) are plain HTML/CSS in the app, styled with the token CSS variables. Dialogs and menus use `lazyMount unmountOnExit`, so nothing stays mounted (and focused) while closed.

## Chakra v3 notes
- Theming uses `createSystem`/`defineConfig`, not `extendTheme`. Provider: `<ChakraProvider value={system}>`.
- `asChild` merges props into the child (e.g. `Button asChild><a href>`).
- Sizes on small widgets go down to `2xs`/`xs`. `colorPalette="orange"` recolors a component's palette.
- Dialog `initialFocusEl` takes a function returning an element. The `Modal` wrapper accepts a ref. `Modal` `flush` + `height`: a body without padding or its own scroll, for content that lays itself out (Settings: a menu and a pane).
