import { ActionIconButton, PanelBar } from "@pervidere/design-system";
import { IconDetailsClose, IconPanelBottomClose, IconPanelClose } from "@pervidere/design-system/icons";
import { Children, type ReactNode } from "react";
import { foldContainer } from "../../lib/viewContainers.ts";
import { barFolds, type ContainerId } from "../../lib/viewLayout.ts";
import { SidebarTabs } from "../SidebarTabs.tsx";
import { useViewHost } from "./viewHostContext.ts";
import { FOLD_HINT, FOLD_LABEL } from "./viewMenus.tsx";

const FOLD_ICON: Record<ContainerId, ReactNode> = { left: <IconPanelClose />, right: <IconDetailsClose />, bottom: <IconPanelBottomClose /> };

/** A container's one collapse button (contract IDE-63). */
export const FoldButton = ({ container }: { container: ContainerId }) => (
  <ActionIconButton label={`${FOLD_LABEL[container]} (${FOLD_HINT[container]()})`} icon={FOLD_ICON[container]} size="2xs" color="fg.subtle" onClick={() => foldContainer(container)} />
);

/**
 * The bar over a view: its container's tabs (or its title), then the view's own tools (`children`).
 * Collapsing belongs to the container, never to the view (Bart, 2026-12-28), so the button is here and
 * no view draws one, or a close. The bottom panel has its own bar with it, over the view: nothing to add
 * there means no bar at all. Of a split sidebar the top half has it.
 */
export function ViewBar({ title, note, tabs, sticky, fold = true, children }: { title?: string; /** Said beside the title: a count. */ note?: ReactNode; /** The view's own lists, in place of its title (PanelBar). */ tabs?: ReactNode; sticky?: boolean; /** False: nothing to fold away (the Projects list with no project open). */ fold?: boolean; children?: ReactNode }) {
  const { container, half } = useViewHost();
  if (container === "bottom" && !Children.toArray(children).length) return null;
  return (
    <PanelBar label={note ? <span className="pv-viewnote"><SidebarTabs title={title} />{note}</span> : <SidebarTabs title={title} />} tabs={tabs} sticky={sticky}>
      {children}
      {fold && barFolds(container, half) && <FoldButton container={container} />}
    </PanelBar>
  );
}
