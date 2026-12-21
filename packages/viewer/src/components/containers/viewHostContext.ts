import { createContext, useContext } from "react";
import type { ContainerId, ViewId } from "../../lib/viewLayout.ts";
import { foldContainer } from "../../lib/viewContainers.ts";

/**
 * Where a view is drawn (R1): its container and, in the split right sidebar, its half. A view's
 * bar reads it for its label (SidebarTabs) and its Minimize (folds that container).
 */
export interface ViewHost {
  container: ContainerId;
  view: ViewId;
  /** In the split right sidebar: 0 top, 1 bottom. */
  half?: 0 | 1;
}

export const ViewHostContext = createContext<ViewHost>({ container: "right", view: "details" });
export const useViewHost = () => useContext(ViewHostContext);
/** The Minimize of the view's bar: folds the container it's in. */
export const useFold = () => {
  const { container } = useViewHost();
  return () => foldContainer(container);
};
