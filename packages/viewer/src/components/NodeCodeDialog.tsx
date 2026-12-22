import { ActionIconButton, Box, Checkbox, Flex, Modal, SegmentedControl, Text, textPx } from "@pervidere/design-system";
import { IconPanelClose, IconPanelOpen } from "@pervidere/design-system/icons";
import type { GraphNode, Snapshot } from "@pervidere/schema";
import { type PointerEvent as ReactPointerEvent, useCallback, useMemo, useRef } from "react";
import type { TreeNode } from "../graph/tree.ts";
import { changeOf } from "../lib/diff.ts";
import { displayName } from "../lib/displayName.ts";
import { hasCode } from "../lib/nodeDiff.ts";
import { usePersistentState } from "../lib/settings.ts";
import { useExplorer, showCode } from "../store.ts";
import { CodeFind } from "./CodeFind.tsx";
import { EditorView } from "@codemirror/view";
import { DialogCodeEditor } from "./DialogCodeEditor.tsx";
import { declarationStep } from "../lib/dialogCodeNav.ts";
import { lineCol, nameAt } from "../lib/codeMirror.ts";
import { NodeDiffView } from "./NodeDiffView.tsx";
import { ElementTree } from "./picker/ElementTree.tsx";
import { openCode } from "../lib/codeEditor.ts";
import { keyHint } from "../lib/keymap.ts";
import { copyText, groups } from "./menus/elementMenu.tsx";
import { openMenu } from "./menus/menuHost.ts";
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
 * One dialog for an element's code, two tabs: Code (as it is now) and Diff (before → after, only
 * for what the comparison changed). The node's code and diff buttons open it on their tab
 * (`showCode` / `showCodeDiff`); the tab is the code view's current entry (`codeView`, `codeTab`),
 * so Back / Forward keep each step's tab. On the left, the project's tree (collapsible): a row with
 * code opens it here, as a step of the same history (`codeGo`).
 */
export function NodeCodeDialog({ node, snapshot, diff, line }: { node: GraphNode; snapshot: Snapshot; diff: boolean; line?: number }) {
  const change = changeOf(snapshot, node.id);
  const canDiff = !!change && hasCode(node);
  const tab = diff && canDiff ? "diff" : "code";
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
      if (target && hasCode(target)) useExplorer.getState().codeGo(target.id);
    },
    [snapshot],
  );

  const title = (
    <Flex align="center" gap="3" minW="0" pr="8">
      <Text truncate>{displayName(node)}</Text>
      <Text as="span" fontFamily="mono" fontSize={textPx(12)} color="fg.subtle" fontWeight="normal" truncate>
        {node.filePath}
      </Text>
      <SegmentedControl
        label="Code or diff"
        value={tab}
        onValueChange={(v) => useExplorer.getState().codeTab(v === "diff")}
        options={[
          { value: "code", label: "Code" },
          {
            value: "diff",
            label: "Diff",
            disabled: !canDiff,
            title: canDiff ? "What changed in this diff" : snapshot.diff ? "Not changed in this diff" : "Compare (in the toolbar) to see what changed",
          },
        ]}
      />
    </Flex>
  );
  return (
    <Modal open onOpenChange={(o) => !o && useExplorer.getState().showCode(undefined)} title={title} size="cover">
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
              <ElementTree mode="browse" onActivate={open} drawn={drawn} selectedId={node.id} inputRef={filterRef} placeholder="Filter files…" keep={keep} />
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
              // the Code tab's editor: the line and name at the point (CM3)
              const cm = t.closest<HTMLElement>(".cm-editor");
              const view = cm ? EditorView.findFromDOM(cm) : null;
              const at = view?.posAtCoords({ x: e.clientX, y: e.clientY }) ?? null;
              const cmLine = view && at !== null ? view.state.doc.lineAt(at) : undefined;
              const cmName = view && at !== null ? nameAt(view.state, at) : undefined;
              const row = cmLine ? cm : t.closest<HTMLElement>("[data-line], tr[data-type]");
              const line = cmLine?.number ?? (Number(row?.dataset.line ?? row?.dataset.b) || undefined);
              const text = cmLine?.text ?? row?.querySelector(".pv-code, .pv-cdiff__code")?.textContent ?? "";
              const goDecl = async () => {
                if (!view || !cmName) return;
                const { line: l, col } = lineCol(view.state.doc, cmName.from);
                const step = await declarationStep(snapshot, node.filePath, l, col, cmName.name);
                if (step) useExplorer.getState().codeGo(step.id, step.line);
                else useExplorer.getState().notify(`No other declaration of ${cmName.name} to go to`);
              };
              const goCode = (l: number) => {
                useExplorer.getState().showCode(undefined);
                showCode();
                openCode({ file: node.filePath, line: l });
              };
              openMenu(
                e,
                () =>
                  groups(
                    cmName ? [{ type: "item" as const, value: "decl", label: `Go to declaration of ${cmName.name}`, hint: keyHint("declaration"), onSelect: () => void goDecl() }] : [],
                    selectionGroup(selectedTextAt(t)),
                    row
                      ? [
                          ...(line ? [{ type: "item" as const, value: "go", label: "Open in Code at this line", onSelect: () => goCode(line) }] : []),
                          { type: "item", value: "copy-line", label: "Copy line", onSelect: () => copyText(text, "the line") },
                          ...(line ? [{ type: "item" as const, value: "copy-pl", label: "Copy path:line", onSelect: () => copyText(`${node.filePath}:${line}`, "path and line") }] : []),
                        ]
                      : [],
                    [
                      { type: "item", value: "tab", label: tab === "diff" ? "Show code" : "Show diff", disabled: tab !== "diff" && !canDiff, onSelect: () => useExplorer.getState().codeTab(tab !== "diff") },
                      { type: "item", value: "tree", label: treeOpen ? "Hide the project tree" : "Show the project tree", onSelect: () => setTreeOpen(!treeOpen) },
                    ],
                  ),
                row && line ? `${node.filePath.split("/").pop()}:${line}` : undefined,
              );
            }}
          >
            {tab === "diff" ? <NodeDiffView node={node} snapshot={snapshot} /> : <DialogCodeEditor node={node} snapshot={snapshot} line={line} />}
          </Flex>
          {/* the Code tab's editor has its own search (⌘F there) */}
          {tab === "diff" && <CodeFind area={codeArea} />}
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
