import { TestsSidePanel } from "./tests/TestsSidePanel.tsx";
import { ErrorBoundary } from "./errors/ErrorBoundary.tsx";
import { RECOVERY } from "./errors/recovery.ts";
import { ActionIconButton, Button, ContextMenu, Flex, Kbd, Panel, PanelBar, Text, textPx } from "@rae/design-system";
import { IconFilter, IconFolderTree, IconList, IconLocate, IconPanelClose } from "@rae/design-system/icons";
import { isComparison } from "../lib/diff.ts";
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";

/** The project's root folder, for the menu off the rows. */
const ROOT: FileTarget = { path: "", folder: true };
import { plainFileKey, type TreeNode } from "../graph/tree.ts";
import { isPluginTreeView, relationFilterOf, TREE_WIDTH, useExplorer, diagramOpen } from "../store.ts";
import { sideViewItem } from "../lib/pluginBridge.ts";
import { usePlugins } from "../lib/plugins.ts";
import { PluginSidePanel } from "./plugins/PluginView.tsx";
import { withContents } from "../graph/folder.ts";
import { ChangesList } from "./ChangesList.tsx";
import { followInView } from "./views/follow.ts";
import { fileNodeId, openNodeInCode, openPlainFile, useCodeEditor } from "../lib/codeEditor.ts";
import { useTreeReveal } from "../lib/treeReveal.ts";
import { hasCallTree } from "../graph/callTree.ts";
import { ElementTree } from "./picker/ElementTree.tsx";
import { routesEntry, treeMenuEntries } from "./treeMenu.tsx";
import { fileRowKey, plainRowMenu } from "./menus/fileTreeMenu.tsx";
import { askDelete, canDelete } from "../lib/deleteFile.ts";
import type { FileTarget } from "../lib/fileOps.ts";
import { ChangesView } from "./git/ChangesView.tsx";
import { ExplorerSection } from "./explorer/ExplorerSection.tsx";
import { Outline } from "./explorer/Outline.tsx";
import { OUTLINE_SECTION } from "../lib/features.ts";
import { SearchView } from "./explorer/SearchView.tsx";
import { ProjectsPanel } from "./projects/ProjectsPanel.tsx";
import { openFolderDialog } from "../lib/openFolder.ts";
import { RoutesRequests } from "./explorer/RoutesRequests.tsx";
import { usePersistentState } from "../lib/settings.ts";

/** The Projects panel's width when it was never resized (two-line rows want more than the tree). */
const PROJECTS_WIDTH = 340;

/**
 * The scanned files as a tree on the left — collapsible (to a thin strip) and resizable, both kept.
 * A row click shows its details (and opens it); on the diagram it's also selected and centred there.
 * With Code beside the main view, the row's file also opens there (a tab of its own when it isn't open).
 * The + next to a name, or "Add to diagram" in the details, adds it.
 */
export function FileTree() {
  const snapshot = useExplorer((s) => s.snapshot);
  // the Routes section: the route tree, or each route's backend requests side by side (CT1)
  const [routesView, setRoutesView] = usePersistentState<"tree" | "requests">("rae.routesView", "tree");
  const open = useExplorer((s) => s.treeOpen);
  const width = useExplorer((s) => s.treeWidth);
  const graph = useExplorer((s) => s.graph);
  const selection = useExplorer((s) => s.inspectedId ?? s.selectedId);
  const viewMode = useExplorer((s) => s.viewMode);
  const diagramView = useExplorer((s) => diagramOpen(s));
  const activeFile = useCodeEditor((s) => s.active);
  const revealed = useTreeReveal((s) => s.n);
  const { setTreeOpen, setTreeWidth } = useExplorer.getState();
  // "Select opened file" (IntelliJ's crosshair): the Code view's open file, else the element shown
  const openedId = useMemo(() => {
    if (!snapshot) return undefined;
    if (viewMode === "code") return activeFile ? (fileNodeId(snapshot, activeFile) ?? plainFileKey(activeFile)) : undefined;
    return selection;
  }, [snapshot, viewMode, activeFile, selection]);
  const [located, setLocated] = useState<{ id: string; n: number; for?: string; view: string }>();
  // the row marked: the one just located, until the selection or the view moves on
  const locatedNow = located && located.for === selection && located.view === viewMode ? located : undefined;
  // (a file the scan didn't model has no element to select: its row is marked while it's the open file)
  const selectedId = locatedNow?.id ?? (openedId?.startsWith("file:") ? openedId : selection);
  const inputRef = useRef<HTMLInputElement>(null);
  const routesInput = useRef<HTMLInputElement>(null);
  const librariesInput = useRef<HTMLInputElement>(null);
  const projectName = snapshot?.rootDir.split("/").pop() ?? "Project";
  const hasRoutes = useMemo(() => !!snapshot && Object.values(snapshot.nodes).some((n) => n.kind === "route"), [snapshot]);
  const hasLibraries = useMemo(() => !!snapshot && Object.values(snapshot.nodes).some((n) => n.kind === "external"), [snapshot]);
  const [filtering, setFiltering] = useState(false);
  // the activity bar's pick: Project (the whole tree) or Diff (a comparison's changes, file by file)
  const view = useExplorer((s) => s.treeView);
  usePlugins((s) => s.runtime);
  usePlugins((s) => s.list);
  const comparing = !!snapshot && isComparison(snapshot);
  const showChanges = view === "diff" && comparing;
  // rows picked to add together (⌘ / ⇧-click), then added at once from the bar at the foot (or ⏎)
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const onPick = useCallback((keys: string[], how: "toggle" | "range" | "clear") => {
    setPicked((prev) => {
      if (how === "clear") return new Set();
      const next = new Set(prev);
      for (const k of keys) {
        if (how === "range" || !next.has(k)) next.add(k);
        else next.delete(k);
      }
      return next;
    });
  }, []);
  const addPicked = useCallback(() => {
    if (!picked.size) return;
    const st = useExplorer.getState();
    const ids = st.snapshot ? withContents(st.snapshot, [...picked], relationFilterOf(st).libraries) : [...picked];
    st.requestAdd(ids, `${picked.size} elements from the tree`);
    setPicked(new Set());
  }, [picked]);
  // a row's right-click menu (or the panel's own, off the rows: just the routes)
  // (off the rows: `place` "files" is the project's root folder, "routes" the routes on the diagram)
  const [menu, setMenu] = useState<{ node?: TreeNode; place?: "files" | "routes"; at: { x: number; y: number } } | null>(null);
  const onRowMenu = useCallback((node: TreeNode, at: { x: number; y: number }) => setMenu({ node, at }), []);
  const menuEntries = useMemo(() => {
    if (!menu) return [];
    if (menu.node) return treeMenuEntries(menu.node, showChanges);
    if (menu.place === "files") return plainRowMenu(ROOT);
    const routes = diagramView ? routesEntry(showChanges) : null;
    return routes ? [routes] : [];
  }, [menu, showChanges, diagramView]);
  // a focused row's file keys (⌘C / ⌘X / ⌘V, ⌘D, F2, ⌘⌫): a scanned file's delete asks with its users listed
  const onRowKey = useCallback((n: TreeNode, e: KeyboardEvent) => fileRowKey(n, e, n.id && canDelete(n.id) ? () => askDelete(n.id!) : undefined), []);
  useEffect(() => {
    if (filtering) inputRef.current?.focus();
  }, [filtering]);

  // adding (picking rows, dragging them, the panel's routes) is the diagram's: not in the stack or tree
  // the call tree as the main view: what has no call tree to show is greyed out (still clickable: it says why)
  const callsView = useExplorer((s) => s.viewMode === "calls");
  const index = useExplorer((s) => s.index);
  const noCalls = useMemo(() => {
    if (!callsView || !snapshot || !index) return undefined;
    const memo = new Map<TreeNode, boolean>();
    const has = (n: TreeNode): boolean => {
      const known = memo.get(n);
      if (known !== undefined) return known;
      const v = n.id ? hasCallTree(snapshot, index, n.id) || n.children.some(has) : n.kind === "folder" ? n.children.some(has) : false;
      memo.set(n, v);
      return v;
    };
    return (n: TreeNode) => (has(n) ? null : "No call tree: it calls nothing");
  }, [callsView, snapshot, index]);
  const onDiagram = useMemo(() => new Set(graph.elements.map((e) => e.id)), [graph]);
  const drawn = useCallback((n: TreeNode) => onDiagram.has(n.id ?? n.key), [onDiagram]);
  // a row: its details (on the diagram, as the main view → selected and centred there; else shown in the details)
  const activate = useCallback(
    (n: TreeNode) => {
      // a file the scan didn't model: its code (read only when the Code view has no language for it)
      if (n.plain) return void openPlainFile(n.path);
      if (!n.id && n.kind !== "folder") return; // the Routes / Libraries groups only open
      const id = n.id ?? n.key;
      // the render stack as the main view: go there in it first (the place left keeps its details)
      followInView(id);
      const st = useExplorer.getState();
      // the editor: the file opens in the focused group, in that group's view (design: per-file views)
      openNodeInCode(id);
      // (selected and centred on the diagram too while its panel is open and it's drawn there)
      if (diagramOpen(st) && onDiagram.has(id)) {
        st.inspect(undefined);
        st.addNodes([id], { select: id, focus: id });
      } else {
        // its details replace the diagram's selection (cleared first: a selection change ends an inspection)
        st.select(undefined);
        st.inspect(id);
      }
    },
    [onDiagram],
  );

  // the Projects panel (activity bar: Projects): also the side bar with no project open, never folded then
  if (!snapshot || view === "projects")
    return (
      <Panel resize={{ width: Math.max(width, 300), onWidthChange: setTreeWidth, min: 300, max: 560, defaultWidth: PROJECTS_WIDTH, side: "left" }} collapse={{ collapsed: !!snapshot && !open, strip: null, width: 0 }} display="flex" flexDirection="column" overflowY="hidden">
        <ErrorBoundary area="Projects" kind="panel" recovery={RECOVERY.projects}>
          <ProjectsPanel onOpenFolder={() => openFolderDialog.open()} />
        </ErrorBoundary>
      </Panel>
    );
  // a plugin's side view (design §1): its own bar, filters and rows
  const pluginItem = isPluginTreeView(view) ? sideViewItem(view.slice("plugin:".length)) : undefined;
  if (view === "tests")
    return (
      <Panel resize={{ width, onWidthChange: setTreeWidth, min: 200, max: 560, defaultWidth: TREE_WIDTH, side: "left" }} collapse={{ collapsed: !open, strip: null, width: 0 }} display="flex" flexDirection="column" overflowY="hidden">
        <ErrorBoundary area="Tests" kind="panel" recovery={RECOVERY.tests}>
          <TestsSidePanel />
        </ErrorBoundary>
      </Panel>
    );
  if (pluginItem)
    return (
      <Panel resize={{ width, onWidthChange: setTreeWidth, min: 200, max: 560, defaultWidth: TREE_WIDTH, side: "left" }} collapse={{ collapsed: !open, strip: null, width: 0 }} display="flex" flexDirection="column" overflowY="hidden">
        <PluginSidePanel key={pluginItem.key} item={pluginItem} />
      </Panel>
    );
  return (
    <Panel
      resize={{ width, onWidthChange: setTreeWidth, min: 200, max: 560, defaultWidth: TREE_WIDTH, side: "left" }}
      // folded away entirely: the activity bar beside it opens it again
      collapse={{ collapsed: !open, strip: null, width: 0 }}
      display="flex"
      flexDirection="column"
      overflowY="hidden"
    >
      <PanelBar label={view === "diff" ? "Changes" : view === "search" ? "Search" : "Explorer"}>
        {view === "project" && openedId && (
          <ActionIconButton
            label={viewMode === "code" ? "Select the open file in the tree" : "Select the element shown in the tree"}
            icon={<IconLocate />}
            size="2xs"
            color="fg.subtle"
            onClick={() => setLocated({ id: openedId, n: (located?.n ?? 0) + 1, for: selection, view: viewMode })}
          />
        )}
        {view === "project" && (
          <ActionIconButton
            label={filtering ? "Stop filtering" : "Filter files"}
            icon={<IconFilter />}
            size="2xs"
            color={filtering ? "fg" : "fg.subtle"}
            bg={filtering ? "bg.muted" : undefined}
            aria-pressed={filtering}
            onClick={() => setFiltering(!filtering)}
          />
        )}
        <ActionIconButton label="Hide the file tree" icon={<IconPanelClose />} size="2xs" color="fg.subtle" onClick={() => setTreeOpen(false)} />
      </PanelBar>
      <Flex
        direction="column"
        flex="1"
        minH="0"
        className="rae-filetree"
        onContextMenu={(e) => {
          // off the rows (they open their own): the Files section → the project's root folder; the
          // Routes section and the changes → the routes, on the diagram only
          if (e.defaultPrevented) return;
          const section = (e.target as HTMLElement).closest<HTMLElement>("[data-xsection]")?.dataset.xsection;
          const place = view === "project" && section !== "routes" && section !== "libraries" ? "files" : section === "routes" || showChanges ? "routes" : undefined;
          if (!place || (place === "routes" && !(diagramView && routesEntry(showChanges)))) return;
          e.preventDefault();
          e.stopPropagation();
          setMenu({ place, at: { x: e.clientX, y: e.clientY } });
        }}
        onKeyDownCapture={(e) => {
          // with rows picked, ⏎ adds them (not the focused row's own action), Esc lets them go
          if (!picked.size || (e.target as HTMLElement).matches("input")) return;
          if (e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation();
            addPicked();
          } else if (e.key === "Escape") {
            e.stopPropagation();
            setPicked(new Set());
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape" && filtering) setFiltering(false);
        }}
      >
        {view === "search" ? (
          <SearchView />
        ) : showChanges ? (
          <ChangesList onActivate={activate} drawn={drawn} selectedId={selectedId} onRowMenu={onRowMenu} picked={diagramView ? picked : undefined} onPick={diagramView ? onPick : undefined} canAdd={diagramView} inactive={noCalls} />
        ) : view === "diff" ? (
          <ChangesView />
        ) : (
          // the Explorer: its sections (VS Code's), the project's files first
          <div className="rae-xsections">
            <ExplorerSection id="files" title={projectName} grow={3} menu={() => plainRowMenu(ROOT)}>
              <ElementTree mode="browse" section="files" onRowKey={onRowKey} onActivate={activate} drawn={drawn} selectedId={selectedId} revealNonce={(located?.n ?? 0) + revealed} onRowMenu={onRowMenu} picked={diagramView ? picked : undefined} onPick={diagramView ? onPick : undefined} canAdd={diagramView} inactive={noCalls} inputRef={inputRef} placeholder="Filter files…" hideFilter={!filtering} />
            </ExplorerSection>
            {hasRoutes && (
              <ExplorerSection
                id="routes"
                title="Routes"
                grow={1}
                actions={<ActionIconButton size="2xs" label={routesView === "requests" ? "Show the route tree" : "Requests per route"} icon={routesView === "requests" ? <IconFolderTree size={13} /> : <IconList size={13} />} aria-pressed={routesView === "requests"} onClick={() => setRoutesView(routesView === "requests" ? "tree" : "requests")} />}
                menu={() => [{ type: "item", value: "routes-view", label: routesView === "requests" ? "Show the route tree" : "Show requests per route", onSelect: () => setRoutesView(routesView === "requests" ? "tree" : "requests") }]}
              >
                {routesView === "requests" && snapshot ? (
                  <RoutesRequests snapshot={snapshot} />
                ) : (
                  <ElementTree mode="browse" section="routes" onActivate={activate} drawn={drawn} selectedId={selectedId} revealNonce={(located?.n ?? 0) + revealed} onRowMenu={onRowMenu} picked={diagramView ? picked : undefined} onPick={diagramView ? onPick : undefined} canAdd={diagramView} inactive={noCalls} inputRef={routesInput} hideFilter emptyText="No routes." />
                )}
              </ExplorerSection>
            )}
            {hasLibraries && (
              <ExplorerSection id="libraries" title="Libraries" grow={1} defaultOpen={false}>
                <ElementTree mode="browse" section="libraries" onActivate={activate} drawn={drawn} selectedId={selectedId} onRowMenu={onRowMenu} picked={diagramView ? picked : undefined} onPick={diagramView ? onPick : undefined} canAdd={diagramView} inactive={noCalls} inputRef={librariesInput} hideFilter emptyText="No libraries used." />
              </ExplorerSection>
            )}
            {OUTLINE_SECTION && (
              <ExplorerSection id="outline" title="Outline" grow={1}>
                <Outline selectedId={selection} onActivate={(id) => activate({ key: id, id, kind: "decl", name: id, path: "", children: [] })} />
              </ExplorerSection>
            )}
          </div>
        )}
      </Flex>
      {diagramView && picked.size > 0 && (
        <Flex align="center" gap="2" px="3" py="2" flexShrink={0} borderTopWidth="1px" borderColor="border" bg="bg.subtle" role="toolbar" aria-label="Picked elements">
          <Text flex="1" minW="0" fontSize={textPx(12)} fontWeight="medium" truncate>
            {picked.size} selected
          </Text>
          <Button size="2xs" variant="ghost" onClick={() => setPicked(new Set())}>
            Clear
          </Button>
          <Button size="2xs" colorPalette="accent" onClick={addPicked} title="Add them to the diagram (⏎); or drag them onto it">
            Add to canvas <Kbd size="sm">⏎</Kbd>
          </Button>
        </Flex>
      )}
      <ContextMenu at={menu?.at ?? null} onClose={() => setMenu(null)} entries={menuEntries} title={menu?.node?.name ?? (menu?.place === "files" ? projectName : undefined)} />
    </Panel>
  );
}
