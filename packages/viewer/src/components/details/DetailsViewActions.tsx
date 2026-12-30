import { viewOf } from "../../lib/fileViewMenus.ts";
import { openInView } from "../../lib/follow.ts";
import { useExplorer, type ViewMode } from "../../store.ts";

const SHOW_IN: { view: ViewMode; title: string }[] = [
  { view: "code", title: "Open its code" },
  { view: "tree", title: "Show it in the render tree" },
  { view: "calls", title: "Show its call tree" },
  { view: "diagram", title: "Show it on the diagram" },
];

/**
 * "Show in", under the details header: the file's views and the Diagram, named, ordered and drawn as
 * the editor's own switch (FileViewSwitch), the view on screen underlined. A click shows this element
 * there. Element menus keep their Show in ▸.
 */
export function DetailsViewActions({ id }: { id: string }) {
  const node = useExplorer((s) => s.snapshot?.nodes[id]);
  const viewMode = useExplorer((s) => s.viewMode);
  if (!node || node.kind === "external") return null;
  return (
    <div className="pv-showin" role="tablist" aria-label="Show in">
      {SHOW_IN.map(({ view, title }) => {
        const { icon, label } = viewOf(view);
        return (
          <button key={view} type="button" role="tab" className="pv-line" aria-label={label} aria-selected={view === viewMode} disabled={view === "code" && !node.filePath} title={title} onClick={() => openInView(id, view)}>
            {icon}
            <span>{label}</span>
          </button>
        );
      })}
    </div>
  );
}
