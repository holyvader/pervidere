import { ActionIconButton, Box, Flex, textPx } from "@pervidere/design-system";
import { IconBot, IconContracts, IconDiff, IconFiles, IconFlows, IconGitGraph, IconProjects, IconScripts, IconSearch, IconSettings, IconTests } from "@pervidere/design-system/icons";
import { useClaudeTabStates } from "../lib/openProjects.ts";
import type { ReactNode } from "react";
import { isComparison } from "../lib/diff.ts";
import { usePlugins } from "../lib/pluginsStore.ts";
import { type TreeView, useExplorer } from "../store.ts";
import { isMac, keyHint } from "../lib/keymap.ts";
import { hidePanel, showPanel, usePanel } from "../lib/panel.ts";
import { toggleGitSpace } from "../lib/gitSpace.ts";
import { useScripts } from "../lib/scripts.ts";
import { pickSideView } from "../lib/sideViews.ts";
import { useGitStatus } from "../lib/gitStatus.ts";
import { sideViewItems, treeViewOf } from "../lib/pluginBridge.ts";
import { usePluginViews } from "../lib/pluginViews.ts";
import { PluginIcon } from "./plugins/pluginIcon.tsx";
import { useContractViews } from "../lib/contracts.ts";
import { showPlace } from "../lib/libraryPlace.ts";
import { useRuns } from "./flows/useFlows.ts";
import { useAssistants } from "../lib/assistants.ts";
import { useTests } from "../lib/tests.ts";
import { endDrag, lowShownOf, lowViewsOf, revealView, startDrag, useViewLayout, VIEW_DRAG_TYPE, viewsInContainer } from "../lib/viewContainers.ts";
import type { RailMark } from "../lib/viewLayout.ts";
import { viewDropProps } from "./containers/viewDrop.ts";
import { tabMenuState, viewTabMenu } from "./containers/viewMenus.tsx";
import { ViewIcon } from "./containers/viewIcon.tsx";
import { openMenu } from "../lib/menuHost.ts";
import { isPanelView, usePanels } from "../lib/panels.ts";
import { isWorking, useAgent } from "../lib/agent.ts";

const MOD = isMac ? "⌘" : "Ctrl+";
const SHIFT_MOD = isMac ? "⇧⌘" : "Ctrl+Shift+";
const CTRL_SHIFT = isMac ? "⌃⇧" : "Ctrl+Shift+";

/**
 * The left edge, as in VS Code's activity bar: Explorer (the project's files, routes, libraries,
 * outline), Search (find in files), Changes (a comparison's changed files, else your changes against
 * HEAD and what to compare with; a badge with the count), and at the foot Scripts (the bottom panel's Scripts
 * tab; a badge while some run) and Settings. The active one's icon again folds the side panel away, and back.
 * ⇧⌘E / ⇧⌘F / ⌃⇧G pick the first three (App.tsx).
 */
export function ActivityBar() {
  const snapshot = useExplorer((s) => s.snapshot);
  const view = useExplorer((s) => s.treeView);
  const open = useExplorer((s) => s.treeOpen);
  const settingsOpen = useExplorer((s) => s.settingsOpen);
  const scriptsShown = usePanel((s) => s.open && s.tab === "scripts");
  const running = useScripts((s) => Object.values(s.runs).filter((r) => r.summary.status === "running").length);
  const comparing = !!snapshot && isComparison(snapshot);
  // a comparison's changed elements; else the files changed against HEAD (or the base branch)
  const local = useGitStatus((s) => (s.dir && s.dir === snapshot?.rootDir ? (s.status?.files.length ?? 0) : 0));
  // plugin side views (design §1): after Scripts, behind a hairline, at most 3
  usePlugins((s) => s.list);
  usePlugins((s) => s.consents);
  usePlugins((s) => s.runtime);
  const pluginItems = sideViewItems();
  const badges = usePluginViews((s) => s.states);
  const space = useExplorer((s) => s.pluginSpace?.view);
  // Tests (design §2.1): shown when a package has tests; the badge counts failures, the run tone while running
  const hasTests = useTests((s) => !!s.info?.packages.length);
  const testsFailed = useTests((s) => Object.values(s.results).filter((r) => r.status === "failed").length + Object.values(s.fileResults).filter((f) => f.status === "failed" && !!f.errors?.length).length);
  const testsRunning = useTests((s) => s.run?.status === "running");
  // Contracts: always there (a project's first contract is made in it); the badge counts broken lines
  const contractsBroken = useContractViews().reduce((n, v) => n + (v.counts.broken ?? 0), 0);
  // threads waiting for an answer anywhere (the Projects item's badge; the top bar says it too)
  const needsYou = useClaudeTabStates((s) => new Set(Object.entries(s).filter(([, v]) => v === "needs-input").map(([k]) => k)).size);
  // view containers (R5): the movable views living here now (moved-out ones leave, moved-in ones join)
  useViewLayout((s) => s.layout);
  usePanels((s) => s.list);
  const claudeRunning = useAgent(isWorking);
  const leftViews = snapshot ? viewsInContainer("left") : [];
  const here = new Set(leftViews.map((v) => v.id));
  // the left panel's two places (contract IDE-112): the view on top and, while one lives there, the view of the bottom place
  const low = snapshot ? lowShownOf("left") : undefined;
  const side = (id: string): Marked =>
    low === id ? { active: open, mark: "bottom", folded: !open } : { active: !space && open && view === id, mark: !space && view === id ? (low ? "top" : "full") : undefined, folded: !open };
  const ws = (on: boolean): Marked => ({ active: on, mark: on ? (low && open ? "top" : "full") : undefined });
  const pick = (id: string) => (low === id ? (open ? useExplorer.getState().setTreeOpen(false) : revealView(id)) : pickSideView(id as TreeView));
  const changes = comparing && snapshot.diff ? Object.keys(snapshot.diff.nodes).length + Object.keys(snapshot.diff.removed).length : local;
  // the rail's two groups (contract IDE-114): the views of the top place first, then, under a line, the views of the bottom place
  const lowIds = new Set(snapshot ? lowViewsOf("left").map((v) => v.id) : []);
  type Group = "top" | "low";
  const inGroup = (id: string, g: Group) => here.has(id) && lowIds.has(id) === (g === "low");
  const viewItems = (g: Group) => (
    <>
          {inGroup("project", g) && <Item view="project" label={`Explorer (${SHIFT_MOD}E)`} {...side("project")} icon={<IconFiles />} onClick={() => pick("project")} />}
          {inGroup("search", g) && <Item view="search" label={`Search (${SHIFT_MOD}F)`} {...side("search")} icon={<IconSearch />} onClick={() => pick("search")} />}
          {inGroup("diff", g) && <Item
            view="diff"
            label={comparing ? `Changes (${CTRL_SHIFT}G)` : `Changes: what you changed${local ? ` (${local} ${local === 1 ? "file" : "files"})` : ""}, or compare a branch (${CTRL_SHIFT}G)`}
            {...side("diff")}
            icon={<IconDiff />}
            badge={changes || undefined}
            onClick={() => pick("diff")}
          />}
          {/* Details / Claude moved to the left sidebar (R5) */}
          {leftViews
            .filter((v) => (v.id === "details" || v.id === "claude") && inGroup(v.id, g))
            .map((v) => (
              <Item key={v.id} view={v.id} label={v.title} {...side(v.id)} icon={<ViewIcon id={v.id} />} badge={v.id === "claude" && claudeRunning ? true : undefined} badgeTone="run" onClick={() => (open && (view === v.id || low === v.id) ? useExplorer.getState().setTreeOpen(false) : revealView(v.id))} />
            ))}
    </>
  );
  const pluginViewItems = (g: Group) =>
    pluginItems
      .filter((it) => (it.decl.tabs ? g === "top" : inGroup(treeViewOf(it.key), g)))
      .map((it) => {
        const tv = treeViewOf(it.key);
        return (
          <Item
            key={it.key}
            view={it.decl.tabs ? undefined : tv}
            label={`${it.decl.title} · ${it.plugin.manifest!.name}`}
            {...(it.decl.tabs ? ws(space === tv) : side(tv))}
            icon={<PluginIcon name={it.decl.icon} tone={null} size={16} />}
            badge={badges[it.key]?.badge}
            onClick={() => (it.decl.tabs ? pickSideView(tv, true) : pick(tv))}
          />
        );
      });
  // custom panels: each a side view, after the plugins', while it lives here
  const panelItems = (g: Group) =>
    leftViews
      .filter((v) => isPanelView(v.id) && inGroup(v.id, g))
      .map((v) => <Item key={v.id} view={v.id} label={v.title} {...side(v.id)} icon={<ViewIcon id={v.id} />} onClick={() => pick(v.id)} />);
  return (
    <Flex {...viewDropProps("left")} data-activity-bar="" role="tablist" aria-label="Side views" aria-orientation="vertical" direction="column" align="center" gap="1" py="1.5" w="40px" flexShrink={0} bg="panel.bg" borderRightWidth="1px" borderColor="border">
      {/* Projects (design board 1): every folder and worktree; the only side view with no project open */}
      <Item label="Projects" {...(snapshot ? side("projects") : ws(true))} icon={<IconProjects />} badge={needsYou || undefined} badgeTone="fail" onClick={() => (snapshot ? pickSideView("projects") : undefined)} />
      {snapshot && (
        <>
          {viewItems("top")}
          {/* the Git workspace (GT1: its log, branches, merge requests): in and out again, like Tests; no badge (D11) */}
          <Item label={`Git (${keyHint("gitLog")})`} {...ws(space === "git")} icon={<IconGitGraph />} onClick={toggleGitSpace} />
          {hasTests && (
            <Item
              label={testsFailed ? `Tests, ${testsFailed} failed` : testsRunning ? "Tests, running" : "Tests"}
              {...ws(space === "tests")}
              icon={<IconTests />}
              badge={testsFailed || (testsRunning ? true : undefined)}
              badgeTone={testsRunning ? "run" : "fail"}
              onClick={() => pickSideView("tests", true)}
            />
          )}
          <Item label={contractsBroken ? `Contracts, ${contractsBroken} broken` : "Contracts"} {...ws(space === "contracts")} icon={<IconContracts />} badge={contractsBroken || undefined} badgeTone="contract" onClick={() => pickSideView("contracts", true)} />
          <FlowsItem {...ws(space === "flows")} />
          {pluginItems.some((it) => it.decl.tabs || inGroup(treeViewOf(it.key), "top")) && <Box w="16px" h="1px" bg="border" my="2" />}
          {pluginViewItems("top")}
          {panelItems("top")}
          {/* the views that live in the bottom place, under a line: where an icon sits says where it opens (contract IDE-114) */}
          {lowIds.size > 0 && <Box w="22px" h="1px" bg="fg.subtle" my="2" flexShrink={0} role="separator" aria-label="Views of the bottom place" data-rail-divider="" />}
          {viewItems("low")}
          {pluginViewItems("low")}
          {panelItems("low")}
        </>
      )}
      <Box flex="1" />
      {/* Scripts only opens the bottom panel's tab: with Settings at the foot, not among the side views (S1) */}
      {snapshot && <Item label="Scripts (in the panel)" active={scriptsShown} icon={<IconScripts />} badge={running || undefined} badgeTone="run" onClick={() => (scriptsShown ? hidePanel() : showPanel("scripts"))} />}
      <Item label={`Settings (${MOD},)`} active={settingsOpen} icon={<IconSettings />} onClick={() => useExplorer.getState().setSettingsOpen(!settingsOpen)} />
    </Flex>
  );
}

/** Agents & flows (only flows with every assistant off): the badge says a run waits for you, or a dot that one goes on. */
function FlowsItem(m: Marked) {
  const { runs, waiting } = useRuns();
  const running = runs.some((r) => r.state === "running");
  const aiOn = useAssistants((s) => s.on.length > 0);
  const name = aiOn ? "Agents & flows" : "Flows";
  return <Item label={waiting.size ? `${name}, a flow needs you` : running ? `${name}, a flow is running` : name} {...m} icon={aiOn ? <IconBot /> : <IconFlows />} badge={waiting.size || (running ? true : undefined)} badgeTone={waiting.size ? undefined : "run"} onClick={() => (m.active ? pickSideView("flows", true) : showPlace())} />;
}

/** Whether an item's view is on screen, and how the rail marks it: the whole hexagon, or its upper or lower half; an outline while the panel is folded. */
interface Marked {
  active: boolean;
  mark?: RailMark;
  folded?: boolean;
}

function Item({ label, active, mark = active ? "full" : undefined, folded, icon, badge, badgeTone, onClick, view }: Marked & { label: string; icon: ReactNode; badge?: number | true; badgeTone?: "run" | "fail" | "contract"; onClick: () => void; view?: string }) {
  const filled = mark === "full" && !folded;
  // a movable view's item (R5): drags to another container; its menu has Move to ▸
  const movable = view
    ? {
        draggable: true,
        "data-view": view,
        onDragStart: (e: React.DragEvent) => {
          e.dataTransfer.setData(VIEW_DRAG_TYPE, view);
          e.dataTransfer.effectAllowed = "move";
          startDrag(view);
        },
        onDragEnd: endDrag,
        onContextMenu: (e: React.MouseEvent) =>
          openMenu(e, () => {
            const ex = useExplorer.getState();
            const st = tabMenuState("left", view, ex.treeOpen ? [...(ex.pluginSpace ? [] : [ex.treeView]), ...(lowShownOf("left") ? [lowShownOf("left")!] : [])] : []);
            return st ? viewTabMenu(st) : [];
          }, label),
      }
    : {};
  return (
    <Box position="relative" w="full" display="flex" justifyContent="center" data-mark={mark} data-folded={mark && folded ? "" : undefined} {...movable}>
      <ActionIconButton role="tab" aria-selected={active} label={label} icon={icon} size="sm" className={filled ? "pv-hexview" : mark ? "pv-hexmark" : undefined} data-mark={mark} data-folded={mark && folded ? "" : undefined} color={mark ? undefined : "fg.subtle"} onClick={onClick} />
      {/* a number, or `true`: a dot in the tone (a test run in progress with nothing failed yet, design §2.1) */}
      {badge !== undefined && (
        <Box
          data-badge={badge === true ? "dot" : badge}
          position="absolute"
          right={badge === true ? "6px" : "3px"}
          bottom={badge === true ? "5px" : "2px"}
          minW={badge === true ? "8px" : "14px"}
          h={badge === true ? "8px" : "14px"}
          px={badge === true ? "0" : "1"}
          borderRadius="full"
          bg={badgeTone === "run" ? "diff.added.solid" : badgeTone === "fail" ? "tests.failed.solid" : badgeTone === "contract" ? "contract.broken.solid" : "diff.changed.solid"}
          color="bg"
          fontSize={textPx(9)}
          fontWeight="bold"
          lineHeight="14px"
          textAlign="center"
          pointerEvents="none"
        >
          {badge === true ? null : badge > 99 ? "99+" : badge}
        </Box>
      )}
    </Box>
  );
}
