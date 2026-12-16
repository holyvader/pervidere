import { Panel } from "@rae/design-system";
import { useGitLog } from "../../lib/gitLog.ts";
import { usePersistentState } from "../../lib/settings.ts";
import { openMenu } from "../menus/menuHost.ts";
import { headerMenu } from "./gitLogMenus.tsx";

/* The Commit pane (spec F7): the selected commit's message, meta, files and diff. */

const DEFAULT_W = 380;

export function CommitPane({ stacked, width }: { stacked: boolean; width: number }) {
  const [w, setW] = usePersistentState("rae.gitLog.detailsWidth", DEFAULT_W);
  const shown = useGitLog((s) => s.shown);
  const max = Math.max(280, Math.round(width * 0.5));
  const content = (
    <div className="rae-gitlog__details" tabIndex={-1} role="region" aria-label={shown ? `Commit ${shown.slice(0, 7)}` : "Commit"} onContextMenu={(e) => openMenu(e, headerMenu())}>
      {shown ? <p className="rae-gitlog__empty">{shown}</p> : <p className="rae-gitlog__empty">Select a commit to see what it changed</p>}
    </div>
  );
  if (stacked) return <div className="rae-gitlog__below" style={{ height: "45%" }}>{content}</div>;
  return (
    <Panel resize={{ width: Math.min(w, max), onWidthChange: setW, min: 280, max, defaultWidth: DEFAULT_W }}>
      {content}
    </Panel>
  );
}
