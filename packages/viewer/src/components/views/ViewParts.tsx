import { IconCode, IconCodeDiff } from "@pervidere/design-system/icons";
import { CHANGE_WORD, changeOf, isComparison } from "../../lib/diff.ts";
import { hasCode } from "../../lib/nodeDiff.ts";
import { showNodeCode } from "../../lib/codeEditor.ts";
import { useExplorer } from "../../store.ts";

/** Show the code (the Code view) / the code diff (a changed element in a comparison: its dialog). */
export function CodeActions({ id }: { id: string }) {
  const snapshot = useExplorer((s) => s.snapshot);
  const n = snapshot?.nodes[id];
  if (!n || !hasCode(n)) return null;
  const change = snapshot && isComparison(snapshot) ? changeOf(snapshot, id) : undefined;
  const { showCodeDiff } = useExplorer.getState();
  return (
    <span className="pv-view__acts">
      <button type="button" className="pv-view__act" aria-label={`Show the code of ${n.name}`} title="Show the code" onClick={(e) => (e.stopPropagation(), showNodeCode(id))}>
        <IconCode size={13} />
      </button>
      {change && (
        <button type="button" className="pv-view__act" aria-label={`Show the code diff of ${n.name}`} title={`Show the code diff (${CHANGE_WORD[change]})`} onClick={(e) => (e.stopPropagation(), showCodeDiff(id))}>
          <IconCodeDiff size={13} />
        </button>
      )}
    </span>
  );
}
