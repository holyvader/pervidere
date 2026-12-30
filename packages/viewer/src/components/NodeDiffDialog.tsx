import { ActionIconButton, Box, Button, Checkbox, Flex, Modal, Text, textPx } from "@pervidere/design-system";
import { IconCode, IconPanelClose, IconPanelOpen } from "@pervidere/design-system/icons";
import type { GraphNode, Snapshot } from "@pervidere/schema";
import { type PointerEvent as ReactPointerEvent, useCallback, useMemo, useRef } from "react";
import type { TreeNode } from "../graph/tree.ts";
import { changeOf } from "../lib/diff.ts";
import { displayName } from "../lib/displayName.ts";
import { hasCode } from "../lib/nodeDiff.ts";
import { usePersistentState } from "../lib/settings.ts";
import { useExplorer, showCode } from "../store.ts";
import { CodeFind } from "./CodeFind.tsx";
import { NodeDiffView } from "./NodeDiffView.tsx";
import { copyText, groups, later } from "./menus/menuParts.ts";
import { ElementTree } from "./picker/ElementTree.tsx";
import { openCode, openFromDiff, showNodeCode } from "../lib/codeEditor.ts";
import { openMenu } from "../lib/menuHost.ts";
import { selectedTextAt, selectionGroup } from "./menus/textMenu.tsx";
import { clampWidth, sashKeyWidth, treeSashMenu } from "../lib/sash.ts";
import "./nodeCodeDialog.css";

/** The dialog's project tree: open (else a thin strip), remembered. */
const TREE_KEY = "pervidere.codeTreeOpen";
/** The tree leaves out what has no code to show here (assets, missing files, libraries): remembered, on by default. */
const HIDE_KEY = "pervidere.codeTreeHideNoCode";
/** The tree's width (CM2): dragged by its sash, remembered; double-click or the sash's menu resets it. */
const TREE_WIDTH_KEY = "pervidere.codeTreeWidth";
const TREE_WIDTH = 280;
const TREE_MIN = 180;
/** At most this much of the window (the code keeps the rest). */
const treeMax = () => Math.max(TREE_MIN, Math.round(window.innerWidth * 0.6));

/**
 * An element's code diff (before → after), for what a diff changed. Code as it is now is only in the
 * Code view (Bart, 2026-12-28: no second view of the same file): "Open in Code" goes there. On the
 * left, the project's tree (collapsible): a changed row opens its diff here, as a step of the same
 * history (`codeGo`), any other its code in the Code view.
 */
export function NodeDiffDialog({ node, snapshot }: { node: GraphNode; snapshot: Snapshot }) {
  const [treeOpen, setTreeOpen] = usePersistentState(TREE_KEY, true);
  const [treeWidth, setTreeWidth] = usePersistentState(TREE_WIDTH_KEY, TREE_WIDTH);
  const shownWidth = clampWidth(treeWidth, TREE_MIN, treeMax());
  const filterRef = useRef<HTMLInputElement>(null);
  const codeArea = useRef<HTMLDivElement>(null);
  // assets (images, styles…), missing files and libraries can't be shown on the right (yet): left out
  // unless asked for; a folder holding nothing else goes with them
  const [hideNoCode, setHideNoCode] = usePersistentState(HIDE_KEY, true);
  const keep = useMemo(() => {
    if (!hideNoCode) return undefined;
    const memo = new Map<TreeNode, boolean>();
    const shows = (n: TreeNode): boolean => {
      const known = memo.get(n);
      if (known !== undefined) return known;
      const target = n.id ? snapshot.nodes[n.id] : undefined;
      const ok = n.kind === "library" ? false : target ? hasCode(target) || n.children.some(shows) : n.children.some(shows);
      memo.set(n, ok);
      return ok;
    };
    return shows;
  }, [hideNoCode, snapshot]);
  const graph = useExplorer((s) => s.graph);
  const onDiagram = useMemo(() => new Set(graph.elements.map((e) => e.id)), [graph]);
  const drawn = useCallback((n: TreeNode) => onDiagram.has(n.id ?? n.key), [onDiagram]);
  const open = useCallback(
    (n: TreeNode) => {
      const target = n.id ? snapshot.nodes[n.id] : undefined;
      if (target && hasCode(target)) openFromDiff(target.id);
    },
    [snapshot],
  );

  // (removed: no file to open)
  const gone = changeOf(snapshot, node.id) === "removed";
  const close = () => useExplorer.getState().showCodeDiff(undefined);
  const openCodeView = () => {
    close();
    showNodeCode(node.id);
  };

  const title = (
    <Flex align="center" gap="3" minW="0" pr="8">
      <Text truncate>{displayName(node)}</Text>
      <Text as="span" fontFamily="mono" fontSize={textPx(12)} color="fg.subtle" fontWeight="normal" truncate>
        {node.filePath}
      </Text>
      {!gone && (
        <Button size="xs" variant="outline" rounded="l2" gap="1.5" flexShrink={0} onClick={openCodeView}>
          <IconCode size={13} /> Open in Code
        </Button>
      )}
    </Flex>
  );
  return (
    <Modal open onOpenChange={(o) => !o && close()} title={title} size="cover">
      {/* the window less the dialog's margins and title: the tree and the code scroll each on their own */}
      <Flex h="calc(100dvh - 190px)" minH="0" gap="3">
        {treeOpen ? (
          <>
          <Flex direction="column" w={`${shownWidth}px`} flexShrink={0} minH="0" borderWidth="1px" borderColor="border" rounded="lg" overflow="hidden" bg="panel.bg">
            <Flex align="center" h="32px" pl="3" pr="1" flexShrink={0} borderBottomWidth="1px" borderColor="border">
              <Text flex="1" fontSize={textPx(11)} fontWeight="semibold" color="fg.muted" textTransform="uppercase" letterSpacing="wider">
                Project
              </Text>
              <ActionIconButton label="Hide the project tree" icon={<IconPanelClose />} size="2xs" color="fg.subtle" onClick={() => setTreeOpen(false)} />
            </Flex>
            <Flex direction="column" flex="1" minH="0" className="pv-filetree">
              <ElementTree mode="browse" onActivate={open} drawn={drawn} selectedId={node.id} inputRef={filterRef} placeholder="Find a file or element" keep={keep} />
            </Flex>
            <Flex align="center" px="3" py="2" flexShrink={0} borderTopWidth="1px" borderColor="border" title="Assets (images, styles…), missing files and libraries: their code can't be shown here">
              <Checkbox checked={hideNoCode} onCheckedChange={setHideNoCode}>
                <Text fontSize={textPx(12)}>Hide files without code (assets)</Text>
              </Checkbox>
            </Flex>
          </Flex>
          <TreeSash width={shownWidth} onWidth={setTreeWidth} onHide={() => setTreeOpen(false)} />
          </>
        ) : (
          <Flex direction="column" align="center" py="1" flexShrink={0} borderWidth="1px" borderColor="border" rounded="lg" bg="panel.bg">
            <ActionIconButton label="Show the project tree" icon={<IconPanelOpen />} size="2xs" color="fg.subtle" onClick={() => setTreeOpen(true)} />
          </Flex>
        )}
        {/* the code, and ⌘F's bar over its top-right corner (it doesn't scroll with it) */}
        <Box position="relative" flex="1" minW="0" minH="0" display="flex">
          <Flex
            ref={codeArea}
            direction="column"
            flex="1"
            minW="0"
            minH="0"
            overflowY="auto"
            onContextMenu={(e) => {
              const t = e.target as HTMLElement;
              const row = t.closest<HTMLElement>("[data-line], tr[data-type]");
              const line = Number(row?.dataset.line ?? row?.dataset.b) || undefined;
              const text = row?.querySelector(".pv-code, .pv-cdiff__code")?.textContent ?? "";
              const goCode = (l: number) => {
                close();
                showCode();
                openCode({ file: node.filePath, line: l });
              };
              openMenu(
                e,
                () =>
                  groups(
                    selectionGroup(selectedTextAt(t)),
                    row
                      ? [
                          ...(line ? [{ type: "item" as const, value: "go", label: "Open in Code at this line", onSelect: () => goCode(line) }] : []),
                          { type: "item", value: "copy-line", label: "Copy line", onSelect: () => copyText(text, "the line") },
                          ...(line ? [{ type: "item" as const, value: "copy-pl", label: "Copy path:line", onSelect: () => copyText(`${node.filePath}:${line}`, "path and line") }] : []),
                        ]
                      : [],
                    [
                      ...(gone ? [] : [{ type: "item" as const, value: "code", label: "Open in Code", icon: <IconCode size={14} />, onSelect: later(openCodeView) }]),
                      { type: "item", value: "tree", label: treeOpen ? "Hide the project tree" : "Show the project tree", onSelect: () => setTreeOpen(!treeOpen) },
                    ],
                  ),
                row && line ? `${node.filePath.split("/").pop()}:${line}` : undefined,
              );
            }}
          >
            <NodeDiffView node={node} snapshot={snapshot} />
          </Flex>
          <CodeFind area={codeArea} />
        </Box>
      </Flex>
    </Modal>
  );
}

/**
 * Between the dialog's tree and its code (CM2): drag to resize the tree (remembered), double-click
 * for the default width, ← / → (⇧: bigger steps), Home / End; right-click: treeSashMenu.
 */
function TreeSash({ width, onWidth, onHide }: { width: number; onWidth: (w: number) => void; onHide: () => void }) {
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const startX = e.clientX;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    el.dataset.dragging = "";
    const move = (ev: PointerEvent) => onWidth(clampWidth(width + ev.clientX - startX, TREE_MIN, treeMax()));
    const up = () => {
      delete el.dataset.dragging;
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  return (
    <div
      className="pv-codedlg__sash"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the project tree"
      aria-valuenow={width}
      aria-valuemin={TREE_MIN}
      aria-valuemax={treeMax()}
      tabIndex={0}
      data-menu=""
      title="Drag to resize · double-click to reset"
      onPointerDown={onPointerDown}
      onDoubleClick={() => onWidth(TREE_WIDTH)}
      onKeyDown={(e) => {
        const next = sashKeyWidth(e.key, e.shiftKey, width, TREE_MIN, treeMax());
        if (next === undefined) return;
        e.preventDefault();
        onWidth(next);
      }}
      onContextMenu={(e) => openMenu(e, () => treeSashMenu(width, TREE_WIDTH, { reset: () => onWidth(TREE_WIDTH), hide: onHide }), "Project tree")}
    />
  );
}
