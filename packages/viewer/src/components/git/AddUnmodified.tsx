import { Popover } from "@pervidere/design-system";
import { IconPlus } from "@pervidere/design-system/icons";
import type { Snapshot } from "@pervidere/schema";
import { type RefObject, useMemo, useRef, useState } from "react";
import type { TreeNode } from "../../graph/tree.ts";
import { isProjectElement } from "../../lib/allChanges.ts";
import { toAdd, toggleRow } from "../picker/addPick.ts";
import { type AddElementsHandle, AddElementsPanel } from "../picker/AddElementsPanel.tsx";

const NOTHING: ReadonlySet<string> = new Set();
const NO_FOLDERS = () => [];
/** Libraries and routes aren't drawn in this window. */
const keep = (n: TreeNode) => n.kind !== "libraries" && n.kind !== "library" && n.kind !== "package" && n.kind !== "routes" && n.kind !== "route";

/**
 * The All changes diagram's "Add files" (contract IDE-172): files and elements the change didn't touch,
 * ticked in the project's tree and drawn beside the changes. Only this window's diagram gets them.
 */
export function AddUnmodified({ snapshot, drawn, open, onOpen, onAdd, container }: { snapshot: Snapshot; drawn: ReadonlySet<string>; open: boolean; onOpen: (open: boolean) => void; onAdd: (ids: string[]) => void; container: RefObject<HTMLElement | null> }) {
  const input = useRef<HTMLInputElement>(null);
  const handle = useRef<AddElementsHandle>(null);
  const [picked, setPicked] = useState(NOTHING);
  const ids = useMemo(() => (picked.size ? toAdd(snapshot, picked, drawn, true, NO_FOLDERS).filter((id) => isProjectElement(snapshot.nodes[id]!)) : []), [snapshot, picked, drawn]);
  const done = () => {
    setPicked(NOTHING);
    onOpen(false);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(o) => (!o && handle.current?.menuBusy() ? undefined : onOpen(o))}
      label="Add files to the diagram"
      placement="bottom-start"
      gutter={4}
      initialFocusEl={input}
      width="440px"
      height="min(520px, calc(100dvh - 240px))"
      container={container}
      trigger={
        <button type="button" className="pv-allch__add" data-act="allch-add" title="Draw files the change didn't touch beside it">
          <IconPlus size={12} /> Add files
        </button>
      }
    >
      <AddElementsPanel
        snapshot={snapshot}
        picked={picked}
        drawn={drawn}
        ids={ids}
        onToggle={(_n, under) => setPicked(toggleRow(picked, under, drawn))}
        onClear={() => setPicked(NOTHING)}
        onAdd={() => {
          if (!ids.length) return;
          onAdd(ids);
          done();
        }}
        onCancel={done}
        isDrawn={(n) => !!n.id && drawn.has(n.id) && n.children.every((c) => !c.id || drawn.has(c.id))}
        keep={keep}
        input={input}
        handle={handle}
        name="Add files"
      />
    </Popover>
  );
}
