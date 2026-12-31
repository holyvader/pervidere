import type { MenuEntry } from "@pervidere/design-system";
import { IconBot, IconContracts, IconFlows, IconGitGraph, IconOverview, IconProjects, IconScripts, IconSettings, IconTests } from "@pervidere/design-system/icons";
import type { MouseEvent, ReactNode } from "react";
import { isWorking, useAgent } from "../../lib/agent.ts";
import { useAssistants } from "../../lib/assistants.ts";
import { useContractViews } from "../../lib/contracts.ts";
import { isComparison } from "../../lib/diff.ts";
import { toggleGitSpace } from "../../lib/gitSpace.ts";
import { toggleOverview } from "../../lib/overviewSpace.ts";
import { useGitStatus } from "../../lib/gitStatus.ts";
import { isMac, keyHint } from "../../lib/keymap.ts";
import { showPlace } from "../../lib/libraryPlace.ts";
import { useClaudeTabStates } from "../../lib/openProjects.ts";
import { openMenu } from "../../lib/menuHost.ts";
import { hidePanel, showPanel, usePanel } from "../../lib/panel.ts";
import { usePanels } from "../../lib/panels.ts";
import { sideViewItem } from "../../lib/pluginBridge.ts";
import { usePlugins } from "../../lib/pluginsStore.ts";
import { usePluginViews } from "../../lib/pluginViews.ts";
import { useScripts } from "../../lib/scripts.ts";
import { pickSideView } from "../../lib/sideViews.ts";
import { useTests } from "../../lib/tests.ts";
import { foldContainer, leftOpen, leftTop, lowShownOf, placeOfView, railGroupsOf, railIcons, railOf, revealView, rightContent, useViewLayout } from "../../lib/viewContainers.ts";
import { atFoot, markOf, placeAt, type RailMark, type Side, type ViewId, type ViewInfo } from "../../lib/viewLayout.ts";
import { detailsShown, isWideSpace, type TreeView, useExplorer } from "../../store.ts";
import { useRuns } from "../flows/useFlows.ts";
import { groups } from "../menus/menuParts.ts";
import { newPanelMenu, withNewPanel } from "../panels/panelMenus.tsx";
import { ViewIcon } from "./viewIcon.tsx";
import { FOLD_HINT, foldEntry, hideRailEntry, iconMenu, type IconSpot, isMoved, railMenu, tabMenuState, VIEW_ACTIONS, type ViewMenuActions, viewTabMenu } from "./viewMenus.tsx";

/*
 * What each icon says, shows and does, the same on both rails (contract IDE-200): any icon can live on either,
 * so neither rail knows an icon of its own. A side panel's view opens in the place its icon lives in; a full
 * view covers the main area wherever its icon is, with its list in the icon's place; Scripts and Settings
 * open what they always did.
 */

export interface RailIcon {
  view: ViewInfo;
  group: "top" | "low" | "foot";
  label: string;
  icon: ReactNode;
  badge?: number | true;
  badgeTone?: "run" | "fail" | "contract";
  /** On screen now. */
  active: boolean;
  /** The whole hexagon, or its upper or lower half; an outline while the panel is folded (contract IDE-112). */
  mark?: RailMark;
  folded?: boolean;
  run: () => void;
  menu: () => MenuEntry[];
}

const MOD = isMac ? "⌘" : "Ctrl+";
const SHIFT_MOD = isMac ? "⇧⌘" : "Ctrl+Shift+";
const CTRL_SHIFT = isMac ? "⌃⇧" : "Ctrl+Shift+";

type Says = Pick<RailIcon, "label" | "icon" | "badge" | "badgeTone">;

/** The labels, icons and badges that aren't only a view's title and icon. */
function useSays(): (v: ViewInfo) => Says {
  const comparing = useExplorer((s) => !!s.snapshot && isComparison(s.snapshot));
  const diff = useExplorer((s) => s.snapshot?.diff);
  const rootDir = useExplorer((s) => s.snapshot?.rootDir);
  // a comparison's changed elements; else the files changed against HEAD (or the base branch)
  const local = useGitStatus((s) => (s.dir && s.dir === rootDir ? (s.status?.files.length ?? 0) : 0));
  const changes = comparing && diff ? Object.keys(diff.nodes).length + Object.keys(diff.removed).length : local;
  const scripts = useScripts((s) => Object.values(s.runs).filter((r) => r.summary.status === "running").length);
  // Tests (design §2.1): the badge counts failures, the run tone while running
  const failed = useTests((s) => Object.values(s.results).filter((r) => r.status === "failed").length + Object.values(s.fileResults).filter((f) => f.status === "failed" && !!f.errors?.length).length);
  const testing = useTests((s) => s.run?.status === "running");
  const broken = useContractViews().reduce((n, v) => n + (v.counts.broken ?? 0), 0);
  // threads waiting for an answer anywhere (the top bar says it too)
  const needsYou = useClaudeTabStates((s) => new Set(Object.entries(s).filter(([, v]) => v === "needs-input").map(([k]) => k)).size);
  const working = useAgent(isWorking);
  const aiOn = useAssistants((s) => s.on.length > 0);
  // Agents & flows: a run waits for you, or a dot that one goes on
  const { runs, waiting } = useRuns();
  const flowing = runs.some((r) => r.state === "running");
  const badges = usePluginViews((s) => s.states);
  const own: Record<ViewId, () => Says> = {
    projects: () => ({ label: "Projects", icon: <IconProjects />, badge: needsYou || undefined, badgeTone: "fail" }),
    project: () => ({ label: `Explorer (${SHIFT_MOD}E)`, icon: <ViewIcon id="project" /> }),
    search: () => ({ label: `Search (${SHIFT_MOD}F)`, icon: <ViewIcon id="search" /> }),
    diff: () => ({
      label: comparing ? `Changes (${CTRL_SHIFT}G)` : `Changes: what you changed${local ? ` (${local} ${local === 1 ? "file" : "files"})` : ""}, or compare a branch (${CTRL_SHIFT}G)`,
      icon: <ViewIcon id="diff" />,
      badge: changes || undefined,
    }),
    overview: () => ({ label: "Overview: every project, by ticket", icon: <IconOverview /> }),
    git: () => ({ label: `Git (${keyHint("gitLog")})`, icon: <IconGitGraph /> }),
    tests: () => ({ label: failed ? `Tests, ${failed} failed` : testing ? "Tests, running" : "Tests", icon: <IconTests />, badge: failed || (testing ? true : undefined), badgeTone: testing ? "run" : "fail" }),
    contracts: () => ({ label: broken ? `Contracts, ${broken} broken` : "Contracts", icon: <IconContracts />, badge: broken || undefined, badgeTone: "contract" }),
    flows: () => {
      const name = aiOn ? "Agents & flows" : "Flows";
      return { label: waiting.size ? `${name}, a flow needs you` : flowing ? `${name}, a flow is running` : name, icon: aiOn ? <IconBot /> : <IconFlows />, badge: waiting.size || (flowing ? true : undefined), badgeTone: waiting.size ? undefined : "run" };
    },
    scripts: () => ({ label: "Scripts (in the panel)", icon: <IconScripts />, badge: scripts || undefined, badgeTone: "run" }),
    settings: () => ({ label: `Settings (${MOD},)`, icon: <IconSettings /> }),
  };
  return (v) => {
    const mine = own[v.id];
    if (mine) return mine();
    const plugin = v.id.startsWith("plugin:") ? v.id.slice("plugin:".length) : undefined;
    const item = plugin === undefined ? undefined : sideViewItem(plugin);
    return {
      label: item ? `${v.title} · ${item.plugin.manifest!.name}` : v.title,
      icon: <ViewIcon id={v.id} />,
      badge: v.id === "claude" ? working || undefined : plugin === undefined ? undefined : badges[plugin]?.badge,
      badgeTone: v.id === "claude" ? "run" : undefined,
    };
  };
}

/** What a click on a full view's icon does: in, and out again. */
const toggleSpace = (id: ViewId, on: boolean) => (id === "git" ? toggleGitSpace() : id === "overview" ? toggleOverview() : id === "flows" && !on ? showPlace() : pickSideView(id as TreeView, true));

/** A click on a view's icon: shows it where it lives; the one on screen folds its panel. */
function pickView(id: ViewId, side: Side, onScreen: boolean) {
  if (onScreen) return foldContainer(side);
  // (Search takes the keys, and a full view over the main area is left, as from the keyboard)
  if (side === "left" && placeOfView(id) === "left" && id !== "details" && id !== "claude") return pickSideView(id as TreeView);
  revealView(id);
}

/** A rail's icons, ready to draw: `shown` in order, and what each one is by its id. */
export function useRailIcons(side: Side): { icons: Map<ViewId, RailIcon>; shown: ViewInfo[] } {
  const project = useExplorer((s) => !!s.snapshot);
  const space = useExplorer((s) => s.pluginSpace?.view);
  const treeOpen = useExplorer(leftOpen);
  const rightOpen = useExplorer(detailsShown);
  useExplorer((s) => s.treeView);
  const settingsOpen = useExplorer((s) => s.settingsOpen);
  const scriptsShown = usePanel((s) => s.open && s.tab === "scripts");
  const layout = useViewLayout((s) => s.layout);
  useViewLayout((s) => s.covered);
  useAgent((s) => s.open);
  usePlugins((s) => s.list);
  usePlugins((s) => s.consents);
  usePlugins((s) => s.runtime);
  usePanels((s) => s.list);
  // Tests: there when a package has tests
  const hasTests = useTests((s) => !!s.info?.packages.length);
  const says = useSays();

  const open = side === "left" ? treeOpen : rightOpen;
  const content = side === "right" ? rightContent() : undefined;
  const pair = content && ("split" in content ? content.split : ([content.view, undefined] as const));
  const top = side === "left" ? (isWideSpace(space) ? undefined : leftTop()) : pair?.[0];
  const low = side === "left" ? lowShownOf("left") : pair?.[1];

  const shown = project ? railOf(side).filter((v) => v.id !== "tests" || hasTests) : side === "left" ? railIcons().filter((v) => v.id === "projects" || v.id === "settings") : railOf(side).filter((v) => !v.kind && v.id !== "projects");
  const g = railGroupsOf(side, shown);
  const icons = new Map<ViewId, RailIcon>();
  for (const group of ["top", "low", "foot"] as const)
    g[group].forEach((view, i) => {
      const { id } = view;
      const spot: IconSpot = { side, low: group === "low", foot: group === "foot", before: g[group][i - 1]?.id, after: g[group][i + 1]?.id };
      const s = says(view);
      // a panel made from an icon's menu opens in that icon's place (contract IDE-209)
      const more = (entries: MenuEntry[]) => withNewPanel(entries, placeAt(side, group === "low"));
      const place = atFoot(layout, view) ? "foot" : (placeOfView(id) ?? side);
      if (view.kind) {
        const on = view.kind === "space" ? space === id : id === "scripts" ? scriptsShown : settingsOpen;
        const run = () => (view.kind === "space" ? toggleSpace(id, on) : id === "scripts" ? (on ? hidePanel() : showPanel("scripts")) : useExplorer.getState().setSettingsOpen(!on));
        icons.set(id, { view, group, ...s, active: on, mark: on ? ((open && markOf(id, top, low)) || "full") : undefined, run, menu: () => more(iconMenu({ view, label: view.title, on, run, place, spot, moved: isMoved(layout) })) });
        return;
      }
      // with no project open the Projects list is the window's side bar, never folded
      const mark = !project && id === "projects" ? "full" : markOf(id, top, low);
      const folded = project && !open;
      const menu = () => {
        if (side === "right") return more(railMenu(view, shown.filter((v) => !v.kind), undefined, spot, shown.some((v) => v.kind)));
        const st = tabMenuState("left", id, open ? [top, low].filter((x): x is ViewId => !!x) : []);
        return more(st ? viewTabMenu({ ...st, spot }) : []);
      };
      icons.set(id, { view, group, ...s, active: !!mark && !folded, mark, folded: !!mark && folded, run: () => (project || side === "right" ? pickView(id, side, !!mark && !folded) : undefined), menu });
    });
  return { icons, shown };
}

/**
 * A right-click on a rail beside its icons: New panel…, Paste panel (contract IDE-209) │ every view back, hide
 * the right rail │ the side panel folded or out again. Under the line of the bottom place, a new panel goes there.
 */
export function openRailMenu(e: MouseEvent<HTMLElement>, side: Side) {
  const line = e.currentTarget.querySelector("[data-rail-divider]");
  const low = !!line && e.clientY > line.getBoundingClientRect().top;
  const ex = useExplorer.getState();
  openMenu(
    e,
    () => railSpaceMenu({ side, low, project: !!ex.snapshot, open: side === "left" ? leftOpen(ex) : detailsShown(ex), moved: isMoved(useViewLayout.getState().layout), held: railOf(side).some((v) => v.kind) }),
    side === "left" ? "Left side bar" : "Right side bar",
  );
}
export function railSpaceMenu(o: { side: Side; low: boolean; project: boolean; open: boolean; moved: boolean; held: boolean }, a: ViewMenuActions = VIEW_ACTIONS): MenuEntry[] {
  const { side } = o;
  const unfold = () => (side === "left" ? useExplorer.getState().setTreeOpen(true) : useExplorer.getState().setDetailsOpen(true));
  return groups(
    newPanelMenu(placeAt(side, o.low)),
    [{ type: "item", value: "reset-all", label: "Reset all view locations", disabled: !o.moved, onSelect: a.resetAll }, ...(side === "right" ? [hideRailEntry(o.held, a)] : [])],
    // with no project open the Projects list is the window's side bar, never folded
    !o.project ? [] : [o.open ? foldEntry(side, a.fold) : { type: "item", value: "unfold", label: side === "left" ? "Show the side panel" : "Show the sidebar", hint: FOLD_HINT[side](), onSelect: unfold }],
  );
}
