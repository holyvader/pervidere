import { IconCode, IconCodeDiff, IconPlus, IconRemove } from "@pervidere/design-system/icons";
import type { MouseEvent, ReactNode } from "react";
import { undrawnDeclarations } from "../../graph/drawn.ts";
import { CHANGE_WORD } from "../../lib/diff.ts";
import { hasCode } from "../../lib/nodeDiff.ts";
import { showNodeCode } from "../../lib/codeEditor.ts";
import { useExplorer } from "../../store.ts";
import type { ElementNodeData } from "./types.ts";

/** Plain button: rendered by the hundred, on every drag frame — no component library here. */
function IconBtn({ label, icon, onClick, disabled }: { label: string; icon: ReactNode; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      className="pv-icon-btn nodrag nopan"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={(e: MouseEvent) => {
        e.stopPropagation();
        onClick();
      }}
    >
      {icon}
    </button>
  );
}

const I = 12;

/**
 * Code, code diff and remove: always shown, in a small tab on the node's top-right corner
 * (`.pv-tab`; a file's row has them at its right end, the tab would cover the row above). The
 * node's other actions are in the details panel (details/NodeActionBar.tsx, nodeActionList.tsx).
 */
export function NodeTab({ data, frame, inline }: { data: ElementNodeData; frame?: boolean; inline?: boolean }) {
  const { hideNode, showCodeDiff } = useExplorer.getState();
  const { element, node, change } = data;
  const id = element.id;
  return (
    <span className={`${inline ? "pv-actions pv-actions--pinned" : "pv-tab"} nodrag nopan`}>
      {node && hasCode(node) && <IconBtn label="Show the code" icon={<IconCode size={I} />} onClick={() => showNodeCode(id)} />}
      {/* diff view on: what changed in its code (added: all new, removed: all gone) */}
      {node && change && hasCode(node) && <IconBtn label={`Show the code diff (${CHANGE_WORD[change].toLowerCase()} in this diff)`} icon={<IconCodeDiff size={I} />} onClick={() => showCodeDiff(id)} />}
      <IconBtn label={frame ? "Remove with everything inside" : "Remove from the diagram"} icon={<IconRemove size={I} />} onClick={() => hideNode(id)} />
    </span>
  );
}

/**
 * A file's declarations not drawn yet, as one more item: the last row of a file's list ("+ N more";
 * the layout leaves room for it, layout.ts FILE_PADDING_MORE), or of a lone file's card ("+ show
 * all"; the card a row taller, layout.ts cardHeightOf).
 * A click adds them all (asking first past the confirmation limit).
 */
export function ContainsButton({ data, label: text }: { data: ElementNodeData; label?: string }) {
  const n = data.undrawnContents;
  if (!n) return null;
  const label = `Show ${n === 1 ? "the declaration" : `the ${n} declarations`} ${data.element.name} contains`;
  return (
    <button
      type="button"
      className="pv-contains nodrag nopan"
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        const st = useExplorer.getState();
        if (!st.snapshot) return;
        const drawn = new Set(st.graph.elements.map((x) => x.id));
        const ids = undrawnDeclarations(st.snapshot, data.element.id, drawn, st.index);
        st.requestAdd(ids, `Everything ${data.element.name} declares`, data.element.id);
      }}
    >
      <IconPlus size={12} />
      {text ?? `${n} more`}
    </button>
  );
}
