import { useEffect } from "react";
import { openSearch, useCodeEditor } from "../../lib/codeEditor.ts";
import { ActionIconButton } from "@pervidere/design-system";
import { IconPanelBottom } from "@pervidere/design-system/icons";
import { setSearchPlace, usePanel } from "../../lib/panel.ts";
import { showSideView } from "../../lib/sideViews.ts";
import { useExplorer } from "../../store.ts";
import { ResultsPanel } from "../views/CodeView.tsx";

/**
 * The Search side view (VS Code's, ⇧⌘F from any view): find in files with its options and results
 * in the side panel. The same search as the bottom panel's Search tab (one `results` at a time);
 * while this view is open, a search shows here rather than opening the panel (lib/panel.ts).
 */
export function SearchView() {
  const results = useCodeEditor((s) => s.results);
  const last = usePanel((s) => s.last.search);
  const shown = results?.kind === "search" ? results : last;
  // nothing searched yet: an empty search, for its field
  useEffect(() => {
    if (!shown) openSearch();
  }, [shown]);
  return <div className="pv-sidesearch">{shown && (
        <ResultsPanel
          results={shown}
          narrow
          tools={<ActionIconButton label="Show the search in the bottom panel" icon={<IconPanelBottom />} size="2xs" onClick={() => (setSearchPlace("bottom"), useExplorer.getState().setTreeView("project"), showSideView("search"))} />}
        />
      )}</div>;
}
