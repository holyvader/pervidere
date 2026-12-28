import { useExplorer } from "../store.ts";
import { showDetails } from "./showDetails.ts";
import { revealView } from "./viewContainers.ts";

/**
 * "Show details": the element's details, on screen. Unlike a pick in a view (`showDetails`), which
 * leaves an assistant's conversation in front, this brings the Details view forward wherever it
 * lives: a folded sidebar or panel opens, another tab in front gives way.
 */
export function openDetails(id: string) {
  // (a plugin's workspace has no Details of its own)
  useExplorer.getState().leavePluginSpace();
  showDetails(id);
  revealView("details");
}
