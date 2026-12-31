import { Popover } from "@pervidere/design-system";
import { useReactFlow } from "@xyflow/react";
import { useMemo, useRef, useState } from "react";
import { FOLDER_PREFIX } from "../../graph/drawn.ts";
import { folderExpansion, folderPath } from "../../graph/folder.ts";
import type { TreeNode } from "../../graph/tree.ts";
import { useExplorer } from "../../store.ts";
import { toAdd, toggleRow } from "./addPick.ts";
import { type AddElementsHandle, AddElementsPanel } from "./AddElementsPanel.tsx";

const NOTHING: ReadonlySet<string> = new Set();

/**
 * Add elements (Bart, 2026-12-23): the project as a tree with a filter over it, elements ticked first
 * and put on the diagram together (one Undo). Opened by Space, the Diagram header's +, the empty
 * diagram's button and its right-click menu. What's ticked stays while the project is open, so
 * closing it by a click outside loses nothing; Cancel lets it go.
 */
export function AddElements() {
  const open = useExplorer((s) => s.searchOpen && s.panels.diagram);
  const at = useExplorer((s) => s.searchAt);
  const searchAnchor = useExplorer((s) => s.searchAnchor);
  const snapshot = useExplorer((s) => s.snapshot);
  const visible = useExplorer((s) => s.visible);
  const addWithFile = useExplorer((s) => s.addWithFile);
  const { setSearchOpen, requestAdd } = useExplorer.getState();
  const input = useRef<HTMLInputElement>(null);
  const handle = useRef<AddElementsHandle>(null);
  const flow = useReactFlow();
  const root = snapshot?.rootDir;
  const [state, setState] = useState<{ root?: string; picked: ReadonlySet<string> }>({ picked: NOTHING });
  const picked = state.root === root ? state.picked : NOTHING;
  const setPicked = (next: ReadonlySet<string>) => setState({ root, picked: next });

  const drawn = useMemo(() => new Set(visible), [visible]);
  const ids = useMemo(() => (snapshot && picked.size ? toAdd(snapshot, picked, drawn, addWithFile, (dir) => folderExpansion(snapshot, folderPath(dir), true)) : []), [snapshot, picked, drawn, addWithFile]);

  // New elements go where the canvas was right-clicked, else near the middle of what's looked at.
  const anchor = () => {
    if (searchAnchor) return searchAnchor;
    const el = document.querySelector(".pv-canvas")?.getBoundingClientRect();
    return el ? flow.screenToFlowPosition({ x: el.left + el.width / 2, y: el.top + el.height / 2 }) : null;
  };
  const close = () => setSearchOpen(false);
  const add = () => {
    if (!ids.length) return;
    const to = anchor();
    close();
    setPicked(NOTHING);
    requestAdd(ids, `${ids.length} elements`, to);
  };
  const cancel = () => {
    setPicked(NOTHING);
    close();
  };
  // a folder comes with its frame when the whole of it was ticked (no filter narrowing it)
  const toggle = (n: TreeNode, under: readonly string[]) => {
    const whole = n.kind === "folder" && n.key !== FOLDER_PREFIX && !!snapshot && folderExpansion(snapshot, folderPath(n.key), true).every((id) => under.includes(id));
    setPicked(toggleRow(picked, under, drawn, whole ? n.key : undefined));
  };
  const isDrawn = (n: TreeNode) => !!n.id && drawn.has(n.id) && (n.kind === "route" || n.children.every((c) => !c.id || drawn.has(c.id)));

  return (
    <Popover open={open} onOpenChange={(o) => (!o && handle.current?.menuBusy() ? undefined : setSearchOpen(o))} label="Add elements" placement={at ? "bottom-start" : "top"} at={at} initialFocusEl={input} width="440px" height="min(560px, calc(100dvh - 200px))" trigger={<div className="pv-add-anchor" aria-hidden />}>
      <AddElementsPanel snapshot={snapshot ?? undefined} picked={picked} drawn={drawn} ids={ids} onToggle={toggle} onClear={() => setPicked(NOTHING)} onAdd={add} onCancel={cancel} isDrawn={isDrawn} input={input} handle={handle} />
    </Popover>
  );
}
