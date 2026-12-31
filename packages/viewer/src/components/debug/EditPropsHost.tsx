import { useEffect, useState } from "react";
import { checkerAnswers } from "../../lib/codeEditor.ts";
import { labelHooks, type PropShape } from "../../lib/liveValues.ts";
import { editableWhy, editTarget, fetchPropShapes, showApplied, usePreviewDebug } from "../../lib/previewDebug.ts";
import { useExplorer } from "../../store.ts";
import { EditPropsModal } from "./EditPropsModal.tsx";

/*
 * The one Edit props modal (App): opened by `editFor` (lib/previewDebug.ts) from the details' button,
 * a component's menu or the palette, once the page has sent that instance's values. It doesn't need
 * the details panel on screen (Claude's tab may be in its place). Read only (a server component, a
 * production build): a notice says why instead; not on the page within a few seconds: a notice too.
 */

const WAIT_MS = 6000;

export function EditPropsHost() {
  const req = usePreviewDebug((s) => s.editFor);
  const watched = usePreviewDebug((s) => s.watched);
  const values = usePreviewDebug((s) => s.values);
  const snapshot = useExplorer((s) => s.snapshot);
  const rev = useExplorer((s) => s.snapshotName);
  const shown = useExplorer((s) => s.inspectedId ?? s.selectedId);
  const [shapes, setShapes] = useState<{ id: string; list: PropShape[] | undefined }>();
  const node = req && shown === req.id ? snapshot?.nodes[req.id] : undefined;
  const inst = node ? editTarget(req, watched) : undefined;
  const live = inst === undefined ? undefined : values[inst];
  const hooks = live?.hooks && node ? labelHooks(live.hooks, node.hooksUsed) : [];
  const why = live ? editableWhy(live, hooks) : undefined;
  const canType = !!snapshot && !!node && checkerAnswers(snapshot) && !!node.loc && !!node.moduleId;

  useEffect(() => {
    if (!req || !canType || !snapshot || !node?.loc || shapes?.id === node.id) return;
    let alive = true;
    void fetchPropShapes(snapshot.rootDir, node.moduleId!, node.loc.line, node.loc.col, rev).then((list) => alive && setShapes({ id: node.id, list }));
    return () => {
      alive = false;
    };
  }, [req, canType, snapshot, node, rev, shapes]);

  // read only, or never on the page: say why and drop the request
  useEffect(() => {
    if (!req) return;
    const name = snapshot?.nodes[req.id]?.name ?? "It";
    if (typeof why === "string") {
      usePreviewDebug.setState({ editFor: undefined });
      useExplorer.getState().notify(`${name}: ${why}`, "warning");
      return;
    }
    if (why === true) return;
    const t = setTimeout(() => {
      if (usePreviewDebug.getState().editFor !== req) return;
      usePreviewDebug.setState({ editFor: undefined });
      useExplorer.getState().notify(`${name} isn't on the page in the Live preview: open the page that shows it, then Edit props again`, "warning");
    }, Math.max(0, req.at + WAIT_MS - Date.now()));
    return () => clearTimeout(t);
  }, [req, why, snapshot]);

  if (!req || !node || inst === undefined || !live || why !== true) return null;
  return (
    <EditPropsModal
      key={`${req.at}:${inst}`}
      open
      inst={inst}
      node={node}
      live={live}
      hooks={hooks}
      shapes={canType ? (shapes?.id === node.id ? shapes.list : undefined) : []}
      onClose={() => usePreviewDebug.setState({ editFor: undefined })}
      onApplied={(text) => showApplied(inst, text)}
    />
  );
}
