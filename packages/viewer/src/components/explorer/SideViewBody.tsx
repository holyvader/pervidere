import { ActionIconButton, Button, ContextMenu, Flex, Kbd, Text, textPx } from "@pervidere/design-system";
import { IconFolderTree, IconList, IconLocate, IconNameGroups, IconPanelBottom, IconRescan } from "@pervidere/design-system/icons";
import { routesEntry } from "../routesMenu.tsx";
import { RoutesRequests } from "./RoutesRequests.tsx";
import { usePersistentState } from "../../lib/settings.ts";
import { isComparison } from "../../lib/diff.ts";
import { type KeyboardEvent, useCallback, useMemo, useRef, useState } from "react";

/** The project's root folder, for the menu off the rows. */
const ROOT: FileTarget = { path: "", folder: true };
const NONE: ReadonlySet<string> = new Set();
import { plainFileKey, type TreeNode } from "../../graph/tree.ts";
import { useExplorer, diagramOpen } from "../../store.ts";
import { drawable, pickedFiles, pickKeys, topPicks } from "../../graph/picks.ts";
import { addPicked as addToDiagram } from "../../lib/addPicked.ts";
import { ChangesList } from "../ChangesList.tsx";
import { followInView } from "../../lib/follow.ts";
import { fileNodeId, keepTab, openNodeInCode, openPlainFile, useCodeEditor } from "../../lib/codeEditor.ts";
import { useTreeReveal } from "../../lib/treeReveal.ts";
import { hasCallTree } from "../../graph/callTree.ts";
import { type Activation, ElementTree } from "../picker/ElementTree.tsx";
import { treeMenuEntries } from "../treeMenu.tsx";
import { fileRowKey, plainRowMenu } from "../menus/fileTreeMenu.tsx";
import { askDelete, canDelete } from "../../lib/deleteFile.ts";
import { nameGroupEntries } from "../menus/nameGroupMenu.tsx";
import { setNameGroups, useNameGroups } from "../../lib/nameGroups.ts";
import { type FileTarget, fileTargetOf, useFilesGone } from "../../lib/fileOps.ts";
import { selectionMenu } from "../menus/selectionMenu.tsx";
import { ChangesCount, ChangesView } from "../git/ChangesView.tsx";
import { ExplorerSection } from "./ExplorerSection.tsx";
import { Outline } from "./Outline.tsx";
import { OUTLINE_SECTION } from "../../lib/features.ts";
import { SearchCount, SearchView } from "./SearchView.tsx";

import { setSearchPlace } from "../../lib/panel.ts";
import { focusEditor, showSideView } from "../../lib/sideViews.ts";
import { ViewBody } from "../containers/viewHost.tsx";
import { refreshGitStatus } from "../../lib/gitStatus.ts";
import { ViewBar } from "../containers/ViewBar.tsx";
import { nodesOfKind } from "../../graph/perProject.ts";

/**
 * The left side views' bodies (Explorer, Search, Changes), wherever their container is (R5): the left
 * sidebar (FileTree), the right sidebar or the bottom panel. A row click shows its details (and opens
 * it); on the diagram it's also selected and centred there. The + next to a name, or "Add to diagram"
 * in the details, adds it.
 */
export function SideViewBody({ view }: { view: "project" | "search" | "diff" }) {
  const snapshot = useExplorer((s) => s.snapshot);
  // the Routes section: the route tree, or each route's backend requests side by side (CT1)
  const [routesView, setRoutesView] = usePersistentState<"tree" | "requests">("pervidere.routesView", "tree");
  const grouped = useNameGroups(snapshot?.rootDir).on;
  const graph = useExplorer((s) => s.graph);
  const selection = useExplorer((s) => s.inspectedId ?? s.selectedId);
  const viewMode = useExplorer((s) => s.viewMode);
  const diagramView = useExplorer((s) => diagramOpen(s));
  const activeFile = useCodeEditor((s) => s.active);
  const revealed = useTreeReveal((s) => s.n);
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
  const hasRoutes = !!snapshot && nodesOfKind(snapshot, "route").length > 0;
  const hasLibraries = !!snapshot && nodesOfKind(snapshot, "external").length > 0;
  // where the Files section draws its filter row: under the view's bar
  const [filterSlot, setFilterSlot] = useState<HTMLDivElement | null>(null);
  const comparing = !!snapshot && isComparison(snapshot);
  const showChanges = view === "diff" && comparing;
  // rows picked together (⌘ / ⇧-click): added to the diagram at once from the bar at the foot (or ⏎), cut,
  // copied or deleted. They end with their project, and when files moved or went.
  const [picked, setPicked] = useState<ReadonlySet<string>>(NONE);
  const gone = useFilesGone((s) => s.n);
  const picksOf = `${snapshot?.rootDir ?? ""}|${gone}`;
  const [pickedIn, setPickedIn] = useState(picksOf);
  if (pickedIn !== picksOf) {
    setPickedIn(picksOf);
    setPicked(NONE);
  }
  const clearPicked = useCallback(() => setPicked(NONE), []);
  const pickedNow = useMemo(() => {
    if (!snapshot || !picked.size) return undefined;
    return { count: topPicks(snapshot, picked).length, files: pickedFiles(snapshot, picked), drawable: drawable(snapshot, picked).length };
  }, [snapshot, picked]);
  const onPick = useCallback((keys: string[], how: "toggle" | "range" | "set" | "clear") => {
    setPicked((prev) => {
      if (how === "clear") return NONE;
      if (how === "set") return new Set(keys);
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
    addToDiagram(picked);
    setPicked(NONE);
  }, [picked]);
  // a row's right-click menu (or the panel's own, off the rows: just the routes)
  // (off the rows: `place` "files" is the project's root folder, "routes" the routes on the diagram)
  const [menu, setMenu] = useState<{ node?: TreeNode; place?: "files" | "routes" | "picked"; at: { x: number; y: number } } | null>(null);
  const onRowMenu = useCallback((node: TreeNode, at: { x: number; y: number }) => setMenu({ node, at }), []);
  // on one of several picked rows (or the bar that counts them): the menu of them all
  const menuKeys = menu?.node ? pickKeys(menu.node) : [];
  const pickedMenu = !!pickedNow && (menu?.place === "picked" || (picked.size > 1 && menuKeys.length > 0 && menuKeys.every((k) => picked.has(k))));
  const menuEntries = useMemo(() => {
    if (!menu) return [];
    if (pickedMenu) return selectionMenu(picked, { on: menu.node && fileTargetOf(menu.node), clear: clearPicked });
    if (menu.node) return treeMenuEntries(menu.node, showChanges);
    if (menu.place === "files") return plainRowMenu(ROOT, nameGroupEntries());
    const routes = diagramView ? routesEntry(showChanges) : null;
    return routes ? [routes] : [];
  }, [menu, showChanges, diagramView, picked, pickedMenu, clearPicked]);
  // a focused row's file keys (⌘C / ⌘X / ⌘V, ⌘D, F2, ⌘⌫): a scanned file's delete asks with its users listed
  const onRowKey = useCallback((n: TreeNode, e: KeyboardEvent) => fileRowKey(n, e, n.id && canDelete(n.id) ? () => askDelete(n.id!) : undefined, pickedNow?.files), [pickedNow]);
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
      const v = n.id ? hasCallTree(snapshot, index, n.id) || n.children.some(has) : n.kind === "folder" || n.kind === "group" ? n.children.some(has) : false;
      memo.set(n, v);
      return v;
    };
    return (n: TreeNode) => (has(n) ? null : "No call tree: it calls nothing");
  }, [callsView, snapshot, index]);
  const onDiagram = useMemo(() => new Set(graph.elements.map((e) => e.id)), [graph]);
  const drawn = useCallback((n: TreeNode) => onDiagram.has(n.id ?? n.key), [onDiagram]);
  // a row: its details (on the diagram, as the main view → selected and centred there; else shown in the details)
  const activate = useCallback(
    (n: TreeNode, how: Activation = "open") => {
      // a click shows the file in the preview tab and leaves the keys in the tree; Enter or a double-click
      // opens it for good and moves to the code (VS Code's, IntelliJ's)
      const opts = how === "peek" ? { preview: true, keepFocus: true } : undefined;
      // (the preview tab opened by the first click of a double one stays)
      const file = n.plain ? n.path : n.id && snapshot?.nodes[n.id]?.filePath;
      if (how === "open" && file) keepTab(file);
      // a file the scan didn't model: its code (read only when the Code view has no language for it)
      if (n.plain) return void openPlainFile(n.path, opts);
      if (!n.id && n.kind !== "folder") return; // the Routes / Libraries groups only open
      const id = n.id ?? n.key;
      // the render stack as the main view: go there in it first (the place left keeps its details)
      followInView(id);
      const st = useExplorer.getState();
      // the editor: the file opens in the focused group, in that group's view (design: per-file views)
      openNodeInCode(id, undefined, opts);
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
    [onDiagram, snapshot],
  );

  return (
    <ViewBody display="flex" flexDirection="column" overflowY="hidden">
      <ViewBar title={view === "diff" ? "Changes" : view === "search" ? "Search" : "Explorer"} note={view === "search" ? <SearchCount /> : view === "diff" && !showChanges ? <ChangesCount /> : undefined}>
        {view === "project" && openedId && (
          <ActionIconButton
            label={viewMode === "code" ? "Select the open file in the tree" : "Select the element shown in the tree"}
            icon={<IconLocate />}
            size="2xs"
            color="fg.subtle"
            onClick={() => setLocated({ id: openedId, n: (located?.n ?? 0) + 1, for: selection, view: viewMode })}
          />
        )}
        {view === "project" && snapshot && (
          <ActionIconButton
            label={grouped ? "Stop grouping by shared name" : "Group by shared name"}
            icon={<IconNameGroups />}
            size="2xs"
            color={grouped ? "fg" : "fg.subtle"}
            bg={grouped ? "bg.muted" : undefined}
            aria-pressed={grouped}
            onClick={() => setNameGroups(snapshot.rootDir, !grouped)}
          />
        )}
        {view === "diff" && !showChanges && <ActionIconButton label="Refresh" icon={<IconRescan />} size="2xs" color="fg.subtle" onClick={() => void refreshGitStatus()} />}
        {view === "search" && <ActionIconButton label="Show the search in the bottom panel" icon={<IconPanelBottom />} size="2xs" color="fg.subtle" onClick={() => (setSearchPlace("bottom"), useExplorer.getState().setTreeView("project"), showSideView("search"))} />}
      </ViewBar>
      <Flex
        direction="column"
        flex="1"
        minH="0"
        className="pv-filetree"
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
          // with rows picked, ⏎ adds them to the open diagram (not the focused row's own action), Esc lets them go
          if (!picked.size || (e.target as HTMLElement).matches("input")) return;
          if (e.key === "Enter" && diagramView) {
            e.preventDefault();
            e.stopPropagation();
            addPicked();
          } else if (e.key === "Escape") {
            e.stopPropagation();
            clearPicked();
          }
        }}
        onKeyDown={(e) => {
          if (e.key !== "Escape" || e.defaultPrevented) return;
          // Esc: back to the code (a filter is cleared first: ElementTree)
          if (view === "project") focusEditor();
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
          <>
          <div ref={setFilterSlot} className="pv-xfilter" />
          <div className="pv-xsections">
            <ExplorerSection id="files" title={projectName} grow={3} menu={() => plainRowMenu(ROOT, nameGroupEntries())}>
              <ElementTree mode="browse" section="files" onRowKey={onRowKey} onActivate={activate} drawn={drawn} selectedId={selectedId} revealNonce={(located?.n ?? 0) + revealed} onRowMenu={onRowMenu} picked={picked} onPick={onPick} canAdd={diagramView} inactive={noCalls} inputRef={inputRef} placeholder="Find a file" filterInto={filterSlot} />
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
          </>
        )}
      </Flex>
      {pickedNow && (diagramView || pickedNow.files.length > 0) && (
        <Flex
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setMenu({ place: "picked", at: { x: e.clientX, y: e.clientY } });
          }}
          align="center" gap="2" px="3" py="2" flexShrink={0} borderTopWidth="1px" borderColor="border" bg="bg.subtle" role="toolbar" aria-label="Picked elements">
          <Text flex="1" minW="0" fontSize={textPx(12)} fontWeight="medium" truncate>
            {pickedNow.count} selected
          </Text>
          <Button size="2xs" variant="ghost" onClick={clearPicked}>
            Clear
          </Button>
          <Button size="2xs" colorPalette="accent" onClick={addPicked} disabled={!pickedNow.drawable} title={!pickedNow.drawable ? "The diagram draws only the code files the app reads" : diagramView ? "Add them to the diagram (⏎); or drag them onto it" : "Open the diagram with them on it"}>
            Add to diagram {diagramView && <Kbd size="sm">⏎</Kbd>}
          </Button>
        </Flex>
      )}
      <ContextMenu at={menu?.at ?? null} onClose={() => setMenu(null)} entries={menuEntries} title={pickedMenu ? `${pickedNow!.count} selected` : menu?.node?.name ?? (menu?.place === "files" ? projectName : undefined)} />
    </ViewBody>
  );
}
