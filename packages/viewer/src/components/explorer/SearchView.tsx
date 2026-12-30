import { Spinner } from "@pervidere/design-system";
import { useEffect } from "react";
import { openSearch, useCodeEditor } from "../../lib/codeEditor.ts";
import { usePanel } from "../../lib/panel.ts";
import { ResultsPanel } from "../views/CodeView.tsx";
import { resultsCount } from "../views/resultsCount.ts";

/** The search shown: the one that ran last. */
function useShownSearch() {
  const results = useCodeEditor((s) => s.results);
  const last = usePanel((s) => s.last.search);
  return results?.kind === "search" ? results : last;
}

/**
 * The Search side view (VS Code's, ⇧⌘F from any view): find in files with its options and results
 * in the side panel. The same search as the bottom panel's Search tab (one `results` at a time);
 * while this view is open, a search shows here rather than opening the panel (lib/panel.ts).
 */
export function SearchView() {
  const shown = useShownSearch();
  // nothing searched yet: an empty search, for its field
  useEffect(() => {
    if (!shown) openSearch();
  }, [shown]);
  return <div className="pv-sidesearch">{shown && <ResultsPanel results={shown} narrow />}</div>;
}

/** What it found, beside the view's title. */
export function SearchCount() {
  const shown = useShownSearch();
  const busy = useCodeEditor((s) => s.busy);
  const count = shown && resultsCount(shown);
  return (
    <>
      {count && <span className="pv-codev__results-count">{count}</span>}
      {busy && <Spinner size="xs" />}
    </>
  );
}
