import { useExplorer } from "../../store.ts";
import { openInView } from "../../lib/follow.ts";
import type { ViewMode } from "../../store.ts";

const SHOW_IN: { view: ViewMode; label: string; title: string }[] = [
  { view: "diagram", label: "Diagram", title: "Show it on the diagram" },
  { view: "tree", label: "Render", title: "Show it in the render tree" },
  { view: "calls", label: "Calls", title: "Show its call tree" },
  { view: "code", label: "Code", title: "Open its code" },
];

/**
 * "Show in", under the details header: the four main views as labelled text buttons (the mockup's
 * Diagram · Render · Calls · Code), the view on screen marked. Element menus keep their Show in ▸.
 */
export function DetailsViewActions({ id }: { id: string }) {
  const node = useExplorer((s) => s.snapshot?.nodes[id]);
  const viewMode = useExplorer((s) => s.viewMode);
  if (!node || node.kind === "external") return null;
  return (
    <div className="pv-showin" role="group" aria-label="Show in">
      <span className="pv-showin__label">Show in</span>
      {SHOW_IN.map(({ view, label, title }, i) => (
        <span key={view} className="pv-showin__item">
          {i > 0 && <span className="pv-showin__sep">·</span>}
          <button type="button" className="pv-showin__btn" aria-current={view === viewMode || undefined} disabled={view === "code" && !node.filePath} title={title} onClick={() => openInView(id, view)}>
            {label}
          </button>
        </span>
      ))}
    </div>
  );
}
