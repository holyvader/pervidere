import type { ReactNode, RefObject } from "react";
import { usePanel } from "../../lib/pane.ts";
import { PanelEnd, PanelLead } from "./RightDock.tsx";

/**
 * The tab strip a view draws on top (VS Code's): in a right panel its name first (`views`), then the
 * view's own tabs (`children`: files, starts, or one tab naming the view), then its tools on the
 * right (a panel's close last). The editor's groups pass `views={false}` and their file-view switch
 * as `lead`.
 */
export function ViewStrip({ children, tools, label, views = true, lead, strip }: { children?: ReactNode; tools?: ReactNode; label: string; views?: boolean; lead?: ReactNode; strip?: RefObject<HTMLDivElement | null> }) {
  // in a right panel (the Live preview): its name first, and its close at the end
  const panel = usePanel();
  const inPanel = views && !!panel;
  return (
    <div className="rae-rtree__tabs">
      {views && <PanelLead />}
      {lead}
      <div className="rae-rtree__tablist" role="tablist" aria-label={label} ref={strip}>
        {children}
      </div>
      {(tools || inPanel) && (
        <div className="rae-rtree__tools">
          {tools}
          {inPanel && <PanelEnd />}
        </div>
      )}
    </div>
  );
}

/** A view's single tab (the live preview's route). */
export function ViewTab({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <span role="tab" aria-selected="true" className="rae-rtree__tab">
      {icon}
      {children}
    </span>
  );
}
