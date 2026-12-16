import type { MenuEntry } from "@rae/design-system";
import { IconAgent, IconBack, IconCode, IconCopy, IconCoverage, IconFilter, IconForward, IconPlay, IconSelect, IconViewOptions } from "@rae/design-system/icons";
import type { CoverageSnapshotInfo } from "@rae/schema/coverage";
import type { ReactNode } from "react";
import type { ChangesScope, ChangesViewKind } from "../../lib/allChanges.ts";
import { closeCompareDialog } from "../../lib/compareDialog.ts";
import { ago, gitLabel, pinSnapshot, setCoverageMode, useCoverage } from "../../lib/coverage.ts";
import { type CmpRow, type CompareFile, fileSummary, rowWords } from "../../lib/coverageCompare.ts";
import { baselines, chooseRunToCompare, compareShownWith } from "../../lib/coverageCompareOpen.ts";
import { useTests } from "../../lib/tests.ts";
import { useExplorer } from "../../store.ts";
import { copyText, groups, I, later } from "../menus/elementMenu.tsx";
import { askClaudeAbout } from "../menus/textMenu.tsx";
import { openInMainCode } from "../git/changesMenu.tsx";
import { runFileTestsWithCoverage } from "./coverageMenus.tsx";
import { askRunName } from "./runName.ts";

/*
 * Comparing two coverage runs (F18): the ways in (Compare with ▸) and the window's menus, in
 * CLAUDE.md's group order (navigate · the place's own · copy · Ask Claude · destructive). Pure over
 * the stores and a context the window passes, so test/coverageCompare.test.ts lists their entries.
 */

const item = (value: string, label: string, onSelect: () => void, extra: Partial<Extract<MenuEntry, { type: "item" }>> = {}): MenuEntry => ({ type: "item", value, label, onSelect, ...extra });
const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/** A run in a menu: `★ main · 12 min ago` / `all tests in shop · 2 min ago · main @ 20aaed3`. */
export function runWords(s: CoverageSnapshotInfo, now = Date.now()): string {
  return [s.pinned ? `★ ${s.pinned}` : s.scope.label, ago(s.at, now), gitLabel(s)].filter(Boolean).join(" · ");
}

/**
 * Compare with ▸ (the Coverage bar's Compare ▾ and menu, the Coverage tab, the status item): Previous
 * run · Before Claude's changes (only while a session diff is shown) · each kept run · Choose a run….
 */
export function compareWithEntries(): MenuEntry[] {
  const b = baselines();
  const off = !b.head;
  return [
    item("cmp:previous", "Previous run", () => b.previous && compareShownWith(b.previous), { disabled: off || !b.previous, ...(b.previous ? { hint: ago(b.previous.at) } : {}) }),
    ...(b.claudeShown ? [item("cmp:claude", b.beforeClaude ? "Before Claude's changes" : "Before Claude's changes (no run from before)", () => b.beforeClaude && compareShownWith(b.beforeClaude), { disabled: off || !b.beforeClaude })] : []),
    ...b.kept.map((k) => item(`cmp:kept:${k.id}`, `★ ${k.pinned}`, () => compareShownWith(k), { hint: ago(k.at) })),
    { type: "separator" as const },
    item("cmp:choose", "Choose a run…", later(chooseRunToCompare), { disabled: off || !b.others.length }),
  ];
}
export function compareWithSubmenu(label = "Compare with"): MenuEntry {
  return { type: "submenu", value: "compare", label, icon: <IconCoverage size={I} />, entries: compareWithEntries() };
}

/** What the window's menus act on (its own state and actions). */
export interface CompareMenuContext {
  base: CoverageSnapshotInfo;
  head: CoverageSnapshotInfo;
  scope: ChangesScope;
  view: ChangesViewKind;
  views: { value: ChangesViewKind; label: string; icon?: ReactNode }[];
  go: (p: { scope?: ChangesScope; view?: ChangesViewKind }) => void;
  back?: () => void;
  forward?: () => void;
  filter: CompareFilter;
  setFilter: (f: CompareFilter) => void;
  swap: () => void;
  /** Opens the run chooser on a side (undefined: closes it). */
  choose: (side?: "base" | "head") => void;
  /** The side whose run chooser is open. */
  chooser?: "base" | "head";
  /** The header's totals, as text (Copy summary). */
  summary: string;
}
export type CompareFilter = "all" | "gained" | "lost" | "elements";
export const FILTER_LABEL: Record<CompareFilter, string> = { all: "All", gained: "Gained", lost: "Lost", elements: "By element" };

const showInEntries = (ctx: CompareMenuContext, scope: ChangesScope): MenuEntry[] =>
  ctx.views.filter((v) => v.value !== ctx.view).map((v) => item(`in:${v.value}`, v.label, () => ctx.go({ scope, view: v.value }), { icon: v.icon }));

/** Opens a file in the main window's Code with the lens (the window closes: said in the label, A18). */
export function openWithLensAt(file: string, line = 1) {
  if (useCoverage.getState().mode === "off") setCoverageMode("all");
  openInMainCode(file, line);
}

/**
 * A code row of the split table (D10): Copy line · Copy "Badge.tsx:11 gained (0× → 1×)" · Show in the
 * Render tree tab │ Open in Code with the lens (closes this window) │ Ask Claude why this lost
 * coverage (lost rows only).
 */
export function compareRowMenu(file: string, row: CmpRow, act: { showInTree?: () => void }): MenuEntry[] {
  const line = row.right?.line ?? row.left?.line ?? 1;
  const text = row.right?.text ?? row.left?.text ?? "";
  const words = rowWords(file, row);
  return groups(
    [
      item("copy-line", "Copy line", () => copyText(text, "the line"), { icon: <IconCopy size={I} /> }),
      item("copy-delta", `Copy "${words}"`, () => copyText(words, "the line's coverage")),
      item("show-tree", "Show in the Render tree tab", () => act.showInTree?.(), { disabled: !act.showInTree }),
    ],
    [item("open-lens", "Open in Code with the lens (closes this window)", () => openWithLensAt(file, row.right?.line ?? line), { icon: <IconCode size={I} />, disabled: !row.right })],
    row.delta === "lost"
      ? [
          item("ask", "Ask Claude why this lost coverage", () => {
            closeCompareDialog();
            askClaudeAbout(`${words}: ${text.trim()}\nThis line ran in the older coverage run and not (or less) in the newer one. Why did it lose coverage, and what test would cover it again?`);
          }, { icon: <IconAgent size={I} /> }),
        ]
      : [],
  );
}

/** A file row of the list: Pick · Show in ▸ │ Run its tests with coverage │ Copy ▸ (name, path) · Copy summary. */
export function compareFileMenu(ctx: CompareMenuContext, f: CompareFile): MenuEntry[] {
  const picked = ctx.scope.kind === "file" && ctx.scope.path === f.file;
  const run = runFileTestsWithCoverage(f.file);
  const busy = useTests.getState().run?.status === "running" || !!useTests.getState().starting;
  return groups(
    [item("pick", picked ? "Unpick" : "Pick", () => ctx.go({ scope: picked ? { kind: "all" } : { kind: "file", path: f.file } }), { icon: <IconSelect size={I} /> }), item("code", "Show the lines", () => ctx.go({ scope: { kind: "file", path: f.file }, view: "code" }))],
    [{ type: "submenu", value: "show-in", label: "Show in", icon: <IconViewOptions size={I} />, entries: showInEntries(ctx, { kind: "file", path: f.file }) }, item("open-lens", "Open in Code with the lens (closes this window)", () => openWithLensAt(f.file), { icon: <IconCode size={I} />, disabled: f.flag === "only-old" })],
    [item("run", "Run its tests with coverage", () => run?.(), { icon: <IconPlay size={I} />, disabled: !run || busy })],
    [
      {
        type: "submenu",
        value: "copy",
        label: "Copy",
        icon: <IconCopy size={I} />,
        entries: [item("copy:name", "Name", () => copyText(baseName(f.file), "the name")), item("copy:path", "Relative path", () => copyText(f.file, "the path"))],
      },
      item("copy-summary", "Copy summary", () => copyText(fileSummary(f), "the summary")),
    ],
  );
}

/** An element (By element row, a tree row, a card): Pick · Show in ▸ · Open in Code with the lens │ Copy coverage change. */
export function compareElementMenu(ctx: CompareMenuContext, id: string, words?: string): MenuEntry[] {
  const n = useExplorer.getState().snapshot?.nodes[id];
  if (!n) return [];
  const scope: ChangesScope = { kind: "el", id, path: n.filePath };
  const picked = ctx.scope.kind === "el" && ctx.scope.id === id;
  return groups(
    [item("pick", picked ? "Unpick" : "Pick", () => ctx.go({ scope: picked ? { kind: "all" } : scope }), { icon: <IconSelect size={I} /> }), item("code", "Show the lines", () => ctx.go({ scope, view: "code" }))],
    [{ type: "submenu", value: "show-in", label: "Show in", icon: <IconViewOptions size={I} />, entries: showInEntries(ctx, scope) }, item("open-lens", "Open in Code with the lens (closes this window)", () => openWithLensAt(n.filePath, n.loc?.line ?? 1), { icon: <IconCode size={I} /> })],
    [item("copy-name", "Copy name", () => copyText(n.name, "the name"), { icon: <IconCopy size={I} /> }), ...(words ? [item("copy-cov", `Copy "${words}"`, () => copyText(words, "the coverage change"))] : [])],
  );
}

/** A run named in the header: Swap sides · Choose another run… · Keep as a baseline… (or Rename… · Unpin). */
export function compareRunMenu(ctx: CompareMenuContext, side: "base" | "head"): MenuEntry[] {
  const run = side === "base" ? ctx.base : ctx.head;
  return groups(
    [item("swap", "Swap sides", ctx.swap), item("choose", "Choose another run…", later(() => ctx.choose(side)))],
    run.pinned ? [item("rename", "Rename the kept run…", later(() => askRunName(run))), item("unpin", "Unpin", () => void pinSnapshot(run.id, null))] : [item("keep", "Keep as a baseline…", later(() => askRunName(run)))],
    [item("copy", "Copy run name", () => copyText(runWords(run), "the run's name"), { icon: <IconCopy size={I} /> })],
  );
}

/** The totals: Copy summary. */
export const compareTotalsMenu = (ctx: CompareMenuContext): MenuEntry[] => [item("copy-summary", "Copy summary", () => copyText(ctx.summary, "the summary"), { icon: <IconCopy size={I} /> })];

/** A banner (different scopes, sources not kept; A42): Copy · Choose another run…. */
export const compareBannerMenu = (ctx: CompareMenuContext, text: string): MenuEntry[] => groups([item("copy", "Copy", () => copyText(text, "the note"), { icon: <IconCopy size={I} /> })], [item("choose", "Choose another run…", later(() => ctx.choose("base")))]);

/** The folded "No change (n)" group: Unfold / Fold │ Copy file list. */
export function noChangeMenu(open: boolean, toggle: () => void, files: readonly CompareFile[]): MenuEntry[] {
  return groups([item("fold", open ? "Fold" : "Unfold", toggle)], [item("copy", "Copy file list", () => copyText(files.map((f) => f.file).join("\n"), "the files"), { icon: <IconCopy size={I} /> })]);
}

/** The window's own menu (empty space, the filters): Show everything · Back · Forward │ View ▸ · Filter ▸ · Swap sides · Choose another run… │ Copy summary. */
export function compareWindowMenu(ctx: CompareMenuContext): MenuEntry[] {
  return groups(
    [
      item("all", "Show every file", () => ctx.go({ scope: { kind: "all" } }), { disabled: ctx.scope.kind === "all" }),
      item("back", "Back", () => ctx.back?.(), { icon: <IconBack size={I} />, hint: "⌘[", disabled: !ctx.back }),
      item("forward", "Forward", () => ctx.forward?.(), { icon: <IconForward size={I} />, hint: "⌘]", disabled: !ctx.forward }),
    ],
    [
      { type: "submenu", value: "view", label: "View", icon: <IconViewOptions size={I} />, entries: ctx.views.map((v) => item(`view:${v.value}`, v.label, () => ctx.go({ view: v.value }), { icon: v.icon, hint: v.value === ctx.view ? "✓" : undefined })) },
      { type: "submenu", value: "filter", label: "Files listed", icon: <IconFilter size={I} />, entries: (Object.keys(FILTER_LABEL) as CompareFilter[]).map((k) => item(`filter:${k}`, FILTER_LABEL[k], () => ctx.setFilter(k), { hint: k === ctx.filter ? "✓" : undefined })) },
      item("swap", "Swap sides", ctx.swap),
      item("choose", "Choose another run…", later(() => ctx.choose("base"))),
    ],
    [item("copy-summary", "Copy summary", () => copyText(ctx.summary, "the summary"), { icon: <IconCopy size={I} /> })],
  );
}

/** A fold of unchanged lines in the split table: Show every line. */
export const compareFoldMenu = (expand: () => void): MenuEntry[] => [item("whole", "Show every line", expand)];

