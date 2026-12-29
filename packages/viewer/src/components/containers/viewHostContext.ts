import { createContext, useContext } from "react";
import type { ContainerId, ViewId } from "../../lib/viewLayout.ts";

/**
 * Where a view is drawn (R1): its container and, in the split right sidebar, its half. A view's
 * bar (ViewBar) reads it for its label and for that container's collapse button.
 */
export interface ViewHost {
  container: ContainerId;
  view: ViewId;
  /** In the split right sidebar: 0 top, 1 bottom. */
  half?: 0 | 1;
}

export const ViewHostContext = createContext<ViewHost>({ container: "right", view: "details" });
export const useViewHost = () => useContext(ViewHostContext);
