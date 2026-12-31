import { Button, ContextMenu } from "@pervidere/design-system";
import type { Snapshot } from "@pervidere/schema";
import { type RefObject, useImperativeHandle, useRef, useState } from "react";
import type { TreeNode } from "../../graph/tree.ts";
import { addElementsMenu } from "./addElementsMenu.tsx";
import { pickedWords, tickState } from "./addPick.ts";
import { ElementTree } from "./ElementTree.tsx";

/** What the popover around the panel asks it: whether an Escape or a click outside was its menu's, not the popover's. */
export interface AddElementsHandle {
  menuBusy: () => boolean;
}

/**
 * The inside of Add elements: the project as a tree with a filter over it, rows ticked and added
 * together. The main diagram's (AddElements.tsx) and the All changes window's (AddUnmodified.tsx).
 */
export function AddElementsPanel({ snapshot, picked, drawn, ids, onToggle, onClear, onAdd, onCancel, isDrawn, keep, input, handle, name = "Add elements" }: {
  /** Another snapshot than the open project's (a comparison's). */
  snapshot?: Snapshot;
  picked: ReadonlySet<string>;
  drawn: ReadonlySet<string>;
  /** What Add would add. */
  ids: readonly string[];
  onToggle: (n: TreeNode, under: readonly string[]) => void;
  onClear: () => void;
  onAdd: () => void;
  onCancel: () => void;
  isDrawn: (n: TreeNode) => boolean;
  keep?: (n: TreeNode) => boolean;
  input: RefObject<HTMLInputElement | null>;
  handle?: RefObject<AddElementsHandle | null>;
  name?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; node?: TreeNode; ids?: readonly string[] }>();
  // the Escape that closes the menu reaches the popover too: that one leaves it open
  const menuClosed = useRef(-Infinity);
  useImperativeHandle(handle, () => ({ menuBusy: () => !!menu || performance.now() - menuClosed.current < 50 }), [menu]);
  return (
    <div
      ref={box}
      className="pv-add"
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setMenu({ x: e.clientX, y: e.clientY });
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          e.stopPropagation();
          onAdd();
        }
      }}
    >
      <ElementTree
        mode="toggle"
        snapshot={snapshot}
        keep={keep}
        onActivate={(n, _how, under) => onToggle(n, under ?? [])}
        tickOf={(_n, under) => (under.length ? tickState(under, picked, drawn) : null)}
        inactive={(n) => (isDrawn(n) ? "on the diagram" : null)}
        inputRef={input}
        placeholder="Find by name or path"
        onRowMenu={(node, p, under) => setMenu({ ...p, node, ids: under })}
      />
      <div className="pv-picker-foot">
        <output style={{ flex: 1 }}>{snapshot && ids.length ? pickedWords(snapshot, ids) : "Nothing ticked"}</output>
        <Button size="xs" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="xs" colorPalette="accent" disabled={!ids.length} onClick={onAdd}>
          {ids.length ? `Add ${ids.length} to the diagram` : "Add to the diagram"}
        </Button>
      </div>
      <ContextMenu
        at={menu ?? null}
        onClose={() => {
          menuClosed.current = performance.now();
          setMenu(undefined);
        }}
        title={menu?.node?.name ?? name}
        container={box}
        entries={
          menu
            ? addElementsMenu({
                node: menu.node,
                ticked: menu.ids ? tickState(menu.ids, picked, drawn) === "on" : undefined,
                count: ids.length,
                onToggle: menu.node && menu.ids?.some((id) => !drawn.has(id)) ? () => onToggle(menu.node!, menu.ids!) : undefined,
                onAdd,
                onClear,
                onCancel,
              })
            : []
        }
      />
    </div>
  );
}
